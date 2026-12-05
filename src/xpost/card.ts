/**
 * The stat card: a 1200×675 PNG for one TailFact (the coin, its one best number drawn as a chart, Exit
 * Quorum, an ELI5 line, the brand).
 *
 * Rendered without a browser: satori lays out a small element tree and outputs SVG with text as paths
 * (fonts from @fontsource/inter, bundled), and resvg (WebAssembly, no native binary) rasterizes it. The
 * same fact always gives the same bytes, and it runs on the Render free instance (no Chromium).
 *
 * Sized for where it is seen: an X timeline shows it about 506 px wide on a phone (0.42×), so no text is
 * set below 20 px here (about 8.5 px on the phone) and the parts that carry the story are 28 px and up.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import satori from "satori";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import { fmtUsd, fmtPct, fmtTimes, fmtUtc, shortAddr, type TailFact } from "../tailfacts.js";
import { pairOf } from "./compose.js";
import { disambiguate } from "./disambiguate.js";
import type { AssetTag } from "../asset-kind.js";

export const CARD_W = 1200, CARD_H = 675;

/** One bar of the card's chart: share of the longest bar (0–1), drawn with a visible minimum. */
export interface CardBar { label: string; value: string; frac: number; accent?: boolean }

export interface CardSpec {
  pair: { sold: string; quote: string };
  kicker: string;
  /** the big number */
  hero: string;
  /** what the big number is, one short line */
  heroLabel: string;
  /** supporting numbers (shown when there is no chart; also the data behind the chart) */
  tiles: Array<{ label: string; value: string }>;
  /** the best stat drawn: two or three bars on one linear scale, and a marker for the sale */
  bars?: { rows: CardBar[]; marker?: { frac: number; label: string } };
  /** a count drawn as dots: e.g. the largest-LP test's withdrawals vs the exact worst case */
  dots?: Array<{ label: string; filled: number; total: number; value: string; accent?: boolean; /** withdrawals past the drawn dots, shown as "+N" */ more?: number }>;
  /** plain-language explanation for a reader new to DeFi liquidity (one or two short sentences) */
  eli5: string;
  /** Exit Quorum as shown ("1", "∞" is written "no limit") */
  quorum: string | null;
  address: string;
  /** "Solana token named BTC — not Bitcoin" when the symbol names a well-known asset the tag does not confirm */
  disambiguation?: string | null;
  scenario: string;
  site: string;
}

/** The Inter subset bundled with the card covers Latin and general punctuation, not arrows or ∞. */
const safe = (s: string) => s.replace(/→/g, "to").replace(/∞/g, "no limit").replace(/≤/g, "at most").replace(/≥/g, "at least");
const v = (f: TailFact, k: string) => (typeof f.values[k] === "number" ? (f.values[k] as number) : null);
const qShow = (q: unknown) => (q === null ? "no limit" : typeof q === "number" ? String(q) : null);
const frac = (x: number | null, max: number | null) => (x === null || max === null || !(max > 0) ? 0 : Math.max(0, Math.min(1, x / max)));

/**
 * "Explain like I'm five": what the fact means in everyday words, from the same values as the hook.
 * Same wording rules as the facts (docs/TAILFACTS.md): structural, no intent or safety language.
 * Kept to about 150 characters so it sets in two lines on the card.
 */
export function eli5(f: TailFact): string {
  const S = fmtUsd(f.scenario.sizeUsd), E = fmtPct(f.scenario.eps);
  const sold = pairOf(f.name).sold;
  switch (f.type) {
    case "single-withdrawal":
      return `LPs are the wallets whose money lets you sell. If the one that matters most leaves, a ${S} sale costs more than ${E} on average.`;
    case "reserve-gap":
      return `The pool reports ${fmtUsd(v(f, "reserveUsd"))}, but a seller reaches only ${fmtUsd(v(f, "depthUsd"))} of it before the average price falls ${E}. The rest is ${sold} or priced far away.`;
    case "benchmark-decision": {
      const lp = f.values.largestLpQ, Q = v(f, "quorum");
      return lp === null
        ? `The usual check pulls the biggest LPs one by one and finds no problem. The exact worst case, under the modeled withdrawals, needs ${Q} to stop a ${S} sale.`
        : `The usual check pulls the biggest LPs one by one and needs ${lp}. The exact worst case, under the modeled withdrawals, needs ${Q} to stop a ${S} sale.`;
    }
    case "withdrawal-tolerance": {
      const Q = f.values.quorum;
      if (Q === null) return `Locked liquidity alone can take a ${S} sale within ${E}, whoever withdraws. Locks do expire.`;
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
      return `Percentages can mislead: this pool loses most of its depth to one exit, yet has more dollars left for sellers than a pool that loses little.`;
    case "hidden-dependency":
      return `The biggest LP is not the one sellers depend on most: a different wallet's exit removes more of the depth you can sell into.`;
    case "shared-lifeline":
      return `The same address holds the liquidity that matters most in several pools. An address match, not a claim about who controls it.`;
    case "expiry-cliff":
      return `Some liquidity is locked until a set time. If nothing else changes, fewer LP exits would stop the sale after it unlocks. Not a forecast.`;
    default:
      return f.kicker;
  }
}

/** What the card shows for a fact: one hero number per type, from the fact's own values. */
export function cardSpec(f: TailFact, opts: { mint?: string | null; site: string; quorum?: number | null; /** the sold token's asset tag; undefined or null = not looked up */ tag?: AssetTag | null }): CardSpec {
  const pair = pairOf(f.name);
  const S = fmtUsd(f.scenario.sizeUsd), E = fmtPct(f.scenario.eps), size = f.scenario.sizeUsd;
  let hero = "", heroLabel = "", tiles: CardSpec["tiles"] = [];
  let bars: CardSpec["bars"], dots: CardSpec["dots"];
  let quorum = opts.quorum !== undefined ? qShow(opts.quorum) : qShow(f.values.quorum);
  switch (f.type) {
    case "single-withdrawal": {
      const D = v(f, "depthUsd"), W1 = v(f, "worst1Usd");
      hero = "1 wallet"; heroLabel = `can stop a ${S} sale`; quorum = "1";
      tiles = [{ label: "Every LP present", value: fmtUsd(D) }, { label: "After the worst single withdrawal", value: fmtUsd(W1) }];
      bars = { rows: [{ label: tiles[0].label, value: tiles[0].value, frac: 1 }, { label: tiles[1].label, value: tiles[1].value, frac: frac(W1, D), accent: true }], marker: { frac: frac(size, D), label: `${S} sale` } };
      break;
    }
    case "reserve-gap": {
      const R = v(f, "reserveUsd"), D = v(f, "depthUsd");
      hero = fmtUsd(D); heroLabel = `is all that sells within ${E}`;
      tiles = [{ label: "Reported reserve", value: fmtUsd(R) }, { label: `Sellable within ${E}`, value: `${fmtUsd(D)} · ${fmtPct(v(f, "depthShare"))}` }];
      bars = { rows: [{ label: tiles[0].label, value: tiles[0].value, frac: 1 }, { label: tiles[1].label, value: tiles[1].value, frac: frac(D, R), accent: true }] };
      break;
    }
    case "benchmark-decision": {
      const lp = f.values.largestLpQ, Q = v(f, "quorum") ?? 0, kMax = v(f, "largestLpKMax") ?? 0;
      const total = Math.min(12, Math.max(kMax, typeof lp === "number" ? lp : 0, Q));
      hero = `${Q} vs ${lp === null ? `${kMax}+` : lp}`;
      heroLabel = `LP exits to stop a ${S} sale: exact worst case vs the usual test`;
      tiles = [{ label: "Largest-LP stress test", value: lp === null ? `no break within ${kMax}` : `${lp} withdrawals` }, { label: "Exact worst case", value: `${Q} withdrawal${Q === 1 ? "" : "s"}` }];
      // at most 12 dots a row; a count past that shows as "+N", so the dots never understate it
      const lpN = lp === null ? kMax : (lp as number);
      dots = [
        { label: "Usual largest-LP test: pull the biggest first", filled: lp === null ? 0 : Math.min(total, lpN), total: Math.min(total, lpN), value: lp === null ? "no break" : String(lp), more: Math.max(0, lpN - total) },
        { label: "Exact worst case (modeled withdrawals)", filled: Math.min(total, Q), total: Math.min(total, Q), value: String(Q), accent: true, more: Math.max(0, Q - total) },
      ];
      break;
    }
    case "withdrawal-tolerance": {
      const Q = f.values.quorum, D = v(f, "depthUsd"), W1 = v(f, "worst1Usd");
      tiles = [{ label: "Depth now", value: fmtUsd(D) }, ...(W1 !== null ? [{ label: "After the worst single withdrawal", value: fmtUsd(W1) }] : [])];
      if (Q === null) { hero = "No limit"; heroLabel = `no set of LP exits stops a ${S} sale`; }
      else if (typeof Q === "number" && Q >= 11) { hero = String(Q); heroLabel = `LP exits needed to stop a ${S} sale`; }
      else { hero = fmtPct(v(f, "keptShare")); heroLabel = "of the depth survives the worst exit"; }
      bars = { rows: tiles.map((t, k) => ({ label: t.label, value: t.value, frac: k === 0 ? 1 : frac(W1, D), accent: k === 1 })), marker: { frac: frac(size, D), label: `${S} sale` } };
      break;
    }
    case "peer-outlier": {
      const W1 = v(f, "worst1Usd")!, med = v(f, "peerMedianUsd")!, low = W1 < med, max = Math.max(W1, med);
      hero = fmtTimes(low ? med / Math.max(W1, 1e-9) : W1 / med); heroLabel = `${low ? "less" : "more"} depth after the worst exit than similar pools`;
      tiles = [{ label: `${pair.sold}, after its worst exit`, value: fmtUsd(W1) }, { label: `Median of ${v(f, "peers")} similar pools`, value: fmtUsd(med) }];
      bars = { rows: [{ ...tiles[1], frac: frac(med, max) }, { ...tiles[0], frac: frac(W1, max), accent: true }] };
      break;
    }
    case "concentration-paradox": {
      const W1 = v(f, "worst1Usd")!, pW = v(f, "peerWorst1Usd")!, peer = f.peers?.[0]?.name ?? "peer";
      hero = fmtTimes(W1 / pW); heroLabel = `more depth left than ${peer}`;
      tiles = [{ label: `${pair.sold}: loses ${fmtPct(1 - (v(f, "keptShare") ?? 0))}, keeps`, value: fmtUsd(W1) }, { label: `${peer}: loses ${fmtPct(1 - (v(f, "peerKeptShare") ?? 0))}, keeps`, value: fmtUsd(pW) }];
      bars = { rows: [{ ...tiles[0], frac: 1, accent: true }, { ...tiles[1], frac: frac(pW, W1) }] };
      break;
    }
    case "hidden-dependency": {
      const N1 = v(f, "naive1Usd"), W1 = v(f, "worst1Usd"), D = v(f, "depthUsd");
      hero = fmtUsd(W1); heroLabel = "left after the worst exit, not the largest LP's";
      tiles = [{ label: "Depth now", value: fmtUsd(D) }, { label: "Largest LP removed", value: fmtUsd(N1) }, { label: "Worst single withdrawal", value: fmtUsd(W1) }];
      bars = { rows: tiles.map((t, k) => ({ ...t, frac: frac(k === 0 ? D : k === 1 ? N1 : W1, D), accent: k === 2 })) };
      break;
    }
    case "shared-lifeline":
      hero = `${(v(f, "otherPools") ?? 0) + 1} pools`; heroLabel = "share one worst-exit LP wallet";
      tiles = [{ label: "Wallet (an address, not a claim about control)", value: shortAddr(String(f.values.member ?? "")) }, { label: "Depth its exit removes here", value: fmtUsd(f.magnitudeUsd) }];
      break;
    case "expiry-cliff":
      hero = `${qShow(f.values.quorumNow)} to ${qShow(f.values.quorumAfter)}`; heroLabel = `Exit Quorum after locks release (not a forecast)`;
      tiles = [{ label: "Release", value: fmtUtc(v(f, "atSec")) }, { label: "Positions released", value: String(v(f, "positionsReleased")) }];
      break;
    default:
      hero = f.magnitudeUsd !== null ? fmtUsd(f.magnitudeUsd) : fmtPct(f.magnitudePct); heroLabel = f.kicker;
      tiles = f.numbers.slice(0, 3);
  }
  const s = (t: { label: string; value: string }) => ({ label: safe(t.label), value: safe(t.value) });
  return {
    pair, kicker: f.kicker, hero: safe(hero), heroLabel: safe(heroLabel), eli5: safe(eli5(f)),
    tiles: tiles.slice(0, 3).map(s),
    ...(bars ? { bars: { rows: bars.rows.map((b) => ({ ...b, ...s(b) })), marker: bars.marker && bars.marker.frac > 0 && bars.marker.frac <= 1 ? { ...bars.marker, label: safe(bars.marker.label) } : undefined } } : {}),
    ...(dots ? { dots: dots.map((d) => ({ ...d, label: safe(d.label), value: safe(d.value) })) } : {}),
    quorum,
    address: opts.mint ? `CA ${shortAddr(opts.mint)}` : `Pool ${shortAddr(f.pool)}`,
    disambiguation: disambiguate(pair.sold, opts.tag)?.line ?? null,
    scenario: safe(`Sale ${S} at ${E} avg. discount · ${fmtUtc(f.scenario.at)}`),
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

const C = { bg: "#0d1117", panel: "#161b22", line: "#2a313c", track: "#222a35", ink: "#e6edf3", muted: "#a3afbc", green: "#35c46c", brand: "#168a46", lime: "#c8f25a" };

/** the TailDrop mark (web/public/favicon.svg) as a data URI */
const MARK = `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#168a46"/><path d="M6.5 9.5C13.5 6 21.5 9 21.8 15.6c.2 4.4-2.9 7.4-6.6 7.4-3 0-5-2-5-4.4 0-2.1 1.6-3.6 3.6-3.6 1.5 0 2.6 1 2.6 2.3" fill="none" stroke="#ffffff" stroke-width="3.1" stroke-linecap="round" stroke-linejoin="round"/><ellipse cx="7.2" cy="9.4" rx="3.4" ry="2.5" transform="rotate(-18 7.2 9.4)" fill="#ffffff"/><circle cx="6.2" cy="8.8" r="0.8" fill="#168a46"/><path d="M25.2 19.2c1.9 2.3 2.8 3.8 2.8 5.1a2.8 2.8 0 0 1-5.6 0c0-1.3.9-2.8 2.8-5.1z" fill="#c8f25a"/></svg>`).toString("base64")}`;

const PAD = 56, INNER = CARD_W - 2 * PAD, RIGHT = 470, GAP = 44, LEFT = INNER - RIGHT - GAP;

/** bars on one linear scale; the accent bar is lime, a white tick on each bar marks the sale */
function barChart(b: NonNullable<CardSpec["bars"]>): El {
  const W = RIGHT, mx = b.marker ? Math.min(W - 3, Math.round(b.marker.frac * W)) : 0;
  return h("div", { flexDirection: "column", width: W, gap: 22 },
    ...b.rows.map((r) => h("div", { flexDirection: "column", width: W },
      h("div", { justifyContent: "space-between", alignItems: "baseline", width: W },
        h("div", { fontSize: 22, color: C.muted }, r.label),
        h("div", { fontSize: 34, fontWeight: 800, color: r.accent ? C.lime : C.ink }, r.value)),
      h("div", { width: W, height: 30, background: C.track, borderRadius: 8, marginTop: 6, position: "relative" },
        h("div", { width: r.frac > 0 ? Math.max(6, Math.round(r.frac * W)) : 0, height: 30, background: r.accent ? C.lime : C.brand, borderRadius: 8 }),
        ...(b.marker ? [h("div", { position: "absolute", left: mx, top: -5, width: 4, height: 40, background: C.ink, borderRadius: 2 })] : [])),
    )),
    ...(b.marker ? [h("div", { marginLeft: Math.min(W - 170, Math.max(0, mx - 10)), marginTop: -12, fontSize: 20, fontWeight: 600, color: C.ink }, `| ${b.marker.label}`)] : []),
  );
}

/** a count as dots, one per LP withdrawal: filled = the withdrawals that stop the sale; hollow = searched, no break */
function dotChart(rows: NonNullable<CardSpec["dots"]>): El {
  // room for the value, and for a "+N" past the drawn dots when a row has one
  const extra = rows.some((r) => r.more) ? 56 : 0;
  const most = Math.max(...rows.map((r) => r.total)), d = Math.min(30, Math.floor((RIGHT - 170 - extra) / most) - 8);
  return h("div", { flexDirection: "column", width: RIGHT, gap: 26 },
    ...rows.map((r) => h("div", { flexDirection: "column", width: RIGHT },
      h("div", { fontSize: 22, color: C.muted }, r.label),
      h("div", { alignItems: "center", gap: 8, marginTop: 10 },
        ...Array.from({ length: r.total }, (_, k) => {
          const on = k < r.filled, col = r.accent ? C.lime : C.ink;
          return h("div", { width: d, height: d, borderRadius: d / 2, background: on ? col : "transparent", border: `3px solid ${on ? col : "#4a5563"}` });
        }),
        ...(r.more ? [h("div", { fontSize: 22, fontWeight: 700, color: C.muted, whiteSpace: "nowrap" }, `+${r.more}`)] : []),
        h("div", { fontSize: 30, fontWeight: 800, color: r.accent ? C.lime : C.ink, marginLeft: 10, whiteSpace: "nowrap" }, r.value)),
    )));
}

function tileStack(tiles: CardSpec["tiles"]): El {
  return h("div", { flexDirection: "column", width: RIGHT, gap: 14 },
    ...tiles.map((t) => h("div", { flexDirection: "column", background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16, padding: "12px 20px" },
      h("div", { fontSize: 22, color: C.muted }, t.label),
      h("div", { fontSize: 36, fontWeight: 800 }, t.value))));
}

function tree(s: CardSpec): El {
  const heroSize = s.hero.length <= 4 ? 168 : s.hero.length <= 6 ? 150 : s.hero.length <= 9 ? 118 : 92;
  // satori boxes are content-box: padding adds to width/height, so the root's size is the inner area
  return h("div", { width: INNER, height: CARD_H - 34 - 26, flexDirection: "column", background: C.bg, color: C.ink, fontFamily: "Inter", padding: `34px ${PAD}px 26px` },
    // brand | what kind of fact (outlined: lime is kept for the numbers that matter)
    h("div", { width: INNER, height: 46, alignItems: "center", justifyContent: "space-between" },
      h("div", { alignItems: "center", gap: 12 },
        { type: "img", props: { src: MARK, width: 42, height: 42 } },
        h("div", { fontSize: 30, fontWeight: 800 }, h("span", {}, "Tail"), h("span", { color: C.green }, "Drop"))),
      h("div", { fontSize: 22, fontWeight: 600, color: C.ink, border: `2px solid ${C.line}`, padding: "5px 16px", borderRadius: 999 }, s.kicker),
    ),
    // coin, Exit Quorum chip, address
    h("div", { width: INNER, marginTop: 20, alignItems: "center", gap: 18 },
      h("div", { alignItems: "baseline", gap: 10 },
        h("div", { fontSize: 58, fontWeight: 800, letterSpacing: -1 }, s.pair.sold),
        h("div", { fontSize: 32, color: C.muted }, s.pair.quote ? `/ ${s.pair.quote}` : "")),
      ...(s.quorum !== null ? [h("div", { alignItems: "baseline", gap: 8, border: `2px solid ${C.green}`, borderRadius: 12, padding: "4px 14px" },
        h("div", { fontSize: 22, color: C.muted }, "Exit Quorum"),
        h("div", { fontSize: 30, fontWeight: 800, color: C.green }, s.quorum))] : []),
    ),
    s.disambiguation
      ? h("div", { alignItems: "center", gap: 14, marginTop: 2 },
        h("div", { fontSize: 22, color: C.muted }, s.address),
        // what the symbol is not: set in ink on an outlined chip so it reads on the phone timeline
        h("div", { fontSize: 22, fontWeight: 800, color: C.ink, border: `2px solid ${C.lime}`, borderRadius: 8, padding: "2px 12px" }, s.disambiguation))
      : h("div", { fontSize: 22, color: C.muted, marginTop: 2 }, s.address),
    // hero | chart
    h("div", { width: INNER, flexGrow: 1, alignItems: "center", gap: GAP },
      h("div", { flexDirection: "column", width: LEFT },
        h("div", { fontSize: heroSize, fontWeight: 800, color: C.green, lineHeight: 1, letterSpacing: -4 }, s.hero),
        h("div", { fontSize: 34, fontWeight: 600, marginTop: 10, lineHeight: 1.2, width: LEFT }, s.heroLabel),
      ),
      s.bars ? barChart(s.bars) : s.dots ? dotChart(s.dots) : tileStack(s.tiles),
    ),
    // ELI5
    h("div", { width: INNER - 46, alignItems: "center", gap: 18, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16, padding: "14px 22px" },
      h("div", { fontSize: 22, fontWeight: 800, color: C.bg, background: C.lime, padding: "4px 10px", borderRadius: 8, flexShrink: 0 }, "ELI5"),
      h("div", { fontSize: 26, lineHeight: 1.3, width: INNER - 46 - 80 - 18 }, s.eli5),
    ),
    // footer: the site is the call to action (posts carry no link), then scenario and data credit
    h("div", { width: INNER, marginTop: 14, justifyContent: "space-between", alignItems: "center" },
      // the credit never wraps under the site: a long scenario is cut short instead (audit B11)
      h("div", { fontSize: 18, color: C.muted, flexShrink: 1, minWidth: 0, marginRight: 16 },
        h("div", { flexShrink: 1, minWidth: 0, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }, s.scenario),
        h("div", { flexShrink: 0, whiteSpace: "nowrap" }, " · Data: CoinGecko API"),
      ),
      h("div", { fontSize: 24, fontWeight: 800, color: C.green, flexShrink: 0 }, s.site),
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
