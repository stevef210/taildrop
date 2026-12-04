/**
 * Real matched-market comparisons from the collector panel: pairs of Meteora DLMM pools
 * with near-identical CoinGecko reserve AND near-identical executable depth now, whose
 * Exit Quorum for the same USD sale differs a lot. A pair counts only if the difference
 * holds in every collector cycle where both pools were read (not one lucky snapshot).
 *
 *   npx tsx scripts/matched-markets.ts [--size 2000] [--eps 0.05] [--tol 0.15] [--cycle <ISO time>]
 * Writes reports/matched-markets.{json,md}; with --cycle (as of an earlier collector cycle, later
 * cycles ignored) it writes reports/matched-markets-<cycle>.{json,md} instead.
 */
import fs from "node:fs";
import path from "node:path";

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const SIZE = Number(arg("size", "2000")), EPS = Number(arg("eps", "0.05")), TOL = Number(arg("tol", "0.15"));
const AS_OF = arg("cycle", "");
const dir = "data/collector";
const rows = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).flatMap((f) =>
  fs.readFileSync(path.join(dir, f), "utf8").trim().split("\n").map((l) => JSON.parse(l))).filter((r) => r.chain && r.eps && (!AS_OF || r.cycle <= AS_OF));

type Obs = { cycle: string; reserve: number; depth: number; q: number | null; margin: number; hhi: number; top1: number; controllers: number; worst1: number; naive1: number };
const byPool = new Map<string, { name: string; obs: Map<string, Obs> }>();
for (const r of rows) {
  const e = r.eps.find((x: any) => Math.abs(x.eps - EPS) < 1e-9);
  const q = e?.q.find((x: any) => x.usd === SIZE);
  if (!e || !q || !r.cg?.reserveUsd) continue;
  const p = byPool.get(r.pool) ?? byPool.set(r.pool, { name: r.name, obs: new Map() }).get(r.pool)!;
  const unit = e.RkUsd[0] / Math.max(1e-12, e.Rk[0]);
  p.obs.set(r.cycle, {
    cycle: r.cycle, reserve: r.cg.reserveUsd, depth: e.RkUsd[0], q: q.Q, margin: q.margin, hhi: r.chain.hhi, top1: r.chain.top1,
    controllers: r.chain.controllers, worst1: e.RkUsd[1] ?? 0, naive1: e.naive1 * unit,
  });
}
const rank = (q: number | null) => (q === null ? 1e9 : q);
const close = (a: number, b: number) => Math.abs(a - b) / Math.max(a, b) <= TOL;
const latest = AS_OF || [...new Set(rows.map((r) => r.cycle))].sort().at(-1)!;
const base = AS_OF ? `reports/matched-markets-${AS_OF.slice(0, 16).replace(":", "")}` : "reports/matched-markets";
const pools = [...byPool.entries()].filter(([, p]) => p.obs.has(latest));
const pairs: any[] = [];
for (let i = 0; i < pools.length; i++) for (let j = i + 1; j < pools.length; j++) {
  const [a, A] = pools[i], [b, B] = pools[j];
  const la = A.obs.get(latest)!, lb = B.obs.get(latest)!;
  if (!close(la.reserve, lb.reserve) || !close(la.depth, lb.depth)) continue;
  if (la.depth < SIZE || lb.depth < SIZE) continue; // both can take the sale today
  const shared = [...A.obs.keys()].filter((c) => B.obs.has(c));
  const [lo, hi] = rank(la.q) <= rank(lb.q) ? [a, b] : [b, a];
  const L = byPool.get(lo)!, H = byPool.get(hi)!;
  // must hold in every shared cycle: the fragile pool stays strictly lower, by a factor of at least 3
  const holds = shared.every((c) => { const x = L.obs.get(c)!, y = H.obs.get(c)!; return rank(x.q) < rank(y.q) && rank(y.q) >= 3 * Math.max(1, rank(x.q)); });
  if (!holds || shared.length < 2) continue;
  const x = L.obs.get(latest)!, y = H.obs.get(latest)!;
  pairs.push({
    fragile: { pool: lo, name: L.name, ...x }, resilient: { pool: hi, name: H.name, ...y }, cycles: shared.length,
    ratio: rank(y.q) / Math.max(1, rank(x.q)), hhiGap: Math.abs(x.hhi - y.hhi),
  });
}
// most persuasive first: smallest HHI gap among large quorum gaps (not "just concentration"), then biggest gap
pairs.sort((p, q) => q.ratio - p.ratio || p.hhiGap - q.hhiGap);
const inverted = pairs.filter((p) => p.fragile.hhi <= p.resilient.hhi && p.fragile.top1 <= p.resilient.top1);
const usd = (v: number) => `$${Math.round(v).toLocaleString("en-US")}`;
const fq = (q: number | null) => (q === null ? "∞" : String(q));
fs.mkdirSync("reports", { recursive: true });
fs.writeFileSync(`${base}.json`, JSON.stringify({ generatedAt: new Date().toISOString(), latestCycle: latest, sizeUsd: SIZE, eps: EPS, tol: TOL, pools: pools.length, pairs: pairs.slice(0, 50), inverted }, null, 2));
const md = [
  "# Matched markets: same liquidity, different exits", "",
  `Collector panel (CoinGecko megafilter, Meteora DLMM), latest cycle ${latest}, ${pools.length} pools. Sale ${usd(SIZE)}, max average discount ${EPS * 100}%.`,
  `A pair qualifies when CoinGecko reserve and executable depth now are both within ${TOL * 100}%, both pools can take the sale today, and the fragile pool's Exit Quorum is at most a third of the other's **in every cycle where both were read**.`, "",
  `**${pairs.length} qualifying pairs.**`, "",
  "| Fragile pool | Q | Resilient pool | Q | Reserves | Depth now | After worst 1 exit | HHI | Cycles |",
  "|---|---|---|---|---|---|---|---|---|",
  ...pairs.slice(0, 15).map((p) => `| ${p.fragile.name} \`${p.fragile.pool.slice(0, 6)}\` | **${fq(p.fragile.q)}** | ${p.resilient.name} \`${p.resilient.pool.slice(0, 6)}\` | **${fq(p.resilient.q)}** | ${usd(p.fragile.reserve)} / ${usd(p.resilient.reserve)} | ${usd(p.fragile.depth)} / ${usd(p.resilient.depth)} | ${usd(p.fragile.worst1)} / ${usd(p.resilient.worst1)} | ${Math.round(p.fragile.hhi)} / ${Math.round(p.resilient.hhi)} | ${p.cycles} |`),
  "", "## Concentration points the wrong way", "",
  "Pairs where the fragile pool is *less* concentrated (lower HHI, lower top-LP share) than the resilient one, i.e. where a concentration screen would rank them backwards.", "",
  `**${inverted.length} of ${pairs.length} pairs.**`, "",
  ...(inverted.length ? [] : [`No pair shows a concentration reversal: in every pair the fragile pool is also the more concentrated one, so HHI and the top-LP share already order these pairs correctly. What the study shows is narrower: similar reserve and similar depth now do not imply similar resilience to withdrawals. It does not show that concentration fails to tell the pools apart.`, ""]),
  "| Fragile pool | Q | HHI | Top LP | Resilient pool | Q | HHI | Top LP | Reserves | Depth now |",
  "|---|---|---|---|---|---|---|---|---|---|",
  ...inverted.map((p) => `| ${p.fragile.name} \`${p.fragile.pool.slice(0, 6)}\` | **${fq(p.fragile.q)}** | ${Math.round(p.fragile.hhi)} | ${(p.fragile.top1 * 100).toFixed(0)}% | ${p.resilient.name} \`${p.resilient.pool.slice(0, 6)}\` | **${fq(p.resilient.q)}** | ${Math.round(p.resilient.hhi)} | ${(p.resilient.top1 * 100).toFixed(0)}% | ${usd(p.fragile.reserve)} / ${usd(p.resilient.reserve)} | ${usd(p.fragile.depth)} / ${usd(p.resilient.depth)} |`),
, "Q = ∞: no set of controllers can push depth below the sale. HHI on the 0–10,000 scale. Values from the latest cycle.", "",
];
fs.writeFileSync(`${base}.md`, md.join("\n"));
console.log(md.slice(4).join("\n"));
