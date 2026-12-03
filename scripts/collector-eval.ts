/**
 * Evaluate collector data (scripts/collector.ts) for tests T1 and T2.
 * The analysis is fixed here before outcome data exists (pre-registration).
 *
 * T2  Quorum time stability: per-pool consecutive cycles (gap ≤ 45 min), how often Q
 *     changes, median |ΔQ| per hour, and margin-to-flip distribution.
 *
 * T1  Predictive validity. One sample per pool per hour at time t. Outcome within
 *     horizon H ∈ {24h, 72h}: executable depth R0 (USD, ε = 5 %) falls to ≤ 50 % of its
 *     value at t at any later observation within (t, t+H], OR the CoinGecko base-token
 *     USD price falls ≥ 30 %. Samples whose horizon is not yet fully observed are dropped.
 *     Base model (everything CoinGecko + simple concentration already offers):
 *                  log R0usd, log volume24h, log reserve, HHI, top-1 LP share, |price change 24h|,
 *                  GT score, log holder count, top-10 holder %, log(top non-LP holder value / R0usd),
 *                  24h realized volatility (CoinGecko hourly OHLCV), 24h sell/buy volume ratio
 *     Full model:  base + log(Q@$2K, capped at 50) + R1/R0
 *     Also reported: GT score alone (CoinGecko's own token score) as a reference model.
 *     (Base features from CoinGecko token info / OHLCV were added 2026-12-03, before any
 *     outcome window had elapsed.)
 *     Logistic regression (ridge, standardized). Time split: first 60 % of sample time
 *     trains, last 40 % tests. 95 % CI for AUC(full) − AUC(base) from a pool-clustered
 *     bootstrap of the test set (models fixed).
 *     Acceptance: ΔAUC ≥ 0.02 with CI excluding 0; otherwise report the negative result.
 *
 *   npx tsx scripts/collector-eval.ts [dataDir=data/collector] [--no-ohlcv]
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { CoinGecko } from "../src/data/coingecko.js";

const argv = process.argv.slice(2);
const DIR = path.resolve(argv.find((a) => !a.startsWith("--")) ?? "data/collector");
const NO_OHLCV = argv.includes("--no-ohlcv");
const EPS = 0.05;
const SIZE = 2_000;
const HOURS = [24, 72];

type Row = any;
const readJsonl = (pred: (f: string) => boolean): Row[] => fs.readdirSync(DIR).filter((f) => f.endsWith(".jsonl") && pred(f)).sort().flatMap((f) =>
  fs.readFileSync(path.join(DIR, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
const rows: Row[] = readJsonl((f) => !f.startsWith("tokens-"));
// token-level CoinGecko rows (schema ≥ 2), per mint, oldest first
const tokenRows = new Map<string, Row[]>();
for (const t of readJsonl((f) => f.startsWith("tokens-"))) {
  t.t = Date.parse(t.ts);
  (tokenRows.get(t.mint) ?? tokenRows.set(t.mint, []).get(t.mint)!).push(t);
}
for (const v of tokenRows.values()) v.sort((a, b) => a.t - b.t);
/** latest token row at or before t (tolerating the first refresh landing up to 1 h after t) */
function tokenAt(mint: string, t: number) {
  const v = tokenRows.get(mint);
  if (!v?.length) return null;
  let best = v[0].t <= t + 3.6e6 ? v[0] : null;
  for (const x of v) if (x.t <= t) best = x;
  return best;
}
const out: string[] = [];
const say = (s = "") => { console.log(s); out.push(s); };

const okRows = rows.filter((r) => !r.error && r.eps);
const byPool = new Map<string, Row[]>();
for (const r of okRows) {
  r.t = Date.parse(r.ts);
  (byPool.get(r.pool) ?? byPool.set(r.pool, []).get(r.pool)!).push(r);
}
for (const v of byPool.values()) v.sort((a, b) => a.t - b.t);
const cycles = new Set(rows.map((r) => r.cycle));
const span = okRows.length ? (Math.max(...okRows.map((r) => r.t)) - Math.min(...okRows.map((r) => r.t))) / 3.6e6 : 0;

say(`# Collector evaluation — ${new Date().toISOString()}`);
say();
say(`Rows ${rows.length} (errors ${rows.length - okRows.length}, ${(100 * (rows.length - okRows.length) / Math.max(1, rows.length)).toFixed(2)} %), pools ${byPool.size}, cycles ${cycles.size}, span ${span.toFixed(1)} h`);

const epsRow = (r: Row) => r.eps.find((e: any) => e.eps === EPS);
const qAt = (r: Row, usd: number) => epsRow(r)?.q.find((x: any) => x.usd === usd);
const med = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };

// ---------- T2 ----------
say();
say(`## T2 — quorum stability (ε = ${EPS * 100} %)`);
say();
say("| sale | pairs | changed per cycle | median abs dQ per hour | p90 abs dQ per hour | margin < 1 % |");
say("|---|---|---|---|---|---|");
for (const usd of [500, 2_000, 10_000, 50_000]) {
  let pairs = 0, changed = 0;
  const rates: number[] = [];
  const margins: number[] = [];
  for (const v of byPool.values()) {
    for (let i = 1; i < v.length; i++) {
      const dt = (v[i].t - v[i - 1].t) / 3.6e6;
      if (dt <= 0 || dt > 45 / 60) continue; // consecutive cycles (cadence ≤ 30 min)
      const a = qAt(v[i - 1], usd)?.Q, b = qAt(v[i], usd)?.Q;
      if (a === undefined || b === undefined || a === null || b === null) continue;
      pairs++;
      if (a !== b) changed++;
      rates.push(Math.abs(b - a) / dt);
    }
    for (const r of v) { const m = qAt(r, usd)?.margin; if (typeof m === "number") margins.push(m); }
  }
  say(`| $${usd.toLocaleString()} | ${pairs} | ${pairs ? (100 * changed / pairs).toFixed(1) + " %" : "—"} | ${rates.length ? med(rates).toFixed(2) : "—"} | ${rates.length ? pct(rates, 0.9).toFixed(2) : "—"} | ${margins.length ? (100 * margins.filter((m) => m < 0.01).length / margins.length).toFixed(1) + " %" : "—"} |`);
}

// ---------- CoinGecko hourly OHLCV (volatility feature), cached per pool ----------
const ohlcv = new Map<string, number[][]>();
if (!NO_OHLCV && byPool.size) {
  const cg = new CoinGecko();
  const cdir = path.join(DIR, "ohlcv");
  fs.mkdirSync(cdir, { recursive: true });
  let fetched = 0, failed = 0;
  for (const pool of byPool.keys()) {
    const f = path.join(cdir, `${pool}.json`);
    try {
      if (fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs < 3.6e6) ohlcv.set(pool, JSON.parse(fs.readFileSync(f, "utf8")));
      else { const o = await cg.poolOhlcv(pool, "hour", { limit: 1000 }); fs.writeFileSync(f, JSON.stringify(o)); ohlcv.set(pool, o); fetched++; }
    } catch { failed++; }
  }
  say();
  say(`CoinGecko hourly OHLCV: ${ohlcv.size} pools (${fetched} fetched, ${failed} failed).`);
}

// ---------- T1 ----------
const log1p = (x: number) => Math.log(1 + Math.max(0, x));
/** 24h realized volatility (std of hourly log returns) from CoinGecko pool OHLCV, at time t. */
function realizedVol(pool: string, t: number) {
  const o = ohlcv.get(pool);
  if (!o) return null;
  const closes = o.filter((r) => r[0] * 1000 <= t && r[0] * 1000 > t - 25 * 3.6e6).map((r) => r[4]).filter((c) => c > 0);
  if (closes.length < 6) return null;
  const rets = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
  const m = rets.reduce((a, b) => a + b, 0) / rets.length;
  return Math.sqrt(rets.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, rets.length - 1));
}

function features(r: Row) {
  const e = epsRow(r);
  const R0 = e?.RkUsd?.[0], R1 = e?.RkUsd?.[1];
  const q = qAt(r, SIZE)?.Q;
  if (!e || R0 === null || R0 === undefined || !r.cg) return null;
  const tok = tokenAt(r.baseToken, r.t);
  const risk = tok?.risk && !tok.risk.error ? tok.risk : null;
  const holders: any[] = Array.isArray(tok?.topHolders) ? tok.topHolders : [];
  const nonLp = holders.filter((h) => h.label !== "LP" && h.address !== r.pool).reduce((s, h) => s + (h.valueUsd ?? 0), 0);
  const vol = realizedVol(r.pool, r.t);
  const buy = r.cg.buyVolume24hUsd, sell = r.cg.sellVolume24hUsd;
  const base = [
    log1p(R0), log1p(r.cg.volume24hUsd ?? 0), log1p(r.cg.reserveUsd ?? 0), (r.chain.hhi ?? 0) / 10_000, r.chain.top1 ?? 0, Math.abs(r.cg.priceChange24h ?? 0) / 100,
    (risk?.gtScore ?? 50) / 100, log1p(risk?.holdersCount ?? 0), (risk?.holdersDistribution?.top_10 ?? 0) / 100,
    R0 > 0 ? Math.log(1 + nonLp / R0) : 0, vol ?? 0, buy && sell ? Math.log(sell / buy) : 0,
  ];
  const extra = [Math.log(1 + Math.min(50, q === null || q === undefined ? 50 : q)), R0 > 0 ? (R1 ?? 0) / R0 : 0];
  return { base, full: [...base, ...extra], gt: [(risk?.gtScore ?? 50) / 100], R0, price: r.cg.baseUsd as number | null };
}

function fitLogit(X: number[][], y: number[], lambda = 1e-2) {
  const d = X[0].length;
  const mu = Array.from({ length: d }, (_, j) => X.reduce((s, x) => s + x[j], 0) / X.length);
  const sd = Array.from({ length: d }, (_, j) => Math.sqrt(X.reduce((s, x) => s + (x[j] - mu[j]) ** 2, 0) / X.length) || 1);
  const Z = X.map((x) => [1, ...x.map((v, j) => (v - mu[j]) / sd[j])]);
  const w = new Array(d + 1).fill(0);
  for (let it = 0; it < 50; it++) {
    const H = Array.from({ length: d + 1 }, () => new Array(d + 1).fill(0));
    const g = new Array(d + 1).fill(0);
    for (let i = 0; i < Z.length; i++) {
      const z = Z[i].reduce((s, v, j) => s + v * w[j], 0);
      const p = 1 / (1 + Math.exp(-z));
      for (let a = 0; a <= d; a++) {
        g[a] += (p - y[i]) * Z[i][a];
        for (let b = 0; b <= d; b++) H[a][b] += p * (1 - p) * Z[i][a] * Z[i][b];
      }
    }
    for (let a = 1; a <= d; a++) { g[a] += lambda * w[a]; H[a][a] += lambda; }
    const step = solve(H, g);
    let mx = 0;
    for (let a = 0; a <= d; a++) { w[a] -= step[a]; mx = Math.max(mx, Math.abs(step[a])); }
    if (mx < 1e-8) break;
  }
  return (x: number[]) => { const z = w[0] + x.reduce((s, v, j) => s + w[j + 1] * (v - mu[j]) / sd[j], 0); return 1 / (1 + Math.exp(-z)); };
}
function solve(A: number[][], b: number[]) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const piv = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / piv; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / (M[i][i] || 1e-12));
}
function auc(s: number[], y: number[]) {
  const idx = s.map((v, i) => [v, y[i]] as const).sort((a, b) => a[0] - b[0]);
  let rankSum = 0, nPos = 0;
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let t = i; t <= j; t++) if (idx[t][1]) { rankSum += (i + j) / 2 + 1; nPos++; }
    i = j + 1;
  }
  const nNeg = idx.length - nPos;
  return nPos && nNeg ? (rankSum - nPos * (nPos + 1) / 2) / (nPos * nNeg) : NaN;
}

for (const H of HOURS) {
  say();
  say(`## T1 — predictive validity, horizon ${H} h`);
  const samples: { pool: string; t: number; base: number[]; full: number[]; gt: number[]; y: number }[] = [];
  for (const [pool, v] of byPool) {
    if (!v.length) continue;
    const last = v[v.length - 1].t;
    let lastHour = -Infinity;
    for (let i = 0; i < v.length; i++) {
      const r = v[i];
      if (r.t - lastHour < 3.6e6) continue; // one sample per pool per hour
      if (r.t + H * 3.6e6 > last) break; // horizon not yet observed for this pool
      const f = features(r);
      if (!f || !(f.R0 > 0)) continue;
      lastHour = r.t;
      let y = 0;
      for (let k = i + 1; k < v.length && v[k].t <= r.t + H * 3.6e6; k++) {
        const g = features(v[k]);
        if (!g) continue;
        if (g.R0 <= 0.5 * f.R0) { y = 1; break; }
        if (f.price && g.price && g.price <= 0.7 * f.price) { y = 1; break; }
      }
      samples.push({ pool, t: r.t, base: f.base, full: f.full, gt: f.gt, y });
    }
  }
  const pos = samples.filter((s) => s.y).length;
  say();
  say(`Samples ${samples.length} from ${new Set(samples.map((s) => s.pool)).size} pools; events ${pos} (${(100 * pos / Math.max(1, samples.length)).toFixed(1)} %).`);
  if (samples.length < 200 || pos < 20 || samples.length - pos < 20) {
    say(`**Insufficient data** (need ≥ 200 samples and ≥ 20 of each class). Keep collecting: this horizon needs at least ${H} h + a training window of data.`);
    continue;
  }
  samples.sort((a, b) => a.t - b.t);
  const cut = samples[Math.floor(samples.length * 0.6)].t;
  const train = samples.filter((s) => s.t < cut), test = samples.filter((s) => s.t >= cut);
  if (new Set(train.map((s) => s.y)).size < 2 || new Set(test.map((s) => s.y)).size < 2) { say("**Insufficient data**: one split has a single class."); continue; }
  const mb = fitLogit(train.map((s) => s.base), train.map((s) => s.y));
  const mf = fitLogit(train.map((s) => s.full), train.map((s) => s.y));
  const sb = test.map((s) => mb(s.base)), sf = test.map((s) => mf(s.full)), yt = test.map((s) => s.y);
  const aB = auc(sb, yt), aF = auc(sf, yt);
  const mg = fitLogit(train.map((s) => s.gt), train.map((s) => s.y));
  const aG = auc(test.map((s) => mg(s.gt)), yt);
  // pool-clustered bootstrap on the test set
  const pools = [...new Set(test.map((s) => s.pool))];
  const byP = new Map(pools.map((p) => [p, test.map((s, i) => (s.pool === p ? i : -1)).filter((i) => i >= 0)]));
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const deltas: number[] = [];
  for (let b = 0; b < 1000; b++) {
    const idx = Array.from({ length: pools.length }, () => byP.get(pools[Math.floor(rnd() * pools.length)])!).flat();
    const d = auc(idx.map((i) => sf[i]), idx.map((i) => yt[i])) - auc(idx.map((i) => sb[i]), idx.map((i) => yt[i]));
    if (Number.isFinite(d)) deltas.push(d);
  }
  const lo = pct(deltas, 0.025), hi = pct(deltas, 0.975);
  say(`Train ${train.length} / test ${test.length} (split at ${new Date(cut).toISOString()}).`);
  say();
  say(`| model | test AUC |`);
  say(`|---|---|`);
  say(`| CoinGecko GT score alone | ${aG.toFixed(3)} |`);
  say(`| base: depth, volume, reserve, HHI, top LP share, abs 24h change, GT score, holders, top-10 holder %, holder value / depth, realized vol, sell/buy | ${aB.toFixed(3)} |`);
  say(`| base + Exit Quorum features | ${aF.toFixed(3)} |`);
  say();
  const pass = aF - aB >= 0.02 && lo > 0;
  say(`ΔAUC ${(aF - aB).toFixed(3)} (95 % pool-clustered CI ${lo.toFixed(3)} … ${hi.toFixed(3)}). **${pass ? "PASS: Q adds predictive information" : "NOT SHOWN: Q does not add measurable predictive information at this horizon"}**`);
}

fs.mkdirSync("reports", { recursive: true });
const file = `reports/collector-eval-${new Date().toISOString().replace(/[:.]/g, "-")}.md`;
fs.writeFileSync(file, out.join("\n") + "\n");
console.log(`\nwrote ${file}`);
