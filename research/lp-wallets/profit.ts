/**
 * LP wallets, part 4b: do some LP wallets earn more than others, and does it persist?
 *
 *   npx tsx research/lp-wallets/profit-fetch.ts     (first; Meteora data API → out/profit-raw/, gitignored)
 *   npx tsx research/lp-wallets/profit.ts           (writes out/profit.json, prints a summary)
 *
 * Unit: one (wallet, pool) record of closed DLMM positions from GET /portfolio: all-time deposits, withdrawals and
 * claimed fees in USD and per token, closed within the last 365 days. PnL = withdrawals + fees − deposits.
 *
 * Raw PnL mostly measures what the two tokens did (most pools are quoted in SOL, which moved a lot), so the
 * measure here is the edge over holding: what the LP got back (withdrawals + claimed fees, in USD at the time) minus
 * what the deposited tokens would have been worth at exit, held untouched, as a fraction of deposits:
 *
 *   edge = (W + F − (dX · pX_exit + dY · pY_exit)) / D
 *
 * pX_exit is the average USD price of token X over its withdrawals (or over its fee claims when nothing of X was
 * withdrawn). A record without an exit price for a token it deposited is left out. Edge combines fee income, the
 * loss to price moves inside the range (impermanent loss) and timing; it ignores how long the money was deployed.
 *
 * Signal tests (rank statistics, so outliers do not drive them):
 *   - persistence in time: per wallet, the deposit-weighted edge of its earlier closed pools vs its later ones
 *     (split at the median close time), Spearman ρ across wallets, permutation p-value;
 *   - consistency: the same with a random split of each wallet's pools (does a wallet effect exist at all);
 *   - pool-relative: the same after subtracting each pool's median edge over the wallets here (pool choice removed);
 *   - TailDrop link: edge of the wallets that matter for exits (Nexus ≥ 25 % in a pool) vs the rest, and of the
 *     wallets the change study saw leave vs add.
 */
import fs from "node:fs";
import path from "node:path";

const RAW = "research/lp-wallets/out/profit-raw";
const J = (f: string) => JSON.parse(fs.readFileSync(f, "utf8"));
const num = (x: unknown) => (x === null || x === undefined || x === "" ? NaN : Number(x));
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const MIN_DEPOSIT = 100; // USD per (wallet, pool) record

interface Rec { wallet: string; pool: string; pair: string; quote: string; closedAt: number; D: number; W: number; F: number; pnl: number; pnlSol: number | null; depSol: number | null; edge: number | null; feeYield: number; clean: number | null }
interface Open { wallet: string; pool: string; pair: string; balances: number; deposit: number; unclaimed: number; pnl: number; pnlSol: number; feePerTvl24h: number; outOfRange: boolean }

const STABLE = new Set(["USDC", "USDT", "USD1", "PYUSD", "USDS"]);

// ---------- load ----------
const recs: Rec[] = [], opens: Open[] = [];
let wallets = 0, truncated = 0, errors = 0, noExitPrice = 0, small = 0;
for (const f of fs.readdirSync(RAW)) {
  const j = J(path.join(RAW, f));
  wallets++;
  if (j.closed.error || j.open.error) errors++;
  if (j.closed.truncated || j.open.truncated) truncated++;
  for (const p of j.closed.pools ?? []) {
    const D = num(p.totalDeposit), W = num(p.totalWithdrawal), F = num(p.totalFee);
    if (!(D >= MIN_DEPOSIT)) { small++; continue; }
    const price = (amt: number, usd: number, famt: number, fusd: number) => (amt > 0 && usd > 0 ? usd / amt : famt > 0 && fusd > 0 ? fusd / famt : NaN);
    const dX = num(p.totalDepositTokenX), dY = num(p.totalDepositTokenY);
    const pX = price(num(p.totalWithdrawalTokenX), num(p.totalWithdrawalTokenXUsd), num(p.totalFeeTokenX), num(p.totalFeeTokenXUsd));
    const pY = price(num(p.totalWithdrawalTokenY), num(p.totalWithdrawalTokenYUsd), num(p.totalFeeTokenY), num(p.totalFeeTokenYUsd));
    const hodl = (dX > 0 ? dX * pX : 0) + (dY > 0 ? dY * pY : 0);
    const edge = Number.isFinite(hodl) ? (W + F - hodl) / D : null;
    if (edge === null) noExitPrice++;
    recs.push({
      wallet: j.wallet, pool: p.poolAddress, pair: `${p.tokenX}/${p.tokenY}`, quote: String(p.tokenY), closedAt: num(p.lastClosedAt), D, W, F, pnl: num(p.pnlUsd),
      pnlSol: Number.isFinite(num(p.pnlSol)) ? num(p.pnlSol) : null, depSol: Number.isFinite(num(p.totalDepositSol)) ? num(p.totalDepositSol) : null,
      edge, feeYield: F / D,
      // exact edge, no exit-price estimate: the wallet deposited only the quote token, so holding means holding the
      // quote; for a stable quote that is the USD PnL %, for SOL the API's SOL-denominated PnL % (SOL at each event)
      clean: !(dX > 0) && dY > 0 ? (STABLE.has(String(p.tokenY)) ? num(p.pnlUsd) / D : p.tokenY === "SOL" && num(p.totalDepositSol) > 0 ? num(p.pnlSol) / num(p.totalDepositSol) : null) : null,
    });
  }
  for (const p of j.open.pools ?? []) opens.push({
    wallet: j.wallet, pool: p.poolAddress, pair: `${p.tokenX}/${p.tokenY}`, balances: num(p.balances), deposit: num(p.totalDeposit), unclaimed: num(p.unclaimedFees),
    pnl: num(p.pnl), pnlSol: num(p.pnlSol), feePerTvl24h: num(p.feePerTvl24h), outOfRange: !!p.outOfRange,
  });
}
const R = recs.filter((r) => r.edge !== null) as Array<Rec & { edge: number }>;

// ---------- statistics helpers ----------
function ranks(xs: number[]) {
  const idx = xs.map((x, i) => [x, i] as const).sort((a, b) => a[0] - b[0]);
  const r = new Array<number>(xs.length);
  for (let i = 0; i < idx.length;) { let k = i; while (k + 1 < idx.length && idx[k + 1][0] === idx[i][0]) k++; for (let m = i; m <= k; m++) r[idx[m][1]] = (i + k) / 2; i = k + 1; }
  return r;
}
function pearson(a: number[], b: number[]) {
  const n = a.length, ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
  return sab / Math.sqrt(saa * sbb);
}
const spearman = (a: number[], b: number[]) => pearson(ranks(a), ranks(b));
let seed = 12345;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
function permP(a: number[], b: number[], iters = 5000) {
  const obs = spearman(a, b), rb = ranks(b), ra = ranks(a);
  let ge = 0;
  const s = rb.slice();
  for (let t = 0; t < iters; t++) {
    for (let i = s.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [s[i], s[j]] = [s[j], s[i]]; }
    if (pearson(ra, s) >= obs) ge++;
  }
  return { rho: obs, p: (ge + 1) / (iters + 1), n: a.length };
}
const median = (xs: number[]) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };
const q = (xs: number[], p: number) => { const s = xs.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const wavg = (rs: Array<{ D: number }>, f: (r: any) => number) => rs.reduce((s, r) => s + f(r) * r.D, 0) / rs.reduce((s, r) => s + r.D, 0);

// ---------- pool-relative edge ----------
const byPool = new Map<string, number[]>();
for (const r of R) { if (!byPool.has(r.pool)) byPool.set(r.pool, []); byPool.get(r.pool)!.push(r.edge); }
const poolMed = new Map([...byPool].filter(([, v]) => v.length >= 3).map(([k, v]) => [k, median(v)]));
const relOf = (r: Rec & { edge: number }) => (poolMed.has(r.pool) ? r.edge - poolMed.get(r.pool)! : null);

// ---------- per wallet ----------
const byWallet = new Map<string, Array<Rec & { edge: number }>>();
for (const r of R) { if (!byWallet.has(r.wallet)) byWallet.set(r.wallet, []); byWallet.get(r.wallet)!.push(r); }

function splitTest(minPools: number, metric: (r: Rec & { edge: number }) => number | null, how: "time" | "random", keep: (r: Rec) => boolean = () => true, walletKeep: (rs: Rec[]) => boolean = () => true) {
  const a: number[] = [], b: number[] = [];
  for (const rs0 of byWallet.values()) {
    if (!walletKeep(rs0)) continue;
    const rs = rs0.filter((r) => keep(r) && metric(r) !== null);
    if (rs.length < minPools) continue;
    let first: typeof rs, second: typeof rs;
    if (how === "time") { const s = rs.slice().sort((x, y) => x.closedAt - y.closedAt); const h = Math.floor(s.length / 2); first = s.slice(0, h); second = s.slice(s.length - h); }
    else { const s = rs.slice(); for (let i = s.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [s[i], s[j]] = [s[j], s[i]]; } const h = Math.floor(s.length / 2); first = s.slice(0, h); second = s.slice(h); }
    a.push(wavg(first, (r) => metric(r)!)); b.push(wavg(second, (r) => metric(r)!));
  }
  return a.length >= 10 ? permP(a, b) : { rho: NaN, p: NaN, n: a.length };
}
const medDep = median([...byWallet.values()].filter((rs) => rs.length >= 4).map((rs) => rs.reduce((s, r) => s + r.D, 0)));
const tests = {
  edgeTime: splitTest(4, (r) => r.edge, "time"),
  edgeRandom: splitTest(4, (r) => r.edge, "random"),
  relTime: splitTest(4, relOf, "time"),
  relRandom: splitTest(4, relOf, "random"),
  feeYieldTime: splitTest(4, (r) => r.feeYield, "time"),
  pnlPctTime: splitTest(4, (r) => r.pnl / r.D, "time"),
  edgeTime8: splitTest(8, (r) => r.edge, "time"),
  // edge = fee yield + price part (loss to price moves in range, timing): which part persists?
  pricePartTime: splitTest(4, (r) => r.edge - r.feeYield, "time"),
  pricePartRandom: splitTest(4, (r) => r.edge - r.feeYield, "random"),
  // a check on the exit-price estimate: only stable-quoted pools (quote exit price is $1) / only SOL-quoted pools
  edgeTimeStableQuote: splitTest(4, (r) => r.edge, "time", (r) => STABLE.has(r.quote)),
  edgeTimeSolQuote: splitTest(4, (r) => r.edge, "time", (r) => r.quote === "SOL"),
  // exact edge only (one-sided quote deposits): no exit-price estimate at all
  cleanTime: splitTest(4, (r) => r.clean, "time"),
  cleanRandom: splitTest(4, (r) => r.clean, "random"),
  cleanPricePartTime: splitTest(4, (r) => (r.clean === null ? null : r.clean - r.feeYield), "time"),
  // the estimated edge on the same records as cleanTime / on the records with no exact edge (two-sided or token deposits)
  edgeTimeCleanRecords: splitTest(4, (r) => (r.clean === null ? null : r.edge), "time"),
  edgeTimeOtherRecords: splitTest(4, (r) => (r.clean === null ? r.edge : null), "time"),
  // large vs small wallets (median total deposits of the wallets with ≥ 4 records)
  edgeTimeLarge: splitTest(4, (r) => r.edge, "time", undefined, (rs) => rs.reduce((s, r) => s + r.D, 0) >= medDep),
  edgeTimeSmall: splitTest(4, (r) => r.edge, "time", undefined, (rs) => rs.reduce((s, r) => s + r.D, 0) < medDep),
};

// quintiles: does the earlier-half edge sort the later-half edge? (what a ranking would have delivered)
function quintiles(minPools: number, metric: (r: Rec & { edge: number }) => number | null = (r) => r.edge) {
  const rows: Array<{ before: number; after: number; afterPools: number }> = [];
  for (const rs0 of byWallet.values()) {
    const rs = rs0.filter((r) => metric(r) !== null && Number.isFinite(metric(r)!));
    if (rs.length < minPools) continue;
    const s = rs.slice().sort((x, y) => x.closedAt - y.closedAt), h = Math.floor(s.length / 2);
    rows.push({ before: wavg(s.slice(0, h), (r) => metric(r)!), after: wavg(s.slice(s.length - h), (r) => metric(r)!), afterPools: h });
  }
  rows.sort((x, y) => x.before - y.before);
  const k = 5, out = [];
  for (let i = 0; i < k; i++) {
    const g = rows.slice(Math.floor((i * rows.length) / k), Math.floor(((i + 1) * rows.length) / k));
    out.push({ quintile: i + 1, wallets: g.length, beforeMedian: median(g.map((x) => x.before)), afterMedian: median(g.map((x) => x.after)), afterPositive: g.filter((x) => x.after > 0).length / g.length });
  }
  return out;
}

// ---------- the ranking: shrunken edge (empirical Bayes toward the median, by number of pools) ----------
const walletRows = [...byWallet].map(([wallet, rs]) => {
  const D = rs.reduce((s, r) => s + r.D, 0);
  const edges = rs.map((r) => r.edge);
  const o = opens.filter((x) => x.wallet === wallet);
  return {
    wallet, pools: rs.length, depositsUsd: D, edge: wavg(rs, (r) => r.edge), edgeMedian: median(edges), wins: edges.filter((e) => e > 0).length / edges.length,
    feeYield: rs.reduce((s, r) => s + r.F, 0) / D, pnlUsd: rs.reduce((s, r) => s + r.pnl, 0), pnlPct: rs.reduce((s, r) => s + r.pnl, 0) / D,
    exactShare: rs.filter((r) => r.clean !== null).length / rs.length, cleanMedian: median(rs.filter((r) => r.clean !== null && Number.isFinite(r.clean)).map((r) => r.clean!)),
    openPools: o.length, openBalancesUsd: o.reduce((s, x) => s + (Number.isFinite(x.balances) ? x.balances : 0), 0), openOutOfRange: o.filter((x) => x.outOfRange).length,
  };
});
const eligible = walletRows.filter((w) => w.pools >= 5);
const prior = median(eligible.map((w) => w.edgeMedian));
// between-wallet spread vs within-wallet spread (robust), for the shrinkage weight n / (n + k)
const within = median([...byWallet.values()].filter((rs) => rs.length >= 5).map((rs) => { const m = median(rs.map((r) => r.edge)); return median(rs.map((r) => Math.abs(r.edge - m))); }));
const between = median(eligible.map((w) => Math.abs(w.edgeMedian - prior)));
const kShrink = between > 0 ? (within / between) ** 2 : Infinity;
const ranked = eligible.map((w) => ({ ...w, score: prior + (w.pools / (w.pools + kShrink)) * (w.edgeMedian - prior) })).sort((a, b) => b.score - a.score);

// ---------- TailDrop link ----------
const nexus = J("reports/nexus-owners.json").index as Array<{ owner: string; poolsAbove25: number; poolsTouched: number }>;
const crit = new Set(nexus.filter((o) => o.poolsAbove25 >= 1).map((o) => o.owner));
const cs = J("reports/change-study.json") as { rows: Array<{ topOwner: { owner: string; change: string } | null }> };
const left = new Set(cs.rows.filter((r) => r.topOwner && ["exited", "reduced"].includes(r.topOwner.change)).map((r) => r.topOwner!.owner));
const added = new Set(cs.rows.filter((r) => r.topOwner && ["added", "new"].includes(r.topOwner.change)).map((r) => r.topOwner!.owner));
const grp = (ws: typeof walletRows) => ({ wallets: ws.length, edgeMedian: median(ws.map((w) => w.edgeMedian)), pnlPctMedian: median(ws.map((w) => w.pnlPct)), feeYieldMedian: median(ws.map((w) => w.feeYield)), winsMedian: median(ws.map((w) => w.wins)) });
const withHistory = walletRows.filter((w) => w.pools >= 3);
const link = {
  critical: grp(withHistory.filter((w) => crit.has(w.wallet))), other: grp(withHistory.filter((w) => !crit.has(w.wallet))),
  changeLeft: grp(walletRows.filter((w) => left.has(w.wallet))), changeAdded: grp(walletRows.filter((w) => added.has(w.wallet))),
};

const all = R.map((r) => r.edge);
const C = R.filter((r) => r.clean !== null && Number.isFinite(r.clean)) as Array<Rec & { edge: number; clean: number }>;
const cleanCheck = { records: C.length, cleanMedian: median(C.map((r) => r.clean)), edgeMedian: median(C.map((r) => r.edge)), medianAbsDiff: median(C.map((r) => Math.abs(r.edge - r.clean))), spearman: spearman(C.map((r) => r.edge), C.map((r) => r.clean)), pricePartCleanMedian: median(C.map((r) => r.clean - r.feeYield)), pricePartEdgeMedian: median(C.map((r) => r.edge - r.feeYield)) };
const summary = {
  wallets, errors, truncated, records: recs.length, withEdge: R.length, noExitPrice, belowMinDeposit: small, minDepositUsd: MIN_DEPOSIT,
  walletsWithRecords: byWallet.size, walletsWith5: eligible.length, poolsWith3Wallets: poolMed.size,
  edge: { median: median(all), p10: q(all, 0.1), p90: q(all, 0.9), positive: all.filter((e) => e > 0).length / all.length },
  pnlPct: { median: median(R.map((r) => r.pnl / r.D)), positive: R.filter((r) => r.pnl > 0).length / R.length },
  feeYield: { median: median(R.map((r) => r.feeYield)) },
  shrink: { prior, within, between, k: kShrink }, cleanCheck,
};
fs.writeFileSync("research/lp-wallets/out/profit.json", JSON.stringify({ generatedAt: new Date().toISOString(), summary, tests, quintiles: quintiles(4), quintilesClean: quintiles(4, (r) => r.clean), link, top: ranked.slice(0, 25), bottom: ranked.slice(-25).reverse() }, null, 1));

const pc = (x: number) => `${(100 * x).toFixed(1)}%`;
console.log(`wallets ${wallets} (errors ${errors}, truncated ${truncated}); closed (wallet,pool) records ≥ $${MIN_DEPOSIT}: ${recs.length}, with an edge: ${R.length} (no exit price ${noExitPrice}); wallets with records ${byWallet.size}, with ≥5 pools ${eligible.length}`);
console.log(`edge over holding: median ${pc(summary.edge.median)} [p10 ${pc(summary.edge.p10)}, p90 ${pc(summary.edge.p90)}], positive ${pc(summary.edge.positive)}; raw PnL% median ${pc(summary.pnlPct.median)}, positive ${pc(summary.pnlPct.positive)}; fee yield median ${pc(summary.feeYield.median)}`);
for (const [k, t] of Object.entries(tests)) console.log(`  ${k.padEnd(13)} ρ=${t.rho.toFixed(3)} p=${t.p.toFixed(4)} n=${t.n}`);
console.log("clean subset:", JSON.stringify(cleanCheck, (_, v) => (typeof v === "number" ? Number(v.toPrecision(3)) : v)));
console.log("quintiles of earlier-half edge → later-half edge:");
for (const g of quintiles(4, (r) => r.clean)) console.log(`  exact Q${g.quintile} n=${g.wallets} before ${pc(g.beforeMedian)} → after ${pc(g.afterMedian)}, after > 0 in ${pc(g.afterPositive)}`);
for (const g of quintiles(4)) console.log(`  Q${g.quintile} n=${g.wallets} before ${pc(g.beforeMedian)} → after ${pc(g.afterMedian)}, after > 0 in ${pc(g.afterPositive)}`);
console.log(`shrinkage: prior ${pc(prior)}, k=${kShrink.toFixed(1)} pools`);
console.log("top 10:"); for (const w of ranked.slice(0, 10)) console.log(`  ${short(w.wallet)} score ${pc(w.score)} edge med ${pc(w.edgeMedian)} pools ${w.pools} wins ${pc(w.wins)} fee ${pc(w.feeYield)} pnl ${pc(w.pnlPct)} dep $${Math.round(w.depositsUsd)} exact ${pc(w.exactShare)}${crit.has(w.wallet) ? " [critical]" : ""}`);
console.log("bottom 5:"); for (const w of ranked.slice(-5)) console.log(`  ${short(w.wallet)} score ${pc(w.score)} edge med ${pc(w.edgeMedian)} pools ${w.pools} wins ${pc(w.wins)}`);
console.log("TailDrop link:", JSON.stringify(link, (_, v) => (typeof v === "number" ? Number(v.toPrecision(3)) : v)));
