/**
 * Detection and drafting, end to end: detectors at a time (point in time) → anomaly rows → one draft per template the
 * hits belong to → rule checker → proposal. Nothing here registers a hypothesis: registration freezes a design and is
 * a deliberate step (registry.ts registerHypothesis, the CLI's `register`).
 */
import type { Prov, Store } from "../store/db.js";
import { isChainSource, type FeatureCatalog } from "./catalog.js";
import { checkDraft } from "./checker.js";
import { DETECTORS, detectorId, runDetector, type Candidate, type Detector } from "./detectors.js";
import { passedContent, proposeDraft, proposedContent, recordAnomalies, type Proposal } from "./registry.js";
import { templateById, TEMPLATES } from "./templates.js";
import { contentHash, type Origin } from "./types.js";

/** why a detector cannot run on a store: a feature it reads is missing from the registry, or is not chain-only */
export function detectorProblems(d: Detector, catalog: FeatureCatalog): string[] {
  const out: string[] = [];
  for (const f of d.reads) {
    const c = catalog.get(`${f.name}@${f.version}`);
    if (!c) out.push(`${f.name}@${f.version} is not in this store's feature registry`);
    else {
      if (!c.params.includes(f.params)) out.push(`${f.name}@${f.version} has no parameter set "${f.params}" here`);
      if (!isChainSource(c.sourceClass)) out.push(`${f.name}@${f.version} reads CoinGecko data (${c.sourceClass}); anomalies are permanent, so detectors read chain features only`);
    }
  }
  return out;
}

/** pools with any feature value available at asOf (point in time: a pool first read later is not there yet) */
export const poolsAsOf = (store: Store, asOf: string) =>
  (store.db.prepare("SELECT DISTINCT pool FROM features WHERE pool IS NOT NULL AND available_at <= ? ORDER BY pool").all(asOf) as any[]).map((r) => r.pool as string);

export interface DetectResult { asOf: string; pools: number; candidates: Candidate[]; skipped: Array<{ detector: string; problems: string[] }> }

/** Run every usable detector on every pool (or the given ones) at asOf. */
export function detect(store: Store, opts: { asOf: string; catalog: FeatureCatalog; pools?: string[]; detectors?: Detector[] }): DetectResult {
  const dets = opts.detectors ?? DETECTORS;
  const skipped = dets.map((d) => ({ detector: detectorId(d), problems: detectorProblems(d, opts.catalog) })).filter((s) => s.problems.length);
  const usable = dets.filter((d) => !skipped.some((s) => s.detector === detectorId(d)));
  const pools = opts.pools ?? poolsAsOf(store, opts.asOf);
  const candidates: Candidate[] = [];
  for (const pool of pools) for (const d of usable) { const c = runDetector(store, d, pool, opts.asOf); if (c) candidates.push(c); }
  return { asOf: opts.asOf, pools: pools.length, candidates, skipped };
}

/**
 * The detection schedule of a backfill scan: each pool read, once every feature value computed on it was available
 * (the latest available_at among them). Live, the detector runs at the end of each cycle instead.
 */
export function readTimes(store: Store, opts: { from?: string; to?: string } = {}): Array<{ pool: string; observationId: number; asOf: string }> {
  return (store.db.prepare(`SELECT f.pool, f.observation_id, max(f.available_at) AS at FROM features f JOIN observations o ON o.id = f.observation_id
      WHERE o.kind = 'pool-snapshot' AND f.pool IS NOT NULL GROUP BY f.pool, f.observation_id HAVING at >= ? AND at <= ? ORDER BY at, f.pool`)
    .all(opts.from ?? "", opts.to ?? "9999") as any[]).map((r) => ({ pool: r.pool, observationId: Number(r.observation_id), asOf: r.at }));
}

/** Detect at every read (readTimes), one pool at a time. */
export function scan(store: Store, opts: { catalog: FeatureCatalog; from?: string; to?: string; detectors?: Detector[] }): DetectResult & { reads: number } {
  const times = readTimes(store, opts);
  const all: Candidate[] = [];
  let skipped: DetectResult["skipped"] = [];
  for (const t of times) {
    const r = detect(store, { asOf: t.asOf, catalog: opts.catalog, pools: [t.pool], detectors: opts.detectors });
    skipped = r.skipped;
    all.push(...r.candidates);
  }
  return { asOf: times.at(-1)?.asOf ?? "", pools: new Set(times.map((t) => t.pool)).size, reads: times.length, candidates: all, skipped };
}

export interface DraftOutcome { template: string; proposal: Proposal | null; skipped: string | null; anomalies: number }

/**
 * Turn detector hits into drafts: one per template the hits belong to, citing up to `maxEvidence` of the hits (newest
 * first). A template whose content was already proposed (pass or fail) is not proposed again; its hits stay in the
 * anomalies table as evidence.
 */
export function draftFromCandidates(store: Store, cands: Candidate[], catalog: FeatureCatalog, prov: Prov, opts: { maxEvidence?: number } = {}): DraftOutcome[] {
  const { ids } = recordAnomalies(store, cands, prov);
  const byTemplate = new Map<string, string[]>();
  cands.forEach((c, i) => { const l = byTemplate.get(c.template) ?? []; l.push(ids[i]); byTemplate.set(c.template, l); });
  const out: DraftOutcome[] = [];
  for (const [tid, anomalyIds] of byTemplate) {
    const t = templateById(tid);
    if (!t) { out.push({ template: tid, proposal: null, skipped: "no such template", anomalies: anomalyIds.length }); continue; }
    const evidence = [...new Set(anomalyIds)].slice(-(opts.maxEvidence ?? 20));
    out.push(proposeTemplate(store, tid, "detector", evidence, catalog, prov, anomalyIds.length));
  }
  return out;
}

/** Propose every template (origin research-note) whose content has not been proposed yet. */
export function proposeTemplates(store: Store, catalog: FeatureCatalog, prov: Prov, origin: Origin = "research-note"): DraftOutcome[] {
  return TEMPLATES.map((t) => proposeTemplate(store, `${t.id}@${t.version}`, origin, [], catalog, prov, 0));
}

function proposeTemplate(store: Store, tid: string, origin: Origin, evidence: string[], catalog: FeatureCatalog, prov: Prov, hits: number): DraftOutcome {
  const t = templateById(tid)!;
  const draft = t.make(origin, evidence);
  if (proposedContent(store).has(contentHash(draft))) return { template: tid, proposal: null, skipped: "already proposed (same testable content)", anomalies: hits };
  const check = checkDraft(draft, { catalog, existing: passedContent(store) });
  return { template: tid, proposal: proposeDraft(store, draft, check, prov), skipped: null, anomalies: hits };
}
