/**
 * The stat card: a 1200×675 PNG for one TailFact (the coin, its one best number, Exit Quorum, the brand).
 *
 * Rendered without a browser: satori lays out a small element tree and outputs SVG with text as paths
 * (fonts from @fontsource/inter, bundled), and resvg (WebAssembly, no native binary) rasterizes it. The
 * same fact always gives the same bytes, and it runs on the Render free instance (no Chromium).
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import satori from "satori";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import { fmtUsd, fmtPct, fmtTimes, fmtUtc, shortAddr, type TailFact } from "../tailfacts.js";
import { pairOf } from "./compose.js";

export const CARD_W = 1200, CARD_H = 675;

export interface CardSpec {
  pair: { sold: string; quote: string };
  kicker: string;
  /** the big number */
  hero: string;
  /** what the big number is, one short line */
  heroLabel: string;
  /** up to four supporting numbers */
  tiles: Array<{ label: string; value: string }>;
  /** plain-language explanation for a reader new to DeFi liquidity (one or two short sentences) */
  eli5: string;
  /** Exit Quorum as shown ("1", "∞" is written "no limit") */
  quorum: string | null;
  address: string;
  scenario: string;
  site: string;
}

/** The Inter subset bundled with the card covers Latin and general punctuation, not arrows or ∞. */
const safe = (s: string) => s.replace(/→/g, "to").replace(/∞/g, "no limit").replace(/≤/g, "at most").replace(/≥/g, "at least");
const v = (f: TailFact, k: string) => (typeof f.values[k] === "number" ? (f.values[k] as number) : null);
const qShow = (q: unknown) => (q === null ? "no limit" : typeof q === "number" ? String(q) : null);

/**
 * "Explain like I'm five": what the fact means in everyday words, from the same values as the hook.
 * Same wording rules as the facts (docs/TAILFACTS.md): structural, no intent or safety language.
 */
export function eli5(f: TailFact): string {
  const S = fmtUsd(f.scenario.sizeUsd), E = fmtPct(f.scenario.eps);
  const sold = pairOf(f.name).sold;
  switch (f.type) {
    case "single-withdrawal":
      return `LPs are the wallets whose money lets you sell. If the one that matters most here pulls out, a ${S} sale of ${sold} would average more than ${E} below the current price, fees included.`;
    case "reserve-gap":
      return `The pool reports ${fmtUsd(v(f, "reserveUsd"))}, but a seller only reaches ${fmtUsd(v(f, "depthUsd"))} of it before the average price falls ${E}. The rest is ${sold} itself or sits at prices far from today's.`;
    case "benchmark-decision": {
      const lp = f.values.largestLpQ, Q = v(f, "quorum");
      return lp === null
        ? `The usual check removes the biggest LPs one by one and finds no problem. Checking every combination finds ${Q} LP wallets whose exit stops a ${S} sale.`
        : `The usual check removes the biggest LPs one by one and needs ${lp}. Checking every combination finds that ${Q} LP wallet${Q === 1 ? "" : "s"} can already stop a ${S} sale.`;
    }
    case "withdrawal-tolerance": {
      const Q = f.values.quorum;
      if (Q === null) return `Part of this pool's liquidity is locked, and the locked part alone can take a ${S} sale within ${E}. Locks do expire.`;
      if (typeof Q === "number" && Q >= 11) return `The liquidity is spread across many wallets: any ${Q - 1} could leave and a ${S} sale would still clear within ${E}.`;
      return `Even if the wallet whose exit hurts most leaves, most of the depth a seller can use stays in the pool.`;
    }
    case "peer-outlier": {
      const low = (v(f, "worst1Usd") ?? 0) < (v(f, "peerMedianUsd") ?? 0);
      return low
        ? `Pools that report about the same size keep far more sellable depth after their worst LP exit. This one keeps much less.`
        : `Pools that report about the same size keep much less sellable depth after their worst LP exit. This one keeps far more.`;
    }
    case "concentration-paradox":
      return `Percentages can mislead: this pool loses most of its depth to one exit, yet still has more dollars left for sellers than a pool that loses little.`;
    case "hidden-dependency":
      return `The biggest LP is not the one sellers depend on most: a different wallet's exit removes more of the depth you can actually sell into.`;
    case "shared-lifeline":
      return `The same address holds the liquidity that matters most in several pools. That is an address match, not a claim about who controls it.`;
    case "expiry-cliff":
      return `Some liquidity is locked until a set time. If prices and amounts stay as they are, fewer LP exits would stop the sale after it unlocks. Not a forecast.`;
    default:
      return f.kicker;
  }
}

/** What the card shows for a fact: one hero number per type, from the fact's own values. */
export function cardSpec(f: TailFact, opts: { mint?: string | null; site: string; quorum?: number | null }): CardSpec {
  const pair = pairOf(f.name);
  const S = fmtUsd(f.scenario.sizeUsd), E = fmtPct(f.scenario.eps);
  let hero = "", heroLabel = "", tiles: CardSpec["tiles"] = [];
  let quorum = opts.quorum !== undefined ? qShow(opts.quorum) : qShow(f.values.quorum);
  switch (f.type) {
    case "single-withdrawal":
      hero = "1 wallet"; heroLabel = `can stop a ${S} sale within ${E}`; quorum = "1";
      tiles = [{ label: "Depth, every LP present", value: fmtUsd(v(f, "depthUsd")) }, { label: "After the worst single withdrawal", value: fmtUsd(v(f, "worst1Usd")) }];
      break;
    case "reserve-gap":
      hero = fmtUsd(v(f, "depthUsd")); heroLabel = `sells within a ${E} average discount`;
      tiles = [{ label: "Reported reserve", value: fmtUsd(v(f, "reserveUsd")) }, { label: "Depth / reserve", value: fmtPct(v(f, "depthShare")) }];
      break;
    case "benchmark-decision": {
      const lp = f.values.largestLpQ;
      hero = `${v(f, "quorum")} vs ${lp === null ? `>${v(f, "largestLpKMax")}` : lp}`;
      heroLabel = `withdrawals to stop a ${S} sale: exact vs largest-LP test`;
      tiles = [{ label: "Largest-LP stress test", value: lp === null ? `no break within ${v(f, "largestLpKMax")}` : String(lp) }];
      break;
    }
    case "withdrawal-tolerance": {
      const Q = f.values.quorum;
      if (Q === null) { hero = "No limit"; heroLabel = `no set of withdrawals stops a ${S} sale within ${E}`; tiles = [{ label: "Depth now", value: fmtUsd(v(f, "depthUsd")) }]; }
      else if (typeof Q === "number" && Q >= 11) { hero = String(Q); heroLabel = `LP withdrawals to stop a ${S} sale within ${E}`; tiles = [{ label: "Depth now", value: fmtUsd(v(f, "depthUsd")) }, { label: "After the worst single withdrawal", value: fmtUsd(v(f, "worst1Usd")) }]; }
      else { hero = fmtPct(v(f, "keptShare")); heroLabel = "of executable depth kept after the worst single withdrawal"; tiles = [{ label: "Depth now", value: fmtUsd(v(f, "depthUsd")) }, { label: "After the worst single withdrawal", value: fmtUsd(v(f, "worst1Usd")) }]; }
      break;
    }
    case "peer-outlier": {
      const W1 = v(f, "worst1Usd")!, med = v(f, "peerMedianUsd")!;
      const low = W1 < med;
      hero = fmtTimes(low ? med / Math.max(W1, 1e-9) : W1 / med); heroLabel = `${low ? "less" : "more"} depth after the worst exit than similar pools`;
      tiles = [{ label: "After the worst single withdrawal", value: fmtUsd(W1) }, { label: `Median of ${v(f, "peers")} similar reserves`, value: fmtUsd(med) }];
      break;
    }
    case "concentration-paradox": {
      const W1 = v(f, "worst1Usd")!, pW = v(f, "peerWorst1Usd")!;
      hero = fmtTimes(W1 / pW); heroLabel = `more depth kept than ${f.peers?.[0]?.name ?? "its peer"}, after losing ${fmtPct(1 - (v(f, "keptShare") ?? 0))}`;
      tiles = [{ label: "Kept here", value: `${fmtPct(v(f, "keptShare"))} · ${fmtUsd(W1)}` }, { label: `Kept, ${f.peers?.[0]?.name ?? "peer"}`, value: `${fmtPct(v(f, "peerKeptShare"))} · ${fmtUsd(pW)}` }];
      break;
    }
    case "hidden-dependency":
      hero = fmtUsd(v(f, "worst1Usd")); heroLabel = "left after the worst single withdrawal (not the largest LP)";
      tiles = [{ label: "Largest LP removed", value: fmtUsd(v(f, "naive1Usd")) }, { label: "Depth now", value: fmtUsd(v(f, "depthUsd")) }];
      break;
    case "shared-lifeline":
      hero = `${(v(f, "otherPools") ?? 0) + 1} pools`; heroLabel = "share one worst-exit LP wallet (an address, not a claim about control)";
      tiles = [{ label: "Wallet", value: shortAddr(String(f.values.member ?? "")) }, { label: "Depth it removes here", value: fmtUsd(f.magnitudeUsd) }];
      break;
    case "expiry-cliff":
      hero = `${qShow(f.values.quorumNow)} to ${qShow(f.values.quorumAfter)}`; heroLabel = `Exit Quorum when locks release, ${fmtUtc(v(f, "atSec"))} (not a forecast)`;
      tiles = [{ label: "Positions released", value: String(v(f, "positionsReleased")) }];
      break;
    default:
      hero = f.magnitudeUsd !== null ? fmtUsd(f.magnitudeUsd) : fmtPct(f.magnitudePct); heroLabel = f.kicker;
      tiles = f.numbers.slice(0, 3);
  }
  return {
    pair, kicker: f.kicker, hero: safe(hero), heroLabel: safe(heroLabel), eli5: safe(eli5(f)),
    tiles: tiles.slice(0, 3).map((t) => ({ label: safe(t.label), value: safe(t.value) })),
    quorum,
    address: opts.mint ? `CA ${shortAddr(opts.mint)}` : `Pool ${shortAddr(f.pool)}`,
    scenario: safe(`Sell ${S} within ${E} average discount · Solana state ${fmtUtc(f.scenario.at)}`),
    site: opts.site.replace(/^https?:\/\//, "").replace(/\/$/, ""),
  };
}

/* ---------------- rendering ---------------- */

const require_ = createRequire(import.meta.url);
let ready: Promise<{ fonts: Array<{ name: string; data: Buffer; weight: 400 | 600 | 800; style: "normal" }> }> | null = null;

function init() {
  return (ready ??= (async () => {
    await initWasm(fs.readFileSync(require_.resolve("@resvg/resvg-wasm/index_bg.wasm")));
    const font = (w: 400 | 600 | 800) => ({
      name: "Inter", weight: w, style: "normal" as const,
      data: fs.readFileSync(require_.resolve(`@fontsource/inter/files/inter-latin-${w}-normal.woff`)),
    });
    return { fonts: [font(400), font(600), font(800)] };
  })());
}

/** a satori element without JSX */
type El = { type: string; props: Record<string, unknown> & { style?: Record<string, unknown>; children?: unknown } };
const h = (type: string, style: Record<string, unknown>, ...children: unknown[]): El =>
  ({ type, props: { style: { display: "flex", ...style }, children: children.length === 1 ? children[0] : children } });

const C = { bg: "#0d1117", panel: "#161b22", line: "#2a313c", ink: "#e6edf3", muted: "#9aa7b4", green: "#35c46c", brand: "#168a46", lime: "#c8f25a" };

/** the TailDrop mark (web/public/favicon.svg) as a data URI */
const MARK = `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#168a46"/><path d="M6.5 9.5C13.5 6 21.5 9 21.8 15.6c.2 4.4-2.9 7.4-6.6 7.4-3 0-5-2-5-4.4 0-2.1 1.6-3.6 3.6-3.6 1.5 0 2.6 1 2.6 2.3" fill="none" stroke="#ffffff" stroke-width="3.1" stroke-linecap="round" stroke-linejoin="round"/><ellipse cx="7.2" cy="9.4" rx="3.4" ry="2.5" transform="rotate(-18 7.2 9.4)" fill="#ffffff"/><circle cx="6.2" cy="8.8" r="0.8" fill="#168a46"/><path d="M25.2 19.2c1.9 2.3 2.8 3.8 2.8 5.1a2.8 2.8 0 0 1-5.6 0c0-1.3.9-2.8 2.8-5.1z" fill="#c8f25a"/></svg>`).toString("base64")}`;

function tree(s: CardSpec): El {
  const heroSize = s.hero.length <= 6 ? 140 : s.hero.length <= 9 ? 116 : 92;
  const PAD_X = 56, INNER = CARD_W - 2 * PAD_X, RIGHT = 400, GAP = 40, LEFT = INNER - RIGHT - GAP;
  return h("div", { width: CARD_W, height: CARD_H, flexDirection: "column", background: C.bg, color: C.ink, fontFamily: "Inter", padding: `40px ${PAD_X}px 30px` },
    // top: brand and kicker
    h("div", { width: INNER, height: 52, alignItems: "center", justifyContent: "space-between" },
      h("div", { alignItems: "center", gap: 14 },
        { type: "img", props: { src: MARK, width: 44, height: 44 } },
        h("div", { fontSize: 30, fontWeight: 800 }, h("span", {}, "Tail"), h("span", { color: C.green }, "Drop")),
        h("div", { fontSize: 20, color: C.muted, marginLeft: 6 }, "Exit Quorum analytics"),
      ),
      h("div", { fontSize: 18, fontWeight: 600, color: C.bg, background: C.lime, padding: "8px 16px", borderRadius: 999, maxWidth: 470 }, s.kicker),
    ),
    // middle: coin and hero number | Exit Quorum and tiles
    h("div", { width: INNER, height: 372, marginTop: 18, gap: GAP, overflow: "hidden" },
      h("div", { flexDirection: "column", width: LEFT },
        h("div", { alignItems: "baseline", gap: 12 },
          h("div", { fontSize: 54, fontWeight: 800 }, s.pair.sold),
          h("div", { fontSize: 30, color: C.muted }, s.pair.quote ? `/ ${s.pair.quote}` : ""),
        ),
        h("div", { fontSize: 20, color: C.muted, marginTop: 2 }, s.address),
        h("div", { fontSize: heroSize, fontWeight: 800, color: C.green, lineHeight: 1, marginTop: 26, letterSpacing: -3 }, s.hero),
        h("div", { fontSize: 30, fontWeight: 600, marginTop: 16, lineHeight: 1.25, width: LEFT }, s.heroLabel),
      ),
      h("div", { flexDirection: "column", width: RIGHT, gap: 14, justifyContent: "center" },
        ...(s.quorum !== null ? [h("div", { flexDirection: "column", background: C.panel, border: `2px solid ${C.green}`, borderRadius: 18, padding: "14px 22px" },
          h("div", { fontSize: 18, color: C.muted }, "Exit Quorum"),
          h("div", { fontSize: 48, fontWeight: 800, color: C.green, lineHeight: 1.1 }, s.quorum),
          h("div", { fontSize: 16, color: C.muted }, "fewest LP wallets whose exit stops the sale"),
        )] : []),
        ...s.tiles.map((t) => h("div", { flexDirection: "column", background: C.panel, border: `1px solid ${C.line}`, borderRadius: 18, padding: "12px 22px" },
          h("div", { fontSize: 18, color: C.muted }, t.label),
          h("div", { fontSize: 32, fontWeight: 800 }, t.value),
        )),
      ),
    ),
    // ELI5: the fact in everyday words
    h("div", { width: INNER, marginTop: 14, alignItems: "center", gap: 16, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16, padding: "12px 20px" },
      h("div", { fontSize: 17, fontWeight: 800, color: C.bg, background: C.lime, padding: "4px 10px", borderRadius: 8 }, "ELI5"),
      h("div", { fontSize: 21, lineHeight: 1.3, width: INNER - 120 }, s.eli5),
    ),
    // footer: scenario, site, data credit
    h("div", { width: INNER, borderTop: `1px solid ${C.line}`, paddingTop: 12, marginTop: 14, justifyContent: "space-between", alignItems: "center", fontSize: 17, color: C.muted },
      h("div", {}, s.scenario),
      h("div", { gap: 16 }, h("span", { color: C.ink, fontWeight: 600 }, s.site), h("span", {}, "Data: CoinGecko API")),
    ),
  );
}

/** SVG of the card (text as paths). */
export async function renderCardSvg(s: CardSpec): Promise<string> {
  const { fonts } = await init();
  return satori(tree(s) as never, { width: CARD_W, height: CARD_H, fonts });
}

/** PNG of the card. */
export async function renderCardPng(s: CardSpec): Promise<Buffer> {
  const svg = await renderCardSvg(s);
  const r = new Resvg(svg, { fitTo: { mode: "original" }, background: C.bg });
  const png = r.render().asPng();
  r.free();
  return Buffer.from(png);
}
