/**
 * LP wallets, part 1: every position and every owner in the committed full snapshots (baselines/<pool>/*.json.gz),
 * with what each owner contributes to a sale of the pool's base token.
 *
 *   npx tsx research/lp-wallets/wallets.ts            (writes research/lp-wallets/out/wallets.json, prints a summary)
 *
 * Inputs: baselines/ only (9 pools, 10 reads; KLED / SOL is read twice). Nothing from data/collector.
 *
 * Per position: range width, bins with liquidity, side against the active bin (bid = quote only, ask = base only,
 * straddle), shape of the deposited liquidity (shares per bin are liquidity units, so a flat vector is an even
 * spread), operator / fee owner / lock fields, value now.
 * Per owner and read: positions, sale-side capacity, in-band capacity (bins priced at or above τ), the share of the
 * pool's 5 % depth it removes alone (M = 1 − E({i}) / E(∅), the Nexus definition), whether it is in the engine's
 * worst coalition at Q, and whether the address is off the ed25519 curve (owned by a program, i.e. a PDA).
 *
 * Sale: sell the base token (token X in all nine pools), 5 % all-in tolerance at pool spot, address-level owners,
 * unattributed liquidity fixed. Size: the recorded example's size where the pool has one (BTC / SOL, KLED / SOL,
 * OPENAI / USDC, wNEAR / USDC), else $2,000 at the base token's USD price in reports/change-study.json.
 */
import fs from "node:fs";
import path from "node:path";
import { PublicKey } from "@solana/web3.js";
import { loadSnapshotFile } from "../../src/history.js";
import { buildMarket } from "../../src/model/build.js";
import { thresholdFor } from "../../src/analysis.js";
import { capacityWithout, depth, dualCurve, quorumFromCurve, totalCapacity, atOrAboveTau } from "../../src/engine/quorum.js";
import type { PoolSnapshot, RawPosition } from "../../src/data/meteora.js";

const OUT = path.resolve("research/lp-wallets/out/wallets.json");
const EPS = 0.05, SALE_USD = 2000;
const QUOTES = new Set(["So11111111111111111111111111111111111111112", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"]);

const names: Record<string, string> = {};
const soldUsd: Record<string, number> = {};
for (const r of JSON.parse(fs.readFileSync("reports/change-study.json", "utf8")).rows as Array<{ address: string; name: string; soldUsd: number }>) { names[r.address] = r.name; soldUsd[r.address] = r.soldUsd; }
// recorded examples: their sale size (base units) per pool, to reproduce their Q
const exampleSize: Record<string, { size: number; dir: string }> = {};
for (const d of fs.readdirSync("examples")) {
  const c = JSON.parse(fs.readFileSync(path.join("examples", d, "changes.json"), "utf8"));
  exampleSize[c.pool] = { size: c.size, dir: d };
}

export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const offCurve = (a: string) => { try { return !PublicKey.isOnCurve(new PublicKey(a).toBytes()); } catch { return false; } };
const DEFAULT_KEY = "11111111111111111111111111111111";

/**
 * Shares are liquidity units L = P·x + y (quote terms). Above the active bin a bin holds only base token, so the
 * token deposited there is L / P; dividing by the bin's price (relative to the active bin) turns an even token
 * deposit into a flat vector. At and below the active bin L is the quote amount and is used as is.
 */
function shapeOf(shares: bigint[], lowerBinId: number, activeId: number, binStep: number): { shape: string; cv: number } {
  const v = shares.map((s, i) => { const id = lowerBinId + i; return id > activeId ? Number(s) / (1 + binStep / 10_000) ** (id - activeId) : Number(s); });
  const nz = v.filter((x) => x > 0);
  if (nz.length === 0) return { shape: "empty", cv: 0 };
  if (nz.length === 1) return { shape: "single-bin", cv: 0 };
  // only the bins that hold shares, in bin order (a gap means part of the range is empty)
  const first = v.findIndex((x) => x > 0), last = v.length - 1 - [...v].reverse().findIndex((x) => x > 0);
  const w = v.slice(first, last + 1);
  const mean = w.reduce((a, b) => a + b, 0) / w.length;
  const cv = Math.sqrt(w.reduce((a, b) => a + (b - mean) ** 2, 0) / w.length) / mean;
  if (cv < 0.15) return { shape: "flat", cv };
  // mass in the middle third vs the outer thirds, and left vs right
  const n = w.length, t = Math.max(1, Math.floor(n / 3));
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const left = sum(w.slice(0, t)) / t, right = sum(w.slice(n - t)) / t, mid = sum(w.slice(t, n - t)) / Math.max(1, n - 2 * t);
  if (mid > 1.2 * Math.max(left, right)) return { shape: "peaked", cv };
  if (Math.min(left, right) > 1.2 * mid) return { shape: "edges", cv };
  return { shape: left > right ? "ramp-down" : "ramp-up", cv };
}

function positionRow(s: PoolSnapshot, p: RawPosition) {
  const bins = p.shares.map((sh, i) => ({ id: p.lowerBinId + i, sh })).filter((b) => b.sh > 0n);
  const ids = bins.map((b) => b.id);
  const side = !ids.length ? "empty" : Math.max(...ids) < s.activeId ? "bid" : Math.min(...ids) > s.activeId ? "ask" : "straddle";
  let x = 0, y = 0;
  for (const b of bins) {
    const bin = s.bins.get(b.id);
    if (!bin || bin.liquiditySupply === 0n) continue;
    const f = Number(b.sh) / Number(bin.liquiditySupply);
    x += f * Number(bin.amountX) / 10 ** s.tokenX.decimals;
    y += f * Number(bin.amountY) / 10 ** s.tokenY.decimals;
  }
  const { shape, cv } = shapeOf(p.shares, p.lowerBinId, s.activeId, s.binStep);
  // ask/bid positions: is the larger end of the range nearer the active bin or farther from it?
  const nearEnd = side === "ask" ? "low" : side === "bid" ? "high" : null;
  const towardPrice = nearEnd === null ? null : shape === "ramp-down" ? nearEnd === "low" : shape === "ramp-up" ? nearEnd === "high" : null;
  return {
    address: p.address, owner: p.owner, width: p.upperBinId - p.lowerBinId + 1, binsWithShares: bins.length,
    lower: p.lowerBinId, upper: p.upperBinId, distToActive: !ids.length ? null : side === "ask" ? Math.min(...ids) - s.activeId : side === "bid" ? s.activeId - Math.max(...ids) : 0,
    side, shape, cv: Number(cv.toFixed(3)), towardPrice,
    operatorIsDefault: p.operator === DEFAULT_KEY || p.operator === p.owner, feeOwnerIsDefault: p.feeOwner === DEFAULT_KEY || p.feeOwner === p.owner,
    locked: p.lockReleasePoint > s.currentPoint, base: x, quote: y,
  };
}

export function analyse(file: string) {
  const s = loadSnapshotFile(file);
  const pool = s.pool;
  const sellX = QUOTES.has(s.tokenY.mint);
  if (!sellX) throw new Error(`${pool}: base token is not token X`);
  const built = buildMarket(s, { side: "sellX", partition: "address", unknown: "fixed", nowSec: Date.parse(s.fetchedAt) / 1000 });
  const tau = thresholdFor(built, { eps: EPS });
  const m = built.market;
  const T = totalCapacity(m);
  const E0 = depth(T, m.prices, tau);
  const ex = exampleSize[pool];
  const q = ex ? ex.size : soldUsd[pool] > 0 ? SALE_USD / soldUsd[pool] : NaN;
  const dual = dualCurve(m, tau);
  const Q = Number.isFinite(q) ? quorumFromCurve(dual.worstDepth, q) : null;
  const witness = new Set(Q !== null && Q > 0 ? dual.coalitions[Q].map((i) => m.controllers[i].id) : []);
  const ctl = new Map(built.controllers.map((c) => [c.id, c]));
  const positions = s.positions.map((p) => positionRow(s, p));
  const owners = [...new Set([...s.positions.map((p) => p.owner), ...s.limitOrders.map((l) => l.owner)])].map((o) => {
    const idx = m.controllers.findIndex((c) => c.id === o);
    let M = 0, inBand = 0;
    if (idx >= 0) {
      if (E0 > 0) M = 1 - depth(capacityWithout(m, [idx]), m.prices, tau) / E0;
      const a = m.controllers[idx].alloc;
      for (let t = 0; t < a.bins.length; t++) if (atOrAboveTau(m.prices[a.bins[t]], tau)) inBand += a.caps[t];
    }
    const mine = positions.filter((p) => p.owner === o);
    const meta = ctl.get(o);
    return {
      owner: o, programOwned: offCurve(o), positions: mine.length, limitOrders: s.limitOrders.filter((l) => l.owner === o).length,
      sides: [...new Set(mine.map((p) => p.side))].sort(), shapes: [...new Set(mine.map((p) => p.shape))].sort(),
      maxWidth: mine.length ? Math.max(...mine.map((p) => p.width)) : 0,
      valueQuote: mine.reduce((a, p) => a + p.quote + p.base * built.spotPrice, 0),
      saleCapacity: meta?.capacity ?? 0, saleQuoteValue: meta?.quoteValue ?? 0, inBandCapacity: inBand,
      M: Number(M.toFixed(6)), inWitness: witness.has(o),
    };
  }).sort((a, b) => b.M - a.M || b.saleQuoteValue - a.saleQuoteValue);
  return {
    pool, name: names[pool] ?? pool.slice(0, 6), file: path.basename(file), fetchedAt: s.fetchedAt, activeId: s.activeId, binStep: s.binStep,
    spot: built.spotPrice, tau, q, qSource: ex ? `examples/${ex.dir}` : "change-study soldUsd", E0, Q, worstDepth: Array.from(dual.worstDepth.slice(0, 12)),
    positions, owners,
  };
}

export function allReads() {
  const out: ReturnType<typeof analyse>[] = [];
  for (const d of fs.readdirSync("baselines").sort()) for (const f of fs.readdirSync(path.join("baselines", d)).filter((f) => f.endsWith(".json.gz")).sort()) out.push(analyse(path.join("baselines", d, f)));
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve("research/lp-wallets/wallets.ts")) {
  const reads = allReads();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ generatedAt: new Date().toISOString(), eps: EPS, reads }, null, 1));
  const pct = (x: number) => `${(100 * x).toFixed(0)}%`;
  for (const r of reads) {
    const o = r.owners, matter = o.filter((x) => x.M >= 0.01);
    const sides = (k: string) => r.positions.filter((p) => p.side === k).length;
    console.log(`${r.name.padEnd(15)} ${r.fetchedAt.slice(0, 16)} Q=${r.Q} pos=${r.positions.length} owners=${o.length} M≥1%=${matter.length} M=0:${o.filter((x) => x.M === 0).length} pda=${o.filter((x) => x.programOwned).length} bid/ask/str=${sides("bid")}/${sides("ask")}/${sides("straddle")} top=${o.slice(0, 3).map((x) => `${short(x.owner)} ${pct(x.M)}`).join(", ")}`);
  }
}
