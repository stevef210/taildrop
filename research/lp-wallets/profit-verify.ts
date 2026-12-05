/**
 * LP wallets, part 4c: check the pool-level edge estimate of profit.ts against each position's own history.
 *
 *   npx tsx research/lp-wallets/profit-verify.ts fetch   (Meteora data API → out/profit-verify-raw/, gitignored; resumable)
 *   npx tsx research/lp-wallets/profit-verify.ts candles (then: pool prices at the close where the close prices one token)
 *   npx tsx research/lp-wallets/profit-verify.ts         (writes out/profit-verify.json, prints a summary)
 *
 * profit.ts values a (wallet, pool) record's deposited tokens at the average price of all its withdrawals of each
 * token. A wallet that cycles capital through many positions in one pool is valued at one average exit price for
 * all of them. Here every position is valued on its own:
 *
 *   per position: HODL = dX · pX(T) + dY · pY(T), T = the position's last remove; prices from the events of the
 *   closing transaction (remove, claim_fee) or within 120 s of it; where those price only one token (a range left
 *   entirely in one token), the other comes from the pool's own price at T (GET /pools/{pool}/ohlcv, the candle
 *   nearest T: 5 m within 30 min, else 1 h within 6 h); edge(record) = Σ (W + F − HODL) / Σ D
 *
 * over a seeded random sample of up to POS_PER_RECORD closed positions per record (GET /positions/{pool}/pnl,
 * GET /positions/{address}/historical). Wallets: the top 25 of profit.ts's ranking and 25 seeded random control
 * wallets with ≥ 5 records; up to RECORDS_PER_WALLET seeded random records each.
 *
 * Also checked: on records where profit.ts's edge is exact (quote-only deposits), this per-position edge should
 * agree with it, which tests the per-position method itself.
 */
import fs from "node:fs";
import path from "node:path";

const BASE = "https://dlmm.datapi.meteora.ag";
const RAW = "research/lp-wallets/out/profit-raw";
const OUT = "research/lp-wallets/out/profit-verify-raw";
const RECORDS_PER_WALLET = 6, POS_PER_RECORD = 12, MIN_DEPOSIT = 100;
const STABLE = new Set(["USDC", "USDT", "USD1", "PYUSD", "USDS"]);
const J = (f: string) => JSON.parse(fs.readFileSync(f, "utf8"));
const num = (x: unknown) => (x === null || x === undefined || x === "" ? NaN : Number(x));
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
let seed = 777;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const sample = <T,>(xs: T[], k: number) => { const s = xs.slice(); for (let i = s.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [s[i], s[j]] = [s[j], s[i]]; } return s.slice(0, k); };
const median = (xs: number[]) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };

// ---------- the pool-level estimate, as profit.ts computes it ----------
function estimate(p: any) {
  const D = num(p.totalDeposit), W = num(p.totalWithdrawal), F = num(p.totalFee);
  const price = (amt: number, usd: number, famt: number, fusd: number) => (amt > 0 && usd > 0 ? usd / amt : famt > 0 && fusd > 0 ? fusd / famt : NaN);
  const dX = num(p.totalDepositTokenX), dY = num(p.totalDepositTokenY);
  const pX = price(num(p.totalWithdrawalTokenX), num(p.totalWithdrawalTokenXUsd), num(p.totalFeeTokenX), num(p.totalFeeTokenXUsd));
  const pY = price(num(p.totalWithdrawalTokenY), num(p.totalWithdrawalTokenYUsd), num(p.totalFeeTokenY), num(p.totalFeeTokenYUsd));
  const hodl = (dX > 0 ? dX * pX : 0) + (dY > 0 ? dY * pY : 0);
  const exact = !(dX > 0) && dY > 0 ? (STABLE.has(String(p.tokenY)) ? num(p.pnlUsd) / D : p.tokenY === "SOL" && num(p.totalDepositSol) > 0 ? num(p.pnlSol) / num(p.totalDepositSol) : null) : null;
  return { edge: Number.isFinite(hodl) ? (W + F - hodl) / D : null, exact, D, twoSided: dX > 0 && dY > 0, baseOnly: dX > 0 && !(dY > 0) };
}

// ---------- the sample ----------
const ranked = J("research/lp-wallets/out/profit.json").top as Array<{ wallet: string }>;
const topSet = new Set(ranked.map((w) => w.wallet));
const files = fs.readdirSync(RAW).sort();
const records = new Map<string, any[]>();
for (const f of files) {
  const j = J(path.join(RAW, f));
  const rs = (j.closed.pools ?? []).filter((p: any) => num(p.totalDeposit) >= MIN_DEPOSIT && estimate(p).edge !== null);
  records.set(j.wallet, rs);
}
const control = sample([...records].filter(([w, rs]) => !topSet.has(w) && rs.length >= 5).map(([w]) => w), 25);
const picks = [...ranked.map((w) => ({ wallet: w.wallet, group: "top" })), ...control.map((w) => ({ wallet: w, group: "control" }))]
  .map((x) => ({ ...x, records: sample(records.get(x.wallet) ?? [], RECORDS_PER_WALLET) }));

// ---------- fetch ----------
let remaining = 300, resetAt = 0, calls = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function get(p: string): Promise<any> {
  for (let attempt = 0; attempt < 6; attempt++) {
    if (remaining < 8 && resetAt) { const wait = resetAt * 1000 - Date.now() + 1500; if (wait > 0) await sleep(Math.min(wait, 120_000)); remaining = 300; }
    const res = await fetch(BASE + p, { headers: { "user-agent": "taildrop-research" } });
    calls++;
    const rem = Number(res.headers.get("x-ratelimit-remaining")), rst = Number(res.headers.get("x-ratelimit-reset"));
    if (Number.isFinite(rem)) remaining = rem;
    if (Number.isFinite(rst) && rst > 0) resetAt = rst;
    if (res.status === 429 || res.status >= 500) { await sleep(2000 * (attempt + 1)); remaining = 0; continue; }
    if (!res.ok) return { error: res.status };
    return res.json();
  }
  return { error: "retries" };
}

async function fetchAll() {
  fs.mkdirSync(OUT, { recursive: true });
  const t0 = Date.now();
  const jobs = picks.flatMap((w) => w.records.map((r: any) => ({ wallet: w.wallet, pool: r.poolAddress })));
  let next = 0, done = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (next < jobs.length) {
      const { wallet, pool } = jobs[next++];
      const file = path.join(OUT, `${wallet}_${pool}.json`);
      if (fs.existsSync(file)) { done++; continue; }
      const positions: any[] = [];
      for (let page = 1; page <= 20; page++) {
        const r = await get(`/positions/${pool}/pnl?user=${wallet}&status=closed&page=${page}&page_size=100`);
        if (r.error) break;
        positions.push(...(r.positions ?? []));
        if (!r.hasNext) break;
      }
      const chosen = sample(positions, POS_PER_RECORD);
      const events: Record<string, any[]> = {};
      for (const p of chosen) { const r = await get(`/positions/${p.positionAddress}/historical?order_direction=asc`); events[p.positionAddress] = r.events ?? []; }
      fs.writeFileSync(file, JSON.stringify({ wallet, pool, positionsTotal: positions.length, positions: chosen, events }));
      if (++done % 25 === 0) console.log(`${done}/${jobs.length} calls=${calls} ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    }
  }));
  console.log(`done ${done}/${jobs.length} calls=${calls} ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

// ---------- per-position edge ----------
/** the close time of a position (ms) and the USD prices its closing transaction gives, NaN where it gives none */
function closing(evs: any[]) {
  const removes = evs.filter((e) => e.eventType === "remove");
  if (!removes.length) return null;
  const T = Math.max(...removes.map((e) => num(e.blockTime)));
  const near = evs.filter((e) => Math.abs(num(e.blockTime) - T) <= 120_000);
  const px = (k: "X" | "Y") => { for (const e of near) { const a = num(e[`amount${k}`]), u = num(e[`amount${k}Usd`]); if (a > 0 && u > 0) return u / a; } return NaN; };
  return { T, removes, pX: px("X"), pY: px("Y") };
}

function positionEdge(p: any, evs: any[], candle?: { price: number; gapSec: number } | null) {
  const dX = num(p.allTimeDeposits?.tokenX?.amount), dY = num(p.allTimeDeposits?.tokenY?.amount);
  const D = num(p.allTimeDeposits?.total?.usd), W = num(p.allTimeWithdrawals?.total?.usd), F = num(p.allTimeFees?.total?.usd);
  const c = closing(evs);
  if (!c || !(D > 0)) return { status: "no-remove" as const };
  const { T, removes } = c;
  let pX = dX > 0 ? c.pX : 0, pY = dY > 0 ? c.pY : 0, viaCandle = false;
  // one token unpriced at the close: the pool's own price then (X in Y), from the OHLCV candle nearest T
  if (candle && candle.price > 0) {
    if (!Number.isFinite(pY) && Number.isFinite(c.pX)) { pY = c.pX / candle.price; viaCandle = true; }
    if (!Number.isFinite(pX) && Number.isFinite(c.pY)) { pX = c.pY * candle.price; viaCandle = true; }
  }
  if (!Number.isFinite(pX) || !Number.isFinite(pY)) return { status: "no-exit-price" as const };
  const hodl = (dX > 0 ? dX * pX : 0) + (dY > 0 ? dY * pY : 0);
  return { status: (viaCandle ? "ok-candle" : "ok") as "ok" | "ok-candle", gapSec: viaCandle ? candle!.gapSec : 0, D, num: W + F - hodl, fee: F, removes: removes.length, adds: evs.filter((e) => e.eventType === "add").length, hours: (T - num(evs[0]?.blockTime)) / 3.6e6 };
}

const gaps: number[] = [];
function analyse() {
  const rows: any[] = [];
  const tally: Record<string, number> = {};
  for (const w of picks) for (const r of w.records) {
    const file = path.join(OUT, `${w.wallet}_${r.poolAddress}.json`);
    if (!fs.existsSync(file)) { tally.missing = (tally.missing ?? 0) + 1; continue; }
    const j = J(file);
    let n = 0, d = 0, f = 0, used = 0, multiRemove = 0;
    const hours: number[] = [];
    for (const p of j.positions) {
      const e = positionEdge(p, j.events[p.positionAddress] ?? [], j.candles?.[p.positionAddress]);
      tally[e.status] = (tally[e.status] ?? 0) + 1;
      if (e.status !== "ok" && e.status !== "ok-candle") continue;
      if (e.status === "ok-candle") gaps.push(e.gapSec);
      n += e.num; d += e.D; f += e.fee; used++; if (e.removes > 1) multiRemove++; hours.push(e.hours);
    }
    const est = estimate(r);
    rows.push({
      wallet: w.wallet, group: w.group, pool: r.poolAddress, pair: `${r.tokenX}/${r.tokenY}`, positionsTotal: j.positionsTotal, positionsUsed: used, multiRemove,
      medianHours: median(hours), estimated: est.edge, exactPool: est.exact, perPosition: d > 0 ? n / d : null, feeYieldPerPosition: d > 0 ? f / d : null,
      poolDepositsUsd: est.D, twoSided: est.twoSided, baseOnly: est.baseOnly,
    });
  }
  const ok = rows.filter((r) => r.perPosition !== null && r.estimated !== null);
  const by = (g: string, f: (r: any) => boolean = () => true) => { const xs = ok.filter((r) => (g === "all" || r.group === g) && f(r)); return { records: xs.length, estimatedMedian: median(xs.map((r) => r.estimated)), perPositionMedian: median(xs.map((r) => r.perPosition)), medianAbsDiff: median(xs.map((r) => Math.abs(r.estimated - r.perPosition))), estimateHigherShare: xs.filter((r) => r.estimated > r.perPosition).length / xs.length }; };
  // per wallet: the median over its sampled records, estimate vs per position
  const wallets = picks.map((w) => { const xs = ok.filter((r) => r.wallet === w.wallet); return { wallet: w.wallet, group: w.group, records: xs.length, estimated: median(xs.map((r) => r.estimated)), perPosition: median(xs.map((r) => r.perPosition)), feeYield: median(xs.map((r) => r.feeYieldPerPosition)), medianHours: median(xs.map((r) => r.medianHours)), twoSidedShare: xs.filter((r) => r.twoSided).length / (xs.length || 1) }; }).filter((w) => w.records);
  const exactCheck = ok.filter((r) => r.exactPool !== null && Number.isFinite(r.exactPool));
  const summary = {
    tally, calls, candleGapSec: { median: median(gaps), max: gaps.length ? Math.max(...gaps) : null, n: gaps.length },
    all: by("all"), top: by("top"), control: by("control"),
    topTwoSided: by("top", (r) => r.twoSided), controlTwoSided: by("control", (r) => r.twoSided),
    exactCheck: { records: exactCheck.length, exactMedian: median(exactCheck.map((r) => r.exactPool)), perPositionMedian: median(exactCheck.map((r) => r.perPosition)), medianAbsDiff: median(exactCheck.map((r) => Math.abs(r.exactPool - r.perPosition))) },
    topWalletsPositive: { estimated: wallets.filter((w) => w.group === "top" && w.estimated > 0).length, perPosition: wallets.filter((w) => w.group === "top" && w.perPosition > 0).length, of: wallets.filter((w) => w.group === "top").length },
    controlWalletsMedian: { estimated: median(wallets.filter((w) => w.group === "control").map((w) => w.estimated)), perPosition: median(wallets.filter((w) => w.group === "control").map((w) => w.perPosition)) },
    topWalletsMedian: { estimated: median(wallets.filter((w) => w.group === "top").map((w) => w.estimated)), perPosition: median(wallets.filter((w) => w.group === "top").map((w) => w.perPosition)) },
  };
  fs.writeFileSync("research/lp-wallets/out/profit-verify.json", JSON.stringify({ generatedAt: new Date().toISOString(), method: { RECORDS_PER_WALLET, POS_PER_RECORD, MIN_DEPOSIT }, summary, wallets, records: rows }, null, 1));
  const pc = (x: number) => (Number.isFinite(x) ? `${(100 * x).toFixed(2)}%` : "—");
  console.log(`positions: ${JSON.stringify(tally)}; records compared ${ok.length}; candle gap median ${summary.candleGapSec.median} s, max ${summary.candleGapSec.max} s`);
  for (const k of ["all", "top", "control", "topTwoSided", "controlTwoSided"] as const) { const s = (summary as any)[k]; console.log(`  ${k.padEnd(16)} n=${s.records} estimated ${pc(s.estimatedMedian)} per-position ${pc(s.perPositionMedian)} |diff| ${pc(s.medianAbsDiff)} estimate higher in ${pc(s.estimateHigherShare)}`); }
  console.log(`  exact check (quote-only records): n=${summary.exactCheck.records} exact ${pc(summary.exactCheck.exactMedian)} per-position ${pc(summary.exactCheck.perPositionMedian)} |diff| ${pc(summary.exactCheck.medianAbsDiff)}`);
  console.log(`  top wallets: median estimated ${pc(summary.topWalletsMedian.estimated)} → per-position ${pc(summary.topWalletsMedian.perPosition)}; positive ${summary.topWalletsPositive.estimated} → ${summary.topWalletsPositive.perPosition} of ${summary.topWalletsPositive.of}`);
  console.log(`  control wallets: median estimated ${pc(summary.controlWalletsMedian.estimated)} → per-position ${pc(summary.controlWalletsMedian.perPosition)}`);
  for (const w of wallets.filter((w) => w.group === "top")) console.log(`   ${short(w.wallet)} n=${w.records} est ${pc(w.estimated)} → pos ${pc(w.perPosition)} fee ${pc(w.feeYield)} hold ${Number.isFinite(w.medianHours) ? w.medianHours.toFixed(1) : "—"} h two-sided ${pc(w.twoSidedShare)}`);
}

/** for positions whose closing transaction prices only one deposited token: the pool's OHLCV close nearest T */
async function fetchCandles() {
  const t0 = Date.now();
  let added = 0, none = 0;
  for (const f of fs.readdirSync(OUT)) {
    const file = path.join(OUT, f), j = J(file);
    j.candles ??= {};
    let changed = false;
    for (const p of j.positions) {
      if (p.positionAddress in j.candles) continue;
      const c = closing(j.events[p.positionAddress] ?? []);
      if (!c) continue;
      const dX = num(p.allTimeDeposits?.tokenX?.amount), dY = num(p.allTimeDeposits?.tokenY?.amount);
      if (!((dX > 0 && !Number.isFinite(c.pX)) || (dY > 0 && !Number.isFinite(c.pY)))) continue;
      const T = Math.round(c.T / 1000);
      let best: { price: number; gapSec: number } | null = null;
      for (const [tf, span] of [["5m", 1800], ["1h", 6 * 3600]] as const) {
        const r = await get(`/pools/${j.pool}/ohlcv?timeframe=${tf}&start_time=${T - span}&end_time=${T + span}`);
        for (const k of r.data ?? []) { const gap = Math.abs(num(k.timestamp) - T); if (num(k.close) > 0 && (!best || gap < best.gapSec)) best = { price: num(k.close), gapSec: gap }; }
        if (best) break;
      }
      j.candles[p.positionAddress] = best;
      changed = true;
      if (best) added++; else none++;
    }
    if (changed) fs.writeFileSync(file, JSON.stringify(j));
  }
  console.log(`candles: ${added} found, ${none} none; calls=${calls} ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

if (process.argv[2] === "candles") fetchCandles().catch((e) => { console.error(e); process.exit(1); });
else if (process.argv[2] === "fetch") fetchAll().catch((e) => { console.error(e); process.exit(1); });
else analyse();
