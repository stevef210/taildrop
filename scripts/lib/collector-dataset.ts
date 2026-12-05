/**
 * Shared loader for the collector panel (scripts/collector.ts output): one place that reads the
 * JSONL, validates the row schema, deduplicates to one row per pool and cycle, sorts by time and
 * reports coverage. Used by scripts/collector-eval.ts (T1/T2) and scripts/panel-study.ts.
 *
 * Deduplication (TD-05): two early cycles were collected twice during a collector restart. For each
 * pool × cycle keep the row with the newest schema, then the latest timestamp; on a full tie the
 * first row read wins. This is the rule scripts/panel-study.ts applied before this loader existed.
 *
 * Backward compatible: schemas 1–4 are read. Fields added in schema 4 (provenance and quality
 * flags) are simply absent on older rows.
 *
 * Three times per row (docs/RESEARCH-GATES.md, G-T):
 *   tObs        economic observation time: when the chain read started (captureStartedAt, or ts,
 *               which the collector sets to the same instant). The market state the row describes.
 *   tRetrieved  retrieval completion: when every request for the row had returned
 *               (captureCompletedAt; on legacy rows ts + ms, the same quantity).
 *   tAvail      prediction availability: the earliest time a forecaster could have used the row.
 *               Recorded rows: tRetrieved. Legacy rows (no captureCompletedAt): conservative,
 *               ts + ms + LEGACY_AVAIL_MARGIN_MS, or ts + LEGACY_AVAIL_NO_MS_MS when ms is missing.
 * Prediction origins and as-of joins use tAvail; outcomes are read at tObs. `t` stays Date.parse(ts)
 * (= tObs) for the descriptive scripts that sort and space rows by it.
 *
 * Quality tiers (docs/RESEARCH-GATES.md, G1–G7): classifyRow() puts every row in exactly one of
 * capture-error / legacy / rejected / sensitivity-only / research-valid. The primary study uses
 * research-valid rows only; isOkRow (any captured row) is kept for the descriptive studies.
 */
import fs from "node:fs";
import path from "node:path";

export const KNOWN_SCHEMAS = [1, 2, 3, 4] as const;
/** collector cadence: cycle ids are aligned to 30-minute boundaries */
export const DEFAULT_CADENCE_MS = 30 * 60_000;
/** daily pool-row files written by the collector (token rows live in tokens-YYYY-MM-DD.jsonl) */
export const POOL_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;
export const TOKEN_FILE = /^tokens-\d{4}-\d{2}-\d{2}\.jsonl$/;

export type QuorumAt = { usd: number; Q: number | null; margin?: number | null };
export type EpsEntry = {
  eps: number;
  Rk: Array<number | null>;
  RkUsd?: Array<number | null> | null;
  naive1?: number | null;
  naive2?: number | null;
  naiveK?: Array<number | null>;
  greedyK?: Array<number | null>;
  /** one-shot baselines (b) in-band capacity and (c) solo impact (rows from 2026-12-04 on) */
  capacityK?: Array<number | null>;
  soloK?: Array<number | null>;
  floor?: number | null;
  q: QuorumAt[];
};
export type CollectorRow = {
  schema: number;
  cycle: string;
  ts: string;
  pool: string;
  name?: string;
  baseToken?: string;
  cg?: Record<string, any> | null;
  chain?: Record<string, any>;
  eps?: EpsEntry[];
  error?: string;
  ms?: number;
  // schema 4 provenance
  solverCommit?: string;
  solverDirty?: boolean | null;
  modelVersion?: string;
  collectorRunId?: string;
  panelId?: string;
  captureStartedAt?: string;
  captureCompletedAt?: string;
  /** when the cycle's batched CoinGecko read (row.cg) returned (rows from 2026-12-04 on) */
  cgFetchedAt?: string | null;
  /** per-bin LP flow from bin arrays (rows from 2026-12-05 on; scripts/lib/lp-flow.ts LpFlowField) */
  lpFlow?: Record<string, any>;
  qualityFlags?: string[];
  /** added by the loader: Date.parse(ts) and Date.parse(cycle) */
  t: number;
  cycleT: number;
  /** added by the loader (rowTimes): economic observation, retrieval completion, prediction availability */
  tObs?: number;
  tRetrieved?: number;
  tAvail?: number;
  /** "recorded": captureCompletedAt present; "legacy-ms": ts + ms + margin; "legacy-bound": ts + one cadence */
  timing?: Timing;
};
export type TokenRow = { schema: number; kind?: string; ts: string; mint: string; risk?: any; topHolders?: any; exits?: any; t: number; tAvail?: number; timing?: Timing; [k: string]: unknown };
export type Timing = "recorded" | "legacy-ms" | "legacy-bound";

/** Legacy pool rows: added to ts + ms (covers the append and clock rounding). */
export const LEGACY_AVAIL_MARGIN_MS = 60_000;
/** Legacy pool rows without ms, and legacy token rows (stamped before their requests ran): one cadence. */
export const LEGACY_AVAIL_NO_MS_MS = 30 * 60_000;
export const LEGACY_TOKEN_AVAIL_MS = 30 * 60_000;

const parseTime = (x: unknown) => (typeof x === "string" ? Date.parse(x) : NaN);

/** The three times of a pool row (see the header). Pure; used by the loader and by hand-built rows. */
export function rowTimes(r: { ts: string; ms?: number; captureStartedAt?: string; captureCompletedAt?: string }): { tObs: number; tRetrieved: number; tAvail: number; timing: Timing } {
  const start = parseTime(r.captureStartedAt);
  const tObs = Number.isFinite(start) ? start : Date.parse(r.ts);
  const done = parseTime(r.captureCompletedAt);
  if (Number.isFinite(done) && done >= tObs) return { tObs, tRetrieved: done, tAvail: done, timing: "recorded" };
  if (typeof r.ms === "number" && Number.isFinite(r.ms) && r.ms >= 0) return { tObs, tRetrieved: tObs + r.ms, tAvail: tObs + r.ms + LEGACY_AVAIL_MARGIN_MS, timing: "legacy-ms" };
  return { tObs, tRetrieved: NaN, tAvail: tObs + LEGACY_AVAIL_NO_MS_MS, timing: "legacy-bound" };
}

/** Availability of a token row: captureCompletedAt when recorded, else ts + LEGACY_TOKEN_AVAIL_MS. */
export function tokenTimes(r: { ts: string; captureCompletedAt?: unknown }): { tAvail: number; timing: Timing } {
  const t = Date.parse(r.ts), done = parseTime(r.captureCompletedAt);
  return Number.isFinite(done) && done >= t ? { tAvail: done, timing: "recorded" } : { tAvail: t + LEGACY_TOKEN_AVAIL_MS, timing: "legacy-bound" };
}

/** Prediction availability of a pool row: the loader's value, or computed (hand-built rows). */
export const availAt = (r: CollectorRow) => (typeof r.tAvail === "number" && Number.isFinite(r.tAvail) ? r.tAvail : rowTimes(r).tAvail);
/** Availability of a token row (loader value or computed). */
export const tokenAvailAt = (r: TokenRow) => (typeof r.tAvail === "number" && Number.isFinite(r.tAvail) ? r.tAvail : tokenTimes(r).tAvail);

const isObj = (x: unknown): x is Record<string, any> => typeof x === "object" && x !== null && !Array.isArray(x);
const isTime = (x: unknown) => typeof x === "string" && Number.isFinite(Date.parse(x));

/** null when the row is usable, otherwise a short reason (counted in the load report). */
export function validateRow(x: unknown): string | null {
  if (!isObj(x)) return "not an object";
  if (!Number.isInteger(x.schema) || !(KNOWN_SCHEMAS as readonly number[]).includes(x.schema)) return `unknown schema ${JSON.stringify(x.schema)}`;
  if (!isTime(x.cycle)) return "bad cycle";
  if (!isTime(x.ts)) return "bad ts";
  if (typeof x.pool !== "string" || !x.pool) return "bad pool";
  if (x.error !== undefined) return typeof x.error === "string" ? null : "bad error field";
  if (!Array.isArray(x.eps)) return "no eps and no error";
  for (const e of x.eps) {
    if (!isObj(e) || typeof e.eps !== "number" || !Array.isArray(e.Rk) || !Array.isArray(e.q)) return "bad eps entry";
    for (const q of e.q) if (!isObj(q) || typeof q.usd !== "number" || !(q.Q === null || typeof q.Q === "number")) return "bad quorum entry";
  }
  if (x.schema >= 4 && x.qualityFlags !== undefined && !(Array.isArray(x.qualityFlags) && x.qualityFlags.every((f: unknown) => typeof f === "string"))) return "bad qualityFlags";
  return null;
}

/** keep `r` over `prev` for the same pool × cycle: newest schema, then latest timestamp */
export const preferRow = (r: { schema: number; ts?: string }, prev: { schema: number; ts?: string } | undefined) =>
  !prev || r.schema > prev.schema || (r.schema === prev.schema && (r.ts ?? "") > (prev.ts ?? ""));

export type LoadOptions = {
  /** applied before deduplication (e.g. only successful rows); a rejected row cannot displace a kept one */
  keep?: (r: CollectorRow) => boolean;
};
export type LoadResult = {
  dir: string;
  files: string[];
  lines: number;
  /** lines that are not JSON (e.g. a line still being written when the file was read) */
  parseErrors: number;
  invalid: number;
  invalidReasons: Record<string, number>;
  /** valid rows that passed `keep`, before deduplication */
  rawRows: number;
  duplicatesDropped: number;
  /** one row per pool × cycle, sorted by time (ts), then pool */
  rows: CollectorRow[];
  schemaCounts: Record<string, number>;
};

function readLines(dir: string, re: RegExp) {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => re.test(f)).sort() : [];
  const out: Array<{ file: string; line: string }> = [];
  for (const f of files) for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) if (line.trim()) out.push({ file: f, line });
  return { files, lines: out };
}

export function loadCollectorRows(dir: string, opts: LoadOptions = {}): LoadResult {
  const { files, lines } = readLines(dir, POOL_FILE);
  let parseErrors = 0, invalid = 0, rawRows = 0;
  const invalidReasons: Record<string, number> = {};
  const byKey = new Map<string, CollectorRow>();
  for (const { line } of lines) {
    let x: unknown;
    try { x = JSON.parse(line); } catch { parseErrors++; continue; }
    const why = validateRow(x);
    if (why) { invalid++; invalidReasons[why] = (invalidReasons[why] ?? 0) + 1; continue; }
    const r = x as CollectorRow;
    r.t = Date.parse(r.ts);
    r.cycleT = Date.parse(r.cycle);
    Object.assign(r, rowTimes(r));
    if (opts.keep && !opts.keep(r)) continue;
    rawRows++;
    const k = `${r.pool}|${r.cycle}`;
    if (preferRow(r, byKey.get(k))) byKey.set(k, r);
  }
  const rows = [...byKey.values()].sort((a, b) => a.t - b.t || (a.pool < b.pool ? -1 : a.pool > b.pool ? 1 : 0));
  const schemaCounts: Record<string, number> = {};
  for (const r of rows) schemaCounts[r.schema] = (schemaCounts[r.schema] ?? 0) + 1;
  return { dir, files, lines: lines.length, parseErrors, invalid, invalidReasons, rawRows, duplicatesDropped: rawRows - rows.length, rows, schemaCounts };
}

/** A captured row: no capture error and depth curves present. Says nothing about quality: see classifyRow. */
export const isOkRow = (r: CollectorRow) => !r.error && Array.isArray(r.eps);

// ---------- quality gates (docs/RESEARCH-GATES.md) ----------
export const GATES_VERSION = "research-gates/1 (fixed 2026-12-04, before any T1 outcome was computed)";
/** a row carrying one of these is not used in any analysis (only counted) */
export const BLOCKING_FLAGS = ["capture-error", "share-mismatch", "missing-usd-price"] as const;
/** a row carrying one of these (and nothing blocking) is an approximation: sensitivity analyses only */
export const APPROXIMATE_FLAGS = ["attribution-below-99pct", "traversal-violation", "transfer-fee-cap-binds", "slot-spread-over-150"] as const;
const KNOWN_FLAGS = new Set<string>([...BLOCKING_FLAGS, ...APPROXIMATE_FLAGS]);
/** depth curves are rounded to 6 significant digits by the collector */
const CURVE_REL_TOL = 1e-5;

export type Tier = "capture-error" | "legacy" | "rejected" | "sensitivity-only" | "research-valid";
export const TIERS: readonly Tier[] = ["research-valid", "sensitivity-only", "legacy", "rejected", "capture-error"];
export type Classified = { tier: Tier; reasons: string[] };

/** The panel every research-valid row must come from: the panelId on the earliest schema ≥ 4 row (by tObs). */
export function referencePanelId(rows: CollectorRow[]): string | null {
  let best: CollectorRow | null = null;
  for (const r of rows) if (r.schema >= 4 && typeof r.panelId === "string" && r.panelId && (!best || (r.tObs ?? r.t) < (best.tObs ?? best.t))) best = r;
  return best?.panelId ?? null;
}

const nonIncreasing = (c: Array<number | null> | null | undefined) => {
  if (!Array.isArray(c) || !c.length) return false;
  for (let k = 0; k < c.length; k++) {
    const x = c[k];
    if (typeof x !== "number" || !Number.isFinite(x) || x < 0) return false;
    if (k > 0 && x > (c[k - 1] as number) * (1 + CURVE_REL_TOL) + 1e-12) return false;
  }
  return true;
};

/**
 * One tier per row (G1–G7 of docs/RESEARCH-GATES.md). Reads only the row's own capture metadata and
 * curve shape, never an outcome. `panelId`: the reference panel (referencePanelId of the loaded rows).
 */
export function classifyRow(r: CollectorRow, ctx: { panelId: string | null }): Classified {
  // G1 captured
  if (r.error || !Array.isArray(r.eps)) return { tier: "capture-error", reasons: [r.error ? "capture error" : "no depth curves"] };
  // G2 schema with provenance and quality flags
  if (r.schema < 4) return { tier: "legacy", reasons: [`schema ${r.schema}: no provenance or quality flags`] };
  const rejected: string[] = [];
  // G3 provenance and timing recorded
  if (!r.solverCommit || r.solverCommit === "unknown") rejected.push("no solver commit");
  if (!r.modelVersion) rejected.push("no model version");
  if (!r.collectorRunId) rejected.push("no collector run id");
  if (!r.panelId) rejected.push("no panel id");
  if (!Array.isArray(r.qualityFlags)) rejected.push("no quality flags");
  if (rowTimes(r).timing !== "recorded") rejected.push("no capture completion time");
  // G4 frozen panel
  if (r.panelId && ctx.panelId && r.panelId !== ctx.panelId) rejected.push("different panel");
  // G5 blocking and unknown flags
  const flags = Array.isArray(r.qualityFlags) ? r.qualityFlags : [];
  for (const f of flags) {
    if ((BLOCKING_FLAGS as readonly string[]).includes(f)) rejected.push(`flag ${f}`);
    else if (!KNOWN_FLAGS.has(f)) rejected.push(`unknown flag ${f}`);
  }
  // G6 depth curves present, finite, non-negative and non-increasing in k
  if (!r.eps.length) rejected.push("empty depth curves");
  for (const e of r.eps) if (!nonIncreasing(e.Rk)) { rejected.push("depth curve not finite or not non-increasing"); break; }
  if (rejected.length) return { tier: "rejected", reasons: rejected };
  // G7 approximations: sensitivity only
  const approx = flags.filter((f) => (APPROXIMATE_FLAGS as readonly string[]).includes(f)).map((f) => `flag ${f}`);
  if (r.solverDirty !== false) approx.push(r.solverDirty ? "solver had uncommitted changes" : "solver state unknown");
  return approx.length ? { tier: "sensitivity-only", reasons: approx } : { tier: "research-valid", reasons: [] };
}

export type TierReport = {
  gates: string;
  panelId: string | null;
  /** every row after deduplication (capture errors included) */
  allAttempts: number;
  captured: number;
  counts: Record<Tier, number>;
  reasons: Record<string, number>;
  timing: Record<Timing, number>;
};

/** Classify every row; returns the rows of each tier and the counts. Rows are not modified. */
export function tierRows(rows: CollectorRow[]) {
  const panelId = referencePanelId(rows);
  const byTier = Object.fromEntries(TIERS.map((t) => [t, [] as CollectorRow[]])) as Record<Tier, CollectorRow[]>;
  const reasons: Record<string, number> = {};
  const timing: Record<Timing, number> = { recorded: 0, "legacy-ms": 0, "legacy-bound": 0 };
  for (const r of rows) {
    const c = classifyRow(r, { panelId });
    byTier[c.tier].push(r);
    for (const why of c.reasons) reasons[`${c.tier}: ${why}`] = (reasons[`${c.tier}: ${why}`] ?? 0) + 1;
    timing[r.timing ?? rowTimes(r).timing]++;
  }
  const counts = Object.fromEntries(TIERS.map((t) => [t, byTier[t].length])) as Record<Tier, number>;
  const report: TierReport = { gates: GATES_VERSION, panelId, allAttempts: rows.length, captured: rows.length - counts["capture-error"], counts, reasons, timing };
  return { byTier, report };
}

/** The analysis sets of docs/RESEARCH-GATES.md: primary, sensitivity (adds approximations), legacy-inclusive. */
export function analysisSets(byTier: Record<Tier, CollectorRow[]>) {
  const sort = (v: CollectorRow[]) => [...v].sort((a, b) => a.t - b.t || (a.pool < b.pool ? -1 : a.pool > b.pool ? 1 : 0));
  return {
    primary: sort(byTier["research-valid"]),
    sensitivity: sort([...byTier["research-valid"], ...byTier["sensitivity-only"]]),
    legacyInclusive: sort([...byTier["research-valid"], ...byTier["sensitivity-only"], ...byTier.legacy]),
  };
}

/** Markdown lines for a tier report (no outcome data). */
export function describeTiers(t: TierReport): string[] {
  const c = t.counts;
  const out = [
    `Quality tiers (${t.gates}; reference panel ${t.panelId ?? "none"}): all attempts ${t.allAttempts}; captured ${t.captured}; research-valid ${c["research-valid"]}; sensitivity-only ${c["sensitivity-only"]}; legacy (schema < 4) ${c.legacy}; rejected ${c.rejected}; capture errors ${c["capture-error"]}.`,
    `Timing: ${t.timing.recorded} rows with a recorded completion time, ${t.timing["legacy-ms"]} legacy rows available at ts + ms + ${LEGACY_AVAIL_MARGIN_MS / 1000} s, ${t.timing["legacy-bound"]} legacy rows available at ts + ${LEGACY_AVAIL_NO_MS_MS / 60_000} min.`,
  ];
  const rs = Object.entries(t.reasons).sort((a, b) => b[1] - a[1]);
  if (rs.length) out.push(`Reasons: ${rs.map(([k, v]) => `${k} ${v}`).join("; ")}.`);
  return out;
}

/** Token-level rows per mint, oldest first. Invalid / unparsable lines are counted and skipped. */
export function loadTokenRows(dir: string) {
  const { files, lines } = readLines(dir, TOKEN_FILE);
  let parseErrors = 0, invalid = 0;
  const byMint = new Map<string, TokenRow[]>();
  for (const { line } of lines) {
    let x: any;
    try { x = JSON.parse(line); } catch { parseErrors++; continue; }
    if (!isObj(x) || typeof x.mint !== "string" || !isTime(x.ts)) { invalid++; continue; }
    x.t = Date.parse(x.ts);
    Object.assign(x, tokenTimes(x as { ts: string }));
    (byMint.get(x.mint) ?? byMint.set(x.mint, []).get(x.mint)!).push(x as TokenRow);
  }
  for (const v of byMint.values()) v.sort((a, b) => a.t - b.t);
  return { files, lines: lines.length, parseErrors, invalid, byMint };
}

export type PoolCoverage = {
  pool: string;
  /** cadence slots from the panel's first to last cycle (the panel is frozen: every pool is expected every cycle) */
  expected: number;
  captured: number;
  /** largest distance between consecutive captured cycles of this pool, minutes (30 = none missing) */
  largestGapMin: number;
  largestGapFrom: string | null;
  firstCycle: string;
  lastCycle: string;
};
export type Coverage = {
  cadenceMin: number;
  firstCycle: string | null;
  lastCycle: string | null;
  expectedCycles: number;
  cyclesSeen: number;
  /** runs of cycle slots with no row from any pool */
  panelGaps: Array<{ from: string; to: string; missingCycles: number }>;
  perPool: PoolCoverage[];
  summary: { pools: number; capturedMin: number; capturedMedian: number; capturedMax: number; expectedPerPool: number; capturedShare: number; largestGapMinMax: number; largestGapMinMedian: number };
};

/** Expected vs captured cycles per pool, largest gap per pool, and panel-wide missing cycles. */
export function coverage(rows: Array<Pick<CollectorRow, "pool" | "cycle" | "cycleT">>, cadenceMs = DEFAULT_CADENCE_MS): Coverage {
  const iso = (t: number) => new Date(t).toISOString();
  const cyc = [...new Set(rows.map((r) => r.cycleT))].sort((a, b) => a - b);
  if (!cyc.length) return { cadenceMin: cadenceMs / 60_000, firstCycle: null, lastCycle: null, expectedCycles: 0, cyclesSeen: 0, panelGaps: [], perPool: [], summary: { pools: 0, capturedMin: 0, capturedMedian: 0, capturedMax: 0, expectedPerPool: 0, capturedShare: 0, largestGapMinMax: 0, largestGapMinMedian: 0 } };
  const first = cyc[0], last = cyc[cyc.length - 1];
  const expectedCycles = Math.round((last - first) / cadenceMs) + 1;
  const panelGaps: Coverage["panelGaps"] = [];
  for (let i = 1; i < cyc.length; i++) {
    const missing = Math.round((cyc[i] - cyc[i - 1]) / cadenceMs) - 1;
    if (missing > 0) panelGaps.push({ from: iso(cyc[i - 1] + cadenceMs), to: iso(cyc[i] - cadenceMs), missingCycles: missing });
  }
  const byPool = new Map<string, number[]>();
  for (const r of rows) (byPool.get(r.pool) ?? byPool.set(r.pool, []).get(r.pool)!).push(r.cycleT);
  const perPool: PoolCoverage[] = [];
  for (const [pool, ts] of byPool) {
    const s = [...new Set(ts)].sort((a, b) => a - b);
    let gap = cadenceMs, from: number | null = null;
    for (let i = 1; i < s.length; i++) if (s[i] - s[i - 1] > gap) { gap = s[i] - s[i - 1]; from = s[i - 1]; }
    perPool.push({ pool, expected: expectedCycles, captured: s.length, largestGapMin: gap / 60_000, largestGapFrom: from === null ? null : iso(from), firstCycle: iso(s[0]), lastCycle: iso(s[s.length - 1]) });
  }
  perPool.sort((a, b) => a.captured - b.captured || b.largestGapMin - a.largestGapMin || (a.pool < b.pool ? -1 : 1));
  const caps = perPool.map((p) => p.captured).sort((a, b) => a - b);
  const gaps = perPool.map((p) => p.largestGapMin).sort((a, b) => a - b);
  return {
    cadenceMin: cadenceMs / 60_000, firstCycle: iso(first), lastCycle: iso(last), expectedCycles, cyclesSeen: cyc.length, panelGaps, perPool,
    summary: {
      pools: perPool.length, capturedMin: caps[0], capturedMedian: caps[Math.floor(caps.length / 2)], capturedMax: caps[caps.length - 1], expectedPerPool: expectedCycles,
      capturedShare: caps.reduce((a, b) => a + b, 0) / (expectedCycles * perPool.length),
      largestGapMinMax: gaps[gaps.length - 1], largestGapMinMedian: gaps[Math.floor(gaps.length / 2)],
    },
  };
}

/** Markdown lines describing a load and its coverage (no outcome data). */
export function describeLoad(load: LoadResult, cov: Coverage, label = "rows"): string[] {
  const s = cov.summary;
  const out = [
    `Source \`${load.dir}\`: ${load.files.length} file(s), ${load.lines} lines; ${load.parseErrors} unparsable, ${load.invalid} failed schema validation${load.invalid ? ` (${Object.entries(load.invalidReasons).map(([k, v]) => `${k}: ${v}`).join(", ")})` : ""}.`,
    `${load.rawRows} ${label} before deduplication, ${load.duplicatesDropped} duplicate pool × cycle rows removed, ${load.rows.length} kept. Schemas: ${Object.entries(load.schemaCounts).map(([k, v]) => `v${k} ${v}`).join(", ") || "none"}.`,
    `Coverage: cycles ${cov.firstCycle} … ${cov.lastCycle} (${cov.cadenceMin}-minute cadence): ${cov.expectedCycles} expected, ${cov.cyclesSeen} with any row. Per pool (${s.pools} pools): captured ${s.capturedMin} / ${s.capturedMedian} / ${s.capturedMax} (min / median / max) of ${s.expectedPerPool} expected, ${(100 * s.capturedShare).toFixed(1)} % overall; largest gap per pool median ${s.largestGapMinMedian} min, max ${s.largestGapMinMax} min.`,
  ];
  if (cov.panelGaps.length) out.push(`Cycles with no row from any pool: ${cov.panelGaps.map((g) => `${g.from} … ${g.to} (${g.missingCycles})`).join("; ")}.`);
  return out;
}
