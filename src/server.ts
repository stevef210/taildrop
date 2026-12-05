import "dotenv/config";
import express from "express";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { ExitQuorumService } from "./service.js";
import { SnapshotExpiredError } from "./pins.js";
import { cohortFacts, panelInputs, TAILFACTS_VERSION, type TailFact } from "./tailfacts.js";
import { marketFromPools, tickerItems, tickerPools, TICKER_VERSION, type TickerBody, type TickerMarket } from "./ticker.js";
import { MAX_CACHE_AGE_MS } from "./data/coingecko.js";
import { poolAssetTags, type PoolAssetTags } from "./asset-kind.js";
import { mountXRoutes } from "./xpost/routes.js";
import { allDiscoveries, DISCOVERY_FORMAT, type Discovery, type RecordingFiles } from "./discovery.js";
import { parseDiscoveryPath, resolveDiscovery } from "./discovery-id.js";
import { QueryCheck, RateBudget, InflightDedupe, checked, dedupeKey, scenario, KMAX_RANGE, MAX_SIZE_USD } from "./api-guard.js";
import { HttpError, PoolTooLargeError } from "./errors.js";
import { anatomyInputFromCertificate, type ExitAnatomy } from "./anatomy.js";
import { MAX_LINK_WALLETS } from "./wallet-links.js";
import { correctRecordedVenues } from "./venues.js";
import { cgExpired, redactRecorded, redactPanel, redactFeaturedPair, redactDiscovery, retentionOn } from "./cg-retention.js";
import { routedExitByPool } from "./research-ui.js";
import { disambiguate, soldTagOf, KNOWN_SYMBOLS } from "./xpost/disambiguate.js";
const disambiguateSymbolKnown = (sym: string) => !!KNOWN_SYMBOLS[sym.trim().toUpperCase()];

const svc = new ExitQuorumService();
const app = express();
const here = path.dirname(fileURLToPath(import.meta.url));
// behind a hosting proxy (Render), req.ip is the client address only with trust proxy
app.set("trust proxy", Number(process.env.TRUST_PROXY ?? 1));

// Cheap liveness check for the host; touches neither Solana nor CoinGecko.
app.get("/healthz", (_req, res) => { res.json({ ok: true }); });

/**
 * Recorded pools: each examples/<dir>/ holds one committed read of a pool and every pool-page response
 * computed from it (written by scripts/record-example.ts). Served from disk, without Solana RPC or
 * CoinGecko, so a demo works when the RPC is slow or the host has just woken up. The query string
 * is ignored: each recording's scenario is fixed and named in its manifest.
 */
const examplesDir = path.resolve(here, "../examples");
interface Recording { dir: string; raw: string; m: { pool: string; soldMint: string; name: string; read: { slot: number } }; files: Map<string, string> }
const recordings: Recording[] = [];
for (const d of fs.existsSync(examplesDir) ? fs.readdirSync(examplesDir).sort() : []) {
  const file = path.join(examplesDir, d, "manifest.json");
  if (!fs.existsSync(file)) continue;
  try {
    const m = JSON.parse(fs.readFileSync(file, "utf8"));
    if (m.format !== "taildrop-recorded-example/1" || typeof m.pool !== "string") continue;
    // the directory name is the recording's id (older manifests do not carry it)
    recordings.push({ dir: d, raw: JSON.stringify({ ...m, dir: d }), m, files: new Map() });
  } catch (e) {
    console.warn(`[recorded] ${d}: unreadable manifest (${(e as Error).message})`);
  }
}
const DEFAULT_RECORDING = recordings.find((r) => r.dir === "btc-sol") ?? recordings[0];
const recordedFile = (r: Recording, name: string): string | null => {
  if (!r.files.has(name)) {
    const file = path.join(examplesDir, r.dir, `${name}.json`);
    if (!fs.existsSync(file)) return null;
    r.files.set(name, fs.readFileSync(file, "utf8"));
  }
  return r.files.get(name)!;
};
const RECORDED = new Set(["pool", "architect", "changes", "context", "venues", "token", "passport", "certificate", "wallets"]);
/** recorded views that hold CoinGecko figures: past 24 h they are served without them (src/cg-retention.ts) */
const RECORDED_CG = new Set(["pool", "changes", "context", "venues", "token", "passport"]);
const recordedCgExpired = (r: Recording) => retentionOn() && cgExpired((JSON.parse(r.raw) as { read?: { fetchedAt?: string } }).read?.fetchedAt, Date.now());
const servedRecorded = (r: Recording, name: string, body: string) => (RECORDED_CG.has(name) && recordedCgExpired(r) ? JSON.stringify(redactRecorded(name, JSON.parse(body))) : body);
const notRecorded = (what: string) => ({ error: `${what} is not recorded. Use "Analyze live" to compute it from Solana now.` });
/** every recording's manifest, for the homepage's demo pools */
app.get("/api/recorded/manifests", (_req, res) => {
  res.type("application/json").send(`[${recordings.map((r) => r.raw).join(",")}]`);
});
/** one recording's manifest: ?pool=<address>, or the default recording (BTC/SOL) */
app.get("/api/recorded/manifest", (req, res) => {
  const pool = typeof req.query.pool === "string" ? req.query.pool : null;
  const r = pool ? recordings.find((x) => x.m.pool === pool) : DEFAULT_RECORDING;
  if (!r) return res.status(404).json(recordings.length ? notRecorded("This pool") : { error: "No recorded pool in this build." });
  res.type("application/json").send(r.raw);
});
// What changed's history series, recorded with the pool (recordings made before Dec 4 have none)
app.get("/api/recorded/changes/:id/series", (req, res) => {
  const r = recordings.find((x) => x.m.pool === String(req.params.id));
  const body = r ? recordedFile(r, "series") : null;
  if (!r || !body) return res.status(404).json(notRecorded(r ? `The history series of ${r.m.name}` : "This pool"));
  res.type("application/json").send(body);
});
/**
 * Exit Anatomy of a recording (src/anatomy.ts), computed from its committed certificate on the worker
 * thread and cached per process. `nodes` lowers the census budget to one of a few fixed values, to show
 * the unresolved state; anything else is the default budget.
 */
const ANATOMY_NODES = new Set([100, 300, 1000, 10_000]);
const anatomyCache = new Map<string, Promise<ExitAnatomy>>();
app.get("/api/recorded/anatomy/:id", async (req, res) => {
  const r = recordings.find((x) => x.m.pool === String(req.params.id));
  const cert = r ? recordedFile(r, "certificate") : null;
  if (!r || !cert) return res.status(404).json(notRecorded(r ? `The anatomy of ${r.m.name}` : "This pool"));
  const nodes = Number(req.query.nodes);
  const maxNodes = ANATOMY_NODES.has(nodes) ? nodes : undefined;
  const key = `${r.dir}|${maxNodes ?? "default"}`;
  let p = anatomyCache.get(key);
  if (!p) {
    // a node budget only (no wall-clock limit), so a recording's anatomy is the same on every host
    p = svc.anatomyOfInput(anatomyInputFromCertificate(JSON.parse(cert)), { maxNodes, maxMs: 120_000 });
    anatomyCache.set(key, p);
    p.catch(() => anatomyCache.delete(key));
  }
  try {
    const a = await p;
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json({ pool: r.m.pool, source: "recorded", fetchedAt: (JSON.parse(r.raw) as { read: { fetchedAt: string } }).read.fetchedAt, ...a });
  } catch (e) { console.error(e); res.status(500).json({ error: (e as Error).message }); }
});
app.get("/api/recorded/:name/:id", (req, res) => {
  const name = String(req.params.name), id = String(req.params.id);
  // venues and token are keyed by the sold token's mint, the rest by the pool
  const byMint = name === "venues" || name === "token";
  const r = recordings.find((x) => (byMint ? x.m.soldMint : x.m.pool) === id);
  const file = r && RECORDED.has(name) ? recordedFile(r, name) : null;
  if (!r || !file) return res.status(404).json(notRecorded(r ? `This view of ${r.m.name}` : "This pool"));
  // which venues are DLMM pools: decided from the recording's own token view, not CoinGecko's dex label (src/venues.ts);
  // corrected first, so each venue's reserve share survives when CoinGecko's reserves are withheld
  if (name === "venues") {
    const token = recordedFile(r, "token");
    const corrected = correctRecordedVenues(JSON.parse(file), token ? JSON.parse(token) : null);
    return res.json(recordedCgExpired(r) ? redactRecorded(name, corrected) : corrected);
  }
  const body = servedRecorded(r, name, file);
  if (name === "passport" && req.query.withCertificate === "1") {
    const cert = recordedFile(r, "certificate");
    if (!cert) return res.status(404).json({ error: `The recording of ${r.m.name} has no certificate.` });
    return res.type("application/json").send(`{"passport":${body},"certificate":${cert}}`);
  }
  if (name === "certificate" || (name === "passport" && req.query.download === "1")) {
    res.setHeader("Content-Disposition", `attachment; filename="${name === "certificate" ? "exit-certificate" : "liquidity-passport"}-recorded-${r.m.pool.slice(0, 8)}-${r.m.read.slot}.json"`);
  }
  res.type("application/json").send(body);
});

/**
 * Discoveries (src/discovery.ts): certificate-backed claims about the recorded pools, computed once from the
 * committed files (no Solana RPC, no CoinGecko call). Peers come from reports/panel-latest.json.
 */
let discoveriesCache: Discovery[] | null = null;
const discoveries = (): Discovery[] => {
  if (discoveriesCache) return discoveriesCache;
  const parse = (r: Recording, name: string) => { const s = recordedFile(r, name); return s ? JSON.parse(s) : null; };
  const recs: RecordingFiles[] = recordings.map((r) => ({ dir: r.dir, manifest: JSON.parse(r.raw), pool: parse(r, "pool"), architect: parse(r, "architect"), certificate: parse(r, "certificate") }))
    .filter((r) => r.pool);
  const panelPath = path.resolve(here, "../reports/panel-latest.json");
  const panel = fs.existsSync(panelPath) ? JSON.parse(fs.readFileSync(panelPath, "utf8")) : null;
  // about 20 ms for four recordings, once per process
  return (discoveriesCache = allDiscoveries(recs, panel));
};
/** a discovery as served: its CoinGecko evidence withheld once the recording's read is over 24 h old */
const servedDiscovery = (d: Discovery): Discovery => (retentionOn() && cgExpired(d.provenance.fetchedAt, Date.now()) ? redactDiscovery(d) : d);
app.get("/api/discoveries", (_req, res) => {
  try {
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json({ format: DISCOVERY_FORMAT, items: discoveries().map(servedDiscovery) });
  } catch (e) { console.error(e); res.status(500).json({ error: (e as Error).message }); }
});
// /api/discoveries/<permanent id> resolves only to that exact evidence; /api/discoveries/latest/<dir>/<kind>
// (or the older <dir>/<kind>) follows the committed recording (src/discovery-id.ts).
app.get("/api/discoveries/*path", (req, res) => {
  try {
    const p = (req.params as { path?: string[] | string }).path;
    const ref = parseDiscoveryPath(Array.isArray(p) ? p.join("/") : String(p ?? ""));
    const { found: d, current } = resolveDiscovery(discoveries(), ref);
    if (!d) {
      return res.status(404).json({
        error: ref.type === "permanent"
          ? "This permanent link names a recording (pool, slot, scenario and certificate) that is not in this build. Its evidence is gone; nothing else is substituted."
          : "No such discovery.",
        ...(current ? { current: { id: current.id, latest: current.links.latest, slot: current.provenance.slot, certificateDigest: current.verification.certificateDigest } } : {}),
      });
    }
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json(servedDiscovery(d));
  } catch (e) { console.error(e); res.status(500).json({ error: (e as Error).message }); }
});

/**
 * Per-IP API budget for a public deployment: every /api call costs Solana RPC and
 * CoinGecko quota. Default 60 units per minute; cohort scans and discovery cost 10.
 */
const apiBudget = new RateBudget(Number(process.env.API_RATE_PER_MIN ?? 60));
/**
 * The share routes (/og stat cards, /p share links, /x/preview) are outside /api, so they get their own
 * per-IP budget on top of their caches (a card that is not cached costs a render). Default 60 per minute.
 */
const shareBudget = new RateBudget(Number(process.env.SHARE_RATE_PER_MIN ?? 60));
setInterval(() => { apiBudget.prune(); shareBudget.prune(); }, 60_000).unref();
const limit = (budget: RateBudget, costOf: (req: express.Request) => number, message: string) =>
  (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const r = budget.take(req.ip ?? "?", costOf(req));
    if (r.ok) return next();
    res.setHeader("Retry-After", String(r.retryAfterSec));
    res.status(429).json({ error: message, code: "rate_limited", retryAfterSec: r.retryAfterSec });
  };
app.use("/api", limit(apiBudget,
  (req) => (/^\/(compare|discover(?!-facts|ies)|token|certificate|route|passport)/.test(req.path) ? 10 : /^\/(architect|changes|anatomy|wallets)/.test(req.path) ? 3 : 1),
  "Too many requests: this public demo allows a limited number of analyses per minute. Please retry shortly."));
app.use(["/og", "/p", "/x/preview"], limit(shareBudget, (req) => (req.baseUrl === "/x/preview" ? 5 : 1), "Too many share-card requests from this address. Please retry shortly."));

// A pool or mint in the path must be a base58 Solana address (32-44 characters); anything else is
// answered with 400 here instead of failing deep in web3.js with a stack trace in the logs.
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const requireAddress = (_req: express.Request, res: express.Response, next: express.NextFunction, value: string) => {
  if (BASE58_ADDRESS.test(value)) return next();
  res.status(400).json({ error: `Not a Solana address: "${String(value).slice(0, 60)}". Paste a pool or token address (base58, 32-44 characters).`, code: "bad_request", issues: [{ field: "address", message: "address must be a Solana address (base58, 32-44 characters)." }] });
};
app.param("address", requireAddress);
app.param("mint", requireAddress);
/**
 * An error as an HTTP answer: a SnapshotExpiredError is a 409 with `code: "snapshot-expired"` (the page offers a
 * refresh); HttpError keeps its status, code and Retry-After; anything else is a 400 as before.
 */
const sendError = (res: express.Response, e: unknown) => {
  if (e instanceof SnapshotExpiredError) return res.status(409).json({ error: e.message, code: e.code, requested: e.requested });
  if (e instanceof HttpError) {
    if (e.retryAfterSec) res.setHeader("Retry-After", String(e.retryAfterSec));
    if (e.status >= 500 || e instanceof PoolTooLargeError) console.warn(`[${e.code}] ${e.message}`);
    return res.status(e.status).json(e.body());
  }
  console.error(e);
  res.status(400).json({ error: (e as Error).message });
};
const wrap = (fn: (req: express.Request) => Promise<unknown>) => async (req: express.Request, res: express.Response) => {
  try {
    res.json(await fn(req));
  } catch (e) { sendError(res, e); }
};

/** identical concurrent requests share one computation (same route and the same parsed parameters) */
const inflight = new InflightDedupe();
/**
 * Validates first (400 before any RPC), refuses with 503 + Retry-After when the analysis worker's queue is
 * full, then runs once per distinct (route, parameters) at a time.
 */
const guarded = <P extends Record<string, unknown>>(route: string, parse: (c: QueryCheck, req: express.Request) => P, run: (p: P) => Promise<unknown>) =>
  async (req: express.Request, res: express.Response) => {
    try {
      const p = checked(req.query as Record<string, unknown>, (c) => parse(c, req));
      const key = dedupeKey(route, p);
      const busy = svc.busy();
      // a full queue refuses new work; joining an identical request already running adds none
      if (busy && !inflight.has(key)) throw busy;
      res.json(await inflight.run(key, () => run(p)));
    } catch (e) { sendError(res, e); }
  };

app.get("/api/status", wrap(async () => ({ ...(await svc.status()), workerQueue: svc.workerQueue(), inflight: inflight.size(), inflightShared: inflight.shared })));

app.get("/api/discover", guarded("discover", (c) => {
  const min = c.num("min", { min: 0, max: 1e12, def: 10_000 })!, max = c.num("max", { min: 0, max: 1e12, def: 2_000_000 })!;
  if (min > max) c.fail("min", "min must not exceed max.");
  return { min, max, limit: c.num("limit", { min: 1, max: 50, int: true, def: 20 })! };
}, (p) => svc.discover(p.min, p.max, p.limit)));

const pool = (req: express.Request) => String(req.params.address);

app.get("/api/pool/:address", guarded("pool", (c, req) => ({ pool: pool(req), ...scenario(c), verify: c.flag("verify") }), (p) => svc.analyze(p)));

// Architect: least protected liquidity so the sale survives any k withdrawals (k = 1…kMax)
app.get("/api/architect/:address", guarded("architect", (c, req) => ({
  pool: pool(req), ...scenario(c),
  kMax: c.num("kMax", { min: KMAX_RANGE[0], max: KMAX_RANGE[1], int: true, def: 5 })!,
  // extra budgets on demand ("12,15"), and the full cost curve A(k) for k = Q−1…n ("curve=1")
  ks: c.intList("ks", { min: 0, max: 10_000, maxItems: 12 }),
  curve: c.flag("curve"),
  // capacity buffer on the sale for the target budgets ("0.05" = +5%), re-optimised; at most +50%
  buffer: c.num("buffer", { gt: 0, max: 0.5 }),
}), (p) => svc.architect(p)));

// Wallet links: for wallets of this pool (the anatomy's common wallets), their kept reads here, their other DLMM pools now, account kind and Nexus entry
app.get("/api/wallets/:address", guarded("wallets", (c, req) => {
  const wallets = c.addressList("ids", MAX_LINK_WALLETS);
  if (!wallets && req.query.ids === undefined) c.fail("ids", `ids: give up to ${MAX_LINK_WALLETS} wallet addresses, comma-separated.`);
  return { pool: pool(req), wallets: wallets ?? [] };
}, (p) => svc.walletLinks(p)));

// Exit Anatomy: how many coalitions stop the sale, the wallets every failure shares, D(H), protection (src/anatomy.ts)
app.get("/api/anatomy/:address", guarded("anatomy", (c, req) => {
  const nodes = c.num("nodes", { min: 1, max: 1e7, int: true });
  if (nodes !== undefined && !ANATOMY_NODES.has(nodes)) c.fail("nodes", `nodes must be one of ${[...ANATOMY_NODES].join(", ")}.`);
  return { pool: pool(req), ...scenario(c), maxNodes: nodes };
}, (p) => svc.anatomy(p)));

// State-change attribution: which part of the state moved depth and Q since an earlier kept snapshot
app.get("/api/changes/:address", guarded("changes", (c, req) => ({
  pool: pool(req), ...scenario(c), from: c.time("from"), owners: c.num("owners", { min: 0, max: 15, int: true, def: 8 })!,
}), (p) => svc.changes(p)));

// R_k and Q of each kept earlier snapshot (the What changed time series), on the same sale and threshold rule
app.get("/api/changes/:address/series", guarded("series", (c, req) => ({
  pool: pool(req), ...scenario(c), limit: c.num("limit", { min: 1, max: 24, int: true, def: 12 })!,
}), (p) => svc.changesSeries(p)));

// Quote asset dependency: the two-leg exit when the pool is quoted in a token that is not cash.
// The page's scenario, so the route's first leg is the same threshold as every other tab.
app.get("/api/route/:address", guarded("route", (c, req) => ({ pool: pool(req), ...scenario(c) }), (p) => svc.route(p)));

// Liquidity Passport: versioned summary of the pool's exit liquidity, anchored to an Exit Certificate digest
app.get("/api/passport/:address", async (req, res) => {
  try {
    const p = checked(req.query as Record<string, unknown>, (c) => ({
      pool: pool(req), ...scenario(c, { sizeUsdDefault: 2000 }), route: c.flag("route"),
      withCertificate: c.flag("withCertificate"), download: c.flag("download"),
    }));
    const { withCertificate, download, ...q } = p;
    const key = dedupeKey("passport", q);
    const busy = svc.busy();
    if (busy && !inflight.has(key)) throw busy;
    const { passport, certificate } = await inflight.run(key, () => svc.passportWithCertificate(q));
    // withCertificate=1: { passport, certificate }, the certificate whose digest the passport carries
    const body = withCertificate ? { passport, certificate } : passport;
    if (download) res.setHeader("Content-Disposition", `attachment; filename="liquidity-passport-${withCertificate ? "with-certificate-" : ""}${passport.pool.address.slice(0, 8)}-${passport.state.slots.pair}.json"`);
    res.type("application/json").send(JSON.stringify(body, null, download ? 1 : undefined));
  } catch (e) { sendError(res, e); }
});

// Exit Certificate: downloadable JSON that scripts/verify-certificate.ts re-derives offline.
// digest=<sha256>: the exact certificate a passport names, while the server still keeps it (src/cert-store.ts).
app.get("/api/certificate/:address", async (req, res) => {
  try {
    const p = checked(req.query as Record<string, unknown>, (c) => {
      const digest = typeof req.query.digest === "string" ? req.query.digest : undefined;
      if (digest !== undefined && !/^[0-9a-f]{64}$/.test(digest)) c.fail("digest", "digest must be a sha256 hex digest (64 lowercase hex characters).");
      return { pool: pool(req), ...scenario(c, { sizeUsdDefault: 2000 }), digest };
    });
    const { digest, ...q } = p;
    const kept = digest ? svc.certs.get(q.pool, digest) : null;
    let json: string, d: string, slot: number;
    if (kept) {
      json = kept; d = digest!;
      slot = (JSON.parse(kept) as { snapshotRead: { slots: { pair: number } } }).snapshotRead.slots.pair;
    } else {
      const busy = svc.busy();
      if (busy) throw busy;
      const cert = await inflight.run(dedupeKey("certificate", q), () => svc.certificate(q));
      json = JSON.stringify(cert); d = cert.digest; slot = cert.snapshotRead.slots.pair;
    }
    res.setHeader("X-Certificate-Digest", d);
    if (digest) res.setHeader("X-Certificate-Digest-Match", String(d === digest));
    res.setHeader("Content-Disposition", `attachment; filename="exit-certificate-${q.pool.slice(0, 8)}-${slot}.json"`);
    res.type("application/json").send(json);
  } catch (e) { sendError(res, e); }
});

app.get("/api/venues/:mint", guarded("venues", (_c, req) => ({ mint: String(req.params.mint) }), (p) => svc.venues(p.mint)));
app.get("/api/token/:mint", guarded("token", (c, req) => ({
  mint: String(req.params.mint),
  eps: c.num("eps", { gt: 0, lt: 1, def: 0.05 })!,
  sizeUsd: c.num("sizeUsd", { gt: 0, max: MAX_SIZE_USD, def: 2000 })!,
  maxDlmm: c.num("maxDlmm", { min: 1, max: 5, int: true, def: 5 })!,
  pool: c.address("pool"),
}), (p) => svc.token(p.mint, p.eps, p.sizeUsd, p.maxDlmm, p.pool)));
app.get("/api/context/:address", guarded("context", (c, req) => ({ pool: pool(req), sell: c.address("sell"), at: c.time("at") }), (p) => svc.context(p.pool, p.sell, p.at)));
// Real matched-market pairs from the collector panel (reports/matched-markets.json, committed with the repo)
app.get("/api/featured", wrap(async () => {
  const file = path.resolve(here, "../reports/matched-markets.json");
  if (!fs.existsSync(file)) return null;
  const j = JSON.parse(fs.readFileSync(file, "utf8"));
  // CoinGecko reserves over 24 h old are replaced by how far apart they were (src/cg-retention.ts)
  const served = (p: any) => (retentionOn() ? redactFeaturedPair(p ?? null, j.latestCycle, Date.now()) : p ?? null);
  return { latestCycle: j.latestCycle, sizeUsd: j.sizeUsd, eps: j.eps, tol: j.tol, pools: j.pools, pairCount: j.pairs.length, invertedCount: j.inverted.length, top: served(j.pairs[0]), inverted: served(j.inverted[0]) };
}));
// Research results per pool (ResearchSlots.tsx): the independence check (reports/independence.json, ui[]) and the
// Jupiter routed exit (reports/routed-exit.json, demo[] and cohort rows, src/research-ui.ts). Read once per file version; TailDrop's own
// results and Jupiter quotes only, no CoinGecko figures.
const researchFiles = { independence: path.resolve(here, "../reports/independence.json"), routedExit: path.resolve(here, "../reports/routed-exit.json") };
const researchCache = new Map<string, { mtimeMs: number; byPool: Map<string, unknown> }>();
const researchEntry = (key: keyof typeof researchFiles, pool: string): unknown => {
  const f = researchFiles[key];
  if (!fs.existsSync(f)) return null;
  const mtimeMs = fs.statSync(f).mtimeMs;
  let c = researchCache.get(key);
  if (c?.mtimeMs !== mtimeMs) {
    const j = JSON.parse(fs.readFileSync(f, "utf8")) as { ui?: Array<{ pool?: string }> };
    const byPool: Map<string, unknown> = key === "routedExit"
      ? routedExitByPool(j)
      : new Map((j.ui ?? []).filter((e) => typeof e.pool === "string").map((e) => [e.pool!, e]));
    c = { mtimeMs, byPool };
    researchCache.set(key, c);
  }
  return c.byPool.get(pool) ?? null;
};
app.get("/api/research/:pool", (req, res) => {
  const pool = String(req.params.pool);
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pool)) return res.status(400).json({ error: "not a pool address" });
  res.json({ independence: researchEntry("independence", pool), routedExit: researchEntry("routedExit", pool) });
});

// The latest complete collector cycle (reports/panel-latest.json, written by scripts/panel-latest.ts), read
// and parsed once per version of the file; its TailFacts are computed on first use and kept with it.
const panelFile = path.resolve(here, "../reports/panel-latest.json");
type PanelFile = { cycle: string; sizeUsd: number; eps: number; pools: Parameters<typeof panelInputs>[0]["pools"] };
let panelCache: { mtimeMs: number; withheld: boolean; body: string; panel: PanelFile; facts: TailFact[] | null } | null = null;
// Served view: CoinGecko reserves are withheld once the cycle is over 24 h old (src/cg-retention.ts); the
// TailFacts and ticker facts are computed from that view. A cached fresh view is rebuilt when it expires.
const loadPanel = () => {
  if (!fs.existsSync(panelFile)) return null;
  const mtimeMs = fs.statSync(panelFile).mtimeMs;
  const expiredNow = (cycle: string) => retentionOn() && cgExpired(cycle, Date.now());
  if (panelCache?.mtimeMs !== mtimeMs || (!panelCache.withheld && expiredNow(panelCache.panel.cycle))) {
    const raw = JSON.parse(fs.readFileSync(panelFile, "utf8")) as PanelFile;
    const withheld = expiredNow(raw.cycle);
    const panel = withheld ? redactPanel(raw, Date.now()) : raw;
    panelCache = { mtimeMs, withheld, body: JSON.stringify(panel), panel, facts: null };
  }
  return panelCache;
};
const panelFacts = (c: NonNullable<typeof panelCache>) => (c.facts ??= cohortFacts(panelInputs(c.panel)));

// Ranked by Exit Quorum. The file only changes with a deploy, so browsers may reuse it for a minute (and revalidate by ETag).
app.get("/api/panel-latest", (_req, res) => {
  try {
    const c = loadPanel();
    res.setHeader("Cache-Control", "public, max-age=60");
    res.type("application/json").send(c ? c.body : "null");
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: (e as Error).message });
  }
});
// Market insights (formerly TailDrop Discover): one TailFact per pool of the latest collector cycle (src/tailfacts.ts). Computed from
// reports/panel-latest.json only (no Solana RPC, no CoinGecko call), once per version of that file.
app.get("/api/discover-facts", wrap(async (req) => {
  const limit = checked(req.query as Record<string, unknown>, (q) => q.num("limit", { min: 1, max: 200, int: true, def: 200 })!);
  const c = loadPanel();
  if (!c) return null;
  const facts = panelFacts(c);
  return { engine: TAILFACTS_VERSION, cycle: c.panel.cycle, sizeUsd: c.panel.sizeUsd, eps: c.panel.eps, pools: c.panel.pools.length, facts: facts.slice(0, limit) };
}));

/**
 * The bottom ticker (src/ticker.ts, web/src/Ticker.tsx): one short TailFact per pool from the latest collector
 * cycle (Recorded), with the pool's CoinGecko price, 24 h change and volume (Live). Market rows come from one
 * CoinGecko poolsMulti call for all the ticker's pools, kept 10 minutes; while a refresh runs, the previous rows
 * are served. Rows older than 24 h are never served (CoinGecko API Terms 6.1.1). No Solana RPC.
 */
const TICKER_MARKET_TTL_MS = 10 * 60_000;
let tickerMarket: { at: number; key: string; rows: Map<string, TickerMarket> } | null = null;
let tickerMarketRun: Promise<void> | null = null;
const tickerMarketFor = async (pools: string[]) => {
  const key = pools.join(",");
  const fresh = !!tickerMarket && tickerMarket.key === key && Date.now() - tickerMarket.at < TICKER_MARKET_TTL_MS;
  if (!fresh && !tickerMarketRun && pools.length) {
    tickerMarketRun = svc.cg.poolsMulti(pools)
      .then((rows) => { tickerMarket = { at: Date.now(), key, rows: marketFromPools(rows) }; })
      .catch((e) => console.warn(`[ticker] CoinGecko market rows unavailable: ${(e as Error).message}`))
      .finally(() => { tickerMarketRun = null; });
  }
  // the first request waits briefly for prices; later ones never wait for a refresh
  if (!tickerMarket && tickerMarketRun) await Promise.race([tickerMarketRun, new Promise((r) => setTimeout(r, 4000))]);
  return tickerMarket && Date.now() - tickerMarket.at < MAX_CACHE_AGE_MS ? tickerMarket : null;
};
app.get("/api/ticker", async (_req, res) => {
  try {
    const c = loadPanel();
    if (!c) return res.json({ version: TICKER_VERSION, cycle: null, sizeUsd: null, eps: null, marketAt: null, items: [] } satisfies TickerBody);
    const facts = panelFacts(c);
    const m = await tickerMarketFor(tickerPools(facts));
    const items = tickerItems(facts, m?.rows ?? null);
    // a symbol that names a well-known asset the token is not ("BTC" for a pump.fun token) says so;
    // asset tags are cached 24 h, and a first request waits at most 3 s for them
    const tagged = items.filter((i) => i.market?.symbol && disambiguateSymbolKnown(i.market.symbol));
    if (tagged.length) {
      const tags = await Promise.race([assetTagsFor(tagged.map((i) => i.pool)), new Promise<Record<string, PoolAssetTags>>((r) => setTimeout(() => r({}), 3000))]);
      for (const i of tagged) {
        const d = disambiguate(i.market!.symbol!, tags[i.pool] ? soldTagOf(i.market!.symbol!, tags[i.pool]) : undefined);
        if (d) i.market = { ...i.market!, notAsset: d.status === "contradicted" ? `not ${d.knownAs}` : `not verified as ${d.knownAs}` };
      }
    }
    const body: TickerBody = {
      version: TICKER_VERSION, cycle: c.panel.cycle, sizeUsd: c.panel.sizeUsd, eps: c.panel.eps,
      marketAt: m ? new Date(m.at).toISOString() : null,
      items,
    };
    res.setHeader("Cache-Control", "public, max-age=60");
    res.json(body);
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: (e as Error).message });
  }
});
/**
 * What kind of asset each pool's tokens are (src/asset-kind.ts): tokenized stock, tokenized asset, from another
 * chain, Solana token, or not on CoinGecko. Kept per pool for 24 h (CoinGecko API Terms 6.1.1); a pool already
 * being looked up by another request is waited for, not looked up twice. No Solana RPC.
 */
const assetTagMemo = new Map<string, { at: number; tags: PoolAssetTags | null }>();
const assetTagRuns = new Map<string, Promise<void>>();
async function assetTagsFor(pools: string[]): Promise<Record<string, PoolAssetTags>> {
  const fresh = (p: string) => { const m = assetTagMemo.get(p); return !!m && Date.now() - m.at < MAX_CACHE_AGE_MS; };
  const todo = pools.filter((p) => !fresh(p) && !assetTagRuns.has(p));
  if (todo.length) {
    const run = poolAssetTags(svc.cg, todo).then((tags) => {
      for (const p of todo) assetTagMemo.set(p, { at: Date.now(), tags: tags[p] ?? null });
    }).finally(() => { for (const p of todo) assetTagRuns.delete(p); });
    for (const p of todo) assetTagRuns.set(p, run);
  }
  await Promise.all([...new Set(pools.map((p) => assetTagRuns.get(p)).filter(Boolean))]);
  return Object.fromEntries(pools.flatMap((p) => { const t = assetTagMemo.get(p)?.tags; return t ? [[p, t]] : []; }));
}
app.get("/api/asset-tags", wrap(async (req) =>
  assetTagsFor([...new Set(String(req.query.pools ?? "").split(",").filter((p) => BASE58_ADDRESS.test(p)))].slice(0, 200))));
app.get("/api/trending", wrap(async () => svc.cg.trendingPools("24h").then((p) => p.filter((x) => x.dex === "meteora"))));

app.get("/api/compare", guarded("compare", (c) => {
  const min = c.num("min", { min: 0, max: 1e12, def: 20_000 })!, max = c.num("max", { min: 0, max: 1e12, def: 1_000_000 })!;
  if (min > max) c.fail("min", "min must not exceed max.");
  return {
    eps: c.num("eps", { gt: 0, lt: 1, def: 0.05 })!, sizeUsd: c.num("sizeUsd", { gt: 0, max: MAX_SIZE_USD, def: 1000 })!,
    pools: c.addressList("pools", 25), min, max, limit: c.num("limit", { min: 1, max: 25, int: true, def: 12 })!,
  };
}, async (p) => {
  const pools = p.pools ?? await svc.discover(p.min, p.max, p.limit);
  return { eps: p.eps, sizeUsd: p.sizeUsd, rows: await svc.compare(pools, p.eps, p.sizeUsd) };
}));

// Static web app (built by `npm run build:web`)
const webDist = path.resolve(here, "../web/dist");
// Sharing on X: stat card PNGs (/og/:address), share links with og:image (/p/:address), auto-post preview (/x/preview)
// the sold token's asset tag disambiguates tickers such as BTC on cards and previews (same 24 h cache as /api/asset-tags)
mountXRoutes(app, { panelFile: path.resolve(here, "../reports/panel-latest.json"), webDist, tags: (pool) => assetTagsFor([pool]).then((t) => t[pool] ?? null) });
if (fs.existsSync(webDist)) {
  // Vite names every built asset by its content hash, so a browser may keep it for a year without asking again
  app.use("/assets", express.static(path.join(webDist, "assets"), { immutable: true, maxAge: "1y" }));
  app.use(express.static(webDist));
  app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(path.join(webDist, "index.html")));
}

const port = Number(process.env.PORT || 8787);
app.listen(port, () => console.log(`Exit Quorum listening on http://localhost:${port}`));
