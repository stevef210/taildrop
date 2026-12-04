/**
 * X auto-post for TailDrop (docs/X_AUTOPOST.md). Dry run unless X_AUTOPOST_LIVE=1.
 *
 *   npm run x:autopost                      one cycle: queue (or post) the best new fact, if the rate limits allow
 *   npm run x:autopost -- --preview 6       write the next 6 posts to <state>/preview/ (state untouched)
 *   npm run x:autopost -- --loop 30         run a cycle every 30 minutes
 *   options: --panel <file> | --panel-url <origin>   facts source (default reports/panel-latest.json)
 *            --no-mint                                 skip the CoinGecko lookups (coin address and asset tag;
 *                                                      a colliding ticker such as BTC is then marked "not verified as")
 *            --dry-run                                 force a dry run even when X_AUTOPOST_LIVE=1
 *
 * Writes only under X_STATE_DIR (default data/x-autopost, gitignored). Never prints tokens. Each cycle holds
 * <state>/autopost.lock; a live cycle refuses to post when the posting history cannot be loaded.
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { configFromEnv, panelCandidates, runCycle, previewNext, writeQueued, previewHtml, type Candidate, type AutopostConfig } from "../src/xpost/autopost.js";
import { credsFromEnv, TokenStore, accessToken, uploadImage, createPost } from "../src/xpost/x-client.js";
import { CoinGecko } from "../src/data/coingecko.js";
import { poolAssetTags, type AssetTag } from "../src/asset-kind.js";
import { soldTagOf } from "../src/xpost/disambiguate.js";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const flag = (name: string) => args.includes(name);

const cfg: AutopostConfig = configFromEnv();
if (flag("--dry-run")) cfg.live = false;

async function loadPanel() {
  const url = opt("--panel-url");
  if (url) {
    const r = await fetch(`${url.replace(/\/$/, "")}/api/panel-latest`);
    if (!r.ok) throw new Error(`panel-latest from ${url}: HTTP ${r.status}`);
    return r.json();
  }
  return JSON.parse(fs.readFileSync(opt("--panel") ?? path.resolve("reports", "panel-latest.json"), "utf8"));
}

/** pool → sold token mint, via CoinGecko's onchain pool endpoint, cached in the state folder */
function mintLookup() {
  const file = path.join(cfg.stateDir, "mints.json");
  let cache: Record<string, string | null> = {};
  try { cache = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* empty */ }
  const cg = new CoinGecko();
  return async (c: Candidate): Promise<string | null> => {
    if (c.fact.pool in cache) return cache[c.fact.pool];
    const p = await cg.pool(c.fact.pool).catch(() => null);
    const sold = (c.fact.name.split("/")[0] ?? "").trim().toUpperCase();
    const mint = !p ? null : p.quoteSymbol?.toUpperCase() === sold && p.baseSymbol?.toUpperCase() !== sold ? p.quoteToken : p.baseToken || null;
    cache[c.fact.pool] = mint;
    fs.mkdirSync(cfg.stateDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cache, null, 1));
    return mint;
  };
}

/** pool → the sold token's asset tag (src/asset-kind.ts); coin records are cached on disk by the client for 24 h */
function tagLookup() {
  const cg = new CoinGecko();
  return async (c: Candidate): Promise<AssetTag | null> => {
    const tags = await poolAssetTags(cg, [c.fact.pool]);
    return soldTagOf(c.coin, tags[c.fact.pool]);
  };
}

function publisher() {
  const creds = credsFromEnv();
  if (!creds) throw new Error("X_AUTOPOST_LIVE=1 but X_CLIENT_ID / X_CLIENT_SECRET are not set (docs/X_AUTOPOST.md, Going live).");
  const store = new TokenStore(path.join(cfg.stateDir, "x-tokens.json"));
  return async (text: string, png: Buffer) => {
    const token = await accessToken(creds, store);
    const media = await uploadImage(token, png);
    return createPost(token, text, [media]);
  };
}

async function cycle() {
  const panel = await loadPanel();
  const cands = panelCandidates(panel);
  const now = new Date();
  const cgOff = flag("--no-mint");
  const deps = { mintOf: cgOff ? undefined : mintLookup(), tagOf: cgOff ? undefined : tagLookup(), publish: cfg.live ? publisher() : undefined };
  const r = await runCycle(cands, now, cfg, deps);
  const where = cfg.live ? "LIVE" : "dry run";
  if (r.status === "skipped" || r.status === "none") console.log(`[x-autopost ${where}] ${now.toISOString()} ${r.status}: ${r.reason} (${cands.length} candidates, cycle ${panel.cycle})`);
  else console.log(`[x-autopost ${where}] ${now.toISOString()} ${r.status}${r.status === "posted" ? ` id ${r.postId}` : ""}: ${r.queued.candidate.fact.name} · ${r.queued.candidate.fact.kicker} · x-score ${r.queued.candidate.xScore} · ${r.queued.post.length}/280 · ${path.join(cfg.stateDir, cfg.live ? "sent" : "queue", r.file)}.txt`);
}

async function preview(n: number) {
  const panel = await loadPanel();
  const cands = panelCandidates(panel);
  const now = new Date();
  const cgOff = flag("--no-mint");
  const qs = await previewNext(cands, n, now, cfg, { mintOf: cgOff ? undefined : mintLookup(), tagOf: cgOff ? undefined : tagLookup() });
  const dir = path.join(cfg.stateDir, "preview");
  fs.rmSync(dir, { recursive: true, force: true });
  const items = qs.map((q, k) => {
    const stem = writeQueued(dir, q, now, `${String(k + 1).padStart(2, "0")}-`);
    console.log(`\n#${k + 1} ${q.candidate.fact.name} · ${q.candidate.fact.kicker} · x-score ${q.candidate.xScore} · ${q.post.length}/280 · $${q.post.priceUsd}\n${q.post.text}`);
    return { img: `${stem}.png`, text: q.post.text, meta: `#${k + 1} · ${q.candidate.fact.kicker} · x-score ${q.candidate.xScore} · ${q.post.length}/280 weighted · X price $${q.post.priceUsd}` };
  });
  fs.writeFileSync(path.join(dir, "index.html"), previewHtml(items, `TailDrop X preview: next ${items.length} posts (collector cycle ${panel.cycle})`));
  console.log(`\n${cands.length} candidates; preview written to ${path.join(dir, "index.html")}`);
}

const every = Number(opt("--loop"));
if (opt("--preview")) await preview(Number(opt("--preview")) || 5);
else if (flag("--loop") && every > 0) {
  console.log(`[x-autopost] every ${every} min, ${cfg.live ? "LIVE" : "dry run"}`);
  for (;;) {
    await cycle().catch((e) => console.error(`[x-autopost] ${(e as Error).message}`));
    await new Promise((r) => setTimeout(r, every * 60_000));
  }
} else await cycle();
