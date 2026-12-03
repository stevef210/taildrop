/**
 * Method study over the collector panel: how often, and by how much, do simpler methods give
 * a different answer than the exact worst case for the same pool, snapshot, sale and tolerance?
 *
 * Methods compared, all on the same bin market:
 *  - largest-LP stress test: remove the k LPs with the largest side liquidity (typical dashboards)
 *  - greedy: repeatedly remove the LP whose exit lowers depth most (a heuristic, no guarantee)
 *  - exact: R_k from the dual, the worst coalition of size k
 *
 * Measures, per (ε, sale size):
 *  - false reassurance at k: the simpler method leaves ≥ the sale after k exits while the exact
 *    worst k leave less, i.e. it says "safe" where a failing coalition exists
 *  - quorum overstatement: the simpler method's Exit Quorum exceeds the exact one
 *  - depth overstatement G_k = (method − exact) / exact
 *
 * k ≤ 2 uses every collector row (schemas 1–3); k up to 10 and greedy need schema 3 rows.
 *
 *   npx tsx scripts/panel-study.ts [--dir data/collector] [--cycle latest|all]
 */
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const DIR = path.resolve(arg("dir", "data/collector"));
const relTol = 1e-9;

type Row = { schema: number; cycle: string; pool: string; name: string; chain?: { soldUsd: number | null; hhi: number; top1: number | null }; eps?: Array<{ eps: number; Rk: number[]; naive1: number; naive2: number; naiveK?: number[]; greedyK?: number[]; q: Array<{ usd: number; Q: number | null }> }>; error?: string };

const rawRows: Row[] = [];
for (const f of fs.readdirSync(DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort()) {
  for (const line of fs.readFileSync(path.join(DIR, f), "utf8").split("\n")) {
    if (!line.trim()) continue;
    const r = JSON.parse(line) as Row;
    if (!r.error && r.eps && r.chain?.soldUsd) rawRows.push(r);
  }
}
// One observation per pool x cycle (TD-05). Two early cycles were collected twice during a collector
// restart; counting both copies inflated the panel to more snapshots than pools x cycles. Keep the
// row with the newest schema, then the latest timestamp.
const byKey = new Map<string, Row & { ts?: string }>();
for (const r of rawRows as Array<Row & { ts?: string }>) {
  const k = `${r.pool}|${r.cycle}`, prev = byKey.get(k);
  if (!prev || r.schema > prev.schema || (r.schema === prev.schema && (r.ts ?? "") > (prev.ts ?? ""))) byKey.set(k, r);
}
const rows: Row[] = [...byKey.values()];
const duplicatesDropped = rawRows.length - rows.length;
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

/** k ≤ 2 over every row (all schemas): largest-LP test vs exact. */
function earlyStudy(src: Row[]) {
  return EPS.flatMap((eps) => SIZES.map((usd) => {
    let n = 0; const fr = [0, 0, 0], fails = [0, 0, 0]; const pools = new Set<string>(); const frPools = new Set<string>();
    for (const r of src) {
      const e = r.eps!.find((x) => x.eps === eps); if (!e) continue;
      const q = usd / r.chain!.soldUsd!; const tol = q * relTol;
      n++; pools.add(r.pool);
      for (const k of [1, 2]) {
        const ex = e.Rk[k], nv = k === 1 ? e.naive1 : e.naive2;
        if (ex === undefined || ex === null || nv === null || nv === undefined) continue;
        if (ex < q - tol) { fails[k]++; if (nv >= q - tol) { fr[k]++; frPools.add(r.pool); } }
      }
    }
    // rate = conditional miss rate (of snapshots the worst k CAN break, the share the largest-LP test
    // calls safe); unconditionalRate = the same misses over every snapshot
    const kk = (k: 1 | 2) => ({ breakable: fails[k], falseReassurance: fr[k], rate: fails[k] ? r4(fr[k] / fails[k]) : null, unconditionalRate: n ? r4(fr[k] / n) : null });
    return { eps, usd, snapshots: n, pools: pools.size, k1: kk(1), k2: kk(2), poolsWithFalseReassurance: frPools.size };
  }));
}

/** Full curves (schema 3): Exit Quorum and depth by method. */
function fullStudy(src: Row[]) {
  return EPS.flatMap((eps) => SIZES.map((usd) => {
    let eligible = 0, naiveOver = 0, greedyOver = 0, greedyAgree = 0, naiveAgree = 0;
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
      examples: examples.slice(0, 5).map((x) => ({ ...x, naiveAtQUsd: r4(x.naiveAtQUsd), exactAtQUsd: r4(x.exactAtQUsd) })),
    };
  }));
}

const early = earlyStudy(rows);
const fullAll = fullStudy(full);
const fullLatest = latestFull ? fullStudy(full.filter((r) => r.cycle === latestFull)) : [];
const out = {
  generatedAt: new Date().toISOString(),
  source: { dir: path.relative(process.cwd(), DIR), rawRows: rawRows.length, duplicatesDropped, snapshots: rows.length, pools: new Set(rows.map((r) => r.pool)).size, cycles: cycles.length, firstCycle: cycles[0], lastCycle: cycles.at(-1), fullCurveSnapshots: full.length, fullCurveCycles: fullCycles.length, latestFullCycle: latestFull },
  early, fullAll, fullLatest,
};
fs.mkdirSync("reports", { recursive: true });
fs.writeFileSync("reports/panel-study.json", JSON.stringify(out, null, 2));

const pc = (x: number | null) => (x === null ? "—" : `${(x * 100).toFixed(1)}%`);
const md: string[] = [];
md.push("# Method study: largest-LP stress test and greedy vs the exact worst case", "");
md.push(`Generated ${out.generatedAt}. Source: the collector panel (${rows.length} snapshots = one per pool and cycle, ${out.source.pools} pools, ${cycles.length} cycles from ${cycles[0]} to ${cycles.at(-1)}; ${duplicatesDropped} duplicate rows from a collector restart dropped). Every comparison is on the same pool, snapshot, sale and tolerance; only the method that picks the withdrawing LPs differs.`, "");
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
md.push("Conditional: of the snapshots where the exact worst k exits break the sale, the share where the largest-LP test says it survives. Unconditional: the same misses as a share of every snapshot. Snapshots of one pool are not independent (a pool appears once per cycle), so read the pool counts alongside the rates.", "");
md.push("| ε | Sale | Snapshots | Breakable by 1 | Largest-LP says safe (conditional / unconditional) | Breakable by 2 | Largest-LP says safe (conditional / unconditional) | Pools ever affected |", "|---|---|---|---|---|---|---|---|");
for (const s of early) md.push(`| ${s.eps * 100}% | $${s.usd.toLocaleString("en-US")} | ${s.snapshots} | ${s.k1.breakable} | ${s.k1.falseReassurance} (${pc(s.k1.rate)} / ${pc(s.k1.unconditionalRate)}) | ${s.k2.breakable} | ${s.k2.falseReassurance} (${pc(s.k2.rate)} / ${pc(s.k2.unconditionalRate)}) | ${s.poolsWithFalseReassurance} / ${s.pools} |`);
md.push("", "Scope: the panel is 191 Meteora DLMM pools discovered on CoinGecko by 24 h volume (reserve $10K–$2M, majors excluded), frozen at first start; results describe that panel, not every Solana market. Exact = the static bin model's worst case (model exact, SDK-verified per analysis elsewhere). Greedy and largest-LP use the same model, so the gaps are differences between methods, not model error.");
fs.writeFileSync("reports/panel-study.md", md.join("\n") + "\n");
console.log(md.join("\n"));
