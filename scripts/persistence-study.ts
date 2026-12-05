/**
 * Persistence of the Exit Quorum across collector reads: is a pool's Q at one read still there a day
 * later, or does it reshuffle between reads? Descriptive only: no outcome, no prediction claim.
 *
 * DEFINITIONS (fixed in this header before any persistence figure was computed on collector data;
 * the code was first run on synthetic rows, tests/persistence.test.ts):
 *
 *  Data      scripts/lib/collector-dataset.ts loadCollectorRows (schema-validated, one row per pool ×
 *            cycle) with isOkRow (captured rows). Primary set: every captured row (schemas 1–4), as
 *            in scripts/panel-study.ts and the second T2 table of scripts/collector-eval.ts.
 *            Secondary set, reported separately: research-valid rows only (tierRows/analysisSets,
 *            docs/RESEARCH-GATES.md), the T1 primary tier.
 *  Q         Exit Quorum at the default scenario: ε = 5 %, sale $2,000 (collector-eval.ts qAt, EPS,
 *            SIZE). Missing exactly as collector-eval.ts A6: no quorum entry, or no positive USD
 *            price of the sold token (the collector writes Q = null then, which is NOT ∞). Q = null
 *            with a price = ∞ (no coalition of any size stops the sale), put in band 10+.
 *  Bands     0 | 1 | 2–3 | 4–9 | 10+ (∞ included).
 *  Pairs     a pool's read at cycle c and its read at cycle c + L, matched by cycle id (exact; no
 *            tolerance). L ∈ {24 h (headline), 48 h, 30 min (reference: consecutive reads)}. Every
 *            start cycle with both reads counts; pairs are pooled over start times.
 *  Stats     (1) band transition matrix (counts and row shares); (2) share of pairs in the same band,
 *            next to the share expected if the band at c + L were independent of the band at c (sum
 *            over bands of the two marginal shares); (3) stay rate P(Q ≤ 1 at c + L | Q ≤ 1 at c)
 *            and entry rate P(Q ≤ 1 at c + L | Q ≥ 2 at c) (∞ counts as ≥ 2); (4) rank stability:
 *            Spearman correlation of Q across pools between c and c + L for every start cycle with
 *            ≥ MIN_POOLS_RANK pairs (average ranks for ties, ∞ ranked above every finite Q), median
 *            (and IQR, range) over start cycles.
 *  CIs       95 % percentile intervals from a pool-clustered bootstrap: resample pools with
 *            replacement, keep all of a pool's pairs, recompute the pooled statistic; 2,000 draws,
 *            fixed seed. Not for Spearman (reported as a distribution over start cycles).
 *  Range     cycles from the first on disk to the last COMPLETE cycle (rows from ≥ 95 % of the panel's
 *            pools), so a cycle still being collected is left out; --until-cycle pins a rerun.
 *  Output    TailDrop-derived aggregates only (Q, bands, counts, correlations). No CoinGecko field,
 *            no raw row, no per-pool listing.
 *
 *   npx tsx scripts/persistence-study.ts [--dir data/collector] [--out reports] [--until-cycle <iso>]
 *
 * Writes reports/persistence.{json,md}. Reads the collector files only; no network.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadCollectorRows, isOkRow, tierRows, analysisSets, type CollectorRow } from "./lib/collector-dataset.js";
import { qAt, EPS, SIZE } from "./collector-eval.js";

export const BANDS = ["0", "1", "2–3", "4–9", "10+"] as const;
export const LAGS_H = [24, 48, 0.5] as const;
export const HEADLINE_LAG_H = 24;
export const MIN_POOLS_RANK = 30;
export const BOOT_DRAWS = 2000;
export const BOOT_SEED = 20261205;
export const COMPLETE_SHARE = 0.95;
const HOUR = 3.6e6;

/** Q of one read: number, null = ∞; undefined = missing (collector-eval.ts A6 rule) */
export function qOf(r: CollectorRow): number | null | undefined {
  const qe = qAt(r, SIZE);
  const soldUsd = r.chain?.soldUsd;
  if (!qe || !(typeof soldUsd === "number" && Number.isFinite(soldUsd) && soldUsd > 0)) return undefined;
  return qe.Q;
}

/** band index into BANDS; ∞ (null) is 10+ */
export function bandOf(q: number | null): number {
  if (q === null || q >= 10) return 4;
  if (q >= 4) return 3;
  if (q >= 2) return 2;
  return q >= 1 ? 1 : 0;
}

export type QRead = { pool: string; cycleT: number; q: number | null };
export type Pair = { pool: string; start: number; a: number | null; b: number | null };

/** Q reads from captured rows; rows with a missing Q are counted, not returned */
export function qReads(rows: CollectorRow[]) {
  const reads: QRead[] = [];
  let missing = 0;
  for (const r of rows) {
    const q = qOf(r);
    if (q === undefined) { missing++; continue; }
    reads.push({ pool: r.pool, cycleT: r.cycleT, q });
  }
  return { reads, missing };
}

/**
 * Pairs (read at c, read at c + lag) by exact cycle id. Starts whose end cycle lies after the last
 * cycle are "beyond data" (not missing). Other starts without an end read are missing: in a panel-wide
 * gap (no pool has a read at that cycle) or pool-specific.
 */
export function pairsAt(reads: QRead[], lagMs: number) {
  const byKey = new Map<string, QRead>();
  const cyclesWithRead = new Set<number>();
  for (const r of reads) { byKey.set(`${r.pool}|${r.cycleT}`, r); cyclesWithRead.add(r.cycleT); }
  const last = reads.length ? Math.max(...cyclesWithRead) : -Infinity;
  const pairs: Pair[] = [];
  let beyondData = 0, missingPanelGap = 0, missingPool = 0;
  for (const r of reads) {
    const end = r.cycleT + lagMs;
    if (end > last) { beyondData++; continue; }
    const e = byKey.get(`${r.pool}|${end}`);
    if (e) pairs.push({ pool: r.pool, start: r.cycleT, a: r.q, b: e.q });
    else if (!cyclesWithRead.has(end)) missingPanelGap++;
    else missingPool++;
  }
  pairs.sort((x, y) => x.start - y.start || (x.pool < y.pool ? -1 : x.pool > y.pool ? 1 : 0));
  return { pairs, beyondData, missingPanelGap, missingPool };
}

/** 5 × 5 counts, rows = band at c, columns = band at c + lag */
export function transitionMatrix(pairs: Pair[]): number[][] {
  const m = BANDS.map(() => BANDS.map(() => 0));
  for (const p of pairs) m[bandOf(p.a)][bandOf(p.b)]++;
  return m;
}
export const sameBandShare = (pairs: Pair[]) => (pairs.length ? pairs.filter((p) => bandOf(p.a) === bandOf(p.b)).length / pairs.length : NaN);
/** same-band share expected if the band at c + lag were independent of the band at c */
export function independenceShare(pairs: Pair[]) {
  if (!pairs.length) return NaN;
  const m = transitionMatrix(pairs), n = pairs.length;
  return BANDS.reduce((s, _, i) => s + (m[i].reduce((a, b) => a + b, 0) / n) * (m.reduce((a, row) => a + row[i], 0) / n), 0);
}
export const lowQ = (q: number | null) => q !== null && q <= 1;
/** P(to(b) | from(a)), pooled ratio over pairs; NaN when no pair satisfies from */
export function condShare(pairs: Pair[], from: (q: number | null) => boolean, to: (q: number | null) => boolean) {
  let n = 0, k = 0;
  for (const p of pairs) if (from(p.a)) { n++; if (to(p.b)) k++; }
  return n ? k / n : NaN;
}
export const stayLow = (pairs: Pair[]) => condShare(pairs, lowQ, lowQ);
export const enterLow = (pairs: Pair[]) => condShare(pairs, (q) => !lowQ(q), lowQ);

export function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const quantile = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))] : NaN);

/** pool-clustered percentile bootstrap of a pooled statistic */
export function clusterBootstrap(pairs: Pair[], stat: (p: Pair[]) => number, draws = BOOT_DRAWS, seed = BOOT_SEED) {
  const byPool = new Map<string, Pair[]>();
  for (const p of pairs) (byPool.get(p.pool) ?? byPool.set(p.pool, []).get(p.pool)!).push(p);
  const groups = [...byPool.keys()].sort().map((k) => byPool.get(k)!);
  const rnd = rng(seed);
  const vals: number[] = [];
  for (let d = 0; d < draws && groups.length; d++) {
    const sample: Pair[] = [];
    for (let i = 0; i < groups.length; i++) sample.push(...groups[Math.floor(rnd() * groups.length)]);
    const v = stat(sample);
    if (Number.isFinite(v)) vals.push(v);
  }
  vals.sort((a, b) => a - b);
  return { lo: quantile(vals, 0.025), hi: quantile(vals, 0.975), valid: vals.length, clusters: groups.length };
}

/** average ranks (1-based); equal values share a rank; Infinity ranks above every finite value */
export function ranks(x: number[]) {
  const idx = x.map((v, i) => [v, i] as const).sort((a, b) => (a[0] === b[0] ? 0 : a[0] < b[0] ? -1 : 1));
  const r = new Array<number>(x.length);
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let t = i; t <= j; t++) r[idx[t][1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return r;
}
/** Spearman = Pearson on average ranks; NaN when either side is constant */
export function spearman(x: number[], y: number[]) {
  const rx = ranks(x), ry = ranks(y), n = x.length;
  if (n < 2) return NaN;
  const mx = rx.reduce((a, b) => a + b, 0) / n, my = ry.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (rx[i] - mx) * (ry[i] - my); sxx += (rx[i] - mx) ** 2; syy += (ry[i] - my) ** 2; }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : NaN;
}
const qNum = (q: number | null) => (q === null ? Infinity : q);

/** Spearman per start cycle (≥ minPools pairs), then median / IQR / range over start cycles */
export function rankStability(pairs: Pair[], minPools = MIN_POOLS_RANK) {
  const byStart = new Map<number, Pair[]>();
  for (const p of pairs) (byStart.get(p.start) ?? byStart.set(p.start, []).get(p.start)!).push(p);
  const per: Array<{ start: number; n: number; rho: number }> = [];
  let skippedFew = 0, skippedConstant = 0;
  for (const [start, v] of [...byStart].sort((a, b) => a[0] - b[0])) {
    if (v.length < minPools) { skippedFew++; continue; }
    const rho = spearman(v.map((p) => qNum(p.a)), v.map((p) => qNum(p.b)));
    if (!Number.isFinite(rho)) { skippedConstant++; continue; }
    per.push({ start, n: v.length, rho });
  }
  const s = per.map((p) => p.rho).sort((a, b) => a - b);
  const med = s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
  return { starts: per.length, skippedFew, skippedConstant, median: med, p25: quantile(s, 0.25), p75: quantile(s, 0.75), min: s[0] ?? NaN, max: s[s.length - 1] ?? NaN, medianPools: per.length ? [...per.map((p) => p.n)].sort((a, b) => a - b)[Math.floor(per.length / 2)] : 0, per };
}

/** last cycle with reads from ≥ share of the pools seen; a cycle still being collected is partial */
export function lastCompleteCycle(rows: Array<Pick<CollectorRow, "pool" | "cycleT">>, share = COMPLETE_SHARE) {
  const pools = new Set(rows.map((r) => r.pool)).size;
  const per = new Map<number, Set<string>>();
  for (const r of rows) (per.get(r.cycleT) ?? per.set(r.cycleT, new Set()).get(r.cycleT)!).add(r.pool);
  const full = [...per].filter(([, s]) => s.size >= share * pools).map(([c]) => c).sort((a, b) => a - b);
  return full.length ? full[full.length - 1] : null;
}

export type LagResult = ReturnType<typeof analyseLag>;
export function analyseLag(reads: QRead[], lagH: number) {
  const { pairs, beyondData, missingPanelGap, missingPool } = pairsAt(reads, lagH * HOUR);
  const m = transitionMatrix(pairs);
  const low = pairs.filter((p) => lowQ(p.a));
  return {
    lagH,
    pairs: pairs.length,
    pools: new Set(pairs.map((p) => p.pool)).size,
    startCycles: new Set(pairs.map((p) => p.start)).size,
    firstStart: pairs.length ? new Date(pairs[0].start).toISOString() : null,
    lastStart: pairs.length ? new Date(pairs[pairs.length - 1].start).toISOString() : null,
    startsWithoutEnd: { beyondData, missingPanelGap, missingPool },
    matrix: m,
    sameBand: { value: sameBandShare(pairs), ci: clusterBootstrap(pairs, sameBandShare), independence: independenceShare(pairs) },
    stayLow: { value: stayLow(pairs), n: low.length, poolsAtLow: new Set(low.map((p) => p.pool)).size, ci: clusterBootstrap(pairs, stayLow) },
    enterLow: { value: enterLow(pairs), n: pairs.length - low.length, ci: clusterBootstrap(pairs, enterLow) },
    lowAtStartShare: pairs.length ? low.length / pairs.length : NaN,
    lowAtEndShare: pairs.length ? pairs.filter((p) => lowQ(p.b)).length / pairs.length : NaN,
    rank: (({ per, ...rest }) => rest)(rankStability(pairs)),
  };
}

export function study(rows: CollectorRow[], untilT: number) {
  const used = rows.filter((r) => r.cycleT <= untilT);
  const { reads, missing } = qReads(used);
  const cycles = [...new Set(used.map((r) => r.cycleT))].sort((a, b) => a - b);
  const span = cycles.length ? Math.round((cycles[cycles.length - 1] - cycles[0]) / (30 * 60_000)) + 1 : 0;
  const pools = new Set(used.map((r) => r.pool)).size;
  return {
    coverage: {
      firstCycle: cycles.length ? new Date(cycles[0]).toISOString() : null,
      lastCycle: cycles.length ? new Date(cycles[cycles.length - 1]).toISOString() : null,
      cycleSlots: span, cyclesWithRows: cycles.length, pools, rows: used.length, qReads: reads.length, qMissing: missing,
      readShareOfSlots: span && pools ? reads.length / (span * pools) : NaN,
    },
    lags: LAGS_H.map((h) => analyseLag(reads, h)),
  };
}

// ---------- report ----------
const pc = (x: number) => (Number.isFinite(x) ? `${(100 * x).toFixed(1)} %` : "—");
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : "—");
const ci = (c: { lo: number; hi: number }) => `${pc(c.lo)} … ${pc(c.hi)}`;

function lagMd(l: LagResult, full: boolean): string[] {
  const o: string[] = [];
  const lag = l.lagH >= 1 ? `${l.lagH} h` : `${l.lagH * 60} min`;
  o.push(`### Lag ${lag}${l.lagH === HEADLINE_LAG_H ? " (headline)" : l.lagH < 1 ? " (reference: consecutive reads)" : ""}`, "");
  if (!l.pairs) { o.push("No pairs at this lag in the cycle range.", ""); return o; }
  o.push(`${l.pairs.toLocaleString("en-US")} pairs from ${l.pools} pools over ${l.startCycles} start cycles (${l.firstStart} … ${l.lastStart}). Start reads without an end read: ${l.startsWithoutEnd.missingPanelGap} in panel-wide collection gaps, ${l.startsWithoutEnd.missingPool} pool-specific; ${l.startsWithoutEnd.beyondData} start reads end after the last cycle (not missing).`, "");
  o.push(`- **Same band at both reads: ${pc(l.sameBand.value)}** (95 % pool-clustered CI ${ci(l.sameBand.ci)}); expected if the later band were independent of the earlier one: ${pc(l.sameBand.independence)}.`);
  o.push(`- **Of pool-reads at Q ≤ 1, ${pc(l.stayLow.value)} are still Q ≤ 1 ${lag} later** (95 % pool-clustered CI ${ci(l.stayLow.ci)}; ${l.stayLow.n} pairs from ${l.stayLow.poolsAtLow} pools).`);
  o.push(`- Of pool-reads at Q ≥ 2 (∞ included), ${pc(l.enterLow.value)} are Q ≤ 1 ${lag} later (CI ${ci(l.enterLow.ci)}; ${l.enterLow.n} pairs). Share of reads at Q ≤ 1 among these pairs: ${pc(l.lowAtStartShare)} at t, ${pc(l.lowAtEndShare)} at t + ${lag}.`);
  o.push(`- Rank stability: Spearman of Q across pools, median ${f2(l.rank.median)} (IQR ${f2(l.rank.p25)} … ${f2(l.rank.p75)}, range ${f2(l.rank.min)} … ${f2(l.rank.max)}) over ${l.rank.starts} start cycles with ≥ ${MIN_POOLS_RANK} pools (median ${l.rank.medianPools} pools per start cycle; ${l.rank.skippedFew} start cycles with fewer pools left out).`, "");
  if (full) {
    const rowTot = l.matrix.map((r) => r.reduce((a, b) => a + b, 0));
    o.push(`Transition matrix, row shares (rows: band at t; columns: band at t + ${lag}; n = pairs in the row):`, "");
    o.push(`| Q at t \\ t + ${lag} | ${BANDS.join(" | ")} | n |`, `|---|${BANDS.map(() => "---").join("|")}|---|`);
    l.matrix.forEach((r, i) => o.push(`| **${BANDS[i]}** | ${r.map((c) => (rowTot[i] ? pc(c / rowTot[i]) : "—")).join(" | ")} | ${rowTot[i]} |`));
    o.push("", "Counts:", "", `| Q at t \\ t + ${lag} | ${BANDS.join(" | ")} |`, `|---|${BANDS.map(() => "---").join("|")}|`);
    l.matrix.forEach((r, i) => o.push(`| ${BANDS[i]} | ${r.join(" | ")} |`));
    o.push("");
  }
  return o;
}

function markdown(res: { generated: string; until: string; primary: ReturnType<typeof study>; secondary: ReturnType<typeof study> }): string {
  const o: string[] = [];
  const c = res.primary.coverage;
  o.push(`# Exit Quorum persistence across collector reads`, "", `Generated ${res.generated} by \`npx tsx scripts/persistence-study.ts --until-cycle ${res.until}\`. Descriptive only: this measures whether Q stays put, not whether it predicts anything (that is T1, \`reports/t1-status.md\`).`, "");
  o.push(`Scenario: ε = ${EPS * 100} %, sale $${SIZE.toLocaleString("en-US")}. Bands: ${BANDS.join(" | ")} (∞ = no coalition stops the sale, in 10+). Definitions were fixed in the script header before any figure was computed. CIs: ${BOOT_DRAWS.toLocaleString("en-US")}-draw pool-clustered bootstrap (pools resampled with all their pairs), percentile 95 %.`, "");
  o.push(`## Coverage (primary set: every captured row, schemas 1–4)`, "");
  o.push(`Cycles ${c.firstCycle} … ${c.lastCycle} (last complete cycle: rows from ≥ ${COMPLETE_SHARE * 100} % of pools): ${c.cycleSlots} half-hour slots, ${c.cyclesWithRows} with rows (the rest are collection gaps, mostly while the host slept). ${c.pools} pools, ${c.rows.toLocaleString("en-US")} pool × cycle rows, ${c.qReads.toLocaleString("en-US")} with a Q read, ${c.qMissing} with Q missing (no USD price for the sold token). Q reads cover ${pc(c.readShareOfSlots)} of pool × slot combinations.`, "");
  o.push(`## Results, primary set`, "");
  for (const l of res.primary.lags) o.push(...lagMd(l, true));
  const s = res.secondary.coverage;
  o.push(`## Secondary set: research-valid rows only (schema 4, docs/RESEARCH-GATES.md)`, "");
  o.push(`Cycles ${s.firstCycle} … ${s.lastCycle}; ${s.cyclesWithRows} cycles with rows, ${s.pools} pools, ${s.qReads.toLocaleString("en-US")} Q reads (${s.qMissing} missing).`, "");
  for (const l of res.secondary.lags) o.push(...lagMd(l, l.lagH === HEADLINE_LAG_H));
  o.push(`## Reading this`, "");
  o.push(`- Pairs are pooled over start times, and one pool contributes many overlapping pairs; the bootstrap resamples pools to account for that, but the number of independent pools behind the Q ≤ 1 figures is the "from N pools" count, not the pair count.`);
  o.push(`- The data span is about ${Math.round((Date.parse(c.lastCycle ?? "") - Date.parse(c.firstCycle ?? "")) / HOUR)} hours with large nightly gaps, one market regime. 48 h pairs come from few start cycles.`);
  o.push(`- Pairs need a read at exactly t and t + lag (same cycle id); gaps remove start times, they are not imputed.`);
  o.push(`- The panel is frozen (pools chosen before collection began) and the share of reads at Q ≤ 1 is higher at t + lag than at t (see each lag above): over this span Q drifts down more often than up. That drift adds to the "still Q ≤ 1" rate and to moves into lower bands; a stay rate on a stationary panel could be lower.`);
  o.push(`- Persistence says nothing about outcomes: a pool can keep Q = 1 for days and never see an exit.`);
  return o.join("\n") + "\n";
}

async function main() {
  const args = process.argv.slice(2);
  const arg = (n: string, d: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
  const DIR = path.resolve(arg("dir", "data/collector"));
  const OUT = path.resolve(arg("out", "reports"));
  const load = loadCollectorRows(DIR, { keep: isOkRow });
  const pinned = arg("until-cycle", "");
  const untilT = pinned ? Date.parse(pinned) : lastCompleteCycle(load.rows);
  if (untilT === null || !Number.isFinite(untilT)) throw new Error(`no complete cycle / bad --until-cycle ${pinned}`);
  const tiers = tierRows(load.rows);
  const research = analysisSets(tiers.byTier).primary;
  const res = {
    generated: new Date().toISOString(),
    until: new Date(untilT).toISOString(),
    definitions: { eps: EPS, saleUsd: SIZE, bands: BANDS, lagsH: LAGS_H, headlineLagH: HEADLINE_LAG_H, pairing: "exact cycle id", minPoolsRank: MIN_POOLS_RANK, bootstrap: { draws: BOOT_DRAWS, seed: BOOT_SEED, cluster: "pool", interval: "percentile 95 %" }, completeCycleShare: COMPLETE_SHARE },
    source: { files: load.files, lines: load.lines, parseErrors: load.parseErrors, invalid: load.invalid, capturedRowsBeforeDedup: load.rawRows, duplicatesDropped: load.duplicatesDropped },
    primary: study(load.rows, untilT),
    secondary: study(research, untilT),
  };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "persistence.json"), JSON.stringify(res, null, 2) + "\n");
  fs.writeFileSync(path.join(OUT, "persistence.md"), markdown(res));
  console.log(`wrote ${path.join(OUT, "persistence.json")} and persistence.md (cycles to ${res.until})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
