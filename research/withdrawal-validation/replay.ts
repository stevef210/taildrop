/**
 * Withdrawal validation: does TailDrop's withdrawal model agree with what the pool shows after a real LP withdrawal?
 *
 *   npx tsx research/withdrawal-validation/replay.ts                          (committed reads + data/history if present)
 *   npx tsx research/withdrawal-validation/replay.ts --history "C:/exit quorum/data/history"
 *   npx tsx research/withdrawal-validation/replay.ts --committed-only        (baselines/ and examples/ only)
 *
 * Writes research/withdrawal-validation/out/results.json and out/summary.txt.
 *
 * Inputs (full reads only, every position and bin): baselines/<pool>/*.json.gz, examples/<dir>/certificate.json
 * (its embedded snapshot) and, when given or present, the server's kept history (<dir>/<pool>/*.json.gz). Reads with
 * the same slots are one read. Nothing from data/collector. No RPC.
 *
 * The model under test is the shipped one: a withdrawal removes the owner's whole controller from the market built
 * from read A (buildMarket, address-level owners, unattributed liquidity fixed), everything else held fixed. For each
 * owner whose shares only went down between consecutive reads A → B of one pool ("withdrawal-only"), the script walks
 * a telescoping chain of states from that prediction to the real read B, each step changing one thing:
 *
 *   S1  model       A's market with the owner's controller removed (engine: market.controllers minus one)
 *   S1r protocol    A's bins rebuilt from A's per-share reserves with the owner's positions gone (composeSnapshot)
 *   S2  own replay  as S1r, but the owner's positions as they are in B (partial withdrawals keep what is left)
 *   S3  LP replay   A's market and fee state, every owner as in B (composeSnapshot market a, fees a, LPs b)
 *   S4  + fees      B's fee parameters / volatility state and read time (market a, fees b, LPs b)
 *   B   real        the read itself (adds B's market: active bin and per-share reserves moved by swaps)
 *
 * so that model error B − S1 = (S1r − S1) + (S2 − S1r) + (S3 − S2) + (S4 − S3) + (B − S4) exactly, per metric:
 * engine-vs-protocol arithmetic, partial withdrawal, other owners, fee state, market. The ordering is one choice
 * (sequential, not Shapley). Metrics: sale-side executable depth at 2 / 5 / 10 % all-in tolerance (k = 0), proceeds of
 * the pool's scenario sale, and Exit Quorum Q at the scenario (5 %). τ follows each state's own active bin, as on the
 * pool page.
 *
 * Separately, a model-free protocol check per bin: where no swap can have touched a bin (outside the active bins of
 * both reads), its reserves should scale with its liquidity supply: R_B = R_A · S_B / S_A up to one raw unit per
 * owner that changed shares there (the program rounds withdrawals down, in the pool's favour).
 *
 * Owner classes come from src/attribution.ts attributeChange (exited / left-sale-side / reduced / …) and from the raw
 * share diff (exit = no positions left; partial = some left).
 */
import fs from "node:fs";
import path from "node:path";
import { loadSnapshotFile } from "../../src/history.js";
import { decodeSnapshot } from "../../src/fixture.js";
import type { PoolSnapshot, RawPosition, RawLimitOrder } from "../../src/data/meteora.js";
import { buildMarket, type BuiltMarket, type Side } from "../../src/model/build.js";
import { thresholdFor } from "../../src/analysis.js";
import { dualCurve, quorumFromCurve, totalCapacity, depth, proceeds, type Market } from "../../src/engine/quorum.js";
import { composeSnapshot, attributeChange, type OwnerChange } from "../../src/attribution.js";

// ---------- arguments ----------
const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(n);
const opt = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const COMMITTED_ONLY = flag("--committed-only");
const HISTORY = COMMITTED_ONLY ? null : (opt("--history") ?? process.env.HISTORY_DIR ?? "data/history");
const OUT_DIR = path.resolve(opt("--out") ?? "research/withdrawal-validation/out");
const EPS = [0.02, 0.05, 0.1] as const;
const EPS_Q = 0.05, SALE_USD = 2000;
const QUOTES = new Set(["So11111111111111111111111111111111111111112", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"]);
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

// ---------- reads ----------
interface Read { pool: string; at: string; slots: PoolSnapshot["slots"]; source: "baseline" | "history" | "example"; file: string; reported: any; load: () => PoolSnapshot }

function readsFromDir(base: string, source: "baseline" | "history"): Read[] {
  if (!fs.existsSync(base)) return [];
  const out: Read[] = [];
  for (const pool of fs.readdirSync(base)) {
    const d = path.join(base, pool);
    if (!fs.statSync(d).isDirectory()) continue;
    for (const f of fs.readdirSync(d).filter((x) => x.endsWith(".json.gz"))) {
      const metaFile = path.join(d, f.replace(/\.json\.gz$/, ".meta.json"));
      if (!fs.existsSync(metaFile)) continue;
      const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
      const file = path.join(d, f);
      out.push({ pool: meta.pool, at: meta.fetchedAt, slots: meta.slots, source, file, reported: meta.reported ?? null, load: () => loadSnapshotFile(file) });
    }
  }
  return out;
}

function readsFromExamples(): Read[] {
  const out: Read[] = [];
  if (!fs.existsSync("examples")) return out;
  for (const d of fs.readdirSync("examples")) {
    const file = path.join("examples", d, "certificate.json");
    if (!fs.existsSync(file)) continue;
    const c = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!c.snapshot?.snapshot?.positions) continue;
    out.push({ pool: c.pool?.address ?? c.snapshot.snapshot.pool, at: c.snapshotRead.fetchedAt, slots: c.snapshotRead.slots, source: "example", file, reported: null, load: () => decodeSnapshot(JSON.parse(fs.readFileSync(file, "utf8")).snapshot) });
  }
  return out;
}

const all = [...readsFromDir("baselines", "baseline"), ...readsFromExamples(), ...(HISTORY ? readsFromDir(HISTORY, "history") : [])];
const byPool = new Map<string, Read[]>();
for (const r of all) {
  const list = byPool.get(r.pool) ?? [];
  // the same read kept twice (a baseline that is also in history, an example certificate of a kept read)
  const dup = list.find((x) => x.slots.pair === r.slots.pair && x.slots.positions === r.slots.positions && x.slots.binArrays === r.slots.binArrays);
  if (dup) { if (dup.source === "history" && r.source !== "history") Object.assign(dup, { source: r.source, file: r.file, load: r.load }); continue; }
  list.push(r);
  byPool.set(r.pool, list);
}
for (const l of byPool.values()) l.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

// ---------- scenario per pool ----------
const exampleOf: Record<string, { size: number; sold: string; name: string }> = {};
if (fs.existsSync("examples")) for (const d of fs.readdirSync("examples")) {
  const m = path.join("examples", d, "manifest.json"), c = path.join("examples", d, "changes.json");
  if (!fs.existsSync(m) || !fs.existsSync(c)) continue;
  const man = JSON.parse(fs.readFileSync(m, "utf8")), ch = JSON.parse(fs.readFileSync(c, "utf8"));
  exampleOf[man.pool] = { size: ch.size, sold: man.soldMint, name: man.name };
}
const studyUsd: Record<string, { usd: number; name: string }> = {};
if (fs.existsSync("reports/change-study.json")) for (const r of JSON.parse(fs.readFileSync("reports/change-study.json", "utf8")).rows) studyUsd[r.address] = { usd: r.soldUsd, name: r.name };

interface Scenario { side: Side; soldMint: string; size: number; sizeSource: string; name: string }
function scenarioFor(pool: string, reads: Read[], first: PoolSnapshot): Scenario {
  const ex = exampleOf[pool];
  const rep = reads.map((r) => r.reported).find((x) => x && (x.baseTokenPriceUsd || x.quoteTokenPriceUsd));
  let sold = ex?.sold ?? rep?.baseToken;
  if (!sold || (sold !== first.tokenX.mint && sold !== first.tokenY.mint)) sold = QUOTES.has(first.tokenX.mint) && !QUOTES.has(first.tokenY.mint) ? first.tokenY.mint : first.tokenX.mint;
  const side: Side = sold === first.tokenX.mint ? "sellX" : "sellY";
  const name = ex?.name ?? studyUsd[pool]?.name ?? `${short(first.tokenX.mint)} / ${short(first.tokenY.mint)}`;
  if (ex) return { side, soldMint: sold, size: ex.size, sizeSource: "recorded example", name };
  const usd = rep ? (rep.baseToken === sold ? rep.baseTokenPriceUsd : rep.quoteToken === sold ? rep.quoteTokenPriceUsd : null) : null;
  if (usd) return { side, soldMint: sold, size: SALE_USD / usd, sizeSource: "$2,000 at CoinGecko price kept with the read", name };
  if (studyUsd[pool]?.usd) return { side, soldMint: sold, size: SALE_USD / studyUsd[pool].usd, sizeSource: "$2,000 at reports/change-study.json price", name };
  // no USD price on disk: half of the first read's 5 % depth (labelled synthetic)
  const b = buildMarket(first, { side, partition: "address", unknown: "fixed", nowSec: Date.parse(first.fetchedAt) / 1000 });
  const d5 = depth(totalCapacity(b.market), b.market.prices, thresholdFor(b, { eps: EPS_Q }));
  return { side, soldMint: sold, size: d5 * 0.5, sizeSource: "synthetic: half the first read's 5 % depth (no USD price on disk)", name };
}

// ---------- state evaluation ----------
interface Metrics { spot: number; d: number[]; proceeds: number | null; q: number | null; sideQuote: number }
const nowOf = (s: PoolSnapshot) => Date.parse(s.fetchedAt) / 1000;
const build = (s: PoolSnapshot, side: Side, nowSec: number) => buildMarket(s, { side, partition: "address", unknown: "fixed", nowSec });
function metricsOf(b: BuiltMarket, m: Market, size: number): Metrics {
  const cap = totalCapacity(m);
  const taus = EPS.map((eps) => thresholdFor(b, { eps }));
  const tauQ = thresholdFor(b, { eps: EPS_Q });
  const curve = m.prices.length ? dualCurve(m, tauQ).worstDepth : new Float64Array([0]);
  let sideQuote = 0;
  for (let j = 0; j < cap.length; j++) sideQuote += cap[j] * m.prices[j];
  return { spot: b.spotPrice, d: taus.map((t) => depth(cap, m.prices, t)), proceeds: proceeds(cap, m.prices, size), q: quorumFromCurve(curve, size), sideQuote };
}
const withoutControllers = (m: Market, ids: Set<string>): Market => ({ prices: m.prices, fixed: m.fixed, controllers: m.controllers.filter((c) => !ids.has(c.id)) });
const lpState = (A: PoolSnapshot, positions: RawPosition[], limitOrders: RawLimitOrder[]) => ({ ...A, positions, limitOrders });
/** A's market and fees with the given LP state (bins rebuilt from A's per-share reserves). */
const composeLps = (A: PoolSnapshot, L: PoolSnapshot) => composeSnapshot(A, L, { market: "a", fees: "a", lps: "b" });

// ---------- owner diff ----------
function ownerBins(s: PoolSnapshot) {
  const m = new Map<string, Map<number, bigint>>();
  for (const p of s.positions) {
    const o = m.get(p.owner) ?? new Map<number, bigint>();
    p.shares.forEach((sh, i) => { if (sh > 0n) o.set(p.lowerBinId + i, (o.get(p.lowerBinId + i) ?? 0n) + sh); });
    m.set(p.owner, o);
  }
  return m;
}

const rel = (x: number | null, ref: number | null) => (x === null || ref === null ? null : ref !== 0 ? (x - ref) / Math.abs(ref) : x === 0 ? 0 : Infinity);
const diff = (x: number | null, y: number | null) => (x === null || y === null ? null : x - y);

// ---------- per-bin protocol check ----------
/**
 * Every bin A holds, against B. With S = liquidity supply, x / y = reserves, P = (1 + binStep/10⁴)^binId (Y raw per X raw):
 *  - proportional: x_B = x_A·S_B/S_A and y_B likewise, within (owners that changed shares in the bin + 1) raw units.
 *    This is what LP deposits and withdrawals alone do (the program pays out ⌊s·x/S⌋, in the pool's favour).
 *  - lp-rounding: not proportional within that many raw units, but value per share is conserved (1e-6 relative, or a
 *    few raw units) and the token mix did not change: LP operations with more rounding than one unit each.
 *  - swap-like: value per share conserved and the token mix changed: a swap passed through the bin. (Swap fees are
 *    accounted per share outside x / y, so swaps conserve value per share; this is checked, not assumed.)
 *  - unexplained: neither.
 * Bins are also split by place: between (or at) the two reads' active bins, where swaps must have passed, or outside.
 * singleWithdrawal: outside bins where exactly one owner changed shares and it withdrew s; the program's own formula
 * predicts x_B = x_A − ⌊s·x_A/S_A⌋ exactly for one withdrawal (an owner may have sent several, each rounding once).
 */
interface BinStats { bins: number; proportional: number; lpRounding: number; swapLike: number; unexplained: number }
interface BinCheck {
  binsCompared: number; emptied: { bins: number; zero: number };
  outsideLpChanged: BinStats; outsideUnchangedSupply: BinStats; between: BinStats;
  swapLikeOutsideMaxDist: number;
  singleWithdrawal: { bins: number; exact: number; within1: number; withinFew: number; supplyMismatch: number; maxAbsRaw: string; overPositive: number; overNegative: number; misfitRel: number[] };
  unexplained: any[];
  /** relative change of value per share in each unexplained bin */
  unexplainedValueRel: number[];
}
const stats = (): BinStats => ({ bins: 0, proportional: 0, lpRounding: 0, swapLike: 0, unexplained: 0 });
const absB = (x: bigint) => (x < 0n ? -x : x);
function binCheck(A: PoolSnapshot, B: PoolSnapshot, binChanges: Map<number, bigint[]>): BinCheck {
  const lo = Math.min(A.activeId, B.activeId), hi = Math.max(A.activeId, B.activeId);
  const res: BinCheck = { binsCompared: 0, emptied: { bins: 0, zero: 0 }, outsideLpChanged: stats(), outsideUnchangedSupply: stats(), between: stats(), swapLikeOutsideMaxDist: 0, singleWithdrawal: { bins: 0, exact: 0, within1: 0, withinFew: 0, supplyMismatch: 0, maxAbsRaw: "0", overPositive: 0, overNegative: 0, misfitRel: [] }, unexplained: [], unexplainedValueRel: [] };
  let swMax = 0n;
  for (const [id, a] of A.bins) {
    const SA = a.liquiditySupply;
    if (SA === 0n) continue;
    const b = B.bins.get(id);
    const SB = b?.liquiditySupply ?? 0n, xB = b?.amountX ?? 0n, yB = b?.amountY ?? 0n;
    res.binsCompared++;
    if (SB === 0n) { res.emptied.bins++; if (xB === 0n && yB === 0n) res.emptied.zero++; continue; }
    const changes = binChanges.get(id) ?? [];
    const ops = BigInt(changes.length);
    const between = id >= lo && id <= hi;
    const bucket = between ? res.between : SB === SA && ops === 0n ? res.outsideUnchangedSupply : res.outsideLpChanged;
    bucket.bins++;
    const tol = ops + 1n;
    const ex = xB - (a.amountX * SB) / SA, ey = yB - (a.amountY * SB) / SA;
    const P = Math.pow(1 + A.binStep / 10_000, id);
    const vA = P * Number(a.amountX) + Number(a.amountY), vB = P * Number(xB) + Number(yB);
    const vPred = (vA * Number(SB)) / Number(SA);
    const vErr = Math.abs(vB - vPred);
    // the bin's token mix (value share held as X); a swap changes it, LP operations outside the active bin do not
    const mixA = vA > 0 ? (P * Number(a.amountX)) / vA : 0, mixB = vB > 0 ? (P * Number(xB)) / vB : 0;
    let cls: keyof Omit<BinStats, "bins">;
    if (absB(ex) <= tol && absB(ey) <= tol) cls = "proportional";
    else if (vErr <= Math.max(1e-6 * vB, Number(ops + 2n) * (1 + P))) cls = Math.abs(mixB - mixA) > 1e-9 ? "swapLike" : "lpRounding";
    else cls = "unexplained";
    bucket[cls]++;
    const dist = Math.min(Math.abs(id - A.activeId), Math.abs(id - B.activeId));
    if (!between && cls === "swapLike" && dist > res.swapLikeOutsideMaxDist) res.swapLikeOutsideMaxDist = dist;
    if (cls === "unexplained") res.unexplainedValueRel.push(vPred > 0 ? (vB - vPred) / vPred : 0);
    if (cls === "unexplained" && res.unexplained.length < 5) res.unexplained.push({ binId: id, between, orders: [a.orderAmountX, a.orderAmountY, b?.orderAmountX ?? 0n, b?.orderAmountY ?? 0n].map(String), distFromActive: dist, ops: Number(ops), SA: SA.toString(), SB: SB.toString(), xA: a.amountX.toString(), yA: a.amountY.toString(), xB: xB.toString(), yB: yB.toString(), valuePerShareRel: vPred > 0 ? (vB - vPred) / vPred : null });
    if (!between && changes.length === 1 && changes[0] < 0n) {
      const s = -changes[0];
      const sw = res.singleWithdrawal;
      sw.bins++;
      if (SA - SB !== s) { sw.supplyMismatch++; continue; }
      const px = a.amountX - (s * a.amountX) / SA, py = a.amountY - (s * a.amountY) / SA;
      const e = absB(xB - px) > absB(yB - py) ? absB(xB - px) : absB(yB - py);
      const signed = absB(xB - px) > absB(yB - py) ? xB - px : yB - py;
      if (e > 1n) { if (signed > 0n) sw.overPositive++; else sw.overNegative++; sw.misfitRel.push(Number(e) / Math.max(1, Number(xB + yB))); }
      if (e === 0n) sw.exact++;
      if (e <= 1n) sw.within1++;
      if (e <= 3n) sw.withinFew++;
      if (e > swMax) swMax = e;
    }
  }
  res.singleWithdrawal.maxAbsRaw = swMax.toString();
  return res;
}

// ---------- main ----------
interface Case {
  pool: string; name: string; readsInPool: number; pair: number; from: string; to: string; minutes: number;
  kind: "single" | "joint"; owners: string[]; ownerShort: string; rawKind: "exit" | "partial" | "mixed"; attribution: Array<OwnerChange | "not-ranked">;
  hasLimitOrders: boolean;
  ownerCapA: number; ownerShareOfSide: number; withdrawnFraction: number | null;
  activeA: number; activeB: number; quietMarket: boolean; slotSpreadA: number; slotSpreadB: number;
  states: Record<"A" | "S1" | "S1r" | "S2" | "S3" | "S4" | "B", Metrics>;
  modelError: { d: Array<number | null>; proceeds: number | null; qModel: number | null; qA: number | null; qB: number | null; qAgree: boolean };
  steps: Record<"protocol" | "partial" | "others" | "fees" | "market", { d5: number | null; proceeds: number | null }>;
  predictedEffect: { d5: number | null }; realizedOwnEffect: { d5: number | null };
}

const cases: Case[] = [];
const pairs: any[] = [];
const binChecks: any[] = [];
const t0 = Date.now();

for (const [pool, reads] of [...byPool.entries()].sort()) {
  if (reads.length < 2) continue;
  let A = reads[0].load();
  const sc = scenarioFor(pool, reads, A);
  for (let i = 1; i < reads.length; i++) {
    const B = reads[i].load();
    const minutes = (Date.parse(B.fetchedAt) - Date.parse(A.fetchedAt)) / 60_000;
    const oa = ownerBins(A), ob = ownerBins(B);
    const ownersA = new Set([...A.positions.map((p) => p.owner)]);
    const ownersB = new Set([...B.positions.map((p) => p.owner)]);
    const binChanges = new Map<number, bigint[]>();
    const classes = { withdrawalOnly: [] as string[], depositOnly: 0, rebalanced: 0, new: 0, unchanged: 0 };
    for (const o of new Set([...ownersA, ...ownersB])) {
      const a = oa.get(o) ?? new Map<number, bigint>(), b = ob.get(o) ?? new Map<number, bigint>();
      let dec = 0, inc = 0;
      for (const id of new Set([...a.keys(), ...b.keys()])) {
        const x = a.get(id) ?? 0n, y = b.get(id) ?? 0n;
        if (x !== y) { const l = binChanges.get(id) ?? []; l.push(y - x); binChanges.set(id, l); }
        if (y < x) dec++; else if (y > x) inc++;
      }
      if (!ownersA.has(o)) classes.new++;
      else if (dec && !inc) classes.withdrawalOnly.push(o);
      else if (inc && !dec) classes.depositOnly++;
      else if (inc && dec) classes.rebalanced++;
      else classes.unchanged++;
    }
    const bc = binCheck(A, B, binChanges);
    binChecks.push({ pool, name: sc.name, pair: i, minutes, activeA: A.activeId, activeB: B.activeId, supportLimitOrder: A.supportLimitOrder, limitOrders: A.limitOrders.length + B.limitOrders.length, ...bc });

    const bA = build(A, sc.side, nowOf(A));
    const capA = new Map(bA.controllers.map((c) => [c.id, c.capacity]));
    const sideCapA = bA.controllers.reduce((s, c) => s + c.capacity, 0) + bA.bins.reduce((s, r) => s + r.lockedCapacity + r.unattributedCapacity, 0);
    const targets = classes.withdrawalOnly.filter((o) => (capA.get(o) ?? 0) > 0);
    const aBin = A.bins.get(A.activeId), bBin = B.bins.get(B.activeId);
    const quiet = A.activeId === B.activeId && !!aBin && !!bBin && aBin.liquiditySupply > 0n && bBin.liquiditySupply > 0n
      && aBin.amountX * bBin.liquiditySupply === bBin.amountX * aBin.liquiditySupply && aBin.amountY * bBin.liquiditySupply === bBin.amountY * aBin.liquiditySupply;
    const spread = (s: PoolSnapshot) => Math.max(...Object.values(s.slots)) - Math.min(...Object.values(s.slots));
    const pairRow: any = { pool, name: sc.name, side: sc.side, size: sc.size, sizeSource: sc.sizeSource, pair: i, from: A.fetchedAt, to: B.fetchedAt, minutes, activeA: A.activeId, activeB: B.activeId, quietMarket: quiet, supportLimitOrder: A.supportLimitOrder, limitOrdersA: A.limitOrders.length, limitOrdersB: B.limitOrders.length, ownersA: ownersA.size, ownersB: ownersB.size, withdrawalOnly: classes.withdrawalOnly.length, saleSideWithdrawals: targets.length, depositOnly: classes.depositOnly, rebalanced: classes.rebalanced, new: classes.new };
    pairs.push(pairRow);

    // pair level, every pair: A, LP replay (S3), + fee state (S4), B
    const s3c = composeLps(A, B);
    const s4c = composeSnapshot(A, B, { market: "a", fees: "b", lps: "b" });
    const mA = metricsOf(bA, bA.market, sc.size);
    const b3 = build(s3c.snap, sc.side, s3c.nowSec), m3 = metricsOf(b3, b3.market, sc.size);
    const b4 = build(s4c.snap, sc.side, s4c.nowSec), m4 = metricsOf(b4, b4.market, sc.size);
    const bB = build(B, sc.side, nowOf(B)), mB = metricsOf(bB, bB.market, sc.size);
    const s0c = composeLps(A, lpState(A, [...A.positions], [...A.limitOrders]));
    const b0 = build(s0c.snap, sc.side, s0c.nowSec), m0 = metricsOf(b0, b0.market, sc.size);
    Object.assign(pairRow, { readsInPool: reads.length, qA: mA.q, qS3: m3.q, qS4: m4.q, qB: mB.q, d5: { A: mA.d[1], A_rebuilt: m0.d[1], S3: m3.d[1], S4: m4.d[1], B: mB.d[1] }, replayError: { d: m4.d.map((v, k) => rel(v, mB.d[k])), proceeds: rel(m4.proceeds, mB.proceeds) }, rebuildError: { d: m0.d.map((v, k) => rel(v, mA.d[k])) } });

    if (targets.length) {
      // the product's own classification of these owners (ranked by |Δ sale-side capacity|, all changed owners)
      let labels = new Map<string, OwnerChange>();
      try {
        const att = attributeChange(A, B, { side: sc.side, eps: EPS_Q, size: sc.size, reference: "pool", epsBasis: "all-in", kMax: 5, ownersMax: 400 });
        labels = new Map(att.owners.map((o) => [o.owner, o.change]));
        pairRow.attributionQ = { before: att.before.quorum, after: att.after.quorum, ownersChanged: att.observed.ownersChanged };
      } catch (e) { pairRow.attributionError = (e as Error).message; }

      const sideQ = bA.controllers.reduce((s, c) => s + c.capacity, 0);

      const groups: Array<{ kind: "single" | "joint"; owners: string[] }> = targets.map((o) => ({ kind: "single" as const, owners: [o] }));
      if (targets.length > 1) groups.push({ kind: "joint", owners: targets });
      for (const g of groups) {
        const set = new Set(g.owners);
        const m1 = metricsOf(bA, withoutControllers(bA.market, set), sc.size);
        const s1r = composeLps(A, lpState(A, A.positions.filter((p) => !set.has(p.owner)), A.limitOrders.filter((o) => !set.has(o.owner))));
        const b1r = build(s1r.snap, sc.side, s1r.nowSec), m1r = metricsOf(b1r, b1r.market, sc.size);
        const s2 = composeLps(A, lpState(A, [...A.positions.filter((p) => !set.has(p.owner)), ...B.positions.filter((p) => set.has(p.owner))], [...A.limitOrders.filter((o) => !set.has(o.owner)), ...B.limitOrders.filter((o) => set.has(o.owner))]));
        const b2 = build(s2.snap, sc.side, s2.nowSec), m2 = metricsOf(b2, b2.market, sc.size);
        // the owners' capacity in S2 (what they still hold, on A's market) vs in A: the fraction actually withdrawn
        const capLeft = b2.controllers.filter((c) => set.has(c.id)).reduce((s, c) => s + c.capacity, 0);
        const capBefore = g.owners.reduce((s, o) => s + (capA.get(o) ?? 0), 0);
        const exits = g.owners.filter((o) => !ownersB.has(o)).length;
        const step = (x: Metrics, y: Metrics) => ({ d5: rel(x.d[1], mB.d[1]) === null ? null : diff(x.d[1], y.d[1])! / (mB.d[1] || 1), proceeds: x.proceeds === null || y.proceeds === null || !mB.proceeds ? null : (x.proceeds - y.proceeds) / mB.proceeds });
        // reference: m0 is A rebuilt the same way (isolates composeSnapshot's own rebuild from the owner's change)
        const m0r = m0;
        cases.push({
          pool, name: sc.name, readsInPool: reads.length, pair: i, from: A.fetchedAt, to: B.fetchedAt, minutes,
          kind: g.kind, owners: g.owners, ownerShort: g.kind === "single" ? short(g.owners[0]) : `${g.owners.length} owners`,
          rawKind: exits === g.owners.length ? "exit" : exits === 0 ? "partial" : "mixed",
          attribution: g.owners.map((o) => labels.get(o) ?? "not-ranked"),
          hasLimitOrders: A.limitOrders.some((o) => set.has(o.owner)) || B.limitOrders.some((o) => set.has(o.owner)),
          ownerCapA: capBefore, ownerShareOfSide: sideQ > 0 ? capBefore / sideCapA : 0, withdrawnFraction: capBefore > 0 ? 1 - capLeft / capBefore : null,
          activeA: A.activeId, activeB: B.activeId, quietMarket: quiet, slotSpreadA: spread(A), slotSpreadB: spread(B),
          states: { A: mA, S1: m1, S1r: m1r, S2: m2, S3: m3, S4: m4, B: mB },
          modelError: { d: m1.d.map((v, k) => rel(v, mB.d[k])), proceeds: rel(m1.proceeds, mB.proceeds), qModel: m1.q, qA: mA.q, qB: mB.q, qAgree: m1.q === mB.q },
          steps: { protocol: step(m1r, m1), partial: step(m2, m1r), others: step(m3, m2), fees: step(m4, m3), market: step(mB, m4) },
          predictedEffect: { d5: rel(m1.d[1], mA.d[1]) },
          realizedOwnEffect: { d5: rel(m2.d[1], m0r.d[1]) },
        });
      }
    }
    process.stdout.write(`\r${sc.name.padEnd(22)} pair ${i}/${reads.length - 1}  cases ${cases.length}  ${((Date.now() - t0) / 1000).toFixed(0)} s   `);
    A = B;
  }
}
process.stdout.write("\n");

// ---------- summary ----------
const q = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))]; };
const fin = (xs: Array<number | null>) => xs.filter((x): x is number => x !== null && Number.isFinite(x));
const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(x !== 0 && Math.abs(x) < 0.001 ? 4 : 2)} %` : "n/a");
const dist = (xs: number[]) => xs.length ? `n=${xs.length}  median ${pct(q(xs, 0.5))}  p90 ${pct(q(xs, 0.9))}  max ${pct(Math.max(...xs))}` : "n=0";
const lines: string[] = [];
const L = (s = "") => lines.push(s);

const poolsUsed = [...byPool.entries()].filter(([, r]) => r.length >= 2);
L(`Withdrawal validation: ${all.length} files, ${[...byPool.values()].reduce((s, r) => s + r.length, 0)} distinct reads, ${byPool.size} pools; ${poolsUsed.length} pools with ≥ 2 reads, ${pairs.length} consecutive pairs.`);
L(`Sources: baselines/ + examples/*/certificate.json${HISTORY ? ` + ${HISTORY}${fs.existsSync(HISTORY) ? "" : " (absent)"}` : ""}.`);
L(`Reads per pool (pools with ≥ 2): ${Object.entries(poolsUsed.reduce((m, [, r]) => { m[r.length] = (m[r.length] ?? 0) + 1; return m; }, {} as Record<number, number>)).map(([n, c]) => `${n} reads: ${c}`).join(", ")}.`);
const gaps = pairs.map((p) => p.minutes);
L(`Gap between consecutive reads: median ${q(gaps, 0.5).toFixed(0)} min, min ${Math.min(...gaps).toFixed(0)}, max ${Math.max(...gaps).toFixed(0)}. Quiet market (same active bin, active bin's per-share reserves unchanged): ${pairs.filter((p) => p.quietMarket).length} of ${pairs.length} pairs.`);
L(`Scenario size (pools with pairs): ${Object.entries(Object.fromEntries([...new Map(pairs.map((p) => [p.pool, p.sizeSource])).values()].reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>()))).map(([k, v]) => `${k}: ${v}`).join("; ")}.`);
L(`Owner changes over all pairs: withdrawal-only ${pairs.reduce((s, p) => s + p.withdrawalOnly, 0)} (on the sale side: ${pairs.reduce((s, p) => s + p.saleSideWithdrawals, 0)}), deposit-only ${pairs.reduce((s, p) => s + p.depositOnly, 0)}, rebalanced ${pairs.reduce((s, p) => s + p.rebalanced, 0)}, new ${pairs.reduce((s, p) => s + p.new, 0)}.`);
L();
L("== Protocol check per bin (model-free): reserves scale with liquidity supply where no swap can reach ==");
const sumB = (f: (b: BinCheck) => number) => binChecks.reduce((s, b) => s + f(b), 0);
const statLine = (label: string, f: (b: BinCheck) => BinStats) => L(`${label}: ${sumB((b) => f(b).bins)} bins; proportional ${sumB((b) => f(b).proportional)}, lp-rounding ${sumB((b) => f(b).lpRounding)}, swap-like ${sumB((b) => f(b).swapLike)}, unexplained ${sumB((b) => f(b).unexplained)}`);
statLine("Outside both active bins, LP shares changed", (b) => b.outsideLpChanged);
statLine("Outside both active bins, no LP change     ", (b) => b.outsideUnchangedSupply);
statLine("Between / at the two active bins           ", (b) => b.between);
L(`Bins emptied (supply → 0): ${sumB((b) => b.emptied.bins)}; reserves exactly 0 after: ${sumB((b) => b.emptied.zero)}.`);
L(`Swap-like bins outside the two active bins: up to ${Math.max(0, ...binChecks.map((b) => b.swapLikeOutsideMaxDist))} bins away (price went there and came back between the reads).`);
const sw = (f: (x: BinCheck["singleWithdrawal"]) => number) => sumB((b) => f(b.singleWithdrawal));
L(`Single-owner withdrawal bins (outside, one owner changed shares, it withdrew): ${sw((x) => x.bins)}; supply fell by exactly the owner's shares: ${sw((x) => x.bins - x.supplyMismatch)}; of those the program formula x_A − ⌊s·x_A/S_A⌋ matches exactly: ${sw((x) => x.exact)}, within 1 raw unit: ${sw((x) => x.within1)}, within 3: ${sw((x) => x.withinFew)}; max ${Math.max(0, ...binChecks.map((b) => Number(b.singleWithdrawal.maxAbsRaw)))} raw units.`);
L(`  misfits (> 1 raw unit off): reserves above the formula ${sw((x) => x.overPositive)}, below ${sw((x) => x.overNegative)}; relative size ${dist(binChecks.flatMap((b) => b.singleWithdrawal.misfitRel as number[]))}.`);
const allUnexp = binChecks.flatMap((b) => b.unexplainedValueRel as number[]);
L(`Unexplained bins: value per share ${allUnexp.filter((x) => x > 0).length} up, ${allUnexp.filter((x) => x < 0).length} down; |change| ${dist(allUnexp.map(Math.abs))}.`);
for (const lo of [true, false]) {
  const bs = binChecks.filter((b) => b.supportLimitOrder === lo);
  const u = bs.reduce((s, b) => s + b.outsideLpChanged.unexplained + b.outsideUnchangedSupply.unexplained + b.between.unexplained, 0), n = bs.reduce((s, b) => s + b.binsCompared, 0);
  L(`  pools ${lo ? "with" : "without"} limit-order support: ${bs.length} pairs, ${u} unexplained of ${n} bins (pairs with any: ${bs.filter((b) => b.outsideLpChanged.unexplained + b.outsideUnchangedSupply.unexplained + b.between.unexplained > 0).length})`);
}
const unexp = binChecks.filter((b) => b.outsideLpChanged.unexplained + b.outsideUnchangedSupply.unexplained + b.between.unexplained > 0);
L(`Pairs with unexplained bins: ${unexp.length} of ${binChecks.length}.`);
for (const b of unexp.slice(0, 12)) L(`  ${b.name} pair ${b.pair} (${b.minutes.toFixed(0)} min, active ${b.activeA}→${b.activeB}): ${b.outsideLpChanged.unexplained + b.outsideUnchangedSupply.unexplained + b.between.unexplained} bins; e.g. bin ${b.unexplained[0].binId} (${b.unexplained[0].between ? "between" : `${b.unexplained[0].distFromActive} from active`}, ${b.unexplained[0].ops} owners changed) value/share ${pct(b.unexplained[0].valuePerShareRel ?? NaN)}`);
L();
const singles = cases.filter((c) => c.kind === "single");
L(`== Model vs real read: ${singles.length} single-owner withdrawal cases (${singles.filter((c) => c.rawKind === "exit").length} exits, ${singles.filter((c) => c.rawKind === "partial").length} partial) in ${new Set(singles.map((c) => `${c.pool}:${c.pair}`)).size} pairs of ${new Set(singles.map((c) => c.pool)).size} pools; ${cases.length - singles.length} joint cases ==`);
for (const [label, sel] of [["all single cases", singles], ["exits", singles.filter((c) => c.rawKind === "exit")], ["partial", singles.filter((c) => c.rawKind === "partial")], ["quiet market", singles.filter((c) => c.quietMarket)], ["joint (all of a pair's withdrawals)", cases.filter((c) => c.kind === "joint")]] as const) {
  L(`-- ${label}`);
  EPS.forEach((e, k) => L(`   |B − S1| depth ${e * 100} %:  ${dist(fin(sel.map((c) => c.modelError.d[k])).map(Math.abs))}`));
  L(`   |B − S1| proceeds:     ${dist(fin(sel.map((c) => c.modelError.proceeds)).map(Math.abs))}`);
  const e5 = fin(sel.map((c) => c.modelError.d[1])).map(Math.abs);
  L(`   5 % depth within 1 %: ${e5.filter((x) => x <= 0.01).length}/${e5.length}, within 5 %: ${e5.filter((x) => x <= 0.05).length}/${e5.length}`);
  L(`   Q model = Q real: ${sel.filter((c) => c.modelError.qAgree).length}/${sel.length}; Q changed A→B: ${sel.filter((c) => c.modelError.qA !== c.modelError.qB).length}; of those model right: ${sel.filter((c) => c.modelError.qA !== c.modelError.qB && c.modelError.qAgree).length}`);
  // skill against "nothing changes": does removing the owner(s) bring A closer to B?
  const closer = sel.filter((c) => Math.abs(c.states.S1.d[1] - c.states.B.d[1]) < Math.abs(c.states.A.d[1] - c.states.B.d[1])).length;
  const qn = (x: number | null) => (x === null ? 1e9 : x);
  const qCloser = sel.filter((c) => Math.abs(qn(c.modelError.qModel) - qn(c.modelError.qB)) < Math.abs(qn(c.modelError.qA) - qn(c.modelError.qB))).length;
  const qFurther = sel.filter((c) => Math.abs(qn(c.modelError.qModel) - qn(c.modelError.qB)) > Math.abs(qn(c.modelError.qA) - qn(c.modelError.qB))).length;
  const fell = sel.filter((c) => c.states.B.d[1] < c.states.A.d[1]).length;
  L(`   vs "nothing changes" (A as the forecast of B): 5 % depth closer to B ${closer}/${sel.length}; Q closer ${qCloser}, further ${qFurther}, same ${sel.length - qCloser - qFurther}; real 5 % depth fell A→B in ${fell}/${sel.length}`);
}
L();
L("-- gap decomposition, |step| as a fraction of B's 5 % depth (single cases): protocol = engine removal vs protocol arithmetic, partial = owner kept part, others = other owners, fees = fee state, market = swaps");
for (const s of ["protocol", "partial", "others", "fees", "market"] as const) L(`   ${s.padEnd(9)} ${dist(fin(singles.map((c) => c.steps[s].d5)).map(Math.abs))}`);
const dom = singles.reduce((m, c) => { const e = (["protocol", "partial", "others", "fees", "market"] as const).map((s) => [s, Math.abs(c.steps[s].d5 ?? 0)] as const).sort((a, b) => b[1] - a[1])[0]; m[e[1] > 0 ? e[0] : "none"] = (m[e[1] > 0 ? e[0] : "none"] ?? 0) + 1; return m; }, {} as Record<string, number>);
L(`   largest step per case: ${Object.entries(dom).map(([k, v]) => `${k} ${v}`).join(", ")}`);
const fullReplay = singles.filter((c) => c.quietMarket).map((c) => Math.abs(rel(c.states.S4.d[1], c.states.B.d[1]) ?? 0));
L(`   full replay (S4: every owner as in B, B's fee state, A's market) vs B, quiet-market cases: ${dist(fullReplay)}`);
L(`   own effect, exits: predicted (S1 vs A) vs realized alone (S2 vs A rebuilt), 5 % depth: ${singles.filter((c) => c.rawKind === "exit").map((c) => `${pct(c.predictedEffect.d5 ?? NaN)}/${pct(c.realizedOwnEffect.d5 ?? NaN)}`).slice(0, 0).join("")}max |difference| ${pct(Math.max(0, ...fin(singles.filter((c) => c.rawKind === "exit").map((c) => (c.predictedEffect.d5 ?? 0) - (c.realizedOwnEffect.d5 ?? 0))).map(Math.abs)))}`);
L(`   partial withdrawals: fraction of the owner's sale-side capacity actually withdrawn: ${dist(fin(singles.filter((c) => c.rawKind === "partial").map((c) => c.withdrawnFraction)))}`);
L(`   attributeChange labels of single cases: ${Object.entries(singles.reduce((m, c) => { m[c.attribution[0]] = (m[c.attribution[0]] ?? 0) + 1; return m; }, {} as Record<string, number>)).map(([k, v]) => `${k} ${v}`).join(", ")}`);
L();
L("-- largest model errors (5 % depth), single cases, the worst case of each pair (cases in one pair share B)");
const seenPair = new Set<string>();
const worstPerPair = [...singles].sort((a, b) => Math.abs(b.modelError.d[1] ?? 0) - Math.abs(a.modelError.d[1] ?? 0)).filter((c) => { const k = `${c.pool}:${c.pair}`; if (seenPair.has(k)) return false; seenPair.add(k); return true; });
for (const c of worstPerPair.slice(0, 12)) {
  L(`   ${c.name} pair ${c.pair} (${c.minutes.toFixed(0)} min, active ${c.activeA}→${c.activeB}${c.quietMarket ? ", quiet" : ""}) ${c.ownerShort} ${c.rawKind}/${c.attribution[0]} share ${pct(c.ownerShareOfSide)}: model ${pct(c.modelError.d[1] ?? NaN)} | protocol ${pct(c.steps.protocol.d5 ?? NaN)} partial ${pct(c.steps.partial.d5 ?? NaN)} others ${pct(c.steps.others.d5 ?? NaN)} fees ${pct(c.steps.fees.d5 ?? NaN)} market ${pct(c.steps.market.d5 ?? NaN)} | Q A/model/B ${c.modelError.qA}/${c.modelError.qModel}/${c.modelError.qB}`);
}
L();
L("-- pair level, every pair: LP replay + fee state (S4: A's market, every owner and the fee state as in B) vs B");
const quietP = pairs.filter((p) => p.quietMarket), movedP = pairs.filter((p) => !p.quietMarket);
L(`   quiet-market pairs (${quietP.length}): |S4 − B| 5 % depth ${dist(fin(quietP.map((p) => p.replayError.d[1])).map(Math.abs))}; Q S4 = Q B ${quietP.filter((p) => p.qS4 === p.qB).length}/${quietP.length}`);
L(`   other pairs (${movedP.length}):        |S4 − B| 5 % depth ${dist(fin(movedP.map((p) => p.replayError.d[1])).map(Math.abs))}; Q S4 = Q B ${movedP.filter((p) => p.qS4 === p.qB).length}/${movedP.length}`);
L(`   rebuild artefact (A rebuilt from its own positions vs A), every pair: ${dist(fin(pairs.map((p) => p.rebuildError.d[1])).map(Math.abs))}`);
L(`   Q changed A→B in ${pairs.filter((p) => p.qA !== p.qB).length} of ${pairs.length} pairs; LP replay alone (S3) gives B's Q in ${pairs.filter((p) => p.qA !== p.qB && p.qS3 === p.qB).length}, with fee state (S4) in ${pairs.filter((p) => p.qA !== p.qB && p.qS4 === p.qB).length}`);
L();
L("-- by reads available per pool (single cases): pools, pairs, cases, median |model error| 5 % depth, share within 5 %, Q model = Q real");
for (const [lab, lo, hi] of [["2 reads", 2, 2], ["3–5 reads", 3, 5], ["6+ reads", 6, 99]] as const) {
  const cs = singles.filter((c) => c.readsInPool >= lo && c.readsInPool <= hi);
  const ps = pairs.filter((p) => p.readsInPool >= lo && p.readsInPool <= hi);
  const errs = fin(cs.map((c) => c.modelError.d[1])).map(Math.abs);
  L(`   ${lab.padEnd(10)} pools ${String(new Set(ps.map((p) => p.pool)).size).padStart(2)}  pairs ${String(ps.length).padStart(3)}  cases ${String(cs.length).padStart(3)}  error ${pct(q(errs, 0.5))}  within 5 % ${errs.filter((x) => x <= 0.05).length}/${errs.length}  Q ${cs.filter((c) => c.modelError.qAgree).length}/${cs.length}`);
}
L();
L("-- by gap between reads (single cases): n, median |model error| 5 % depth, Q model = Q real, median |others| and |market| steps");
for (const [lab, lo, hi] of [["< 30 min", 0, 30], ["30 min – 2 h", 30, 120], ["2 – 10 h", 120, 600], ["> 10 h", 600, Infinity]] as const) {
  const cs = singles.filter((c) => c.minutes >= lo && c.minutes < hi);
  L(`   ${lab.padEnd(14)} n=${String(cs.length).padStart(3)}  pairs ${String(new Set(cs.map((c) => `${c.pool}:${c.pair}`)).size).padStart(2)}  error ${pct(q(fin(cs.map((c) => c.modelError.d[1])).map(Math.abs), 0.5))}  Q ${cs.filter((c) => c.modelError.qAgree).length}/${cs.length}  others ${pct(q(fin(cs.map((c) => c.steps.others.d5)).map(Math.abs), 0.5))}  market ${pct(q(fin(cs.map((c) => c.steps.market.d5)).map(Math.abs), 0.5))}`);
}
L();
L("-- per pair with sale-side withdrawals: Q before, Q the model predicts after all of the pair's withdrawals (joint), Q after LP replay (S3), + fee state (S4), real Q after");
for (const p of pairs.filter((p) => p.saleSideWithdrawals > 0)) {
  const j = cases.find((c) => c.pool === p.pool && c.pair === p.pair && (c.kind === "joint" || p.saleSideWithdrawals === 1))!;
  L(`   ${p.name.padEnd(22)} pair ${String(p.pair).padStart(2)} ${p.minutes.toFixed(0).padStart(5)} min  active ${String(p.activeB - p.activeA).padStart(4)}  withdrawals ${String(p.saleSideWithdrawals).padStart(3)}  Q ${j.modelError.qA} → model ${j.modelError.qModel} | LP replay ${j.states.S3.q} | +fees ${j.states.S4.q} | real ${j.modelError.qB}`);
}
L();
L(`-- by pool (single cases): reads, pairs, cases, median |model error| 5 % depth`);
for (const [pool, reads] of poolsUsed) {
  const cs = singles.filter((c) => c.pool === pool);
  L(`   ${(cs[0]?.name ?? pairs.find((p) => p.pool === pool)?.name ?? short(pool)).padEnd(22)} ${String(reads.length).padStart(2)} reads ${String(reads.length - 1).padStart(2)} pairs ${String(cs.length).padStart(3)} cases ${cs.length ? pct(q(fin(cs.map((c) => c.modelError.d[1])).map(Math.abs), 0.5)) : ""}`);
}
L();
L(`Runtime ${((Date.now() - t0) / 1000).toFixed(0)} s.`);

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "results.json"), JSON.stringify({ generatedBy: "research/withdrawal-validation/replay.ts", sources: { committedOnly: COMMITTED_ONLY, history: HISTORY }, eps: EPS, epsQ: EPS_Q, pairs, binChecks, cases }, (_, v) => (typeof v === "bigint" ? v.toString() : v), 1));
fs.writeFileSync(path.join(OUT_DIR, "summary.txt"), lines.join("\n") + "\n");
console.log(lines.join("\n"));
