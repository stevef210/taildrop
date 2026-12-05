/**
 * Application service: joins CoinGecko market data with Solana pool state
 * and the Exit Quorum engine.
 */
import { PublicKey, type Connection } from "@solana/web3.js";
import { createConnection, withRpcPriority, type RpcStats } from "./data/rpc.js";
import { CoinGecko, type PoolSummary } from "./data/coingecko.js";
import { Worker } from "node:worker_threads";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readReleaseManifest, releaseManifestForStatus } from "./release-manifest.js";
import { quoteRoute, SETTLEMENT } from "./route.js";
import { markVenues } from "./venues.js";
import { liquidityPassport, PASSPORT_FORMAT, type PassportContext } from "./passport.js";
import { tokenQuorum, type SolveArgs, type Summary, type CurvesArgs } from "./token.js";
import { loadPoolSnapshot, poolPrograms, walletDlmmAccounts, DLMM_PROGRAM_ID, type PoolSnapshot } from "./data/meteora.js";
import { WALLET_LINKS_FORMAT, LINK_NOTES, presence, otherPools, accountKind, loadNexus, firstSeen, type WalletLinks, type WalletLink } from "./wallet-links.js";
import { analyzeSnapshot, thresholdFor, verifyAnalysis, type Analysis, type AnalyzeParams } from "./analysis.js";
import { toWire } from "./fixture.js";
import type { AnalyzeJob, RecordJob, DepthJob, ArchitectJob, ChangeJob, CertificateJob, AnatomyJob, AnatomyInputJob } from "./token-worker.js";
import { exitAnatomy, type AnatomyInput, type AnatomyOptions } from "./anatomy.js";
import { anatomyFor, architectFor, changeFor, certificateFor } from "./offthread.js";
import { buildMarket, type Side } from "./model/build.js";
import { dualDepth, quorumFromCurve } from "./engine/quorum.js";
import { marketContext } from "./context.js";
import { CERT_FORMAT, type CertContext } from "./certificate.js";
import { SnapshotHistory, type HistoryEntry, type RecordPlan, type ReportedAtCapture } from "./history.js";
import type { AttributionParams } from "./attribution.js";
import { SnapshotPins, evalSec, pinnedOr } from "./pins.js";
import { CertificateStore } from "./cert-store.js";
import { BusyError, HttpError, PoolTooLargeError } from "./errors.js";
import { addressKind, notAPoolError } from "./address-kind.js";

/** request jobs (not history records) the analysis worker may have queued before new ones get 503 (env MAX_WORKER_QUEUE) */
export const maxWorkerQueue = () => { const v = Number(process.env.MAX_WORKER_QUEUE); return Number.isFinite(v) && v > 0 ? v : 12; };
/** how long a pool found too large is refused without reading it again */
const TOO_LARGE_TTL_MS = 10 * 60_000;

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
  /** the snapshot to use: the `fetchedAt` of an earlier /api/pool answer (every tab of one page view reads the same state) */
  at?: string;
  /** evidence (certificate, passport, Strengthen, What changed): an expired `at` is a 409, not a newer read */
  evidence?: boolean;
}

/** USD prices and CoinGecko's pool summary for one snapshot, taken once and reused by every request on it. */
interface Valuation { cgPool: PoolSummary | null; prices: Record<string, number | null>; at: string }

/** CoinGecko's reported reserve and prices, as kept with a history snapshot. */
function reportedOf(v: Valuation | null | undefined): ReportedAtCapture | null {
  const p = v?.cgPool;
  return p ? { at: v!.at, reserveUsd: p.reserveUsd, baseToken: p.baseToken, baseTokenPriceUsd: p.baseTokenPriceUsd, quoteToken: p.quoteToken, quoteTokenPriceUsd: p.quoteTokenPriceUsd } : null;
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
  /** recent reads per pool, so the tabs of one page view use one state (src/pins.ts) */
  readonly pins = new SnapshotPins<PoolSnapshot>();
  private valuations = new WeakMap<PoolSnapshot, Promise<Valuation>>();
  /** worst-case depth curves of kept history files (immutable), by file and threshold rule */
  private depthCache = new Map<string, { worstDepth: number[]; spot: number; tau: number; sideQuote: number; controllers: number }>();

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

  /** pools refused as too large, so a repeated request does not download them again */
  private tooLarge = new Map<string, { at: number; error: PoolTooLargeError }>();

  snapshot(pool: string, fresh = false): Promise<PoolSnapshot> {
    const big = this.tooLarge.get(pool);
    if (big && Date.now() - big.at < TOO_LARGE_TTL_MS) return Promise.reject(big.error);
    const hit = this.snaps.get(pool);
    // share a load still in flight; TTL counts from when the load finished
    if (!fresh && hit && (hit.pending || Date.now() - hit.at < this.snapshotTtlMs)) return hit.snap;
    const snap = loadPoolSnapshot(this.conn, pool).catch((e) => this.explainNotAPool(pool, e));
    const entry = { at: Date.now(), pending: true, snap };
    this.snaps.set(pool, entry);
    snap.then(
      (s) => { entry.at = Date.now(); entry.pending = false; this.pins.add(s); this.recordHistory(s); },
      (e) => {
        if (this.snaps.get(pool) === entry) this.snaps.delete(pool);
        if (e instanceof PoolTooLargeError) this.tooLarge.set(pool, { at: Date.now(), error: e });
      },
    );
    return snap;
  }

  /**
   * A failed read of an address that is not a DLMM pool (a token mint, a wallet, nothing at all) becomes a
   * plain answer (src/address-kind.ts) instead of the decoder's error; any other failure is rethrown as is.
   */
  private async explainNotAPool(pool: string, e: unknown): Promise<never> {
    if (e instanceof HttpError) throw e;
    let info: Awaited<ReturnType<Connection["getAccountInfo"]>> | undefined;
    try { info = await this.conn.getAccountInfo(new PublicKey(pool), "confirmed"); } catch { throw e; }
    const kind = addressKind(info ? { owner: info.owner.toBase58(), data: info.data } : null, DLMM_PROGRAM_ID);
    throw notAPoolError(pool, kind, info?.owner.toBase58() ?? null) ?? e;
  }

  /**
   * The snapshot a request asked for by `at` (an earlier /api/pool answer's fetchedAt) while it is
   * still pinned, else the current read. `pinned` is null when no `at` was given, false when the
   * asked-for read is gone and a newer one was used.
   */
  async read(pool: string, at?: string, evidence = false): Promise<{ snap: PoolSnapshot; at?: string }> {
    // evidence for a read that is no longer pinned: 409, never a silent newer read (SnapshotExpiredError)
    return { snap: await pinnedOr(this.pins, pool, at, evidence, () => this.snapshot(pool)), at };
  }

  /** Prices for a snapshot, fetched once per read and then reused, so every tab values one read the same way. */
  private valuation(snap: PoolSnapshot, cgP?: Promise<PoolSummary | null>): Promise<Valuation> {
    const hit = this.valuations.get(snap);
    if (hit) return hit;
    const v = (async () => {
      const cgPool = await (cgP ?? this.cgPool(snap.pool)).catch(() => null);
      let prices: Record<string, number | null> = {};
      if (cgPool) { prices[cgPool.baseToken] = cgPool.baseTokenPriceUsd; prices[cgPool.quoteToken] = cgPool.quoteTokenPriceUsd; }
      const mints = [snap.tokenX.mint, snap.tokenY.mint];
      if (mints.some((m) => prices[m] == null)) prices = { ...prices, ...(await this.cg.tokenPrices(mints).catch(() => ({}))) };
      return { cgPool, prices, at: new Date().toISOString() };
    })();
    this.valuations.set(snap, v);
    // an incomplete valuation (CoinGecko unavailable) is not kept: the next request tries again
    v.then((x) => { if (!x.cgPool && mints2(snap).some((m) => x.prices[m] == null)) this.valuations.delete(snap); }, () => this.valuations.delete(snap));
    return v;
  }

  /** Which read and clock a response was computed on (shown with the results). */
  private stamp(snap: PoolSnapshot, at: string | undefined, v?: Valuation | null) {
    return {
      fetchedAt: snap.fetchedAt, slot: snap.slots.pair, slots: snap.slots, evaluatedAtSec: evalSec(snap),
      pricedAt: v?.at ?? null, requested: at ?? null, pinned: at ? snap.fetchedAt === at : null,
    };
  }

  async status() {
    const tier = await this.cg.getTier();
    let slot: number | null = null;
    try { slot = await this.conn.getSlot(); } catch { /* reported as null */ }
    // rpc: host only; the URL's path and query can carry an API key
    // releaseManifest: scripts/release-manifest.ts output at the repository root (written by the npm build
    // step), known fields only, checked against the running commit: its test results are shown only when
    // they were produced for this commit, else check.note says why (e.g. "manifest is for another commit").
    // null when the build wrote none.
    const releaseManifest = releaseManifestForStatus(readReleaseManifest(fileURLToPath(new URL("..", import.meta.url))), this.release.gitCommit);
    return { ...this.release, coingeckoTier: tier, coingeckoCalls: this.cg.calls, rpc: new URL(this.conn.rpcEndpoint).host, rpcStats: this.rpcStats, slot, releaseManifest };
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
    // time: the read's own, in whole seconds (evalSec), the same as the page that links to it
    const a = await this.analyzeInner({ ...req, verify: true, evidence: true }, undefined, out);
    const ctx: CertContext = {
      sizeUsd: req.sizeUsd ?? (a.params.size !== null && a.market.soldUsd ? a.params.size * a.market.soldUsd : null),
      soldUsd: a.market.soldUsd, quoteUsd: a.market.quoteUsd,
      referenceUsed: a.market.referenceUsed as "pool" | "market",
      soldSymbol: a.tokens.sold.symbol, quoteSymbol: a.tokens.quote.symbol, poolName: out.cgName,
    };
    const snap = out.snap!;
    const fresh = await this.offThread<ReturnType<typeof certificateFor>>(
      { kind: "certificate", snap: toWire(snap), analysis: a, ctx } satisfies CertificateJob,
      () => certificateFor(snap, a, ctx),
    );
    // the same read and scenario get the same file (and digest), so the page's certificate download and
    // the certificate its passport names agree; see CertificateStore.settle
    const key = JSON.stringify([req.pool, snap.fetchedAt, a.tokens.sold.mint, req.eps, a.params.size, req.reference ?? "pool", req.epsBasis ?? "all-in"]);
    const { cert } = this.certs.settle(key, fresh.pool.address, fresh);
    return { cert, a, snap };
  }

  /** recent certificates by digest, so a passport's certificate link can return the exact file it names */
  readonly certs = new CertificateStore();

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
    const { cert, a, snap } = await this.certify(req);
    // CoinGecko's records, with when they were observed (a cached response keeps its first fetch time)
    const cgObs = await this.cg.observe(() => this.cg.pool(req.pool)).catch(() => null);
    const cg = cgObs?.value ?? null;
    const pricedAt = await Promise.resolve(this.valuations.get(snap)).then((v) => v?.at ?? null, () => null);
    const soldMint = cert.tokens.sold.mint, quoteMint = cert.tokens.quote.mint;
    const venuesObs = await this.cg.observe(() => this.venues(soldMint)).catch(() => null);
    const venues = venuesObs ? { pools: venuesObs.value.pools.length, totalReserveUsd: venuesObs.value.totalReserveUsd, poolReserveUsd: venuesObs.value.pools.find((p) => p.address === req.pool)?.reserveUsd ?? null } : null;
    let changeRefs: NonNullable<NonNullable<PassportContext["provenance"]>["change"]> | null = null;
    const change = await this.changes(req).then((c) => {
      const t = c.attribution;
      if (!t) return null;
      changeRefs = {
        earlier: { fetchedAt: t.before.fetchedAt, slot: t.before.slots?.pair ?? null, source: c.from?.source ?? null },
        later: { fetchedAt: t.after.fetchedAt, slot: t.after.slots?.pair ?? null },
      };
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
    // the link names this certificate: the server returns the same file while it keeps it (CertificateStore),
    // else a fresh one from the same read if it is still pinned (`at`), else from a new read
    qs.set("at", cert.snapshotRead.fetchedAt);
    qs.set("digest", cert.digest);
    const p = liquidityPassport(cert, a, {
      reported: cg ? { reserveUsd: cg.reserveUsd, volume24hUsd: cg.volume24hUsd } : null,
      venues, change, route, certificateUrl: `/api/certificate/${req.pool}?${qs}`,
      provenance: { reportedObservedAt: cgObs?.observedAt.newest ?? null, pricesObservedAt: pricedAt, venuesObservedAt: venuesObs?.observedAt ?? null, change: changeRefs },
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
  async architect(req: AnalyzeRequest & { kMax?: number; ks?: number[]; curve?: boolean; buffer?: number }) {
    const r = await this.resolve({ ...req, evidence: true });
    if (r.size === undefined) throw new Error("architect needs a sale size (size or sizeUsd with a CoinGecko price)");
    const params = {
      side: r.side, nowSec: evalSec(r.snap), eps: req.eps, refPrice: r.refPrice, epsBasis: req.epsBasis, size: r.size,
      kMax: Math.max(1, Math.min(8, req.kMax ?? 5)),
      opts: { ks: (req.ks ?? []).filter((k) => Number.isInteger(k) && k >= 0).slice(0, 12), curve: !!req.curve, ...(req.buffer ? { buffer: req.buffer } : {}) },
    };
    const t0 = Date.now();
    const { tau, spotPrice, sideQuoteTotal, ms, res } = await this.offThread<ReturnType<typeof architectFor>>(
      { kind: "architect", snap: toWire(r.snap), params } satisfies ArchitectJob,
      () => architectFor(r.snap, params),
    );
    console.log(`[architect] ${req.pool} ${ms}ms (${Date.now() - t0}ms with the queue)`);
    return {
      pool: req.pool, side: r.side, eps: req.eps, size: r.size, tau, refPrice: r.refPrice ?? spotPrice,
      // the snapshot this answer was computed on (the page compares it with the analysis it shows)
      fetchedAt: r.snap.fetchedAt,
      soldUsd: r.soldUsd, quoteUsd: r.quoteUsd, sideQuoteTotal,
      tokens: { sold: r.sellMint, quote: r.quoteMint },
      snapshot: this.stamp(r.snap, req.at, r.val),
      ...res,
    };
  }

  /**
   * Exit Anatomy (src/anatomy.ts): how many withdrawal coalitions stop the sale, which wallets every
   * failing coalition shares, how far the largest-LP stress test's pick is from failing, and what
   * protecting existing liquidity would do. Same model, threshold and sale as /api/pool.
   */
  async anatomy(req: AnalyzeRequest & { maxNodes?: number }) {
    const r = await this.resolve(req);
    if (r.size === undefined) throw new Error("the anatomy needs a sale size (size or sizeUsd with a CoinGecko price)");
    const symOf = (mint: string) => (r.cgPool ? (r.cgPool.baseToken === mint ? r.cgPool.baseSymbol : r.cgPool.quoteToken === mint ? r.cgPool.quoteSymbol : undefined) : undefined) ?? mint.slice(0, 4);
    const params = {
      side: r.side, nowSec: evalSec(r.snap), eps: req.eps, refPrice: r.refPrice, epsBasis: req.epsBasis, size: r.size,
      sizeUsd: req.sizeUsd ?? (r.soldUsd ? r.size * r.soldUsd : null), soldUsd: r.soldUsd, quoteUsd: r.quoteUsd,
      soldSymbol: symOf(r.sellMint), quoteSymbol: symOf(r.quoteMint),
      opts: { maxNodes: req.maxNodes, maxMs: 6000 },
    };
    const t0 = Date.now();
    const res = await this.offThread<ReturnType<typeof anatomyFor>>({ kind: "anatomy", snap: toWire(r.snap), params } satisfies AnatomyJob, () => anatomyFor(r.snap, params));
    console.log(`[anatomy] ${req.pool} ${res.ms}ms (${Date.now() - t0}ms with the queue)`);
    return { pool: req.pool, source: "live" as const, fetchedAt: r.snap.fetchedAt, tokens: { sold: r.sellMint, quote: r.quoteMint }, snapshot: this.stamp(r.snap, req.at, r.val), ...res };
  }

  /** each wallet's DLMM accounts across all pools, kept 10 minutes (one getProgramAccounts call per wallet) */
  private walletAccounts = new Map<string, { at: number; v: Promise<Awaited<ReturnType<typeof walletDlmmAccounts>> & { readAt: string }> }>();
  private walletAccountsOf(wallet: string) {
    const hit = this.walletAccounts.get(wallet);
    if (hit && Date.now() - hit.at < 10 * 60_000) return hit.v;
    const v = walletDlmmAccounts(this.conn, wallet).then((r) => ({ ...r, readAt: new Date().toISOString() }));
    this.walletAccounts.set(wallet, { at: Date.now(), v });
    v.catch(() => this.walletAccounts.delete(wallet));
    return v;
  }

  /**
   * Wallet links (src/wallet-links.ts) for wallets of one pool, live: each wallet in this pool's kept
   * reads and the current read, the other DLMM pools it holds liquidity in now, its account kind
   * and its Nexus study entry. Reads at most the oldest and the five newest kept snapshots.
   */
  async walletLinks(req: { pool: string; wallets: string[] }): Promise<WalletLinks> {
    const current = await this.snapshot(req.pool);
    const kept = this.history.list(req.pool).filter((e) => Date.parse(e.at) < Date.parse(current.fetchedAt) - 60_000);
    const pick = kept.length > 6 ? [kept[0], ...kept.slice(-5)] : kept;
    const reads = [
      ...pick.map((e) => { try { return { at: e.at, source: e.source, slot: e.slot ?? null, snap: this.history.load(e) }; } catch { return null; } }).filter((x): x is NonNullable<typeof x> => !!x),
      { at: current.fetchedAt, source: "current" as const, slot: current.slots.pair, snap: current },
    ];
    const accounts = await Promise.all(req.wallets.map((w) => this.walletAccountsOf(w).catch((e) => { console.warn(`[wallet-links] ${w}: ${(e as Error).message}`); return null; })));
    const otherIds = [...new Set(accounts.flatMap((a) => a?.accounts.map((x) => x.pool) ?? []))].filter((p) => p !== req.pool);
    const names = new Map<string, string>();
    for (let i = 0; i < otherIds.length; i += 50) {
      const got = await this.cg.poolsMulti(otherIds.slice(i, i + 50)).catch(() => [] as PoolSummary[]);
      for (const p of got) names.set(p.address, p.name);
    }
    let owners: Array<string | null | undefined> = req.wallets.map(() => undefined);
    try {
      const infos = await this.conn.getMultipleAccountsInfo(req.wallets.map((w) => new PublicKey(w)), { dataSlice: { offset: 0, length: 0 } });
      owners = infos.map((i) => (i ? i.owner.toBase58() : null));
    } catch { /* account kind unknown */ }
    const nexus = loadNexus();
    const wallets: WalletLink[] = req.wallets.map((id, i) => {
      const here = presence(reads, id);
      const a = accounts[i];
      return {
        id, account: accountKind(owners[i], PublicKey.isOnCurve(new PublicKey(id).toBytes())), here, firstSeen: firstSeen(here),
        elsewhere: a ? { at: a.readAt, slot: a.slot, pools: otherPools(a.accounts, req.pool, names) } : null,
        nexus: nexus.byOwner.get(id) ?? null,
      };
    });
    return {
      format: WALLET_LINKS_FORMAT, pool: req.pool, source: "live", computedAt: new Date().toISOString(), wallets,
      nexusStudy: nexus.byOwner.size ? { at: nexus.at, pools: nexus.pools, listed: nexus.byOwner.size, minShare: nexus.minShare, complete: nexus.complete } : null,
      notes: LINK_NOTES,
    };
  }

  /** Exit Anatomy of a recorded certificate's market and sale, off the event loop (no Solana or CoinGecko call). */
  anatomyOfInput(input: AnatomyInput, opts: AnatomyOptions) {
    return this.offThread<ReturnType<typeof exitAnatomy>>({ kind: "anatomy-input", input, opts } satisfies AnatomyInputJob, () => exitAnatomy(input, opts));
  }

  /**
   * Why did worst-case depth and Exit Quorum change since an earlier snapshot of this pool? Splits
   * the change among market (trades), fees and LP actions, and measures each LP's own change.
   * `from` picks the earlier snapshot (the closest kept one at or before that time); by default the
   * oldest one kept in the last 24 h, else the most recent older one.
   */
  async changes(req: AnalyzeRequest & { from?: string; owners?: number }) {
    const r = await this.resolve({ ...req, evidence: true });
    const now = Date.parse(r.snap.fetchedAt);
    const available = this.history.list(req.pool).filter((e) => Date.parse(e.at) < now - 60_000);
    const info = (e: HistoryEntry) => ({ at: e.at, source: e.source, slot: e.slot ?? null, reported: e.reported ?? null });
    const base = {
      pool: req.pool, side: r.side, soldUsd: r.soldUsd, quoteUsd: r.quoteUsd, size: r.size ?? null, tokens: { sold: r.sellMint, quote: r.quoteMint },
      available: available.map(info),
      snapshot: this.stamp(r.snap, req.at, r.val),
      /** CoinGecko's reported reserve and prices for the current read (compare with `from.reported`) */
      reportedNow: reportedOf(r.val),
      /** every kept snapshot is stored as raw chain state and re-evaluated by the running build */
      model: { release: this.release.release, gitCommit: this.release.gitCommit },
    };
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
    const params: AttributionParams = {
      side: r.side, eps: req.eps, size: r.size, kMaxAuto: 64, ownersMax: Math.max(0, Math.min(15, req.owners ?? 8)),
      reference: req.reference === "market" && r.refPrice ? r.refPrice : "pool",
      epsBasis: req.epsBasis,
    };
    const t0 = Date.now();
    const { attribution, ms } = await this.offThread<ReturnType<typeof changeFor>>(
      { kind: "change", a: toWire(A), b: toWire(r.snap), params } satisfies ChangeJob,
      () => changeFor(A, r.snap, params),
    );
    console.log(`[changes] ${req.pool} vs ${pick.at} (${pick.source}) ${ms}ms (${Date.now() - t0}ms with the queue)`);
    return { ...base, from: info(pick), attribution };
  }

  /**
   * R_0…R_64 and Exit Quorum of each kept earlier snapshot of this pool (the newest 12, at least a
   * minute older than the read), on the same threshold rule and sale as /api/changes. History files
   * never change, so each curve is computed once (on the worker) and reused.
   */
  async changesSeries(req: AnalyzeRequest & { limit?: number }) {
    const r = await this.resolve(req);
    if (r.size === undefined) throw new Error("the series needs a sale size (size or sizeUsd with a CoinGecko price)");
    const now = Date.parse(r.snap.fetchedAt);
    const entries = this.history.list(req.pool).filter((e) => Date.parse(e.at) < now - 60_000).slice(-Math.max(1, Math.min(24, req.limit ?? 12)));
    const params: AttributionParams & { kMax: number } = {
      side: r.side, eps: req.eps, size: r.size, kMax: 100_000,
      reference: req.reference === "market" && r.refPrice ? r.refPrice : "pool", epsBasis: req.epsBasis,
    };
    const t0 = Date.now();
    const points = [];
    for (const e of entries) {
      const key = JSON.stringify([e.file, params.side, params.eps, params.reference, params.epsBasis ?? "all-in"]);
      let d = this.depthCache.get(key);
      if (!d) {
        d = await this.depthOf(e.file, params);
        this.depthCache.set(key, d);
        if (this.depthCache.size > 300) this.depthCache.delete(this.depthCache.keys().next().value!);
      }
      points.push({
        at: e.at, source: e.source, slot: e.slot ?? null, reported: e.reported ?? null,
        worstDepth: d.worstDepth.slice(0, 65), quorum: quorumFromCurve(Float64Array.from(d.worstDepth), r.size), spot: d.spot, tau: d.tau, sideQuote: d.sideQuote, controllers: d.controllers,
      });
    }
    console.log(`[series] ${req.pool} ${points.length} points ${Date.now() - t0}ms`);
    return {
      pool: req.pool, side: r.side, size: r.size, soldUsd: r.soldUsd, quoteUsd: r.quoteUsd,
      snapshot: this.stamp(r.snap, req.at, r.val), model: { release: this.release.release, gitCommit: this.release.gitCommit },
      points,
      note: "Each kept snapshot is raw chain state, re-evaluated now by this build at its own read time. The sale is held fixed in sold-token units; with the CoinGecko reference, every point uses the current reference price.",
    };
  }

  private async depthOf(file: string, params: AttributionParams & { kMax: number }) {
    const job: DepthJob = { kind: "depth", file, params };
    if (process.env.ANALYZE_IN_WORKER === "0") {
      const { stateDepth } = await import("./attribution.js");
      const { loadSnapshotFile } = await import("./history.js");
      return stateDepth(loadSnapshotFile(file), params);
    }
    return this.solveInWorker(job);
  }

  /** Quote asset dependency: the exit through the quote token's own markets to SOL / USDC / USDT. */
  async route(req: AnalyzeRequest) {
    if (!(req.eps > 0 && req.eps < 0.5)) throw new Error("eps must be between 0 and 0.5");
    const r = await this.resolve(req);
    if (r.size === undefined) throw new Error("the route needs a sale size (size or sizeUsd with a CoinGecko price)");
    const t0 = Date.now();
    const out = await quoteRoute(
      { cg: this.cg, conn: this.conn, loadSnapshot: (pool) => this.snapshot(pool), curves: (a) => this.solveInWorker(a) },
      // leg 1 on the page's scenario: the pinned read's time, its reference and its fee basis
      { pool: req.pool, snap: r.snap, side: r.side, eps: req.eps, size: r.size, soldUsd: r.soldUsd, quoteUsd: r.quoteUsd, nowSec: evalSec(r.snap), refPrice: r.refPrice, epsBasis: req.epsBasis },
    );
    console.log(`[route] ${req.pool} ${out.settled ? "settled" : `${out.venues.length} venues`} ${Date.now() - t0}ms`);
    return { ...out, tokens: { sold: r.sellMint, quote: r.quoteMint }, name: r.cgPool?.name ?? null, snapshot: this.stamp(r.snap, req.at, r.val) };
  }

  private async resolve(req: AnalyzeRequest) {
    const cgP = req.at ? undefined : this.cgPool(req.pool);
    const { snap } = await this.read(req.pool, req.at, req.evidence);
    const val = await this.valuation(snap, cgP);
    const cgPool = val.cgPool;
    const sellMint = req.sell ?? cgPool?.baseToken ?? snap.tokenX.mint;
    if (sellMint !== snap.tokenX.mint && sellMint !== snap.tokenY.mint) throw new Error(`mint ${sellMint} is not in pool ${req.pool}`);
    const side: Side = sellMint === snap.tokenX.mint ? "sellX" : "sellY";
    const quoteMint = side === "sellX" ? snap.tokenY.mint : snap.tokenX.mint;
    const prices = val.prices;
    const soldUsd = prices[sellMint] ?? null, quoteUsd = prices[quoteMint] ?? null;
    const marketRef = soldUsd && quoteUsd ? soldUsd / quoteUsd : undefined;
    const refPrice = req.reference === "market" ? marketRef : undefined;
    let size = req.size;
    if (size === undefined && req.sizeUsd !== undefined && soldUsd) size = req.sizeUsd / soldUsd;
    return { snap, cgPool, val, sellMint, quoteMint, side, soldUsd, quoteUsd, marketRef, refPrice, size };
  }

  private async analyzeInner(req: AnalyzeRequest, nowSec?: number, out?: { snap?: PoolSnapshot; cgName?: string }) {
    // a fresh read: ask CoinGecko in parallel; a pinned read already has its valuation
    const cgP = req.at ? undefined : this.cgPool(req.pool);
    const { snap } = await this.read(req.pool, req.at, req.evidence);
    const val = await this.valuation(snap, cgP);
    const cgPool = val.cgPool;
    // fees and locks are evaluated at the read's own time, the same instant for every tab
    nowSec ??= evalSec(snap);
    if (out) { out.snap = snap; out.cgName = cgPool?.name; }
    const sellMint = req.sell ?? cgPool?.baseToken ?? snap.tokenX.mint;
    if (sellMint !== snap.tokenX.mint && sellMint !== snap.tokenY.mint) throw new Error(`mint ${sellMint} is not in pool ${req.pool}`);
    const side: Side = sellMint === snap.tokenX.mint ? "sellX" : "sellY";
    const quoteMint = side === "sellX" ? snap.tokenY.mint : snap.tokenX.mint;

    // USD context from CoinGecko
    // USD prices: reuse the pool's own CoinGecko prices; only call the price endpoint when missing.
    const prices = val.prices;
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
      snapshot: this.stamp(snap, req.at, val),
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
  async context(pool: string, sell?: string, at?: string) {
    const [{ snap }, cgPool] = await Promise.all([this.read(pool, at), this.cgPoolFull(pool)]);
    const sellMint = sell ?? cgPool?.baseToken ?? snap.tokenX.mint;
    const side: Side = sellMint === snap.tokenX.mint ? "sellX" : "sellY";
    const built = buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec: evalSec(snap) });
    const R = dualDepth(built.market, built.spotPrice * 0.95);
    let soldUsd: number | null = null;
    if (cgPool) {
      const quoteUsd = built.quoteToken.mint === cgPool.quoteToken ? cgPool.quoteTokenPriceUsd : cgPool.baseTokenPriceUsd;
      soldUsd = quoteUsd === null ? null : built.spotPrice * quoteUsd;
    }
    const ctx = await marketContext(this.cg, { pool, snap, built, cgPool, soldUsd, depth5: R[0] ?? 0, worst1Depth5: R[1] ?? R[0] ?? 0 });
    return { ...ctx, snapshot: this.stamp(snap, at) };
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
    // CoinGecko's "meteora" also labels Dynamic AMM pools: the owner program decides (one batched account read,
    // Meteora-labelled pools only). If that read fails, the label decides and each pool says so (src/venues.ts).
    const meteora = pools.filter((p) => p.dex.startsWith("meteora")).map((p) => p.address);
    const owners = meteora.length ? await poolPrograms(this.conn, meteora).catch(() => null) : null;
    return { mint, ...markVenues(pools, (a) => (owners?.has(a) ? owners.get(a) === DLMM_PROGRAM_ID : undefined)) };
  }

  /** Token-level Exit Quorum across every venue the token trades on (T3). */
  async token(mint: string, eps: number, sizeUsd: number, maxDlmm = 5, include?: string) {
    return tokenQuorum(this.cg, this.conn, (pool) => this.snapshot(pool), mint, { eps, sizeUsd, maxDlmm, include: include ? [include] : undefined, solve: (a) => this.solveInWorker(a) });
  }

  /** A src/offthread.ts job on the worker thread; `inline` runs it here with ANALYZE_IN_WORKER=0 or if the worker fails. */
  private async offThread<T>(job: ArchitectJob | ChangeJob | CertificateJob | AnatomyJob | AnatomyInputJob, inline: () => T): Promise<T> {
    if (process.env.ANALYZE_IN_WORKER === "0") return inline();
    try {
      return await this.solveInWorker(job) as T;
    } catch (e) {
      // a job's own error, or a full queue: never re-run on this thread
      if ((e as { fromJob?: boolean }).fromJob || e instanceof BusyError) throw e;
      console.warn(`[${job.kind}] worker failed, running on the main thread: ${(e as Error).message}`);
      return inline();
    }
  }

  /** Pool analysis on the worker thread; falls back to this thread if the worker is unavailable. */
  private async analyzeOffThread(snap: PoolSnapshot, params: AnalyzeParams): Promise<ReturnType<typeof analyzeSnapshot>> {
    if (process.env.ANALYZE_IN_WORKER === "0") return analyzeSnapshot(snap, params);
    try {
      return await this.solveInWorker({ kind: "analyze", snap: toWire(snap), params: { ...params, verify: false } });
    } catch (e) {
      if ((e as { fromJob?: boolean }).fromJob || e instanceof BusyError) throw e;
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
    if (process.env.ANALYZE_IN_WORKER === "0") {
      // the request that read it asks for its valuation right after; keep CoinGecko's figures with it
      setTimeout(() => { void Promise.resolve(this.valuations.get(snap)).catch(() => null).then((v) => this.history.record(snap, reportedOf(v))); }, 0);
      return;
    }
    // The record is posted from the snapshot's own .then, i.e. before the analysis that asked for the
    // snapshot. The worker runs jobs in order, so posting it at once made every first page load wait
    // for an encode + gzip (seconds on the 0.1-CPU host). Records wait until the worker is idle.
    this.idleRecords.push({ snap, plan });
    if (this.idleRecords.length > 8) this.idleRecords.shift(); // a burst of scans: keep the latest
    this.scheduleIdleRecord();
  }

  private idleRecords: Array<{ snap: PoolSnapshot; plan: RecordPlan }> = [];
  private idleTimer: NodeJS.Timeout | null = null;
  /** Post one queued history record once no request job has been pending for a moment. */
  private scheduleIdleRecord() {
    if (this.idleTimer || !this.idleRecords.length) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.jobs.size > 0) { this.scheduleIdleRecord(); return; }
      const next = this.idleRecords.shift();
      if (!next) return;
      // CoinGecko's reported reserve and prices for this read, if the request that read it priced it
      Promise.resolve(this.valuations.get(next.snap)).catch(() => null)
        .then((v) => this.solveInWorker({ kind: "record", snap: toWire(next.snap), plan: { ...next.plan, reported: reportedOf(v) } } as RecordJob))
        .catch((e) => console.warn(`[history] not recorded: ${(e as Error).message}`))
        .finally(() => this.scheduleIdleRecord());
    }, 1500);
    this.idleTimer.unref();
  }

  private worker: Worker | null = null;
  private jobs = new Map<number, { resolve: (s: any) => void; reject: (e: Error) => void }>();
  private nextJob = 0;

  /** Jobs on (or queued for) the worker thread, and the limit past which new requests are refused. */
  workerQueue() { return { queued: this.jobs.size, limit: maxWorkerQueue() }; }
  /** A BusyError when the worker queue is full (checked by the server before a request starts any work). */
  busy(): BusyError | null {
    const { queued, limit } = this.workerQueue();
    return queued >= limit ? new BusyError(queued, limit) : null;
  }

  /** Solve merged markets on a worker thread so health checks and other requests aren't blocked on a small host. */
  private solveInWorker(args: SolveArgs): Promise<Summary | null>;
  private solveInWorker(args: CurvesArgs): Promise<{ curves: number[][]; controllers: string[] }>;
  private solveInWorker(args: AnalyzeJob): Promise<ReturnType<typeof analyzeSnapshot>>;
  private solveInWorker(args: RecordJob): Promise<boolean>;
  private solveInWorker(args: DepthJob): Promise<{ worstDepth: number[]; quorum: number | null; spot: number; tau: number; sideQuote: number; controllers: number }>;
  private solveInWorker(args: ArchitectJob | ChangeJob | CertificateJob | AnatomyJob | AnatomyInputJob): Promise<unknown>;
  private solveInWorker(args: SolveArgs | CurvesArgs | AnalyzeJob | RecordJob | DepthJob | ArchitectJob | ChangeJob | CertificateJob | AnatomyJob | AnatomyInputJob): Promise<any> {
    // hard cap: requests already running may add jobs past the admission limit, but not without bound
    if ((args as { kind?: string }).kind !== "record" && this.jobs.size >= 2 * maxWorkerQueue()) return Promise.reject(new BusyError(this.jobs.size, 2 * maxWorkerQueue()));
    if (!this.worker) {
      const w = new Worker(new URL("./token-worker.ts", import.meta.url));
      w.unref();
      w.on("message", ({ id, result, error }) => {
        const job = this.jobs.get(id);
        this.jobs.delete(id);
        // an error the job itself threw (bad input, no solution): rethrown as is, never re-run on this thread
        if (error) job?.reject(Object.assign(new Error(error), { fromJob: true })); else job?.resolve(result);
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

const mints2 = (s: PoolSnapshot) => [s.tokenX.mint, s.tokenY.mint];
