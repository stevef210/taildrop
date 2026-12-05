/**
 * How much of a token's routable exit is one Meteora DLMM pool?
 *
 *   npx tsx scripts/routed-exit.ts [--eps 0.05] [--size-usd 2000] [--skip-demo] [--skip-cohort]
 *                                  [--limit N] [--fresh] [--resume-hours 12] [--report-only]
 *
 * Demo pools (examples/<name>/manifest.json): for the recorded sale, now:
 *   - pool-only executable depth from TailDrop's engine on a live read of the pool
 *     (headline: vs the pool's own spot; "same floor": vs the all-venue Jupiter reference price),
 *   - routed depth within ε across all of Jupiter's venues, Meteora-DLMM-only, and all venues except Meteora DLMM.
 * Cohort (reports/panel-latest.json pools): for each distinct sold token, all-venue and DLMM-only routed depth
 * within ε, back to back. "This pool is the exit": DLMM-only ≥ 80% (and 95%) of the all-venue routed depth.
 *
 * Writes reports/routed-exit.json and reports/routed-exit.md. Progress is kept in cache/routed-exit/ (gitignored)
 * so an interrupted cohort run resumes where it stopped (entries older than --resume-hours are re-measured).
 * Only Jupiter quotes/prices and TailDrop's own engine outputs are written: no CoinGecko figures.
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { PublicKey, type Connection } from "@solana/web3.js";
import { createConnection } from "../src/data/rpc.js";
import { loadPoolSnapshot, DLMM_PROGRAM_ID } from "../src/data/meteora.js";
import { analyzeSnapshot } from "../src/analysis.js";
import { evalSec } from "../src/pins.js";
import {
  JupiterClient, routedDepth, jupiterQuoteFn, DLMM_LABEL, SOL_MINT, USDC_MINT, USDT_MINT,
  type RoutedDepthResult, type TokenInfoLite,
} from "../src/data/jupiter.js";

const argv = process.argv.slice(2);
const flag = (k: string) => argv.includes(`--${k}`);
const arg = (k: string, d: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const EPS = Number(arg("eps", "0.05"));
const SIZE_USD = Number(arg("size-usd", "2000"));
const REF_USD = 10;
const LIMIT = Number(arg("limit", "0")) || Infinity;
const RESUME_HOURS = Number(arg("resume-hours", "12"));
const CACHE_DIR = "cache/routed-exit";
const DEMO_CACHE = path.join(CACHE_DIR, "demo.json");
const COHORT_PROGRESS = path.join(CACHE_DIR, "cohort-progress.jsonl");
const OUT_JSON = "reports/routed-exit.json";
const OUT_MD = "reports/routed-exit.md";
const QUOTE_LIKE = new Set([SOL_MINT, USDC_MINT, USDT_MINT]);
const MAX_QUOTES = 14;

const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
fs.mkdirSync(CACHE_DIR, { recursive: true });

const jup = new JupiterClient({
  minIntervalMs: 1000,
  onRetry: (i) => log(`  jupiter retry ${i.attempt} (${i.status}) on ${i.path}, waiting ${Math.round(i.waitMs)} ms`),
});

// ---------------------------------------------------------------------------------------------
// helpers

/** token X / Y mints of DLMM pools, read from the LbPair accounts (offsets 88 and 120) */
async function poolMints(conn: Connection, pools: string[]) {
  const out = new Map<string, { tokenX: string; tokenY: string } | null>();
  for (let i = 0; i < pools.length; i += 100) {
    const chunk = pools.slice(i, i + 100);
    const infos = await conn.getMultipleAccountsInfo(chunk.map((p) => new PublicKey(p)));
    chunk.forEach((p, j) => {
      const a = infos[j];
      if (!a || a.owner.toBase58() !== DLMM_PROGRAM_ID || a.data.length < 152) { out.set(p, null); return; }
      out.set(p, { tokenX: new PublicKey(a.data.subarray(88, 120)).toBase58(), tokenY: new PublicKey(a.data.subarray(120, 152)).toBase58() });
    });
  }
  return out;
}

/** mint decimals from the mint accounts (byte 44 in both token programs) */
async function mintDecimals(conn: Connection, mints: string[]) {
  const out = new Map<string, number>();
  for (let i = 0; i < mints.length; i += 100) {
    const chunk = mints.slice(i, i + 100);
    const infos = await conn.getMultipleAccountsInfo(chunk.map((m) => new PublicKey(m)));
    chunk.forEach((m, j) => { const a = infos[j]; if (a && a.data.length >= 45) out.set(m, a.data[44]); });
  }
  return out;
}

/** output token for a sale of `sold` from a pool whose other side is `other` */
function exitMint(sold: string, other: string) {
  if (sold === SOL_MINT) return USDC_MINT;
  if (sold === USDC_MINT || sold === USDT_MINT) return SOL_MINT;
  if (other === SOL_MINT || other === USDC_MINT) return other;
  if (other === USDT_MINT) return USDC_MINT;
  return SOL_MINT;
}

const pow10 = (d: number) => 10n ** BigInt(d);
const rawFromUi = (x: number, dec: number) => {
  // UI → raw without float overflow for large decimals
  if (!(x > 0)) return 1n;
  const s = x.toExponential(12); // m.mmmmmmmmmmmme±k
  const [m, e] = s.split("e");
  const digits = BigInt(m.replace(".", ""));
  const exp = Number(e) - 12 + dec;
  const r = exp >= 0 ? digits * 10n ** BigInt(exp) : digits / 10n ** BigInt(-exp);
  return r < 1n ? 1n : r;
};

type Run = Omit<RoutedDepthResult, "samples"> & {
  startedAt: string;
  finishedAt: string;
  routeSet: string;
  depthUsd: number | null;
  samples: RoutedDepthResult["samples"];
};

async function measure(mint: string, quoteMint: string, dec: { in: number; out: number }, usdPrice: number | null, routeSet: "all" | "dlmm" | "no-dlmm", startRaw?: bigint): Promise<Run> {
  const startedAt = new Date().toISOString();
  const refAmountRaw = usdPrice && usdPrice > 0 ? rawFromUi(REF_USD / usdPrice, dec.in) : pow10(dec.in);
  const fn = jupiterQuoteFn(jup, {
    mint, quoteMint,
    dexes: routeSet === "dlmm" ? [DLMM_LABEL] : undefined,
    excludeDexes: routeSet === "no-dlmm" ? [DLMM_LABEL] : undefined,
  });
  const r = await routedDepth(fn, {
    eps: EPS, decimalsIn: dec.in, decimalsOut: dec.out, refAmountRaw,
    startRaw: startRaw ?? (usdPrice ? rawFromUi(SIZE_USD / usdPrice, dec.in) : refAmountRaw * 200n),
    maxQuotes: MAX_QUOTES, relTol: 0.03, growth: 8,
  });
  // USD per sold token from the reference quote itself (Jupiter's swapUsdValue), else the token API price
  const refUsd = r.refSwapUsdValue && r.refAmountUi > 0 ? r.refSwapUsdValue / r.refAmountUi : usdPrice;
  return { ...r, startedAt, finishedAt: new Date().toISOString(), routeSet, depthUsd: r.depthUi !== null && refUsd ? r.depthUi * refUsd : null };
}

const brief = (r: Run | null) => r && {
  routeSet: r.routeSet, status: r.status, startedAt: r.startedAt, finishedAt: r.finishedAt,
  depthTokens: r.depthUi, depthUsd: r.depthUsd, upperTokens: r.upperUi, bracketRatio: r.bracketRatio,
  refAmountTokens: r.refAmountUi, refPrice: r.refPrice, floorPrice: r.floorPrice, refLabels: r.refLabels, refContextSlot: r.refContextSlot,
  depthLabels: r.depthLabels, depthAmmKeys: r.depthAmmKeys, quotes: r.quotes, nonMonotonic: r.nonMonotonic,
  samples: r.samples.map((s) => ({ amountTokens: s.amountUi, avgPrice: s.avgPrice, within: s.within, labels: s.labels })),
};
const usdOf = (r: Run) => (r.refSwapUsdValue && r.refAmountUi > 0 ? r.refSwapUsdValue / r.refAmountUi : null);

// ---------------------------------------------------------------------------------------------
// demo pools

interface Manifest { name: string; pool: string; soldMint: string; quoteMint: string; scenario: { sizeUsd: number; eps: number } }
const manifests: Array<Manifest & { dir: string }> = fs.readdirSync("examples")
  .filter((d) => fs.existsSync(path.join("examples", d, "manifest.json")))
  .map((d) => ({ dir: d, ...JSON.parse(fs.readFileSync(path.join("examples", d, "manifest.json"), "utf8")) }));

async function demo(conn: Connection, tokens: Map<string, TokenInfoLite>) {
  const rows: any[] = [];
  for (const m of manifests) {
    log(`demo ${m.name} (${m.pool})`);
    try {
      const snap = await loadPoolSnapshot(conn, m.pool);
      const side = m.soldMint === snap.tokenX.mint ? "sellX" : m.soldMint === snap.tokenY.mint ? "sellY" : null;
      if (!side) throw new Error("sold mint not in pool");
      const soldT = side === "sellX" ? snap.tokenX : snap.tokenY, quoteT = side === "sellX" ? snap.tokenY : snap.tokenX;
      if (quoteT.mint !== m.quoteMint) throw new Error("quote mint mismatch");
      const eps = m.scenario.eps ?? EPS;
      const dec = { in: soldT.decimals, out: quoteT.decimals };
      const tokUsd = tokens.get(m.soldMint)?.usdPrice ?? null;

      const all = await measure(m.soldMint, m.quoteMint, dec, tokUsd, "all");
      log(`  all venues: ${all.status} ${fmtUsd(all.depthUsd)} (${all.quotes} quotes)`);
      const soldUsd = usdOf(all) ?? tokUsd;
      const start = all.depthRaw ? BigInt(all.depthRaw) : undefined;
      const dlmm = await measure(m.soldMint, m.quoteMint, dec, tokUsd, "dlmm", start);
      log(`  DLMM only : ${dlmm.status} ${fmtUsd(dlmm.depthUsd)} (${dlmm.quotes} quotes)`);
      const noDlmm = await measure(m.soldMint, m.quoteMint, dec, tokUsd, "no-dlmm", start);
      log(`  no DLMM   : ${noDlmm.status} ${fmtUsd(noDlmm.depthUsd)} (${noDlmm.quotes} quotes)`);

      // TailDrop's engine on the live read: headline (vs pool spot, all-in) and against the routed reference
      const nowSec = evalSec(snap);
      const size = soldUsd ? (m.scenario.sizeUsd ?? SIZE_USD) / soldUsd : undefined;
      const head = analyzeSnapshot(snap, { side, eps, nowSec, size, maxK: 8 });
      const same = all.refPrice ? analyzeSnapshot(snap, { side, eps, nowSec, size, refPrice: all.refPrice, maxK: 8 }) : null;
      const toUsd = (x: number | null | undefined) => (x === null || x === undefined || !soldUsd ? null : x * soldUsd);
      const poolOnlyNowUsd = toUsd(same?.baselineDepth ?? null);
      const share = same && all.depthUi ? same.baselineDepth / all.depthUi : null;
      const sizeUsd = m.scenario.sizeUsd ?? SIZE_USD;
      const otherDlmmPools = [...new Set(dlmm.samples.filter((s) => s.within).flatMap((s) => s.ammKeys))].filter((k) => k !== m.pool);
      const verdict = needsPool(all.depthUsd, noDlmm.depthUsd, sizeUsd, otherDlmmPools.length);
      rows.push({
        name: m.name, example: m.dir, pool: m.pool, soldMint: m.soldMint, quoteMint: m.quoteMint, eps, sizeUsd,
        poolRead: { fetchedAt: snap.fetchedAt, slot: snap.slots.pair },
        soldUsdJupiter: soldUsd,
        poolOnly: {
          headline: { reference: "pool spot (TailDrop default, all-in)", refPrice: head.params.refPrice, depthTokens: head.baselineDepth, depthUsd: toUsd(head.baselineDepth), quorum: head.quorum },
          sameFloor: same && { reference: "Jupiter all-venue reference quote", refPrice: same.params.refPrice, depthTokens: same.baselineDepth, depthUsd: poolOnlyNowUsd, quorum: same.quorum },
          poolSpotVsRoutedRef: all.refPrice ? head.params.spotPrice / all.refPrice - 1 : null,
        },
        routed: { all: brief(all), dlmm: brief(dlmm), noDlmm: brief(noDlmm) },
        share,
        dlmmShare: dlmm.depthUi !== null && all.depthUi ? dlmm.depthUi / all.depthUi : null,
        dlmmPoolsUsedOtherThanThis: otherDlmmPools,
        needsThisPool: verdict,
      });
      log(`  pool-only now ${fmtUsd(poolOnlyNowUsd)} (headline ${fmtUsd(toUsd(head.baselineDepth))}), share ${pct(share)}; $${sizeUsd}: ${verdict.verdict}`);
    } catch (e) {
      log(`  FAILED: ${(e as Error).message}`);
      rows.push({ name: m.name, example: m.dir, pool: m.pool, soldMint: m.soldMint, quoteMint: m.quoteMint, error: (e as Error).message });
    }
  }
  return rows;
}

function needsPool(allUsd: number | null, noDlmmUsd: number | null, sizeUsd: number, otherDlmm: number) {
  if (allUsd === null) return { verdict: "unknown", why: "no all-venue routed depth" };
  if (allUsd < sizeUsd) return { verdict: "no route takes it", why: `all venues together take only ${fmtUsd(allUsd)} within ε` };
  if (noDlmmUsd !== null && noDlmmUsd >= sizeUsd) return { verdict: "no", why: `venues other than Meteora DLMM take ${fmtUsd(noDlmmUsd)} within ε` };
  return {
    verdict: otherDlmm ? "yes (DLMM pools)" : "yes",
    why: `without Meteora DLMM the routed exit is ${fmtUsd(noDlmmUsd ?? 0)}` + (otherDlmm ? `; Jupiter also used ${otherDlmm} other DLMM pool(s), so this pool or another DLMM pool is needed` : "; Jupiter's DLMM routes used only this pool"),
  };
}

// ---------------------------------------------------------------------------------------------
// cohort

interface PanelPool { pool: string; name: string; q: number | null }
interface TokenTask { mint: string; symbol: string | null; quoteMint: string; pools: Array<{ pool: string; name: string; q: number | null; soldBy: string }> }

async function cohortTasks(conn: Connection): Promise<{ tasks: TokenTask[]; cycle: string; poolCount: number; unresolved: Array<{ pool: string; name: string; why: string }> }> {
  const panel = JSON.parse(fs.readFileSync("reports/panel-latest.json", "utf8"));
  const pools: PanelPool[] = panel.pools.filter((p: any) => !("error" in p)).map((p: any) => ({ pool: p.pool, name: p.name, q: p.q ?? null }));
  const mints = await poolMints(conn, pools.map((p) => p.pool));
  const allMints = [...new Set([...mints.values()].flatMap((m) => (m ? [m.tokenX, m.tokenY] : [])))];
  const info = await jup.tokens(allMints);
  const unresolved: Array<{ pool: string; name: string; why: string }> = [];
  const byToken = new Map<string, TokenTask>();
  const quoteVotes = new Map<string, string[]>();
  for (const p of pools) {
    const mm = mints.get(p.pool);
    if (!mm) { unresolved.push({ pool: p.pool, name: p.name, why: "not a DLMM pool account" }); continue; }
    const [baseSym] = p.name.split(" / ").map((s) => s.trim().toLowerCase());
    const sx = info.get(mm.tokenX)?.symbol?.toLowerCase(), sy = info.get(mm.tokenY)?.symbol?.toLowerCase();
    let sold: string, soldBy: string;
    if (sx === baseSym && sy !== baseSym) { sold = mm.tokenX; soldBy = "name"; }
    else if (sy === baseSym && sx !== baseSym) { sold = mm.tokenY; soldBy = "name"; }
    else if (QUOTE_LIKE.has(mm.tokenY) && !QUOTE_LIKE.has(mm.tokenX)) { sold = mm.tokenX; soldBy = "quote-side"; }
    else if (QUOTE_LIKE.has(mm.tokenX) && !QUOTE_LIKE.has(mm.tokenY)) { sold = mm.tokenY; soldBy = "quote-side"; }
    else { sold = mm.tokenX; soldBy = "tokenX"; }
    const other = sold === mm.tokenX ? mm.tokenY : mm.tokenX;
    const t = byToken.get(sold) ?? { mint: sold, symbol: info.get(sold)?.symbol ?? p.name.split(" / ")[0], quoteMint: "", pools: [] };
    t.pools.push({ pool: p.pool, name: p.name, q: p.q, soldBy });
    byToken.set(sold, t);
    quoteVotes.set(sold, [...(quoteVotes.get(sold) ?? []), exitMint(sold, other)]);
  }
  for (const t of byToken.values()) {
    const v = quoteVotes.get(t.mint)!;
    const sol = v.filter((x) => x === SOL_MINT).length, usdc = v.filter((x) => x === USDC_MINT).length;
    t.quoteMint = usdc > sol ? USDC_MINT : sol > 0 ? SOL_MINT : v[0];
  }
  return { tasks: [...byToken.values()], cycle: panel.cycle, poolCount: pools.length, unresolved };
}

function readProgress(): Map<string, any> {
  const out = new Map<string, any>();
  if (flag("fresh") || !fs.existsSync(COHORT_PROGRESS)) return out;
  const cutoff = Date.now() - RESUME_HOURS * 3600_000;
  for (const l of fs.readFileSync(COHORT_PROGRESS, "utf8").split("\n")) {
    if (!l.trim()) continue;
    try {
      const r = JSON.parse(l);
      if (Date.parse(r.measuredAt) >= cutoff && r.eps === EPS) out.set(r.mint, r);
    } catch { /* partial line */ }
  }
  return out;
}

async function cohort(conn: Connection) {
  const { tasks, cycle, poolCount, unresolved } = await cohortTasks(conn);
  log(`cohort: ${poolCount} panel pools → ${tasks.length} distinct sold tokens (${unresolved.length} pools unresolved)`);
  if (flag("fresh") && fs.existsSync(COHORT_PROGRESS)) fs.renameSync(COHORT_PROGRESS, COHORT_PROGRESS + `.${Date.now()}.old`);
  const done = readProgress();
  const decs = await mintDecimals(conn, [...new Set(tasks.flatMap((t) => [t.mint, t.quoteMint]))]);
  const info = await jup.tokens(tasks.map((t) => t.mint));
  let n = 0;
  const todo = tasks.slice(0, Number.isFinite(LIMIT) ? LIMIT : tasks.length);
  for (const t of todo) {
    n++;
    if (done.has(t.mint) || flag("report-only")) continue;
    const tag = `[${n}/${todo.length}] ${t.symbol ?? t.mint.slice(0, 6)}`;
    const base = { mint: t.mint, symbol: t.symbol, quoteMint: t.quoteMint, pools: t.pools, eps: EPS };
    try {
      const din = decs.get(t.mint), dout = decs.get(t.quoteMint);
      if (din === undefined || dout === undefined) throw new Error("mint decimals unavailable");
      const usd = info.get(t.mint)?.usdPrice ?? null;
      const all = await measure(t.mint, t.quoteMint, { in: din, out: dout }, usd, "all");
      const dlmm = await measure(t.mint, t.quoteMint, { in: din, out: dout }, usd, "dlmm", all.depthRaw ? BigInt(all.depthRaw) : undefined);
      const share = shareOf(all, dlmm);
      const rec = {
        ...base, measuredAt: all.startedAt, finishedAt: dlmm.finishedAt, soldUsdJupiter: usdOf(all) ?? usd,
        all: brief(all), dlmm: brief(dlmm), share: share.share, shareNote: share.note,
        refGap: all.refPrice && dlmm.refPrice ? dlmm.refPrice / all.refPrice - 1 : null,
        dlmmPoolsUsed: [...new Set(dlmm.samples.filter((s) => s.within).flatMap((s) => s.ammKeys))],
      };
      fs.appendFileSync(COHORT_PROGRESS, JSON.stringify(rec) + "\n");
      done.set(t.mint, rec);
      log(`${tag}: all ${fmtUsd(all.depthUsd)} (${all.status}), DLMM ${fmtUsd(dlmm.depthUsd)} (${dlmm.status}) → ${pct(share.share)}  [${jup.stats.requests} req]`);
    } catch (e) {
      const rec = { ...base, measuredAt: new Date().toISOString(), error: (e as Error).message };
      log(`${tag}: FAILED ${(e as Error).message}`);
      done.set(t.mint, rec); // failures are not written to the progress file, so a rerun retries them
    }
  }
  return { cycle, poolCount, tokens: tasks.length, unresolved, rows: todo.map((t) => done.get(t.mint)).filter(Boolean) };
}

function shareOf(all: Run, dlmm: Run): { share: number | null; note: string | null } {
  if (all.status === "no-route" || all.depthUi === null) return { share: null, note: "no all-venue route" };
  if (dlmm.status === "no-route") return { share: 0, note: "Jupiter found no Meteora DLMM route" };
  if (dlmm.depthUi === null) return { share: 0, note: `DLMM-only: ${dlmm.status}` };
  if (all.status === "at-cap" && dlmm.status === "at-cap") return { share: 1, note: "both at the size cap" };
  return { share: dlmm.depthUi / all.depthUi, note: null };
}

// ---------------------------------------------------------------------------------------------
// summary + reports

function quantiles(xs: number[], qs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return Object.fromEntries(qs.map((q) => [`p${Math.round(q * 100)}`, s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))] : null]));
}

function summarize(c: Awaited<ReturnType<typeof cohort>>) {
  const ok = c.rows.filter((r: any) => !r.error && r.share !== null);
  const failures = c.rows.filter((r: any) => r.error || r.share === null).map((r: any) => ({ mint: r.mint, symbol: r.symbol, error: r.error ?? r.shareNote }));
  const qLe1 = (r: any) => r.pools.some((p: any) => p.q !== null && p.q <= 1);
  const cut = (th: number, strict = false) => {
    const hit = ok.filter((r: any) => r.share >= th && (!strict || (r.refGap !== null && r.refGap >= -0.01)));
    return {
      threshold: th, tokens: hit.length,
      qLe1Tokens: hit.filter(qLe1).length,
      qLe1Pools: hit.flatMap((r: any) => r.pools.filter((p: any) => p.q !== null && p.q <= 1)).length,
      symbols: hit.map((r: any) => r.symbol),
    };
  };
  const shares = ok.map((r: any) => r.share as number);
  const bins = [0, 0.2, 0.4, 0.6, 0.8, 0.95, Infinity];
  const histogram = bins.slice(0, -1).map((lo, i) => ({ from: lo, to: bins[i + 1] === Infinity ? null : bins[i + 1], tokens: shares.filter((s) => s >= lo && s < bins[i + 1]).length }));
  return {
    panelCycle: c.cycle, panelPools: c.poolCount, tokens: c.tokens, measured: ok.length,
    qLe1TokensInPanel: c.rows.filter(qLe1).length,
    window: ok.length ? { from: ok.map((r: any) => r.measuredAt).sort()[0], to: ok.map((r: any) => r.finishedAt).sort().at(-1) } : null,
    exitCut80: cut(0.8), exitCut95: cut(0.95),
    exitCut80SameRef: cut(0.8, true),
    shareDistribution: { ...quantiles(shares, [0.1, 0.25, 0.5, 0.75, 0.9]), histogram },
    noDlmmRoute: ok.filter((r: any) => r.shareNote === "Jupiter found no Meteora DLMM route").length,
    atCap: ok.filter((r: any) => r.all?.status === "at-cap").length,
    budgetLimited: ok.filter((r: any) => r.all?.status === "budget" || r.dlmm?.status === "budget").length,
    nonMonotonic: ok.filter((r: any) => r.all?.nonMonotonic || r.dlmm?.nonMonotonic).length,
    failures, unresolvedPools: c.unresolved,
  };
}

const fmtUsd = (x: number | null | undefined) => (x === null || x === undefined ? "—" : x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(1)}k` : `$${x.toFixed(0)}`);
const pct = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `${(x * 100).toFixed(0)}%`);

function markdown(rep: any) {
  const L: string[] = [];
  L.push(`# Routed exit: how much of a token's exit is the DLMM pool?`, "");
  L.push(`Generated ${rep.generatedAt}. ε = ${rep.method.eps * 100}% average discount; sale size $${rep.method.sizeUsd}.`, "");
  L.push(`## Method`, "");
  for (const m of rep.method.notes) L.push(`- ${m}`);
  L.push("");
  if (rep.demo) {
    L.push(`## Demo pools (live, ${rep.demo.find((d: any) => d.poolRead)?.poolRead.fetchedAt ?? "—"})`, "");
    L.push(`| Pool | Pool-only now (same floor) | Pool-only now (TailDrop headline) | All-venue routed | DLMM-only routed | Without DLMM | Share = pool-only / routed | $${rep.method.sizeUsd} sale needs this pool? |`);
    L.push(`|---|---|---|---|---|---|---|---|`);
    for (const d of rep.demo) {
      if (d.error) { L.push(`| ${d.name} | failed: ${d.error} | | | | | | |`); continue; }
      L.push(`| ${d.name} | ${fmtUsd(d.poolOnly.sameFloor?.depthUsd)} | ${fmtUsd(d.poolOnly.headline.depthUsd)} | ${fmtUsd(d.routed.all.depthUsd)} (${d.routed.all.status}) | ${fmtUsd(d.routed.dlmm.depthUsd)} | ${fmtUsd(d.routed.noDlmm.depthUsd)} | ${pct(d.share)} | ${d.needsThisPool.verdict}: ${d.needsThisPool.why} |`);
    }
    L.push("");
    L.push(`USD values use Jupiter's own USD value of the reference quote (swapUsdValue). "Same floor": TailDrop's engine on a live read of the pool, with the reference set to the all-venue Jupiter reference price, so pool-only and routed depth answer the same question (largest sale with average price ≥ reference × (1 − ε)). Headline: the engine's default reference (pool spot).`, "");
    L.push(`Venues Jupiter used at the all-venue depth:`, "");
    for (const d of rep.demo) if (!d.error) L.push(`- ${d.name}: ${d.routed.all.depthLabels.join(", ") || "—"} (reference quote via ${d.routed.all.refLabels.join(", ") || "—"}); DLMM pools used other than this one: ${d.dlmmPoolsUsedOtherThanThis.length}`);
    L.push("");
  }
  if (rep.cohort) {
    const c = rep.cohort.summary;
    L.push(`## Cohort: panel pools (cycle ${c.panelCycle})`, "");
    L.push(`${c.panelPools} panel pools → ${c.tokens} distinct sold tokens; ${c.measured} measured between ${c.window?.from ?? "—"} and ${c.window?.to ?? "—"}.`, "");
    L.push(`- **In ${c.exitCut80.tokens} of ${c.measured} tokens the Meteora DLMM pool(s) are ≥ 80% of the routed exit; ${c.exitCut80.qLe1Tokens} of those tokens have a panel pool with Q ≤ 1** (${c.exitCut80.qLe1Pools} pools).`);
    L.push(`- At ≥ 95%: ${c.exitCut95.tokens} of ${c.measured} tokens; ${c.exitCut95.qLe1Tokens} with a Q ≤ 1 panel pool (${c.exitCut95.qLe1Pools} pools).`);
    L.push(`- ≥ 80% and the DLMM-only reference price within 1% of the all-venue reference: ${c.exitCut80SameRef.tokens} tokens (${c.exitCut80SameRef.qLe1Tokens} with Q ≤ 1).`);
    L.push(`- Tokens with a Q ≤ 1 panel pool, measured or not: ${c.qLe1TokensInPanel}.`);
    L.push(`- Share (DLMM-only / all-venue routed depth) quantiles: ${Object.entries(c.shareDistribution).filter(([k]) => k.startsWith("p")).map(([k, v]) => `${k} ${pct(v as number)}`).join(", ")}.`);
    L.push(`- No Meteora DLMM route found by Jupiter: ${c.noDlmmRoute}; all-venue depth at the $100M-equivalent cap: ${c.atCap}; quote budget spent before the bracket narrowed: ${c.budgetLimited}; non-monotone router answers seen: ${c.nonMonotonic}.`, "");
    L.push(`| Share | Tokens |`, `|---|---|`);
    for (const h of c.shareDistribution.histogram) L.push(`| ${pct(h.from)}–${h.to === null ? "" : pct(h.to)} | ${h.tokens} |`);
    L.push("");
    L.push(`Tokens at ≥ 80%: ${c.exitCut80.symbols.join(", ") || "—"}`, "");
    L.push(`### Per token`, "");
    L.push(`| Token | Panel pools (Q) | All-venue routed | DLMM-only routed | Share | DLMM ref vs all ref |`, `|---|---|---|---|---|---|`);
    const rows = [...rep.cohort.rows].sort((a: any, b: any) => (b.share ?? -1) - (a.share ?? -1));
    for (const r of rows) {
      if (r.error) { L.push(`| ${r.symbol} | ${r.pools.map((p: any) => `${p.name} (${p.q})`).join("; ")} | failed: ${r.error} | | | |`); continue; }
      L.push(`| ${r.symbol} | ${r.pools.map((p: any) => `${p.name} (${p.q})`).join("; ")} | ${fmtUsd(r.all.depthUsd)} | ${fmtUsd(r.dlmm.depthUsd)} | ${pct(r.share)}${r.shareNote ? ` (${r.shareNote})` : ""} | ${r.refGap === null ? "—" : `${(r.refGap * 100).toFixed(2)}%`} |`);
    }
    L.push("");
    if (c.failures.length) { L.push(`### Failures`, ""); for (const f of c.failures) L.push(`- ${f.symbol ?? f.mint}: ${f.error}`); L.push(""); }
    if (c.unresolvedPools.length) { L.push(`### Panel pools not resolved`, ""); for (const f of c.unresolvedPools) L.push(`- ${f.name} ${f.pool}: ${f.why}`); L.push(""); }
  }
  L.push(`## Caveats`, "");
  for (const m of rep.method.caveats) L.push(`- ${m}`);
  L.push("");
  return L.join("\n");
}

// ---------------------------------------------------------------------------------------------

const method = {
  eps: EPS, sizeUsd: SIZE_USD, referenceUsd: REF_USD, maxQuotesPerRun: MAX_QUOTES, relTol: 0.03, growth: 8,
  jupiter: { base: jup.base, quote: "/swap/v1/quote (ExactIn, slippageBps 50)", dlmmLabel: DLMM_LABEL, dlmmProgram: DLMM_PROGRAM_ID },
  notes: [
    `Routed depth: the largest sale of the token whose Jupiter quote has an average price (outAmount / inAmount) ≥ reference × (1 − ε). Reference: Jupiter's quote for ~$${REF_USD} of the token through the same route set (all venues, or Meteora DLMM only via dexes="${DLMM_LABEL}"), fees included. Search: bracket by ×8 from the $${SIZE_USD} size (DLMM-only and no-DLMM runs start from the all-venue answer), then geometric bisection until the bracket is within 3% or ${MAX_QUOTES} quotes are spent. The reported depth is the largest size actually quoted within ε (a verified lower bound).`,
    `"Without DLMM": excludeDexes="${DLMM_LABEL}" (removes every DLMM pool, not just the demo pool).`,
    `Pool-only depth: TailDrop's engine (analyzeSnapshot → baselineDepth) on a live read of the pool, now. "Same floor" uses the all-venue Jupiter reference price as the engine's reference, so share = pool-only / all-venue routed compares the same price floor.`,
    `Cohort: each panel pool's token X/Y mints read from its LbPair account (RPC); the sold token is the one whose Jupiter symbol matches the panel name's base symbol (else the non-SOL/USDC/USDT side). The exit asset is the pool's SOL or USDC side (USDT → USDC; otherwise SOL). All-venue and DLMM-only runs for a token are back to back (same minute or two).`,
    `USD figures: depth × Jupiter's USD value of the reference quote (swapUsdValue / reference size), falling back to Jupiter's token price. No CoinGecko figures are used or written.`,
  ],
  caveats: [
    `Jupiter's route set is what its router indexes and will quote; it can split across venues and hop through intermediate tokens. Venues it doesn't index (or RFQ quotes that change per request) are not counted; "Meteora DLMM Pro" is a separate label and is not part of DLMM-only.`,
    `The reference is a ~$${REF_USD} quote through the same route set, fees included, so ε measures price impact beyond the small-size price; TailDrop's headline depth is all-in vs the pool spot (fees count toward ε), which is stricter. The DLMM-only reference can be worse than the all-venue one; refGap records it.`,
    `Router answers are not guaranteed monotone in size or optimal (a restricted route set occasionally quotes better than all venues); samples and nonMonotonic are recorded.`,
    `Timing: quotes are ~1 s apart; a run is ~10–14 quotes, so all-venue and DLMM-only runs of a token are about 20–30 s apart, and the cohort spans the whole run. The pool read and the Jupiter runs for a demo pool are a few minutes apart.`,
    `The cohort uses the panel's Q from its cycle (${"reports/panel-latest.json"}), not recomputed now.`,
  ],
};

async function main() {
  const { conn } = createConnection(process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com");
  if (!flag("report-only")) {
    const labels = await jup.labels();
    if (labels[DLMM_PROGRAM_ID] !== DLMM_LABEL) throw new Error(`Jupiter labels the DLMM program "${labels[DLMM_PROGRAM_ID]}", expected "${DLMM_LABEL}"`);
    log(`Jupiter label for ${DLMM_PROGRAM_ID}: "${DLMM_LABEL}"`);
    // check the LbPair mint offsets against the recorded examples
    const pm = await poolMints(conn, manifests.map((m) => m.pool));
    for (const m of manifests) {
      const x = pm.get(m.pool);
      if (!x || ![x.tokenX, x.tokenY].includes(m.soldMint) || ![x.tokenX, x.tokenY].includes(m.quoteMint)) throw new Error(`LbPair mint decode check failed for ${m.name}`);
    }
  }
  let demoRows: any[] | null = null;
  if (!flag("skip-demo") && !flag("report-only")) {
    const tokens = await jup.tokens(manifests.map((m) => m.soldMint));
    demoRows = await demo(conn, tokens);
    fs.writeFileSync(DEMO_CACHE, JSON.stringify({ at: new Date().toISOString(), rows: demoRows }, null, 1));
  } else if (fs.existsSync(DEMO_CACHE)) {
    demoRows = JSON.parse(fs.readFileSync(DEMO_CACHE, "utf8")).rows;
  }
  let cohortOut: any = null;
  if (!flag("skip-cohort")) {
    const c = await cohort(conn);
    cohortOut = { summary: summarize(c), rows: c.rows };
  }
  const rep = {
    format: "taildrop-routed-exit/1",
    generatedAt: new Date().toISOString(),
    method,
    jupiterStats: jup.stats,
    demo: demoRows,
    cohort: cohortOut,
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(rep, null, 1) + "\n");
  fs.writeFileSync(OUT_MD, markdown(rep));
  log(`wrote ${OUT_JSON} and ${OUT_MD} (${jup.stats.requests} Jupiter requests, ${jup.stats.rateLimited} rate-limited)`);
  if (cohortOut) {
    const s = cohortOut.summary;
    log(`cohort: ${s.exitCut80.tokens}/${s.measured} tokens ≥80% (Q≤1: ${s.exitCut80.qLe1Tokens}); ≥95%: ${s.exitCut95.tokens} (Q≤1: ${s.exitCut95.qLe1Tokens})`);
  }
}

main().then(() => process.exit(0), (e) => { console.error("routed-exit failed:", (e as Error).message); process.exit(1); });
