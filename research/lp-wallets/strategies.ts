/**
 * LP wallets, part 4: position shapes, program-owned owners, limit orders, and churn between KLED / SOL's two
 * baseline reads (2026-12-03 16:46 and 2026-12-04 00:52, ~8 h apart).
 *
 *   npx tsx research/lp-wallets/wallets.ts       (first; writes out/wallets.json)
 *   npx tsx research/lp-wallets/strategies.ts    (writes out/strategies.json, prints a summary)
 *
 * Shapes are of the deposited tokens per bin (shares, with bins above the active bin divided by their price; see shapeOf in wallets.ts): flat (coefficient of
 * variation < 0.15), peaked (middle third > 1.2 × each outer third), edges (both outer thirds > 1.2 × middle),
 * ramp-up / ramp-down (rising / falling with bin id). They resemble Meteora's Spot, Curve and Bid-Ask deposit
 * shapes, but the deposit tool used is not recorded on chain here; this is a reading of the share vector.
 */
import fs from "node:fs";
import { loadSnapshotFile } from "../../src/history.js";

const J = (f: string) => JSON.parse(fs.readFileSync(f, "utf8"));
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
type Read = { pool: string; name: string; fetchedAt: string; activeId: number; positions: Array<{ address: string; owner: string; width: number; binsWithShares: number; side: string; shape: string; towardPrice: boolean | null; distToActive: number | null; operatorIsDefault: boolean; feeOwnerIsDefault: boolean; locked: boolean; base: number; quote: number }>; owners: Array<{ owner: string; M: number; programOwned: boolean; positions: number; limitOrders: number; sides: string[]; saleCapacity: number; saleQuoteValue: number; valueQuote: number; inWitness: boolean }> };
const W = J("research/lp-wallets/out/wallets.json") as { reads: Read[] };
const latest = new Map<string, Read>();
for (const r of W.reads) if (!latest.has(r.pool) || latest.get(r.pool)!.fetchedAt < r.fetchedAt) latest.set(r.pool, r);
const reads = [...latest.values()];
const allPos = reads.flatMap((r) => r.positions.map((p) => ({ ...p, pool: r.name })));
const count = <T,>(xs: T[], f: (x: T) => string) => xs.reduce((m, x) => { const k = f(x); m[k] = (m[k] ?? 0) + 1; return m; }, {} as Record<string, number>);
const bucket = (w: number) => (w === 1 ? "1" : w <= 10 ? "2–10" : w <= 68 ? "11–68" : w <= 70 ? "69–70" : w <= 200 ? "71–200" : "201+");

// 1. shape and width over every position (latest read per pool)
const widths = count(allPos, (p) => bucket(p.width));
const sides = count(allPos, (p) => p.side);
const shapes = count(allPos, (p) => p.shape);
const fields = { operatorSet: allPos.filter((p) => !p.operatorIsDefault).length, feeOwnerSet: allPos.filter((p) => !p.feeOwnerIsDefault).length, locked: allPos.filter((p) => p.locked).length };
const perPool = reads.map((r) => ({ name: r.name, positions: r.positions.length, owners: r.owners.length, widths: count(r.positions, (p) => bucket(p.width)), sides: count(r.positions, (p) => p.side), shapes: count(r.positions, (p) => p.shape) }));

// 2. what M = 0 owners hold: why they do not matter for a sale
const zero = reads.flatMap((r) => r.owners.filter((o) => o.M === 0).map((o) => ({ pool: r.name, owner: o.owner, sides: o.sides.join("+") || "limit-order only", saleCapacity: o.saleCapacity, valueQuote: o.valueQuote })));
const zeroWhy = count(zero, (z) => (z.saleCapacity === 0 ? `no sale-side liquidity (${z.sides})` : `sale-side liquidity all priced below τ (${z.sides})`));
const zeroValue = zero.reduce((a, z) => a + z.valueQuote, 0);
const totValue = reads.reduce((a, r) => a + r.owners.reduce((b, o) => b + o.valueQuote, 0), 0);

// 3. multi-position owners (ladders) and program-owned owners
const ladders = reads.flatMap((r) => r.owners.filter((o) => o.positions >= 5).map((o) => ({ pool: r.name, owner: o.owner, positions: o.positions, M: o.M, sides: o.sides, widths: r.positions.filter((p) => p.owner === o.owner).map((p) => p.width) })));
const pdas = reads.flatMap((r) => r.owners.filter((o) => o.programOwned).map((o) => ({ pool: r.name, owner: o.owner, positions: o.positions, limitOrders: o.limitOrders, M: o.M, inWitness: o.inWitness })));
const limitOrders = reads.flatMap((r) => r.owners.filter((o) => o.limitOrders > 0).map((o) => ({ pool: r.name, owner: o.owner, limitOrders: o.limitOrders, positions: o.positions, M: o.M })));
const pdaIn = new Map<string, string[]>();
for (const p of pdas) pdaIn.set(p.owner, [...(pdaIn.get(p.owner) ?? []), p.pool]);

// 4. KLED / SOL churn between its two baseline reads, position by position
const files = fs.readdirSync("baselines/Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv").filter((f) => f.endsWith(".json.gz")).sort();
const [A, B] = files.map((f) => loadSnapshotFile(`baselines/Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv/${f}`));
const kr = W.reads.filter((r) => r.pool === A.pool).sort((x, y) => x.fetchedAt.localeCompare(y.fetchedAt));
const posA = new Map(A.positions.map((p) => [p.address, p])), posB = new Map(B.positions.map((p) => [p.address, p]));
const sig = (p: { lowerBinId: number; shares: bigint[] }) => `${p.lowerBinId}:${p.shares.join(",")}`;
const owners = [...new Set([...A.positions, ...B.positions].map((p) => p.owner))];
const churn = owners.map((o) => {
  const a = A.positions.filter((p) => p.owner === o), b = B.positions.filter((p) => p.owner === o);
  const opened = b.filter((p) => !posA.has(p.address)).length, closed = a.filter((p) => !posB.has(p.address)).length;
  const changed = b.filter((p) => posA.has(p.address) && sig(posA.get(p.address)!) !== sig(p)).length;
  const Ma = kr[0].owners.find((x) => x.owner === o)?.M ?? 0, Mb = kr[1].owners.find((x) => x.owner === o)?.M ?? 0;
  return { owner: o, before: a.length, after: b.length, opened, closed, changed, Ma, Mb, active: opened + closed + changed > 0 };
}).sort((x, y) => (y.opened + y.closed + y.changed) - (x.opened + x.closed + x.changed));
const active = churn.filter((c) => c.active);
const irrelevantActive = active.filter((c) => c.Ma < 0.005 && c.Mb < 0.005);
const kledChurn = {
  from: A.fetchedAt, to: B.fetchedAt, activeBefore: A.activeId, activeAfter: B.activeId,
  positionsBefore: A.positions.length, positionsAfter: B.positions.length,
  opened: churn.reduce((s, c) => s + c.opened, 0), closed: churn.reduce((s, c) => s + c.closed, 0), changedInPlace: churn.reduce((s, c) => s + c.changed, 0),
  ownersActive: active.length, ownersActiveIrrelevant: irrelevantActive.length, owners: churn.length,
  activeOwners: active,
};

const out = { generatedAt: new Date().toISOString(), positions: allPos.length, widths, sides, shapes, fields, perPool, zeroWhy, zeroCount: zero.length, zeroValueShare: zeroValue / totValue, ladders, pdas, limitOrders, kledChurn };
fs.writeFileSync("research/lp-wallets/out/strategies.json", JSON.stringify(out, null, 1));

console.log(`positions ${allPos.length} in ${reads.length} pools (latest read each)`);
console.log("width", widths, "\nside", sides, "\nshape", shapes, "\nfields", fields);
console.log("shape towardPrice for ramps on one side:", count(allPos.filter((p) => p.towardPrice !== null), (p) => (p.towardPrice ? "more near price" : "more far from price")));
for (const p of perPool) console.log(`  ${p.name.padEnd(15)} ${JSON.stringify(p.widths)} ${JSON.stringify(p.sides)} ${JSON.stringify(p.shapes)}`);
console.log(`M = 0 owners: ${zero.length}; ${(100 * zeroValue / totValue).toFixed(1)} % of owner value`, zeroWhy);
console.log(`ladders (≥5 positions): ${ladders.map((l) => `${l.pool} ${short(l.owner)} ${l.positions}p M=${(100 * l.M).toFixed(1)}% widths ${[...new Set(l.widths)].slice(0, 6).join("/")}`).join("; ")}`);
console.log(`program-owned owners: ${pdas.length} rows, ${pdaIn.size} addresses: ${[...pdaIn].map(([o, ps]) => `${short(o)} [${ps.join(", ")}]`).join("; ")}`);
for (const p of pdas) console.log(`   ${p.pool} ${short(p.owner)} pos=${p.positions} lo=${p.limitOrders} M=${(100 * p.M).toFixed(2)}%${p.inWitness ? " witness" : ""}`);
console.log(`limit-order owners: ${limitOrders.map((l) => `${l.pool} ${short(l.owner)} lo=${l.limitOrders} pos=${l.positions} M=${(100 * l.M).toFixed(2)}%`).join("; ")}`);
console.log(`KLED churn ${kledChurn.from.slice(0, 16)} → ${kledChurn.to.slice(0, 16)}: active ${kledChurn.activeBefore}→${kledChurn.activeAfter}; positions ${kledChurn.positionsBefore}→${kledChurn.positionsAfter}; opened ${kledChurn.opened} closed ${kledChurn.closed} changed in place ${kledChurn.changedInPlace}; owners active ${kledChurn.ownersActive}/${kledChurn.owners}, of which M < 0.5 % at both reads ${kledChurn.ownersActiveIrrelevant}`);
for (const c of active.slice(0, 20)) console.log(`   ${short(c.owner)} ${c.before}→${c.after} +${c.opened} −${c.closed} ~${c.changed} M ${(100 * c.Ma).toFixed(1)}%→${(100 * c.Mb).toFixed(1)}%`);
