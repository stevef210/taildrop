/**
 * X auto-post: choose the best new TailFact, compose the post and its stat card, and either queue it
 * (dry run, the default) or post it to X (only when X_AUTOPOST_LIVE=1).
 *
 * - Facts: every postable fact of every pool in one cohort (a collector cycle), from src/tailfacts.ts.
 * - New: not posted before for the same pool, type and value bucket (src/xpost/appeal.ts), within
 *   repostAfterDays; plus per-pool and per-coin cooldowns so one coin does not fill the timeline.
 * - Rate: at most maxPerDay posts in any 24 h, at least minGapMinutes apart, none in quiet hours (UTC).
 * - Best: highest xScore, damped for a type that was just posted, so kinds rotate.
 * Design and defaults: docs/X_AUTOPOST.md.
 */
import fs from "node:fs";
import path from "node:path";
import { poolFacts, panelInputs, type PoolFactInput, type TailFact, type PanelPoolLike } from "../tailfacts.js";
import { xScore, dedupeKey, postable } from "./appeal.js";
import { composePost, pairOf, type LinkMode, type ComposedPost } from "./compose.js";
import { cardSpec, renderCardPng } from "./card.js";
import type { AssetTag } from "../asset-kind.js";

export interface AutopostConfig {
  live: boolean;
  origin: string;
  link: LinkMode;
  maxPerDay: number;
  minGapMinutes: number;
  /** [start, end) in UTC hours; null = no quiet hours. "5-12" → no posts from 05:00 to 11:59 UTC */
  quietHoursUtc: [number, number] | null;
  poolCooldownDays: number;
  coinCooldownDays: number;
  repostAfterDays: number;
  minScore: number;
  stateDir: string;
}

const numEnv = (v: string | undefined, d: number) => (v === undefined || v.trim() === "" || !Number.isFinite(Number(v)) ? d : Number(v));

export function parseQuiet(s: string | undefined): [number, number] | null {
  if (s === undefined) return [5, 12];
  const m = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(s);
  if (!m) return null;
  const a = Number(m[1]), b = Number(m[2]);
  return a >= 0 && a <= 24 && b >= 0 && b <= 24 && a !== b ? [a, b] : null;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): AutopostConfig {
  // default: no link in the post (X charges $0.20 for a post with a URL, $0.015 without); "share" or "hash" opt in
  const link: LinkMode = env.X_LINK_MODE === "share" || env.X_LINK_MODE === "hash" ? env.X_LINK_MODE : "none";
  return {
    // the only switch that enables real posting
    live: env.X_AUTOPOST_LIVE === "1",
    origin: (env.X_SITE_ORIGIN ?? "https://taildrop-vlsp.onrender.com").replace(/\/$/, ""),
    link,
    maxPerDay: numEnv(env.X_MAX_PER_DAY, 4),
    minGapMinutes: numEnv(env.X_MIN_GAP_MINUTES, 150),
    quietHoursUtc: parseQuiet(env.X_QUIET_HOURS_UTC),
    poolCooldownDays: numEnv(env.X_POOL_COOLDOWN_DAYS, 7),
    coinCooldownDays: numEnv(env.X_COIN_COOLDOWN_DAYS, 2),
    repostAfterDays: numEnv(env.X_REPOST_AFTER_DAYS, 30),
    minScore: numEnv(env.X_MIN_SCORE, 35),
    stateDir: env.X_STATE_DIR ?? path.resolve("data", "x-autopost"),
  };
}

/* ---------------- candidates ---------------- */

export interface Candidate {
  fact: TailFact;
  input: PoolFactInput;
  key: string;
  coin: string;
  xScore: number;
}

/**
 * Every postable fact of every pool in the cohort (not just each pool's top fact: the best fact for X is
 * not always the one the feed ranks first). Reduced-confidence facts are dropped by the engine.
 */
export function candidatesFrom(inputs: PoolFactInput[]): Candidate[] {
  const out: Candidate[] = [];
  for (const i of inputs) {
    for (const f of poolFacts(i, { cohort: inputs, reference: inputs, minConfidence: "model" })) {
      if (!postable(f.type)) continue;
      const s = xScore(f, i.reserveUsd);
      if (s > 0) out.push({ fact: f, input: i, key: dedupeKey(f), coin: pairOf(f.name).sold.toUpperCase(), xScore: s });
    }
  }
  return out.sort((a, b) => b.xScore - a.xScore || a.fact.n - b.fact.n || (a.fact.pool < b.fact.pool ? -1 : 1));
}

export const panelCandidates = (panel: { cycle: string; sizeUsd: number; eps: number; pools: PanelPoolLike[] }) => candidatesFrom(panelInputs(panel));

/* ---------------- state ---------------- */

export interface PostedEntry {
  key: string; pool: string; type: string; coin: string;
  /** ISO time it was posted (or queued, in a dry run) */
  at: string;
  mode: "dry" | "live";
  postId?: string;
  text: string;
  file?: string;
}
export interface State { posts: PostedEntry[] }

export const stateFile = (cfg: Pick<AutopostConfig, "stateDir" | "live">) =>
  path.join(cfg.stateDir, cfg.live ? "posted.json" : path.join("dry-run", "posted.json"));

/** The posting history could not be loaded: a live run must not post (it could repeat or exceed its limits). */
export class StateUnavailableError extends Error {
  constructor(msg: string) { super(msg); this.name = "StateUnavailableError"; }
}

/**
 * The posting history, strictly: a missing file is an empty history; a file that cannot be read or parsed,
 * or has no `posts` array, throws StateUnavailableError.
 */
export function loadState(file: string): State {
  let raw: string;
  try { raw = fs.readFileSync(file, "utf8"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { posts: [] };
    throw new StateUnavailableError(`Posting history ${file} is unreadable (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}).`);
  }
  let s: unknown;
  try { s = JSON.parse(raw); } catch { throw new StateUnavailableError(`Posting history ${file} is not valid JSON.`); }
  const posts = (s as State | null)?.posts;
  if (!Array.isArray(posts) || posts.some((p) => !p || typeof p.key !== "string" || !Number.isFinite(Date.parse(p.at)))) {
    throw new StateUnavailableError(`Posting history ${file} has no valid posts list.`);
  }
  return s as State;
}

/** Lenient read for dry runs and previews: anything unreadable is an empty history. Never used to go live. */
export function readState(file: string): State {
  try { return loadState(file); } catch { return { posts: [] }; }
}

/**
 * The history a cycle runs on. Live: fail closed. Besides an unreadable file, a missing posted.json while
 * sent/ already holds posts means the history was lost (or X_STATE_DIR points elsewhere), so it refuses too.
 */
export function stateForCycle(cfg: Pick<AutopostConfig, "stateDir" | "live">): State {
  const file = stateFile(cfg);
  if (!cfg.live) return readState(file);
  const s = loadState(file);
  if (!fs.existsSync(file)) {
    const sent = path.join(cfg.stateDir, "sent");
    if (fs.existsSync(sent) && fs.readdirSync(sent).some((f) => f.endsWith(".json"))) {
      throw new StateUnavailableError(`Posting history ${file} is missing but ${sent} holds earlier posts: refusing to post.`);
    }
  }
  return s;
}

/* ---------------- run lock ---------------- */

/** Another cycle holds the lock (a second scheduler, or a loop and a manual run at once). */
export class LockHeldError extends Error {
  constructor(msg: string) { super(msg); this.name = "LockHeldError"; }
}

/** a lock older than this is taken over even if its process looks alive (a cycle takes seconds) */
export const LOCK_STALE_MS = 30 * 60_000;

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
};

/**
 * Runs fn while holding <stateDir>/autopost.lock (created exclusively). A lock whose process is gone, or
 * that is older than LOCK_STALE_MS, is taken over; any other lock throws LockHeldError.
 */
export async function withLock<T>(stateDir: string, fn: () => Promise<T>, now: () => number = Date.now): Promise<T> {
  fs.mkdirSync(stateDir, { recursive: true });
  const file = path.join(stateDir, "autopost.lock");
  const token = `${process.pid}:${now()}:${Math.random().toString(36).slice(2)}`;
  const take = () => { const fd = fs.openSync(file, "wx"); try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: now(), token })); } finally { fs.closeSync(fd); } };
  try { take(); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    let held: { pid?: number; at?: number } = {};
    try { held = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* half-written or unreadable: judged by age below */ }
    const age = now() - (Number.isFinite(held.at) ? held.at! : fs.statSync(file).mtimeMs);
    const gone = typeof held.pid === "number" && !alive(held.pid);
    if (!(age > LOCK_STALE_MS || gone)) throw new LockHeldError(`Another x-autopost cycle holds ${file} (pid ${held.pid ?? "?"}, ${Math.round(age / 1000)} s old).`);
    fs.rmSync(file, { force: true });
    try { take(); } catch (e2) {
      if ((e2 as NodeJS.ErrnoException).code === "EEXIST") throw new LockHeldError(`Another x-autopost cycle took ${file} first.`);
      throw e2;
    }
  }
  try { return await fn(); } finally {
    try { if (JSON.parse(fs.readFileSync(file, "utf8")).token === token) fs.rmSync(file, { force: true }); } catch { /* already gone */ }
  }
}
export function writeState(file: string, s: State) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(s, null, 1));
  fs.renameSync(`${file}.tmp`, file);
}

/* ---------------- rate limit and selection ---------------- */

const DAY = 86_400_000, MIN = 60_000;

/** Whether a post may go out now, and why not. */
export function gate(state: State, now: Date, cfg: AutopostConfig): { ok: true } | { ok: false; reason: string } {
  const h = now.getUTCHours();
  if (cfg.quietHoursUtc) {
    const [a, b] = cfg.quietHoursUtc;
    if (a < b ? h >= a && h < b : h >= a || h < b) return { ok: false, reason: `quiet hours ${a}:00–${b}:00 UTC` };
  }
  const t = now.getTime();
  const recent = state.posts.filter((p) => t - Date.parse(p.at) < DAY);
  if (recent.length >= cfg.maxPerDay) return { ok: false, reason: `${recent.length} posts in the last 24 h (max ${cfg.maxPerDay})` };
  const last = Math.max(-Infinity, ...state.posts.map((p) => Date.parse(p.at)));
  if (t - last < cfg.minGapMinutes * MIN) return { ok: false, reason: `last post ${Math.round((t - last) / MIN)} min ago (min gap ${cfg.minGapMinutes})` };
  return { ok: true };
}

/** Same type as one of the last three posts: ×0.75 each, so kinds rotate without banning a strong fact. */
export const typeDamp = (state: State, type: string) => 0.75 ** state.posts.slice(-3).filter((p) => p.type === type).length;

/** The best candidate that is new (key, pool and coin cooldowns), or null. */
export function selectNext(cands: Candidate[], state: State, now: Date, cfg: AutopostConfig): Candidate | null {
  const t = now.getTime();
  const within = (at: string, days: number) => t - Date.parse(at) < days * DAY;
  const keys = new Set(state.posts.filter((p) => within(p.at, cfg.repostAfterDays)).map((p) => p.key));
  const pools = new Set(state.posts.filter((p) => within(p.at, cfg.poolCooldownDays)).map((p) => p.pool));
  const coins = new Set(state.posts.filter((p) => within(p.at, cfg.coinCooldownDays)).map((p) => p.coin));
  let best: Candidate | null = null, bestS = -1;
  for (const c of cands) {
    if (keys.has(c.key) || pools.has(c.fact.pool) || coins.has(c.coin) || c.xScore < cfg.minScore) continue;
    const s = c.xScore * typeDamp(state, c.fact.type);
    if (s > bestS + 1e-9) { best = c; bestS = s; }
  }
  return best;
}

/* ---------------- one cycle ---------------- */

export interface PostDeps {
  /** sold token mint for the CA line; null when unknown (the pool address is shown instead) */
  mintOf?: (c: Candidate) => Promise<string | null>;
  /** the sold token's asset tag (src/asset-kind.ts) for ticker disambiguation; null when unknown */
  tagOf?: (c: Candidate) => Promise<AssetTag | null>;
  /** live posting: uploads the PNG and creates the post, returns the post id */
  publish?: (text: string, png: Buffer) => Promise<string>;
  log?: (s: string) => void;
}

export interface Queued { candidate: Candidate; post: ComposedPost; png: Buffer; mint: string | null; tag: AssetTag | null; base: string }

export async function prepare(c: Candidate, cfg: AutopostConfig, deps: PostDeps): Promise<Queued> {
  const mint = deps.mintOf ? await deps.mintOf(c).catch(() => null) : null;
  const tag = deps.tagOf ? await deps.tagOf(c).catch(() => null) : null;
  const post = composePost(c.fact, { mint, tag, origin: cfg.origin, link: cfg.link });
  const png = await renderCardPng(cardSpec(c.fact, { mint, tag, site: cfg.origin, quorum: c.input.quorum }));
  const slug = pairOf(c.fact.name).sold.replace(/[^A-Za-z0-9]+/g, "").slice(0, 16) || "coin";
  return { candidate: c, post, png, mint, tag, base: `${slug}-${c.fact.type}-${c.fact.pool.slice(0, 6)}` };
}

/** Writes the post text, its card and a JSON record to the queue folder; returns the file stem. */
export function writeQueued(dir: string, q: Queued, now: Date, prefix = ""): string {
  fs.mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
  const stem = `${prefix}${stamp}-${q.base}`;
  fs.writeFileSync(path.join(dir, `${stem}.txt`), q.post.text);
  fs.writeFileSync(path.join(dir, `${stem}.png`), q.png);
  fs.writeFileSync(path.join(dir, `${stem}.json`), JSON.stringify({
    key: q.candidate.key, type: q.candidate.fact.type, kicker: q.candidate.fact.kicker, pool: q.candidate.fact.pool, name: q.candidate.fact.name,
    mint: q.mint, assetTag: q.tag, xScore: q.candidate.xScore, engineScore: q.candidate.fact.score.total, weightedLength: q.post.length, priceUsd: q.post.priceUsd,
    url: q.post.url, headline: q.candidate.fact.headline, detail: q.candidate.fact.detail, scenario: q.candidate.fact.scenario, text: q.post.text,
  }, null, 1));
  return stem;
}

export type CycleResult =
  | { status: "skipped"; reason: string }
  | { status: "none"; reason: string }
  | { status: "queued"; file: string; queued: Queued }
  | { status: "posted"; postId: string; file: string; queued: Queued };

/**
 * One cycle: gate, select, prepare, then queue (dry run) or post (live). Records it in the state file.
 * Runs under the state folder's lock; live, it refuses (throws) when the history cannot be loaded.
 */
export async function runCycle(cands: Candidate[], now: Date, cfg: AutopostConfig, deps: PostDeps = {}): Promise<CycleResult> {
  if (cfg.live && !deps.publish) throw new Error("Live posting needs a publisher (X credentials).");
  return withLock(cfg.stateDir, () => cycleLocked(cands, now, cfg, deps));
}

async function cycleLocked(cands: Candidate[], now: Date, cfg: AutopostConfig, deps: PostDeps): Promise<CycleResult> {
  const file = stateFile(cfg);
  const state = stateForCycle(cfg);
  const g = gate(state, now, cfg);
  if (!g.ok) return { status: "skipped", reason: g.reason };
  const c = selectNext(cands, state, now, cfg);
  if (!c) return { status: "none", reason: "no new fact above the minimum score" };
  const q = await prepare(c, cfg, deps);
  const dir = path.join(cfg.stateDir, cfg.live ? "sent" : "queue");
  const stem = writeQueued(dir, q, now);
  const entry: PostedEntry = { key: c.key, pool: c.fact.pool, type: c.fact.type, coin: c.coin, at: now.toISOString(), mode: cfg.live ? "live" : "dry", text: q.post.text, file: stem };
  if (cfg.live) {
    if (!deps.publish) throw new Error("Live posting needs a publisher (X credentials).");
    entry.postId = await deps.publish(q.post.text, q.png);
    state.posts.push(entry);
    writeState(file, state);
    return { status: "posted", postId: entry.postId, file: stem, queued: q };
  }
  state.posts.push(entry);
  writeState(file, state);
  writePreviewPage(dir, state.posts.slice().reverse().map((p) => ({ stem: p.file ?? "", text: p.text, at: p.at })));
  return { status: "queued", file: stem, queued: q };
}

/**
 * The next n posts in order, as if each went out (dedupe and cooldowns applied, time gates ignored).
 * Writes nothing to the state file.
 */
export async function previewNext(cands: Candidate[], n: number, now: Date, cfg: AutopostConfig, deps: PostDeps = {}): Promise<Queued[]> {
  const state = readState(stateFile(cfg));
  const sim: State = { posts: [...state.posts] };
  const out: Queued[] = [];
  for (let k = 0; k < n; k++) {
    const c = selectNext(cands, sim, now, cfg);
    if (!c) break;
    const q = await prepare(c, cfg, deps);
    out.push(q);
    sim.posts.push({ key: c.key, pool: c.fact.pool, type: c.fact.type, coin: c.coin, at: now.toISOString(), mode: "dry", text: q.post.text });
  }
  return out;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]!));

/** A local review page for the queue folder: each post's text, length and card. */
export function previewHtml(items: Array<{ img: string; text: string; meta: string }>, title = "TailDrop X queue (dry run)"): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{margin:0;background:#0d1117;color:#e6edf3;font:15px/1.45 system-ui,sans-serif}main{max-width:760px;margin:0 auto;padding:24px 16px}h1{font-size:20px}article{border:1px solid #2a313c;border-radius:14px;padding:16px;margin:18px 0;background:#161b22}pre{white-space:pre-wrap;font:inherit;margin:0 0 12px}img{width:100%;border-radius:10px;border:1px solid #2a313c}.m{color:#9aa7b4;font-size:13px;margin-bottom:8px}</style></head>
<body><main><h1>${esc(title)}</h1><p class="m">Nothing here has been posted. Real posting needs X_AUTOPOST_LIVE=1 and X credentials (docs/X_AUTOPOST.md).</p>
${items.map((i) => `<article><div class="m">${esc(i.meta)}</div><pre>${esc(i.text)}</pre><img src="${esc(i.img)}" alt="stat card"></article>`).join("\n")}
</main></body></html>`;
}

function writePreviewPage(dir: string, items: Array<{ stem: string; text: string; at: string }>) {
  fs.writeFileSync(path.join(dir, "index.html"), previewHtml(items.map((i) => ({ img: `${i.stem}.png`, text: i.text, meta: `queued ${i.at}` }))));
}
export { writePreviewPage };
