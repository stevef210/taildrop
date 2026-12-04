/**
 * Application service: joins CoinGecko market data with Solana pool state
 * and the Exit Quorum engine.
 */
import type { Connection } from "@solana/web3.js";
import { createConnection, withRpcPriority, type RpcStats } from "./data/rpc.js";
import { CoinGecko, type PoolSummary } from "./data/coingecko.js";
import { Worker } from "node:worker_threads";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { quoteRoute, SETTLEMENT } from "./route.js";
import { liquidityPassport, PASSPORT_FORMAT, type PassportContext } from "./passport.js";
import { tokenQuorum, type SolveArgs, type Summary, type CurvesArgs } from "./token.js";
import { loadPoolSnapshot, poolPrograms, DLMM_PROGRAM_ID, type PoolSnapshot } from "./data/meteora.js";
import { analyzeSnapshot, thresholdFor, verifyAnalysis, type Analysis, type AnalyzeParams } from "./analysis.js";
import { toWire } from "./fixture.js";
import type { AnalyzeJob, RecordJob } from "./token-worker.js";
import { designReinforcement } from "./architect.js";
import { buildMarket, type Side } from "./model/build.js";
import { dualDepth, quorumFromCurve } from "./engine/quorum.js";
import { marketContext } from "./context.js";
import { exitCertificate, CERT_FORMAT } from "./certificate.js";
import { SnapshotHistory } from "./history.js";
import { attributeChange } from "./attribution.js";

/**
 * Which build is running, read once at startup: the package version; the commit from Render's
 * RENDER_GIT_COMMIT, else `git rev-parse HEAD`, else "unknown"; the build time from BUILD_TIME or
 * SOURCE_DATE_EPOCH, else the web bundle's modification time, else null. Holds no secrets.
 */
export function readRelease(env: NodeJS.ProcessEnv = process.env, root = fileURLToPath(new URL("..", import.meta.url))) {
  let version = "unknown";
  try { version = String(JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version ?? "unknown"); } catch { /* unknown */ }
  const sha = (x: string | undefined) => (x && /^[0-9a-f]{7,40}$/i.test(x.trim()) ? x.trim().toLowerCase() : null);
  let gitCommit = sha(env.RENDER_GIT_COMMIT), gitCommitSource: "RENDER_GIT_COMMIT" | "git" | "unknown" = gitCommit ? "RENDER_GIT_COMMIT" : "unknown";
  if (!gitCommit) {
    try {
      gitCommit = sha(execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }));
      if (gitCommit) gitCommitSource = "git";
    } catch { /* no git in this environment */ }
  }
  let buildTime: string | null = null;
  const epoch = Number(env.SOURCE_DATE_EPOCH);
  if (env.BUILD_TIME && Number.isFinite(Date.parse(env.BUILD_TIME))) buildTime = new Date(env.BUILD_TIME).toISOString();
  else if (env.SOURCE_DATE_EPOCH && Number.isFinite(epoch)) buildTime = new Date(epoch * 1000).toISOString();
  else { try { buildTime = fs.statSync(path.join(root, "web", "dist", "index.html")).mtime.toISOString(); } catch { /* no web build */ } }
  return {
    release: version, gitCommit: gitCommit ?? "unknown", gitCommitSource, buildTime,
    startedAt: new Date().toISOString(), certificateVersion: CERT_FORMAT, passportFormat: PASSPORT_FORMAT,
  };
}

export interface AnalyzeRequest {
  pool: string;
  /** mint to sell; defaults to the CoinGecko base token */
  sell?: string;
  eps: number;
  size?: number;
  sizeUsd?: number;
  reference?: "pool" | "market";
  verify?: boolean;
  epsBasis?: "all-in" | "impact";
}

export class ExitQuorumService {
  readonly cg: CoinGecko;
  readonly conn: Connection;
  readonly rpcStats: RpcStats;
  private snaps = new Map<string, { at: number; pending: boolean; snap: Promise<PoolSnapshot> }>();
  /** CoinGecko pool summaries already seen (discovery, venue lists) — avoids refetching per analysis. */
  private known = new Map<string, { at: number; pool: PoolSummary }>();
  /** full snapshots kept for change attribution (and committed baselines) */
  readonly history = new SnapshotHistory();
  /** the running build, read once */
  readonly release = readRelease();

  private remember(pools: PoolSummary[]) {
    const at = Date.now();
    for (const p of pools) this.known.set(p.address, { at, pool: p });
    return pools;
  }

  private async cgPool(address: string): Promise<PoolSummary | null> {
    const hit = this.known.get(address);
    if (hit && Date.now() - hit.at < 120_000) return hit.pool;
    const p = await this.cg.pool(address).catch(() => null);
    if (p) this.remember([p]);
    return p;
  }

  constructor(rpcUrl = process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com", private snapshotTtlMs = 30_000) {
    this.cg = new CoinGecko();
    const { conn, stats } = createConnection(rpcUrl);
    this.conn = conn;
    this.rpcStats = stats;
  }

  snapshot(pool: string, fresh = false): Promise<PoolSnapshot> {
    const hit = this.snaps.get(pool);
    // share a load still in flight; TTL counts from when the load finished
    if (!fresh && hit && (hit.pending || Date.now() - hit.at < this.snapshotTtlMs)) return hit.snap;
    const snap = loadPoolSnapshot(this.conn, pool);
    const entry = { at: Date.now(), pending: true, snap };
    this.snaps.set(pool, entry);
    snap.then(
      (s) => { entry.at = Date.now(); entry.pending = false; this.recordHistory(s); },
      () => { if (this.snaps.get(pool) === entry) this.snaps.delete(pool); },
    );
    return snap;
  }

  async status() {
    const tier = await this.cg.getTier();
    let slot: number | null = null;
    try { slot = await this.conn.getSlot(); } catch { /* reported as null */ }
    // rpc: host only; the URL's path and query can carry an API key
    return { ...this.release, coingeckoTier: tier, coingeckoCalls: this.cg.calls, rpc: new URL(this.conn.rpcEndpoint).host, rpcStats: this.rpcStats, slot };
  }

  async analyze(req: AnalyzeRequest) {
    const t0 = Date.now();
    try {
      return await this.analyzeInner(req);
    } finally {
      console.log(`[analyze] ${req.pool} ${Date.now() - t0}ms rpc=${JSON.stringify(this.rpcStats)} cg=${this.cg.calls}`);
    }
  }

  /**
   * Exit Certificate for one sale: the analysis with SDK checks, plus the snapshot and the built
   * market, so scripts/verify-certificate.ts can re-derive Q offline. Time is fixed at a whole second.
   */
  async certificate(req: AnalyzeRequest) {
    return (await this.certify(req)).cert;
  }

  private async certify(req: AnalyzeRequest) {
    const out: { snap?: PoolSnapshot; cgName?: string } = {};
    const a = await this.analyzeInner({ ...req, verify: true }, Math.floor(Date.now() / 1000), out);
    const cert = exitCertificate(out.snap!, a, {
      sizeUsd: req.sizeUsd ?? (a.params.size !== null && a.market.soldUsd ? a.params.size * a.market.soldUsd : null),
      soldUsd: a.market.soldUsd, quoteUsd: a.market.quoteUsd,
      referenceUsed: a.market.referenceUsed as "pool" | "market",
      soldSymbol: a.tokens.sold.symbol, quoteSymbol: a.tokens.quote.symbol, poolName: out.cgName,
    });
    return { cert, a };
  }

  /**
   * Liquidity Passport: the certificate's numbers in a short versioned summary, with CoinGecko's
   * reported reserve, the token's venue coverage, the change since an earlier snapshot, and the
   * route to cash (computed only with route=1, because it reads the quote token's markets).
   */
  async passport(req: AnalyzeRequest & { route?: boolean }) {
    return (await this.passportWithCertificate(req)).passport;
  }

  /** The passport and the Exit Certificate it was built from (same chain read; the passport carries its digest). */
  async passportWithCertificate(req: AnalyzeRequest & { route?: boolean }) {
    const t0 = Date.now();
    const { cert, a } = await this.certify(req);
    const cg = await this.cgPool(req.pool).catch(() => null);
    const soldMint = cert.tokens.sold.mint, quoteMint = cert.tokens.quote.mint;
    const venues = await this.venues(soldMint).then((v) => ({ pools: v.pools.length, totalReserveUsd: v.totalReserveUsd, poolReserveUsd: v.pools.find((p) => p.address === req.pool)?.reserveUsd ?? null })).catch(() => null);
    const change = await this.changes(req).then((c) => {
      const t = c.attribution;
      if (!t) return null;
      const k = 1, d = t.delta[k];
      const parts = (["market", "fees", "lps"] as const).map((f) => [f, t.shapley[f][k]] as const).sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]));
      const u = (x: number) => (c.soldUsd ? x * c.soldUsd : x);
      return { since: t.before.fetchedAt, minutes: Number(t.observed.minutes.toFixed(1)), quorumBefore: t.before.quorum, quorumAfter: t.after.quorum,
        depthAfterWorstExitBefore: u(t.before.worstDepth[k]), depthAfterWorstExitAfter: u(t.after.worstDepth[k]), largestPart: Math.abs(d) > 1e-12 ? parts[0][0] : null };
    }).catch(() => null);
    const quoteIsCash = quoteMint in SETTLEMENT;
    let route: NonNullable<PassportContext["route"]> = { quoteIsCash, computed: false };
    if (!quoteIsCash && req.route) {
      const r = await this.route(req).catch(() => null);
      if (r && !r.settled) route = { quoteIsCash, computed: true, noSettlementRoute: r.noSettlementRoute, quorum: r.scenarios.allVenues.quorum, quorumDlmmOnly: r.scenarios.dlmm.quorum, kMax: r.kMax, bound: "conservative",
        quorumResult: r.scenarios.allVenues.quorumResult, quorumDlmmOnlyResult: r.scenarios.dlmm.quorumResult };
    }
    const qs = new URLSearchParams(Object.entries({ sell: req.sell, eps: req.eps, size: req.size, sizeUsd: req.sizeUsd, ref: req.reference === "market" ? "market" : undefined, basis: req.epsBasis === "impact" ? "impact" : undefined })
      .filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    const p = liquidityPassport(cert, a, {
      reported: cg ? { reserveUsd: cg.reserveUsd, volume24hUsd: cg.volume24hUsd } : null,
      venues, change, route, certificateUrl: `/api/certificate/${req.pool}?${qs}`,
    });
    console.log(`[passport] ${req.pool} ${Date.now() - t0}ms`);
    return { passport: p, certificate: cert };
  }

  /**
   * Architect: the least protected liquidity to add so the sale survives any k withdrawals,
   * for k = 1…kMax (the capital frontier), for the budgets around Exit Quorum (Q − 1, Q, Q + 1, Q + 3, n)
   * plus any in `ks`, and with `curve` for every k from Q − 1 to n, on the same model, threshold and
   * sale as /api/pool.
   */
  async architect(req: AnalyzeRequest & { kMax?: number; ks?: number[]; curve?: boolean }) {
    const r = await this.resolve(req);
    const nowSec = Date.now() / 1000;
    const built = buildMarket(r.snap, { side: r.side, partition: "address", unknown: "fixed", nowSec });
    const tau = thresholdFor(built, { eps: req.eps, refPrice: r.refPrice, epsBasis: req.epsBasis });
    if (r.size === undefined) throw new Error("architect needs a sale size (size or sizeUsd with a CoinGecko price)");
    const t0 = Date.now();
    const res = designReinforcement(built, tau, r.size, Math.max(1, Math.min(8, req.kMax ?? 5)), 1, {
      ks: (req.ks ?? []).filter((k) => Number.isInteger(k) && k >= 0).slice(0, 12),
      curve: !!req.curve,
    });
    console.log(`[architect] ${req.pool} ${Date.now() - t0}ms`);
    return {
      pool: req.pool, side: r.side, eps: req.eps, size: r.size, tau, refPrice: r.refPrice ?? built.spotPrice,
      // the snapshot this answer was computed on (the page compares it with the analysis it shows)
      fetchedAt: r.snap.fetchedAt,
      soldUsd: r.soldUsd, quoteUsd: r.quoteUsd, sideQuoteTotal: built.coverage.quoteTotal,
      tokens: { sold: r.sellMint, quote: r.quoteMint },
      ...res,
    };
  }

  /**
   * Why did worst-case depth and Exit Quorum change since an earlier snapshot of this pool? Splits
   * the change among market (trades), fees and LP actions, and measures each LP's own change.
   * `from` picks the earlier snapshot (the closest kept one at or before that time); by default the
   * oldest one kept in the last 24 h, else the most recent older one.
   */
  async changes(req: AnalyzeRequest & { from?: string; owners?: number }) {
    const r = await this.resolve(req);
    const now = Date.parse(r.snap.fetchedAt);
    const available = this.history.list(req.pool).filter((e) => Date.parse(e.at) < now - 60_000);
    const base = { pool: req.pool, side: r.side, soldUsd: r.soldUsd, quoteUsd: r.quoteUsd, size: r.size ?? null, tokens: { sold: r.sellMint, quote: r.quoteMint }, available: available.map((e) => ({ at: e.at, source: e.source })) };
    if (!available.length) return { ...base, from: null, attribution: null, message: "No earlier snapshot of this pool is kept on this server yet. TailDrop keeps one each time a pool is read, at most every 10 minutes: open the pool again later to see what changed." };
    if (r.size === undefined) throw new Error("change attribution needs a sale size (size or sizeUsd with a CoinGecko price)");
    let pick = available[0];
    if (req.from) {
      const t = Date.parse(req.from);
      if (!Number.isFinite(t)) throw new Error("from must be an ISO time");
      pick = [...available].reverse().find((e) => Date.parse(e.at) <= t) ?? available[0];
    } else {
      const day = available.filter((e) => Date.parse(e.at) >= now - 24 * 3.6e6);
      pick = day[0] ?? available.at(-1)!;
    }
    const A = this.history.load(pick);
    const t0 = Date.now();
    const attribution = attributeChange(A, r.snap, {
      side: r.side, eps: req.eps, size: r.size, kMax: 5, ownersMax: Math.max(0, Math.min(15, req.owners ?? 8)),
      reference: req.reference === "market" && r.refPrice ? r.refPrice : "pool",
      epsBasis: req.epsBasis,
    });
    console.log(`[changes] ${req.pool} vs ${pick.at} (${pick.source}) ${Date.now() - t0}ms`);
    return { ...base, from: { at: pick.at, source: pick.source }, attribution };
  }

  /** Quote asset dependency: the exit through the quote token's own markets to SOL / USDC / USDT. */
  async route(req: AnalyzeRequest) {
    if (!(req.eps > 0 && req.eps < 0.5)) throw new Error("eps must be between 0 and 0.5");
    const r = await this.resolve(req);
    if (r.size === undefined) throw new Error("the route needs a sale size (size or sizeUsd with a CoinGecko price)");
    const t0 = Date.now();
    const out = await quoteRoute(
      { cg: this.cg, conn: this.conn, loadSnapshot: (pool) => this.snapshot(pool), curves: (a) => this.solveInWorker(a) },
      { pool: req.pool, snap: r.snap, side: r.side, eps: req.eps, size: r.size, soldUsd: r.soldUsd, quoteUsd: r.quoteUsd },
    );
    console.log(`[route] ${req.pool} ${out.settled ? "settled" : `${out.venues.length} venues`} ${Date.now() - t0}ms`);
    return { ...out, tokens: { sold: r.sellMint, quote: r.quoteMint }, name: r.cgPool?.name ?? null };
  }

  private async resolve(req: AnalyzeRequest) {
    const [snap, cgPool] = await Promise.all([this.snapshot(req.pool), this.cgPool(req.pool)]);
    const sellMint = req.sell ?? cgPool?.baseToken ?? snap.tokenX.mint;
    if (sellMint !== snap.tokenX.mint && sellMint !== snap.tokenY.mint) throw new Error(`mint ${sellMint} is not in pool ${req.pool}`);
    const side: Side = sellMint === snap.tokenX.mint ? "sellX" : "sellY";
    const quoteMint = side === "sellX" ? snap.tokenY.mint : snap.tokenX.mint;
    let prices: Record<string, number | null> = {};
    if (cgPool) { prices[cgPool.baseToken] = cgPool.baseTokenPriceUsd; prices[cgPool.quoteToken] = cgPool.quoteTokenPriceUsd; }
    if (prices[sellMint] == null || prices[quoteMint] == null) prices = { ...prices, ...(await this.cg.tokenPrices([sellMint, quoteMint]).catch(() => ({}))) };
    const soldUsd = prices[sellMint] ?? null, quoteUsd = prices[quoteMint] ?? null;
    const marketRef = soldUsd && quoteUsd ? soldUsd / quoteUsd : undefined;
    const refPrice = req.reference === "market" ? marketRef : undefined;
    let size = req.size;
    if (size === undefined && req.sizeUsd !== undefined && soldUsd) size = req.sizeUsd / soldUsd;
    return { snap, cgPool, sellMint, quoteMint, side, soldUsd, quoteUsd, marketRef, refPrice, size };
  }

  private async analyzeInner(req: AnalyzeRequest, nowSec?: number, out?: { snap?: PoolSnapshot; cgName?: string }) {
    const [snap, cgPool] = await Promise.all([this.snapshot(req.pool), this.cgPool(req.pool)]);
    if (out) { out.snap = snap; out.cgName = cgPool?.name; }
    const sellMint = req.sell ?? cgPool?.baseToken ?? snap.tokenX.mint;
    if (sellMint !== snap.tokenX.mint && sellMint !== snap.tokenY.mint) throw new Error(`mint ${sellMint} is not in pool ${req.pool}`);
    const side: Side = sellMint === snap.tokenX.mint ? "sellX" : "sellY";
    const quoteMint = side === "sellX" ? snap.tokenY.mint : snap.tokenX.mint;

    // USD context from CoinGecko
    // USD prices: reuse the pool's own CoinGecko prices; only call the price endpoint when missing.
    let prices: Record<string, number | null> = {};
    if (cgPool) {
      prices[cgPool.baseToken] = cgPool.baseTokenPriceUsd;
      prices[cgPool.quoteToken] = cgPool.quoteTokenPriceUsd;
    }
    if (prices[sellMint] == null || prices[quoteMint] == null) {
      prices = { ...prices, ...(await this.cg.tokenPrices([sellMint, quoteMint]).catch(() => ({}))) };
    }
    const soldUsd = prices[sellMint] ?? null;
    const quoteUsd = prices[quoteMint] ?? null;
    const marketRef = soldUsd && quoteUsd ? soldUsd / quoteUsd : undefined;
    const refPrice = req.reference === "market" ? marketRef : undefined;
    let size = req.size;
    if (size === undefined && req.sizeUsd !== undefined && soldUsd) size = req.sizeUsd / soldUsd;

    const altRefs = refPrice === undefined && marketRef !== undefined ? [{ label: "CoinGecko market", price: marketRef }] : [];
    const params = { side, eps: req.eps, size, refPrice, verify: req.verify, epsBasis: req.epsBasis, nowSec, altRefs };
    // TD-14: the engine runs on the worker thread. SDK verification needs the live SDK object, so it
    // runs here, in slices that leave the event loop free (a blocking run failed the host's health check).
    const a = req.verify
      ? await verifyAnalysis(snap, await this.analyzeOffThread(snap, { ...params, verify: false, planVerify: true }), params)
      : await this.analyzeOffThread(snap, params);
    return {
      ...a,
      market: {
        coingecko: cgPool,
        soldUsd,
        quoteUsd,
        marketReference: marketRef ?? null,
        poolVsMarket: marketRef ? a.params.spotPrice / marketRef - 1 : null,
        referenceUsed: refPrice !== undefined ? "market" : "pool",
      },
      tokens: {
        sold: { mint: sellMint, symbol: side === "sellX" ? (cgPool?.baseToken === snap.tokenX.mint ? cgPool?.baseSymbol : cgPool?.quoteSymbol) : (cgPool?.baseToken === snap.tokenY.mint ? cgPool?.baseSymbol : cgPool?.quoteSymbol) },
        quote: { mint: quoteMint, symbol: cgPool ? (cgPool.baseToken === quoteMint ? cgPool.baseSymbol : cgPool.quoteSymbol) : undefined },
      },
    };
  }

  /**
   * CoinGecko market context for a pool: token risk info, top holders vs executable depth,
   * composition cross-check, recent sell sizes, volatility, holder trend, other exits.
   */
  async context(pool: string, sell?: string) {
    const [snap, cgPool] = await Promise.all([this.snapshot(pool), this.cgPoolFull(pool)]);
    const sellMint = sell ?? cgPool?.baseToken ?? snap.tokenX.mint;
    const side: Side = sellMint === snap.tokenX.mint ? "sellX" : "sellY";
    const built = buildMarket(snap, { side, partition: "address", unknown: "fixed" });
    const R = dualDepth(built.market, built.spotPrice * 0.95);
    let soldUsd: number | null = null;
    if (cgPool) {
      const quoteUsd = built.quoteToken.mint === cgPool.quoteToken ? cgPool.quoteTokenPriceUsd : cgPool.baseTokenPriceUsd;
      soldUsd = quoteUsd === null ? null : built.spotPrice * quoteUsd;
    }
    return marketContext(this.cg, { pool, snap, built, cgPool, soldUsd, depth5: R[0] ?? 0, worst1Depth5: R[1] ?? R[0] ?? 0 });
  }

  /** Pool summary with CoinGecko composition and volume breakdown (one multi call). */
  private async cgPoolFull(address: string) {
    const [p] = await this.cg.poolsMulti([address]).catch(() => [] as PoolSummary[]);
    if (p) this.remember([p]);
    return p ?? null;
  }

  /** Every CoinGecko-indexed venue for a token, marking which ones this engine models. */
  async venues(mint: string) {
    const pools = this.remember(await this.cg.tokenPools(mint));
    const total = pools.reduce((a, p) => a + (p.reserveUsd ?? 0), 0);
    return {
      mint,
      totalReserveUsd: total,
      pools: pools.map((p) => ({ ...p, supported: p.dex === "meteora", reserveShare: total > 0 ? (p.reserveUsd ?? 0) / total : null })),
    };
  }

  /** Token-level Exit Quorum across every venue the token trades on (T3). */
  async token(mint: string, eps: number, sizeUsd: number, maxDlmm = 5, include?: string) {
    return tokenQuorum(this.cg, this.conn, (pool) => this.snapshot(pool), mint, { eps, sizeUsd, maxDlmm, include: include ? [include] : undefined, solve: (a) => this.solveInWorker(a) });
  }

  /** Pool analysis on the worker thread; falls back to this thread if the worker is unavailable. */
  private async analyzeOffThread(snap: PoolSnapshot, params: AnalyzeParams): Promise<ReturnType<typeof analyzeSnapshot>> {
    if (process.env.ANALYZE_IN_WORKER === "0") return analyzeSnapshot(snap, params);
    try {
      return await this.solveInWorker({ kind: "analyze", snap: toWire(snap), params: { ...params, verify: false } });
    } catch (e) {
      console.warn(`[analyze] worker failed, analyzing on the main thread: ${(e as Error).message}`);
      return analyzeSnapshot(snap, params);
    }
  }

  /**
   * Keep the snapshot for change attribution. Encoding, JSON and gzip of a large pool took ~0.1 s of
   * main-thread CPU on a desktop and seconds on the 0.1-CPU host, so the write runs on the worker.
   */
  private recordHistory(snap: PoolSnapshot) {
    const plan = this.history.planRecord(snap);
    if (!plan) return;
    if (process.env.ANALYZE_IN_WORKER === "0") { this.history.record(snap); return; }
    // The record is posted from the snapshot's own .then, i.e. before the analysis that asked for the
    // snapshot. The worker runs jobs in order, so posting it at once made every first page load wait
    // for an encode + gzip (seconds on the 0.1-CPU host). Records wait until the worker is idle.
    this.idleRecords.push({ kind: "record", snap: toWire(snap), plan });
    if (this.idleRecords.length > 8) this.idleRecords.shift(); // a burst of scans: keep the latest
    this.scheduleIdleRecord();
  }

  private idleRecords: RecordJob[] = [];
  private idleTimer: NodeJS.Timeout | null = null;
  /** Post one queued history record once no request job has been pending for a moment. */
  private scheduleIdleRecord() {
    if (this.idleTimer || !this.idleRecords.length) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.jobs.size > 0) { this.scheduleIdleRecord(); return; }
      const job = this.idleRecords.shift();
      if (!job) return;
      this.solveInWorker(job)
        .catch((e) => console.warn(`[history] not recorded: ${(e as Error).message}`))
        .finally(() => this.scheduleIdleRecord());
    }, 1500);
    this.idleTimer.unref();
  }

  private worker: Worker | null = null;
  private jobs = new Map<number, { resolve: (s: any) => void; reject: (e: Error) => void }>();
  private nextJob = 0;

  /** Solve merged markets on a worker thread so health checks and other requests aren't blocked on a small host. */
  private solveInWorker(args: SolveArgs): Promise<Summary | null>;
  private solveInWorker(args: CurvesArgs): Promise<{ curves: number[][]; controllers: string[] }>;
  private solveInWorker(args: AnalyzeJob): Promise<ReturnType<typeof analyzeSnapshot>>;
  private solveInWorker(args: RecordJob): Promise<boolean>;
  private solveInWorker(args: SolveArgs | CurvesArgs | AnalyzeJob | RecordJob): Promise<any> {
    if (!this.worker) {
      const w = new Worker(new URL("./token-worker.ts", import.meta.url));
      w.unref();
      w.on("message", ({ id, result, error }) => {
        const job = this.jobs.get(id);
        this.jobs.delete(id);
        if (error) job?.reject(new Error(error)); else job?.resolve(result);
      });
      const fail = (e: Error) => { for (const j of this.jobs.values()) j.reject(e); this.jobs.clear(); this.worker = null; };
      w.on("error", fail);
      w.on("exit", (code) => { if (code !== 0) fail(new Error(`token worker exited (${code})`)); else this.worker = null; });
      this.worker = w;
    }
    const id = this.nextJob++;
    return new Promise((resolve, reject) => { this.jobs.set(id, { resolve, reject }); this.worker!.postMessage({ id, args }); });
  }

  /** CoinGecko cohort, restricted on chain to DLMM pools (CoinGecko's "meteora" id also covers Dynamic AMM pools). */
  async discover(minReserve: number, maxReserve: number, limit: number) {
    const pools = await this.cg.discoverCohort({ minReserve, maxReserve, limit: Math.ceil(limit * 1.15) });
    const owners = await poolPrograms(this.conn, pools.map((p) => p.address)).catch(() => null);
    const dlmm = owners ? pools.filter((p) => owners.get(p.address) === DLMM_PROGRAM_ID) : pools;
    return this.remember(dlmm.slice(0, limit));
  }

  /**
   * Cohort comparison: same USD sale size and discount on each pool.
   * Sequential to respect public RPC limits.
   */
  async compare(pools: PoolSummary[] | string[], eps: number, sizeUsd: number) {
    const rows = [];
    for (const p of pools) {
      const address = typeof p === "string" ? p : p.address;
      try {
        // background priority: a pool page opened during a scan is served first
        const r = await withRpcPriority("background", () => this.analyze({ pool: address, eps, sizeUsd }));
        rows.push(summarize(r));
      } catch (e) {
        rows.push({ pool: address, error: (e as Error).message.slice(0, 200) });
      }
    }
    return rows;
  }
}

type FullAnalysis = Analysis & { market: { coingecko: PoolSummary | null; soldUsd: number | null; quoteUsd: number | null }; tokens: { sold: { symbol?: string }; quote: { symbol?: string } } };

export function summarize(r: FullAnalysis) {
  const soldUsd = r.market.soldUsd ?? null;
  const toUsd = (q: number | undefined) => (q === undefined || soldUsd === null ? null : q * soldUsd);
  return {
    pool: r.pool,
    name: r.market.coingecko?.name ?? null,
    sold: r.tokens.sold.symbol ?? r.soldToken.mint.slice(0, 4),
    quote: r.tokens.quote.symbol ?? r.quoteToken.mint.slice(0, 4),
    reserveUsd: r.market.coingecko?.reserveUsd ?? null,
    volume24hUsd: r.market.coingecko?.volume24hUsd ?? null,
    controllers: r.controllers.count,
    hhi: r.controllers.hhi,
    topShare: r.controllers.top[0]?.share ?? null,
    size: r.params.size,
    sizeUsd: toUsd(r.params.size ?? undefined),
    baselineDepthUsd: toUsd(r.baselineDepth),
    worst1DepthUsd: toUsd(r.worstDepth[1]),
    worst2DepthUsd: toUsd(r.worstDepth[2]),
    naive1DepthUsd: toUsd(r.naiveDepth[1]),
    quorum: r.quorum,
    // Exit Quorum by the largest-LP stress test (remove the k LPs with the most sell-side liquidity),
    // on the same curve and tolerance as `quorum`; null = no break within largestLpKMax removals
    largestLpQuorum: r.params.size === null ? null : quorumFromCurve(Float64Array.from(r.naiveDepth), r.params.size),
    largestLpKMax: r.naiveDepth.length - 1,
    bounds: r.bounds,
    attributedFraction: r.coverage.attributedFraction,
    lockedShare: r.coverage.quoteTotal > 0 ? r.coverage.locked / r.coverage.quoteTotal : 0,
    reconciled: r.coverage.shareReconciliation.mismatchedBins === 0,
    activeFee: r.params.activeFee,
    // TailFacts (src/tailfacts.ts): the controller in the worst single withdrawal, and when the chain was read
    worst1Member: r.coalitions[0]?.members[0]?.id ?? null,
    fetchedAt: r.fetchedAt,
  };
}
