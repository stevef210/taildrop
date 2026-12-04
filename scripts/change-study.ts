/**
 * Panel study, part 3: why worst-case depth and Exit Quorum move between two reads of the same pools.
 *
 * Exact part: two cached panel snapshot sets (data/study/<stampA>, data/study/<stampB>), every
 * DLMM pool in both, a $2,000 sale (priced at the later read) of the pool's base token at 5 %.
 * For each pool, src/attribution.ts splits the change in every R_k (k = 0…5) exactly into trades,
 * fees and LP actions (Shapley over 8 mixed states) and measures each changed LP alone.
 *
 * Pattern part: the collector keeps only derived numbers per cycle (curves, Q, pool value, price,
 * controller count), not full snapshots, so it cannot be attributed. Consecutive cycles of each
 * pool are classified with the same research patterns instead (src/attribution.ts PATTERNS).
 *
 *   npx tsx scripts/change-study.ts [--a 2026-12-03-panel] [--b 2026-12-03-b]
 *
 * Writes reports/change-study.{json,md}.
 */
import fs from "node:fs";
import type { PoolSummary } from "../src/data/coingecko.js";
import { buildMarket } from "../src/model/build.js";
import { attributeChange, changePatterns, PATTERNS, FACTORS, type Factor } from "../src/attribution.js";
import { loadPanel, loadStudy } from "./snapshot-cache.js";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const STAMP_A = arg("a", "2026-12-03-panel"), STAMP_B = arg("b", "2026-12-03-b");
const SALE_USD = 2000, EPS = 0.05, KMAX = 5;
const MOVE = 0.01; // a depth change below 1 % counts as no change

const r4 = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : Number(x.toPrecision(4)));
const quant = (xs: number[], p: number) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]; };
const pctS = (x: number | null) => (x === null ? "—" : `${(x * 100).toFixed(1)}%`);
const usdS = (x: number | null) => (x === null ? "—" : `${x < 0 ? "−" : ""}$${Math.abs(x) >= 1000 ? `${(Math.abs(x) / 1000).toFixed(1)}K` : Math.abs(x).toFixed(0)}`);
const qS = (q: number | null) => (q === null ? "∞" : String(q));
const label = (r: { name: string; address: string }) => `${r.name} \`${r.address.slice(0, 4)}\``;

interface PoolRow {
  address: string; name: string; minutes: number; soldUsd: number;
  quorumBefore: number | null; quorumAfter: number | null;
  /** USD, k = 0…5 */ before: number[]; after: number[]; parts: Record<Factor, number[]>;
  /** factors that alone (others as before) already give the new Q */ qAlone: Factor[];
  dominant0: Factor | null; dominant1: Factor | null;
  ownersChanged: number; ownerKinds: Record<string, number>; topOwner: { owner: string; change: string; effect1Usd: number } | null;
  patterns: string[]; maxResidual: number; ms: number;
}

function dominant(parts: Record<Factor, number[]>, k: number, delta: number, scale: number): Factor | null {
  if (Math.abs(delta) < MOVE * scale) return null;
  return [...FACTORS].sort((x, y) => Math.abs(parts[y][k]) - Math.abs(parts[x][k]))[0];
}

async function exactPart(panel: PoolSummary[]) {
  const A = await loadStudy(STAMP_A, panel, { offline: true, quiet: true });
  const B = await loadStudy(STAMP_B, panel, { offline: true, quiet: true });
  const rows: PoolRow[] = [];
  let skipped = 0;
  for (const p of panel) {
    const a = A.cached.get(p.address), b = B.cached.get(p.address), g = B.prices.get(p.address);
    if (!a || !b || !g) { skipped++; continue; }
    const side = p.baseToken === b.snap.tokenY.mint ? "sellY" : "sellX";
    const bm = buildMarket(b.snap, { side, partition: "address", unknown: "fixed", nowSec: Date.parse(b.snap.fetchedAt) / 1000 });
    if (!bm.market.prices.length) { skipped++; continue; }
    const quoteUsd = (bm.quoteToken.mint === g.quoteToken ? g.quoteTokenPriceUsd : g.baseTokenPriceUsd) ?? 0;
    if (!(quoteUsd > 0)) { skipped++; continue; }
    const soldUsd = bm.spotPrice * quoteUsd;
    const t0 = Date.now();
    let t;
    try { t = attributeChange(a.snap, b.snap, { side, eps: EPS, size: SALE_USD / soldUsd, kMax: KMAX, ownersMax: 5 }); }
    catch (e) { console.warn(`  ${p.name}: ${(e as Error).message}`); skipped++; continue; }
    const ms = Date.now() - t0;
    const u = (x: number) => x * soldUsd;
    const scale = Math.max(t.before.worstDepth[0], 1e-30);
    const maxResidual = Math.max(...t.delta.map((d, k) => Math.abs(FACTORS.reduce((s, f) => s + t.shapley[f][k], 0) - d) / scale));
    const kinds: Record<string, number> = {};
    for (const o of t.owners) kinds[o.change] = (kinds[o.change] ?? 0) + 1;
    const top = [...t.owners].sort((x, y) => Math.abs(y.effect[1]) - Math.abs(x.effect[1]))[0];
    rows.push({
      address: p.address, name: p.name, minutes: t.observed.minutes, soldUsd,
      quorumBefore: t.before.quorum, quorumAfter: t.after.quorum,
      before: t.before.worstDepth.map(u), after: t.after.worstDepth.map(u),
      parts: Object.fromEntries(FACTORS.map((f) => [f, t.shapley[f].map(u)])) as Record<Factor, number[]>,
      qAlone: t.before.quorum === t.after.quorum ? [] : FACTORS.filter((f) => t.quorumOnly[f] === t.after.quorum),
      dominant0: dominant(t.shapley, 0, t.delta[0], t.before.worstDepth[0]),
      dominant1: dominant(t.shapley, 1, t.delta[1], Math.max(t.before.worstDepth[1], 1e-30)),
      ownersChanged: t.observed.ownersChanged, ownerKinds: kinds,
      topOwner: top ? { owner: top.owner, change: top.change, effect1Usd: u(top.effect[1]) } : null,
      patterns: t.patterns.map((x) => x.key), maxResidual, ms,
    });
    if (process.stdout.isTTY) process.stdout.write(`\r  attributed ${rows.length}   `);
  }
  if (process.stdout.isTTY) process.stdout.write("\n");
  return { rows, skipped };
}

/** Consecutive collector cycles, classified with the same patterns (no attribution: derived numbers only). */
function collectorPart() {
  const files = fs.readdirSync("data/collector").filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
  const byPool = new Map<string, any[]>();
  for (const f of files) for (const line of fs.readFileSync(`data/collector/${f}`, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    if (!r.chain || r.error || !r.eps) continue;
    (byPool.get(r.pool) ?? byPool.set(r.pool, []).get(r.pool)!).push(r);
  }
  const counts: Record<string, number> = Object.fromEntries(PATTERNS.map((p) => [p.key, 0]));
  let pairs = 0, qMoves = 0, depthMoves = 0, tvlFlatDepthMoves = 0, tvlMoves = 0;
  const examples: Record<string, Array<{ name: string; from: string; to: string }>> = {};
  for (const rs of byPool.values()) {
    rs.sort((x, y) => Date.parse(x.ts) - Date.parse(y.ts));
    for (let i = 1; i < rs.length; i++) {
      const a = rs[i - 1], b = rs[i];
      if (a.chain.side !== b.chain.side) continue;
      const ea = a.eps.find((e: any) => e.eps === EPS), eb = b.eps.find((e: any) => e.eps === EPS);
      if (!ea || !eb) continue;
      const qa = ea.q.find((q: any) => q.usd === SALE_USD)?.Q ?? null, qb = eb.q.find((q: any) => q.usd === SALE_USD)?.Q ?? null;
      const tvl = (r: any) => (r.cg?.reserveUsd && r.cg?.quoteUsd ? r.cg.reserveUsd / r.cg.quoteUsd : null);
      const va = tvl(a), vb = tvl(b);
      if (va === null || vb === null || !(ea.Rk[0] > 0)) continue;
      const rel = (x: number, y: number) => (x > 0 ? y / x - 1 : 0);
      const c = {
        poolValue: rel(va, vb), depth0: rel(ea.Rk[0], eb.Rk[0]), depth1: rel(ea.Rk[1] ?? 0, eb.Rk[1] ?? 0), price: rel(a.chain.spot, b.chain.spot),
        quorumBefore: qa, quorumAfter: qb, controllersBefore: a.chain.controllers, controllersAfter: b.chain.controllers,
      };
      pairs++;
      if (qa !== qb) qMoves++;
      if (Math.abs(c.depth0) >= 0.05) depthMoves++;
      if (Math.abs(c.poolValue) >= 0.05) tvlMoves++;
      if (Math.abs(c.poolValue) < 0.01 && Math.abs(c.depth0) >= 0.05) tvlFlatDepthMoves++;
      for (const p of changePatterns(c)) {
        counts[p.key]++;
        const ex = (examples[p.key] ??= []);
        if (ex.length < 3 && !ex.some((e) => e.name === b.name)) ex.push({ name: b.name, from: a.cycle, to: b.cycle });
      }
    }
  }
  return { files, pools: byPool.size, pairs, qMoves, depthMoves, tvlMoves, tvlFlatDepthMoves, counts, examples };
}

async function main() {
  const t0 = Date.now();
  const panel = loadPanel();
  const { rows, skipped } = await exactPart(panel);
  const col = collectorPart();

  const n = rows.length;
  const moved0 = rows.filter((r) => r.dominant0 !== null), moved1 = rows.filter((r) => r.dominant1 !== null);
  const domCount = (rs: PoolRow[], key: "dominant0" | "dominant1") => Object.fromEntries(FACTORS.map((f) => [f, rs.filter((r) => r[key] === f).length]));
  const qChanged = rows.filter((r) => r.quorumBefore !== r.quorumAfter);
  const qUp = qChanged.filter((r) => (r.quorumAfter ?? Infinity) > (r.quorumBefore ?? Infinity)).length;
  const qAloneCount = Object.fromEntries(FACTORS.map((f) => [f, qChanged.filter((r) => r.qAlone.length === 1 && r.qAlone[0] === f).length]));
  const qSeveral = qChanged.filter((r) => r.qAlone.length > 1).length, qJoint = qChanged.filter((r) => r.qAlone.length === 0).length;
  const feeShare = rows.filter((r) => { const d = r.after[0] - r.before[0]; return Math.abs(d) >= MOVE * r.before[0] && Math.abs(r.parts.fees[0]) >= 0.25 * Math.abs(d); }).length;
  const lpOpposes = rows.filter((r) => { const d = r.after[1] - r.before[1]; return Math.abs(d) >= MOVE * r.before[1] && Math.sign(r.parts.lps[1]) === -Math.sign(r.parts.market[1]) && Math.abs(r.parts.lps[1]) > 0.2 * Math.abs(r.parts.market[1]) && r.parts.market[1] !== 0; }).length;
  const ownersAny = rows.filter((r) => r.ownersChanged > 0).length;
  const kinds: Record<string, number> = {};
  for (const r of rows) for (const [k, v] of Object.entries(r.ownerKinds)) kinds[k] = (kinds[k] ?? 0) + v;
  const patCount = Object.fromEntries(PATTERNS.map((p) => [p.key, rows.filter((r) => r.patterns.includes(p.key)).length]));
  const maxResidual = Math.max(...rows.map((r) => r.maxResidual));
  const minutes = rows.map((r) => r.minutes);
  const biggest = [...qChanged].sort((x, y) => Math.abs((y.quorumAfter ?? 99) - (y.quorumBefore ?? 99)) - Math.abs((x.quorumAfter ?? 99) - (x.quorumBefore ?? 99)));
  const byR1 = [...moved1].sort((x, y) => Math.abs(y.after[1] - y.before[1]) - Math.abs(x.after[1] - x.before[1]));

  const summary = {
    stamps: { a: STAMP_A, b: STAMP_B }, sale: { usd: SALE_USD, eps: EPS }, pools: n, skipped,
    minutes: { min: r4(Math.min(...minutes)), median: r4(quant(minutes, 0.5)), max: r4(Math.max(...minutes)) },
    moved: { depth0: moved0.length, depth1: moved1.length, threshold: MOVE },
    dominant: { depth0: domCount(moved0, "dominant0"), depth1: domCount(moved1, "dominant1") },
    quorum: { changed: qChanged.length, up: qUp, down: qChanged.length - qUp, aloneSufficient: qAloneCount, severalAlone: qSeveral, onlyJointly: qJoint },
    feesMatter: feeShare, lpsOffsetTrades: lpOpposes, poolsWithLpChanges: ownersAny, lpChangeKinds: kinds,
    patterns: patCount, maxShapleyResidual: maxResidual, msMedian: quant(rows.map((r) => r.ms), 0.5),
    collector: col,
  };
  fs.mkdirSync("reports", { recursive: true });
  fs.writeFileSync("reports/change-study.json", JSON.stringify({ summary, rows }, (_, v) => (typeof v === "number" ? r4(v) : v), 1));

  const L: string[] = [];
  L.push(`# Change study: which part of the pool state changed when Exit Quorum moved`, "");
  L.push(`Two full reads of the collector panel, \`${STAMP_A}\` and \`${STAMP_B}\`, ${summary.minutes.median} minutes apart per pool (${summary.minutes.min}–${summary.minutes.max}). ${n} DLMM pools in both (${skipped} skipped: missing, not DLMM, or no USD price). Sale: $${SALE_USD.toLocaleString()} of the base token at the later price, within ${EPS * 100}% of the pool price.`, "");
  L.push(`For each pool the change in every worst-case depth R_k (k = 0…${KMAX}) is split exactly into three components of the pool state: **market state** (active bin and each bin's token mix, share values conserved: what trades and price moves change), **fee state** (fee parameters and the decaying volatility state) and **LP allocation** (positions added, withdrawn or moved, limit orders, locks), as Shapley values over 8 mixed states. The split is an accounting identity between two observed states, not a causal attribution, and a fall in depth is not by itself an LP withdrawal: most moves here are in the market-state component. Largest residual |Σ parts − change| / R_0 over all pools and k: ${maxResidual.toExponential(1)}.`, "");
  L.push(`## What moved`, "");
  L.push(`| | Pools | Market state largest | Fee state largest | LP allocation largest |`, `|---|---:|---:|---:|---:|`);
  L.push(`| Depth with no withdrawals moved ≥ ${MOVE * 100}% | ${moved0.length} | ${summary.dominant.depth0.market} | ${summary.dominant.depth0.fees} | ${summary.dominant.depth0.lps} |`);
  L.push(`| Depth after the worst single exit moved ≥ ${MOVE * 100}% | ${moved1.length} | ${summary.dominant.depth1.market} | ${summary.dominant.depth1.fees} | ${summary.dominant.depth1.lps} |`, "");
  L.push(`- Exit Quorum changed in **${qChanged.length}** of ${n} pools (${qUp} up, ${qChanged.length - qUp} down). The new Q is reached by changing only the market state in ${qAloneCount.market}, only the fee state in ${qAloneCount.fees}, only the LP allocation in ${qAloneCount.lps}; by more than one factor alone in ${qSeveral}. In the other ${qJoint} no single factor alone gives the new Q: each moves it partway, or they only do it together.`);
  L.push(`- The fee-state component is at least a quarter of the change in ${feeShare} pools: the variable fee decays with time, so depth can move with no trade and no change in LP allocation.`);
  L.push(`- In ${lpOpposes} pools the LP-allocation component offsets at least a fifth of the market-state component in the worst-exit depth (consistent with, but not proof of, LPs re-centering after the price moved).`);
  L.push(`- ${ownersAny} pools had at least one LP change positions: ${Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} ${k}`).join(", ")} (top 5 per pool by capacity change).`);
  L.push(`- Patterns: ${PATTERNS.map((p) => `${p.key} ${patCount[p.key]}`).join(", ")}.`);
  L.push(`- Depth is counted in tokens sold for a fixed sale, as Exit Quorum is, so part of every price-related move is the price itself; it is in the market-state component.`, "");
  if (biggest.length) {
    L.push(`## Largest Exit Quorum moves`, "", `| Pool | Minutes | Q | R_1 before → after | Market state | Fee state | LP allocation | Alone gives new Q | Top LP change |`, `|---|---:|---|---|---:|---:|---:|---|---|`);
    for (const r of biggest.slice(0, 10)) L.push(`| ${label(r)} | ${r.minutes.toFixed(0)} | ${qS(r.quorumBefore)} → ${qS(r.quorumAfter)} | ${usdS(r.before[1])} → ${usdS(r.after[1])} | ${usdS(r.parts.market[1])} | ${usdS(r.parts.fees[1])} | ${usdS(r.parts.lps[1])} | ${r.qAlone.join(", ") || "none alone"} | ${r.topOwner ? `${r.topOwner.owner.slice(0, 4)}… ${r.topOwner.change} (${usdS(r.topOwner.effect1Usd)})` : "—"} |`);
    L.push("");
  }
  if (byR1.length) {
    L.push(`## Largest moves in depth after the worst single exit`, "", `| Pool | R_1 before → after | Market state | Fee state | LP allocation |`, `|---|---|---:|---:|---:|`);
    for (const r of byR1.slice(0, 10)) L.push(`| ${label(r)} | ${usdS(r.before[1])} → ${usdS(r.after[1])} (${pctS(r.before[1] > 0 ? r.after[1] / r.before[1] - 1 : null)}) | ${usdS(r.parts.market[1])} | ${usdS(r.parts.fees[1])} | ${usdS(r.parts.lps[1])} |`);
    L.push("");
  }
  L.push(`## Collector cycles: patterns only`, "");
  L.push(`The collector keeps derived numbers per cycle (depth curves, Q, pool value, price, controller count), not full snapshots, so its history cannot be attributed. Classified with the same rules instead: ${col.pairs} consecutive-cycle pairs over ${col.pools} pools from ${col.files.length} day file${col.files.length === 1 ? "" : "s"}.`, "");
  L.push(`- Q at $${SALE_USD.toLocaleString()} / ${EPS * 100}% moved in ${col.qMoves} pairs (${pctS(col.pairs ? col.qMoves / col.pairs : null)}); depth with no withdrawals moved ≥ 5% in ${col.depthMoves}; pool value moved ≥ 5% in ${col.tvlMoves}.`);
  L.push(`- Pool value within 1% while depth moved ≥ 5%: ${col.tvlFlatDepthMoves} pairs. Reported liquidity does not see these moves.`, "");
  L.push(`| Pattern | Pairs | Examples |`, `|---|---:|---|`);
  for (const p of PATTERNS) L.push(`| ${p.text} | ${col.counts[p.key]} | ${(col.examples[p.key] ?? []).map((e) => `${e.name} (${e.to.slice(5, 16).replace("T", " ")})`).join("; ") || "—"} |`);
  L.push("", `Static decomposition of two observed states. It says which component of the state changed, not why anyone traded or moved liquidity, and not that a depth change was a withdrawal. Generated by \`scripts/change-study.ts\` in ${((Date.now() - t0) / 1000).toFixed(0)} s.`);
  fs.writeFileSync("reports/change-study.md", L.join("\n") + "\n");
  console.log(L.slice(0, 20).join("\n"));
}

main().catch((e) => { console.error(e); process.exit(1); });
