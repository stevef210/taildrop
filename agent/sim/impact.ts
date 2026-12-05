/**
 * Carried market impact for multi-observation paper execution (docs/agent/MARKET-IMPACT.md).
 *
 * Today every slice of a split or delayed sale is filled on the next *recorded* pool state, as if our own
 * earlier simulated slices had never happened (a reset). This module carries our own earlier flow into the
 * later state, with a persistence ρ ∈ [0, 1] per observation interval:
 *
 *   ρ = 0   reset: the recorded state as is (today's fills, bit for bit)
 *   ρ = 1   our impact fully persists into the next observation
 *   0<ρ<1   partial replenishment: a fraction 1 − ρ of our flow was offset by counter-flow (arbitrage) per interval
 *
 * How a depletion is mapped onto a later state whose bins differ: by flow, not by bin. Our earlier slice is
 * re-expressed as the order flow that caused it (`amountIn` of the input token, scaled by ρ^steps) and that flow
 * is swapped again through the later state's own bins, from that state's active bin, with the simulator's
 * integer swap (swapExactIn) and applied to the reserves (applySwap). If the price moved, the replay starts at the
 * new price; if LPs pulled the bins we hit, the replay walks deeper; if they added, it moves the price less.
 * Every carried state is the result of a real swap on a recorded state, so it is a valid protocol state: no
 * negative reserve, X only above the new active bin and Y only below it (when the recorded state was so), and
 * the reserves change by exactly the replay's input (net of the pool fee when the fee is on input) and output.
 * Whole states are never interpolated.
 *
 * The variable-fee state is kept as recorded (the replay does not raise the volatility accumulator): one
 * observation interval (30 min in the soak) is far longer than DLMM's decay period, so a volatility bump from a
 * swap one interval earlier has decayed by the time the next slice lands.
 *
 * Paper only: nothing here signs or sends anything.
 */
import type { PoolSnapshot } from "../../src/data/meteora.js";
import { fromSnapshot, snapshotSec, withdrawOwners, type SimPool } from "./pool.js";
import { swapExactIn, applySwap } from "./swap.js";
import { simulateEntry, type BaseToken, type FillRecord, type SimConfig } from "./index.js";

// ---------- persistence ----------

/** The fraction of a flow `steps` observation intervals old that is still in the pool: ρ^steps (steps 0 → 1: same state). */
export function persistence(rho: number, steps: number): number {
  if (!(rho >= 0 && rho <= 1)) throw new Error(`persistence: rho must be in [0, 1], got ${rho}`);
  if (!Number.isInteger(steps) || steps < 0) throw new Error(`persistence: steps must be a non-negative integer, got ${steps}`);
  if (steps === 0) return 1;
  return rho === 0 ? 0 : rho ** steps;
}

const SCALE = 1_000_000_000n;
/** floor(x · f) for f ∈ [0, 1], with f taken to 1e-9; exact at f = 0 and f = 1. */
export function scaleRaw(x: bigint, f: number): bigint {
  if (!(f >= 0 && f <= 1)) throw new Error(`scaleRaw: fraction must be in [0, 1], got ${f}`);
  if (f === 0) return 0n;
  if (f === 1) return x;
  return (x * BigInt(Math.round(f * 1e9))) / SCALE;
}

// ---------- generic carry ----------

/** One of our own earlier swaps, as order flow: `amountIn` raw of the input token, landed on observation `obs`. */
export interface OwnFlow { obs: number; swapForY: boolean; amountIn: bigint }

/** A pool model in which a flow can be replayed (the DLMM simulator, or the constant-product toy in tests). */
export interface FlowModel<S> { replay(state: S, swapForY: boolean, amountIn: bigint, atSec: number): S }

export interface CarriedFlow extends OwnFlow { steps: number; fraction: number; carriedIn: bigint }

/**
 * `state` (recorded at observation `obs`) with our own earlier flows carried into it: each flow that landed on
 * observation f ≤ obs is replayed with ρ^(obs − f) of its input, oldest first. ρ = 0 returns `state` itself
 * (the same object) unless a flow landed on the same observation, which always chains in full.
 */
export function carryFlows<S>(model: FlowModel<S>, state: S, prior: OwnFlow[], obs: number, rho: number, atSec: number): { state: S; carried: CarriedFlow[] } {
  let s = state;
  const carried: CarriedFlow[] = [];
  for (const f of prior) {
    if (f.obs > obs) throw new Error(`carryFlows: a flow on observation ${f.obs} cannot be carried back to observation ${obs}`);
    const steps = obs - f.obs;
    const fraction = persistence(rho, steps);
    const carriedIn = scaleRaw(f.amountIn, fraction);
    carried.push({ ...f, steps, fraction, carriedIn });
    if (carriedIn > 0n) s = model.replay(s, f.swapForY, carriedIn, atSec);
  }
  return { state: s, carried };
}

// ---------- DLMM ----------

/**
 * Replay a flow on a DLMM SimPool: the simulator's integer swap from the state's own active bin, applied to its
 * reserves (applySwap); the recorded variable-fee state is kept. When the state cannot take the whole flow, the
 * part it can take is applied (that side of the book is then empty).
 */
export const dlmmFlowModel: FlowModel<SimPool> = {
  replay(pool, swapForY, amountIn, atSec) {
    if (amountIn <= 0n) return pool;
    const r = swapExactIn(pool, swapForY, amountIn, atSec);
    const next = applySwap(pool, r);
    return next === pool ? pool : { ...next, vParams: pool.vParams };
  },
};

/**
 * Protocol-state checks for a SimPool: no negative reserve or order amount; no token X in a bin below the active
 * bin and no token Y above it (market-making reserves; limit orders are not checked for side). Returns the issues.
 */
export function poolStateIssues(pool: SimPool): string[] {
  const out: string[] = [];
  for (const b of pool.bins.values()) {
    if (b.amountX < 0n || b.amountY < 0n || b.orderAmountX < 0n || b.orderAmountY < 0n || b.liquiditySupply < 0n) out.push(`bin ${b.binId}: negative amount`);
    if (b.binId < pool.activeId && b.amountX > 0n) out.push(`bin ${b.binId}: X below the active bin ${pool.activeId}`);
    if (b.binId > pool.activeId && b.amountY > 0n) out.push(`bin ${b.binId}: Y above the active bin ${pool.activeId}`);
  }
  return out;
}

/** Totals of a pool's reserves (market making plus limit orders), raw. */
export function poolTotals(pool: SimPool): { x: bigint; y: bigint } {
  let x = 0n, y = 0n;
  for (const b of pool.bins.values()) { x += b.amountX + b.orderAmountX; y += b.amountY + b.orderAmountY; }
  return { x, y };
}

// ---------- schedules ----------

/** One slice of a sale: decided on observation `obs`, filled on `fillObs` (default: the same observation). */
export interface ScheduleSlice { obs: number; fillObs?: number; amountIn: bigint }

/** LP flight: after our earlier slices, the one owner (of the `candidates` largest on the sale side) whose exit hurts the next slice most withdraws. */
export interface LpFlight { candidates?: number }

export interface ScheduleInput {
  /** observation 0 is the decision state, then the following observations of the same pool, oldest first */
  snapshots: Array<PoolSnapshot | SimPool>;
  /** sold token (default "X") */
  baseToken?: BaseToken;
  slices: ScheduleSlice[];
  /** shortfall allowed against each slice's decision quote, bps (default 50) */
  slippageBps?: number;
  /** seconds from an observation's read time to the swap landing (default 2, as in branches.ts) */
  latencySec?: number;
  /** decision time of observation 0, unix seconds (default its read time) */
  decisionSec?: number;
  /** persistence of our own flow per observation interval, in [0, 1] */
  rho: number;
  /** adverse case: LP flight before every slice that follows one of ours (needs PoolSnapshots with positions) */
  lpFlight?: LpFlight | null;
  /** passed to every simulateEntry call (network fees, SDK quote replay, indicative price) */
  cfg?: Pick<SimConfig, "network" | "sdkQuote" | "indicativePrice">;
}

export interface SliceTrace {
  slice: number;
  obs: number;
  fillObs: number;
  /** our earlier flows carried into the fill state */
  carried: CarriedFlow[];
  /** owner whose withdrawal was applied (lpFlight only) */
  withdrawnOwner: string | null;
  /** active bin of the recorded fill state and of the state the slice was filled on */
  recordedActiveId: number;
  carriedActiveId: number;
}

export interface ScheduleResult {
  rho: number;
  lpFlight: boolean;
  fills: FillRecord[];
  trace: SliceTrace[];
  status: "filled" | "partial" | "failed";
  /** base sold and quote received, raw (failed slices count zero) */
  soldRaw: bigint;
  receivedRaw: bigint;
  /** base planned, raw */
  plannedRaw: bigint;
}

const asPool = (x: PoolSnapshot | SimPool): SimPool => ((x as SimPool).sParams !== undefined ? (x as SimPool) : fromSnapshot(x as PoolSnapshot));
const hasPositions = (x: PoolSnapshot | SimPool): x is PoolSnapshot => Array.isArray((x as PoolSnapshot).positions);

/** The worst single-owner withdrawal for a sale of `amountIn` on `pool`, among the `n` owners holding most of the sale side. */
function lpFlightState(pool: SimPool, snap: PoolSnapshot, swapForY: boolean, amountIn: bigint, atSec: number, n: number): { pool: SimPool; owner: string | null } {
  const value = new Map<string, bigint>();
  for (const p of snap.positions) {
    if (p.lockReleasePoint > pool.currentPoint) continue;
    let v = 0n;
    p.shares.forEach((s, i) => {
      if (s === 0n) return;
      const id = p.lowerBinId + i;
      if (swapForY ? id > pool.activeId : id < pool.activeId) return;
      const b = pool.bins.get(id);
      if (!b || b.liquiditySupply === 0n) return;
      v += (s * (swapForY ? b.amountY : b.amountX)) / b.liquiditySupply;
    });
    if (v > 0n) value.set(p.owner, (value.get(p.owner) ?? 0n) + v);
  }
  const top = [...value].sort((a, b) => (a[1] === b[1] ? (a[0] < b[0] ? -1 : 1) : a[1] > b[1] ? -1 : 1)).slice(0, n).map(([o]) => o);
  let best: { pool: SimPool; owner: string | null; out: bigint } = { pool, owner: null, out: swapExactIn(pool, swapForY, amountIn, atSec).received };
  for (const o of top) {
    const w = withdrawOwners(pool, snap.positions, snap.limitOrders, [o]);
    const r = swapExactIn(w, swapForY, amountIn, atSec);
    const out = r.filled ? r.received : -1n; // a sale the pool can no longer take is the worst case
    if (out < best.out) best = { pool: w, owner: o, out };
  }
  return { pool: best.pool, owner: best.owner };
}

/**
 * Fill a sale schedule with our own earlier slices carried at persistence ρ. With ρ = 0 and no LP flight every
 * fill equals, bit for bit, the simulateEntry call branches.ts makes for the same slice (decision on
 * observation `obs` at its read time, or `decisionSec` for observation 0; landing `latencySec` later; filled on
 * `fillObs` when it differs). A slice's decision state carries the flows that landed before its decision
 * observation; its fill state carries the flows that landed before its fill observation (and earlier slices on
 * the same observation, in full). Slices are filled in order of fill observation (stable).
 */
export function simulateSchedule(input: ScheduleInput): ScheduleResult {
  const { snapshots, slices, rho } = input;
  persistence(rho, 1);
  if (!snapshots.length) throw new Error("simulateSchedule: no snapshots");
  const pool0 = asPool(snapshots[0]);
  for (const s of snapshots) if (asPool(s).pool !== pool0.pool) throw new Error("simulateSchedule: snapshots of different pools");
  const baseToken = input.baseToken ?? "X";
  const swapForY = baseToken === "X";
  const latencySec = input.latencySec ?? 2;
  const slippageBps = input.slippageBps ?? 50;
  const decisionSec = input.decisionSec ?? snapshotSec(pool0);
  const pools = snapshots.map(asPool);
  const readSec = (i: number) => (i === 0 ? decisionSec : snapshotSec(pools[i]));
  const order = slices.map((s, i) => ({ ...s, fillObs: s.fillObs ?? s.obs, i })).sort((a, b) => a.fillObs - b.fillObs || a.i - b.i);
  for (const s of order) {
    if (s.amountIn <= 0n) throw new Error("simulateSchedule: slice amounts must be positive");
    if (s.fillObs < s.obs) throw new Error("simulateSchedule: a slice cannot fill before it is decided");
    if (s.fillObs >= pools.length) throw new Error(`simulateSchedule: slice needs observation ${s.fillObs}; ${pools.length} given`);
  }
  const flows: OwnFlow[] = [];
  const fills: FillRecord[] = new Array(slices.length);
  const trace: SliceTrace[] = new Array(slices.length);
  for (const s of order) {
    const carryAt = (o: number, landedBefore: boolean) => carryFlows(dlmmFlowModel, pools[o], flows.filter((f) => (landedBefore ? f.obs < o : f.obs <= o)), o, rho, snapshotSec(pools[o]));
    const fillC = carryAt(s.fillObs, false);
    let fillPool = fillC.state;
    let withdrawnOwner: string | null = null;
    if (input.lpFlight && flows.length) {
      const snap = snapshots[s.fillObs];
      if (!hasPositions(snap)) throw new Error("simulateSchedule: lpFlight needs PoolSnapshots with positions");
      const w = lpFlightState(fillPool, snap, swapForY, s.amountIn, readSec(s.fillObs) + latencySec, input.lpFlight.candidates ?? 5);
      fillPool = w.pool;
      withdrawnOwner = w.owner;
    }
    const decisionPool = s.fillObs === s.obs ? fillPool : carryAt(s.obs, true).state;
    const cfg: SimConfig = { ...(input.cfg ?? {}), nowSec: readSec(s.obs), delaySec: latencySec };
    if (s.fillObs !== s.obs) cfg.fillSnapshot = fillPool;
    const rec = simulateEntry(decisionPool, { side: "sell", baseToken, amountIn: s.amountIn, slippageBps }, cfg);
    fills[s.i] = rec;
    trace[s.i] = { slice: s.i, obs: s.obs, fillObs: s.fillObs, carried: fillC.carried, withdrawnOwner, recordedActiveId: pools[s.fillObs].activeId, carriedActiveId: fillPool.activeId };
    if (rec.status === "filled") flows.push({ obs: s.fillObs, swapForY, amountIn: rec.amounts.inRaw });
  }
  let soldRaw = 0n, receivedRaw = 0n, plannedRaw = 0n;
  for (const [i, f] of fills.entries()) {
    plannedRaw += slices[i].amountIn;
    if (f.status === "filled") { soldRaw += f.amounts.inRaw; receivedRaw += f.amounts.outRaw; }
  }
  const nFilled = fills.filter((f) => f.status === "filled").length;
  return { rho, lpFlight: !!input.lpFlight, fills, trace, status: nFilled === fills.length ? "filled" : nFilled ? "partial" : "failed", soldRaw, receivedRaw, plannedRaw };
}

// ---------- schedules the study uses (the same slicing as branches.ts) ----------

/** Equal slices on n consecutive observations from `start`, the remainder on the last (branches.ts splitOver). */
export function splitSlices(q: bigint, n: number, start = 0, fillDelay = 0): ScheduleSlice[] {
  if (!Number.isInteger(n) || n < 1) throw new Error("splitSlices: n must be a positive integer");
  return Array.from({ length: n }, (_, i) => ({ obs: start + i, fillObs: start + i + fillDelay, amountIn: i < n - 1 ? q / BigInt(n) : q - (q / BigInt(n)) * BigInt(n - 1) }));
}

// ---------- envelope ----------

export const DEFAULT_RHO_GRID = [0, 0.25, 0.5, 0.75, 1] as const;

export interface EnvelopePoint {
  case: string;
  rho: number;
  lpFlight: boolean;
  status: ScheduleResult["status"];
  receivedRaw: bigint;
  soldRaw: bigint;
  /** received − the control's received, quote UI (unsold base counts zero) */
  advantageQuoteUi: number;
  /** advantageQuoteUi / the control's received */
  advantage: number;
}

export interface Envelope {
  control: { status: FillRecord["status"]; receivedRaw: bigint; fill: FillRecord };
  points: EnvelopePoint[];
  /** min and max of `advantage` over the points (ρ ∈ U, and the adverse case when asked): the grid envelope */
  vMinus: number;
  vPlus: number;
  /**
   * allowance for ρ between grid points (relative, like `advantage`): max(the minimum slack, the largest rise of
   * advantage between adjacent grid ρ). Proceeds are not exactly monotone in ρ (variable-fee reset), so a ρ off the
   * grid can sit slightly outside [vMinus, vPlus]; see envelopeBounds.
   */
  slack: number;
  /** [vMinus − slack, vPlus + slack]: the envelope for every ρ in [min U, max U], not only the grid */
  bounds: [number, number];
  /** "advantage" / "disadvantage" when `bounds` is strictly on one side of zero, else "not robust" */
  verdict: "advantage" | "disadvantage" | "not robust";
  /** every point sold the whole plan, and the control filled */
  complete: boolean;
}

/**
 * The value of a sale schedule against the sell-now control (the whole quantity on observation 0, as
 * branches.ts's no-trade-control), over ρ ∈ U and optionally an adverse case (ρ = 1 with LP flight before every
 * later slice). Value is quote received (pool and transfer fees in, network fees out). V⁻ = min, V⁺ = max of
 * the relative advantage on the grid; the verdict is taken on those widened by the off-grid slack (envelopeBounds),
 * and a schedule whose advantage can change sign inside them is "not robust".
 */
export function executionEnvelope(input: Omit<ScheduleInput, "rho" | "lpFlight">, opts: { U?: readonly number[]; adverse?: LpFlight | boolean; minSlack?: number } = {}): Envelope {
  const U = opts.U ?? DEFAULT_RHO_GRID;
  const total = input.slices.reduce((a, s) => a + s.amountIn, 0n);
  const control = simulateSchedule({ ...input, slices: [{ obs: 0, amountIn: total }], rho: 0 }).fills[0];
  const controlOut = control.status === "filled" ? control.amounts.outRaw : 0n;
  const qd = control.quote.decimals;
  const cases: Array<{ case: string; rho: number; lpFlight: LpFlight | null }> = U.map((r) => ({ case: `rho=${r}`, rho: r, lpFlight: null }));
  if (opts.adverse) cases.push({ case: "adverse", rho: 1, lpFlight: opts.adverse === true ? {} : opts.adverse });
  const points = cases.map((c): EnvelopePoint => {
    const r = simulateSchedule({ ...input, rho: c.rho, lpFlight: c.lpFlight });
    const adv = (Number(r.receivedRaw) - Number(controlOut)) / 10 ** qd;
    return { case: c.case, rho: c.rho, lpFlight: !!c.lpFlight, status: r.status, receivedRaw: r.receivedRaw, soldRaw: r.soldRaw, advantageQuoteUi: adv, advantage: controlOut > 0n ? adv / (Number(controlOut) / 10 ** qd) : NaN };
  });
  return {
    control: { status: control.status, receivedRaw: controlOut, fill: control },
    points, ...envelopeBounds(points, opts.minSlack),
    complete: control.status === "filled" && points.every((p) => p.status === "filled"),
  };
}

/**
 * Minimum off-grid slack, relative. On 25 soak pools (100 windows, 4 schedules, ρ in steps of 0.1–0.15) proceeds rose
 * with ρ in 10 of 3,200 steps, by at most 3.4e-5 of the control's proceeds, and a ρ off the default grid sat outside
 * [V⁻, V⁺] by at most that much (audit 2026-12-05, agent/sim/properties.test.ts). The cause is DLMM's variable fee: a
 * carried slice starts at the moved bin, whose reference index resets, so it can pay a little less fee (MARKET-IMPACT.md
 * §2). 1e-4 is about three times the largest seen. Empirical, not a proof.
 */
export const OFF_GRID_SLACK = 1e-4;

/**
 * V⁻, V⁺ (grid min and max of `advantage`), the slack, the widened bounds and the verdict. The slack is the larger of
 * `minSlack` and the largest rise of advantage between adjacent grid ρ (LP-flight points excluded): where the grid
 * itself shows proceeds rising with ρ, a ρ in between can rise as far. A NaN advantage (the control did not fill)
 * gives NaN bounds and "not robust".
 */
export function envelopeBounds(points: ReadonlyArray<Pick<EnvelopePoint, "rho" | "lpFlight" | "advantage">>, minSlack: number = OFF_GRID_SLACK): Pick<Envelope, "vMinus" | "vPlus" | "slack" | "bounds" | "verdict"> {
  if (!(minSlack >= 0)) throw new Error(`envelopeBounds: minSlack must be non-negative, got ${minSlack}`);
  const vals = points.map((p) => p.advantage);
  const vMinus = Math.min(...vals), vPlus = Math.max(...vals);
  const grid = points.filter((p) => !p.lpFlight).slice().sort((a, b) => a.rho - b.rho);
  let rise = 0;
  for (let i = 1; i < grid.length; i++) rise = Math.max(rise, grid[i].advantage - grid[i - 1].advantage);
  const slack = Number.isFinite(rise) ? Math.max(minSlack, rise) : NaN;
  const lo = vMinus - slack, hi = vPlus + slack;
  return { vMinus, vPlus, slack, bounds: [lo, hi], verdict: lo > 0 ? "advantage" : hi < 0 ? "disadvantage" : "not robust" };
}

// ---------- constant-product toy (tests and the write-up's worked example) ----------

/** x·y = k pool, no fee, raw integer reserves. */
export interface CpState { x: bigint; y: bigint }

/** Output of an exact-in swap on the toy pool (rounded down, as a pool does). */
export function cpOut(s: CpState, swapForY: boolean, amountIn: bigint): bigint {
  const [rin, rout] = swapForY ? [s.x, s.y] : [s.y, s.x];
  const k = rin * rout;
  const after = rin + amountIn;
  return rout - (k + after - 1n) / after;
}

export const cpFlowModel: FlowModel<CpState> = {
  replay(s, swapForY, amountIn) {
    const out = cpOut(s, swapForY, amountIn);
    return swapForY ? { x: s.x + amountIn, y: s.y - out } : { x: s.x - out, y: s.y + amountIn };
  },
};
