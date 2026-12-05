/**
 * Branch builder for one seller decision (Undertow spec §7.2), and the replay of a stored fill.
 *
 *   branches(decision, following, action, ctx)  every branch of one decision, sharing one dependence group
 *   toStoreRows(set, prov)                      the rows for observe's store.addOpportunity and paper_trades
 *   replayFill(row, load)                       recompute a stored paper_trades row's fill and its hash
 *
 * A seller task is "sell `amountIn` raw of the base token". Every fill goes through one call descriptor
 * (FillCall) that names the simulator function and its inputs; the builder and replayFill run the same
 * descriptor through runCall, so a replay can only differ if the simulator or a snapshot changed.
 *
 * Paper only: nothing here signs or sends anything. Branch outcomes are dependent (one decision), never
 * independent samples.
 */
import { createHash } from "node:crypto";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import { buildMarket } from "../../src/model/build.js";
import { dualCurve, quorumFromCurve } from "../../src/engine/quorum.js";
import {
  exitUnderWithdrawals, simulateEntry, snapshotSec, toJSONSafe, SIM_VERSION,
  type BaseToken, type FillRecord, type NetworkCostConfig, type Position, type SimConfig,
} from "./index.js";

// ---------- hashing ----------

/** Canonical JSON: sorted keys, bigint as decimal string, Map as sorted entries, no undefined. */
export function canonicalJson(x: unknown): string {
  const open = new WeakSet<object>();
  const norm = (v: any): any => {
    if (v && typeof v === "object") {
      if (open.has(v)) throw new Error("canonicalJson: cyclic object (hash a decoded snapshot, not a live one with its SDK instance)");
      open.add(v);
      try { return normInner(v); } finally { open.delete(v); }
    }
    return normInner(v);
  };
  const normInner = (v: any): any => {
    if (typeof v === "bigint") return v.toString();
    if (v instanceof Map) return [...v.entries()].map(([k, w]) => [norm(k), norm(w)]).sort((a, b) => (JSON.stringify(a[0]) < JSON.stringify(b[0]) ? -1 : 1));
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === "object") {
      const o: Record<string, unknown> = {};
      for (const k of Object.keys(v).sort()) if (v[k] !== undefined && typeof v[k] !== "function") o[k] = norm(v[k]);
      return o;
    }
    return v;
  };
  return JSON.stringify(norm(x));
}
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
/** Content hash of a snapshot (what the fill was priced on). */
export const snapshotHash = (s: PoolSnapshot) => sha256(canonicalJson(s));
/** Hash of a stored fill record: sha256 of the canonical JSON of toJSONSafe(record). */
export const fillHash = (rec: FillRecord | unknown) => sha256(canonicalJson(toJSONSafe(rec)));

// ---------- call descriptors ----------

/** A snapshot reference: the store's observation id when known, and the snapshot's content hash. */
export interface SnapRef { observationId: string | number | null; contentHash: string }

interface CfgJson { nowSec: number; delaySec: number; slippageBps?: number; network?: NetworkCostConfig; indicativePrice?: number | null; sdkQuote?: boolean; partition?: "address" | "linked" }

/** Everything needed to recompute one fill. JSON-safe (amounts as decimal strings). */
export type FillCall =
  | { fn: "simulateEntry"; decision: SnapRef; fill: SnapRef | null; order: { side: "sell"; baseToken: BaseToken; amountIn: string; slippageBps: number }; cfg: CfgJson }
  | { fn: "exitUnderWithdrawals"; snapshot: SnapRef; position: { baseToken: BaseToken; baseRaw: string }; k: number; cfg: CfgJson };

/** Load a snapshot by reference (observation id → decodeSnapshot(store.observationPayload(id)), or a file). */
export type SnapshotLoader = (ref: SnapRef) => PoolSnapshot;

function cfgOf(c: CfgJson): SimConfig {
  const out: SimConfig = { nowSec: c.nowSec, delaySec: c.delaySec };
  if (c.slippageBps !== undefined) out.slippageBps = c.slippageBps;
  if (c.network) out.network = c.network;
  if (c.indicativePrice !== undefined) out.indicativePrice = c.indicativePrice;
  if (c.sdkQuote !== undefined) out.sdkQuote = c.sdkQuote;
  if (c.partition) out.partition = c.partition;
  return out;
}

/** Run one call descriptor. The builder and replayFill both come through here. */
export function runCall(call: FillCall, load: SnapshotLoader): FillRecord {
  if (call.fn === "simulateEntry") {
    const decision = load(call.decision);
    const cfg = cfgOf(call.cfg);
    if (call.fill) cfg.fillSnapshot = load(call.fill);
    return simulateEntry(decision, { side: call.order.side, baseToken: call.order.baseToken, amountIn: BigInt(call.order.amountIn), slippageBps: call.order.slippageBps }, cfg);
  }
  const snap = load(call.snapshot);
  const base = call.position.baseToken === "X" ? snap.tokenX : snap.tokenY, quote = call.position.baseToken === "X" ? snap.tokenY : snap.tokenX;
  const position: Position = {
    pool: snap.pool, baseToken: call.position.baseToken,
    base: { mint: base.mint, decimals: base.decimals }, quote: { mint: quote.mint, decimals: quote.decimals },
    baseRaw: BigInt(call.position.baseRaw), costQuoteRaw: 0n,
    entryNetwork: { baseFeeLamports: 0n, priorityFeeLamports: 0n, totalLamports: 0n, quoteUi: 0 }, openedAt: snap.fetchedAt,
  };
  return exitUnderWithdrawals(position, snap, call.k, cfgOf(call.cfg));
}

// ---------- exit rules ----------

/** One slice of an exit plan: sell `amountIn` raw, decided on observation `obs` (0 = the decision, 1 = the next, …). */
export interface Slice { obs: number; amountIn: bigint }
export interface ExitRule { id: string; description: string; plan(amountIn: bigint): Slice[] }

export const allAtOnce: ExitRule = { id: "all-at-once", description: "sell everything on the decision observation", plan: (q) => [{ obs: 0, amountIn: q }] };
/** Equal slices on N consecutive observations (the remainder goes to the last slice). */
export function splitOver(n: number): ExitRule {
  if (!Number.isInteger(n) || n < 2) throw new Error("splitOver: n must be an integer ≥ 2");
  return {
    id: `split-${n}`, description: `sell in ${n} equal slices, one per observation, starting on the decision observation`,
    plan: (q) => Array.from({ length: n }, (_, i) => ({ obs: i, amountIn: i < n - 1 ? q / BigInt(n) : q - (q / BigInt(n)) * BigInt(n - 1) })),
  };
}
/** The registered exit rules. cf-exit-rule fills every one except the rule the taken branch used. */
export const EXIT_RULES: ExitRule[] = [allAtOnce, splitOver(3)];

// ---------- branches ----------

/**
 * §7.2 branch kinds. The control is `sell-now-control`: an immediate sale of the whole size on the decision
 * observation. For a seller task that is the baseline every other branch is measured against; it is not a
 * no-trade arm (until 2026-12 it was named `no-trade-control`, and store rows written then keep that name).
 */
export type BranchKind = "taken" | "sell-now-control" | "cf-size" | "cf-delay" | "cf-exit-rule" | "cf-worst-k";
/** The control's economic meaning, stored in its params (`baseline`). */
export const SELL_NOW_BASELINE = "immediate sale of the whole size on the decision observation (sell-now baseline, not a no-trade arm)";
/** observe's branches.kind CHECK set; the §7.2 kind is kept in params.kind. `no-trade` is not written any more. */
export type StoreBranchKind = "immediate" | "delayed" | "no-trade" | "exit-variant";
const STORE_KIND: Record<BranchKind, StoreBranchKind> = {
  "taken": "immediate", "sell-now-control": "immediate", "cf-size": "immediate",
  "cf-delay": "delayed", "cf-exit-rule": "exit-variant", "cf-worst-k": "immediate",
};

export interface SellerAction {
  /** sold token (default "X") */
  baseToken?: BaseToken;
  /** sold amount, raw */
  amountIn: bigint;
  /** shortfall allowed against the decision quote, bps (default 50) */
  slippageBps?: number;
  /** exit rule id from the registry (default "all-at-once") */
  exitRule?: string;
}

export interface BranchContext {
  /** store observation id of the decision snapshot and of each following one (same order) */
  observationIds?: { decision: string | number; following?: Array<string | number> };
  /** decision time, unix seconds (default: the decision snapshot's read time, i.e. its t_avail) */
  decisionSec?: number;
  /** seconds from t_avail to the swap landing (default 2) */
  latencySec?: number;
  /** loss tolerance for Q, as in observe's eq.quorum: τ = spot·(1 − eps) (default 0.05) */
  eps?: number;
  network?: NetworkCostConfig;
  indicativePrice?: number | null;
  /** USD per quote UI, for paper_trades.size_usd / pnl_usd (null: not filled in) */
  quoteUsd?: number | null;
  /** exit rules to use (default EXIT_RULES) */
  exitRules?: ExitRule[];
  experimentId?: string | null;
  /** what the decision saw, stored on the opportunity (default {}) */
  features?: unknown;
  /** replay the SDK quote on decision states (default true) */
  sdkQuote?: boolean;
}

export interface BranchOutcome {
  status: "filled" | "partial" | "failed" | "unavailable";
  /** sold raw (sum over slices) */
  soldRaw: string;
  /** received raw quote, net of transfer fees */
  receivedRaw: string;
  soldUi: number;
  receivedUi: number;
  /** received / sold, quote UI per base UI; null when nothing sold */
  avgPrice: number | null;
  /** pool fees in quote UI plus network fees where converted */
  feesQuoteUi: number;
  /** network fees in quote UI; null when a fee could not be converted */
  networkQuoteUi: number | null;
}

export interface BranchRecord {
  id: string;
  kind: BranchKind;
  /** "", "0.5x", "2x", "k=1", "k=Q-1", or the exit rule id */
  variant: string;
  storeKind: StoreBranchKind;
  isControl: boolean;
  simVersion: string;
  params: Record<string, unknown>;
  /** one call per slice; empty when the branch is unavailable */
  calls: FillCall[];
  /** sha256 of the canonical calls */
  inputHash: string;
  /** toJSONSafe(fill) per slice */
  fills: unknown[];
  /** fillHash per slice */
  fillHashes: string[];
  outcome: BranchOutcome;
  /** why the branch is unavailable or partial */
  reason: string | null;
}

export interface BranchSet {
  opportunity: { id: string; experiment_id: string | null; pool: string; decided_at: string; features: unknown; dependence_group: string };
  simVersion: string;
  /** Q at the order's size (τ = spot·(1 − eps)); null = no finite quorum */
  quorum: { eps: number; q: number; Q: number | null; controllers: number };
  /** the control's net price (quote UI per base UI after pool, transfer and network fees), for pnl_quote */
  controlNetPrice: number | null;
  branches: BranchRecord[];
}

const ui = (x: bigint, d: number) => Number(x) / 10 ** d;

/**
 * Every branch of one seller decision. `following` are the observations of the same pool after the decision,
 * in time order (cf-delay uses the first; split rules use as many as they need). Deterministic.
 */
export function branches(decision: PoolSnapshot, following: PoolSnapshot[], action: SellerAction, ctx: BranchContext = {}): BranchSet {
  if (action.amountIn <= 0n) throw new Error("branches: amountIn must be positive");
  for (const f of following) {
    if (f.pool !== decision.pool) throw new Error("branches: a following snapshot is a different pool");
    if (snapshotSec(f) < snapshotSec(decision)) throw new Error("branches: following snapshots must come after the decision");
  }
  const rules = ctx.exitRules ?? EXIT_RULES;
  const ruleId = action.exitRule ?? "all-at-once";
  const rule = rules.find((r) => r.id === ruleId);
  if (!rule) throw new Error(`branches: exit rule "${ruleId}" is not registered`);
  const baseToken = action.baseToken ?? "X";
  const slippageBps = action.slippageBps ?? 50;
  const latencySec = ctx.latencySec ?? 2;
  const eps = ctx.eps ?? 0.05;
  const decisionSec = ctx.decisionSec ?? snapshotSec(decision);
  const snaps = [decision, ...following];
  const ids = [ctx.observationIds?.decision ?? null, ...(ctx.observationIds?.following ?? [])];
  const hashes = snaps.map(snapshotHash);
  const ref = (i: number): SnapRef => ({ observationId: ids[i] ?? null, contentHash: hashes[i] });
  const byHash = new Map(hashes.map((h, i) => [h, snaps[i]]));
  const load: SnapshotLoader = (r) => { const s = byHash.get(r.contentHash); if (!s) throw new Error("unknown snapshot"); return s; };
  const base = baseToken === "X" ? decision.tokenX : decision.tokenY, quote = baseToken === "X" ? decision.tokenY : decision.tokenX;
  const cfgBase = (nowSec: number, delaySec: number): CfgJson => ({
    nowSec, delaySec,
    ...(ctx.network ? { network: ctx.network } : {}),
    ...(ctx.indicativePrice !== undefined ? { indicativePrice: ctx.indicativePrice } : {}),
    ...(ctx.sdkQuote !== undefined ? { sdkQuote: ctx.sdkQuote } : {}),
  });
  // one slice decided on observation i at its own t_avail (the decision time for i = 0), landing latencySec later
  const sliceCall = (i: number, amountIn: bigint, fillOn: number = i): FillCall => ({
    fn: "simulateEntry", decision: ref(i), fill: fillOn === i ? null : ref(fillOn),
    order: { side: "sell", baseToken, amountIn: amountIn.toString(), slippageBps },
    cfg: cfgBase(i === 0 ? decisionSec : snapshotSec(snaps[i]), latencySec),
  });
  const planCalls = (r: ExitRule, q: bigint): { calls: FillCall[]; reason: string | null } => {
    const plan = r.plan(q).filter((s) => s.amountIn > 0n);
    const need = Math.max(...plan.map((s) => s.obs));
    if (need > following.length) return { calls: [], reason: `rule ${r.id} needs ${need} observation(s) after the decision; ${following.length} available` };
    return { calls: plan.map((s) => sliceCall(s.obs, s.amountIn)), reason: null };
  };

  // Q at this size, the observe rule: dualCurve at τ = spot·(1 − eps), Q = min{k : R_k < q}
  const built = buildMarket(decision, { side: baseToken === "X" ? "sellX" : "sellY", partition: "address", unknown: "fixed", nowSec: decisionSec + latencySec });
  const qUi = ui(action.amountIn, base.decimals);
  const R = built.market.prices.length ? dualCurve(built.market, built.spotPrice * (1 - eps)).worstDepth : new Float64Array([0]);
  const Q = quorumFromCurve(R, qUi);
  const controllers = built.market.controllers.length;

  const oppId = "opp-" + sha256(canonicalJson({ pool: decision.pool, decision: hashes[0], decisionSec, action: { ...action, baseToken, slippageBps, exitRule: ruleId }, latencySec, experiment: ctx.experimentId ?? null })).slice(0, 24);
  const out: BranchRecord[] = [];
  const add = (kind: BranchKind, variant: string, params: Record<string, unknown>, calls: FillCall[], reason: string | null) => {
    const fills = calls.map((c) => runCall(c, load));
    const safe = fills.map((f) => toJSONSafe(f));
    out.push({
      id: `${oppId}:${kind}${variant ? ":" + variant : ""}`, kind, variant, storeKind: STORE_KIND[kind], isControl: kind === "sell-now-control",
      simVersion: SIM_VERSION, params: { kind, variant, latencySec, ...params }, calls, inputHash: sha256(canonicalJson(calls)),
      fills: safe, fillHashes: safe.map((s) => sha256(canonicalJson(s))), outcome: outcomeOf(fills, base.decimals, quote.decimals),
      reason: reason ?? (fills.some((f) => f.status !== "filled") ? fills.flatMap((f) => (f.status === "filled" ? [] : [f.reasons[0]])).join("; ") : null),
    });
  };
  const taken = planCalls(rule, action.amountIn);
  add("taken", "", { exitRule: rule.id, sizeRaw: action.amountIn.toString() }, taken.calls, taken.reason);
  add("sell-now-control", "", { exitRule: allAtOnce.id, sizeRaw: action.amountIn.toString(), baseline: SELL_NOW_BASELINE }, [sliceCall(0, action.amountIn)], null);
  for (const [variant, num, den] of [["0.5x", 1n, 2n], ["2x", 2n, 1n]] as const) {
    const q = (action.amountIn * num) / den;
    const p = planCalls(rule, q);
    add("cf-size", variant, { exitRule: rule.id, sizeRaw: q.toString(), sizeFactor: Number(num) / Number(den) }, p.calls, p.reason);
  }
  if (following.length) {
    // the same order, decided on the decision state (quote and minimum output from it), filled on the next observation
    const plan = rule.plan(action.amountIn).filter((s) => s.amountIn > 0n);
    const need = Math.max(...plan.map((s) => s.obs)) + 1;
    if (need > following.length) add("cf-delay", "", { exitRule: rule.id, sizeRaw: action.amountIn.toString() }, [], `rule ${rule.id} delayed by one observation needs ${need} observation(s) after the decision; ${following.length} available`);
    else add("cf-delay", "", { exitRule: rule.id, sizeRaw: action.amountIn.toString(), delayedBy: "one observation", gapSec: Math.round((snapshotSec(following[0]) - decisionSec) * 1000) / 1000 },
      plan.map((s) => sliceCall(s.obs, s.amountIn, s.obs + 1)), null);
  } else add("cf-delay", "", { exitRule: rule.id, sizeRaw: action.amountIn.toString() }, [], "no observation after the decision");
  for (const r of rules) {
    if (r.id === rule.id) continue;
    const p = planCalls(r, action.amountIn);
    add("cf-exit-rule", r.id, { exitRule: r.id, sizeRaw: action.amountIn.toString() }, p.calls, p.reason);
  }
  const worstCall = (k: number): FillCall => ({ fn: "exitUnderWithdrawals", snapshot: ref(0), position: { baseToken, baseRaw: action.amountIn.toString() }, k, cfg: cfgBase(decisionSec + latencySec, 0) });
  if (controllers >= 1) add("cf-worst-k", "k=1", { k: 1, eps, Q, sizeRaw: action.amountIn.toString() }, [worstCall(1)], null);
  else add("cf-worst-k", "k=1", { k: 1, eps, Q }, [], "no controller on this side");
  if (Q === null) add("cf-worst-k", "k=Q-1", { k: null, eps, Q }, [], "no finite quorum at this size");
  else if (Q <= 1) add("cf-worst-k", "k=Q-1", { k: Q - 1, eps, Q }, [], `Q = ${Q}: k = Q − 1 is not a withdrawal stress`);
  else if (Q - 1 === 1) add("cf-worst-k", "k=Q-1", { k: 1, eps, Q }, [], "Q = 2: k = Q − 1 is the k = 1 branch");
  else add("cf-worst-k", "k=Q-1", { k: Q - 1, eps, Q, sizeRaw: action.amountIn.toString() }, [worstCall(Q - 1)], null);

  const control = out.find((b) => b.kind === "sell-now-control")!.outcome;
  const controlNetPrice = control.status === "filled" && control.networkQuoteUi !== null && control.soldUi > 0 ? (control.receivedUi - control.networkQuoteUi) / control.soldUi : null;
  return {
    opportunity: { id: oppId, experiment_id: ctx.experimentId ?? null, pool: decision.pool, decided_at: new Date(decisionSec * 1000).toISOString(), features: ctx.features ?? {}, dependence_group: oppId },
    simVersion: SIM_VERSION, quorum: { eps, q: qUi, Q, controllers }, controlNetPrice, branches: out,
  };
}

/** What a sale realized. A failed exit-under-withdrawals slice still counts the part that would sell. */
function sold(f: FillRecord): { in: bigint; out: bigint } {
  if (f.status === "filled") return { in: f.amounts.inRaw, out: f.amounts.outRaw };
  if (f.kind === "exit-under-withdrawals") return { in: f.amounts.inRaw, out: f.amounts.outRaw };
  return { in: 0n, out: 0n };
}

function outcomeOf(fills: FillRecord[], baseDec: number, quoteDec: number): BranchOutcome {
  let i = 0n, o = 0n, fees = 0, net: number | null = 0;
  for (const f of fills) {
    const s = sold(f);
    i += s.in; o += s.out;
    fees += f.fees.poolFeeQuoteUi;
    const n = f.fees.network.quoteUi;
    net = net === null || n === null ? null : net + n;
  }
  const filled = fills.filter((f) => f.status === "filled").length;
  const status = !fills.length ? "unavailable" : filled === fills.length ? "filled" : i > 0n ? "partial" : "failed";
  const soldUi = ui(i, baseDec), receivedUi = ui(o, quoteDec);
  return {
    status, soldRaw: i.toString(), receivedRaw: o.toString(), soldUi, receivedUi,
    avgPrice: i > 0n ? receivedUi / soldUi : null,
    feesQuoteUi: fees + (net ?? 0), networkQuoteUi: net,
  };
}

// ---------- store rows ----------

export interface Prov { source: string; run_id?: string | null; source_ref?: string | null; read_at?: string | null; slot?: number | null }

/** One paper_trades row (observe's agent/store/migrations.ts), sim_json as a string. */
export interface PaperTradeRow {
  id: string; branch_id: string; pool: string; side: "sell"; sold_mint: string; size_sold: number; size_usd: number | null;
  decided_at: string; entry_at: string | null; entry_price: number | null; exit_at: null; exit_price: null;
  fees_quote: number; pnl_quote: number | null; pnl_usd: number | null; status: "closed" | "failed";
  sim_version: string; sim_json: string;
}

/** What sim_json holds: enough to recompute the fill (replayFill) and check it bit for bit. */
export interface SimJson { simVersion: string; branchId: string; kind: BranchKind; variant: string; slice: number; call: FillCall; fill: unknown; fillHash: string }

/**
 * The rows for store.addOpportunity(opportunity, branches, prov) and for paper_trades: one paper_trades row per
 * slice fill (an unavailable branch has a branch row and no trade). A seller task's sale is its entry, so exit_*
 * stay null and status is "closed" (or "failed").
 *
 * pnl_quote = proceeds − network fee − (control net price × planned size): the slice against the sell-now baseline
 * at the same quantity, quote UI. On a partial cf-worst-k sale the unsold rest counts zero (as exitUnderWithdrawals'
 * own pnl does); size_sold is that planned size. null when the control did not fill or a network fee could not be
 * converted.
 */
export function toStoreRows(set: BranchSet, prov: Prov, ctx: { quoteUsd?: number | null } = {}) {
  if (prov.source !== "sim") throw new Error('toStoreRows: provenance source must be "sim"');
  const p: Prov = { ...prov, source: "sim" };
  const quoteUsd = ctx.quoteUsd ?? null;
  const trades: PaperTradeRow[] = [];
  for (const b of set.branches) {
    b.fills.forEach((f: any, i) => {
      const filled = f.status === "filled" || (f.kind === "exit-under-withdrawals" && BigInt(f.amounts.outRaw) > 0n);
      const outUi = filled ? Number(f.ui.out) : 0;
      const net = f.fees.network.quoteUi as number | null;
      const sizeSold = Number(b.calls[i].fn === "simulateEntry" ? (b.calls[i] as any).order.amountIn : (b.calls[i] as any).position.baseRaw) / 10 ** f.base.decimals;
      // against the control at the planned size: a partial (worst-k) sale's unsold rest counts zero. A full fill sold
      // exactly the planned size, so this equals the sold quantity there.
      const pnl = filled && set.controlNetPrice !== null && net !== null ? outUi - net - set.controlNetPrice * sizeSold : null;
      const sim: SimJson = { simVersion: b.simVersion, branchId: b.id, kind: b.kind, variant: b.variant, slice: i, call: b.calls[i], fill: f, fillHash: b.fillHashes[i] };
      trades.push({
        id: `${b.id}#${i}`, branch_id: b.id, pool: set.opportunity.pool, side: "sell", sold_mint: f.base.mint,
        size_sold: sizeSold, size_usd: quoteUsd !== null ? sizeSold * f.prices.poolSpot * quoteUsd : null,
        decided_at: new Date(f.timing.decisionSec * 1000).toISOString(),
        entry_at: filled ? new Date(f.timing.fillSec * 1000).toISOString() : null,
        entry_price: filled ? (f.prices.realizable ?? f.prices.fill) : null,
        exit_at: null, exit_price: null,
        fees_quote: f.fees.poolFeeQuoteUi + (net ?? 0),
        pnl_quote: pnl, pnl_usd: pnl !== null && quoteUsd !== null ? pnl * quoteUsd : null,
        status: f.status === "filled" ? "closed" : "failed",
        sim_version: b.simVersion, sim_json: JSON.stringify(sim),
      });
    });
  }
  return {
    opportunity: set.opportunity,
    branches: set.branches.map((b) => ({ id: b.id, kind: b.storeKind, is_control: b.isControl, params: { ...b.params, simVersion: b.simVersion, inputHash: b.inputHash, outcome: b.outcome, reason: b.reason } })),
    paperTrades: trades,
    prov: p,
  };
}

// ---------- replay ----------

export interface ReplayResult {
  fill: FillRecord;
  hash: string;
  storedHash: string;
  /** the recomputed record hashes to the stored one */
  matches: boolean;
  /** the stored row was priced by this simulator version */
  sameVersion: boolean;
}

/**
 * Recompute a stored paper_trades row's fill from its sim_json (call descriptor + snapshot references) and hash it.
 * `load` resolves a SnapRef, normally decodeSnapshot(store.observationPayload(ref.observationId)); it must return
 * the same snapshot (replayFill checks the content hash). A different simVersion is reported, not an error.
 */
export function replayFill(row: { sim_json: string; sim_version?: string | null }, load: SnapshotLoader): ReplayResult {
  const sim = JSON.parse(row.sim_json) as SimJson;
  const checked: SnapshotLoader = (r) => {
    const s = load(r);
    if (snapshotHash(s) !== r.contentHash) throw new Error(`replayFill: snapshot for observation ${r.observationId} does not match the stored content hash`);
    return s;
  };
  const fill = runCall(sim.call, checked);
  const hash = fillHash(fill);
  return { fill, hash, storedHash: sim.fillHash, matches: hash === sim.fillHash, sameVersion: (row.sim_version ?? sim.simVersion) === SIM_VERSION };
}
