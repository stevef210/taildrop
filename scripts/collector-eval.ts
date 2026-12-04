/**
 * Evaluate collector data (scripts/collector.ts) for tests T1 and T2.
 * The analysis is fixed here before outcome data exists (pre-registration).
 *
 * T2  Quorum time stability: per-pool consecutive cycles (gap ≤ 45 min), how often Q
 *     changes, median |ΔQ| per hour, and margin-to-flip distribution.
 *
 * T1  Predictive validity. One sample per pool per hour at time t. Outcome within
 *     horizon H ∈ {24h, 72h}: executable depth R0 (USD, ε = 5 %) falls to ≤ 50 % of its
 *     value at t at any later observation within (t, t+H], OR the CoinGecko base-token
 *     USD price falls ≥ 30 %. Samples whose horizon is not yet fully observed are dropped.
 *     Base model (everything CoinGecko + simple concentration already offers):
 *                  log R0usd, log volume24h, log reserve, HHI, top-1 LP share, |price change 24h|,
 *                  GT score, log holder count, top-10 holder %, log(top non-LP holder value / R0usd),
 *                  24h realized volatility (CoinGecko hourly OHLCV), 24h sell/buy volume ratio
 *     Full model:  base + log(Q@$2K, capped at 50) + R1/R0
 *     Also reported: GT score alone (CoinGecko's own token score) as a reference model.
 *     (Base features from CoinGecko token info / OHLCV were added 2026-12-03, before any
 *     outcome window had elapsed.)
 *     Logistic regression (ridge, standardized). Time split: first 60 % of sample time
 *     trains, last 40 % tests. 95 % CI for AUC(full) − AUC(base) from a pool-clustered
 *     bootstrap of the test set (models fixed).
 *     Acceptance: ΔAUC ≥ 0.02 with CI excluding 0; otherwise report the negative result.
 *
 *   npx tsx scripts/collector-eval.ts [dataDir=data/collector] [--no-ohlcv]
 *
 * ═══ AMENDMENT 1 — 2026-12-03 (UTC) ═══════════════════════════════════════════════════════
 * Written and committed BEFORE any T1 result (AUC, event rate, events by Q) was computed or
 * viewed on collector data; it was tested on synthetic data only. Reason: an external audit
 * (docs/JUDGE_PREP.md, Revision 2 note and §4.0) found ways in which the evaluator above can
 * use information from after the prediction time t, and can count unobserved windows as
 * non-events. The original text above is kept unchanged; where the two differ, this
 * amendment governs. Leak paths with line numbers of the pre-amendment file and the
 * reasoning: docs/T1-AMENDMENT.md.
 *
 *  A1 Data. Rows come from scripts/lib/collector-dataset.ts: schema-validated, one row per
 *     pool × cycle (newest schema, then latest timestamp, as scripts/panel-study.ts), sorted
 *     by time. Duplicates removed and coverage (expected vs captured cycles, largest gap per
 *     pool) are reported.
 *  A2 Purged split. The test cut stays at the 60 % quantile of sample time (t ≥ cut tests).
 *     A training sample counts only if t + H < cut, so no training outcome window reaches
 *     into the test period. The number purged is reported.
 *  A3 Token rows (GT score, holders, top holders) are joined only at or before t (before:
 *     up to 1 h after). A token row more than 12 h older than t counts as missing.
 *  A4 Volatility uses only hourly candles closed by t: start × 1000 + 1 h ≤ t (CoinGecko pool
 *     OHLCV timestamps are interval starts), i.e. the candles that closed in (t − 24 h, t];
 *     at least 6 closes, else missing.
 *  A5 Labels are positive / negative / censored. An outcome is read only at rows where it is
 *     observed (depth and price for the main outcome). A window (t, t + H] counts only if it
 *     is fully observed: no stretch longer than 90 min without an observation (starting at t),
 *     and the last observation at most 45 min before t + H. Otherwise the sample is censored
 *     and left out, whether or not an event was seen before the gap (symmetric, so censoring
 *     cannot favour either class). Windows ending after the last collected row are pending
 *     (as before). Censored and pending counts are reported.
 *  A6 Missing ≠ zero. Every feature that can be missing gets a 0/1 missing flag next to it
 *     (value 0 when missing); a sample is not dropped for a missing feature. Still required,
 *     as before: a CoinGecko pool block, R0 > 0 and, for an outcome with a price leg, the
 *     price at t. Q: missing (no quorum entry, or no USD price for the sold token) is its own
 *     flag; Q = ∞ (no finite coalition) keeps the pre-registered value log(1 + 50).
 *  A7 Horizons. 24 h is the primary test; the acceptance rule above applies to it. 72 h stays
 *     pre-registered but is reported "not evaluable yet" whenever the purge leaves fewer
 *     than MIN_TRAIN training samples or MIN_CLASS_TRAIN of either class (with a 60/40 split
 *     that needs more than 8/3 × H = 192 h of collected data).
 *  A8 Secondary analyses, labelled as such, no acceptance rule: price-only and depth-only
 *     outcomes; depth in sold-token units (R0 in tokens ≤ 50 %); exact vs greedy quorum, both
 *     read from the stored curves k ≤ 10 (schema ≥ 3 rows; beyond 10 encoded as 11); a
 *     token-clustered bootstrap CI next to the pool-clustered one.
 *  A9 Event counts are reported by unique base token as well as by pool.
 *
 *   npx tsx scripts/collector-eval.ts [dataDir=data/collector] [--no-ohlcv] [--no-t1]
 *   --no-t1: data coverage and T2 only; no outcome is computed.
 *
 * ═══ RESEARCH GATES — 2026-12-04 (UTC) ════════════════════════════════════════════════════
 * docs/RESEARCH-GATES.md, fixed before any T1 outcome was computed (tested on synthetic data only):
 *  G-T Times. The prediction origin of a sample is the row's availability time tAvail (when the
 *      capture had finished, scripts/lib/collector-dataset.ts rowTimes), not its stamp ts, which the
 *      collector sets before the chain read. Token rows join only if available (captureCompletedAt,
 *      or ts + 30 min on legacy token rows) at or before the origin; candles must close by the
 *      origin. Outcomes are read at later rows' observation time tObs, strictly after the origin,
 *      and the window is (origin, origin + H].
 *  G1–G7 Tiers. The primary analysis uses research-valid rows only (features and outcome
 *      observations alike). Sensitivity (research-valid + sensitivity-only) and legacy-inclusive
 *      (+ schema < 4 rows) analyses are reported separately, labelled, with no acceptance rule.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadCollectorRows, loadTokenRows, coverage, describeLoad, isOkRow, availAt, tokenAvailAt, tierRows, analysisSets, describeTiers, type CollectorRow, type TokenRow } from "./lib/collector-dataset.js";

export const EPS = 0.05;
export const SIZE = 2_000;
export const HOURS = [24, 72];
export const PRIMARY_H = 24;
const HOUR = 3.6e6;
/** A5: longest stretch without an outcome observation inside a window */
export const MAX_GAP_MS = 90 * 60_000;
/** A5: the last observation must be this close to t + H */
export const END_TOL_MS = 45 * 60_000;
/** A3: older token rows count as missing */
export const TOKEN_MAX_AGE_MS = 12 * HOUR;
/** original sufficiency rule (all labelled samples) */
export const MIN_SAMPLES = 200, MIN_CLASS = 20;
/** A7: after the purge */
export const MIN_TRAIN = 100, MIN_CLASS_TRAIN = 10, MIN_CLASS_TEST = 10;
const KMAX = 10;
const QCAP = 50;

type Row = CollectorRow;
/** null = missing (A6) */
type F = number | null;
const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const lg = (x: unknown): F => (finite(x) ? Math.log(1 + Math.max(0, x)) : null);

export const epsRow = (r: Row) => r.eps?.find((e) => e.eps === EPS);
export const qAt = (r: Row, usd: number) => epsRow(r)?.q.find((x) => x.usd === usd);
const med = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };

/** A3 + G-T: the latest token row AVAILABLE at or before t (its requests had finished), and observed no more than maxAge before t */
export function tokenAt(v: TokenRow[] | undefined, t: number, maxAge = TOKEN_MAX_AGE_MS): TokenRow | null {
  if (!v?.length) return null;
  let best: TokenRow | null = null;
  for (const x of v) if (tokenAvailAt(x) <= t && x.t <= t && (!best || x.t >= best.t)) best = x;
  return best && t - best.t <= maxAge ? best : null;
}

/** A4: 24h realized volatility (std of hourly log returns) from hourly candles CLOSED by t. Candle timestamps are interval starts (seconds). */
export function realizedVol(o: number[][] | undefined, t: number): number | null {
  if (!o) return null;
  const closes = o.filter((c) => c[0] * 1000 + HOUR <= t && c[0] * 1000 + HOUR > t - 24 * HOUR).sort((a, b) => a[0] - b[0]).map((c) => c[4]).filter((c) => c > 0);
  if (closes.length < 6) return null;
  const rets = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
  const m = rets.reduce((a, b) => a + b, 0) / rets.length;
  return Math.sqrt(rets.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, rets.length - 1));
}

export const BASE_NAMES = ["log R0usd", "log volume24h", "log reserve", "HHI", "top-1 LP share", "abs 24h change", "GT score", "log holders", "top-10 holder %", "log(1 + non-LP holder value / R0)", "realized vol", "log sell/buy"];
export const QUORUM_NAMES = ["log(1 + Q@$2K)", "R1/R0"];
export type FeatureSet = {
  base: F[];
  /** exact Exit Quorum at $2K (pre-registered encoding) and R1/R0 */
  quorum: F[];
  /** schema ≥ 3: exact and greedy quorum read from the stored curves k ≤ 10 (A8), else null */
  exactK10: F[] | null;
  greedyK10: F[] | null;
  gt: F[];
  qKind: "finite" | "infinite" | "missing";
};
export type Ctx = { tokens: Map<string, TokenRow[]>; ohlcv: Map<string, number[][]> };

const curveOf = (c: Array<number | null> | undefined) => (c && c.length && c.every(finite) ? (c as number[]) : null);
const padTo = (c: number[], n: number) => (c.length >= n ? c : [...c, ...Array(n - c.length).fill(c[c.length - 1])]);
/** first k with curve[k] below the sale (relative tolerance as scripts/panel-study.ts); null = not within the curve */
const quorumOf = (curve: number[], q: number) => { for (let k = 0; k < curve.length; k++) if (curve[k] < q - q * 1e-9) return k; return null; };

/** Features at the row's prediction origin (G-T: its availability time). null when the sample cannot be formed (no ε row, no R0, no CoinGecko block). */
export function features(r: Row, ctx: Ctx): FeatureSet | null {
  const e = epsRow(r);
  const R0 = e?.RkUsd?.[0], R1 = e?.RkUsd?.[1];
  if (!e || !finite(R0) || !r.cg) return null;
  const origin = availAt(r);
  const cg = r.cg, chain = r.chain ?? {};
  const tok = r.baseToken ? tokenAt(ctx.tokens.get(r.baseToken), origin) : null;
  const risk = tok?.risk && !tok.risk.error ? tok.risk : null;
  const holders: any[] | null = Array.isArray(tok?.topHolders) ? (tok!.topHolders as any[]) : null;
  const nonLp = holders ? holders.filter((h) => h.label !== "LP" && h.address !== r.pool).reduce((s, h) => s + (h.valueUsd ?? 0), 0) : null;
  const buy = cg.buyVolume24hUsd, sell = cg.sellVolume24hUsd;
  const gt: F = finite(risk?.gtScore) ? risk.gtScore / 100 : null;
  const base: F[] = [
    lg(R0), lg(cg.volume24hUsd), lg(cg.reserveUsd),
    finite(chain.hhi) ? chain.hhi / 10_000 : null,
    finite(chain.top1) ? chain.top1 : null,
    finite(cg.priceChange24h) ? Math.abs(cg.priceChange24h) / 100 : null,
    gt, lg(risk?.holdersCount),
    finite(risk?.holdersDistribution?.top_10) ? risk.holdersDistribution.top_10 / 100 : null,
    nonLp !== null && R0 > 0 ? Math.log(1 + nonLp / R0) : null,
    realizedVol(ctx.ohlcv.get(r.pool), origin),
    finite(buy) && finite(sell) && buy > 0 && sell > 0 ? Math.log(sell / buy) : null,
  ];
  const soldUsd = chain.soldUsd;
  const qe = qAt(r, SIZE);
  const qKind = !qe || !(finite(soldUsd) && soldUsd > 0) ? "missing" : qe.Q === null ? "infinite" : "finite";
  const logQ: F = qKind === "missing" ? null : Math.log(1 + Math.min(QCAP, qKind === "infinite" ? QCAP : (qe!.Q as number)));
  const quorum: F[] = [logQ, finite(R1) && R0 > 0 ? R1 / R0 : null];
  let exactK10: F[] | null = null, greedyK10: F[] | null = null;
  const ex = curveOf(e.Rk), gr0 = curveOf(e.greedyK);
  if (ex && gr0 && finite(soldUsd) && soldUsd > 0) {
    const size = SIZE / soldUsd, gr = padTo(gr0, ex.length);
    const enc = (c: number[]): F[] => [Math.log(1 + (quorumOf(c, size) ?? KMAX + 1)), c[0] > 0 && c.length > 1 ? c[1] / c[0] : null];
    exactK10 = enc(ex);
    greedyK10 = enc(gr);
  }
  return { base, quorum, exactK10, greedyK10, gt: [gt], qKind };
}

// ---------- outcomes (A5) ----------
export type OutcomeKind = "composite" | "price" | "depthUsd" | "depthToken";
type Meas = { R0usd: number | null; price: number | null; R0tok: number | null };
export function measure(r: Row): Meas {
  const e = epsRow(r);
  const R0usd = e?.RkUsd?.[0], R0tok = e?.Rk?.[0], price = r.cg?.baseUsd;
  return { R0usd: finite(R0usd) ? R0usd : null, price: finite(price) && price > 0 ? price : null, R0tok: finite(R0tok) ? R0tok : null };
}
const observed = (m: Meas, k: OutcomeKind) =>
  k === "composite" ? m.R0usd !== null && m.price !== null : k === "price" ? m.price !== null : k === "depthUsd" ? m.R0usd !== null : m.R0tok !== null;
const refOk = (m: Meas, k: OutcomeKind) =>
  k === "composite" ? m.R0usd !== null && m.R0usd > 0 && m.price !== null : k === "price" ? m.price !== null : k === "depthUsd" ? m.R0usd !== null && m.R0usd > 0 : m.R0tok !== null && m.R0tok > 0;
function isEvent(ref: Meas, m: Meas, k: OutcomeKind) {
  const depth = ref.R0usd !== null && m.R0usd !== null && m.R0usd <= 0.5 * ref.R0usd;
  const price = ref.price !== null && m.price !== null && m.price <= 0.7 * ref.price;
  const tok = ref.R0tok !== null && m.R0tok !== null && m.R0tok <= 0.5 * ref.R0tok;
  return k === "composite" ? depth || price : k === "price" ? price : k === "depthUsd" ? depth : tok;
}

export type Label = { kind: "label"; y: 0 | 1 } | { kind: "censored"; why: "gap" | "end" } | { kind: "pending" } | { kind: "no-reference" };
/**
 * Label the window (origin, origin + H] after row v[i] of one pool (rows sorted by time). The origin is
 * v[i]'s availability time (G-T); later rows count at their observation time, strictly after the origin.
 * dataEnd = last collected observation time of the whole panel.
 */
export function labelWindow(v: Row[], i: number, H: number, kind: OutcomeKind, dataEnd: number): Label {
  const r = v[i], origin = availAt(r), end = origin + H * HOUR;
  const ref = measure(r);
  if (!refOk(ref, kind)) return { kind: "no-reference" };
  if (end > dataEnd) return { kind: "pending" };
  let prev = origin, y: 0 | 1 = 0, gap = false;
  for (let k = i + 1; k < v.length && v[k].t <= end; k++) {
    if (v[k].t <= origin) continue; // observed before the forecast could be made
    const m = measure(v[k]);
    if (!observed(m, kind)) continue;
    if (v[k].t - prev > MAX_GAP_MS) gap = true;
    if (isEvent(ref, m, kind)) y = 1;
    prev = v[k].t;
  }
  if (gap) return { kind: "censored", why: "gap" };
  if (end - prev > END_TOL_MS) return { kind: "censored", why: "end" };
  return { kind: "label", y };
}

/** t = the prediction origin (the row's availability time, G-T) */
export type Candidate = { pool: string; token: string; t: number; schema: number; i: number; f: FeatureSet };
/** One candidate per pool per hour (first row with usable features at least 1 h after the previous candidate, by origin). Selection never looks at outcomes. */
export function candidates(byPool: Map<string, Row[]>, ctx: Ctx): Candidate[] {
  const out: Candidate[] = [];
  for (const [pool, v] of byPool) {
    let lastHour = -Infinity;
    for (let i = 0; i < v.length; i++) {
      const r = v[i], origin = availAt(r);
      if (origin - lastHour < HOUR) continue;
      const f = features(r, ctx);
      if (!f || !((epsRow(r)!.RkUsd![0] as number) > 0)) continue; // features() guarantees a finite R0
      lastHour = origin;
      out.push({ pool, token: r.baseToken ?? pool, t: origin, schema: r.schema, i, f });
    }
  }
  return out.sort((a, b) => a.t - b.t || (a.pool < b.pool ? -1 : 1));
}

export type Sample = Candidate & { y: 0 | 1 };
export type Labelled = { samples: Sample[]; candidates: number; pending: number; censoredGap: number; censoredEnd: number; noReference: number };
export function labelAll(cands: Candidate[], byPool: Map<string, Row[]>, H: number, kind: OutcomeKind, dataEnd: number): Labelled {
  const res: Labelled = { samples: [], candidates: cands.length, pending: 0, censoredGap: 0, censoredEnd: 0, noReference: 0 };
  for (const c of cands) {
    const l = labelWindow(byPool.get(c.pool)!, c.i, H, kind, dataEnd);
    if (l.kind === "label") res.samples.push({ ...c, y: l.y });
    else if (l.kind === "pending") res.pending++;
    else if (l.kind === "no-reference") res.noReference++;
    else if (l.why === "gap") res.censoredGap++;
    else res.censoredEnd++;
  }
  return res;
}

/** A2: purged chronological split. Test: t ≥ cut. Train: t + H < cut. */
export function purgedSplit<T extends { t: number }>(samples: T[], H: number, frac = 0.6) {
  const s = [...samples].sort((a, b) => a.t - b.t);
  const cut = s[Math.floor(s.length * frac)].t;
  const train = s.filter((x) => x.t + H * HOUR < cut), test = s.filter((x) => x.t >= cut);
  return { cut, train, test, purged: s.length - train.length - test.length };
}

/** A6: value (0 when missing) followed by a missing flag for every column */
export const design = (cols: F[]) => [...cols.map((v) => v ?? 0), ...cols.map((v) => (v === null ? 1 : 0))];

export function fitLogit(X: number[][], y: number[], lambda = 1e-2) {
  const d = X[0].length;
  const mu = Array.from({ length: d }, (_, j) => X.reduce((s, x) => s + x[j], 0) / X.length);
  const sd = Array.from({ length: d }, (_, j) => Math.sqrt(X.reduce((s, x) => s + (x[j] - mu[j]) ** 2, 0) / X.length) || 1);
  const Z = X.map((x) => [1, ...x.map((v, j) => (v - mu[j]) / sd[j])]);
  const w = new Array(d + 1).fill(0);
  for (let it = 0; it < 50; it++) {
    const H = Array.from({ length: d + 1 }, () => new Array(d + 1).fill(0));
    const g = new Array(d + 1).fill(0);
    for (let i = 0; i < Z.length; i++) {
      const z = Z[i].reduce((s, v, j) => s + v * w[j], 0);
      const p = 1 / (1 + Math.exp(-z));
      for (let a = 0; a <= d; a++) {
        g[a] += (p - y[i]) * Z[i][a];
        for (let b = 0; b <= d; b++) H[a][b] += p * (1 - p) * Z[i][a] * Z[i][b];
      }
    }
    for (let a = 1; a <= d; a++) { g[a] += lambda * w[a]; H[a][a] += lambda; }
    const step = solve(H, g);
    let mx = 0;
    for (let a = 0; a <= d; a++) { w[a] -= step[a]; mx = Math.max(mx, Math.abs(step[a])); }
    if (mx < 1e-8) break;
  }
  return (x: number[]) => { const z = w[0] + x.reduce((s, v, j) => s + w[j + 1] * (v - mu[j]) / sd[j], 0); return 1 / (1 + Math.exp(-z)); };
}
function solve(A: number[][], b: number[]) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const piv = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / piv; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / (M[i][i] || 1e-12));
}
export function auc(s: number[], y: number[]) {
  const idx = s.map((v, i) => [v, y[i]] as const).sort((a, b) => a[0] - b[0]);
  let rankSum = 0, nPos = 0;
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let t = i; t <= j; t++) if (idx[t][1]) { rankSum += (i + j) / 2 + 1; nPos++; }
    i = j + 1;
  }
  const nNeg = idx.length - nPos;
  return nPos && nNeg ? (rankSum - nPos * (nPos + 1) / 2) / (nPos * nNeg) : NaN;
}

/** 95 % CI of AUC(a) − AUC(b) on the test set, resampling whole clusters (models fixed). */
function clusteredCi(test: Sample[], sa: number[], sb: number[], key: (s: Sample) => string) {
  const yt = test.map((s) => s.y);
  const keys = [...new Set(test.map(key))];
  const byK = new Map<string, number[]>(keys.map((k) => [k, []]));
  test.forEach((s, i) => byK.get(key(s))!.push(i));
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const deltas: number[] = [];
  for (let b = 0; b < 1000; b++) {
    const idx = Array.from({ length: keys.length }, () => byK.get(keys[Math.floor(rnd() * keys.length)])!).flat();
    const d = auc(idx.map((i) => sa[i]), idx.map((i) => yt[i])) - auc(idx.map((i) => sb[i]), idx.map((i) => yt[i]));
    if (Number.isFinite(d)) deltas.push(d);
  }
  return [pct(deltas, 0.025), pct(deltas, 0.975)] as const;
}

export type ModelSpec = { name: string; x: (s: Sample) => number[] };
export type EvalResult =
  | { status: "not-evaluable"; reason: string; n: number; pos: number; train?: number; trainPos?: number; purged?: number }
  | { status: "ok"; n: number; pos: number; cut: number; train: number; trainPos: number; purged: number; test: number; testPos: number; auc: Record<string, number>; delta: number; ciPool: readonly [number, number]; ciToken: readonly [number, number] };

/** Fit every model on the purged training set and score the test set. ΔAUC and CIs compare models[compare[0]] − models[compare[1]] (default: last − second to last, i.e. full − base). */
export function evaluate(samples: Sample[], H: number, models: ModelSpec[], compare: [number, number] = [models.length - 1, models.length - 2]): EvalResult {
  const pos = samples.filter((s) => s.y).length, n = samples.length;
  if (n < MIN_SAMPLES || pos < MIN_CLASS || n - pos < MIN_CLASS) return { status: "not-evaluable", reason: `need ≥ ${MIN_SAMPLES} labelled samples and ≥ ${MIN_CLASS} of each class`, n, pos };
  const { cut, train, test, purged } = purgedSplit(samples, H);
  const trainPos = train.filter((s) => s.y).length, testPos = test.filter((s) => s.y).length;
  if (train.length < MIN_TRAIN || trainPos < MIN_CLASS_TRAIN || train.length - trainPos < MIN_CLASS_TRAIN)
    return { status: "not-evaluable", reason: `the purge (t + ${H} h < test cut ${new Date(cut).toISOString()}) leaves ${train.length} training samples; need ≥ ${MIN_TRAIN} and ≥ ${MIN_CLASS_TRAIN} of each class`, n, pos, train: train.length, trainPos, purged };
  if (testPos < MIN_CLASS_TEST || test.length - testPos < MIN_CLASS_TEST)
    return { status: "not-evaluable", reason: `the test set has ${testPos} events of ${test.length}; need ≥ ${MIN_CLASS_TEST} of each class`, n, pos, train: train.length, trainPos, purged };
  const ytr = train.map((s) => s.y), yte = test.map((s) => s.y);
  const scores = models.map((m) => { const f = fitLogit(train.map(m.x), ytr); return test.map((s) => f(m.x(s))); });
  const aucs = Object.fromEntries(models.map((m, i) => [m.name, auc(scores[i], yte)]));
  const [a, b] = compare;
  return {
    status: "ok", n, pos, cut, train: train.length, trainPos, purged, test: test.length, testPos, auc: aucs,
    delta: aucs[models[a].name] - aucs[models[b].name],
    ciPool: clusteredCi(test, scores[a], scores[b], (s) => s.pool),
    ciToken: clusteredCi(test, scores[a], scores[b], (s) => s.token),
  };
}

export const MODELS: Record<"gt" | "base" | "full", ModelSpec> = {
  gt: { name: "CoinGecko GT score alone", x: (s) => design(s.f.gt) },
  base: { name: "base: depth, volume, reserve, HHI, top LP share, abs 24h change, GT score, holders, top-10 holder %, holder value / depth, realized vol, sell/buy", x: (s) => design(s.f.base) },
  full: { name: "base + Exit Quorum features", x: (s) => design([...s.f.base, ...s.f.quorum]) },
};
const K10: ModelSpec[] = [
  { name: "base (schema ≥ 3 subset)", x: (s) => design(s.f.base) },
  { name: "base + exact quorum, k ≤ 10", x: (s) => design([...s.f.base, ...s.f.exactK10!]) },
  { name: "base + greedy quorum, k ≤ 10", x: (s) => design([...s.f.base, ...s.f.greedyK10!]) },
];

const fmt = (x: number) => (Number.isFinite(x) ? x.toFixed(3) : "—");
const uniq = <T,>(xs: T[]) => new Set(xs).size;
function labelLine(l: Labelled) {
  const pos = l.samples.filter((s) => s.y);
  return `Candidates ${l.candidates}; pending (window ends after the last row) ${l.pending}; censored ${l.censoredGap + l.censoredEnd} (gap > ${MAX_GAP_MS / 60_000} min: ${l.censoredGap}, no observation within ${END_TOL_MS / 60_000} min of the window end: ${l.censoredEnd}); no reference value at t ${l.noReference}. ` +
    `Labelled ${l.samples.length} from ${uniq(l.samples.map((s) => s.pool))} pools / ${uniq(l.samples.map((s) => s.token))} tokens; events ${pos.length} (${(100 * pos.length / Math.max(1, l.samples.length)).toFixed(1)} %) in ${uniq(pos.map((s) => s.pool))} pools / ${uniq(pos.map((s) => s.token))} tokens.`;
}

/** The T1 report (primary + secondary analyses), as markdown lines. Pure: everything comes from the arguments. */
export function t1Report(byPool: Map<string, Row[]>, ctx: Ctx): string[] {
  const out: string[] = [];
  const say = (s = "") => out.push(s);
  const dataEnd = Math.max(...[...byPool.values()].map((v) => (v.length ? v[v.length - 1].t : -Infinity)));
  const cands = candidates(byPool, ctx);
  {
    const miss = (j: number) => cands.filter((c) => c.f.base[j] === null).length;
    say();
    say(`T1 candidates (one per pool per hour with R0 > 0 and a CoinGecko block): ${cands.length}. Missing-feature counts (A6): ${BASE_NAMES.map((n, j) => `${n} ${miss(j)}`).join(", ")}; Q@$2K missing ${cands.filter((c) => c.f.qKind === "missing").length}, Q = ∞ ${cands.filter((c) => c.f.qKind === "infinite").length}; R1/R0 missing ${cands.filter((c) => c.f.quorum[1] === null).length}.`);
  }
  for (const H of HOURS) {
    const primary = H === PRIMARY_H;
    say();
    say(`## T1 — predictive validity, horizon ${H} h (${primary ? "PRIMARY" : "pre-registered horizon, secondary under Amendment 1"})`);
    say();
    say("Outcome: R0 (USD, ε = 5 %) ≤ 50 % of its value at t, or base-token price ≤ 70 % of its value at t, at an observation in (t, t + H].");
    const lab = labelAll(cands, byPool, H, "composite", dataEnd);
    say();
    say(labelLine(lab));
    const res = evaluate(lab.samples, H, [MODELS.gt, MODELS.base, MODELS.full]);
    say();
    if (res.status !== "ok") {
      say(`**Not evaluable yet**: ${res.reason}.${res.purged !== undefined ? ` Purged ${res.purged}.` : ""} Keep collecting.`);
    } else {
      say(`Train ${res.train} (${res.trainPos} events) / test ${res.test} (${res.testPos} events); purged ${res.purged} samples whose window reaches past the cut ${new Date(res.cut).toISOString()}.`);
      say();
      say(`| model | test AUC |`);
      say(`|---|---|`);
      for (const [k, v] of Object.entries(res.auc)) say(`| ${k} | ${fmt(v)} |`);
      say();
      const pass = res.delta >= 0.02 && res.ciPool[0] > 0;
      say(`ΔAUC ${fmt(res.delta)} (95 % pool-clustered CI ${fmt(res.ciPool[0])} … ${fmt(res.ciPool[1])}). **${pass ? "PASS: Q adds predictive information" : "NOT SHOWN: Q does not add measurable predictive information at this horizon"}**${primary ? "" : " (secondary horizon)"}`);
      say();
      say(`Secondary: token-clustered 95 % CI ${fmt(res.ciToken[0])} … ${fmt(res.ciToken[1])}.`);
    }

    say();
    say(`### Secondary analyses, ${H} h (labelled secondary; no acceptance rule)`);
    say();
    say("| analysis | labelled | events (pools / tokens) | censored | AUC base | AUC base + Q | ΔAUC (pool CI) |");
    say("|---|---|---|---|---|---|---|");
    const outcomes: Array<[OutcomeKind, string]> = [["price", "price-only: price ≤ 70 %"], ["depthUsd", "depth-only: R0 USD ≤ 50 %"], ["depthToken", "depth in sold-token units: R0 tokens ≤ 50 %"]];
    for (const [kind, label] of outcomes) {
      const l = labelAll(cands, byPool, H, kind, dataEnd);
      const pos = l.samples.filter((s) => s.y);
      const r = evaluate(l.samples, H, [MODELS.base, MODELS.full]);
      const ev = `${pos.length} (${uniq(pos.map((s) => s.pool))} / ${uniq(pos.map((s) => s.token))})`;
      if (r.status === "ok") say(`| ${label} | ${l.samples.length} | ${ev} | ${l.censoredGap + l.censoredEnd} | ${fmt(r.auc[MODELS.base.name])} | ${fmt(r.auc[MODELS.full.name])} | ${fmt(r.delta)} (${fmt(r.ciPool[0])} … ${fmt(r.ciPool[1])}) |`);
      else say(`| ${label} | ${l.samples.length} | ${ev} | ${l.censoredGap + l.censoredEnd} | not evaluable yet: ${r.reason} | | |`);
    }
    {
      const sub = lab.samples.filter((s) => s.f.exactK10 && s.f.greedyK10);
      const r = evaluate(sub, H, K10, [2, 1]);
      say();
      say(`Exact vs greedy quorum (main outcome, schema ≥ 3 rows, both quorums read from the stored curves k ≤ 10, > 10 encoded as 11): ${sub.length} labelled samples.`);
      if (r.status !== "ok") say(`Not evaluable yet: ${r.reason}.`);
      else {
        say();
        say("| model | test AUC |");
        say("|---|---|");
        for (const [k, v] of Object.entries(r.auc)) say(`| ${k} | ${fmt(v)} |`);
        say();
        say(`ΔAUC greedy − exact ${fmt(r.delta)} (95 % pool-clustered CI ${fmt(r.ciPool[0])} … ${fmt(r.ciPool[1])}).`);
      }
    }
  }
  return out;
}

/** The primary-horizon, main-outcome comparison only (for the secondary tier sets). */
export function t1Headline(byPool: Map<string, Row[]>, ctx: Ctx, H = PRIMARY_H): string[] {
  if (!byPool.size) return ["No rows in this set."];
  const dataEnd = Math.max(...[...byPool.values()].map((v) => (v.length ? v[v.length - 1].t : -Infinity)));
  const lab = labelAll(candidates(byPool, ctx), byPool, H, "composite", dataEnd);
  const res = evaluate(lab.samples, H, [MODELS.gt, MODELS.base, MODELS.full]);
  const out = [`Horizon ${H} h, main outcome. ${labelLine(lab)}`, ""];
  if (res.status !== "ok") out.push(`Not evaluable: ${res.reason}.`);
  else out.push(`Train ${res.train} / test ${res.test} (${res.testPos} events). AUC: ${Object.entries(res.auc).map(([k, v]) => `${k.split(":")[0]} ${fmt(v)}`).join("; ")}. ΔAUC ${fmt(res.delta)} (95 % pool-clustered CI ${fmt(res.ciPool[0])} … ${fmt(res.ciPool[1])}).`);
  return out;
}

/** T2 (unchanged method; rows now deduplicated). */
export function t2Report(byPool: Map<string, Row[]>): string[] {
  const out: string[] = [];
  const say = (s = "") => out.push(s);
  say();
  say(`## T2 — quorum stability (ε = ${EPS * 100} %)`);
  say();
  say("| sale | pairs | changed per cycle | median abs dQ per hour | p90 abs dQ per hour | margin < 1 % |");
  say("|---|---|---|---|---|---|");
  for (const usd of [500, 2_000, 10_000, 50_000]) {
    let pairs = 0, changed = 0;
    const rates: number[] = [];
    const margins: number[] = [];
    for (const v of byPool.values()) {
      for (let i = 1; i < v.length; i++) {
        const dt = (v[i].t - v[i - 1].t) / 3.6e6;
        if (dt <= 0 || dt > 45 / 60) continue; // consecutive cycles (cadence ≤ 30 min)
        const a = qAt(v[i - 1], usd)?.Q, b = qAt(v[i], usd)?.Q;
        if (a === undefined || b === undefined || a === null || b === null) continue;
        pairs++;
        if (a !== b) changed++;
        rates.push(Math.abs(b - a) / dt);
      }
      for (const r of v) { const m = qAt(r, usd)?.margin; if (typeof m === "number") margins.push(m); }
    }
    say(`| $${usd.toLocaleString()} | ${pairs} | ${pairs ? (100 * changed / pairs).toFixed(1) + " %" : "—"} | ${rates.length ? med(rates).toFixed(2) : "—"} | ${rates.length ? pct(rates, 0.9).toFixed(2) : "—"} | ${margins.length ? (100 * margins.filter((m) => m < 0.01).length / margins.length).toFixed(1) + " %" : "—"} |`);
  }
  return out;
}

export function groupByPool(rows: Row[]) {
  const byPool = new Map<string, Row[]>();
  for (const r of rows) (byPool.get(r.pool) ?? byPool.set(r.pool, []).get(r.pool)!).push(r);
  for (const v of byPool.values()) v.sort((a, b) => a.t - b.t);
  return byPool;
}

async function main() {
  const argv = process.argv.slice(2);
  const DIR = path.resolve(argv.find((a) => !a.startsWith("--")) ?? "data/collector");
  const NO_OHLCV = argv.includes("--no-ohlcv");
  const NO_T1 = argv.includes("--no-t1");
  const out: string[] = [];
  const say = (s = "") => { console.log(s); out.push(s); };

  const all = loadCollectorRows(DIR);
  const load = loadCollectorRows(DIR, { keep: isOkRow });
  const okRows = load.rows;
  // research gates: tier the captured rows (errors are counted from `all`)
  const tiers = tierRows([...okRows, ...all.rows.filter((r) => !isOkRow(r))]);
  const sets = analysisSets(tiers.byTier);
  const byPool = groupByPool(sets.primary);
  const span = okRows.length ? (okRows[okRows.length - 1].t - okRows[0].t) / 3.6e6 : 0;
  const errorsAfterDedup = all.rows.filter((r) => r.error).length;

  say(`# Collector evaluation${NO_T1 ? " (coverage and T2 only; T1 not computed)" : ""} — ${new Date().toISOString()}`);
  say();
  say(`Evaluator: Amendment 1 (2026-12-03) + research gates (docs/RESEARCH-GATES.md). Rows ${all.rows.length} after deduplication (errors ${errorsAfterDedup}, ${(100 * errorsAfterDedup / Math.max(1, all.rows.length)).toFixed(2)} %), pools ${groupByPool(okRows).size}, cycles ${new Set(all.rows.map((r) => r.cycle)).size}, span ${span.toFixed(1)} h`);
  say();
  say("## Data and coverage (captured rows)");
  say();
  for (const l of describeLoad(load, coverage(okRows), "captured rows")) say(l);
  say(`All rows including capture errors: ${all.rawRows} before deduplication, ${all.duplicatesDropped} duplicates removed.`);
  say();
  say("## Quality tiers");
  say();
  for (const l of describeTiers(tiers.report)) say(l);
  if (sets.primary.length) for (const l of describeLoad({ ...load, rawRows: sets.primary.length, duplicatesDropped: 0, rows: sets.primary }, coverage(sets.primary), "research-valid rows").slice(2)) say(`Research-valid ${l.charAt(0).toLowerCase()}${l.slice(1)}`);

  say();
  say("T2 below uses research-valid rows (primary); the second table uses every captured row.");
  for (const l of t2Report(byPool)) say(l);
  for (const l of t2Report(groupByPool(okRows))) say(l.replace("## T2 — quorum stability", "## T2 — quorum stability, every captured row"));

  if (!NO_T1) {
    const tokens = loadTokenRows(DIR).byMint;
    const ohlcv = new Map<string, number[][]>();
    if (!NO_OHLCV && byPool.size) {
      await import("dotenv/config");
      const { CoinGecko } = await import("../src/data/coingecko.js");
      const cg = new CoinGecko();
      const cdir = path.join(DIR, "ohlcv");
      fs.mkdirSync(cdir, { recursive: true });
      let fetched = 0, failed = 0;
      for (const pool of byPool.keys()) {
        const f = path.join(cdir, `${pool}.json`);
        try {
          if (fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs < 3.6e6) ohlcv.set(pool, JSON.parse(fs.readFileSync(f, "utf8")));
          else { const o = await cg.poolOhlcv(pool, "hour", { limit: 1000 }); fs.writeFileSync(f, JSON.stringify(o)); ohlcv.set(pool, o); fetched++; }
        } catch { failed++; }
      }
      say();
      say(`CoinGecko hourly OHLCV: ${ohlcv.size} pools (${fetched} fetched, ${failed} failed).`);
    }
    say();
    say("# Primary analysis: research-valid rows");
    for (const l of t1Report(byPool, { tokens, ohlcv })) say(l);
    for (const [label, rows] of [["sensitivity: research-valid + sensitivity-only rows", sets.sensitivity], ["legacy-inclusive: + schema < 4 rows", sets.legacyInclusive]] as const) {
      say();
      say(`# Secondary analysis (${label}; reported separately, no acceptance rule)`);
      say();
      for (const l of t1Headline(groupByPool(rows), { tokens, ohlcv })) say(l);
    }
  }

  fs.mkdirSync("reports", { recursive: true });
  const file = `reports/collector-${NO_T1 ? "t2" : "eval"}-${new Date().toISOString().replace(/[:.]/g, "-")}.md`;
  fs.writeFileSync(file, out.join("\n") + "\n");
  console.log(`\nwrote ${file}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
