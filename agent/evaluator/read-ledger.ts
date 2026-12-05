/**
 * Read the experiment ledger (observe's store, migration 4) into Tasks. READ-ONLY: the file is opened with
 * `readOnly: true`, so the evaluator cannot write decisions, fills or anything else into it.
 *
 * Plain SQL on the store's tables; nothing is imported from agent/runner, agent/sim or agent/store (spec §8.4).
 * The column names it relies on are listed in agent/evaluator/README.md.
 */
import { DatabaseSync } from "node:sqlite";
import { CONTROL_BRANCH_KINDS, CONTROL_RULE, isControlBranch } from "./control.js";
import { DESIGN_GATES, type FillStatus, type PolicyDecision, type RuleOutcome, type Task } from "./tasks.js";

export interface LedgerRead {
  tasks: Task[];
  /** latest tick time in the ledger: the default as-of time (no wall clock) */
  lastTickAt: string | null;
  strategies: string[];
  experiments: string[];
  /** decisions with no usable observation (data-quality before a state existed): not tasks */
  decisionsWithoutObservation: number;
  /** total rows read, for the report */
  rows: { decisions: number; outcomes: number; branches: number };
}

const parse = (s: string | null) => (s ? JSON.parse(s) : null);

/** Open read-only. Throws on a missing file rather than creating one. */
export function openLedgerReadOnly(file: string): DatabaseSync {
  return new DatabaseSync(file, { readOnly: true });
}

function outcomeOf(branchId: string, params: any): RuleOutcome {
  const o = params?.outcome;
  if (!o) return { status: "unavailable", proceeds: null, branchId };
  const status = (o.status ?? "unavailable") as FillStatus;
  const received = typeof o.receivedUi === "number" ? o.receivedUi : null;
  const net = typeof o.networkQuoteUi === "number" ? o.networkQuoteUi : 0;
  return { status, proceeds: status === "filled" && received !== null ? received - net : null, branchId };
}

export function readLedger(db: DatabaseSync, opts: { experimentId?: string } = {}): LedgerRead {
  const decisions = db.prepare(`
    SELECT d.id, d.experiment_id, d.strategy, d.candidate_key, d.pool, d.decided_at, d.observation_id, d.action,
           d.policy_rule, d.logged_rule, d.randomized, d.propensity,
           r.gate, r.failing_json,
           o.status AS out_status, o.reason AS out_reason, o.following_obs_json, o.opportunity_id
    FROM decisions d
    LEFT JOIN rejections r ON r.decision_id = d.id
    LEFT JOIN decision_outcomes o ON o.decision_id = d.id
    ${opts.experimentId ? "WHERE d.experiment_id = ?" : ""}
    ORDER BY d.decided_at, d.id`).all(...(opts.experimentId ? [opts.experimentId] : [])) as any[];

  const kinds = ["taken", "cf-exit-rule", ...CONTROL_BRANCH_KINDS];
  // since store migration 5 a new row names its §7.2 kind in `arm` and leaves branch_kind NULL; older rows keep branch_kind
  const hasArm = (db.prepare("SELECT 1 FROM pragma_table_info('branches') WHERE name = 'arm'").get() as unknown) != null;
  const kindCol = hasArm ? "COALESCE(arm, branch_kind)" : "branch_kind";
  const branches = db.prepare(`
    SELECT id, opportunity_id, ${kindCol} AS branch_kind, variant, is_control, params_json FROM branches
    WHERE ${kindCol} IN (${kinds.map(() => "?").join(",")}) OR ${kindCol} IS NULL`).all(...kinds) as any[];
  const byOpp = new Map<string, any[]>();
  for (const b of branches) { const a = byOpp.get(b.opportunity_id) ?? []; a.push(b); byOpp.set(b.opportunity_id, a); }

  const mints = new Map<string, { sold: string | null; quote: string | null }>();
  try {
    for (const m of db.prepare(`SELECT pool, sold_mint, json_extract(sim_json, '$.fill.quote.mint') AS quote_mint FROM paper_trades GROUP BY pool`).all() as any[])
      mints.set(m.pool, { sold: m.sold_mint ?? null, quote: m.quote_mint ?? null });
  } catch { /* no paper_trades table: token groups fall back to pools */ }

  const lastTickAt = (db.prepare("SELECT max(tick_at) AS t FROM ticks").get() as any)?.t ?? null;

  // group decisions into tasks: (observation, candidate) at the first tick that decided on it
  const byTask = new Map<string, any[]>();
  let withoutObs = 0;
  for (const d of decisions) {
    if (d.observation_id === null || d.observation_id === undefined) { withoutObs++; continue; }
    const k = `${d.observation_id}|${d.candidate_key}`;
    const a = byTask.get(k) ?? []; a.push(d); byTask.set(k, a);
  }

  const tasks: Task[] = [];
  for (const [taskId, ds] of byTask) {
    const first = ds.reduce((m, d) => (d.decided_at < m ? d.decided_at : m), ds[0].decided_at);
    const at = ds.filter((d) => d.decided_at === first);
    const d0 = at[0];
    const decisionsBy: Record<string, PolicyDecision> = {};
    const rowIds: string[] = [];
    let ineligible: string | null = null;
    for (const d of at) {
      const failing: string[] = d.action === "rejected" ? (parse(d.failing_json) ?? (d.gate ? [d.gate] : [])) : [];
      const dg = failing.find((g) => (DESIGN_GATES as readonly string[]).includes(g));
      if (dg && !ineligible) ineligible = dg;
      if (!decisionsBy[d.strategy]) decisionsBy[d.strategy] = {
        decisionId: d.id, strategy: d.strategy, action: d.action, policyRule: d.policy_rule ?? null, loggedRule: d.logged_rule ?? null,
        propensity: d.propensity ?? null, randomized: Boolean(d.randomized), failing,
      };
      rowIds.push(d.id);
    }
    // branch sets on this task at its decision time: pick the one that saw the most following observations
    const sets = at.filter((d) => d.out_status === "filled" && d.opportunity_id).map((d) => ({ d, n: (parse(d.following_obs_json) ?? []).length, bs: byOpp.get(d.opportunity_id) ?? [] }));
    sets.sort((a, b) => b.n - a.n || (a.d.id < b.d.id ? -1 : 1));
    let control: RuleOutcome | null = null;
    const rules: Record<string, RuleOutcome> = {};
    let networkIncluded = true;
    const read = (bs: any[]) => {
      const r: Record<string, RuleOutcome> = {};
      let c: RuleOutcome | null = null;
      for (const b of bs) {
        const p = parse(b.params_json) ?? {};
        const kind = b.branch_kind ?? p.kind;
        const o = outcomeOf(b.id, p);
        if (p?.outcome && p.outcome.networkQuoteUi == null) networkIncluded = false;
        if (isControlBranch({ branch_kind: kind, is_control: b.is_control })) c = o;
        else if (kind === "taken") r[p.exitRule ?? "?"] = o;
        else if (kind === "cf-exit-rule") r[b.variant || p.exitRule || p.variant || "?"] = o;
      }
      return { r, c };
    };
    let inconsistent = 0;
    if (sets.length) {
      const best = read(sets[0].bs);
      control = best.c;
      Object.assign(rules, best.r);
      for (const b of sets[0].bs) rowIds.push(b.id);
      for (const s of sets.slice(1)) {
        if (s.n !== sets[0].n) continue;
        const o = read(s.bs);
        const same = (x: RuleOutcome | null | undefined, y: RuleOutcome | null | undefined) =>
          !x || !y || x.status !== y.status || x.proceeds === y.proceeds || (x.proceeds !== null && y.proceeds !== null && Math.abs(x.proceeds - y.proceeds) <= 1e-9 * Math.max(1, Math.abs(x.proceeds)));
        if (!same(o.c, control) || Object.keys(o.r).some((k) => !same(o.r[k], rules[k]))) inconsistent++;
      }
    }
    // the control's rule is also a full-information arm; if no branch carried it, the control is that arm
    if (!rules[CONTROL_RULE] && control) rules[CONTROL_RULE] = { ...control };
    const unavailable = at.find((d) => d.out_status === "unavailable");
    const anyMarked = at.some((d) => d.out_status);
    const m = mints.get(d0.pool);
    tasks.push({
      experimentId: d0.experiment_id ?? "", taskId, pool: d0.pool, candidateKey: d0.candidate_key,
      sizeBucket: String(d0.candidate_key).split("|").slice(1).join("|") || "?", observationId: d0.observation_id, decidedAt: first,
      soldMint: m?.sold ?? null, quoteMint: m?.quote ?? null, ineligibleGate: ineligible,
      outcomeState: sets.length ? "complete" : unavailable ? "unavailable" : anyMarked ? "unavailable" : "pending",
      outcomeReason: sets.length ? null : unavailable?.out_reason ?? null,
      control, rules, decisions: decisionsBy, followingObs: sets[0]?.n ?? 0, inconsistentSets: inconsistent,
      networkFeesIncluded: networkIncluded, rowIds: rowIds.sort(),
    });
  }
  tasks.sort((a, b) => (a.decidedAt < b.decidedAt ? -1 : a.decidedAt > b.decidedAt ? 1 : a.taskId < b.taskId ? -1 : 1));
  return {
    tasks, lastTickAt,
    strategies: [...new Set(decisions.map((d) => d.strategy as string))].sort(),
    experiments: [...new Set(decisions.map((d) => (d.experiment_id ?? "") as string))].sort(),
    decisionsWithoutObservation: withoutObs,
    rows: { decisions: decisions.length, outcomes: decisions.filter((d) => d.out_status).length, branches: branches.length },
  };
}
