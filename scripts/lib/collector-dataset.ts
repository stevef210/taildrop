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
  qualityFlags?: string[];
  /** added by the loader: Date.parse(ts) and Date.parse(cycle) */
  t: number;
  cycleT: number;
};
export type TokenRow = { schema: number; kind?: string; ts: string; mint: string; risk?: any; topHolders?: any; exits?: any; t: number; [k: string]: unknown };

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

/** A successful row: no capture error and depth curves present. */
export const isOkRow = (r: CollectorRow) => !r.error && Array.isArray(r.eps);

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
