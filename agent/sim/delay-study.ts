/**
 * How pessimistic is cf-delay? On consecutive snapshots (t, t+1) of the same pool, sell the same order decided
 * on t: filled on t (the taken branch, 2 s latency) and filled on t+1 (the cf-delay branch: quote and minimum
 * output from t). Reports (fill_{t+1} − fill_t) / fill_t per size bucket, and the time gaps.
 *
 *   npx tsx agent/sim/delay-study.ts [--root <dir>]...     default roots: baselines, data/history
 *
 * Sources: committed baselines and local data/history snapshot files only. data/collector is never read
 * (a root containing "collector" is refused). Writes agent/sim/delay/results.json and agent/sim/delay/DELAY.md.
 * Offline and deterministic.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { simulateEntry, snapshotSec, type FillRecord } from "./index.js";
import { loadFile, longTailBase, sizeAt } from "./pins.js";
import { snapshotHash } from "./branches.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, "delay");
const FRACS = [0.001, 0.01, 0.05, 0.25, 0.5];
const GAPS: Array<[string, number]> = [["≤ 15 min", 15 * 60], ["15 min – 2 h", 2 * 3600], ["2 h – 12 h", 12 * 3600], ["> 12 h", Infinity]];

const roots: string[] = [];
for (let i = 2; i < process.argv.length; i++) if (process.argv[i] === "--root") roots.push(process.argv[++i]);
if (!roots.length) roots.push("baselines", "data/history");
for (const r of roots) if (/collector/i.test(r)) throw new Error(`refusing root ${r}: data/collector is not used before the T1 report`);

// pool → snapshot files, one per read time
const files = new Map<string, Map<string, string>>();
for (const root of roots) {
  if (!fs.existsSync(root)) continue;
  for (const pool of fs.readdirSync(root)) {
    const d = path.join(root, pool);
    if (!fs.statSync(d).isDirectory()) continue;
    for (const f of fs.readdirSync(d)) {
      if (!f.endsWith(".json.gz")) continue;
      const m = files.get(pool) ?? new Map<string, string>();
      if (!m.has(f)) m.set(f, path.join(d, f).replace(/\\/g, "/"));
      files.set(pool, m);
    }
  }
}

interface Row {
  pool: string; t: string; t1: string; gapSec: number; slotGap: number; frac: number; sizeRaw: string;
  takenStatus: string; delayStatus: string; delayFailure: string | null;
  takenOut: string; attemptedOut: string; realizedOut: string;
  /** (attempted_{t+1} − out_t)/out_t: what the swap would pay on t+1, slippage limit ignored */
  attempted: number | null;
  /** the same with a failed delayed fill counted as −1 */
  realized: number | null;
  activeBinMove: number;
}
const rows: Row[] = [];
const sources: Array<{ pool: string; fetchedAt: string; file: string; contentHash: string }> = [];
const rel = (a: bigint, b: bigint) => (b > 0n ? Number(a - b) / Number(b) : null);

for (const [pool, m] of [...files].sort()) {
  const loaded = [...m.values()].map((f) => ({ f, s: loadFile(f) })).sort((a, b) => snapshotSec(a.s) - snapshotSec(b.s));
  const snaps = loaded.map((x) => x.s);
  for (const { f, s } of loaded) sources.push({ pool, fetchedAt: s.fetchedAt, file: f.replace(/^.*worktrees\//, "…/"), contentHash: snapshotHash(s) });
  for (let i = 0; i + 1 < snaps.length; i++) {
    const a = snaps[i], b = snaps[i + 1];
    const base = longTailBase(a);
    for (const frac of FRACS) {
      const q = sizeAt(a, base, frac);
      const order = { side: "sell" as const, baseToken: base, amountIn: q, slippageBps: 50 };
      const t: FillRecord = simulateEntry(a, order, { delaySec: 2, sdkQuote: false });
      const d: FillRecord = simulateEntry(a, order, { fillSnapshot: b, delaySec: 2, sdkQuote: false });
      if (t.status !== "filled") continue; // the size does not fill even without delay
      rows.push({
        pool, t: a.fetchedAt, t1: b.fetchedAt, gapSec: Math.round((snapshotSec(b) - snapshotSec(a)) * 1000) / 1000, slotGap: b.slots.pair - a.slots.pair, frac, sizeRaw: q.toString(),
        takenStatus: t.status, delayStatus: d.status, delayFailure: d.failure,
        takenOut: t.amounts.outRaw.toString(), attemptedOut: d.amounts.attemptedOutRaw.toString(), realizedOut: d.amounts.outRaw.toString(),
        attempted: d.failure === "insufficient-liquidity" ? -1 : rel(d.amounts.attemptedOutRaw, t.amounts.outRaw),
        realized: d.status === "filled" ? rel(d.amounts.outRaw, t.amounts.outRaw) : -1,
        activeBinMove: d.timing.activeBinMove,
      });
    }
  }
}

const quantile = (xs: number[], p: number) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const h = (s.length - 1) * p, lo = Math.floor(h); return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (h - lo); };
function stats(rs: Row[]) {
  const a = rs.map((r) => r.attempted!).filter((x) => x !== null), z = rs.map((r) => r.realized!).filter((x) => x !== null);
  return {
    n: rs.length, pools: new Set(rs.map((r) => r.pool)).size,
    attempted: { median: quantile(a, 0.5), p10: quantile(a, 0.1), p90: quantile(a, 0.9), shareWorse: a.length ? a.filter((x) => x < 0).length / a.length : null },
    realized: { median: quantile(z, 0.5), p10: quantile(z, 0.1), p90: quantile(z, 0.9), shareWorse: z.length ? z.filter((x) => x < 0).length / z.length : null },
    failed: { slippage: rs.filter((r) => r.delayFailure === "slippage").length, liquidity: rs.filter((r) => r.delayFailure === "insufficient-liquidity").length },
  };
}
const pairs = [...new Map(rows.map((r) => [`${r.pool}|${r.t}`, r])).values()];
const gaps = pairs.map((r) => r.gapSec);
const bySize = FRACS.map((f) => ({ frac: f, ...stats(rows.filter((r) => r.frac === f)) }));
const byGap = GAPS.map(([label, hi], i) => { const lo = i ? GAPS[i - 1][1] : 0; return { gap: label, ...stats(rows.filter((r) => r.gapSec > lo && r.gapSec <= hi)) }; });
const summary = {
  pairs: pairs.length, pools: new Set(pairs.map((r) => r.pool)).size, rows: rows.length,
  gapSec: { min: Math.min(...gaps), median: quantile(gaps, 0.5), max: Math.max(...gaps), list: gaps.sort((a, b) => a - b) },
  all: stats(rows), bySize, byGap,
};
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify({ roots, sources, summary, rows }, null, 1) + "\n");

const pct = (x: number | null) => (x === null ? "–" : `${(x * 100).toFixed(2)}%`);
const dur = (s: number) => (s < 3600 ? `${(s / 60).toFixed(1)} min` : `${(s / 3600).toFixed(1)} h`);
const line = (label: string, s: ReturnType<typeof stats>) =>
  `| ${label} | ${s.n} | ${s.pools} | ${pct(s.attempted.median)} | ${pct(s.attempted.p10)} | ${pct(s.attempted.p90)} | ${pct(s.attempted.shareWorse)} | ${pct(s.n ? (s.failed.slippage + s.failed.liquidity) / s.n : null)} | ${s.failed.slippage} | ${s.failed.liquidity} |`;
const head = "| | orders | pools | median | p10 | p90 | share worse | share failed | slippage fails (50 bps) | liquidity fails |\n|---|---|---|---|---|---|---|---|---|---|";
function reading(): string {
  const a = summary.all, short = byGap[0], long = byGap[byGap.length - 1];
  const longPairs = pairs.filter((p) => p.gapSec > GAPS[GAPS.length - 2][1]);
  const longAgainst = longPairs.filter((p) => (rows.find((r) => r.pool === p.pool && r.t === p.t && r.frac === 0.01)?.attempted ?? 0) < 0).length;
  const out = [
    `- Over all ${a.n} orders the delayed fill is worse in ${pct(a.attempted.shareWorse)} of cases, median ${pct(a.attempted.median)}, p10 ${pct(a.attempted.p10)}, p90 ${pct(a.attempted.p90)}. ` +
      `${pct((a.failed.slippage + a.failed.liquidity) / a.n)} of delayed fills fail, almost all on the 50 bps limit: a one-observation delay mostly turns an adverse move into a reverted sale rather than a worse price.`,
    `- The gap drives it. At ${short.gap} (${short.n} orders, ${short.pools} pools) the median is ${pct(short.attempted.median)} and p10 ${pct(short.attempted.p10)}; at ${long.gap} (${long.n} orders, ${long.pools} pools) the median is ${pct(long.attempted.median)} and ${pct(long.attempted.shareWorse)} are worse. ` +
      `Over gaps that long the result is mostly the price move between the two reads (against the seller in ${longAgainst} of ${longPairs.length} of those pairs), not the delay mechanics.`,
    `- Size matters less than the gap here: medians stay within ${pct(Math.min(...bySize.map((s) => s.attempted.median ?? 0)))} to ${pct(Math.max(...bySize.map((s) => s.attempted.median ?? 0)))} across sizes; the tail widens at the largest size (p10 ${pct(bySize[bySize.length - 1].attempted.p10)}), where liquidity failures also appear.`,
    `- For Undertow the relevant gap is the soak's cadence. Re-run this on soak observations when they exist (after the T1 report for anything that touches collector data). ${summary.pairs} pairs on ${summary.pools} pools are a first look, not a calibrated estimate.`,
  ];
  return out.join("\n");
}
const md = `# cf-delay pessimism

Generated by \`npx tsx agent/sim/delay-study.ts\`. Do not edit by hand.

**What it measures.** For each pair of consecutive snapshots (t, t+1) of one pool, the same sell order is decided
on t. It is filled on t, 2 s after the read (the taken branch), and on t+1 (the cf-delay branch, with the quote
and the 50 bps minimum output taken from t). The table gives (fill on t+1 − fill on t) / fill on t of the quote
received. Negative means the delay cost money. The order sells the long-tail token; its size is a fraction of the
side's sellable capacity on t. Sizes that do not fill on t are left out. "Median", "p10" and "p90" use what the
swap would pay on t+1 with the slippage limit ignored (an exact-in swap that runs out of liquidity counts as −100%).
"Share failed" is the share of delayed fills that revert: below the 50 bps minimum (slippage) or out of liquidity.

**Data.** ${summary.pairs} consecutive pairs on ${summary.pools} pools, from committed baselines and local
data/history files (roots: ${roots.map((r) => `\`${r.replace(/^.*worktrees\//, "…/")}\``).join(", ")}). No collector data. Gaps between
snapshots: min ${dur(summary.gapSec.min)}, median ${dur(summary.gapSec.median!)}, max ${dur(summary.gapSec.max)}. These are ad hoc
reads, not a fixed cadence; the soak's cadence will give tighter gaps. The sample is small; treat these numbers
as a first look, not a calibrated estimate.

## By size (fraction of sellable capacity on t)

${head}
${bySize.map((s) => line(`${s.frac * 100}%`, s)).join("\n")}
| all | ${summary.all.n} | ${summary.all.pools} | ${pct(summary.all.attempted.median)} | ${pct(summary.all.attempted.p10)} | ${pct(summary.all.attempted.p90)} | ${pct(summary.all.attempted.shareWorse)} | ${pct((summary.all.failed.slippage + summary.all.failed.liquidity) / summary.all.n)} | ${summary.all.failed.slippage} | ${summary.all.failed.liquidity} |

## By gap between the two snapshots

${head}
${byGap.map((s) => line(s.gap, s)).join("\n")}

## Pairs

| pool | t | gap | active bin move | 1% size: change |
|---|---|---|---|---|
${pairs.map((p) => { const r = rows.find((x) => x.pool === p.pool && x.t === p.t && x.frac === 0.01); return `| ${p.pool.slice(0, 6)}… | ${p.t} | ${dur(p.gapSec)} | ${p.activeBinMove} | ${r ? pct(r.attempted) : "–"} |`; }).join("\n")}

## Reading it

${reading()}
`;
fs.writeFileSync(path.join(OUT, "DELAY.md"), md);
console.log(JSON.stringify({ pairs: summary.pairs, pools: summary.pools, rows: summary.rows, gap: summary.gapSec, all: summary.all, bySize: bySize.map((s) => [s.frac, s.attempted, s.realized.shareWorse, s.failed]) }, null, 1));
