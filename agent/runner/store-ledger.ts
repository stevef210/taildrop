/**
 * The runner's Ledger on observe's store (migrations 4 and 5: ticks, decisions, gated rejections, decision_outcomes).
 * The store enforces the ledger invariants itself (one decision per tick/strategy/candidate, a gate per rejection,
 * a propensity per taken decision, exactly one sell-now-control control per branch set); this adapter only maps.
 *
 * The runner writes each tick and each mark through `commit`: one transaction holding the rows and the audit link
 * that covers them, so a process that dies mid-tick leaves neither a partial tick nor rows outside the audit chain.
 */
import type { Prov, Store } from "../store/db.js";
import type { LedgerDecision } from "../store/ledger.js";
import { MemoryLedger } from "./ledger.js";
import type { DecisionRow, Ledger, OutcomeRow, RejectionRow, TickRow } from "./types.js";

const asRow = (d: LedgerDecision | null) => d as unknown as DecisionRow | null;

export class StoreLedger implements Ledger {
  constructor(readonly store: Store, readonly prov: Prov) {
    if (!prov.run_id) throw new Error("StoreLedger: prov.run_id must be a run in the store (store.beginRun)");
  }
  addTick(t: TickRow) { this.store.addTick(t, this.prov); }
  addDecision(d: DecisionRow, r: RejectionRow | null) { this.store.addDecision(d as unknown as LedgerDecision, { rejection: r }, this.prov); }
  addOutcome(o: OutcomeRow) { this.store.addOutcome(o, this.prov); }
  pendingOutcomes() { return this.store.pendingOutcomes().map((d) => asRow(d)!); }
  lastDecision(strategy: string, candidateKey: string) { return asRow(this.store.lastDecision(strategy, candidateKey)); }
  takenOnDay(strategy: string, pool: string, day: string) { return this.store.takenOnDay(strategy, pool, day); }
  commit(what: string, t: string, write: () => void) {
    this.store.tx(() => { write(); this.store.auditBatch(what, { run_id: this.prov.run_id, summary: { t } }); });
  }
  /** close an audit batch for rows written outside `commit` (none from the runner) */
  closeBatch(action: string, summary?: unknown) { return this.store.auditBatch(action, { run_id: this.prov.run_id, summary }); }
}

/**
 * Writes to the store and mirrors every row in memory; every read comes from the store. checks.ts runs on the mirror,
 * and the mirror's hash must equal a memory-only run's: proof that the store-backed reads change no decision.
 */
export class MirroredStoreLedger extends StoreLedger {
  readonly mirror = new MemoryLedger();
  addTick(t: TickRow) { super.addTick(t); this.mirror.addTick(t); }
  addDecision(d: DecisionRow, r: RejectionRow | null) { super.addDecision(d, r); this.mirror.addDecision(d, r); }
  addOutcome(o: OutcomeRow) { super.addOutcome(o); this.mirror.addOutcome(o); }
}
