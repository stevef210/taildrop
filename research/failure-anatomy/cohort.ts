/**
 * V1 / V4 / V5 of docs/research/FAILURE-ANATOMY.md on the locally kept snapshots (data/history/<pool>/*.json.gz,
 * the What-changed history; not the collector). Writes its full output to the path given as the first argument
 * and prints a summary. The output is not committed.
 *
 *   npx tsx research/failure-anatomy/cohort.ts <out.json> [historyDir]
 *
 * Sale sizes are fractions of each pool's own depth within 5 % with nobody leaving (10 %, 25 %, 50 %), selling
 * token X, all-in tolerance at pool spot, controllers by address, unattributed liquidity fixed. Per pool and size:
 * exact Q vs the float engine (V4), the census at Q … Q+3 under the default budget with timeouts (V1), D(H), the
 * common wallets and the protection sweep. V5: the common wallets across sizes and across kept snapshots.
 */
import fs from "node:fs";
import path from "node:path";
import { loadSnapshotFile } from "../../src/history.js";
import { buildMarket } from "../../src/model/build.js";
import { thresholdFor } from "../../src/analysis.js";
import { evalSec } from "../../src/pins.js";
import { dualCurve } from "../../src/engine/quorum.js";
import { exitAnatomy } from "../../src/anatomy.js";

const out = process.argv[2];
if (!out) throw new Error("usage: cohort.ts <out.json> [historyDir]");
const dir = process.argv[3] ?? path.resolve("data/history");
const FRACS = [0.1, 0.25, 0.5];

const jaccard = (a: string[], b: string[]) => { const A = new Set(a), B = new Set(b); const i = [...A].filter((x) => B.has(x)).length; const u = new Set([...a, ...b]).size; return u ? i / u : 1; };

function run(file: string, frac: number) {
  const snap = loadSnapshotFile(file);
  const built = buildMarket(snap, { side: "sellX", partition: "address", unknown: "fixed", nowSec: evalSec(snap) });
  const tau = thresholdFor(built, { eps: 0.05 });
  const m = built.market;
  const R0 = dualCurve(m, tau).worstDepth[0];
  if (!(R0 > 0)) return null;
  const q = frac * R0;
  const a = exitAnatomy({
    market: { prices: m.prices, fixed: m.fixed, controllers: m.controllers.map((c) => ({ id: c.id, bins: c.alloc.bins, caps: c.alloc.caps })) },
    q, tau, refPrice: built.spotPrice, soldUsd: null, quoteUsd: null, soldSymbol: "X", quoteSymbol: "Y", sizeUsd: null, eps: 0.05,
  });
  const first = a.census?.levels[0] ?? null;
  return {
    file: path.basename(file), frac, n: a.wallets, conditions: a.conditions?.total ?? null, Q: a.quorum.Q, engineQ: a.quorum.engineQ, agrees: a.quorum.agrees,
    levels: (a.census?.levels ?? []).map((l) => ({ k: l.k, status: l.status, failing: l.failing, lower: l.lower, upper: l.upper, total: l.total, nodes: l.nodes, ms: l.ms, estimate: l.estimate && "value" in l.estimate ? { value: l.estimate.value, se: l.estimate.se } : null })),
    common: first?.common?.map((w) => w.id) ?? null,
    D: a.substitution?.D ?? null,
    protectionChanged: a.protection ? a.protection.rows.length : null,
    protectionInfinite: a.protection ? a.protection.rows.filter((r) => r.quorumAfter === null).length : null,
    minimal: a.protection?.minimal.map((x) => ({ k: x.k, status: x.status, size: x.protect.length })) ?? null,
    ms: a.ms,
  };
}

const pools = fs.readdirSync(dir).filter((p) => fs.statSync(path.join(dir, p)).isDirectory());
const results: unknown[] = [];
const t0 = Date.now();
for (const pool of pools) {
  const files = fs.readdirSync(path.join(dir, pool)).filter((f) => f.endsWith(".json.gz")).sort();
  if (!files.length) continue;
  const latest = path.join(dir, pool, files[files.length - 1]);
  const bySize: Array<ReturnType<typeof run>> = [];
  try { for (const f of FRACS) bySize.push(run(latest, f)); }
  catch (e) { results.push({ pool, error: (e as Error).message }); continue; }
  // V5 over time: the common wallets at 25 % on every kept snapshot
  const overTime: Array<{ file: string; Q: number | null; common: string[] | null }> = [];
  if (files.length > 1) for (const f of files) { try { const r = run(path.join(dir, pool, f), 0.25); if (r) overTime.push({ file: f, Q: r.Q, common: r.common }); } catch { /* a snapshot that does not build is skipped */ } }
  results.push({ pool, snapshots: files.length, bySize, overTime });
  process.stderr.write(`${pool.slice(0, 6)} ${bySize.map((r) => (r ? `Q=${r.Q} ${r.levels.map((l) => l.status[0]).join("")}` : "–")).join(" | ")}\n`);
}

// summary
type R = NonNullable<ReturnType<typeof run>>;
const all = (results as Array<{ bySize?: Array<R | null> }>).flatMap((p) => p.bySize ?? []).filter((r): r is R => !!r);
const finite = all.filter((r) => r.Q !== null && r.Q > 0);
const levels = finite.flatMap((r) => r.levels);
const atQ = finite.map((r) => r.levels[0]).filter(Boolean);
const sizeStable = (results as Array<{ bySize?: Array<R | null> }>).map((p) => p.bySize ?? []).map((rs) => rs.filter((r): r is R => !!r && r.common !== null && r.Q !== null && r.Q > 0))
  .filter((rs) => rs.length >= 2).map((rs) => ({ sameQ: rs.every((r) => r.Q === rs[0].Q), j: jaccard(rs[0].common!, rs[rs.length - 1].common!) }));
const timeStable = (results as Array<{ overTime?: Array<{ Q: number | null; common: string[] | null }> }>).map((p) => (p.overTime ?? []).filter((x) => x.common !== null && x.Q !== null && x.Q > 0))
  .filter((xs) => xs.length >= 2).map((xs) => ({ sameQ: xs.every((x) => x.Q === xs[0].Q), j: jaccard(xs[0].common!, xs[xs.length - 1].common!) }));
const summary = {
  pools: pools.length, runs: all.length, ms: Date.now() - t0,
  V4: { agree: all.filter((r) => r.agrees).length, of: all.length },
  quorum: { zero: all.filter((r) => r.Q === 0).length, infinite: all.filter((r) => r.Q === null).length, finite: finite.length },
  V1: {
    levels: levels.length, exact: levels.filter((l) => l.status === "exact").length, unresolved: levels.filter((l) => l.status === "unresolved").length,
    atQexact: atQ.filter((l) => l.status === "exact").length, atQ: atQ.length,
    maxMsPerRun: Math.max(0, ...finite.map((r) => r.ms)),
    nAtQ: { min: Math.min(...atQ.filter((l) => l.failing).map((l) => Number(l.failing))), max: Math.max(...atQ.filter((l) => l.failing).map((l) => Number(l.failing))) },
  },
  D: { zero: finite.filter((r) => r.D === 0).length, positive: finite.filter((r) => (r.D ?? 0) > 0).length, max: Math.max(0, ...finite.map((r) => r.D ?? 0)) },
  common: { anyCommon: finite.filter((r) => (r.common?.length ?? 0) > 0).length, of: finite.length },
  protection: { someInfinite: finite.filter((r) => (r.protectionInfinite ?? 0) > 0).length, minimalOneAtQ: finite.filter((r) => r.minimal?.[0]?.status === "optimal" && r.minimal[0].size === 1).length, minimalBudget: finite.filter((r) => r.minimal?.some((x) => x.status === "budget")).length },
  V5: {
    acrossSizes: { pools: sizeStable.length, sameQ: sizeStable.filter((x) => x.sameQ).length, meanJaccard: sizeStable.reduce((a, x) => a + x.j, 0) / Math.max(1, sizeStable.length) },
    overTime: { pools: timeStable.length, sameQ: timeStable.filter((x) => x.sameQ).length, meanJaccard: timeStable.reduce((a, x) => a + x.j, 0) / Math.max(1, timeStable.length) },
  },
};
fs.writeFileSync(out, JSON.stringify({ summary, results }, null, 1));
console.log(JSON.stringify(summary, null, 1));
