/**
 * Undertow experiment runner (spec §7, Phase 4): ticks write decisions, the marker writes outcomes.
 *
 *   tick(t)  for every (strategy, candidate): exactly one decision, "taken" or "rejected" with the first failing
 *            gate (§7.3). Inputs come from the latest observation with available_at ≤ t. A seeded coin randomizes
 *            a share of taken decisions over the registered exit rules and records the propensity (§7.4).
 *   mark(t)  for each taken decision, and a seeded sample of rejected ones, once `horizonObs` research-valid
 *            observations of the pool are available after the decision observation (or `maxMarkWaitSec` has
 *            passed): agent/sim's branches() (taken, sell-now-control, cf-size, cf-delay, cf-exit-rule, cf-worst-k).
 *            The control is an immediate sale of the whole size on the decision observation, not a no-trade arm.
 *
 * Deterministic: no wall clock, no Math.random. The same observations, config and seed give the same ledger.
 * Paper only. A paper result is not evidence of real profitability.
 */
import { createHash } from "node:crypto";
import { buildMarket } from "../../src/model/build.js";
import { dualCurve, quorumFromCurve } from "../../src/engine/quorum.js";
import { longTailSide } from "../checks/snapshots.js";
import { branches, canonicalJson, toStoreRows, type BranchSet } from "../sim/branches.js";
import { DRAIN_MAX_GAP_SEC, EXIT_RULES, RULE_IDS, key, type Strategy } from "./strategies.js";
import type { ObservationSource } from "./source.js";
import { GATES, type Candidate, type DecisionInputs, type DecisionRow, type Gate, type Ledger, type OutcomeRow, type RejectionRow } from "./types.js";

export interface RunnerConfig {
  runId: string;
  experimentId: string;
  seed: string;
  pools: string[];
  strategies: Strategy[];
  /** seller task sizes as fractions of the sellable depth to −eps (R_0) */
  sizes?: Array<{ bucket: string; fraction: number }>;
  eps?: number;
  /** an observation older than this at the tick fails data-quality (default 35 min) */
  maxStalenessSec?: number;
  /** share of taken decisions randomized over the exit rules (default 0.10) */
  randomShare?: number;
  /** share of rejected decisions that get a would-have branch set (default 0.25) */
  markShare?: number;
  /** liquidity gate: the sale may be at most this share of R_1 (default 0.25) */
  liquidityShareOfR1?: number;
  /** risk-limit gate: taken decisions per strategy, pool and UTC day. Default: one per candidate size per 30-min slot
   *  (48 × sizes), so the gate binds only when ticks come faster than the cadence. A tighter cap would reject every
   *  decision after the cap is reached each day, so the admitted decisions would cluster in the early UTC hours. */
  riskMaxTakenPerPoolDay?: number;
  /** budget gate: taken decisions per tick across all strategies (default 500) */
  budgetMaxTakenPerTick?: number;
  /** holdout-seal gate: inside [start, end) only `registered` (id@version) may take decisions */
  holdout?: { start: string; end: string; registered: string } | null;
  killSwitch?: (t: string) => boolean;
  /** following observations the marker waits for (default 3: split-3 delayed by one) */
  horizonObs?: number;
  /** mark with what exists after this long (default 4 h) */
  maxMarkWaitSec?: number;
  latencySec?: number;
  /** replay the SDK quote on decision states in the sim (default false: the sim matches it, VALIDATION.md) */
  sdkQuote?: boolean;
}

const DEFAULT_SIZES = [{ bucket: "r1pct", fraction: 0.01 }, { bucket: "r5pct", fraction: 0.05 }];
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** Seeded uniform in [0, 1). */
export const coin = (seed: string, what: string) => parseInt(sha(`${seed}|${what}`).slice(0, 13), 16) / 2 ** 52;
const sec = (iso: string) => Date.parse(iso) / 1000;

/**
 * The seller-execution experiment the runner registers. A design never changes under an id:
 *   -2  sell-now-control, wait-one@1, depth-drain@1, margin-split@1
 *   -3  risk-limit default 48 × sizes (was 24, which rejected every decision after about 06:00 UTC), dependence group
 *       = UTC day, and the registered design holds every resolved config value (Runner.design)
 */
export const EXPERIMENT_ID = "exp-seller-execution-3";

/** The independence unit a branch set belongs to (ESTIMANDS.md §2): the UTC day of the decision. */
export const dependenceGroup = (decidedAt: string) => `day:${decidedAt.slice(0, 10)}`;

/** Outcomes per write transaction in mark(): each carries ~13 audited paper trades. */
const MARK_CHUNK = 25;

/** Write through the ledger's transaction when it has one (the store), else directly. */
function commit(L: Ledger, what: string, t: string, write: () => void) {
  if (L.commit) L.commit(what, t, write); else write();
}

export function baseFeeOf(snap: any): number | null {
  const p = snap?.dlmm?.lbPair?.parameters;
  if (!p) return null;
  return (Number(p.baseFactor) * snap.binStep * 10 * 10 ** Number(p.baseFeePowerFactor ?? 0)) / 1e9;
}

export class Runner {
  readonly cfg: Required<Omit<RunnerConfig, "holdout" | "killSwitch">> & Pick<RunnerConfig, "holdout" | "killSwitch">;
  readonly candidates: Candidate[];
  constructor(cfg: RunnerConfig, readonly source: ObservationSource, readonly ledger: Ledger) {
    this.cfg = {
      sizes: DEFAULT_SIZES, eps: 0.05, maxStalenessSec: 35 * 60, randomShare: 0.1, markShare: 0.25, liquidityShareOfR1: 0.25,
      riskMaxTakenPerPoolDay: 48 * (cfg.sizes ?? DEFAULT_SIZES).length, budgetMaxTakenPerTick: 500, horizonObs: 3, maxMarkWaitSec: 4 * 3600, latencySec: 2, sdkQuote: false,
      holdout: null, ...cfg,
    } as any;
    const ids = new Set<string>();
    for (const s of cfg.strategies) { if (ids.has(key(s))) throw new Error(`strategy ${key(s)} registered twice`); ids.add(key(s)); }
    this.candidates = cfg.pools.flatMap((pool) => this.cfg.sizes.map((z) => ({ key: `${pool}|${z.bucket}`, pool, sizeBucket: z.bucket, sizeFraction: z.fraction })));
  }

  /** What a candidate's decision sees at t. Shared by every strategy at this tick. */
  inputs(c: Candidate, t: string): { x: DecisionInputs; problem: string | null } {
    const empty: DecisionInputs = { observationId: null, observedAt: null, availableAt: null, qualityTier: null, side: null, spot: null, activeFee: null, baseFee: null, R0: null, R1: null, qUi: null, amountInRaw: null, Q: null, controllers: null, prevObservationId: null, prevAvailableAt: null, R1Prev: null };
    const m = this.source.latest(c.pool, t);
    if (!m) return { x: empty, problem: "no observation of this pool available" };
    const x: DecisionInputs = { ...empty, observationId: m.id, observedAt: m.observedAt, availableAt: m.availableAt, qualityTier: m.qualityTier };
    if (sec(t) - sec(m.observedAt) > this.cfg.maxStalenessSec) return { x, problem: `latest observation is ${Math.round(sec(t) - sec(m.observedAt))} s old (limit ${this.cfg.maxStalenessSec} s)` };
    if (m.qualityTier !== "research-valid") return { x, problem: `latest observation is ${m.qualityTier ?? "unrated"}` };
    const cur = this.curve(m.id, m.observedAt);
    const { side, b, R } = cur;
    const R0 = R[0], R1 = R.length > 1 ? R[1] : R[0];
    const qUi = R0 * c.sizeFraction;
    const raw = BigInt(Math.floor(qUi * 10 ** b.soldToken.decimals));
    // the previous read (depth-drain@1): research-valid, available before the decision observation, at most
    // DRAIN_MAX_GAP_SEC older, read on the same side; R_1 on it by the same solver and eps
    const p = this.source.previous(c.pool, m.availableAt, t);
    let prev: { id: number; availableAt: string; R1: number } | null = null;
    if (p && sec(m.observedAt) - sec(p.observedAt) <= DRAIN_MAX_GAP_SEC && sec(m.observedAt) > sec(p.observedAt)) {
      const pc = this.curve(p.id, p.observedAt);
      if (pc.side === side) prev = { id: p.id, availableAt: p.availableAt, R1: pc.R.length > 1 ? pc.R[1] : pc.R[0] };
    }
    Object.assign(x, {
      side, spot: b.spotPrice, activeFee: b.activeFee, baseFee: baseFeeOf(cur.snap), R0, R1, qUi, amountInRaw: raw.toString(),
      Q: raw > 0n ? quorumFromCurve(R, qUi) : null, controllers: b.market.controllers.length,
      prevObservationId: prev?.id ?? null, prevAvailableAt: prev?.availableAt ?? null, R1Prev: prev?.R1 ?? null,
    });
    if (raw <= 0n) return { x, problem: "no sellable depth to −eps on the long-tail side" };
    return { x, problem: null };
  }

  /** The worst-case depth curve of one observation at eps, on its long-tail side. Memoized: every candidate size and
   *  the next tick's depth-drain comparison read the same curve. */
  private curves = new Map<string, { snap: any; side: "sellX" | "sellY"; b: ReturnType<typeof buildMarket>; R: Float64Array }>();
  private curve(id: number, observedAt: string) {
    const k = `${id}|${observedAt}`;
    let v = this.curves.get(k);
    if (!v) {
      const snap = this.source.load(id);
      const s = longTailSide(snap);
      const b = buildMarket(snap, { side: s, partition: "address", unknown: "fixed", nowSec: sec(observedAt) });
      const R = b.market.prices.length ? dualCurve(b.market, b.spotPrice * (1 - this.cfg.eps)).worstDepth : new Float64Array([0]);
      v = { snap, side: s, b, R };
      this.curves.set(k, v);
      if (this.curves.size > 512) this.curves.delete(this.curves.keys().next().value!);
    }
    return v;
  }

  /**
   * One tick: exactly one decision per (strategy, candidate). Every decision is computed first (reads only), then the
   * tick and all its decisions are written together (`Ledger.commit`): a process that dies mid-tick leaves no tick
   * with missing decisions behind, and the store's audit link for the tick is in the same transaction.
   */
  tick(t: string) {
    const tickId = `tick:${this.cfg.runId}:${t}`;
    const kill = this.cfg.killSwitch?.(t) ?? false;
    const rows: Array<[DecisionRow, RejectionRow | null]> = [];
    // taken decisions of this tick per (strategy, pool): the risk-limit gate counts them with the stored ones
    const takenHere = new Map<string, number>();
    let takenThisTick = 0;
    const n = RULE_IDS.length;
    for (const c of this.candidates) {
      const { x, problem } = this.inputs(c, t);
      for (const s of this.cfg.strategies) {
        const sk = key(s);
        const id = "dec:" + sha(`${tickId}|${sk}|${c.key}`).slice(0, 32);
        // coins are keyed by what is decided, not by the run: a replay under another run id draws the same
        const draw = `${t}|${sk}|${c.key}`;
        const failing: Array<{ gate: Gate; detail: string }> = [];
        if (kill) failing.push({ gate: "kill-switch", detail: "kill switch set at this tick" });
        if (problem) failing.push({ gate: "data-quality", detail: problem });
        const prev = this.ledger.lastDecision(sk, c.key);
        if (x.observationId !== null && prev && prev.inputs.observationId === x.observationId) failing.push({ gate: "duplicate", detail: `observation ${x.observationId} already decided at ${prev.decided_at}` });
        const h = this.cfg.holdout;
        if (h && t >= h.start && t < h.end && sk !== h.registered) failing.push({ gate: "holdout-seal", detail: `holdout ${h.start}..${h.end} is sealed for ${h.registered}` });
        if (takenThisTick >= this.cfg.budgetMaxTakenPerTick) failing.push({ gate: "budget", detail: `${takenThisTick} decisions already taken this tick` });
        const onDay = this.ledger.takenOnDay(sk, c.pool, t.slice(0, 10)) + (takenHere.get(`${sk}|${c.pool}`) ?? 0);
        if (onDay >= this.cfg.riskMaxTakenPerPoolDay) failing.push({ gate: "risk-limit", detail: `${onDay} taken on ${t.slice(0, 10)} for this pool` });
        if (!problem) {
          if (x.qUi! > this.cfg.liquidityShareOfR1 * x.R1!) failing.push({ gate: "liquidity", detail: `size ${x.qUi} > ${this.cfg.liquidityShareOfR1} × R_1 ${x.R1}` });
          if (s.exitQuorumFloor !== null && x.Q !== null && x.Q < s.exitQuorumFloor) failing.push({ gate: "exit-quorum", detail: `Q ${x.Q} < floor ${s.exitQuorumFloor}` });
        }
        failing.sort((a, b) => GATES.indexOf(a.gate) - GATES.indexOf(b.gate));
        const policy = problem ? null : s.choose(x);
        if (policy !== null && !RULE_IDS.includes(policy)) throw new Error(`strategy ${sk} chose ${policy}, which is not a registered exit rule`);
        const base = { id, tick_id: tickId, experiment_id: this.cfg.experimentId, strategy: sk, candidate_key: c.key, pool: c.pool, decided_at: t, policy_rule: policy, seed: this.cfg.seed, inputs: x, input_hash: sha(canonicalJson(x)) };
        if (failing.length) {
          const r: RejectionRow = { decision_id: id, gate: failing[0].gate, detail: failing[0].detail, failing: failing.map((f) => f.gate), marked: !problem && coin(this.cfg.seed, `${draw}|mark`) < this.cfg.markShare };
          rows.push([{ ...base, action: "rejected", logged_rule: null, randomized: false, propensity: null }, r]);
          continue;
        }
        const randomized = coin(this.cfg.seed, `${draw}|coin`) < this.cfg.randomShare;
        const logged = randomized ? RULE_IDS[Math.min(n - 1, Math.floor(coin(this.cfg.seed, `${draw}|draw`) * n))] : policy!;
        const propensity = (1 - this.cfg.randomShare) * (logged === policy ? 1 : 0) + this.cfg.randomShare / n;
        rows.push([{ ...base, action: "taken", logged_rule: logged, randomized, propensity }, null]);
        takenThisTick++;
        takenHere.set(`${sk}|${c.pool}`, (takenHere.get(`${sk}|${c.pool}`) ?? 0) + 1);
      }
    }
    commit(this.ledger, "runner-tick", t, () => {
      this.ledger.addTick({ id: tickId, run_id: this.cfg.runId, tick_at: t, candidates: this.candidates.map((c) => c.key), strategies: this.cfg.strategies.map(key), kill_switch: kill });
      for (const [d, r] of rows) this.ledger.addDecision(d, r);
    });
    return { tick: tickId, decisions: rows.length, taken: takenThisTick };
  }

  /** Mark every pending decision whose horizon is available at t. Returns how many were marked. */
  mark(t: string): number {
    const out: OutcomeRow[] = [];
    for (const d of this.ledger.pendingOutcomes()) {
      const x = d.inputs;
      if (x.observationId === null || x.availableAt === null || x.amountInRaw === null || x.side === null) {
        out.push(this.unavailable(d, t, "decision has no usable observation", [])); continue;
      }
      const fol = this.source.following(d.pool, x.availableAt, t, this.cfg.horizonObs);
      if (fol.length < this.cfg.horizonObs && sec(t) - sec(d.decided_at) < this.cfg.maxMarkWaitSec) continue;
      const wouldHave = d.action === "rejected";
      const rule = d.logged_rule ?? d.policy_rule ?? "all-at-once";
      let set: BranchSet;
      try {
        set = branches(this.source.load(x.observationId), fol.map((f) => this.source.load(f.id)),
          { baseToken: x.side === "sellX" ? "X" : "Y", amountIn: BigInt(x.amountInRaw), exitRule: rule },
          { observationIds: { decision: x.observationId, following: fol.map((f) => f.id) }, decisionSec: sec(d.decided_at), latencySec: this.cfg.latencySec,
            eps: this.cfg.eps, exitRules: EXIT_RULES, experimentId: this.cfg.experimentId, features: { decision: d.id, inputHash: d.input_hash, wouldHave }, sdkQuote: this.cfg.sdkQuote });
      } catch (e: any) {
        out.push(this.unavailable(d, t, `simulator: ${e?.message ?? e}`, fol.map((f) => f.id))); continue;
      }
      // ids carry the decision (two strategies can log the same action on the same observation). The dependence group
      // is the independence unit of ESTIMANDS.md §2: the UTC day of the decision, across the watchlist. A decision
      // observation is not one: consecutive observations of a pool share outcome windows (wait-1 and split-3 fill on
      // the next decision observation), and pools share a market-wide daily shock.
      const group = dependenceGroup(d.decided_at);
      const prefix = `${d.id}/`;
      set.opportunity = { ...set.opportunity, id: prefix + set.opportunity.id, dependence_group: group };
      for (const b of set.branches) b.id = prefix + b.id;
      const rows = toStoreRows(set, { source: "sim", run_id: this.cfg.runId });
      out.push({
        decision_id: d.id, would_have: wouldHave, marked_at: t, status: "filled", reason: fol.length < this.cfg.horizonObs ? `only ${fol.length} of ${this.cfg.horizonObs} following observations` : null,
        following_observation_ids: fol.map((f) => f.id), opportunity: { ...rows.opportunity, dependence_group: group },
        branches: rows.branches, paperTrades: rows.paperTrades, quorum: set.quorum,
      });
    }
    // outcomes are written in chunks, each one transaction with its audit link (see tick): a crash leaves no unaudited
    // row, and no chunk holds the store's write lock long enough to time out the observer writing next to it
    for (let i = 0; i < out.length; i += MARK_CHUNK) commit(this.ledger, "runner-mark", t, () => { for (const o of out.slice(i, i + MARK_CHUNK)) this.ledger.addOutcome(o); });
    return out.length;
  }

  /** The registered design: everything that decides or marks, with every default resolved. A change here is a new
   *  experiment id (Store.registerExperiment refuses a different design under the same id). */
  design() {
    const { runId: _r, killSwitch: _k, strategies, pools, ...c } = this.cfg;
    return {
      family: "seller-execution", pools,
      strategies: strategies.map((s) => ({ id: s.id, version: s.version, role: s.role, description: s.description, hypothesis: s.hypothesis ?? null, falsifier: s.falsifier ?? null, exitQuorumFloor: s.exitQuorumFloor })),
      exitRules: RULE_IDS, config: c, gates: GATES,
      control: "sell-now-control: an immediate sale of the whole size on the decision observation",
      estimand: "execution advantage against the sell-now control, in quote units per decision observation (spec §7.1)",
      dependenceGroup: "UTC day of the decision, across the watchlist (ESTIMANDS.md §2)",
    };
  }

  private unavailable(d: DecisionRow, t: string, reason: string, fol: number[]): OutcomeRow {
    return { decision_id: d.id, would_have: d.action === "rejected", marked_at: t, status: "unavailable", reason, following_observation_ids: fol, opportunity: null, branches: [], paperTrades: [], quorum: null };
  }
}
