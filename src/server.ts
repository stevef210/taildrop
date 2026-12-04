import "dotenv/config";
import express from "express";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { ExitQuorumService } from "./service.js";
import { cohortFacts, panelInputs, TAILFACTS_VERSION } from "./tailfacts.js";
import { mountXRoutes } from "./xpost/routes.js";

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
const RECORDED = new Set(["pool", "architect", "changes", "context", "venues", "token", "passport", "certificate"]);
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
app.get("/api/recorded/:name/:id", (req, res) => {
  const name = String(req.params.name), id = String(req.params.id);
  // venues and token are keyed by the sold token's mint, the rest by the pool
  const byMint = name === "venues" || name === "token";
  const r = recordings.find((x) => (byMint ? x.m.soldMint : x.m.pool) === id);
  const body = r && RECORDED.has(name) ? recordedFile(r, name) : null;
  if (!r || !body) return res.status(404).json(notRecorded(r ? `This view of ${r.m.name}` : "This pool"));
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
 * Per-IP API budget for a public deployment: every /api call costs Solana RPC and
 * CoinGecko quota. Default 60 units per minute; cohort scans and discovery cost 10.
 */
const API_PER_MIN = Number(process.env.API_RATE_PER_MIN ?? 60);
const usage = new Map<string, { start: number; used: number }>();
setInterval(() => { const now = Date.now(); for (const [k, v] of usage) if (now - v.start > 60_000) usage.delete(k); }, 60_000).unref();
app.use("/api", (req, res, next) => {
  if (!(API_PER_MIN > 0)) return next();
  const cost = /^\/(compare|discover(?!-facts)|token|certificate|route|passport)/.test(req.path) ? 10 : /^\/(architect|changes)/.test(req.path) ? 3 : 1;
  const key = req.ip ?? "?";
  const now = Date.now();
  let u = usage.get(key);
  if (!u || now - u.start > 60_000) usage.set(key, (u = { start: now, used: 0 }));
  if (u.used + cost > API_PER_MIN) {
    res.setHeader("Retry-After", String(Math.ceil((u.start + 60_000 - now) / 1000)));
    return res.status(429).json({ error: "Too many requests: this public demo allows a limited number of analyses per minute. Please retry shortly." });
  }
  u.used += cost;
  next();
});

const n = (v: unknown, d?: number) => (v === undefined || v === "" ? d : Number(v));
/** `at`: the fetchedAt of an earlier /api/pool answer, so every tab of one page view uses that snapshot (src/pins.ts) */
const atOf = (v: unknown) => (typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v)) ? v : undefined);

// A pool or mint in the path must be a base58 Solana address (32-44 characters); anything else is
// answered with 400 here instead of failing deep in web3.js with a stack trace in the logs.
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const requireAddress = (_req: express.Request, res: express.Response, next: express.NextFunction, value: string) => {
  if (BASE58_ADDRESS.test(value)) return next();
  res.status(400).json({ error: `Not a Solana address: "${String(value).slice(0, 60)}". Paste a pool or token address (base58, 32-44 characters).` });
};
app.param("address", requireAddress);
app.param("mint", requireAddress);
const wrap = (fn: (req: express.Request) => Promise<unknown>) => async (req: express.Request, res: express.Response) => {
  try {
    res.json(await fn(req));
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: (e as Error).message });
  }
};

app.get("/api/status", wrap(() => svc.status()));

app.get("/api/discover", wrap((req) => svc.discover(n(req.query.min, 10_000)!, n(req.query.max, 2_000_000)!, Math.min(50, n(req.query.limit, 20)!))));

app.get("/api/pool/:address", wrap((req) =>
  svc.analyze({
    pool: String(req.params.address),
    sell: req.query.sell ? String(req.query.sell) : undefined,
    eps: n(req.query.eps, 0.05)!,
    size: n(req.query.size),
    sizeUsd: n(req.query.sizeUsd),
    reference: req.query.ref === "market" ? "market" : "pool",
    verify: req.query.verify === "1",
    epsBasis: req.query.basis === "impact" ? "impact" : "all-in",
    at: atOf(req.query.at),
  }),
));

// Architect: least protected liquidity so the sale survives any k withdrawals (k = 1…kMax)
app.get("/api/architect/:address", wrap((req) =>
  svc.architect({
    pool: String(req.params.address),
    sell: req.query.sell ? String(req.query.sell) : undefined,
    eps: n(req.query.eps, 0.05)!,
    size: n(req.query.size),
    sizeUsd: n(req.query.sizeUsd),
    reference: req.query.ref === "market" ? "market" : "pool",
    epsBasis: req.query.basis === "impact" ? "impact" : "all-in",
    kMax: n(req.query.kMax, 5),
    at: atOf(req.query.at),
    // extra budgets on demand ("12,15"), and the full cost curve A(k) for k = Q−1…n ("curve=1")
    ks: req.query.ks ? String(req.query.ks).split(",").slice(0, 12).map(Number).filter((k) => Number.isInteger(k) && k >= 0) : undefined,
    curve: req.query.curve === "1",
  }),
));

// State-change attribution: which part of the state moved depth and Q since an earlier kept snapshot
app.get("/api/changes/:address", wrap((req) =>
  svc.changes({
    pool: String(req.params.address),
    sell: req.query.sell ? String(req.query.sell) : undefined,
    eps: n(req.query.eps, 0.05)!,
    size: n(req.query.size),
    sizeUsd: n(req.query.sizeUsd),
    reference: req.query.ref === "market" ? "market" : "pool",
    epsBasis: req.query.basis === "impact" ? "impact" : "all-in",
    from: req.query.from ? String(req.query.from) : undefined,
    owners: n(req.query.owners, 8),
    at: atOf(req.query.at),
  }),
));

// R_k and Q of each kept earlier snapshot (the What changed time series), on the same sale and threshold rule
app.get("/api/changes/:address/series", wrap((req) =>
  svc.changesSeries({
    pool: String(req.params.address),
    sell: req.query.sell ? String(req.query.sell) : undefined,
    eps: n(req.query.eps, 0.05)!,
    size: n(req.query.size),
    sizeUsd: n(req.query.sizeUsd),
    reference: req.query.ref === "market" ? "market" : "pool",
    epsBasis: req.query.basis === "impact" ? "impact" : "all-in",
    limit: n(req.query.limit, 12),
    at: atOf(req.query.at),
  }),
));

// Quote asset dependency: the two-leg exit when the pool is quoted in a token that is not cash
app.get("/api/route/:address", wrap((req) =>
  svc.route({
    pool: String(req.params.address),
    sell: req.query.sell ? String(req.query.sell) : undefined,
    eps: n(req.query.eps, 0.05)!,
    size: n(req.query.size),
    sizeUsd: n(req.query.sizeUsd),
    reference: "pool",
    epsBasis: "all-in",
    at: atOf(req.query.at),
  }),
));

// Liquidity Passport: versioned summary of the pool's exit liquidity, anchored to an Exit Certificate digest
app.get("/api/passport/:address", async (req, res) => {
  try {
    const { passport: p, certificate } = await svc.passportWithCertificate({
      pool: String(req.params.address),
      sell: req.query.sell ? String(req.query.sell) : undefined,
      eps: n(req.query.eps, 0.05)!,
      size: n(req.query.size),
      sizeUsd: n(req.query.sizeUsd, req.query.size === undefined ? 2000 : undefined),
      reference: req.query.ref === "market" ? "market" : "pool",
      epsBasis: req.query.basis === "impact" ? "impact" : "all-in",
      route: req.query.route === "1",
      at: atOf(req.query.at),
    });
    // withCertificate=1: { passport, certificate }, the certificate whose digest the passport carries
    const body = req.query.withCertificate === "1" ? { passport: p, certificate } : p;
    if (req.query.download === "1") res.setHeader("Content-Disposition", `attachment; filename="liquidity-passport-${req.query.withCertificate === "1" ? "with-certificate-" : ""}${p.pool.address.slice(0, 8)}-${p.state.slots.pair}.json"`);
    res.type("application/json").send(JSON.stringify(body, null, req.query.download === "1" ? 1 : undefined));
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: (e as Error).message });
  }
});

// Exit Certificate: downloadable JSON that scripts/verify-certificate.ts re-derives offline
app.get("/api/certificate/:address", async (req, res) => {
  try {
    const cert = await svc.certificate({
      pool: String(req.params.address),
      sell: req.query.sell ? String(req.query.sell) : undefined,
      eps: n(req.query.eps, 0.05)!,
      size: n(req.query.size),
      sizeUsd: n(req.query.sizeUsd, req.query.size === undefined ? 2000 : undefined),
      reference: req.query.ref === "market" ? "market" : "pool",
      epsBasis: req.query.basis === "impact" ? "impact" : "all-in",
      at: atOf(req.query.at),
    });
    const name = `exit-certificate-${cert.pool.address.slice(0, 8)}-${cert.snapshotRead.slots.pair}.json`;
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.type("application/json").send(JSON.stringify(cert));
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: (e as Error).message });
  }
});

app.get("/api/venues/:mint", wrap((req) => svc.venues(String(req.params.mint))));
app.get("/api/token/:mint", wrap((req) => svc.token(String(req.params.mint), n(req.query.eps, 0.05)!, n(req.query.sizeUsd, 2000)!, Math.min(5, n(req.query.maxDlmm, 5)!), req.query.pool ? String(req.query.pool) : undefined)));
app.get("/api/context/:address", wrap((req) => svc.context(String(req.params.address), req.query.sell ? String(req.query.sell) : undefined, atOf(req.query.at))));
// Real matched-market pairs from the collector panel (reports/matched-markets.json, committed with the repo)
app.get("/api/featured", wrap(async () => {
  const file = path.resolve(here, "../reports/matched-markets.json");
  if (!fs.existsSync(file)) return null;
  const j = JSON.parse(fs.readFileSync(file, "utf8"));
  return { latestCycle: j.latestCycle, sizeUsd: j.sizeUsd, eps: j.eps, tol: j.tol, pools: j.pools, pairCount: j.pairs.length, invertedCount: j.inverted.length, top: j.pairs[0] ?? null, inverted: j.inverted[0] ?? null };
}));
// The latest complete collector cycle, ranked by Exit Quorum (reports/panel-latest.json, written by scripts/panel-latest.ts)
app.get("/api/panel-latest", wrap(async () => {
  const file = path.resolve(here, "../reports/panel-latest.json");
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}));
// TailDrop Discover: one TailFact per pool of the latest collector cycle (src/tailfacts.ts). Computed from
// reports/panel-latest.json only (no Solana RPC, no CoinGecko call), once per version of that file.
let discoverFacts: { mtimeMs: number; body: unknown } | null = null;
app.get("/api/discover-facts", wrap(async (req) => {
  const file = path.resolve(here, "../reports/panel-latest.json");
  if (!fs.existsSync(file)) return null;
  const mtimeMs = fs.statSync(file).mtimeMs;
  if (discoverFacts?.mtimeMs !== mtimeMs) {
    const panel = JSON.parse(fs.readFileSync(file, "utf8"));
    const facts = cohortFacts(panelInputs(panel));
    discoverFacts = { mtimeMs, body: { engine: TAILFACTS_VERSION, cycle: panel.cycle, sizeUsd: panel.sizeUsd, eps: panel.eps, pools: panel.pools.length, facts } };
  }
  const limit = Math.max(1, Math.min(200, n(req.query.limit, 200)!));
  const body = discoverFacts.body as { facts: unknown[] };
  return { ...body, facts: body.facts.slice(0, limit) };
}));
app.get("/api/trending", wrap(async () => svc.cg.trendingPools("24h").then((p) => p.filter((x) => x.dex === "meteora"))));

app.get("/api/compare", wrap(async (req) => {
  const eps = n(req.query.eps, 0.05)!;
  const sizeUsd = n(req.query.sizeUsd, 1000)!;
  const pools = req.query.pools
    ? String(req.query.pools).split(",").filter(Boolean).slice(0, 25)
    : await svc.discover(n(req.query.min, 20_000)!, n(req.query.max, 1_000_000)!, Math.min(25, n(req.query.limit, 12)!));
  return { eps, sizeUsd, rows: await svc.compare(pools, eps, sizeUsd) };
}));

// Static web app (built by `npm run build:web`)
const webDist = path.resolve(here, "../web/dist");
// Sharing on X: stat card PNGs (/og/:address), share links with og:image (/p/:address), auto-post preview (/x/preview)
mountXRoutes(app, { panelFile: path.resolve(here, "../reports/panel-latest.json"), webDist });
if (fs.existsSync(webDist)) {
  app.use(express.static(webDist));
  app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(path.join(webDist, "index.html")));
}

const port = n(process.env.PORT, 8787)!;
app.listen(port, () => console.log(`Exit Quorum listening on http://localhost:${port}`));
