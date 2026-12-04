/**
 * Panel study, part 2: how much protected (locked) liquidity would each pool need so a sale
 * survives any k LP withdrawals, and which LPs hold up many pools at once (Nexus).
 *
 * For every DLMM pool in the frozen collector panel (data/collector/panel.json):
 *  - one live snapshot (cached under data/study/<stamp>/ so reruns are offline and reproducible)
 *  - CoinGecko prices for USD conversion (one batched call, cached with the snapshots)
 *  - Architect (src/architect.ts) for sales $500 / $2,000 / $5,000, ε 2 / 5 / 10 %, k = 1, 2, 3:
 *    least capital, a uniform spread over the same band, and the capital relative to the quote
 *    liquidity already on the pool's sell side; every optimum is re-checked on the reinforced pool
 *  - Nexus: for every attributed controller (an owner address), the share of the pool's 5 %
 *    depth it removes alone, M = 1 − E({i}) / E(∅); owners that matter in several pools
 *
 *   npx tsx scripts/reinforcement-study.ts [--stamp <dir name>] [--limit N]
 *
 * Writes reports/reinforcement-study.{json,md} and reports/nexus.{json,md}.
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import type { PoolSummary } from "../src/data/coingecko.js";
import { buildMarket } from "../src/model/build.js";
import { capacityWithout, depth, totalCapacity } from "../src/engine/quorum.js";
import { designReinforcement } from "../src/architect.js";
import { loadPanel, loadStudy, defaultStamp } from "./snapshot-cache.js";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const STAMP = arg("stamp", defaultStamp());
const LIMIT = Number(arg("limit", "100000"));

const EPS = [0.02, 0.05, 0.1], SIZES = [500, 2000, 5000], KS = [1, 2, 3];
const NEXUS_EPS = 0.05;

const panel: PoolSummary[] = loadPanel(LIMIT);

const quant = (xs: number[], p: number) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]; };
const r4 = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : Number(x.toPrecision(4)));

interface Cell { eps: number; usd: number; k: number; status: string; costUsd: number | null; uniformUsd: number | null; singleUsd: number | null; ofSide: number | null; quorumBefore: number | null; quorumAfter: number | null; verified: boolean; bins: number }
interface PoolResult { address: string; name: string; at: number; sideUsd: number; soldUsd: number; controllers: number; cells: Cell[]; nexus: Array<{ owner: string; programOwned: boolean; share: number; removedUsd: number; valueUsd: number }> }

async function main() {
  const t0 = Date.now();
  const { cached, prices } = await loadStudy(STAMP, panel);
  const results: PoolResult[] = [];
  let skipped = 0;
  for (const p of panel) {
    const c = cached.get(p.address), g = prices.get(p.address);
    if (!c || !g) { skipped++; continue; }
    const snap = c.snap;
    const side = p.baseToken === snap.tokenY.mint ? "sellY" : "sellX";
    const b = buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec: c.at / 1000 });
    if (!b.market.prices.length) { skipped++; continue; }
    const quoteUsd = (b.quoteToken.mint === g.quoteToken ? g.quoteTokenPriceUsd : g.baseTokenPriceUsd) ?? 0;
    if (!(quoteUsd > 0)) { skipped++; continue; }
    const spot = b.spotPrice, soldUsd = spot * quoteUsd, sideUsd = b.coverage.quoteTotal * quoteUsd;
    const cells: Cell[] = [];
    for (const eps of EPS) {
      const tau = spot * (1 - eps);
      for (const usd of SIZES) {
        const d = designReinforcement(b, tau, usd / soldUsd, Math.max(...KS));
        for (const f of d.frontier) {
          const cost = f.quote === null ? null : f.quote * quoteUsd;
          cells.push({
            eps, usd, k: f.k, status: f.status, costUsd: cost,
            uniformUsd: f.uniformInBand ? f.uniformInBand.quote * quoteUsd : null,
            singleUsd: f.singleBin ? f.singleBin.quote * quoteUsd : null,
            ofSide: cost !== null && sideUsd > 0 ? cost / sideUsd : null,
            quorumBefore: f.quorumBefore, quorumAfter: f.quorumAfter, verified: f.verified, bins: f.allocation.length,
          });
        }
      }
    }
    // Nexus: depth each attributed controller removes alone, at ε = 5 %
    const tau = spot * (1 - NEXUS_EPS);
    const E0 = depth(totalCapacity(b.market), b.market.prices, tau);
    const nexus: PoolResult["nexus"] = [];
    if (E0 > 0) {
      b.market.controllers.forEach((ctl, i) => {
        const meta = b.controllers[i];
        if (!meta || meta.kind === "unattributed") return;
        const Ei = depth(capacityWithout(b.market, [i]), b.market.prices, tau);
        const share = 1 - Ei / E0;
        if (share < 0.01) return;
        nexus.push({ owner: ctl.id, programOwned: meta.programOwned, share: r4(share)!, removedUsd: r4((E0 - Ei) * soldUsd)!, valueUsd: r4(meta.quoteValue * quoteUsd)! });
      });
    }
    results.push({ address: p.address, name: p.name, at: c.at, sideUsd: r4(sideUsd)!, soldUsd, controllers: b.market.controllers.length, cells, nexus });
  }

  // ---------- reinforcement summary ----------
  const summary = EPS.flatMap((eps) => SIZES.flatMap((usd) => KS.map((k) => {
    const cs = results.map((r) => r.cells.find((c) => c.eps === eps && c.usd === usd && c.k === k)).filter(Boolean) as Cell[];
    const opt = cs.filter((c) => c.status === "optimal" && c.costUsd !== null);
    const prem = opt.filter((c) => c.uniformUsd !== null && c.costUsd! > 0).map((c) => c.uniformUsd! / c.costUsd! - 1);
    // TD-11: the strongest simple baseline is the cheapest SINGLE bin that meets the target, not an even spread
    const single = opt.filter((c) => c.singleUsd !== null && c.costUsd! > 0).map((c) => c.singleUsd! / c.costUsd! - 1);
    return {
      eps, usd, k, pools: cs.length,
      alreadyMet: cs.filter((c) => c.status === "already-met").length,
      needCapital: opt.length,
      infeasible: cs.filter((c) => c.status === "infeasible").length,
      other: cs.filter((c) => c.status === "iteration-limit").length,
      verified: opt.filter((c) => c.verified).length,
      costUsd: { p25: r4(quant(opt.map((c) => c.costUsd!), 0.25)), median: r4(quant(opt.map((c) => c.costUsd!), 0.5)), p75: r4(quant(opt.map((c) => c.costUsd!), 0.75)), p90: r4(quant(opt.map((c) => c.costUsd!), 0.9)) },
      costPerSaleDollar: r4(quant(opt.map((c) => c.costUsd! / usd), 0.5)),
      ofSideLiquidity: { median: r4(quant(opt.filter((c) => c.ofSide !== null).map((c) => c.ofSide!), 0.5)), p90: r4(quant(opt.filter((c) => c.ofSide !== null).map((c) => c.ofSide!), 0.9)) },
      uniformPremium: { median: r4(quant(prem, 0.5)), p90: r4(quant(prem, 0.9)), max: r4(quant(prem, 1)) },
      singleBinPremium: { cases: single.length, noSingleBin: opt.length - single.length, median: r4(quant(single, 0.5)), p90: r4(quant(single, 0.9)), max: r4(quant(single, 1)), within1pct: single.filter((x) => x <= 0.01).length },
      singleBinIsOptimal: opt.filter((c) => c.bins === 1).length,
      quorumAfterInfinite: opt.filter((c) => c.quorumAfter === null).length,
    };
  })));

  // pools that look alike by side liquidity but need very different capital (ε 5 %, $2,000, k = 1)
  const base = results.map((r) => ({ r, c: r.cells.find((c) => c.eps === 0.05 && c.usd === 2000 && c.k === 1)! })).filter((x) => x.c && x.c.status === "optimal" && x.c.costUsd !== null && x.r.sideUsd > 0);
  const pairs: Array<{ a: string; b: string; sideA: number; sideB: number; costA: number; costB: number; ratio: number }> = [];
  for (let i = 0; i < base.length; i++) for (let j = i + 1; j < base.length; j++) {
    const A = base[i], B = base[j];
    const s = Math.max(A.r.sideUsd, B.r.sideUsd) / Math.min(A.r.sideUsd, B.r.sideUsd);
    if (s > 1.25) continue;
    const [lo, hi] = A.c.costUsd! <= B.c.costUsd! ? [A, B] : [B, A];
    const ratio = hi.c.costUsd! / Math.max(1e-9, lo.c.costUsd!);
    if (ratio >= 3) pairs.push({ a: lo.r.name, b: hi.r.name, sideA: lo.r.sideUsd, sideB: hi.r.sideUsd, costA: r4(lo.c.costUsd)!, costB: r4(hi.c.costUsd)!, ratio: r4(ratio)! });
  }
  pairs.sort((x, y) => y.ratio - x.ratio);
  // alongside: pools already meeting k = 1 vs needing capital, by side liquidity
  const metSide = results.map((r) => ({ r, c: r.cells.find((c) => c.eps === 0.05 && c.usd === 2000 && c.k === 1) })).filter((x) => x.c);

  const out = {
    generatedAt: new Date().toISOString(), stamp: STAMP, pools: results.length, skipped,
    sales: SIZES, eps: EPS, ks: KS,
    summary,
    matchedPairs: { criteria: "side quote liquidity within 25 %, capital ratio ≥ 3 at ε 5 %, $2,000, k = 1", count: pairs.length, examples: pairs.slice(0, 12) },
    perPool: results.map((r) => ({ address: r.address, name: r.name, sideUsd: r.sideUsd, controllers: r.controllers, cells: r.cells.map((c) => ({ ...c, costUsd: r4(c.costUsd), uniformUsd: r4(c.uniformUsd), singleUsd: r4(c.singleUsd), ofSide: r4(c.ofSide) })) })),
    runtimeMs: Date.now() - t0,
  };
  fs.mkdirSync("reports", { recursive: true });
  fs.writeFileSync("reports/reinforcement-study.json", JSON.stringify(out, null, 1));

  // ---------- Nexus ----------
  const byOwner = new Map<string, { programOwned: boolean; pools: Array<{ name: string; address: string; share: number; removedUsd: number }> }>();
  for (const r of results) for (const n of r.nexus) {
    const e = byOwner.get(n.owner) ?? { programOwned: n.programOwned, pools: [] };
    e.pools.push({ name: r.name, address: r.address, share: n.share, removedUsd: n.removedUsd });
    byOwner.set(n.owner, e);
  }
  const owners = [...byOwner.entries()].map(([owner, e]) => ({
    owner, programOwned: e.programOwned,
    poolsTouched: e.pools.length,
    poolsAbove25: e.pools.filter((p) => p.share >= 0.25).length,
    poolsAbove50: e.pools.filter((p) => p.share >= 0.5).length,
    removedUsd: r4(e.pools.reduce((s, p) => s + p.removedUsd, 0)),
    pools: e.pools.sort((a, b) => b.share - a.share),
  })).sort((a, b) => b.poolsAbove25 - a.poolsAbove25 || b.removedUsd! - a.removedUsd!);
  const shared = owners.filter((o) => o.poolsTouched >= 2);
  const poolsDependingOnShared = new Set(shared.flatMap((o) => o.pools.filter((p) => p.share >= 0.25).map((p) => p.address)));
  const nexus = {
    generatedAt: out.generatedAt, stamp: STAMP, eps: NEXUS_EPS, pools: results.length,
    owners: owners.length, sharedOwners: shared.length,
    sharedOwnersAbove25In2Plus: shared.filter((o) => o.poolsAbove25 >= 2).length,
    poolsWithAShared25PctOwner: poolsDependingOnShared.size,
    top: shared.slice(0, 25),
  };
  fs.writeFileSync("reports/nexus.json", JSON.stringify(nexus, null, 1));

  // ---------- markdown ----------
  const usd = (x: number | null | undefined) => (x === null || x === undefined ? "—" : x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(1)}K` : `$${x.toFixed(0)}`);
  const pc = (x: number | null | undefined, d = 0) => (x === null || x === undefined ? "—" : `${(x * 100).toFixed(d)}%`);
  const ts = new Date(Math.min(...results.map((r) => r.at))).toISOString().slice(0, 16).replace("T", " ");
  const md: string[] = [];
  md.push("# Reinforcement study: protected liquidity needed across the collector panel", "");
  md.push(`${results.length} Meteora DLMM pools from the frozen collector panel, one live snapshot each (from ${ts} UTC; cached under \`data/study/${STAMP}/\`). For every pool, sale size, tolerance ε and k, TailDrop Architect finds the least locked quote liquidity, placed in bins within the tolerance, so that the sale still fits within ε after **any** k LP withdrawals. Each optimum is re-checked by recomputing the exact worst case on the reinforced pool. Baselines: the cheapest single bin that meets the same target on its own (the strongest simple rule), and an even spread over the same band.`, "");
  md.push("Reproduce: `npx tsx scripts/reinforcement-study.ts --stamp " + STAMP + "`", "");
  md.push("## Capital to survive any k withdrawals", "");
  md.push("| ε | sale | k | already holds | needs capital | median capital | p90 | median ÷ side liquidity | best single bin costs more (median / p90; none suffices) | uniform spread costs more (median / p90) | re-checked |");
  md.push("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const s of summary) md.push(`| ${pc(s.eps)} | ${usd(s.usd)} | ${s.k} | ${s.alreadyMet} | ${s.needCapital}${s.infeasible ? ` (+${s.infeasible} impossible in band)` : ""} | ${usd(s.costUsd.median)} | ${usd(s.costUsd.p90)} | ${pc(s.ofSideLiquidity.median, 1)} | ${s.singleBinPremium.median === null ? "—" : `+${pc(s.singleBinPremium.median)} / +${pc(s.singleBinPremium.p90)}`}${s.singleBinPremium.noSingleBin ? `; ${s.singleBinPremium.noSingleBin}` : ""} | ${s.uniformPremium.median === null ? "—" : `+${pc(s.uniformPremium.median)} / +${pc(s.uniformPremium.p90)}`} | ${s.verified}/${s.needCapital} |`);
  md.push("");
  const h = summary.find((s) => s.eps === 0.05 && s.usd === 2000 && s.k === 1)!;
  const h3 = summary.find((s) => s.eps === 0.05 && s.usd === 2000 && s.k === 3)!;
  md.push("## Reading it", "");
  md.push(`- For a $2,000 sale within 5 %, ${h.alreadyMet} of ${h.pools} pools already survive any single withdrawal; ${h.needCapital} need protected liquidity, median ${usd(h.costUsd.median)} (${pc(h.ofSideLiquidity.median, 1)} of the quote liquidity already on that side). Surviving any 3 withdrawals: ${h3.alreadyMet} already hold, the rest need a median ${usd(h3.costUsd.median)}.`);
  md.push(`- Against the strongest simple rule, the cheapest single bin that meets the target alone: it costs a median ${pc(h.singleBinPremium.median)} more than the optimum (p90 ${pc(h.singleBinPremium.p90)}), is within 1 % of it in ${h.singleBinPremium.within1pct} of ${h.singleBinPremium.cases} cases, and no single bin suffices in ${h.singleBinPremium.noSingleBin}. The optimum itself is one bin in ${h.singleBinIsOptimal} of ${h.needCapital} cases. So most of Architect's value here is the guarantee and the certificate, not a large saving over a good simple rule.`);
  md.push(`- Spreading the same protection evenly across the band costs a median ${pc(h.uniformPremium.median)} more (p90 ${pc(h.uniformPremium.p90)}) than the optimal bins.`);
  for (const eps of EPS) {
    const inf = Math.max(...summary.filter((x) => x.eps === eps).map((x) => x.infeasible));
    if (inf) md.push(`- At ε ${pc(eps)}, ${inf} pools cannot be helped by liquidity within the tolerance at all: the all-in cost of their best bin (pool fee, plus the transfer fee on Token-2022 tokens) already exceeds ${pc(eps)}. Shown as "impossible in band"; a wider tolerance or a lower-fee pool is the only fix.`);
  }
  md.push(`- Pool size is a poor guide: ${pairs.length} pairs of pools whose sell-side liquidity is within 25 % of each other need at least 3× different capital for the same guarantee.`);
  md.push("");
  if (pairs.length) {
    md.push("### Pools that look alike but need very different capital (ε 5 %, $2,000, k = 1)", "");
    md.push("| pool | side liquidity | capital | pool | side liquidity | capital | ratio |", "|---|---|---|---|---|---|---|");
    for (const x of pairs.slice(0, 10)) md.push(`| ${x.a} | ${usd(x.sideA)} | ${usd(x.costA)} | ${x.b} | ${usd(x.sideB)} | ${usd(x.costB)} | ${x.ratio.toFixed(1)}× |`);
    md.push("");
  }
  md.push("## Assumptions", "");
  md.push("- Added liquidity is locked through the sale; existing positions, prices and fees are those of the snapshot; no re-entry or arbitrage during the sale.");
  md.push("- Only bins whose net price is within the tolerance are used, so every added unit sells at an acceptable price.");
  md.push("- Withdrawals are by existing owners (address partition). The added liquidity's owner is not a withdrawing controller.");
  md.push("- USD conversion uses CoinGecko's quote-token price from the same run.");
  md.push("- Capital is the quote liquidity placed in bins. Not included: deploying it (position and bin-array rent, a few SOL-cents to a few dollars, mostly refundable), the lock itself (a locked position, or a vault the seller trusts), the opportunity cost of locking, and impermanent loss while it sits in the pool. Architect sizes the liquidity; it does not price those.");
  fs.writeFileSync("reports/reinforcement-study.md", md.join("\n") + "\n");

  const nm: string[] = [];
  nm.push("# Nexus: owners whose liquidity holds up several pools", "");
  nm.push(`Same ${results.length} pools and snapshots as the reinforcement study. For each owner address with attributed liquidity, the share of a pool's ${pc(NEXUS_EPS)} depth it removes by withdrawing alone: M = 1 − E({i}) / E(∅). An owner address with a large M in many pools is a potential common point of failure: if one party can withdraw that address's liquidity, one decision moves many exits at once. Whether it can is not established here: a shared address may be a program vault or strategy account acting for many depositors, and its withdrawal rules are not read.`, "");
  nm.push(`- ${nexus.owners} owners remove at least 1 % of some pool's depth; ${nexus.sharedOwners} do so in two or more pools.`);
  nm.push(`- ${nexus.sharedOwnersAbove25In2Plus} owners each remove ≥ 25 % of the depth in two or more pools; ${nexus.poolsWithAShared25PctOwner} pools depend on such a shared owner for ≥ 25 % of their depth.`);
  const sole = shared.filter((o) => o.pools.filter((p) => p.share >= 0.99).length >= 2);
  if (sole.length) nm.push(`- ${sole.length} owner${sole.length === 1 ? " holds" : "s hold"} essentially all of the in-tolerance depth (≥ 99 %) in two or more pools at once, e.g. \`${sole[0].owner.slice(0, 4)}…${sole[0].owner.slice(-4)}\`: ${sole[0].pools.filter((p) => p.share >= 0.99).map((p) => p.name).join(", ")}. For those pools one address holds the whole exit, and it is the same address (who can withdraw from it is not established).`);
  nm.push("", "| owner | program-owned | pools touched | pools ≥ 25 % | pools ≥ 50 % | depth removed (sum) | largest shares |", "|---|---|---|---|---|---|---|");
  for (const o of nexus.top.slice(0, 20)) nm.push(`| \`${o.owner.slice(0, 4)}…${o.owner.slice(-4)}\` | ${o.programOwned ? "yes" : "no"} | ${o.poolsTouched} | ${o.poolsAbove25} | ${o.poolsAbove50} | ${usd(o.removedUsd)} | ${o.pools.slice(0, 3).map((p) => `${p.name} ${pc(p.share)}`).join(", ")} |`);
  nm.push("", "Full addresses are in reports/nexus.json. Program-owned addresses are likely vaults or strategies acting for many depositors. Whether one decision can withdraw all of their liquidity depends on the program's rules, which this study does not read; withdrawal authority is not established for any address here, program-owned or not.");
  fs.writeFileSync("reports/nexus.md", nm.join("\n") + "\n");

  console.log(`pools ${results.length} (skipped ${skipped}); ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  console.log(md.slice(5, 16).join("\n"));
  console.log(nm.slice(3, 5).join("\n"));
}

main().catch((e) => { console.error(e); process.exit(1); });
