/**
 * Phase 4 acceptance checks over a runner ledger (spec §13). Each returns pass/fail with counts, never a bare boolean.
 *   L1  every tick has exactly one decision per (strategy, candidate), and nothing else
 *   L2  every rejected decision has one rejection naming a §7.3 gate; no taken decision has one
 *   L3  every taken decision has a propensity in (0, 1]; randomized ones below 1
 *   L4  every branch set (taken, or a marked rejection) has exactly one no-trade-control branch, and it is the control
 *   L5  no lookahead: decision inputs available by the decision time; following observations after the decision
 *       observation and available by the mark time
 *   L6  every stored paper fill replays to the same hash (agent/sim replayFill)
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

  const l4 = res("L4", "one no-trade-control branch per branch set");
  for (const o of L.outcomes.values()) {
    if (o.status !== "filled") continue;
    l4.checked++;
    const ctl = o.branches.filter((b) => b.params?.kind === "no-trade-control");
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
  }
  for (const o of L.outcomes.values()) {
    const d = dec.get(o.decision_id)!;
    for (const id of o.following_observation_ids) {
      l5.checked++;
      const a = availOf(d.pool, id, o.marked_at);
      if (a === null || a > o.marked_at || (d.inputs.availableAt !== null && a <= d.inputs.availableAt)) bad(l5, `${o.decision_id}: following observation ${id} available ${a}`);
    }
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

/** Counts for a report: decisions by action and gate, randomization, marks. */
export function ledgerSummary(L: MemoryLedger) {
  const gates: Record<string, number> = {};
  for (const r of L.rejections.values()) gates[r.gate] = (gates[r.gate] ?? 0) + 1;
  const taken = L.decisions.filter((d) => d.action === "taken");
  const outcomes = [...L.outcomes.values()];
  return {
    ticks: L.ticks.length, decisions: L.decisions.length, taken: taken.length, rejected: L.decisions.length - taken.length, gates,
    randomized: taken.filter((d) => d.randomized).length, rejectedMarked: [...L.rejections.values()].filter((r) => r.marked).length,
    outcomes: outcomes.length, outcomesFilled: outcomes.filter((o) => o.status === "filled").length, pending: L.pendingOutcomes().length,
    paperTrades: outcomes.reduce((a, o) => a + o.paperTrades.length, 0),
  };
}
