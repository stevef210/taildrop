/**
 * LP wallets, part 2: wallets across pools, from the committed reports and part 1's output.
 *
 *   npx tsx research/lp-wallets/wallets.ts      (first; writes out/wallets.json)
 *   npx tsx research/lp-wallets/crosspool.ts    (writes out/crosspool.json, prints a summary)
 *
 * Inputs (all committed): reports/nexus-owners.json (every owner with M ≥ 1 % in some pool of 189, panel read of
 * 2026-12-03), reports/change-study.json (two panel reads ~29 min apart; per pool only the top changed owner),
 * reports/panel-latest.json (191 pools, collector cycle 2026-12-03 19:30; read, not regenerated), out/wallets.json.
 *
 * Limits: change-study.json keeps only one owner per pool; the baselines cover 9 pools.
 */
import fs from "node:fs";
import path from "node:path";

const J = (f: string) => JSON.parse(fs.readFileSync(f, "utf8"));
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
// the full owner index (scripts/nexus-index.ts); without it, the top 25 shared owners of reports/nexus.json
type NexusOwner = Array<{ owner: string; programOwned: boolean; poolsTouched: number; poolsAbove25: number; pools: Array<{ name: string; address: string; share: number; removedUsd: number }> }>[number];
const nexus = { top: (fs.existsSync("reports/nexus-owners.json") ? J("reports/nexus-owners.json").index : J("reports/nexus.json").top) as NexusOwner[] };
const cs = J("reports/change-study.json") as { summary: { minutes: unknown }; rows: Array<{ address: string; name: string; minutes: number; quorumBefore: number | null; quorumAfter: number | null; ownersChanged: number; ownerKinds: Record<string, number>; topOwner: { owner: string; change: string; effect1Usd: number } | null }> };
const panel = J("reports/panel-latest.json") as { cycle: string; pools: Array<{ pool: string; name: string; reserveUsd: number; depthUsd: number; q: number | null; hhi: number; controllers: number; largestLpQ?: number | null }> };
const W = J("research/lp-wallets/out/wallets.json") as { reads: Array<{ pool: string; name: string; fetchedAt: string; Q: number | null; owners: Array<{ owner: string; M: number; programOwned: boolean; saleQuoteValue: number; positions: number; inWitness: boolean }> }> };

// ---------- A. owners in two or more of the baseline pools (latest read of each pool) ----------
const latest = new Map<string, (typeof W.reads)[number]>();
for (const r of W.reads) if (!latest.has(r.pool) || latest.get(r.pool)!.fetchedAt < r.fetchedAt) latest.set(r.pool, r);
const inPools = new Map<string, Array<{ pool: string; name: string; M: number; positions: number; inWitness: boolean }>>();
for (const r of latest.values()) for (const o of r.owners) {
  if (!inPools.has(o.owner)) inPools.set(o.owner, []);
  inPools.get(o.owner)!.push({ pool: r.pool, name: r.name, M: o.M, positions: o.positions, inWitness: o.inWitness });
}
const baselineShared = [...inPools].filter(([, v]) => v.length >= 2).map(([owner, pools]) => ({ owner, pools: pools.sort((a, b) => b.M - a.M) }))
  .sort((a, b) => b.pools.length - a.pools.length || b.pools[0].M - a.pools[0].M);

// ---------- B. Nexus owners × change-study: do the shared owners show up as a pool's top change? ----------
const topByPool = new Map(cs.rows.filter((r) => r.topOwner).map((r) => [r.address, r]));
const nexusInChanges = nexus.top.map((o) => {
  const hits = o.pools.filter((p) => topByPool.get(p.address)?.topOwner?.owner === o.owner).map((p) => ({ name: p.name, share: p.share, change: topByPool.get(p.address)!.topOwner!.change, effect1Usd: topByPool.get(p.address)!.topOwner!.effect1Usd }));
  return { owner: o.owner, poolsTouched: o.poolsTouched, poolsAbove25: o.poolsAbove25, programOwned: o.programOwned, topChangeIn: hits };
});

// ---------- C. the same owner as the top change in two or more pools ----------
const byOwner = new Map<string, Array<{ name: string; address: string; change: string; effect1Usd: number; minutes: number }>>();
for (const r of cs.rows) if (r.topOwner) {
  if (!byOwner.has(r.topOwner.owner)) byOwner.set(r.topOwner.owner, []);
  byOwner.get(r.topOwner.owner)!.push({ name: r.name, address: r.address, change: r.topOwner.change, effect1Usd: r.topOwner.effect1Usd, minutes: r.minutes });
}
const nexusSet = new Map(nexus.top.map((o) => [o.owner, o]));
const repeatTop = [...byOwner].filter(([, v]) => v.length >= 2).map(([owner, pools]) => ({
  owner, pools, kinds: [...new Set(pools.map((p) => p.change))], inNexus: nexusSet.has(owner),
  sameDirection: pools.every((p) => ["added", "new"].includes(p.change)) || pools.every((p) => ["exited", "reduced"].includes(p.change)),
})).sort((a, b) => b.pools.length - a.pools.length);

// ---------- D. is the pool's critical owner (nexus ≥ 25 %) the one that changed? ----------
const critical = new Map<string, { owner: string; share: number }>();
for (const o of nexus.top) for (const p of o.pools) if (p.share >= 0.25 && (!critical.has(p.address) || critical.get(p.address)!.share < p.share)) critical.set(p.address, { owner: o.owner, share: p.share });
const critRows = [...critical].map(([pool, c]) => {
  const r = cs.rows.find((x) => x.address === pool);
  return { pool, name: r?.name ?? "?", critical: c.owner, share: c.share, rowFound: !!r, ownersChanged: r?.ownersChanged ?? null, top: r?.topOwner?.owner ?? null, topIsCritical: r?.topOwner?.owner === c.owner, change: r?.topOwner?.owner === c.owner ? r!.topOwner!.change : null, qBefore: r?.quorumBefore ?? null, qAfter: r?.quorumAfter ?? null };
});

// ---------- E. one-wallet pools ----------
const P = panel.pools;
const sole = P.filter((p) => p.controllers === 1).map((p) => ({ name: p.name, pool: p.pool, reserveUsd: p.reserveUsd, depthUsd: p.depthUsd, q: p.q }));
const nearSole = P.filter((p) => p.controllers > 1 && p.hhi >= 9000).map((p) => ({ name: p.name, pool: p.pool, controllers: p.controllers, hhi: p.hhi, q: p.q, reserveUsd: p.reserveUsd }));
const qDist: Record<string, number> = {};
for (const p of P) { const k = p.q === null ? "∞" : p.q >= 6 ? "6+" : String(p.q); qDist[k] = (qDist[k] ?? 0) + 1; }
const nexusSole = nexus.top.filter((o) => o.pools.filter((p) => p.share >= 0.99).length >= 2).map((o) => ({ owner: o.owner, programOwned: o.programOwned, pools: o.pools.filter((p) => p.share >= 0.99).map((p) => p.name) }));

// ---------- F. nexus breadth vs depth: many small stakes vs few large ones ----------
const breadth = nexus.top.filter((o) => o.poolsTouched >= 2).map((o) => ({ owner: o.owner, touched: o.poolsTouched, above25: o.poolsAbove25, median: o.pools.map((p) => p.share).sort((a, b) => a - b)[Math.floor(o.pools.length / 2)], quoteMix: [...new Set(o.pools.map((p) => p.name.split(" / ")[1]))] }));

// ---------- G. do the baselines reproduce Nexus? (earliest baseline read of each pool vs the panel read) ----------
const earliest = new Map<string, (typeof W.reads)[number]>();
for (const r of W.reads) if (!earliest.has(r.pool) || earliest.get(r.pool)!.fetchedAt > r.fetchedAt) earliest.set(r.pool, r);
const reproduce = nexus.top.flatMap((o) => o.pools.filter((p) => earliest.has(p.address)).map((p) => {
  const r = earliest.get(p.address)!, M = r.owners.find((x) => x.owner === o.owner)?.M ?? null;
  return { owner: o.owner, pool: p.name, at: r.fetchedAt, nexus: p.share, baseline: M, diff: M === null ? null : Math.abs(M - p.share) };
}));

const out = { generatedAt: new Date().toISOString(), reproduce, baselineShared, nexusInChanges, repeatTop, critRows, sole, nearSole, qDist, nexusSole, breadth, panelCycle: panel.cycle };
fs.writeFileSync("research/lp-wallets/out/crosspool.json", JSON.stringify(out, null, 1));

console.log(`G. Nexus entries in baseline pools: ${reproduce.length}; ${reproduce.map((x) => `${short(x.owner)} ${x.pool} ${x.at.slice(0, 16)} nexus ${(100 * x.nexus).toFixed(2)}% baseline ${x.baseline === null ? "absent" : (100 * x.baseline).toFixed(2) + "%"}`).join("; ")}`);
console.log(`A. owners in ≥2 of ${latest.size} baseline pools: ${baselineShared.length}`);
for (const o of baselineShared) console.log(`   ${short(o.owner)}: ${o.pools.map((p) => `${p.name} M=${(100 * p.M).toFixed(1)}%${p.inWitness ? "*" : ""}`).join(", ")}`);
console.log(`B. Nexus owners that are a pool's top change: ${nexusInChanges.filter((o) => o.topChangeIn.length).length}`);
for (const o of nexusInChanges.filter((o) => o.topChangeIn.length)) console.log(`   ${short(o.owner)} (${o.poolsTouched} pools): ${o.topChangeIn.map((h) => `${h.name} ${(100 * h.share).toFixed(0)}% ${h.change} $${h.effect1Usd}`).join(", ")}`);
console.log(`C. owners that are the top change in ≥2 pools: ${repeatTop.length}; same direction in all: ${repeatTop.filter((r) => r.sameDirection).length}; in Nexus: ${repeatTop.filter((r) => r.inNexus).length}`);
console.log(`D. pools with a Nexus owner ≥25 %: ${critRows.length}; in change study: ${critRows.filter((r) => r.rowFound).length}; with any owner change: ${critRows.filter((r) => (r.ownersChanged ?? 0) > 0).length}; critical owner is the top change: ${critRows.filter((r) => r.topIsCritical).length}`);
for (const r of critRows.filter((r) => r.topIsCritical)) console.log(`   ${r.name} ${short(r.critical)} ${(100 * r.share).toFixed(0)}% ${r.change} Q ${r.qBefore}→${r.qAfter}`);
console.log(`E. panel ${P.length} pools: one controller ${sole.length}; HHI ≥ 9000 with more: ${nearSole.length}; Q distribution ${JSON.stringify(qDist)}; nexus owners ≥99 % in ≥2 pools: ${nexusSole.map((o) => `${short(o.owner)} [${o.pools.join(", ")}]`).join("; ")}`);
for (const s of sole) console.log(`   sole: ${s.name} reserve $${Math.round(s.reserveUsd)} depth $${Math.round(s.depthUsd)} Q=${s.q}`);
