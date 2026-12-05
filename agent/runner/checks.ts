/**
 * Phase 4 acceptance checks over a runner ledger (spec §13). Each returns pass/fail with counts, never a bare boolean.
 *   L1  every tick has exactly one decision per (strategy, candidate), and nothing else
 *   L2  every rejected decision has one rejection naming a §7.3 gate; no taken decision has one
 *   L3  every taken decision has a propensity in (0, 1]; randomized ones below 1
 *   L4  every branch set (taken, or a marked rejection) has exactly one sell-now-control branch, and it is the control
 *       (the control is an immediate sale of the whole size on the decision observation, not a no-trade arm)
 *   L5  no lookahead: decision inputs (and the previous read depth-drain compares with) available by the decision
 *       time; following observations after the decision observation and available by the mark time
 *   L6  every stored paper fill replays to the same hash (agent/sim replayFill)
 *   L7  the exit-quorum gate never decides alone: no decision fails it while passing the liquidity gate. With the
 *       default liquidity share (q ≤ 0.25·R_1) this holds by construction (R_1 ≥ 4q > q, so Q ≥ 2); quorum-guard@1 is
 *       kept as this sanity check, not as a policy.
 * Audit-chain verification (the fifth §13 item) needs the store's ledger tables; see README.
 */
import { replayFill } from "../sim/branches.js";
import { GATES } from "./types.js";
import type { MemoryLedger } from "./ledger.js";
import type { ObservationSource } from "./source.js";

export interface CheckResult { id: string; name: string; pass: boolean; checked: number; failed: number; examples: string[] }

export function checkLedger(L: MemoryLedger, source: ObservationSource, opts: { replay?: boolean; replayMax?: number } = {}): CheckResult[] {
  const out: CheckResult[] = [];
  const res = (id: string, name: string) => { const r: CheckResult = { id, name, pass: true, checked: 0, failed: 0, examples: [] }; out.push(r); return r; };
  const bad = (r: CheckResult, msg: string) => { r.pass = false; r.failed++; if (r.examples.length < 5) r.examples.push(msg); };

  const l1 = res("L1", "one decision per (tick, strategy, candidate)");
  const byTick = new Map<string, string[]>();
  for (const d of L.decisions) { const a = byTick.get(d.tick_id) ?? []; a.push(`${d.strategy}|${d.candidate_key}`); byTick.set(d.tick_id, a); }
  for (const t of L.ticks) {
    l1.checked++;
    const got = (byTick.get(t.id) ?? []).sort();
    const want = t.strategies.flatMap((s) => t.candidates.map((c) => `${s}|${c}`)).sort();
    if (got.length !== want.length || got.some((g, i) => g !== want[i])) bad(l1, `${t.id}: ${got.length} decisions, expected ${want.length}`);
  }
  for (const id of byTick.keys()) if (!L.ticks.some((t) => t.id === id)) bad(l1, `decisions for unknown tick ${id}`);

  const l2 = res("L2", "every rejection names a gate");
  for (const d of L.decisions) {
    l2.checked++;
    const r = L.rejections.get(d.id);
    if (d.action === "rejected" && (!r || !(GATES as readonly string[]).includes(r.gate) || r.failing[0] !== r.gate)) bad(l2, `${d.id}: rejection ${r ? r.gate : "missing"}`);
    if (d.action === "taken" && r) bad(l2, `${d.id}: taken but has a rejection`);
  }

  const l3 = res("L3", "propensity on every taken decision");
  for (const d of L.decisions.filter((x) => x.action === "taken")) {
    l3.checked++;
    if (d.propensity === null || !(d.propensity > 0 && d.propensity <= 1) || (d.randomized && d.propensity >= 1) || !d.logged_rule) bad(l3, `${d.id}: propensity ${d.propensity}, randomized ${d.randomized}`);
  }

  const l4 = res("L4", "one sell-now-control branch per branch set");
  for (const o of L.outcomes.values()) {
    if (o.status !== "filled") continue;
    l4.checked++;
    const ctl = o.branches.filter((b) => b.params?.kind === "sell-now-control");
    if (ctl.length !== 1 || !ctl[0].is_control || o.branches.filter((b) => b.is_control).length !== 1) bad(l4, `${o.decision_id}: ${ctl.length} control branches`);
  }

  const l5 = res("L5", "no lookahead");
  const avail = new Map<number, string>();
  const availOf = (pool: string, id: number, upTo: string) => {
    if (!avail.has(id)) for (const m of source.following(pool, "0000", upTo, 1e6)) avail.set(m.id, m.availableAt);
    return avail.get(id) ?? null;
  };
  const dec = new Map(L.decisions.map((d) => [d.id, d]));
  for (const d of L.decisions) {
    l5.checked++;
    if (d.inputs.availableAt !== null && d.inputs.availableAt > d.decided_at) bad(l5, `${d.id}: input available ${d.inputs.availableAt} after decision ${d.decided_at}`);
    const pa = d.inputs.prevAvailableAt ?? null;
    if (pa !== null && (pa > d.decided_at || (d.inputs.availableAt !== null && pa >= d.inputs.availableAt))) bad(l5, `${d.id}: previous read available ${pa}, decision observation ${d.inputs.availableAt}`);
  }
  for (const o of L.outcomes.values()) {
    const d = dec.get(o.decision_id)!;
    for (const id of o.following_observation_ids) {
      l5.checked++;
      const a = availOf(d.pool, id, o.marked_at);
      if (a === null || a > o.marked_at || (d.inputs.availableAt !== null && a <= d.inputs.availableAt)) bad(l5, `${o.decision_id}: following observation ${id} available ${a}`);
    }
  }

  const l7 = res("L7", "exit-quorum never decides alone (quorum-guard sanity check)");
  for (const r of L.rejections.values()) {
    if (!r.failing.includes("exit-quorum")) continue;
    l7.checked++;
    if (!r.failing.includes("liquidity")) bad(l7, `${r.decision_id}: rejected by exit-quorum with the liquidity gate passing (${r.detail})`);
  }

  if (opts.replay !== false) {
    const l6 = res("L6", "paper fills replay bit for bit");
    const load = (r: { observationId: string | number | null }) => source.load(Number(r.observationId));
    for (const o of L.outcomes.values()) for (const p of o.paperTrades) {
      if (opts.replayMax !== undefined && l6.checked >= opts.replayMax) break;
      l6.checked++;
      const rr = replayFill(p, load);
      if (!rr.matches) bad(l6, `${p.id}: ${rr.hash.slice(0, 12)} vs stored ${rr.storedHash.slice(0, 12)}`);
    }
  }
  return out;
}

/**
 * Quorum Guard against the common liquidity gate, on every decision with usable inputs: the guard fails when
 * Q < 2 (Q finite), the gate when q > share·R_1. `guardOnly` counts decisions the guard would decide on its own
 * (0 by construction at share ≤ 1); `gateOnly` counts those the gate rejects while Q ≥ 2 (the gate is the stricter).
 */
export function quorumGuardAgreement(L: MemoryLedger, liquidityShareOfR1 = 0.25) {
  const seen = new Set<string>();
  let n = 0, guardOnly = 0, gateOnly = 0, both = 0, neither = 0, qNull = 0;
  const examples: string[] = [];
  for (const d of L.decisions) {
    const x = d.inputs;
    if (x.qUi === null || x.R1 === null || x.amountInRaw === null || BigInt(x.amountInRaw) <= 0n) continue;
    const k = `${x.observationId}|${d.candidate_key}`; // one per (observation, candidate): every strategy sees the same inputs
    if (seen.has(k)) continue;
    seen.add(k);
    n++;
    if (x.Q === null) qNull++;
    const guard = x.Q !== null && x.Q < 2, gate = x.qUi > liquidityShareOfR1 * x.R1;
    if (guard && gate) both++; else if (guard) { guardOnly++; if (examples.length < 5) examples.push(`${d.candidate_key} obs ${x.observationId}: Q ${x.Q}, q ${x.qUi}, R_1 ${x.R1}`); } else if (gate) gateOnly++; else neither++;
  }
  return { inputs: n, guardOnly, gateOnly, bothReject: both, bothPass: neither, qInfinite: qNull, disagreements: guardOnly + gateOnly, examples };
}

/** Counts for a report: decisions by action and gate, randomization, marks. */
export function ledgerSummary(L: MemoryLedger) {
  const gates: Record<string, number> = {};
  for (const r of L.rejections.values()) gates[r.gate] = (gates[r.gate] ?? 0) + 1;
  const taken = L.decisions.filter((d) => d.action === "taken");
  const outcomes = [...L.outcomes.values()];
  // what each policy chose on the decisions it took (not outcomes): shows a conditional rule is not degenerate
  const policyRules: Record<string, Record<string, number>> = {};
  for (const d of taken) { const r = (policyRules[d.strategy] ??= {}); r[d.policy_rule ?? "none"] = (r[d.policy_rule ?? "none"] ?? 0) + 1; }
  return {
    policyRules,
    ticks: L.ticks.length, decisions: L.decisions.length, taken: taken.length, rejected: L.decisions.length - taken.length, gates,
    randomized: taken.filter((d) => d.randomized).length, rejectedMarked: [...L.rejections.values()].filter((r) => r.marked).length,
    outcomes: outcomes.length, outcomesFilled: outcomes.filter((o) => o.status === "filled").length, pending: L.pendingOutcomes().length,
    paperTrades: outcomes.reduce((a, o) => a + o.paperTrades.length, 0),
  };
}
