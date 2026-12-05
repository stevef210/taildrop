/**
 * First detectors (spec §4.1 "Detectors", §13 Phase 5). Deterministic rules over stored feature values, no LLM, no
 * network. Each reads a pool only through a PitReader, which answers with Store.featuresAsOf and refuses any time after
 * the detection time: a detector cannot see a value that was not available yet (I2). Each emits at most one anomaly
 * candidate per pool and detection time, tier "unusual" (a significance tier needs a registered test, which is what the
 * hypothesis it drafts is for).
 *
 * Detectors read chain features only: an anomaly row is permanent, and CoinGecko-derived values may be kept 24 h at most
 * (I3). Thresholds are registered constants; a new threshold is a new detector version.
 */
import type { Store } from "../store/db.js";
import { canonicalJson, sha256 } from "../store/provenance.js";

/** one feature value as a detector saw it */
export interface PitValue {
  id: number;
  name: string;
  version: number;
  params: string;
  value: unknown;
  inputs_at: string;
  available_at: string;
  observation_id: number | null;
}

/**
 * Point-in-time access to one pool's features. Every read goes through Store.featuresAsOf(pool, at) with at ≤ asOf;
 * asking for a later time throws.
 */
export class PitReader {
  /** every value handed out, in order (stored with the anomaly as its inputs) */
  readonly seen: PitValue[] = [];
  constructor(private readonly store: Pick<Store, "featuresAsOf">, readonly pool: string, readonly asOf: string) {}

  private read(name: string, version: number, params: string, at: string): PitValue | null {
    if (at > this.asOf) throw new Error(`point in time: a detector at ${this.asOf} asked for values as of ${at}`);
    const r = this.store.featuresAsOf(this.pool, at, [name]).find((x: any) => x.version === version && x.params_key === params) as any;
    if (!r) return null;
    if (r.available_at > this.asOf) throw new Error(`point in time: featuresAsOf returned a value available at ${r.available_at} after ${this.asOf}`);
    const v: PitValue = { id: Number(r.id), name: r.name, version: Number(r.version), params: r.params_key, value: r.value, inputs_at: r.inputs_at, available_at: r.available_at, observation_id: r.observation_id ?? null };
    this.seen.push(v);
    return v;
  }
  /** the latest value available at the detection time */
  latest(name: string, version: number, params = ""): PitValue | null { return this.read(name, version, params, this.asOf); }
  /** the value of the same feature that was latest just before `v` became available (the previous read it was computed on) */
  previous(v: PitValue): PitValue | null {
    const before = new Date(Date.parse(v.available_at) - 1).toISOString();
    const p = this.read(v.name, v.version, v.params, before);
    return p && p.inputs_at < v.inputs_at ? p : null;
  }
  /** up to n earlier values of the same feature, newest first */
  history(v: PitValue, n: number): PitValue[] {
    const out: PitValue[] = [];
    let cur: PitValue | null = v;
    while (out.length < n && (cur = this.previous(cur))) out.push(cur);
    return out;
  }
}

export interface Candidate {
  detector: string;
  detectorHash: string;
  pool: string;
  asOf: string;
  /** latest available_at among the values used (≤ asOf) */
  inputsAt: string;
  observationId: number | null;
  score: number;
  tier: "unusual";
  direction: "up" | "down" | null;
  summary: string;
  /** template id@version a hit proposes */
  template: string;
  inputs: PitValue[];
  details: Record<string, unknown>;
}

type Hit = { score: number; direction: "up" | "down" | null; summary: string; details: Record<string, unknown>; primary: PitValue };

export interface Detector {
  name: string;
  version: number;
  description: string;
  /** the template its hits propose */
  template: string;
  /** registered thresholds */
  constants: Record<string, number>;
  /** the features it reads (name, version, params): all must be chain features of the store's registry */
  reads: Array<{ name: string; version: number; params: string }>;
  detect(r: PitReader, k: Record<string, number>): Hit | null;
}

const num = (v: PitValue | null) => (v && typeof v.value === "number" && Number.isFinite(v.value) ? v.value : null);
const minutesApart = (a: PitValue, b: PitValue) => (Date.parse(a.inputs_at) - Date.parse(b.inputs_at)) / 60_000;
const pctText = (x: number) => `${(x * 100).toFixed(1)} %`;
const bpsText = (x: number) => `${+(x * 1e4).toFixed(2)} bps`;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export const DETECTORS: Detector[] = [
  {
    name: "depth-crunch", version: 1, template: "depth-damage-persists@1",
    description: "R_1 (depth left after the worst single LP withdraws, 5 % tolerance) fell by at least `fall` since the pool's previous read, at most `maxGapMin` earlier, and no LP owner exited.",
    constants: { fall: 0.25, maxGapMin: 90 },
    reads: [{ name: "eq.worst1", version: 1, params: "eps=0.05" }, { name: "lp.exited_owners", version: 1, params: "" }],
    detect(r, k) {
      const cur = r.latest("eq.worst1", 1, "eps=0.05");
      const prev = cur && r.previous(cur);
      const a = num(prev), b = num(cur);
      if (!cur || !prev || a === null || b === null || !(a > 0) || minutesApart(cur, prev) > k.maxGapMin) return null;
      const fall = 1 - b / a;
      if (fall < k.fall) return null;
      const exits = r.latest("lp.exited_owners", 1, "");
      if (!exits || exits.observation_id !== cur.observation_id || num(exits) !== 0) return null;
      return { primary: cur, score: fall, direction: "down", summary: `R_1 at 5 % fell ${pctText(fall)} in ${minutesApart(cur, prev).toFixed(0)} min with no LP exiting`, details: { unit: "fraction of the earlier R_1", r1Before: a, r1After: b, minutes: minutesApart(cur, prev), exitedOwners: 0 } };
    },
  },
  {
    name: "depth-move", version: 1, template: "depth-momentum@1",
    description: "R_0 (sellable depth to −5 %) changed by at least `move` (either way) since the pool's previous read, at most `maxGapMin` earlier.",
    constants: { move: 0.25, maxGapMin: 45 },
    reads: [{ name: "eq.depth0", version: 1, params: "eps=0.05" }],
    detect(r, k) {
      const cur = r.latest("eq.depth0", 1, "eps=0.05");
      const prev = cur && r.previous(cur);
      const a = num(prev), b = num(cur);
      if (!cur || !prev || a === null || b === null || !(a > 0) || minutesApart(cur, prev) > k.maxGapMin) return null;
      const change = b / a - 1;
      if (Math.abs(change) < k.move) return null;
      return { primary: cur, score: Math.abs(change), direction: change > 0 ? "up" : "down", summary: `R_0 at 5 % ${change > 0 ? "rose" : "fell"} ${pctText(Math.abs(change))} in ${minutesApart(cur, prev).toFixed(0)} min`, details: { unit: "fraction of the earlier R_0", r0Before: a, r0After: b, change, minutes: minutesApart(cur, prev) } };
    },
  },
  {
    name: "fee-spike", version: 1, template: "fee-decay@1",
    description: "The active fee is at least `ratio` × the median active fee of the pool's previous `history` reads (at least `minHistory` of them, the oldest at most `maxAgeMin` before the current read).",
    constants: { ratio: 1.5, history: 12, minHistory: 4, maxAgeMin: 360 },
    reads: [{ name: "pool.active_fee", version: 1, params: "" }],
    detect(r, k) {
      const cur = r.latest("pool.active_fee", 1, "");
      const fee = num(cur);
      if (!cur || fee === null) return null;
      const hist = r.history(cur, k.history).filter((h) => minutesApart(cur, h) <= k.maxAgeMin);
      const vals = hist.map(num).filter((x): x is number => x !== null);
      if (vals.length < k.minHistory) return null;
      const med = median(vals);
      if (!(med > 0) || fee < k.ratio * med) return null;
      return { primary: cur, score: fee / med, direction: "up", summary: `active fee ${bpsText(fee)} is ${(fee / med).toFixed(2)}× the median of the previous ${vals.length} reads (${bpsText(med)})`, details: { unit: "ratio to the recent median", fee, median: med, reads: vals.length } };
    },
  },
  {
    name: "quorum-flip", version: 1, template: "quorum-persistence@1",
    description: "The Exit Quorum for a sale of 0.25·R_0 (5 % tolerance, chain-only sizing) changed since the pool's previous read.",
    constants: { minChange: 1 },
    reads: [{ name: "chg.quorum_delta_rel", version: 1, params: "eps=0.05;rel=0.25" }],
    detect(r, k) {
      const cur = r.latest("chg.quorum_delta_rel", 1, "eps=0.05;rel=0.25");
      const d = num(cur);
      if (!cur || d === null || Math.abs(d) < k.minChange) return null;
      return { primary: cur, score: Math.abs(d), direction: d > 0 ? "up" : "down", summary: `Q (sale of 0.25·R_0) ${d > 0 ? "rose" : "fell"} by ${Math.abs(d)} since the previous read`, details: { unit: "wallets", delta: d } };
    },
  },
];

export const detectorId = (d: Detector) => `${d.name}@${d.version}`;
/** hash of what defines the detector: its constants, reads and rule source */
export const detectorHash = (d: Detector) => sha256(canonicalJson({ name: d.name, version: d.version, template: d.template, constants: d.constants, reads: d.reads, rule: d.detect.toString().replace(/\s+/g, " ") }));

/** Run one detector on one pool at one time. Point in time by construction (PitReader). */
export function runDetector(store: Pick<Store, "featuresAsOf">, d: Detector, pool: string, asOf: string): Candidate | null {
  const r = new PitReader(store, pool, asOf);
  const hit = d.detect(r, d.constants);
  if (!hit) return null;
  const inputs = dedupe(r.seen);
  const inputsAt = inputs.reduce((m, v) => (v.available_at > m ? v.available_at : m), "");
  return {
    detector: detectorId(d), detectorHash: detectorHash(d), pool, asOf, inputsAt, observationId: hit.primary.observation_id,
    score: hit.score, tier: "unusual", direction: hit.direction, summary: hit.summary, template: d.template, inputs, details: { ...hit.details, constants: d.constants },
  };
}

function dedupe(vs: PitValue[]): PitValue[] {
  const m = new Map<number, PitValue>();
  for (const v of vs) m.set(v.id, v);
  return [...m.values()].sort((a, b) => a.id - b.id);
}

/**
 * Anomaly id: one per detector and read. The same read seen again at a later detection time is the same anomaly, so a
 * re-run or a scan over overlapping times writes nothing new.
 */
export const anomalyId = (c: Pick<Candidate, "detector" | "pool" | "observationId" | "inputsAt">) =>
  `A-${sha256(canonicalJson([c.detector, c.pool, c.observationId ?? c.inputsAt])).slice(0, 16)}`;
