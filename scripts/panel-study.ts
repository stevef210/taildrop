/**
 * Method study over the collector panel: how often, and by how much, do simpler methods give
 * a different answer than the exact worst case for the same pool, snapshot, sale and tolerance?
 *
 * Methods compared, all on the same bin market:
 *  - largest-LP stress test: remove the k LPs with the largest side liquidity (typical dashboards)
 *  - greedy: repeatedly remove the LP whose exit lowers depth most (a heuristic, no guarantee)
 *  - (b) in-band capacity: rank LPs once by executable token capacity in bins at or above τ
 *  - (c) solo impact: rank LPs once by the depth each one's exit alone removes
 *  - exact: R_k from the dual, the worst coalition of size k
 * (b) and (c) are the Dec 4 audit's stronger price-aware baselines (scripts/lib/ranked-baselines.ts).
 * Collector rows carry their curves from 2026-12-04 on (eps[].capacityK / soloK); for the panel as a
 * whole they are computed here from a cached panel snapshot set (--snapshots <stamp>,
 * scripts/snapshot-cache.ts) and from the committed recordings (examples/<dir>/certificate.json).
 *
 * Measures, per (ε, sale size):
 *  - false reassurance at k: the simpler method leaves ≥ the sale after k exits while the exact
 *    worst k leave less, i.e. it says "safe" where a failing coalition exists
 *  - quorum overstatement: the simpler method's Exit Quorum exceeds the exact one
 *  - depth overstatement G_k = (method − exact) / exact
 *
 * k ≤ 2 uses every collector row (schemas 1–4); k up to 10 and greedy need schema 3 rows. The k = 1
 * vs k = 2 comparison is scripts/lib/budget-comparison.ts: per-budget counts over each budget's own
 * comparable observations, cross-budget counts over the observations comparable at both.
 *
 *   npx tsx scripts/panel-study.ts [--dir data/collector] [--snapshots <stamp>] [--study-dir data/study] [--out reports]
 *                                  [--until-cycle <iso>] [--retrieved-until <iso>]
 *
 * The committed report (8,092 snapshots, 43 cycles to 2026-12-04T20:30Z) is reproduced exactly with
 *   --snapshots 2026-12-03-panel --until-cycle 2026-12-04T20:30:00.000Z --retrieved-until 2026-12-04T21:00:10.000Z
 * (the first run read the files at about 21:00:10 UTC, while the collector was writing a second pass
 * of the 20:30 cycle; source.rawRows 8357 and duplicatesDropped 265 check the input set).
 */
import fs from "node:fs";
import path from "node:path";
import { loadCollectorRows } from "./lib/collector-dataset.js";
import { decodeSnapshot } from "../src/fixture.js";
import { buildMarket } from "../src/model/build.js";
import { dualCurve, greedyCurve, largestByValueCurve, type Market } from "../src/engine/quorum.js";
import { inBandCapacityCurve, soloImpactCurve } from "./lib/ranked-baselines.js";
import { budgetComparison } from "./lib/budget-comparison.js";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const DIR = path.resolve(arg("dir", "data/collector"));
const OUT = path.resolve(arg("out", "reports"));
const SNAP_STAMP = arg("snapshots", "");
const STUDY_DIR = path.resolve(arg("study-dir", "data/study"));
// Inclusive cycle cutoff (ISO time). Pins a rerun to a committed report's input set while the
// collector keeps appending rows; empty = every cycle on disk.
const UNTIL_CYCLE = arg("until-cycle", "");
const untilT = UNTIL_CYCLE ? Date.parse(UNTIL_CYCLE) : Infinity;
if (UNTIL_CYCLE && !Number.isFinite(untilT)) throw new Error(`--until-cycle: not a time: ${UNTIL_CYCLE}`);
// Inclusive retrieval cutoff (ISO time): only rows whose capture had completed by then (legacy rows
// without a completion time: their observation time). A report generated while the collector was
// writing read the rows complete at that moment; this reproduces that set.
const RETRIEVED_UNTIL = arg("retrieved-until", "");
const retrievedT = RETRIEVED_UNTIL ? Date.parse(RETRIEVED_UNTIL) : Infinity;
if (RETRIEVED_UNTIL && !Number.isFinite(retrievedT)) throw new Error(`--retrieved-until: not a time: ${RETRIEVED_UNTIL}`);
const retrievedAt = (r: { t: number; tRetrieved?: number }) => (Number.isFinite(r.tRetrieved) ? r.tRetrieved! : r.t);
const KMAX = 10;
const relTol = 1e-9;

type Row = { schema: number; cycle: string; pool: string; name: string; chain?: { soldUsd: number | null; hhi: number; top1: number | null }; eps?: Array<{ eps: number; Rk: number[]; naive1: number; naive2: number; naiveK?: number[]; greedyK?: number[]; capacityK?: number[]; soloK?: number[]; q: Array<{ usd: number; Q: number | null }> }>; error?: string };

// One observation per pool x cycle (TD-05). Two early cycles were collected twice during a collector
// restart; counting both copies inflated the panel to more snapshots than pools x cycles. The shared
// loader keeps the row with the newest schema, then the latest timestamp.
const load = loadCollectorRows(DIR, { keep: (r) => !r.error && !!r.eps && !!r.chain?.soldUsd && r.cycleT <= untilT && retrievedAt(r) <= retrievedT });
const rows = load.rows as unknown as Row[];
const duplicatesDropped = load.duplicatesDropped;
/** extend a method's curve with its last value: once every controller is out, more exits change nothing */
const pad = (c: number[] | undefined, n: number) => (!c || !c.length ? c : c.length >= n ? c : [...c, ...Array(n - c.length).fill(c[c.length - 1])]);
const cycles = [...new Set(rows.map((r) => r.cycle))].sort();
const full = rows.filter((r) => r.schema >= 3);
const fullCycles = [...new Set(full.map((r) => r.cycle))].sort();
// the latest COMPLETE cycle (at least 95% of the panel): a cycle still being collected is partial
const panelSize = new Set(full.map((r) => r.pool)).size;
const latestFull = [...fullCycles].reverse().find((c) => full.filter((r) => r.cycle === c).length >= 0.95 * panelSize) ?? null;

const quorumOf = (curve: number[], q: number) => {
  const tol = q * relTol;
  for (let k = 0; k < curve.length; k++) if (curve[k] < q - tol) return k;
  return null; // not within the curve computed
};
const quant = (xs: number[], p: number) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]; };
const r4 = (x: number | null) => (x === null || !Number.isFinite(x) ? x : Number(x.toPrecision(4)));

const EPS = [0.02, 0.05, 0.1], SIZES = [500, 2000, 10000, 50000];

/** k ≤ 2 over every row (all schemas): largest-LP test vs exact, per budget and on the common population. */
const earlyStudy = (src: Row[]) => EPS.flatMap((eps) => SIZES.map((usd) => budgetComparison(src, eps, usd, { relTol, round: (x) => r4(x)! })));

/** Full curves (schema 3): Exit Quorum and depth by method. */
function fullStudy(src: Row[]) {
  return EPS.flatMap((eps) => SIZES.map((usd) => {
    let eligible = 0, naiveOver = 0, greedyOver = 0, greedyAgree = 0, naiveAgree = 0;
    // (b) and (c): only rows that carry their curves (collector rows from 2026-12-04 on)
    let oneShotRows = 0, capacityAgree = 0, soloAgree = 0;
    const naiveGap: number[] = [], greedyGap: number[] = [], naiveZeroUsd: number[] = [];
    const examples: Array<{ pool: string; name: string; cycle: string; Q: number; naiveQ: number | null; greedyQ: number | null; naiveAtQUsd: number; exactAtQUsd: number }> = [];
    const pools = new Set<string>(), overPools = new Set<string>();
    for (const r of src) {
      const e0 = r.eps!.find((x) => x.eps === eps); if (!e0?.naiveK || !e0.greedyK) continue;
      const e = { ...e0, naiveK: pad(e0.naiveK, e0.Rk.length)!, greedyK: pad(e0.greedyK, e0.Rk.length)! };
      const usdPer = r.chain!.soldUsd!; const q = usd / usdPer;
      const Q = quorumOf(e.Rk, q);
      if (Q === null || Q === 0) continue; // only sales that some finite coalition (within k ≤ 10) can stop
      eligible++; pools.add(r.pool);
      const nQ = quorumOf(e.naiveK, q), gQ = quorumOf(e.greedyK, q);
      if (nQ === Q) naiveAgree++; else if (nQ === null || nQ > Q) { naiveOver++; overPools.add(r.pool); }
      if (gQ === Q) greedyAgree++; else if (gQ === null || gQ > Q) greedyOver++;
      if (e0.capacityK && e0.soloK) {
        oneShotRows++;
        if (quorumOf(pad(e0.capacityK, e0.Rk.length)!, q) === Q) capacityAgree++;
        if (quorumOf(pad(e0.soloK, e0.Rk.length)!, q) === Q) soloAgree++;
      }
      // depth gap at the budget where the answer changes (k = Q): what each method reports after Q exits
      {
        const ex = e.Rk[Q], nv = e.naiveK[Q], gr = e.greedyK[Q];
        if (ex > 0) { if (nv !== undefined && nv !== null) naiveGap.push(nv / ex - 1); if (gr !== undefined && gr !== null) greedyGap.push(gr / ex - 1); }
        else if (nv !== undefined && nv > 0) naiveZeroUsd.push(nv * usdPer);
      }
      if (nQ !== Q && Q < e.naiveK.length) examples.push({ pool: r.pool, name: r.name, cycle: r.cycle, Q, naiveQ: nQ, greedyQ: gQ, naiveAtQUsd: e.naiveK[Q] * usdPer, exactAtQUsd: e.Rk[Q] * usdPer });
    }
    examples.sort((a, b) => b.naiveAtQUsd / Math.max(1e-9, b.exactAtQUsd) - a.naiveAtQUsd / Math.max(1e-9, a.exactAtQUsd));
    return {
      eps, usd, eligible, pools: pools.size,
      largestLp: { quorumAgrees: naiveAgree, quorumOverstated: naiveOver, overstatedRate: eligible ? r4(naiveOver / eligible) : null, poolsOverstated: overPools.size, depthGapMedian: r4(quant(naiveGap, 0.5)), depthGapP90: r4(quant(naiveGap, 0.9)), depthGapMax: r4(quant(naiveGap, 1)), exactZeroNaiveUsdMedian: r4(quant(naiveZeroUsd, 0.5)) },
      greedy: { quorumAgrees: greedyAgree, quorumOverstated: greedyOver, agreeRate: eligible ? r4(greedyAgree / eligible) : null, depthGapMedian: r4(quant(greedyGap, 0.5)), depthGapP99: r4(quant(greedyGap, 0.99)), depthGapMax: r4(quant(greedyGap, 1)) },
      oneShot: { rows: oneShotRows, capacityAgrees: capacityAgree, soloAgrees: soloAgree, capacityAgreeRate: oneShotRows ? r4(capacityAgree / oneShotRows) : null, soloAgreeRate: oneShotRows ? r4(soloAgree / oneShotRows) : null },
      examples: examples.slice(0, 5).map((x) => ({ ...x, naiveAtQUsd: r4(x.naiveAtQUsd), exactAtQUsd: r4(x.exactAtQUsd) })),
    };
  }));
}

type MethodTally = { agrees: number; overstated: number; understated: number };
const tally = (): MethodTally => ({ agrees: 0, overstated: 0, understated: 0 });
const METHODS = ["largestLp", "greedy", "capacity", "solo"] as const;
type MethodName = (typeof METHODS)[number];
const curvesOf = (m: Market, tau: number): Record<MethodName, Float64Array> => ({
  largestLp: largestByValueCurve(m, tau, KMAX), greedy: greedyCurve(m, tau, KMAX), capacity: inBandCapacityCurve(m, tau, KMAX), solo: soloImpactCurve(m, tau, KMAX),
});
const score = (t: MethodTally, mQ: number | null, Q: number) => { if (mQ === Q) t.agrees++; else if (mQ === null || mQ > Q) t.overstated++; else t.understated++; };

/** All five methods recomputed from one cached panel snapshot set (one snapshot per pool). */
function snapshotStudy(stamp: string) {
  const dir = path.join(STUDY_DIR, stamp);
  const snapsFile = path.join(dir, "snapshots.jsonl"), pricesFile = path.join(dir, "coingecko.json");
  if (!fs.existsSync(snapsFile) || !fs.existsSync(pricesFile)) return null;
  const prices = new Map<string, any>((JSON.parse(fs.readFileSync(pricesFile, "utf8")) as any[]).map((p) => [p.address, p]));
  const cells = new Map<string, { eps: number; usd: number; eligible: number; pools: Set<string>; m: Record<MethodName, MethodTally> }>();
  for (const eps of EPS) for (const usd of SIZES) cells.set(`${eps}|${usd}`, { eps, usd, eligible: 0, pools: new Set(), m: { largestLp: tally(), greedy: tally(), capacity: tally(), solo: tally() } });
  let snapshots = 0, skipped = 0, below = 0;
  for (const line of fs.readFileSync(snapsFile, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const j = JSON.parse(line);
    const g = prices.get(j.address);
    if (j.error || !g) { skipped++; continue; }
    const snap = decodeSnapshot(j);
    const side = g.baseToken === snap.tokenY.mint ? "sellY" : "sellX";
    let b;
    try { b = buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec: Date.parse(snap.fetchedAt) / 1000 }); } catch { skipped++; continue; }
    const quoteUsd = b.quoteToken.mint === g.quoteToken ? g.quoteTokenPriceUsd : g.baseTokenPriceUsd;
    const soldUsd = b.spotPrice * (quoteUsd ?? NaN);
    if (!b.market.prices.length || !(soldUsd > 0)) { skipped++; continue; }
    snapshots++;
    for (const eps of EPS) {
      const tau = b.spotPrice * (1 - eps);
      const exact = Array.from(dualCurve(b.market, tau).worstDepth.slice(0, KMAX + 1));
      const cs = curvesOf(b.market, tau);
      // tolerance relative to R0: once every LP is out the curves sit near 0 and differ by float residue only
      for (const name of METHODS) cs[name].forEach((x, k) => { if (k < exact.length && x < exact[k] - 1e-9 * exact[0]) below++; });
      for (const usd of SIZES) {
        const q = usd / soldUsd, Q = quorumOf(exact, q);
        if (Q === null || Q === 0) continue;
        const c = cells.get(`${eps}|${usd}`)!;
        c.eligible++; c.pools.add(j.address);
        for (const name of METHODS) score(c.m[name], quorumOf(pad(Array.from(cs[name]), exact.length)!, q), Q);
      }
    }
  }
  const rate = (t: MethodTally, n: number) => (n ? r4(t.agrees / n) : null);
  return {
    stamp, snapshots, skipped, methodBelowExact: below,
    cells: [...cells.values()].map((c) => ({ eps: c.eps, usd: c.usd, eligible: c.eligible, pools: c.pools.size, ...Object.fromEntries(METHODS.map((n) => [n, { ...c.m[n], agreeRate: rate(c.m[n], c.eligible) }])) as Record<MethodName, MethodTally & { agreeRate: number | null }> })),
  };
}

/** The committed recordings: each recording's own claim (ε, sale), all five methods. */
function recordingStudy() {
  const root = path.resolve("examples");
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, "certificate.json"))).sort().map((d) => {
    const c = JSON.parse(fs.readFileSync(path.join(root, d, "certificate.json"), "utf8"));
    const m = { prices: Float64Array.from(c.market.prices), fixed: Float64Array.from(c.market.fixed), controllers: c.market.controllers.map((x: any) => ({ id: x.id, alloc: { bins: Int32Array.from(x.bins), caps: Float64Array.from(x.caps) } })) } as Market;
    const tau = c.claim.tau, q = c.claim.saleSize;
    const exact = Array.from(dualCurve(m, tau).worstDepth);
    const full = { largestLp: largestByValueCurve(m, tau), greedy: greedyCurve(m, tau), capacity: inBandCapacityCurve(m, tau), solo: soloImpactCurve(m, tau) };
    return { recording: d, exactQ: quorumOf(exact, q), claimQ: c.claim.quorum, ...Object.fromEntries(METHODS.map((n) => [n, quorumOf(Array.from(full[n]), q)])) as Record<MethodName, number | null> };
  });
}

const early = earlyStudy(rows);
const fullAll = fullStudy(full);
const fullLatest = latestFull ? fullStudy(full.filter((r) => r.cycle === latestFull)) : [];
const snapshotPart = SNAP_STAMP ? snapshotStudy(SNAP_STAMP) : null;
if (SNAP_STAMP && !snapshotPart) console.warn(`no cached snapshot set ${path.join(STUDY_DIR, SNAP_STAMP)}`);
const recordings = recordingStudy();
const out = {
  generatedAt: new Date().toISOString(),
  source: { dir: path.relative(process.cwd(), DIR), rawRows: load.rawRows, duplicatesDropped, snapshots: rows.length, pools: new Set(rows.map((r) => r.pool)).size, cycles: cycles.length, firstCycle: cycles[0], lastCycle: cycles.at(-1), untilCycle: UNTIL_CYCLE || null, retrievedUntil: RETRIEVED_UNTIL || null, fullCurveSnapshots: full.length, fullCurveCycles: fullCycles.length, latestFullCycle: latestFull },
  early, fullAll, fullLatest, snapshots: snapshotPart, recordings,
};
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, "panel-study.json"), JSON.stringify(out, null, 2));

const pc = (x: number | null) => (x === null ? "—" : `${(x * 100).toFixed(1)}%`);
const md: string[] = [];
md.push("# Method study: largest-LP stress test and greedy vs the exact worst case", "");
md.push(`Generated ${out.generatedAt}. Source: the collector panel (${rows.length} snapshots = one per pool and cycle, ${out.source.pools} pools, ${cycles.length} cycles from ${cycles[0]} to ${cycles.at(-1)}; ${duplicatesDropped} duplicate rows from a collector restart dropped${UNTIL_CYCLE || RETRIEVED_UNTIL ? `; input pinned to${UNTIL_CYCLE ? ` cycles up to ${UNTIL_CYCLE}` : ""}${UNTIL_CYCLE && RETRIEVED_UNTIL ? " and" : ""}${RETRIEVED_UNTIL ? ` rows whose capture completed by ${RETRIEVED_UNTIL}` : ""}, ${load.rawRows} rows before deduplication` : ""}). Every comparison is on the same pool, snapshot, sale and tolerance; only the method that picks the withdrawing LPs differs.`, "");
md.push("Definitions: *false reassurance at k* = the method leaves at least the sale after k exits while the exact worst k leave less. *Quorum overstated* = the method's Exit Quorum is higher than the exact one (it needs more exits to break the sale, or finds none within k ≤ 10). Depth gap = method depth ÷ exact depth − 1 after Q exits (Q = the exact Exit Quorum), where the exact depth is above zero.", "");
if (latestFull) {
  md.push(`## Latest cycle with full curves (${latestFull})`, "");
  md.push("| ε | Sale | Pools Q in 1…10 | Largest-LP: Q overstated | Largest-LP depth gap at k = Q (median / p90 / max) | Greedy: same Q | Greedy depth gap at k = Q (median / max) |", "|---|---|---|---|---|---|---|");
  for (const s of fullLatest) md.push(`| ${s.eps * 100}% | $${s.usd.toLocaleString("en-US")} | ${s.eligible} | ${s.largestLp.quorumOverstated} (${pc(s.largestLp.overstatedRate)}) | ${pc(s.largestLp.depthGapMedian)} / ${pc(s.largestLp.depthGapP90)} / ${pc(s.largestLp.depthGapMax)} | ${s.greedy.quorumAgrees} (${pc(s.greedy.agreeRate)}) | ${pc(s.greedy.depthGapMedian)} / ${pc(s.greedy.depthGapMax)} |`);
  md.push("");
  const head = fullLatest.find((s) => s.eps === 0.05 && s.usd === 2000);
  if (head?.examples.length) {
    md.push("Largest disagreements, $2,000 within 5%:", "", "| Pool | Exact Q | Largest-LP Q | Greedy Q | Largest-LP depth after Q exits | Exact depth after Q exits |", "|---|---|---|---|---|---|");
    for (const x of head.examples) md.push(`| ${x.name} \`${x.pool.slice(0, 8)}…\` | ${x.Q} | ${x.naiveQ ?? "> 10"} | ${x.greedyQ ?? "> 10"} | $${x.naiveAtQUsd?.toLocaleString("en-US")} | $${x.exactAtQUsd?.toLocaleString("en-US")} |`);
    md.push("");
  }
}
if (fullCycles.length > 1) {
  md.push(`## All cycles with full curves (${fullCycles.length} cycles, ${full.length} snapshots)`, "");
  md.push("| ε | Sale | Snapshots | Largest-LP: Q overstated | Pools ever overstated | Greedy: same Q | Greedy Q overstated |", "|---|---|---|---|---|---|---|");
  for (const s of fullAll) md.push(`| ${s.eps * 100}% | $${s.usd.toLocaleString("en-US")} | ${s.eligible} | ${s.largestLp.quorumOverstated} (${pc(s.largestLp.overstatedRate)}) | ${s.largestLp.poolsOverstated} / ${s.pools} | ${pc(s.greedy.agreeRate)} | ${s.greedy.quorumOverstated} |`);
  md.push("");
}
md.push(`## k = 1 and 2 over every cycle (${rows.length} snapshots)`, "");
{
  const sum = (f: (s: (typeof early)[number]) => number) => early.reduce((a, s) => a + f(s), 0);
  const range = (f: (s: (typeof early)[number]) => number) => { const v = early.map(f); const lo = Math.min(...v), hi = Math.max(...v); return lo === hi ? `${lo}` : `${lo}–${hi}`; };
  const ends1 = range((s) => s.perBudget.k1.missingReasons.exactCurveEnds), ends2 = range((s) => s.perBudget.k2.missingReasons.exactCurveEnds);
  const otherMissing = sum((s) => s.perBudget.k1.missingReasons.exactNull + s.perBudget.k1.missingReasons.heuristicMissing + s.perBudget.k2.missingReasons.exactNull + s.perBudget.k2.missingReasons.heuristicMissing);
  const nonMono = sum((s) => s.common.exactNonMonotone);
  // with at most one LP the largest-LP test removes the same LP as the exact worst case: no disagreement is lost
  const sameDisagreements = early.every((s) => s.common.disagreements.k1 === s.perBudget.k1.disagreements && s.common.disagreements.k2 === s.perBudget.k2.disagreements);
  md.push(`An observation is *comparable* at k when both the exact depth and the largest-LP depth after k exits are recorded. The collector stores a curve only up to the pool's number of LPs, so an observation of a pool with fewer than k LPs has no value at k: per cell, ${ends1} observations have no value at k = 1 (no LP) and ${ends2} have none at k = 2 (at most one LP); ${otherMissing} values are missing for any other reason across all cells. *Modeled failure* at k: the exact worst k exits leave less than the sale. *Disagreement*: a modeled failure where the largest-LP test leaves at least the sale (it calls the sale safe). Rates are of modeled failures (conditional miss rate) and of comparable observations; an unavailable comparison is counted as missing, never as "not missed", and no rate is taken over all snapshots.`, "");
  md.push(`**After 1 vs after 2 withdrawals, on one population.** Only observations comparable at both k = 1 and k = 2 (pools with at least two LPs). On this set breakable-by-2 ≥ breakable-by-1 by construction (the exact worst depth is non-increasing in k); observations breakable by 1 but not by 2: ${nonMono} (must be 0). ${sameDisagreements ? "The disagreement counts equal those of the per-budget table in every cell: with one LP the largest-LP test removes the same LP as the exact worst case, so the excluded observations hold no disagreement; excluding them changes the breakable counts and the rates, not the misses. " : ""}Snapshots of one pool are not independent (a pool appears once per cycle), so read the pool counts alongside the rates.`, "");
  md.push("| ε | Sale | Observations | Comparable at both | Excluded | Breakable by 1 | Largest-LP says safe (of failures / of comparable) | Breakable by 2 | Largest-LP says safe (of failures / of comparable) | Pools ever affected |", "|---|---|---|---|---|---|---|---|---|---|");
  for (const s of early) {
    const c = s.common;
    md.push(`| ${s.eps * 100}% | $${s.usd.toLocaleString("en-US")} | ${s.observations} | ${c.comparable} | ${c.excluded} | ${c.failures.k1} | ${c.disagreements.k1} (${pc(c.rateOfFailures.k1)} / ${pc(c.rateOfComparable.k1)}) | ${c.failures.k2} | ${c.disagreements.k2} (${pc(c.rateOfFailures.k2)} / ${pc(c.rateOfComparable.k2)}) | ${c.poolsWithDisagreement} / ${c.pools} |`);
  }
  md.push("", "**Each budget on its own comparable set.** Every observation that has both values at that k, so the k = 2 rows can hold fewer observations than the k = 1 rows. These counts are over different populations at k = 1 and k = 2: do not compare them across k (use the table above).", "");
  md.push("| ε | Sale | k | Observations | Comparable | Missing (fewer than k LPs / other) | Modeled failures | Disagreements | Disagreement rate (of failures / of comparable) | Pools ever affected |", "|---|---|---|---|---|---|---|---|---|---|");
  for (const s of early) for (const k of [1, 2] as const) {
    const b = k === 1 ? s.perBudget.k1 : s.perBudget.k2;
    md.push(`| ${s.eps * 100}% | $${s.usd.toLocaleString("en-US")} | ${k} | ${s.observations} | ${b.comparable} | ${b.missing} (${b.missingReasons.exactCurveEnds} / ${b.missingReasons.exactNull + b.missingReasons.heuristicMissing}) | ${b.failures} | ${b.disagreements} | ${pc(b.rateOfFailures)} / ${pc(b.rateOfComparable)} | ${b.poolsWithDisagreement} / ${s.pools} |`);
  }
}
const head2k = (xs: typeof fullAll) => xs.find((s) => s.eps === 0.05 && s.usd === 2000);
const g2k = head2k(fullAll) ?? head2k(fullLatest);
md.push("", "## What greedy shows (a negative finding for the exact method)", "");
md.push(`On this panel a greedy heuristic (remove the LP whose exit lowers depth most, repeat) gives the same Exit Quorum as the exact worst case almost everywhere${g2k?.greedy.agreeRate !== null && g2k?.greedy.agreeRate !== undefined ? ` (${pc(g2k.greedy.agreeRate)} of snapshots at $2,000 within 5%)` : ""}. The exact solver's contribution here is the guarantee (no coalition of that size is missed), not a different answer on typical pools. What a dashboard gets wrong is the largest-LP ranking, which ignores where each LP's liquidity sits relative to the price band; a price-aware heuristic mostly fixes that.`);
if (snapshotPart || recordings.length) {
  md.push("", "## Stronger price-aware baselines: (b) in-band capacity and (c) solo impact", "");
  md.push("Both rank the LPs once and remove them in that order. (b) ranks by the token capacity each LP holds in bins priced at or above the band edge τ; (c) by the depth each LP's exit alone removes. Neither is guaranteed; the exact curve is a lower bound on both at every k.", "");
  if (recordings.length) {
    md.push(`Recordings (each at its own ε and sale): ${recordings.map((r) => `${r.recording} exact Q ${r.exactQ ?? "—"}, largest-LP ${r.largestLp ?? "—"}, greedy ${r.greedy ?? "—"}, (b) ${r.capacity ?? "—"}, (c) ${r.solo ?? "—"}`).join("; ")}. (b) recovers the exact Q on ${recordings.filter((r) => r.capacity === r.exactQ).length} of ${recordings.length}, (c) on ${recordings.filter((r) => r.solo === r.exactQ).length} of ${recordings.length}.`, "");
  }
  if (snapshotPart) {
    md.push(`Cached panel snapshot set \`${snapshotPart.stamp}\` (${snapshotPart.snapshots} pools, one snapshot each; ${snapshotPart.skipped} skipped for no snapshot or no CoinGecko price). Share of pools with an exact Q in 1…10 where each method finds the same Q. Method curves below the exact curve at any k: ${snapshotPart.methodBelowExact} (must be 0).`, "");
    md.push("| ε | Sale | Pools Q in 1…10 | Largest-LP same Q | Greedy same Q | (b) in-band capacity same Q | (c) solo impact same Q |", "|---|---|---|---|---|---|---|");
    for (const c of snapshotPart.cells) md.push(`| ${c.eps * 100}% | $${c.usd.toLocaleString("en-US")} | ${c.eligible} | ${c.largestLp.agrees} (${pc(c.largestLp.agreeRate)}) | ${c.greedy.agrees} (${pc(c.greedy.agreeRate)}) | ${c.capacity.agrees} (${pc(c.capacity.agreeRate)}) | ${c.solo.agrees} (${pc(c.solo.agreeRate)}) |`);
  }
  const oneShot = fullAll.reduce((s, c) => s + c.oneShot.rows, 0);
  md.push("", oneShot ? `Collector rows carrying (b) and (c): ${oneShot} snapshot × size cells; per cell: ${fullAll.filter((c) => c.oneShot.rows).map((c) => `${c.eps * 100}% $${c.usd}: (b) ${pc(c.oneShot.capacityAgreeRate)}, (c) ${pc(c.oneShot.soloAgreeRate)}`).join("; ")}.` : "Collector rows do not carry (b) and (c) yet (added to the collector 2026-12-04; they appear after its next restart).");
}
md.push("", "Scope: the panel is 191 Meteora DLMM pools discovered on CoinGecko by 24 h volume (reserve $10K–$2M, majors excluded), frozen at first start; results describe that panel, not every Solana market. Exact = the static bin model's worst case (model exact, SDK-verified per analysis elsewhere). Greedy and largest-LP use the same model, so the gaps are differences between methods, not model error.");
fs.writeFileSync(path.join(OUT, "panel-study.md"), md.join("\n") + "\n");
console.log(md.join("\n"));
