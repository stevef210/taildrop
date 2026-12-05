/**
 * Undertow execution simulator: paper fills on Meteora DLMM snapshots that never credit proceeds
 * the pool could not have paid.
 *
 *   simulateEntry(snapshot, order, cfg)          a buy (or sell) decided on `snapshot`, filled on
 *                                                cfg.fillSnapshot (later) or on the same state
 *   simulateExit(position, laterSnapshot, cfg)   sell the whole position on a later snapshot
 *   exitUnderWithdrawals(position, snapshot, k)  the same exit after the k LP wallets whose
 *                                                withdrawal hurts this sale most have withdrawn
 *
 * Every call returns a FillRecord: amounts, fees, price levels, price impact, bins crossed, status
 * and reasons. Deterministic: no clock, network or randomness is read; "now" defaults to the
 * snapshot's own read time.
 *
 * Paper trading and research only. Nothing here signs or sends a transaction. A paper fill is a
 * model of one swap against recorded state, not evidence that a strategy would make money.
 */
import type { PoolSnapshot } from "../../src/data/meteora.js";
import { buildMarket, type Partition } from "../../src/model/build.js";
import { buildEnvelope, worstCoalitionForProceeds, worstProceeds } from "../../src/engine/envelope.js";
import { fromSnapshot, snapshotSec, binPriceYperX, withdrawOwners, type SimPool } from "./pool.js";
import { swapExactIn, type SwapResult, type BinFill } from "./swap.js";
import { networkCost, type NetworkCostConfig, type NetworkCost } from "./costs.js";
import { replaySdkQuote, type SdkQuote } from "./sdk-replay.js";
import { SIM_VERSION } from "./version.js";

export { fromSnapshot, snapshotSec, withdrawOwners } from "./pool.js";
export { swapExactIn, applySwap, transferFee } from "./swap.js";
export { networkCost, WSOL_MINT } from "./costs.js";
export { replaySdkQuote, liveSdkQuote } from "./sdk-replay.js";
export { SIM_VERSION } from "./version.js";
export type { SimPool } from "./pool.js";
export type { SwapResult, BinFill } from "./swap.js";
export type { NetworkCostConfig, NetworkCost } from "./costs.js";

export type BaseToken = "X" | "Y";

export interface Order {
  side: "buy" | "sell";
  /** which pool token is the traded asset (default "X"); the other is the quote token */
  baseToken?: BaseToken;
  /** exact input, raw units: quote token for a buy, base token for a sell */
  amountIn: bigint;
  /** allowed shortfall of the fill against the decision quote, basis points (default 50) */
  slippageBps?: number;
  /** explicit minimum output (raw, as received); overrides slippageBps */
  minOut?: bigint;
}

export interface SimConfig {
  /** decision time, unix seconds (default: the decision snapshot's read time) */
  nowSec?: number;
  /** a later snapshot to fill against: execution delay and quote staleness (default: the decision state) */
  fillSnapshot?: PoolSnapshot | SimPool;
  /** seconds between the fill state's read time and the swap landing (variable-fee decay only; default 0) */
  delaySec?: number;
  network?: NetworkCostConfig;
  /** slippage for exits, basis points (default 50) */
  slippageBps?: number;
  /** CoinGecko (or other off-pool) price, quote UI per base UI; kept as the indicative level only */
  indicativePrice?: number | null;
  /** compute the SDK-quoted level by replaying swapQuote on the decision state (default true) */
  sdkQuote?: boolean;
  /** controller grouping for worst-k withdrawals (default "address": one owner wallet per controller) */
  partition?: Partition;
  /** keep per-bin fill steps in the record (default false) */
  keepSteps?: boolean;
}

/**
 * Price levels, all quote UI per base UI, never mixed:
 *  - indicative: off-pool (CoinGecko), supplied by the caller
 *  - poolSpot: the decision state's active-bin price, no fee
 *  - quoted: the Meteora SDK's swapQuote average on the decision state (pool and transfer fees in)
 *  - fill: the simulated average on the fill state (pool and transfer fees in, network fee out)
 *  - realizable: proceeds per base unit after the worst k withdrawals (exit-under-withdrawals only)
 */
export interface PriceLevels {
  indicative: number | null;
  poolSpot: number;
  poolSpotAtFill: number;
  quoted: number | null;
  fill: number | null;
  realizable: number | null;
}

export type FailureKind = "insufficient-liquidity" | "slippage" | "zero-output" | "invalid-order";

export interface FillRecord {
  kind: "entry" | "exit" | "exit-under-withdrawals";
  /** the simulator version that priced it (agent/sim/version.ts) */
  simVersion: string;
  status: "filled" | "failed";
  failure: FailureKind | null;
  /** why it failed, then notes (stale quote, fee conversion missing, replay unavailable, …) */
  reasons: string[];
  pool: string;
  side: "buy" | "sell";
  baseToken: BaseToken;
  base: { mint: string; decimals: number };
  quote: { mint: string; decimals: number };
  timing: {
    decisionAt: string; decisionSlot: number; decisionSec: number;
    fillAt: string; fillSlot: number; fillSec: number;
    /** fill time minus decision time, seconds */
    delaySec: number;
    slotDelta: number;
    /** active bin at fill minus active bin at decision */
    activeBinMove: number;
  };
  amounts: {
    /** what left the wallet (input token raw); 0 when the transaction failed */
    inRaw: bigint;
    /** what arrived (output token raw), net of transfer fees; 0 when failed */
    outRaw: bigint;
    /** base token bought (+) or sold (−), raw */
    baseDeltaRaw: bigint;
    /** quote token received (+) or paid (−), raw; network fee not included */
    quoteDeltaRaw: bigint;
    /** SDK quote of the output on the decision state (null when not replayed) */
    quotedOutRaw: bigint | null;
    /** the simulator's own output on the decision state */
    simQuotedOutRaw: bigint;
    minOutRaw: bigint;
    /** what the swap would have produced on the fill state, also when it failed */
    attemptedOutRaw: bigint;
    /** pool-side input left without liquidity on the fill state (0 on a full fill) */
    unfilledInRaw: bigint;
  };
  ui: { in: number; out: number; baseDelta: number; quoteDelta: number };
  fees: {
    /** pool fee (LP + protocol), raw, in `poolFeeToken` */
    poolFeeRaw: bigint;
    lpFeeRaw: bigint;
    protocolFeeRaw: bigint;
    poolFeeToken: "base" | "quote";
    /** pool fee in quote UI (base-token fees valued at the fill state's spot) */
    poolFeeQuoteUi: number;
    transferFeeInRaw: bigint;
    transferFeeOutRaw: bigint;
    network: NetworkCost;
  };
  prices: PriceLevels;
  /** cost of the fill against the fill state's spot, fees included: positive = worse than spot */
  priceImpact: number | null;
  /** fill against the decision quote: positive = worse than quoted (staleness plus delay) */
  slippageVsQuote: number | null;
  bins: { crossed: number; start: number | null; end: number | null; steps?: BinFill[] };
  /** exit-under-withdrawals only */
  withdrawal?: WithdrawalInfo;
  /** simulateExit and exit-under-withdrawals only */
  pnl?: PnL;
}

export interface WithdrawalInfo {
  kRequested: number;
  /** k actually applied (no more than the pool has controllers) */
  k: number;
  partition: Partition;
  /** controller ids removed (owner wallets, or linked groups) */
  controllers: string[];
  /** quote UI those controllers held on the sale's side */
  removedQuoteUi: number;
  /** TailDrop's continuous-model worst proceeds for this k (quote UI), null when some k-coalition leaves too little */
  modelProceedsUi: number | null;
  /** exit proceeds with nobody withdrawing, same state and time (quote raw, received) */
  noWithdrawalOutRaw: bigint;
  /** base the sale could not sell after the withdrawal (raw); 0 on a full fill */
  unsoldBaseRaw: bigint;
}

export interface PnL {
  /** quote paid at entry (UI) */
  costQuoteUi: number;
  /** quote received at exit (UI); 0 when the exit failed */
  proceedsQuoteUi: number;
  /** entry + exit network fees in quote UI; null when a fee could not be converted */
  networkQuoteUi: number | null;
  /** proceeds − cost − network fees: what the paper trade actually returned; null if network unknown or exit failed */
  realizedQuoteUi: number | null;
  /** position value at the exit state's pool spot minus cost: a mark, NOT realizable */
  markQuoteUi: number;
}

export interface Position {
  pool: string;
  baseToken: BaseToken;
  base: { mint: string; decimals: number };
  quote: { mint: string; decimals: number };
  /** base held (raw), as received at entry */
  baseRaw: bigint;
  /** quote paid at entry (raw) */
  costQuoteRaw: bigint;
  /** entry network fee */
  entryNetwork: NetworkCost;
  openedAt: string;
}

const isSimPool = (x: PoolSnapshot | SimPool): x is SimPool => (x as SimPool).sParams !== undefined;
const asPool = (x: PoolSnapshot | SimPool): SimPool => (isSimPool(x) ? x : fromSnapshot(x));
const ui = (x: bigint, d: number) => Number(x) / 10 ** d;

function tokens(pool: SimPool, baseToken: BaseToken) {
  const b = baseToken === "X" ? pool.tokenX : pool.tokenY, q = baseToken === "X" ? pool.tokenY : pool.tokenX;
  return { base: { mint: b.mint, decimals: b.decimals }, quote: { mint: q.mint, decimals: q.decimals } };
}

/** Gross active-bin price, quote UI per base UI. */
export function poolSpot(pool: SimPool, baseToken: BaseToken = "X"): number {
  const p = binPriceYperX(pool, pool.activeId);
  return baseToken === "X" ? p : 1 / p;
}

/** Average price quote-per-base of a swap: buy = quote in / base out, sell = quote out / base in. */
function avgPrice(side: "buy" | "sell", inRaw: bigint, outRaw: bigint, t: ReturnType<typeof tokens>): number | null {
  if (inRaw <= 0n || outRaw <= 0n) return null;
  return side === "buy" ? ui(inRaw, t.quote.decimals) / ui(outRaw, t.base.decimals) : ui(outRaw, t.quote.decimals) / ui(inRaw, t.base.decimals);
}

interface Core {
  kind: FillRecord["kind"];
  decision: SimPool;
  fill: SimPool;
  decisionSec: number;
  fillSec: number;
  side: "buy" | "sell";
  baseToken: BaseToken;
  amountIn: bigint;
  slippageBps: number;
  minOut?: bigint;
  cfg: SimConfig;
  /** apply the slippage limit (orders) or not (valuations) */
  enforceMinOut: boolean;
  note?: string;
}

function runCore(c: Core): { rec: FillRecord; swap: SwapResult } {
  const t = tokens(c.decision, c.baseToken);
  const swapForY = (c.baseToken === "X") === (c.side === "sell");
  const reasons: string[] = [];
  let failure: FailureKind | null = null;

  // decision state: the simulator's own quote and the SDK's
  const simQuote = swapExactIn(c.decision, swapForY, c.amountIn, c.decisionSec);
  let sdk: SdkQuote | null = null;
  if (c.cfg.sdkQuote !== false && c.amountIn > 0n) {
    try { sdk = replaySdkQuote(c.decision, swapForY, c.amountIn, c.decisionSec); } catch (e) { reasons.push(`note: SDK quote not replayed (${(e as Error).message.slice(0, 100)})`); }
  }
  const quotedOut = sdk ? sdk.outAmount : null;
  const refOut = quotedOut ?? simQuote.received;
  const minOut = c.minOut ?? (refOut * BigInt(10_000 - Math.max(0, Math.min(10_000, Math.round(c.slippageBps))))) / 10_000n;

  // fill state
  const swap = swapExactIn(c.fill, swapForY, c.amountIn, c.fillSec);
  if (c.amountIn <= 0n) failure = "invalid-order";
  else if (!swap.filled) failure = "insufficient-liquidity";
  else if (swap.received === 0n) failure = "zero-output";
  else if (c.enforceMinOut && swap.received < minOut) failure = "slippage";
  if (failure === "invalid-order") reasons.unshift("invalid-order: amountIn must be positive");
  if (failure === "insufficient-liquidity") reasons.unshift(`insufficient-liquidity: the pool could take ${swap.poolIn} of ${swap.amountIn - swap.transferFeeIn} raw input; an exact-in swap reverts`);
  if (failure === "zero-output") reasons.unshift("zero-output: the input is too small to buy one raw unit");
  if (failure === "slippage") reasons.unshift(`slippage: received ${swap.received} < minimum ${minOut} (${c.minOut !== undefined ? "explicit minOut" : `${c.slippageBps} bps under the ${quotedOut !== null ? "SDK" : "simulated"} decision quote`})`);
  if (c.note) reasons.push(c.note);
  if (sdk && !sdk.noFill && simQuote.filled && sdk.outAmount !== simQuote.received) reasons.push(`note: SDK quote ${sdk.outAmount} differs from the simulator's ${simQuote.received} on the decision state`);

  const ok = failure === null;
  const net = networkCost(c.cfg.network, t.quote.mint);
  if (net.quoteUi === null) reasons.push("note: network fee not converted to quote (set network.solPriceInQuote)");
  const inRaw = ok ? swap.amountIn : 0n, outRaw = ok ? swap.received : 0n;
  const baseDelta = c.side === "buy" ? outRaw : -inRaw, quoteDelta = c.side === "buy" ? -inRaw : outRaw;
  const spotD = poolSpot(c.decision, c.baseToken), spotF = poolSpot(c.fill, c.baseToken);
  const fillPx = ok ? avgPrice(c.side, swap.amountIn, swap.received, t) : null;
  const quotedPx = sdk && !sdk.noFill ? avgPrice(c.side, sdk.consumedIn, sdk.outAmount, t) : null;
  const worse = (px: number | null, ref: number | null) => (px === null || ref === null ? null : c.side === "sell" ? 1 - px / ref : px / ref - 1);
  // the pool fee is on the input token (feeOn "in") or the output; input is quote for a buy
  const feeIsQuote = (swap.feeOn === "in") === (c.side === "buy");
  const poolFee = swap.lpFee + swap.protocolFee;
  const rec: FillRecord = {
    kind: c.kind,
    simVersion: SIM_VERSION,
    status: ok ? "filled" : "failed",
    failure,
    reasons,
    pool: c.decision.pool,
    side: c.side,
    baseToken: c.baseToken,
    ...t,
    timing: {
      decisionAt: c.decision.fetchedAt, decisionSlot: c.decision.slot, decisionSec: c.decisionSec,
      fillAt: c.fill.fetchedAt, fillSlot: c.fill.slot, fillSec: c.fillSec,
      delaySec: c.fillSec - c.decisionSec,
      slotDelta: c.fill.slot - c.decision.slot,
      activeBinMove: c.fill.activeId - c.decision.activeId,
    },
    amounts: {
      inRaw, outRaw, baseDeltaRaw: baseDelta, quoteDeltaRaw: quoteDelta,
      quotedOutRaw: quotedOut, simQuotedOutRaw: simQuote.received, minOutRaw: minOut,
      attemptedOutRaw: swap.received, unfilledInRaw: swap.unfilledIn,
    },
    ui: {
      in: ui(inRaw, c.side === "buy" ? t.quote.decimals : t.base.decimals),
      out: ui(outRaw, c.side === "buy" ? t.base.decimals : t.quote.decimals),
      baseDelta: ui(baseDelta, t.base.decimals),
      quoteDelta: ui(quoteDelta, t.quote.decimals),
    },
    fees: {
      poolFeeRaw: ok ? poolFee : 0n, lpFeeRaw: ok ? swap.lpFee : 0n, protocolFeeRaw: ok ? swap.protocolFee : 0n,
      poolFeeToken: feeIsQuote ? "quote" : "base",
      poolFeeQuoteUi: ok ? (feeIsQuote ? ui(poolFee, t.quote.decimals) : ui(poolFee, t.base.decimals) * spotF) : 0,
      transferFeeInRaw: ok ? swap.transferFeeIn : 0n, transferFeeOutRaw: ok ? swap.transferFeeOut : 0n,
      network: net,
    },
    prices: {
      indicative: c.cfg.indicativePrice ?? null,
      poolSpot: spotD, poolSpotAtFill: spotF,
      quoted: quotedPx, fill: fillPx, realizable: null,
    },
    priceImpact: worse(fillPx, spotF),
    slippageVsQuote: worse(fillPx, quotedPx),
    bins: { crossed: swap.steps.length, start: swap.startBin, end: swap.endBin, ...(c.cfg.keepSteps ? { steps: swap.steps } : {}) },
  };
  return { rec, swap };
}

function times(decision: SimPool, cfg: SimConfig, fill: SimPool) {
  const decisionSec = cfg.nowSec ?? snapshotSec(decision);
  const fillBase = cfg.fillSnapshot ? snapshotSec(fill) : decisionSec;
  const note = fillBase < decisionSec ? "note: the fill state was read before the decision time; its fee decay is taken at the decision time" : undefined;
  return { decisionSec, fillSec: Math.max(fillBase, decisionSec) + Math.max(0, cfg.delaySec ?? 0), note };
}

/** A paper entry: the order is decided (quoted, minimum output set) on `snapshot` and filled on cfg.fillSnapshot or the same state. */
export function simulateEntry(snapshot: PoolSnapshot | SimPool, order: Order, cfg: SimConfig = {}): FillRecord {
  const decision = asPool(snapshot);
  const fill = cfg.fillSnapshot ? asPool(cfg.fillSnapshot) : decision;
  if (fill.pool !== decision.pool) throw new Error("fillSnapshot is a different pool");
  const { decisionSec, fillSec, note } = times(decision, cfg, fill);
  return runCore({
    kind: "entry", decision, fill, decisionSec, fillSec, note,
    side: order.side, baseToken: order.baseToken ?? "X", amountIn: order.amountIn,
    slippageBps: order.slippageBps ?? 50, minOut: order.minOut, cfg, enforceMinOut: true,
  }).rec;
}

/** The position a filled buy opens. */
export function positionFromEntry(fill: FillRecord): Position {
  if (fill.status !== "filled" || fill.side !== "buy") throw new Error("a position opens only from a filled buy");
  return {
    pool: fill.pool, baseToken: fill.baseToken, base: fill.base, quote: fill.quote,
    baseRaw: fill.amounts.outRaw, costQuoteRaw: fill.amounts.inRaw, entryNetwork: fill.fees.network, openedAt: fill.timing.fillAt,
  };
}

function pnlOf(position: Position, rec: FillRecord, exitPool: SimPool): PnL {
  const cost = ui(position.costQuoteRaw, position.quote.decimals);
  const proceeds = ui(rec.amounts.outRaw, position.quote.decimals);
  const a = position.entryNetwork.quoteUi, b = rec.fees.network.quoteUi;
  const network = a === null || b === null ? null : a + b;
  const exited = rec.status === "filled" || (rec.kind === "exit-under-withdrawals" && rec.amounts.outRaw > 0n);
  return {
    costQuoteUi: cost,
    proceedsQuoteUi: proceeds,
    networkQuoteUi: network,
    realizedQuoteUi: exited && network !== null ? proceeds - cost - network : null,
    markQuoteUi: ui(position.baseRaw, position.base.decimals) * poolSpot(exitPool, position.baseToken) - cost,
  };
}

/** Sell the whole position on a later snapshot (filled on cfg.fillSnapshot if given). PnL is the realized exit, not the mark. */
export function simulateExit(position: Position, laterSnapshot: PoolSnapshot | SimPool, cfg: SimConfig = {}): FillRecord {
  const decision = asPool(laterSnapshot);
  if (decision.pool !== position.pool) throw new Error("snapshot is a different pool from the position's");
  const fill = cfg.fillSnapshot ? asPool(cfg.fillSnapshot) : decision;
  const { decisionSec, fillSec, note } = times(decision, cfg, fill);
  const { rec } = runCore({
    kind: "exit", decision, fill, decisionSec, fillSec, note,
    side: "sell", baseToken: position.baseToken, amountIn: position.baseRaw,
    slippageBps: cfg.slippageBps ?? 50, cfg, enforceMinOut: true,
  });
  rec.pnl = pnlOf(position, rec, fill);
  if (rec.status === "failed") rec.reasons.push("note: exit failed; the position stays open and only network fees were spent");
  return rec;
}

/**
 * The exit priced after the worst k LP withdrawals: the k controllers (owner wallets by default)
 * whose withdrawal leaves this sale the least proceeds, found exactly on TailDrop's continuous bin
 * model (src/engine/envelope.ts, worstCoalitionForProceeds), are removed from the snapshot's bins
 * and the sale is filled on what remains, in integer units. When the remaining liquidity cannot
 * take the whole position the record is "failed" and `realizable` prices the part that would sell;
 * the rest is `unsoldBaseRaw`. No slippage limit applies: this is a valuation, not an order.
 */
export function exitUnderWithdrawals(position: Position, snapshot: PoolSnapshot, k: number, cfg: SimConfig = {}): FillRecord {
  return realizableCurve(position, snapshot, k, cfg, [k])[0];
}

/** exitUnderWithdrawals for k = 0..maxK (or the listed ks), sharing one model build. */
function modelBoundCore(snapshot: PoolSnapshot, baseToken: BaseToken, qUi: number, maxK: number, cfg: SimConfig) {
  const nowSec = cfg.nowSec ?? snapshotSec(snapshot);
  const partition: Partition = cfg.partition ?? "address";
  const built = buildMarket(snapshot, { side: baseToken === "X" ? "sellX" : "sellY", partition, unknown: "fixed", nowSec });
  const n = built.market.controllers.length;
  const kMax = Math.min(maxK, n);
  const env = buildEnvelope(built.market, { maxK: kMax });
  const V = worstProceeds(env, qUi);
  return { built, env, V, n, kMax, partition };
}

export interface ModelBound {
  /** sold amount, base UI */
  q: number;
  /** V[k] = worst proceeds (quote UI) after the worst k controllers withdraw, k = 0..min(maxK, controllers); null where q cannot be sold */
  V: (number | null)[];
  /** controllers on the sell side */
  controllers: number;
  /** the coalition behind each V[k] (controller ids) */
  witness: string[][];
}

/**
 * The continuous-model bound behind exitUnderWithdrawals, at an exact UI size (no integer rounding of q).
 * V[k] = min over coalitions of size k of the proceeds of selling q, on TailDrop's bin model (src/engine/envelope.ts).
 */
export function modelBound(snapshot: PoolSnapshot, baseToken: BaseToken, qUi: number, maxK: number, cfg: SimConfig = {}): ModelBound {
  if (!(maxK >= 0) || !Number.isInteger(maxK)) throw new Error("k must be a non-negative integer");
  const { built, env, V, n, kMax } = modelBoundCore(snapshot, baseToken, qUi, maxK, cfg);
  const witness = Array.from({ length: kMax + 1 }, (_, k) => (k > 0 && V[k] != null ? worstCoalitionForProceeds(env, qUi, k) : []).map((i) => built.controllers[i].id));
  return { q: qUi, V: Array.from({ length: kMax + 1 }, (_, k) => (V[k] == null || !Number.isFinite(V[k] as number) ? null : (V[k] as number))), controllers: n, witness };
}

export function realizableCurve(position: Position, snapshot: PoolSnapshot, maxK: number, cfg: SimConfig = {}, ks?: number[]): FillRecord[] {
  if (!(maxK >= 0) || !Number.isInteger(maxK)) throw new Error("k must be a non-negative integer");
  if (snapshot.pool !== position.pool) throw new Error("snapshot is a different pool from the position's");
  if (!Array.isArray((snapshot as any).positions)) throw new Error("exitUnderWithdrawals needs a PoolSnapshot with positions, not a SimPool");
  const pool = fromSnapshot(snapshot);
  const nowSec = cfg.nowSec ?? snapshotSec(snapshot);
  const q = ui(position.baseRaw, position.base.decimals);
  const { built, env, V, n, kMax, partition } = modelBoundCore(snapshot, position.baseToken, q, maxK, cfg);
  const swapForY = position.baseToken === "X";
  const none = swapExactIn(pool, swapForY, position.baseRaw, nowSec);
  const t = tokens(pool, position.baseToken);
  const out: FillRecord[] = [];
  for (const kReq of ks ?? Array.from({ length: maxK + 1 }, (_, i) => i)) {
    const kk = Math.min(kReq, kMax);
    const idx = kk > 0 ? worstCoalitionForProceeds(env, q, kk) : [];
    const owners = new Set<string>();
    let removedQuote = 0;
    for (const i of idx) { for (const a of built.controllers[i].addresses) owners.add(a); removedQuote += built.controllers[i].quoteValue; }
    const state = withdrawOwners(pool, snapshot.positions, snapshot.limitOrders, owners);
    const { rec, swap } = runCore({
      kind: "exit-under-withdrawals", decision: state, fill: state, decisionSec: nowSec, fillSec: nowSec,
      side: "sell", baseToken: position.baseToken, amountIn: position.baseRaw, slippageBps: 0, cfg: { ...cfg, sdkQuote: cfg.sdkQuote ?? false }, enforceMinOut: false,
    });
    // a partial sale is what the exit could realize; report it even though the exact-in swap reverts
    const soldRaw = swap.consumedIn;
    if (!swap.filled && swap.received > 0n) {
      rec.amounts.outRaw = swap.received;
      rec.amounts.inRaw = soldRaw;
      rec.amounts.baseDeltaRaw = -soldRaw;
      rec.amounts.quoteDeltaRaw = swap.received;
      rec.ui = { in: ui(soldRaw, t.base.decimals), out: ui(swap.received, t.quote.decimals), baseDelta: -ui(soldRaw, t.base.decimals), quoteDelta: ui(swap.received, t.quote.decimals) };
      // the fees the part that sold paid (runCore zeroes them on a failed record): pool fee, and the transfer fees on
      // the input actually sent (soldRaw, grossed up from the pool input) and on the output
      const poolFee = swap.lpFee + swap.protocolFee;
      rec.fees = {
        ...rec.fees,
        poolFeeRaw: poolFee, lpFeeRaw: swap.lpFee, protocolFeeRaw: swap.protocolFee,
        poolFeeQuoteUi: rec.fees.poolFeeToken === "quote" ? ui(poolFee, t.quote.decimals) : ui(poolFee, t.base.decimals) * rec.prices.poolSpotAtFill,
        transferFeeInRaw: soldRaw - swap.poolIn, transferFeeOutRaw: swap.transferFeeOut,
      };
      rec.reasons.push(`note: only ${soldRaw} of ${position.baseRaw} raw base would sell after ${kk} withdrawals; realizable prices that part and PnL counts the unsold rest at zero`);
    }
    rec.prices.realizable = avgPrice("sell", rec.amounts.inRaw, rec.amounts.outRaw, t);
    if (kReq > kk) rec.reasons.push(`note: k = ${kReq} requested, the pool has ${n} controllers on this side`);
    rec.withdrawal = {
      kRequested: kReq, k: kk, partition,
      controllers: idx.map((i) => built.controllers[i].id),
      removedQuoteUi: removedQuote,
      modelProceedsUi: V[kk] ?? null,
      noWithdrawalOutRaw: none.received,
      unsoldBaseRaw: swap.filled ? 0n : position.baseRaw - soldRaw,
    };
    rec.pnl = pnlOf(position, rec, state);
    out.push(rec);
  }
  return out;
}

/** JSON-safe copy of a record (bigint → decimal string). */
export function toJSONSafe<T>(x: T): unknown {
  return JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}
