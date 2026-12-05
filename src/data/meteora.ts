/**
 * Meteora DLMM snapshot loader.
 *
 * Reads one pool's complete executable state directly from Solana:
 *   - LbPair (fee parameters, active bin, fee mode, limit-order support)
 *   - every BinArray (per-bin reserves, liquidity supply, limit-order amounts)
 *   - every PositionV2 (owner, operator, fee owner, lock, per-bin shares; extended positions included)
 *   - every LimitOrder account (owner, per-bin amounts)
 *   - the Clock (for lock evaluation)
 *
 * All raw amounts stay as bigint. Decoding uses the official SDK decoders.
 */
import { Connection, PublicKey, SYSVAR_CLOCK_PUBKEY, type GetProgramAccountsFilter } from "@solana/web3.js";
import {
  ClockLayout,
  decodeAccount,
  getAccountDiscriminator,
  isSupportLimitOrder,
  positionLbPairFilter,
  binArrayLbPairFilter,
  wrapPosition,
  getFeeMode,
  LIMIT_ORDER_MIN_SIZE,
  LIMIT_ORDER_BIN_DATA_SIZE,
} from "@meteora-ag/dlmm";
import { DLMM } from "./dlmm.js";
import { TOKEN_2022_PROGRAM_ID, getTransferFeeConfig, getEpochFee } from "@solana/spl-token";
import { pauser } from "../pause.js";
import { PoolTooLargeError, maxPoolAccounts } from "../errors.js";

export interface RawBin {
  binId: number;
  amountX: bigint;
  amountY: bigint;
  liquiditySupply: bigint;
  /** limit-order liquidity resting in this bin, by token side, per SDK getLimitOrderLiquidity semantics */
  orderAmountX: bigint;
  orderAmountY: bigint;
  orderAge: number;
  limitOrderAskSide: boolean;
}

export interface RawPosition {
  address: string;
  owner: string;
  operator: string;
  feeOwner: string;
  lockReleasePoint: bigint;
  lowerBinId: number;
  upperBinId: number;
  /** shares[i] corresponds to binId lowerBinId + i */
  shares: bigint[];
  /**
   * The position account's own lastUpdatedAt (unix seconds), as the DLMM program last wrote it. Absent in snapshots
   * stored before it was kept (the committed baselines, fixtures and recorded certificates).
   */
  lastUpdatedAt?: number;
}

export interface RawLimitOrder {
  address: string;
  owner: string;
  bins: Array<{ binId: number; amount: bigint; age: number; isAsk: boolean }>;
}

export interface TokenInfo {
  mint: string;
  decimals: number;
  program: string;
  isToken2022: boolean;
  hasTransferFee: boolean;
  /** Token-2022 transfer fee for the current epoch, in basis points (0 when none) */
  transferFeeBps: number;
  /** cap on the transfer fee per transfer, raw units (0n when none) */
  maxTransferFee: bigint;
}

export interface PoolSnapshot {
  pool: string;
  fetchedAt: string;
  slots: { positions: number; binArrays: number; pair: number; limitOrders: number };
  attempts: number;
  tokenX: TokenInfo;
  tokenY: TokenInfo;
  binStep: number;
  activeId: number;
  activationType: number;
  currentPoint: bigint;
  supportLimitOrder: boolean;
  feeOnInputSellX: boolean;
  feeOnInputSellY: boolean;
  bins: Map<number, RawBin>;
  positions: RawPosition[];
  limitOrders: RawLimitOrder[];
  /** non-PositionV2 / non-LimitOrder accounts that matched the pool filter (should be 0) */
  unknownAccounts: number;
  /** live SDK instance (for exact quotes) and the raw BinArray accounts it needs */
  dlmm: DLMM;
  binArrayAccounts: any[];
}

const TOKEN_2022 = TOKEN_2022_PROGRAM_ID.toBase58();

function discHex(name: string) {
  return Buffer.from(getAccountDiscriminator(name as any)).toString("hex");
}

/**
 * getProgramAccounts with the slot it was read at. Sent as a raw JSON-RPC call: web3.js's response
 * validation (superstruct) cost more main-thread time on a large pool than decoding the accounts,
 * in one uninterrupted stretch. The accounts are base64-decoded here with pauses between them.
 */
export async function gpaWithContext(conn: Connection, programId: PublicKey, filters: GetProgramAccountsFilter[], pause: () => Promise<void> | void) {
  const res: any = await (conn as any)._rpcRequest("getProgramAccounts", [programId.toBase58(), { encoding: "base64", commitment: "confirmed", withContext: true, filters }]);
  if (res.error) throw new Error(`failed to get accounts owned by program ${programId.toBase58()}: ${res.error.message ?? JSON.stringify(res.error)}`);
  const value = res.result?.value;
  if (!Array.isArray(value) || typeof res.result?.context?.slot !== "number") throw new Error(`unexpected getProgramAccounts response for ${programId.toBase58()}`);
  const accounts: Array<{ pubkey: PublicKey; account: { data: Buffer } }> = [];
  for (const a of value) {
    await pause();
    const data = a?.account?.data;
    if (typeof a?.pubkey !== "string" || !Array.isArray(data) || data[1] !== "base64") throw new Error(`unexpected account in getProgramAccounts response for ${programId.toBase58()}`);
    accounts.push({ pubkey: new PublicKey(a.pubkey), account: { data: Buffer.from(data[0], "base64") } });
  }
  return { slot: res.result.context.slot as number, accounts };
}

/**
 * Every Meteora DLMM position and limit order owned by one wallet, across all pools: one
 * getProgramAccounts call with the owner filter (both account types keep the owner at byte 40,
 * after the discriminator and the pool), returning only the discriminator and the pool (40 bytes
 * per account). For linking a pool's critical wallets to the other pools they hold liquidity in.
 */
export async function walletDlmmAccounts(conn: Connection, owner: string): Promise<{ slot: number; accounts: Array<{ address: string; pool: string; kind: "position" | "limit-order" }> }> {
  const ownerKey = new PublicKey(owner); // throws on a malformed address
  const res: any = await (conn as any)._rpcRequest("getProgramAccounts", [DLMM_PROGRAM_ID, {
    encoding: "base64", commitment: "confirmed", withContext: true,
    dataSlice: { offset: 0, length: 40 },
    filters: [{ memcmp: { offset: 40, bytes: ownerKey.toBase58() } }],
  }]);
  if (res.error) throw new Error(`failed to list the DLMM accounts of ${owner}: ${res.error.message ?? JSON.stringify(res.error)}`);
  const value = res.result?.value;
  if (!Array.isArray(value) || typeof res.result?.context?.slot !== "number") throw new Error(`unexpected getProgramAccounts response for owner ${owner}`);
  const pos = discHex("positionV2"), lo = discHex("limitOrder");
  const accounts: Array<{ address: string; pool: string; kind: "position" | "limit-order" }> = [];
  for (const a of value) {
    const data = a?.account?.data;
    if (typeof a?.pubkey !== "string" || !Array.isArray(data) || data[1] !== "base64") continue;
    const buf = Buffer.from(data[0], "base64");
    if (buf.length < 40) continue;
    const d = buf.subarray(0, 8).toString("hex");
    const kind = d === pos ? "position" : d === lo ? "limit-order" : null;
    if (kind) accounts.push({ address: a.pubkey, pool: new PublicKey(buf.subarray(8, 40)).toBase58(), kind });
  }
  return { slot: res.result.context.slot as number, accounts };
}

function limitOrderSide(bin: any, supportLimitOrder: boolean) {
  if (!supportLimitOrder) return { x: 0n, y: 0n };
  const total = BigInt(bin.openOrderAmount.toString()) + BigInt(bin.processedOrderRemainingAmount.toString());
  return bin.limitOrderAskSide ? { x: total, y: 0n } : { x: 0n, y: total };
}

/**
 * Load a consistent snapshot. Positions, bin arrays and the pair are read in
 * separate RPC calls; we check per-bin share reconciliation and retry when a
 * bin's supply does not equal the sum of position shares (a sign that state
 * changed between reads).
 */
/**
 * Token program and Token-2022 transfer-fee terms for one pool token.
 * `t` is the SDK's token record: { publicKey, owner (token program id), mint (unpacked Mint) }.
 * The epoch selects the older or newer transfer-fee schedule, as the program does.
 */
export function tokenInfoFrom(t: { publicKey: PublicKey; owner: PublicKey; mint: any }, epoch: bigint): TokenInfo {
  const prog = t.owner.toBase58();
  const cfg = prog === TOKEN_2022 ? getTransferFeeConfig(t.mint) : null;
  const fee = cfg ? getEpochFee(cfg, epoch) : null;
  return {
    mint: t.publicKey.toBase58(),
    decimals: t.mint.decimals,
    program: prog,
    isToken2022: prog === TOKEN_2022,
    hasTransferFee: !!fee && fee.transferFeeBasisPoints > 0,
    transferFeeBps: fee ? fee.transferFeeBasisPoints : 0,
    maxTransferFee: fee ? BigInt(fee.maximumFee.toString()) : 0n,
  };
}

export const DLMM_PROGRAM_ID = "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo";

/**
 * Owner program of each address. CoinGecko's "meteora" dex id covers both DLMM pools
 * and Meteora Dynamic AMM (Eo7Wj…) pools, so discovery must check the program on chain.
 */
export async function poolPrograms(conn: Connection, addresses: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (let i = 0; i < addresses.length; i += 100) {
    const chunk = addresses.slice(i, i + 100);
    const infos = await conn.getMultipleAccountsInfo(chunk.map((a) => new PublicKey(a)), { dataSlice: { offset: 0, length: 0 } });
    chunk.forEach((a, j) => out.set(a, infos[j]?.owner.toBase58() ?? null));
  }
  return out;
}

export async function loadPoolSnapshot(conn: Connection, poolAddress: string, maxAttempts = 3): Promise<PoolSnapshot> {
  const pool = new PublicKey(poolAddress);
  const dlmm = await DLMM.create(conn, pool);
  const program = dlmm.program;
  const programId = program.programId;
  const posDisc = discHex("positionV2");
  const loDisc = discHex("limitOrder");

  // TD-04: when no attempt reconciles, keep the LEAST inconsistent read (fewest bins where position
  // shares exceed supply, then fewest mismatched bins), not merely the last one. The model then caps
  // each bin's attribution at its supply (src/model/build.ts) and the analysis reports the read as
  // inconsistent, so an over-attributed bin can never inflate a controller's withdrawable liquidity.
  let best: { snap: PoolSnapshot; over: number; mismatched: number } | null = null;
  // decoding a large pool is ~0.3 s of CPU on a desktop: pause between accounts so the server
  // keeps answering (health checks) on a small host
  const pause = pauser();
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const [posRes, binRes] = await Promise.all([
      gpaWithContext(conn, programId, [positionLbPairFilter(pool) as any], pause),
      gpaWithContext(conn, programId, [binArrayLbPairFilter(pool) as any], pause),
    ]);
    // a pool past the supported size is refused before decoding (memory and CPU on a small host)
    if (posRes.accounts.length > maxPoolAccounts()) throw new PoolTooLargeError(poolAddress, posRes.accounts.length, maxPoolAccounts());
    const [pairInfo, clockInfo] = await Promise.all([
      conn.getAccountInfoAndContext(pool, "confirmed"),
      conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed"),
    ]);
    if (!pairInfo.value || !clockInfo) throw new Error("pool or clock account missing");
    const lbPair: any = decodeAccount(program, "lbPair", pairInfo.value.data);
    // refresh the SDK instance's pair state so SDK quotes use the same pair snapshot
    (dlmm as any).lbPair = lbPair;
    const clock = ClockLayout.decode(clockInfo.data);
    const supportLimitOrder = isSupportLimitOrder(lbPair);

    const bins = new Map<number, RawBin>();
    const binArrayAccounts: any[] = [];
    for (const { pubkey, account } of binRes.accounts) {
      await pause();
      const ba: any = decodeAccount(program, "binArray", account.data);
      binArrayAccounts.push({ publicKey: pubkey, account: ba });
      const lower = Number(ba.index.toString()) * 70;
      ba.bins.forEach((b: any, i: number) => {
        const lo = limitOrderSide(b, supportLimitOrder);
        const raw: RawBin = {
          binId: lower + i,
          amountX: BigInt(b.amountX.toString()),
          amountY: BigInt(b.amountY.toString()),
          liquiditySupply: BigInt(b.liquiditySupply.toString()),
          orderAmountX: lo.x,
          orderAmountY: lo.y,
          orderAge: Number(b.orderAge ?? 0),
          limitOrderAskSide: Boolean(b.limitOrderAskSide),
        };
        if (raw.amountX || raw.amountY || raw.liquiditySupply || raw.orderAmountX || raw.orderAmountY) bins.set(raw.binId, raw);
      });
    }

    const positions: RawPosition[] = [];
    const limitOrders: RawLimitOrder[] = [];
    let unknownAccounts = 0;
    for (const { pubkey, account } of posRes.accounts) {
      await pause();
      const d = Buffer.from(account.data).subarray(0, 8).toString("hex");
      if (d === posDisc) {
        positions.push(decodePosition(program, pubkey, account as any));
      } else if (d === loDisc) {
        limitOrders.push(decodeLimitOrder(program, pubkey, Buffer.from(account.data)));
      } else unknownAccounts++;
    }

    const recon = reconcileShares(bins, positions);
    const decimalsX = dlmm.tokenX.mint.decimals;
    const decimalsY = dlmm.tokenY.mint.decimals;
    const epoch = BigInt(clock.epoch.toString());
    const tokInfo = (t: any): TokenInfo => tokenInfoFrom(t, epoch);
    const snap: PoolSnapshot = {
      pool: poolAddress,
      fetchedAt: new Date().toISOString(),
      slots: { positions: posRes.slot, binArrays: binRes.slot, pair: pairInfo.context.slot, limitOrders: posRes.slot },
      attempts: attempt,
      tokenX: { ...tokInfo(dlmm.tokenX), decimals: decimalsX },
      tokenY: { ...tokInfo(dlmm.tokenY), decimals: decimalsY },
      binStep: lbPair.binStep,
      activeId: lbPair.activeId,
      activationType: lbPair.activationType,
      currentPoint: BigInt((lbPair.activationType === 0 ? clock.slot : clock.unixTimestamp).toString()),
      supportLimitOrder,
      feeOnInputSellX: getFeeMode(lbPair, true).feeOnInput,
      feeOnInputSellY: getFeeMode(lbPair, false).feeOnInput,
      bins,
      positions,
      limitOrders,
      unknownAccounts,
      dlmm,
      binArrayAccounts,
    };
    if (recon.mismatchedBins === 0) return snap;
    if (!best || recon.overAttributedBins < best.over || (recon.overAttributedBins === best.over && recon.mismatchedBins < best.mismatched)) {
      best = { snap, over: recon.overAttributedBins, mismatched: recon.mismatchedBins };
    }
  }
  return best!.snap;
}

/** One PositionV2 account (extended positions included) through the SDK's own wrapper. */
export function decodePosition(program: any, pubkey: PublicKey, account: { data: Buffer }): RawPosition {
  const w: any = wrapPosition(program, pubkey, account as any);
  return {
    address: pubkey.toBase58(),
    owner: w.owner().toBase58(),
    operator: w.operator().toBase58(),
    feeOwner: w.feeOwner().toBase58(),
    lockReleasePoint: BigInt(w.lockReleasePoint().toString()),
    lowerBinId: w.lowerBinId().toNumber(),
    upperBinId: w.upperBinId().toNumber(),
    shares: w.liquidityShares().map((s: any) => BigInt(s.toString())),
    lastUpdatedAt: Number(w.lastUpdatedAt().toString()),
  };
}

function decodeLimitOrder(program: any, pubkey: PublicKey, data: Buffer): RawLimitOrder {
  const state: any = decodeAccount(program, "limitOrder", data);
  const base = 8 + LIMIT_ORDER_MIN_SIZE;
  const out: RawLimitOrder = { address: pubkey.toBase58(), owner: state.owner.toBase58(), bins: [] };
  for (let i = 0; i < state.binCount; i++) {
    const off = base + i * LIMIT_ORDER_BIN_DATA_SIZE;
    const slice = data.subarray(off, off + LIMIT_ORDER_BIN_DATA_SIZE);
    if (slice.length < LIMIT_ORDER_BIN_DATA_SIZE) break;
    const bd: any = program.coder.types.decode("limitOrderBinData", slice);
    out.bins.push({ binId: Number(bd.binId), amount: BigInt(bd.amount.toString()), age: Number(bd.age), isAsk: Boolean(bd.isAsk) });
  }
  return out;
}

export interface ShareReconciliation {
  binsWithSupply: number;
  mismatchedBins: number;
  /** bins where position shares exceed supply (should never happen) */
  overAttributedBins: number;
  /** total |supply - sum(shares)| / total supply */
  relativeShareGap: number;
}

export function reconcileShares(bins: Map<number, RawBin>, positions: RawPosition[]): ShareReconciliation {
  const sums = new Map<number, bigint>();
  for (const p of positions) {
    p.shares.forEach((s, i) => {
      if (s === 0n) return;
      const id = p.lowerBinId + i;
      sums.set(id, (sums.get(id) ?? 0n) + s);
    });
  }
  let binsWithSupply = 0, mismatched = 0, over = 0;
  let gap = 0n, total = 0n;
  const ids = new Set([...bins.keys(), ...sums.keys()]);
  for (const id of ids) {
    const supply = bins.get(id)?.liquiditySupply ?? 0n;
    const s = sums.get(id) ?? 0n;
    if (supply > 0n) binsWithSupply++;
    if (supply !== s) mismatched++;
    if (s > supply) over++;
    gap += supply > s ? supply - s : s - supply;
    total += supply;
  }
  return {
    binsWithSupply,
    mismatchedBins: mismatched,
    overAttributedBins: over,
    relativeShareGap: total > 0n ? Number((gap * 1_000_000n) / total) / 1_000_000 : 0,
  };
}
