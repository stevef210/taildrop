/**
 * The hypothesis registry in the store (migration 6). Append-only: a draft, its checker verdict, its pre-registration
 * and every lifecycle event are rows that are never updated; the status is the latest event (§4.3).
 *
 *   proposeDraft        the draft and the checker's verdict; event 'proposed', then 'rejected' at once if it failed
 *   registerHypothesis  freezes draft + design into a prereg document, writes its sha256 before the first outcome window
 *                       opens (the store's clock, enforced by trigger), takes the family's next trial number, and
 *                       closes an audit batch so the hash-chained audit log dates the registration too
 *   startTesting        'testing' for every registered hypothesis whose first outcome window has opened
 *   concludeHypothesis  'supported' or 'rejected' from 'testing', with the evaluation that decided it
 *   retireHypothesis    'retired' from 'supported'
 *   preregChecks        the Phase 5 acceptance query: the view's gaps, plus a recomputed hash and the audit link's date
 *   familyTrials        the trial counter per family (§8.2 DSR's N)
 */
import type { Prov, Store } from "../store/db.js";
import { canonicalJson, sha256 } from "../store/provenance.js";
import { anomalyId, type Candidate } from "./detectors.js";
import { ESTIMANDS, familyPrefix } from "./estimands.js";
import { CHECKER_VERSION, type CheckResult } from "./checker.js";
import { catalogHash, type FeatureCatalog } from "./catalog.js";
import { contentHash, draftHash, draftId, type HypothesisDraft } from "./types.js";

export const PREREG_SCHEMA = "undertow-prereg/1";
const nowIso = () => new Date().toISOString();

/* ---------------- anomalies ---------------- */

/** Store detector candidates (idempotent: one row per detector and read). Returns the ids, new or existing. */
export function recordAnomalies(store: Store, cands: Candidate[], prov: Prov): { ids: string[]; inserted: number } {
  let inserted = 0;
  const ids = store.tx(() => cands.map((c) => {
    const id = anomalyId(c);
    const r = store.insert("anomalies", {
      id, detector: c.detector, detector_hash: c.detectorHash, pool: c.pool, observation_id: c.observationId, as_of: c.asOf, inputs_at: c.inputsAt,
      score: c.score, tier: c.tier, direction: c.direction, summary: c.summary, inputs_json: canonicalJson(c.inputs), details_json: canonicalJson({ ...c.details, template: c.template }),
    }, prov, { ignoreDuplicate: true });
    if (r.inserted) inserted++;
    return id;
  }));
  return { ids, inserted };
}

/* ---------------- drafts ---------------- */

/** content hashes of drafts that passed the checker (a new draft with one of these is a duplicate) */
export function passedContent(store: Store): Set<string> {
  return new Set((store.db.prepare("SELECT content_hash FROM hypothesis_drafts WHERE verdict = 'pass'").all() as any[]).map((r) => r.content_hash));
}
/** content hashes of every draft ever proposed, pass or fail (the pipeline does not propose the same content twice) */
export function proposedContent(store: Store): Set<string> {
  return new Set((store.db.prepare("SELECT content_hash FROM hypothesis_drafts").all() as any[]).map((r) => r.content_hash));
}

export interface Proposal { id: string; verdict: "pass" | "fail"; inserted: boolean; issues: CheckResult["issues"] }

/**
 * Write a draft with its checker verdict, and its lifecycle events, in one transaction. The same draft (same hash)
 * proposed again changes nothing. LLM drafts must carry their model and token counts (llm), the table refuses them otherwise.
 */
export function proposeDraft(store: Store, d: HypothesisDraft, check: CheckResult, prov: Prov, opts: { at?: string; llm?: { model: string; inputTokens: number; outputTokens: number } | null } = {}): Proposal {
  if (check.checker !== CHECKER_VERSION) throw new Error(`proposeDraft: verdict from ${check.checker}, expected ${CHECKER_VERSION}`);
  const id = draftId(d);
  const hash = draftHash(d);
  if (check.contentHash !== null && check.contentHash !== contentHash(d)) throw new Error(`proposeDraft: the verdict was computed for other content`);
  if (store.db.prepare("SELECT 1 FROM hypothesis_drafts WHERE id = ?").get(id)) return { id, verdict: check.verdict, inserted: false, issues: check.issues };
  const at = opts.at ?? nowIso();
  for (const a of d.evidence?.anomalies ?? []) if (!store.db.prepare("SELECT 1 FROM anomalies WHERE id = ?").get(a)) throw new Error(`proposeDraft: evidence anomaly ${a} is not in the store`);
  store.tx(() => {
    store.insert("hypothesis_drafts", {
      id, family: d.family, origin: d.origin, template: d.template, anomalies_json: canonicalJson(d.evidence?.anomalies ?? []), statement: d.statement,
      draft_json: canonicalJson(d), draft_hash: hash, content_hash: contentHash(d), proposed_at: at, checker: check.checker, verdict: check.verdict,
      errors_json: canonicalJson(check.issues), llm_json: opts.llm ? canonicalJson(opts.llm) : null,
    }, prov);
    store.insert("hypothesis_events", { draft_id: id, hypothesis_id: null, from_status: null, to_status: "proposed", at, reason: `proposed (${d.origin}${d.template ? `, ${d.template}` : ""})`, evidence_json: null }, prov);
    if (check.verdict === "fail") {
      store.insert("hypothesis_events", {
        draft_id: id, hypothesis_id: null, from_status: "proposed", to_status: "rejected", at, reason: `rule checker: ${[...new Set(check.issues.map((i) => i.code))].join(", ")}`,
        evidence_json: canonicalJson({ checker: check.checker, issues: check.issues }),
      }, prov);
    }
  });
  return { id, verdict: check.verdict, inserted: true, issues: check.issues };
}

/* ---------------- registration ---------------- */

export interface Design {
  /** first outcome window opens here (default: the next UTC midnight; the unit is the UTC day) */
  outcomeFrom?: string;
  /** development window before the sealed holdout, in days (§8.1: ≥ 14) */
  developmentDays?: number;
  /** sealed holdout, in days (§8.1: the last 7 days) */
  holdoutDays?: number;
  minPools?: number;
  minDayUnits?: number;
  note?: string;
}

const nextUtcMidnight = (iso: string) => { const d = new Date(iso); d.setUTCHours(24, 0, 0, 0); return d.toISOString(); };

export interface Registration { id: string; trialNo: number; preregHash: string; outcomeFrom: string; holdoutFrom: string }

/**
 * Freeze a passing, still-proposed draft into a pre-registration. The prereg document holds the draft, its hashes, the
 * checker version, the catalog it was checked against, the estimand's definition and the design; its sha256 is written
 * now, which the store refuses unless now is before the first outcome window.
 */
export function registerHypothesis(store: Store, draft: string, catalog: FeatureCatalog, design: Design, prov: Prov): Registration {
  const row = store.db.prepare("SELECT * FROM hypothesis_status WHERE draft_id = ?").get(draft) as any;
  if (!row) throw new Error(`register: no draft ${draft}`);
  if (row.verdict !== "pass") throw new Error(`register: draft ${draft} failed the rule checker`);
  if (row.status !== "proposed") throw new Error(`register: draft ${draft} is ${row.status}, not proposed`);
  const stored = store.db.prepare("SELECT draft_json, checker FROM hypothesis_drafts WHERE id = ?").get(draft) as any;
  const d = JSON.parse(stored.draft_json) as HypothesisDraft;
  const now = nowIso();
  const outcomeFrom = design.outcomeFrom ?? nextUtcMidnight(now);
  if (!(outcomeFrom > now)) throw new Error(`register: the first outcome window (${outcomeFrom}) must open after the registration (${now})`);
  const developmentDays = design.developmentDays ?? 14, holdoutDays = design.holdoutDays ?? 7;
  if (developmentDays < 14) throw new Error("register: §8.1 needs at least 14 development days");
  const holdoutFrom = new Date(Date.parse(outcomeFrom) + developmentDays * 86_400_000).toISOString();
  return store.tx(() => {
    const trialNo = Number((store.db.prepare("SELECT count(*) AS n FROM hypothesis_registry WHERE family = ?").get(d.family) as any).n) + 1;
    const id = `H-${familyPrefix(d.family)}-${String(trialNo).padStart(3, "0")}`;
    const doc = {
      schema: PREREG_SCHEMA, hypothesisId: id, family: d.family, trialNo, draftId: draft, draftHash: draftHash(d), contentHash: contentHash(d), draft: d,
      checker: stored.checker, catalogHash: catalogHash(catalog), estimand: ESTIMANDS[d.estimand] ?? null,
      design: {
        outcomeFrom, developmentDays, holdoutDays, holdoutFrom, evaluationAt: new Date(Date.parse(holdoutFrom) + holdoutDays * 86_400_000).toISOString(),
        minPools: design.minPools ?? 30, minDayUnits: design.minDayUnits ?? 20, multiplicity: "Benjamini–Hochberg q = 0.10 across the hypotheses concluded in the same calendar month (§8.1)", note: design.note ?? null,
      },
      registeredAt: now,
    };
    const preregHash = sha256(canonicalJson(doc));
    store.insert("hypothesis_registry", {
      id, draft_id: draft, family: d.family, trial_no: trialNo, content_hash: contentHash(d), prereg_json: canonicalJson(doc), prereg_hash: preregHash,
      registered_at: now, outcome_from: outcomeFrom, holdout_from: holdoutFrom,
    }, prov);
    store.insert("hypothesis_events", { draft_id: draft, hypothesis_id: id, from_status: "proposed", to_status: "registered", at: now, reason: `pre-registered, trial ${trialNo} of ${d.family}`, evidence_json: canonicalJson({ preregHash }) }, prov);
    store.auditBatch("hypothesis-register", { run_id: prov.run_id ?? null, reason: `${id} prereg ${preregHash.slice(0, 12)}`, summary: { hypothesis: id, preregHash, outcomeFrom } });
    return { id, trialNo, preregHash, outcomeFrom, holdoutFrom };
  });
}

/** 'testing' for every registered hypothesis whose first outcome window opened at or before `now`. */
export function startTesting(store: Store, prov: Prov, now = nowIso()): string[] {
  const due = store.db.prepare("SELECT draft_id, hypothesis_id, outcome_from FROM hypothesis_status WHERE status = 'registered' AND outcome_from <= ? ORDER BY hypothesis_id").all(now) as any[];
  store.tx(() => {
    for (const r of due) store.insert("hypothesis_events", { draft_id: r.draft_id, hypothesis_id: r.hypothesis_id, from_status: "registered", to_status: "testing", at: now, reason: `first outcome window opened ${r.outcome_from}`, evidence_json: null }, prov);
  });
  return due.map((r) => r.hypothesis_id);
}

function transition(store: Store, id: string, from: string, to: string, reason: string, evidence: unknown, prov: Prov) {
  const r = store.db.prepare("SELECT draft_id, status FROM hypothesis_status WHERE hypothesis_id = ?").get(id) as any;
  if (!r) throw new Error(`${to}: no hypothesis ${id}`);
  if (r.status !== from) throw new Error(`${to}: ${id} is ${r.status}, not ${from}`);
  store.insert("hypothesis_events", { draft_id: r.draft_id, hypothesis_id: id, from_status: from, to_status: to, at: nowIso(), reason, evidence_json: canonicalJson(evidence) }, prov);
}

/**
 * A verdict from the evaluator: 'supported' (gates pass on walk-forward and the sealed holdout) or 'rejected' (falsifier
 * met, or gates fail at the planned size). The evidence must name the evaluation record(s) that decided it.
 */
export function concludeHypothesis(store: Store, id: string, to: "supported" | "rejected", reason: string, evidence: { evaluations: string[]; [k: string]: unknown }, prov: Prov) {
  if (!evidence?.evaluations?.length) throw new Error(`${to}: a verdict names the evaluation records that decided it`);
  transition(store, id, "testing", to, reason, evidence, prov);
}

export function retireHypothesis(store: Store, id: string, reason: string, prov: Prov) { transition(store, id, "supported", "retired", reason, null, prov); }

/* ---------------- checks and counts ---------------- */

export interface PreregCheck {
  ok: boolean;
  registered: number;
  /** rows of the hypothesis_prereg_gaps view */
  gaps: Array<{ hypothesis_id: string; problem: string }>;
  /** prereg_hash ≠ sha256(prereg_json) */
  hashMismatch: string[];
  /** no audit batch covers the registration, or the batch is dated at or after the first outcome window */
  auditLate: string[];
}

/**
 * Phase 5 acceptance: every registered hypothesis has a prereg hash written before its first outcome window. Three
 * independent witnesses: the row's own ingested_at (the view), the hash recomputed from the stored document, and the
 * hash-chained audit link whose digest covers the row.
 */
export function preregChecks(store: Store): PreregCheck {
  const gaps = (store.db.prepare("SELECT hypothesis_id, problem FROM hypothesis_prereg_gaps").all() as any[]).map((r) => ({ hypothesis_id: r.hypothesis_id, problem: r.problem }));
  const regs = store.db.prepare("SELECT rowid AS rid, id, prereg_json, prereg_hash, outcome_from FROM hypothesis_registry ORDER BY rowid").all() as any[];
  const hashMismatch = regs.filter((r) => sha256(r.prereg_json) !== r.prereg_hash).map((r) => r.id);
  const covered = new Map<number, string>();
  for (const a of store.db.prepare("SELECT at, digest_json FROM audit_log WHERE action = 'batch' AND digest_json LIKE '%hypothesis_registry%' ORDER BY id").all() as any[]) {
    const t = JSON.parse(a.digest_json)?.tables?.hypothesis_registry;
    for (const [lo, hi] of (t?.ranges ?? []) as Array<[number, number]>) for (let i = lo; i <= hi; i++) if (!covered.has(i)) covered.set(i, a.at);
  }
  const auditLate = regs.filter((r) => { const at = covered.get(Number(r.rid)); return !at || at >= r.outcome_from; }).map((r) => r.id);
  return { ok: !gaps.length && !hashMismatch.length && !auditLate.length, registered: regs.length, gaps, hashMismatch, auditLate };
}

export interface FamilyTrials { family: string; trials: number; last_trial_no: number; registered: number; testing: number; supported: number; rejected: number; retired: number; first_registered_at: string; last_registered_at: string }

/** the trial counter per family (a ledger query: §8.2) */
export function familyTrials(store: Store): FamilyTrials[] {
  return (store.db.prepare("SELECT * FROM family_trials ORDER BY family").all() as any[]).map((r) => ({ ...r }));
}
/** trials of one family (0 when none) */
export const trialCount = (store: Store, family: string) => Number((store.db.prepare("SELECT ifnull(max(trials), 0) AS n FROM family_trials WHERE family = ?").get(family) as any).n);
