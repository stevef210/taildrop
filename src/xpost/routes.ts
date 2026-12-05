/**
 * Server routes for sharing TailFacts on X (mounted by src/server.ts before the static app):
 *
 * - GET /og/:address[?type=]   stat card PNG for the pool's best postable fact in the latest collector cycle
 *                              (reports/panel-latest.json), or a TailDrop brand card when it has none.
 * - GET /p/:address?…          share link: the web app's index.html with og:/twitter: tags for that card,
 *                              which then opens the pool page at #/pool/<address>?… (same query).
 * - GET /x/preview             the next posts the auto-poster would queue (dry-run view; noindex).
 *
 * Facts come from the committed panel file (no Solana RPC). The sold token's asset tag, for ticker
 * disambiguation, comes from `opts.tags` (the server's 24 h CoinGecko tag cache), waited for at most
 * TAG_WAIT_MS; without it a colliding symbol is marked "not verified as". Facts and PNGs are cached per
 * version of the file and tag state, so a crawler storm costs one render per pool; the server also gives
 * these routes their own per-IP budget (src/api-guard.ts).
 */
import fs from "node:fs";
import path from "node:path";
import type express from "express";
import { panelCandidates, selectNext, previewHtml, configFromEnv, type Candidate, type State } from "./autopost.js";
import { composePost } from "./compose.js";
import { cardSpec, renderCardPng, type CardSpec } from "./card.js";
import { disambiguate, soldTagOf } from "./disambiguate.js";
import type { AssetTag, PoolAssetTags } from "../asset-kind.js";
import { fmtUtc } from "../tailfacts.js";

/** how long a card or preview waits for a CoinGecko asset tag before rendering without it */
export const TAG_WAIT_MS = 3000;

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TABS = new Set(["overview", "sensitivity", "holders", "strengthen", "changes", "market", "verification"]);

/** The pool page query a share link may carry, validated and in poolHash order. */
export function shareQuery(q: Record<string, unknown>): string {
  const out = new URLSearchParams();
  const s = (k: string) => (typeof q[k] === "string" ? (q[k] as string) : undefined);
  if (s("recorded") === "1") out.set("recorded", "1");
  if (s("tab") && TABS.has(s("tab")!) && s("tab") !== "overview") out.set("tab", s("tab")!);
  const size = Number(s("sizeUsd")), eps = Number(s("eps"));
  if (Number.isFinite(size) && size > 0 && size < 1e12) out.set("sizeUsd", String(size));
  if (Number.isFinite(eps) && eps > 0 && eps < 1) out.set("eps", String(eps));
  if (s("sell") && BASE58.test(s("sell")!)) out.set("sell", s("sell")!);
  if (s("ref") === "market") out.set("ref", "market");
  if (s("basis") === "impact") out.set("basis", "impact");
  return out.toString();
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]!));

export function brandSpec(site: string): CardSpec {
  return {
    pair: { sold: "Can you exit?", quote: "" }, kicker: "Solana long-tail liquidity",
    hero: "Exit Quorum", heroLabel: "the fewest LP wallets whose exit stops your sale",
    eli5: "Pick a Meteora pool and a sale size. TailDrop counts how many liquidity providers would have to leave before the sale can no longer clear within your price tolerance.",
    tiles: [], quorum: null, address: "Meteora DLMM pools on Solana", scenario: "Exact worst case under the modeled withdrawal assumptions",
    site: site.replace(/^https?:\/\//, "").replace(/\/$/, ""),
  };
}

export function mountXRoutes(app: express.Express, opts: { panelFile: string; webDist: string; tags?: (pool: string) => Promise<PoolAssetTags | null> }) {
  const cfg = configFromEnv();
  let cache: { mtimeMs: number; cands: Candidate[]; byPool: Map<string, Candidate[]>; cycle: string } | null = null;
  const pngs = new Map<string, Buffer>();
  const candidates = () => {
    if (!fs.existsSync(opts.panelFile)) return null;
    const mtimeMs = fs.statSync(opts.panelFile).mtimeMs;
    if (cache?.mtimeMs !== mtimeMs) {
      const panel = JSON.parse(fs.readFileSync(opts.panelFile, "utf8"));
      const cands = panelCandidates(panel);
      const byPool = new Map<string, Candidate[]>();
      for (const c of cands) byPool.set(c.fact.pool, [...(byPool.get(c.fact.pool) ?? []), c]);
      cache = { mtimeMs, cands, byPool, cycle: panel.cycle };
      pngs.clear();
    }
    return cache;
  };
  const pick = (address: string, type?: unknown) => {
    const list = candidates()?.byPool.get(address) ?? [];
    return (typeof type === "string" ? list.find((c) => c.fact.type === type) : undefined) ?? list[0] ?? null;
  };
  /** cached PNG; at most 150 kept (about 10 MB) */
  const png = async (key: string, spec: () => CardSpec) => {
    let b = pngs.get(key);
    if (!b) {
      b = await renderCardPng(spec());
      if (pngs.size >= 150) pngs.delete(pngs.keys().next().value!);
      pngs.set(key, b);
    }
    return b;
  };
  /** the sold token's tag, or null if none arrives within TAG_WAIT_MS (never throws) */
  const tagFor = async (c: Candidate): Promise<AssetTag | null> => {
    if (!opts.tags) return null;
    const t = await Promise.race([opts.tags(c.fact.pool).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), TAG_WAIT_MS).unref())]);
    return soldTagOf(c.coin, t);
  };
  /** absolute links in og tags: X_SITE_ORIGIN when set, else the host that was asked (https behind Render's proxy) */
  const origin = (req: express.Request) => (process.env.X_SITE_ORIGIN ?? `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");

  app.get("/og/:address", async (req, res) => {
    try {
      const a = String(req.params.address);
      const c = BASE58.test(a) ? pick(a, req.query.type) : null;
      const tag = c ? await tagFor(c) : null;
      // the card differs by what the tag says about the symbol, so that is part of the cache key
      const d = c ? disambiguate(c.fact.name.split("/")[0] ?? "", tag) : null;
      const body = c
        ? await png(`${c.fact.pool}|${c.fact.type}|${d?.status ?? "ok"}`, () => cardSpec(c.fact, { site: origin(req), quorum: c.input.quorum, tag }))
        : await png("brand", () => brandSpec(origin(req)));
      // a card rendered before the tag arrived is not kept long by crawlers
      res.setHeader("Cache-Control", `public, max-age=${d?.status === "unverified" && opts.tags ? 300 : 3600}`);
      res.type("image/png").send(body);
    } catch (e) {
      console.error(e);
      res.status(500).end();
    }
  });

  let indexHtml: string | null = null;
  app.get("/p/:address", async (req, res) => {
    const a = String(req.params.address);
    if (!BASE58.test(a)) return res.redirect(302, "/");
    const qs = shareQuery(req.query as Record<string, unknown>);
    const hash = `#/pool/${a}${qs ? `?${qs}` : ""}`;
    const c = pick(a, req.query.type);
    const o = origin(req);
    const title = c ? `${c.fact.name}: ${c.fact.kicker} · TailDrop` : "TailDrop · Exit Quorum analytics";
    const tag = c ? await tagFor(c) : null;
    const d = c ? disambiguate(c.fact.name.split("/")[0] ?? "", tag) : null;
    // the fact is from a collector read; the link opens the pool as it is now, and says so
    const desc = c
      ? `${d ? `${d.line}. ` : ""}${c.fact.headline} (Solana state ${fmtUtc(c.fact.scenario.at)}; the page shows the pool's current state.)`
      : "The fewest liquidity providers whose withdrawal stops your sale: the exact worst case under the modeled withdrawal assumptions, for Meteora DLMM pools on Solana.";
    const img = `${o}/og/${a}${c ? `?type=${c.fact.type}` : ""}`;
    const meta = [
      `<meta property="og:type" content="website">`, `<meta property="og:site_name" content="TailDrop">`,
      `<meta property="og:title" content="${esc(title)}">`, `<meta property="og:description" content="${esc(desc)}">`,
      `<meta property="og:url" content="${esc(`${o}/p/${a}${qs ? `?${qs}` : ""}`)}">`,
      `<meta property="og:image" content="${esc(img)}">`, `<meta property="og:image:width" content="1200">`, `<meta property="og:image:height" content="675">`,
      `<meta name="twitter:card" content="summary_large_image">`, `<meta name="twitter:title" content="${esc(title)}">`,
      `<meta name="twitter:description" content="${esc(desc)}">`, `<meta name="twitter:image" content="${esc(img)}">`,
      // people land on the pool page; crawlers read the tags above
      `<script>location.replace(${JSON.stringify(`/${hash}`).replace(/</g, "\\u003c")})</script>`,
    ].join("\n    ");
    const file = path.join(opts.webDist, "index.html");
    if (indexHtml === null && fs.existsSync(file)) indexHtml = fs.readFileSync(file, "utf8");
    const page = indexHtml
      // the site's own link preview (index.html's og:default block) gives way to this card's tags
      ? indexHtml.replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`).replace(/\s*<!-- og:default[\s\S]*?<!-- \/og:default -->/, "").replace("</head>", `    ${meta}\n  </head>`)
      : `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>\n    ${meta}\n</head><body><a href="/${esc(hash)}">Open in TailDrop</a></body></html>`;
    res.type("html").send(page);
  });

  app.get("/x/preview", async (_req, res) => {
    try {
    const c = candidates();
    if (!c) return res.status(404).send("No collector cycle in this build.");
    const sim: State = { posts: [] };
    const items: Array<{ img: string; text: string; meta: string }> = [];
    const picked: Candidate[] = [];
    for (let k = 0; k < 10; k++) {
      const n = selectNext(c.cands, sim, new Date(), { ...cfg, minScore: 0 });
      if (!n) break;
      sim.posts.push({ key: n.key, pool: n.fact.pool, type: n.fact.type, coin: n.coin, at: new Date().toISOString(), mode: "dry", text: "" });
      picked.push(n);
    }
    const tags = await Promise.all(picked.map(tagFor));
    picked.forEach((n, k) => {
      const post = composePost(n.fact, { origin: cfg.origin, link: cfg.link, tag: tags[k] });
      const d = disambiguate(n.coin, tags[k]);
      items.push({ img: `/og/${n.fact.pool}?type=${n.fact.type}`, text: post.text, meta: `#${k + 1} · ${n.fact.kicker} · x-score ${n.xScore} · ${post.length}/280 weighted${d ? ` · ticker: ${d.status === "unverified" ? "not verified (no CoinGecko tag)" : `CoinGecko tag ${tags[k]?.coinId ?? tags[k]?.kind}`}` : ""}` });
    });
    res.setHeader("X-Robots-Tag", "noindex");
    res.type("html").send(previewHtml(items, `TailDrop X preview: next ${items.length} posts (collector cycle ${c.cycle}; coin addresses are filled in by the poster)`));
    } catch (e) {
      console.error(e);
      res.status(500).send("Preview unavailable.");
    }
  });
}
