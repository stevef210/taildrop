/** In-memory ledger: the runner's rows before the store has the ledger tables (migration 4, observe session). */
import { createHash } from "node:crypto";
import { canonicalJson } from "../sim/branches.js";
import type { DecisionRow, Ledger, OutcomeRow, RejectionRow, TickRow } from "./types.js";

export class MemoryLedger implements Ledger {
  ticks: TickRow[] = [];
  decisions: DecisionRow[] = [];
  rejections = new Map<string, RejectionRow>();
  outcomes = new Map<string, OutcomeRow>();
  private last = new Map<string, DecisionRow>();
  private taken = new Map<string, number>();

  addTick(t: TickRow) { this.ticks.push(t); }
  addDecision(d: DecisionRow, r: RejectionRow | null) {
    if ((d.action === "rejected") !== (r !== null)) throw new Error(`decision ${d.id}: a rejection row goes with, and only with, a rejected decision`);
    if (this.decisions.some((x) => x.id === d.id)) throw new Error(`decision ${d.id} already written`);
    this.decisions.push(d);
    if (r) this.rejections.set(d.id, r);
    this.last.set(`${d.strategy}|${d.candidate_key}`, d);
    if (d.action === "taken") { const k = `${d.strategy}|${d.pool}|${d.decided_at.slice(0, 10)}`; this.taken.set(k, (this.taken.get(k) ?? 0) + 1); }
  }
  addOutcome(o: OutcomeRow) {
    if (this.outcomes.has(o.decision_id)) throw new Error(`decision ${o.decision_id} already marked`);
    this.outcomes.set(o.decision_id, o);
  }
  pendingOutcomes() {
    return this.decisions.filter((d) => !this.outcomes.has(d.id) && (d.action === "taken" || this.rejections.get(d.id)?.marked));
  }
  lastDecision(strategy: string, candidateKey: string) { return this.last.get(`${strategy}|${candidateKey}`) ?? null; }
  takenOnDay(strategy: string, pool: string, day: string) { return this.taken.get(`${strategy}|${pool}|${day}`) ?? 0; }

  /** sha256 over every row, in write order: two runs on the same observations must give the same hash. */
  hash() {
    const h = createHash("sha256");
    for (const t of this.ticks) h.update(canonicalJson(t) + "\n");
    for (const d of this.decisions) h.update(canonicalJson(d) + "\n" + canonicalJson(this.rejections.get(d.id) ?? null) + "\n" + canonicalJson(this.outcomes.get(d.id) ?? null) + "\n");
    return h.digest("hex");
  }
}
