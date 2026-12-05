/**
 * Real matched-market comparisons from the collector panel: pairs of Meteora DLMM pools
 * with near-identical CoinGecko reserve AND near-identical executable depth now, whose
 * Exit Quorum for the same USD sale differs a lot. A pair counts only if the difference
 * holds in every collector cycle where both pools were read (not one lucky snapshot).
 *
 *   npx tsx scripts/matched-markets.ts [--size 2000] [--eps 0.05] [--tol 0.15] [--cycle <ISO time>]
 *                                      [--retrieved-until <ISO time>] [--dir data/collector] [--out <base>]
 * Writes reports/matched-markets.{json,md}; with --cycle (as of an earlier collector cycle, later
 * cycles ignored) it writes reports/matched-markets-<cycle>.{json,md} instead, unless --out names the
 * base path. To rebuild a published file, pass its latestCycle as --cycle (and --out to compare).
 * Rows are deduplicated per pool and cycle (newest schema, then latest timestamp); the pairing logic is
 * scripts/lib/matched-markets.ts.
 */
import fs from "node:fs";
import path from "node:path";
import { matchedMarkets, type MatchedRow } from "./lib/matched-markets.js";

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const SIZE = Number(arg("size", "2000")), EPS = Number(arg("eps", "0.05")), TOL = Number(arg("tol", "0.15"));
const AS_OF = arg("cycle", "");
const RETRIEVED_UNTIL = arg("retrieved-until", "");
const dir = arg("dir", "data/collector");
const all: MatchedRow[] = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().flatMap((f) =>
  fs.readFileSync(path.join(dir, f), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)));
const r = matchedMarkets(all, { sizeUsd: SIZE, eps: EPS, tol: TOL, asOf: AS_OF || null, retrievedUntil: RETRIEVED_UNTIL || null });
const { latest, pairs, inverted } = r;
const pools = { length: r.pools };
const base = arg("out", "") || (AS_OF ? `reports/matched-markets-${AS_OF.slice(0, 16).replace(":", "")}` : "reports/matched-markets");
const usd = (v: number) => `$${Math.round(v).toLocaleString("en-US")}`;
const fq = (q: number | null) => (q === null ? "∞" : String(q));
fs.mkdirSync(path.dirname(base), { recursive: true });
fs.writeFileSync(`${base}.json`, JSON.stringify({ generatedAt: new Date().toISOString(), latestCycle: latest, sizeUsd: SIZE, eps: EPS, tol: TOL, pools: pools.length, pairs: pairs.slice(0, 50), inverted, source: { rawRows: r.rawRows, duplicatesDropped: r.duplicatesDropped, retrievedUntil: RETRIEVED_UNTIL || null } }, null, 2));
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
