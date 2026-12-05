/**
 * Check scripts/lib/lp-flow.ts (the collector's lpFlow field) on the two full panel reads of 2026-12-03,
 * 29 minutes apart:
 *   - pools whose position shares did not change must write no flow (swap invariance);
 *   - W1 must reproduce the Python result against the exact Shapley LP part (Spearman 0.86, E4);
 *   - row size: JSON bytes the field adds per pool, with and without an anchor.
 *
 *   npx tsx research/quant/check-lp-flow.ts [studyDir]      (default C:/exit quorum/data/study)
 * Writes research/quant/out/check-lp-flow.json.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { flowBetween, lpFlowField, profileOf, type SnapLike } from "../../scripts/lib/lp-flow.js";

const dir = process.argv[2] ?? "C:/exit quorum/data/study";
const big = (v: any) => BigInt(v?.$big ?? v ?? 0);

type Read = { snap: SnapLike; shares: string; side: "sellX" | "sellY" };
async function load(stamp: string): Promise<Map<string, Read>> {
  const out = new Map<string, Read>();
  const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, stamp, "snapshots.jsonl"), "utf8"), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const s = JSON.parse(line).snapshot;
    if (!s?.bins) continue;
    const bins = new Map<number, any>();
    for (const [id, b] of s.bins.$map) bins.set(Number(id), { amountX: big(b.amountX), amountY: big(b.amountY), orderAmountX: big(b.orderAmountX), orderAmountY: big(b.orderAmountY) });
    const shares = JSON.stringify(s.positions.map((p: any) => [p.address, p.lowerBinId, p.shares.map((x: any) => x?.$big ?? x)]));
    out.set(s.pool, { snap: { binStep: s.binStep, activeId: s.activeId, tokenX: s.tokenX, tokenY: s.tokenY, bins }, shares, side: "sellX" });
  }
  return out;
}

const spearman = (a: number[], b: number[]) => {
  // average ranks for ties (many pools have an LP part of exactly 0)
  const rank = (v: number[]) => {
    const o = v.map((x, i) => [x, i] as const).sort((p, q) => p[0] - q[0]);
    const r = new Array<number>(v.length);
    for (let k = 0; k < o.length; ) { let j = k; while (j + 1 < o.length && o[j + 1][0] === o[k][0]) j++; for (let t = k; t <= j; t++) r[o[t][1]] = (k + j) / 2; k = j + 1; }
    return r;
  };
  const ra = rank(a), rb = rank(b), n = a.length, ma = (n - 1) / 2;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { num += (ra[i] - ma) * (rb[i] - ma); da += (ra[i] - ma) ** 2; db += (rb[i] - ma) ** 2; }
  return num / Math.sqrt(da * db);
};

const A = await load("2026-12-03-panel"), B = await load("2026-12-03-b");
const cs = new Map<string, any>((JSON.parse(fs.readFileSync("reports/change-study.json", "utf8")).rows as any[]).map((r) => [r.address, r]));
const noise: any[] = [];
let same = 0, sameWithFlow = 0, sameMaxRel = 0, changed = 0, changedWithFlow = 0;
const w1s: number[] = [], lps: number[] = [];
let bytesFlow = 0, bytesAnchor = 0, n = 0, binsWritten = 0;
for (const [pool, b] of B) {
  const a = A.get(pool);
  if (!a) continue;
  const pa = profileOf(a.snap), pb = profileOf(b.snap);
  const f = flowBetween(pa, pb, b.snap.activeId, "sellX");
  const rel = ((f.in ?? 0) + (f.out ?? 0)) / Math.max(pa.total, 1e-300);
  if (a.shares === b.shares) {
    same++; sameMaxRel = Math.max(sameMaxRel, rel);
    if (f.n > 0) {
      sameWithFlow++;
      const maxBinRel = Math.max(...f.dm.map((d) => Math.abs(d ?? 0))) / pa.total;
      noise.push({ pool: pool.slice(0, 4), bins: f.n, relInPlusOut: rel, maxBinRel, activeMoved: a.snap.activeId !== b.snap.activeId, binStep: b.snap.binStep, decX: (b.snap.tokenX as any).decimals, decY: (b.snap.tokenY as any).decimals });
    }
  }
  else { changed++; if (f.n > 0) changedWithFlow++; }
  const r = cs.get(pool);
  if (r && f.w1 !== null) { w1s.push(f.w1); lps.push(Math.abs(r.parts.lps[1]) / Math.max(r.before[0], 1e-9)); }
  const withFlow = lpFlowField(pb, { cycle: "2026-12-03T10:30:00.000Z", slot: 0, profile: pa }, { cycleId: "2026-12-03T11:00:00.000Z", activeId: b.snap.activeId, side: "sellX", yUsd: 1 });
  const withAnchor = lpFlowField(pb, { cycle: "2026-12-03T10:30:00.000Z", slot: 0, profile: pa }, { cycleId: "2026-12-03T12:00:00.000Z", activeId: b.snap.activeId, side: "sellX", yUsd: 1 });
  bytesFlow += JSON.stringify(withFlow).length; bytesAnchor += JSON.stringify(withAnchor).length; n++; binsWritten += f.n;
}
const res = {
  pools: n,
  noShareChange: { pools: same, withAnyFlowWritten: sameWithFlow, maxRelativeInPlusOut: sameMaxRel, detail: noise },
  shareChange: { pools: changed, withFlowWritten: changedWithFlow },
  spearman_W1_vs_abs_lps1_over_R0: spearman(w1s, lps), pairs: w1s.length,
  rowBytes: { flowOnlyMeanPerPool: Math.round(bytesFlow / n), anchorMeanPerPool: Math.round(bytesAnchor / n), flowCyclePanelKB: Math.round(bytesFlow / 1024), anchorCyclePanelKB: Math.round(bytesAnchor / 1024) },
  binsWrittenPerCycle: binsWritten,
};
fs.writeFileSync("research/quant/out/check-lp-flow.json", JSON.stringify(res, null, 1));
console.log(JSON.stringify(res, null, 1));
