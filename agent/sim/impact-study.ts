/**
 * Market-reset bias study (docs/agent/MARKET-IMPACT.md). On a COPY of an Undertow store, for every pool and every
 * run of consecutive observations, sell 1%, 5% and 25% of the long-tail side's capacity with three schedules and
 * compare today's reset fills (ρ = 0) with fills that carry our own earlier slices (ρ = 0.25 … 1, and an adverse
 * case: ρ = 1 plus LP flight). Reports the overstatement (proceeds at ρ = 0 / proceeds at ρ = 1 − 1) and each
 * schedule's envelope against the sell-now control.
 *
 *   npx tsx agent/sim/impact-study.ts --copy-from <live.sqlite> --store <copy.sqlite> [--out agent/sim/impact]
 *   npx tsx agent/sim/impact-study.ts --store <copy.sqlite>
 *
 * --copy-from makes the copy with VACUUM INTO from a read-only connection (safe while the observer writes); the
 * study only ever opens the copy. No RPC: stored snapshots only. Writes <out>/results.json (aggregates), <out>/rows.json.gz (every case) and <out>/summary.md.
 * Paper only; simulated proceeds are not evidence of real profitability.
 */
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "../store/db.js";
import { decodeSnapshot } from "../../src/fixture.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import { fromSnapshot, simulateEntry, snapshotSec } from "./index.js";
import { longTailBase, sizeAt } from "./pins.js";
import { DEFAULT_RHO_GRID, envelopeBounds, executionEnvelope, poolStateIssues, splitSlices, type ScheduleSlice } from "./impact.js";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const storePath = arg("--store");
if (!storePath) throw new Error("--store <copy.sqlite> is required");
const live = arg("--copy-from");
if (live) {
  if (path.resolve(live) === path.resolve(storePath)) throw new Error("--store must be a copy, not the live file");
  if (fs.existsSync(storePath)) fs.rmSync(storePath);
  const src = new DatabaseSync(live, { readOnly: true });
  src.exec(`VACUUM INTO '${path.resolve(storePath).replace(/'/g, "''")}'`);
  src.close();
}
const OUT = arg("--out", "agent/sim/impact")!;
const FRACS = [0.01, 0.05, 0.25];
const SCHEDULES: Array<{ id: string; description: string; need: number; slippageBps?: number; slices: (q: bigint, i: number) => ScheduleSlice[] }> = [
  { id: "split-3", description: "three equal slices on observations t, t+1, t+2 (branches.ts split-3)", need: 3, slices: (q, i) => splitSlices(q, 3, i) },
  { id: "wait-one", description: "half on t, wait one observation, the rest on t+1", need: 2, slices: (q, i) => splitSlices(q, 2, i) },
  { id: "cf-delay split-3", description: "split-3 decided on t, t+1, t+2 and filled one observation later (branches.ts cf-delay)", need: 4, slices: (q, i) => splitSlices(q, 3, i, 1) },
  { id: "cf-delay split-3, no limit", description: "cf-delay split-3 with no slippage limit (a valuation: delayed slices cannot fail on slippage)", need: 4, slippageBps: 10_000, slices: (q, i) => splitSlices(q, 3, i, 1) },
];

const store = openStore(storePath, { commit: "impact-study" });
const obs = store.db.prepare("SELECT id, pool, available_at FROM observations WHERE kind = 'pool-snapshot' AND quality_tier = 'research-valid' ORDER BY pool, available_at, id").all() as any[];
const byPool = new Map<string, Array<{ id: number; at: string }>>();
for (const o of obs) { const l = byPool.get(o.pool) ?? []; l.push({ id: Number(o.id), at: o.available_at }); byPool.set(o.pool, l); }

interface Row {
  pool: string; schedule: string; frac: number; start: number; decisionAt: string; gapsSec: number[];
  sizeRaw: string; controlImpact: number | null; firstSliceImpact: number | null;
  received: Record<string, string>; status: Record<string, string>;
  /** proceeds at ρ = 0 over proceeds at ρ = 1, minus 1 (null unless both sold the whole plan) */
  overstatement: number | null;
  /** advantage against the sell-now control per case, relative */
  advantage: Record<string, number>;
  vMinus: number; vPlus: number; slack: number; verdict: string; complete: boolean;
}
const rows: Row[] = [];
const meta = { pools: 0, snapshots: 0, recordedStateIssues: 0, decayPeriodSec: [] as number[], gapsSec: [] as number[], firstAt: "", lastAt: "" };
const t0 = performance.now();

for (const [pool, list] of [...byPool].sort()) {
  const snaps: PoolSnapshot[] = list.map((o) => {
    const p = store.observationPayload(o.id);
    if (!p) throw new Error(`observation ${o.id} has no payload`);
    return decodeSnapshot(p);
  });
  meta.pools++; meta.snapshots += snaps.length;
  for (const s of snaps) meta.recordedStateIssues += poolStateIssues(fromSnapshot(s)).length;
  meta.decayPeriodSec.push(Number((snaps[0].dlmm as any).lbPair.parameters.decayPeriod));
  for (let i = 1; i < snaps.length; i++) meta.gapsSec.push(snapshotSec(snaps[i]) - snapshotSec(snaps[i - 1]));
  const base = longTailBase(snaps[0]);
  for (const sch of SCHEDULES) for (let i = 0; i + sch.need <= snaps.length; i++) {
    const window = snaps.slice(i, i + sch.need);
    for (const frac of FRACS) {
      const q = sizeAt(window[0], base, frac);
      const slices = sch.slices(q, 0);
      const env = executionEnvelope({ snapshots: window, baseToken: base, slices, slippageBps: sch.slippageBps, cfg: { sdkQuote: false } }, { U: DEFAULT_RHO_GRID, adverse: { candidates: 5 } });
      const first = simulateEntry(window[0], { side: "sell", baseToken: base, amountIn: slices[0].amountIn }, { delaySec: 2, sdkQuote: false });
      const p = Object.fromEntries(env.points.map((x) => [x.case, x]));
      const r0 = p["rho=0"], r1 = p["rho=1"];
      rows.push({
        pool, schedule: sch.id, frac, start: i, decisionAt: window[0].fetchedAt,
        gapsSec: window.slice(1).map((s, k) => Math.round(snapshotSec(s) - snapshotSec(window[k]))),
        sizeRaw: q.toString(), controlImpact: env.control.fill.priceImpact, firstSliceImpact: first.priceImpact,
        received: Object.fromEntries(env.points.map((x) => [x.case, x.receivedRaw.toString()])),
        status: Object.fromEntries([["control", env.control.status], ...env.points.map((x) => [x.case, x.status])]),
        overstatement: r0.status === "filled" && r1.status === "filled" && r1.receivedRaw > 0n ? Number(r0.receivedRaw) / Number(r1.receivedRaw) - 1 : null,
        advantage: Object.fromEntries(env.points.map((x) => [x.case, x.advantage])),
        vMinus: env.vMinus, vPlus: env.vPlus, slack: env.slack, verdict: env.verdict, complete: env.complete,
      });
    }
  }
  process.stderr.write(`${pool} (sell ${base}): ${snaps.length} snapshots\n`);
}
meta.firstAt = obs.length ? obs.map((o) => o.available_at).sort()[0] : "";
meta.lastAt = obs.length ? obs.map((o) => o.available_at).sort().at(-1) : "";

// ---------- summary ----------
const q = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); const k = (s.length - 1) * p; const lo = Math.floor(k), hi = Math.ceil(k); return s[lo] + (s[hi] - s[lo]) * (k - lo); };
const pct = (x: number, d = 2) => (Number.isFinite(x) ? `${(100 * x).toFixed(d)}%` : "–");
const stats = (xs: number[]) => ({ n: xs.length, median: q(xs, 0.5), p90: q(xs, 0.9), max: xs.length ? Math.max(...xs) : NaN, min: xs.length ? Math.min(...xs) : NaN });

const overTable: any[] = [];
const lines: string[] = [];
lines.push(`# Market-reset bias: summary`, ``, `Store copy ${path.basename(storePath)}: ${meta.pools} pools, ${meta.snapshots} snapshots, ${meta.firstAt} to ${meta.lastAt}. Generated by agent/sim/impact-study.ts.`, ``);
lines.push(`## Overstatement of reset proceeds (ρ = 0 vs ρ = 1), complete cases`, ``, `| schedule | size (share of capacity) | n | incomplete | median | p90 | max | min |`, `|---|---|---|---|---|---|---|---|`);
for (const sch of SCHEDULES) for (const frac of FRACS) {
  const rs = rows.filter((r) => r.schedule === sch.id && r.frac === frac);
  const s = stats(rs.flatMap((r) => (r.overstatement === null ? [] : [r.overstatement])));
  overTable.push({ schedule: sch.id, frac, ...s, incomplete: rs.length - s.n });
  lines.push(`| ${sch.id} | ${frac} | ${s.n} | ${rs.length - s.n} | ${pct(s.median, 3)} | ${pct(s.p90, 3)} | ${pct(s.max, 3)} | ${pct(s.min, 3)} |`);
}
// scaling with size relative to depth: bucket by the sell-now control's price impact
const BUCKETS: Array<[string, number, number]> = [["< 0.5%", -Infinity, 0.005], ["0.5% – 2%", 0.005, 0.02], ["2% – 10%", 0.02, 0.1], ["≥ 10%", 0.1, Infinity]];
const scaleTable: any[] = [];
lines.push(``, `## Overstatement by the sell-now price impact of the whole size (a depth-relative size)`, ``, `| schedule | control price impact | n | median | p90 | max |`, `|---|---|---|---|---|---|`);
for (const sch of SCHEDULES) for (const [label, lo, hi] of BUCKETS) {
  const s = stats(rows.filter((r) => r.schedule === sch.id && r.overstatement !== null && r.controlImpact !== null && r.controlImpact >= lo && r.controlImpact < hi).map((r) => r.overstatement!));
  scaleTable.push({ schedule: sch.id, bucket: label, ...s });
  lines.push(`| ${sch.id} | ${label} | ${s.n} | ${pct(s.median, 3)} | ${pct(s.p90, 3)} | ${pct(s.max, 3)} |`);
}
// per pool: split-3, median and max overstatement per size
const poolTable: any[] = [];
lines.push(``, `## Per pool: split-3 overstatement, median (max) over start observations`, ``, `| pool | ${FRACS.map((f) => `size ${f}`).join(" | ")} |`, `|---|${FRACS.map(() => "---").join("|")}|`);
for (const pool of [...byPool.keys()].sort()) {
  const cells = FRACS.map((frac) => stats(rows.filter((r) => r.pool === pool && r.schedule === "split-3" && r.frac === frac && r.overstatement !== null).map((r) => r.overstatement!)));
  poolTable.push({ pool, bySize: Object.fromEntries(FRACS.map((f, k) => [f, cells[k]])) });
  lines.push(`| ${pool.slice(0, 8)}… | ${cells.map((c) => (c.n ? `${pct(c.median, 2)} (${pct(c.max, 2)})` : "–")).join(" | ")} |`);
}
// ratio of overstatement to the first slice's own impact
const ratio = rows.filter((r) => r.overstatement !== null && r.firstSliceImpact && r.firstSliceImpact > 1e-4).map((r) => r.overstatement! / r.firstSliceImpact!);
// envelopes
const CASES = [...DEFAULT_RHO_GRID.map((r) => `rho=${r}`), "adverse"];
const envTable: any[] = [];
lines.push(``, `## Envelope against the sell-now control (relative advantage, complete cases)`, ``, `Per decision: share whose advantage can change sign inside [V⁻ − slack, V⁺ + slack] (envelopeBounds: slack = max(1e-4, the largest rise of advantage between adjacent grid ρ)). Aggregate: the same rule on the mean advantage at each case.`, ``,
  `| schedule | size | n | adv. at ρ=0 | ρ=0.5 | ρ=1 | adverse | aggregate verdict (ρ grid) | with adverse | decisions not robust (grid) | with adverse |`, `|---|---|---|---|---|---|---|---|---|---|---|`);
for (const sch of SCHEDULES) for (const frac of FRACS) {
  const rs = rows.filter((r) => r.schedule === sch.id && r.frac === frac && r.complete);
  const mean = (c: string) => rs.reduce((a, r) => a + r.advantage[c], 0) / (rs.length || NaN);
  const means = Object.fromEntries(CASES.map((c) => [c, mean(c)]));
  const grid = DEFAULT_RHO_GRID.map((r) => means[`rho=${r}`]);
  // the same rule as executionEnvelope: grid min/max widened by the off-grid slack (envelopeBounds)
  const pts = (adv: Record<string, number>, withAdv: boolean) => [...DEFAULT_RHO_GRID.map((r) => ({ rho: r, lpFlight: false, advantage: adv[`rho=${r}`] })), ...(withAdv ? [{ rho: 1, lpFlight: true, advantage: adv.adverse }] : [])];
  const verdict = (adv: Record<string, number>, withAdv: boolean) => envelopeBounds(pts(adv, withAdv)).verdict;
  const nr = (withAdv: boolean) => rs.filter((r) => verdict(r.advantage, withAdv) === "not robust").length;
  const e = { schedule: sch.id, frac, n: rs.length, meanAdvantage: means, verdictGrid: verdict(means, false), verdictAdverse: verdict(means, true), notRobustGrid: nr(false), notRobustAdverse: nr(true) };
  envTable.push(e);
  lines.push(`| ${sch.id} | ${frac} | ${rs.length} | ${pct(means["rho=0"], 3)} | ${pct(means["rho=0.5"], 3)} | ${pct(means["rho=1"], 3)} | ${pct(means.adverse, 3)} | ${e.verdictGrid} | ${e.verdictAdverse} | ${e.notRobustGrid} (${pct(e.notRobustGrid / (rs.length || NaN), 0)}) | ${e.notRobustAdverse} (${pct(e.notRobustAdverse / (rs.length || NaN), 0)}) |`);
}
const gaps = stats(meta.gapsSec);
lines.push(``, `## Data`, ``, `- observation gaps: median ${Math.round(gaps.median)} s, min ${Math.round(gaps.min)} s, max ${Math.round(gaps.max)} s`,
  `- DLMM decay period across pools: ${Math.min(...meta.decayPeriodSec)} – ${Math.max(...meta.decayPeriodSec)} s`,
  `- protocol-state issues on the recorded states (poolStateIssues): ${meta.recordedStateIssues}`,
  `- overstatement / first slice's own price impact: median ${q(ratio, 0.5).toFixed(3)}, p90 ${q(ratio, 0.9).toFixed(3)} (n = ${ratio.length})`,
  `- ${rows.length} schedule × size × start cases in ${Math.round((performance.now() - t0) / 1000)} s`);

fs.mkdirSync(OUT, { recursive: true });
const round = (_k: string, v: unknown) => (typeof v === "number" && !Number.isInteger(v) ? Number(v.toPrecision(6)) : v);
fs.writeFileSync(path.join(OUT, "rows.json.gz"), zlib.gzipSync(JSON.stringify(rows, round)));
fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify({
  generatedBy: "agent/sim/impact-study.ts", store: path.basename(storePath), meta: { ...meta, gaps }, fracs: FRACS,
  schedules: SCHEDULES.map(({ id, description, need, slippageBps }) => ({ id, description, observations: need, slippageBps: slippageBps ?? 50 })), rhoGrid: DEFAULT_RHO_GRID,
  adverse: "ρ = 1 and, before every slice after the first, the withdrawal (of the 5 owners holding most of the sale side) that hurts that slice most",
  overstatement: overTable, scaling: scaleTable, perPool: poolTable, overstatementPerFirstSliceImpact: stats(ratio), envelope: envTable,
  rows: "rows.json.gz: one record per pool × schedule × size × start observation",
}, round, 1) + "\n");
fs.writeFileSync(path.join(OUT, "summary.md"), lines.join("\n") + "\n");
console.log(lines.join("\n"));
store.close();
