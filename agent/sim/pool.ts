/**
 * The pool state the simulator fills against: one Meteora DLMM snapshot (src/data/meteora.ts),
 * reduced to what a swap reads (bins, active bin, fee parameters, token terms), plus the
 * withdrawal of a set of owners' liquidity (positions and limit orders) from it.
 *
 * A SimPool is never mutated: withdrawals and our own fills return a new one.
 */
import type { PoolSnapshot, RawBin, RawPosition, RawLimitOrder, TokenInfo } from "../../src/data/meteora.js";

export type { PoolSnapshot, RawBin, TokenInfo };

export interface SimPool {
  pool: string;
  fetchedAt: string;
  /** the latest of the snapshot's read slots */
  slot: number;
  tokenX: TokenInfo;
  tokenY: TokenInfo;
  binStep: number;
  activeId: number;
  /** LbPair static fee parameters (SDK `sParameters`), shared, never mutated */
  sParams: any;
  /** LbPair variable fee state (SDK `vParameters`); copied before every use */
  vParams: any;
  supportLimitOrder: boolean;
  feeOnInputSellX: boolean;
  feeOnInputSellY: boolean;
  /** clock point used for lock evaluation (slot or unix time, per the pool's activation type) */
  currentPoint: bigint;
  /** only bins holding something; bins never mutated in place */
  bins: Map<number, RawBin>;
  /** owners whose liquidity has been removed from this state (empty for a raw snapshot) */
  withdrawn: string[];
}

/** Snapshot time in unix seconds: the default "now" for fee decay, so fills are deterministic. */
export function snapshotSec(s: { fetchedAt: string }): number {
  const t = Date.parse(s.fetchedAt);
  if (!Number.isFinite(t)) throw new Error(`snapshot has no valid fetchedAt: ${s.fetchedAt}`);
  return t / 1000;
}

export function fromSnapshot(snap: PoolSnapshot): SimPool {
  const lbPair: any = (snap.dlmm as any)?.lbPair;
  if (!lbPair?.parameters || !lbPair?.vParameters) throw new Error("snapshot carries no LbPair fee parameters");
  return {
    pool: snap.pool,
    fetchedAt: snap.fetchedAt,
    slot: Math.max(...Object.values(snap.slots ?? { pair: 0 }).map(Number)),
    tokenX: snap.tokenX,
    tokenY: snap.tokenY,
    binStep: snap.binStep,
    activeId: snap.activeId,
    sParams: lbPair.parameters,
    vParams: lbPair.vParameters,
    supportLimitOrder: snap.supportLimitOrder,
    feeOnInputSellX: snap.feeOnInputSellX,
    feeOnInputSellY: snap.feeOnInputSellY,
    currentPoint: snap.currentPoint,
    bins: snap.bins,
    withdrawn: [],
  };
}

/** Gross bin price, token Y per token X in UI units (no fee). Same formula as src/model/build.ts. */
export function binPriceYperX(pool: Pick<SimPool, "binStep" | "tokenX" | "tokenY">, binId: number): number {
  return Math.exp(binId * Math.log1p(pool.binStep / 10_000)) * 10 ** (pool.tokenX.decimals - pool.tokenY.decimals);
}

/**
 * Remove everything `owners` can withdraw: each unlocked position's share of every bin it holds
 * (floor of share × reserve / supply, applied position by position against the running supply, as
 * the program and TailDrop's SDK check, src/validate/sdk.ts withdrawFromBinArrays, do), and their
 * resting limit orders. Locked positions stay. Limit orders: the snapshot keeps one total per bin
 * (open + processed-remaining), so an order's amount is taken from that total.
 */
export function withdrawOwners(pool: SimPool, positions: RawPosition[], limitOrders: RawLimitOrder[], owners: Iterable<string>): SimPool {
  const set = new Set(owners);
  if (set.size === 0) return pool;
  const bins = new Map(pool.bins);
  const edit = (id: number): RawBin | undefined => {
    const b = bins.get(id);
    if (!b) return undefined;
    const c = { ...b };
    bins.set(id, c);
    return c;
  };
  const touched = new Set<number>();
  const mut = (id: number) => (touched.has(id) ? bins.get(id) : (touched.add(id), edit(id)));
  for (const p of positions) {
    if (!set.has(p.owner)) continue;
    if (p.lockReleasePoint > pool.currentPoint) continue;
    p.shares.forEach((s, i) => {
      if (s === 0n) return;
      const b = mut(p.lowerBinId + i);
      if (!b || b.liquiditySupply === 0n) return;
      const sh = s > b.liquiditySupply ? b.liquiditySupply : s;
      const dx = (sh * b.amountX) / b.liquiditySupply, dy = (sh * b.amountY) / b.liquiditySupply;
      b.amountX -= dx;
      b.amountY -= dy;
      b.liquiditySupply -= sh;
    });
  }
  for (const lo of limitOrders) {
    if (!set.has(lo.owner)) continue;
    for (const lb of lo.bins) {
      const b = mut(lb.binId);
      if (!b) continue;
      if (lb.isAsk) b.orderAmountX -= lb.amount < b.orderAmountX ? lb.amount : b.orderAmountX;
      else b.orderAmountY -= lb.amount < b.orderAmountY ? lb.amount : b.orderAmountY;
    }
  }
  return { ...pool, bins, withdrawn: [...pool.withdrawn, ...set] };
}
