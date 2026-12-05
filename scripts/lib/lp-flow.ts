/**
 * Per-bin LP flow for the collector (docs/research/QUANT-ANOMALIES.md, F2 and roadmap item 1).
 *
 * A DLMM bin trades at one fixed price p_b, and the LP fee is credited to positions, not to the bin
 * reserves. So the bin's liquidity valued at its own price,
 *
 *     M_b = p_b · x_b + y_b        (token-Y units; p_b = (1 + binStep/10⁴)^b · 10^(decX − decY))
 *
 * (Meteora's documented bin liquidity L = P·x + y) does not change when a swap goes through the bin.
 * It changes only when liquidity is added or removed. On the two full panel reads of 2026-12-03, 87
 * pools whose position shares did not change (56 of them traded through bins) changed M by at most
 * 1.1e-6 relative in total and 4e-7 in any one bin (research/quant/check-lp-flow.ts). ΔM_b between two
 * bin-array reads is therefore the net LP flow per bin, with no position reads. Limit orders are kept
 * apart: M uses amountX/amountY only, and resting order value is a separate scalar.
 *
 * The collector writes, per pool row:
 *   - flow: sparse ΔM_b against the previous capture of the same pool in this collector run;
 *   - a full profile ("anchor") on the pool's first capture of the run and on cycles at 00/06/12/18 UTC,
 *     so readers can rebuild M after a restart.
 * Bin ids are delta-encoded (first id absolute, then differences), and values are rounded to 7
 * significant digits.
 */

export const LP_FLOW_VERSION = 1;
/**
 * A bin's ΔM below TOL · max(total before, total after) is not written. On the panel pair, swaps alone
 * left up to 4e-7 per bin in four tight-step pools (1-10 bps bins, rounding in the swap), so 1e-6 keeps
 * swap noise out. That is about $0.10 in a $100K pool.
 */
export const FLOW_TOL = 1e-6;
/** sale bands for the in-band net flow (match the collector's EPS) */
export const FLOW_BANDS = [0.02, 0.05, 0.1] as const;

export interface BinLike { amountX: bigint; amountY: bigint; orderAmountX?: bigint; orderAmountY?: bigint }
export interface SnapLike {
  binStep: number;
  activeId: number;
  tokenX: { decimals: number };
  tokenY: { decimals: number };
  bins: Map<number, BinLike>;
}

/** M profile: sorted bin ids with M_b > 0, in token-Y units. */
export interface Profile { binStep: number; ids: number[]; m: number[]; total: number }

const sig = (x: number, d = 7) => (Number.isFinite(x) ? Number(x.toPrecision(d)) : null);

export function binPrice(binStep: number, id: number, decX: number, decY: number): number {
  return Math.pow(1 + binStep / 1e4, id) * Math.pow(10, decX - decY);
}

export function profileOf(s: SnapLike): Profile & { orders: number } {
  const dx = s.tokenX.decimals, dy = s.tokenY.decimals;
  const ids: number[] = [], m: number[] = [];
  let total = 0, orders = 0;
  for (const id of [...s.bins.keys()].sort((a, b) => a - b)) {
    const b = s.bins.get(id)!;
    const p = binPrice(s.binStep, id, dx, dy);
    const v = (Number(b.amountX) / 10 ** dx) * p + Number(b.amountY) / 10 ** dy;
    if (v > 0) { ids.push(id); m.push(v); total += v; }
    orders += (Number(b.orderAmountX ?? 0n) / 10 ** dx) * p + Number(b.orderAmountY ?? 0n) / 10 ** dy;
  }
  return { binStep: s.binStep, ids, m, total, orders };
}

export function deltaEncode(ids: number[]): number[] {
  return ids.map((id, i) => (i === 0 ? id : id - ids[i - 1]));
}
export function deltaDecode(enc: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < enc.length; i++) out.push(i === 0 ? enc[0] : out[i - 1] + enc[i]);
  return out;
}

/** W1 between the two normalised profiles, in log-price units (bins × ln(1 + binStep/10⁴)). */
export function w1(a: Profile, b: Profile): number | null {
  if (!(a.total > 0) || !(b.total > 0)) return null;
  const keys = [...new Set([...a.ids, ...b.ids])].sort((x, y) => x - y);
  const ma = new Map(a.ids.map((id, i) => [id, a.m[i] / a.total]));
  const mb = new Map(b.ids.map((id, i) => [id, b.m[i] / b.total]));
  let cdf = 0, acc = 0;
  for (let i = 0; i < keys.length - 1; i++) {
    cdf += (ma.get(keys[i]) ?? 0) - (mb.get(keys[i]) ?? 0);
    acc += Math.abs(cdf) * (keys[i + 1] - keys[i]);
  }
  return acc * Math.log1p(a.binStep / 1e4);
}

/** Bins of the sale band: selling X uses bins at and below the active bin, selling Y bins at and above it. */
export function inBand(id: number, activeId: number, binStep: number, side: "sellX" | "sellY", eps: number): boolean {
  const width = Math.log(1 / (1 - eps)) / Math.log1p(binStep / 1e4);
  return side === "sellX" ? id <= activeId && id >= activeId - width : id >= activeId && id <= activeId + width;
}

export interface Flow {
  /** sum of positive ΔM (added liquidity), token-Y units */
  in: number | null;
  /** sum of |negative ΔM| (removed liquidity), token-Y units */
  out: number | null;
  net: number | null;
  /** W1 between the normalised profiles, log-price units */
  w1: number | null;
  /** net ΔM inside the sale band at the current active bin, per eps */
  band: Record<string, number | null>;
  /** bins written */
  n: number;
  /** delta-encoded bin ids and their ΔM, token-Y units */
  ids: number[];
  dm: Array<number | null>;
}

export function flowBetween(prev: Profile, cur: Profile, activeId: number, side: "sellX" | "sellY"): Flow {
  const pm = new Map(prev.ids.map((id, i) => [id, prev.m[i]]));
  const cm = new Map(cur.ids.map((id, i) => [id, cur.m[i]]));
  const keys = [...new Set([...prev.ids, ...cur.ids])].sort((a, b) => a - b);
  const tol = FLOW_TOL * Math.max(prev.total, cur.total);
  let inc = 0, out = 0;
  const ids: number[] = [], dm: number[] = [];
  const band: Record<string, number> = Object.fromEntries(FLOW_BANDS.map((e) => [String(e), 0]));
  for (const id of keys) {
    const d = (cm.get(id) ?? 0) - (pm.get(id) ?? 0);
    if (!(Math.abs(d) > tol)) continue;
    ids.push(id); dm.push(d);
    if (d > 0) inc += d; else out -= d;
    for (const e of FLOW_BANDS) if (inBand(id, activeId, cur.binStep, side, e)) band[String(e)] += d;
  }
  return {
    in: sig(inc), out: sig(out), net: sig(inc - out), w1: sig(w1(prev, cur) ?? NaN, 6),
    band: Object.fromEntries(Object.entries(band).map(([k, v]) => [k, sig(v)])),
    n: ids.length, ids: deltaEncode(ids), dm: dm.map((x) => sig(x)),
  };
}

/** Rebuild a profile from an anchor written by the collector. */
export function profileFromAnchor(binStep: number, anchor: { ids: number[]; m: Array<number | null> }): Profile {
  const ids = deltaDecode(anchor.ids);
  const m = anchor.m.map((x) => x ?? 0);
  return { binStep, ids, m, total: m.reduce((s, v) => s + v, 0) };
}

/** Apply a written flow to a profile (anchor + flows → later profile, up to the 7-digit rounding). */
export function applyFlow(p: Profile, flow: Pick<Flow, "ids" | "dm">): Profile {
  const mp = new Map(p.ids.map((id, i) => [id, p.m[i]]));
  deltaDecode(flow.ids).forEach((id, i) => mp.set(id, (mp.get(id) ?? 0) + (flow.dm[i] ?? 0)));
  const ids = [...mp.keys()].filter((id) => (mp.get(id) ?? 0) > 0).sort((a, b) => a - b);
  const m = ids.map((id) => mp.get(id)!);
  return { binStep: p.binStep, ids, m, total: m.reduce((s, v) => s + v, 0) };
}

/** The field the collector writes on a pool row. */
export interface LpFlowField {
  v: number;
  unit: "tokenY";
  /** USD per token Y at this row (null without a CoinGecko price) */
  yUsd: number | null;
  total: number | null;
  /** resting limit-order value at bin prices, token-Y units (not part of M) */
  orders: number | null;
  /** previous capture of this pool in the same collector run, or null (first capture: no flow) */
  prev: { cycle: string; slot: number } | null;
  flow: Flow | null;
  /** full profile on anchor rows: delta-encoded ids and M values */
  anchor?: { ids: number[]; m: Array<number | null> };
}

/** anchors: the pool's first capture in a run, and every cycle at 00:00 / 06:00 / 12:00 / 18:00 UTC */
export const isAnchorCycle = (cycleId: string) => /T(00|06|12|18):00:00/.test(cycleId);

export function lpFlowField(cur: Profile & { orders: number }, prev: { cycle: string; slot: number; profile: Profile } | undefined,
  opts: { cycleId: string; activeId: number; side: "sellX" | "sellY"; yUsd: number | null }): LpFlowField {
  const field: LpFlowField = {
    v: LP_FLOW_VERSION, unit: "tokenY", yUsd: opts.yUsd === null ? null : sig(opts.yUsd),
    total: sig(cur.total), orders: sig(cur.orders),
    prev: prev ? { cycle: prev.cycle, slot: prev.slot } : null,
    flow: prev && prev.profile.binStep === cur.binStep ? flowBetween(prev.profile, cur, opts.activeId, opts.side) : null,
  };
  if (!prev || isAnchorCycle(opts.cycleId)) field.anchor = { ids: deltaEncode(cur.ids), m: cur.m.map((x) => sig(x)) };
  return field;
}
