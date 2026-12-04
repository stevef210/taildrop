/**
 * LP wallets, part 3: "who this exit depends on, when they arrived, and what else they hold", for the four recorded
 * pools. A prototype of the join the product does not make: Exit Anatomy × Nexus × What changed × the baselines.
 *
 *   npx tsx research/lp-wallets/wallets.ts      (first; writes out/wallets.json)
 *   npx tsx research/lp-wallets/dossier.ts      (writes out/dossier.json, prints a summary; KLED's census takes ~10 s)
 *
 * Per recorded pool (examples/<dir>): the Exit Anatomy of the recorded certificate (src/anatomy.ts, the same input
 * /api/recorded/anatomy/:pool builds), the wallets common to every failing coalition at Q and the most frequent
 * participants; for each of them: M at the recorded read, M and presence at every committed baseline read of the
 * pool, the recorded What-changed entry (changes.json attribution.owners, top 8 only), Nexus (reports/nexus-owners.json),
 * change-study top-owner rows, and the other baseline pools the address holds.
 */
import fs from "node:fs";
import path from "node:path";
import { anatomyFromCertificate } from "../../src/anatomy.js";
import { capacityWithout, depth, totalCapacity, sparse, type Market } from "../../src/engine/quorum.js";

const J = (f: string) => JSON.parse(fs.readFileSync(f, "utf8"));
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const W = J("research/lp-wallets/out/wallets.json") as { reads: Array<{ pool: string; name: string; fetchedAt: string; activeId: number; Q: number | null; positions: Array<{ owner: string; width: number; side: string; shape: string; distToActive: number | null; lower: number; upper: number }>; owners: Array<{ owner: string; M: number; positions: number; saleCapacity: number; inWitness: boolean; programOwned: boolean; sides: string[] }> }> };
// the full owner index (scripts/nexus-index.ts); without it, the top 25 shared owners of reports/nexus.json
const nexus = { top: (fs.existsSync("reports/nexus-owners.json") ? J("reports/nexus-owners.json").index : J("reports/nexus.json").top) as Array<{ owner: string; poolsTouched: number; poolsAbove25: number; pools: Array<{ name: string; share: number }> }> };
const cs = J("reports/change-study.json") as { rows: Array<{ name: string; topOwner: { owner: string; change: string; effect1Usd: number } | null }> };

function marketOf(cert: { market: { prices: number[]; fixed: number[]; controllers: Array<{ id: string; bins: number[]; caps: number[] }> } }): Market {
  return {
    prices: Float64Array.from(cert.market.prices), fixed: Float64Array.from(cert.market.fixed),
    controllers: cert.market.controllers.map((c) => ({ id: c.id, alloc: sparse(c.bins.map((b, i) => [b, c.caps[i]] as [number, number])) })),
  };
}

const out: unknown[] = [];
for (const dir of fs.readdirSync("examples").sort()) {
  const cert = J(path.join("examples", dir, "certificate.json"));
  const ch = J(path.join("examples", dir, "changes.json"));
  const pool = cert.pool.address as string, name = cert.pool.name as string;
  const t0 = Date.now();
  const a = anatomyFromCertificate(cert, { maxMs: 120_000 });
  const ms = Date.now() - t0;
  const m = marketOf(cert), tau = cert.claim.tau as number;
  const E0 = depth(totalCapacity(m), m.prices, tau);
  const Mrec = new Map(m.controllers.map((c, i) => [c.id, E0 > 0 ? 1 - depth(capacityWithout(m, [i]), m.prices, tau) / E0 : 0]));
  const level = a.census?.levels.find((l) => l.k === a.quorum.Q) ?? null;
  const common = (level?.common ?? []).map((w) => w.id);
  const participants = (level?.participants ?? []).map((p) => ({ id: p.id, share: p.share }));
  const witness = (cert.claim.witness as Array<{ id: string }>).map((w) => w.id);
  const focus = [...new Set([...common, ...participants.slice(0, 8).map((p) => p.id), ...witness])];
  const reads = W.reads.filter((r) => r.pool === pool).sort((x, y) => x.fetchedAt.localeCompare(y.fetchedAt));
  const chOwners = new Map((ch.attribution?.owners ?? []).map((o: { owner: string }) => [o.owner, o]));
  const wallets = focus.map((id) => {
    const seen = reads.map((r) => { const o = r.owners.find((x) => x.owner === id); return { at: r.fetchedAt, present: !!o, M: o?.M ?? 0, positions: o?.positions ?? 0, sides: o?.sides ?? [] }; });
    const pos = reads.length ? reads[reads.length - 1].positions.filter((p) => p.owner === id) : [];
    const nx = nexus.top.find((o) => o.owner === id);
    const c = chOwners.get(id) as { change: string; capacityBefore: number; capacityAfter: number; effect: number[] } | undefined;
    const elsewhere = W.reads.filter((r) => r.pool !== pool).map((r) => ({ name: r.name, at: r.fetchedAt, o: r.owners.find((x) => x.owner === id) })).filter((x) => x.o).map((x) => ({ name: x.name, at: x.at, M: x.o!.M }));
    return {
      id, common: common.includes(id), participation: participants.find((p) => p.id === id)?.share ?? null, inWitness: witness.includes(id),
      Mrecorded: Mrec.get(id) ?? 0, baselineReads: seen,
      firstSeen: seen.find((s) => s.present)?.at ?? (Mrec.has(id) ? "recorded read only" : null),
      positionsAtLastBaseline: pos.map((p) => ({ width: p.width, side: p.side, shape: p.shape, dist: p.distToActive })),
      whatChanged: c ? { change: c.change, capacityBefore: c.capacityBefore, capacityAfter: c.capacityAfter, effect1: c.effect[1] ?? null } : null,
      nexus: nx ? { poolsTouched: nx.poolsTouched, poolsAbove25: nx.poolsAbove25, pools: nx.pools.map((p) => `${p.name} ${(100 * p.share).toFixed(1)}%`) } : null,
      changeStudyTop: cs.rows.filter((r) => r.topOwner?.owner === id).map((r) => `${r.name} ${r.topOwner!.change}`),
      otherBaselinePools: elsewhere,
    };
  });
  // every owner the recorded attribution lists, and whether it matters for the sale at the recorded read
  const changedMatter = (ch.attribution?.owners ?? []).map((o: { owner: string; change: string; effect: number[] }) => ({ owner: o.owner, change: o.change, Mrecorded: Mrec.get(o.owner) ?? 0, effect1: o.effect[1] ?? 0, common: common.includes(o.owner) }));
  out.push({
    dir, pool, name, recordedAt: cert.snapshotRead.fetchedAt, Q: a.quorum.Q, engineQ: a.quorum.engineQ, n: a.wallets, ms,
    failingAtQ: level?.failing ?? null, levelStatus: level?.status ?? null, common, participants, witness,
    from: ch.from, observed: ch.attribution?.observed ?? null, wallets, changedMatter,
  });
  console.log(`\n${name} (${dir}) recorded ${cert.snapshotRead.fetchedAt.slice(0, 16)} Q=${a.quorum.Q} n=${a.wallets} failing@Q=${level?.failing ?? "?"} (${level?.status}) ${ms} ms`);
  console.log(`  common: ${common.map(short).join(", ") || "—"}; witness: ${witness.map(short).join(", ")}`);
  for (const w of wallets) console.log(`  ${short(w.id)} ${w.common ? "C" : " "}${w.inWitness ? "W" : " "} part=${w.participation === null ? "—" : (100 * w.participation).toFixed(0) + "%"} Mrec=${(100 * w.Mrecorded).toFixed(1)}% reads=[${w.baselineReads.map((s) => (s.present ? `${(100 * s.M).toFixed(1)}%/${s.positions}p` : "absent")).join(" → ")}] first=${w.firstSeen?.slice(0, 16)} chg=${w.whatChanged?.change ?? "—"} nexus=${w.nexus ? w.nexus.poolsTouched + " pools" : "—"} csTop=[${w.changeStudyTop.join("; ")}] else=[${w.otherBaselinePools.map((e) => `${e.name} ${(100 * e.M).toFixed(1)}%`).join("; ")}] pos=${w.positionsAtLastBaseline.map((p) => `${p.side}/${p.width}/${p.shape}`).join(",")}`);
  console.log(`  What changed (top 8): ${changedMatter.map((c: { owner: string; change: string; Mrecorded: number; common: boolean }) => `${short(c.owner)} ${c.change} M=${(100 * c.Mrecorded).toFixed(1)}%${c.common ? " (common)" : ""}`).join("; ")}`);
}
fs.writeFileSync("research/lp-wallets/out/dossier.json", JSON.stringify({ generatedAt: new Date().toISOString(), pools: out }, (_, v) => (typeof v === "bigint" ? v.toString() : v), 1));
