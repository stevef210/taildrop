/**
 * Profile pictures and headers for TailDrop's X account, rendered like the stat cards (satori + resvg,
 * no browser). Uses only TailDrop's own mark and colors (docs/BRAND.md); nothing from CoinGecko.
 *
 *   npx tsx scripts/x-brand-assets.ts        → docs/x-brand/pfp-*.png (800×800), header-*.png (3000×1000)
 *
 * X shows the profile picture as a circle and crops the header on phones (keep text inside the middle),
 * and on desktop the picture overlaps the header's lower left, so header text starts right of it.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import satori from "satori";
import { Resvg, initWasm } from "@resvg/resvg-wasm";

const req = createRequire(import.meta.url);
await initWasm(fs.readFileSync(req.resolve("@resvg/resvg-wasm/index_bg.wasm")));
const font = (w: 400 | 600 | 800) => ({ name: "Inter", weight: w, style: "normal" as const, data: fs.readFileSync(req.resolve(`@fontsource/inter/files/inter-latin-${w}-normal.woff`)) });
const fonts = [font(400), font(600), font(800)];

const C = { bg: "#0d1117", panel: "#161b22", line: "#2a313c", ink: "#e6edf3", muted: "#9aa7b4", green: "#35c46c", brand: "#168a46", lime: "#c8f25a", white: "#ffffff" };

/** The TailDrop mark (web/public/favicon.svg geometry) with chosen colors; bg null = transparent. */
/** stroke 3.1 is the favicon; the profile picture uses a heavier 3.6 so the tail survives at 48 px. */
function mark(o: { bg: string | null; tail: string; drop: string; eye: string; rx?: number; stroke?: number }) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${o.bg ? `<rect width="32" height="32" rx="${o.rx ?? 9}" fill="${o.bg}"/>` : ""}<path d="M6.5 9.5C13.5 6 21.5 9 21.8 15.6c.2 4.4-2.9 7.4-6.6 7.4-3 0-5-2-5-4.4 0-2.1 1.6-3.6 3.6-3.6 1.5 0 2.6 1 2.6 2.3" fill="none" stroke="${o.tail}" stroke-width="${o.stroke ?? 3.1}" stroke-linecap="round" stroke-linejoin="round"/><ellipse cx="7.2" cy="9.4" rx="3.4" ry="2.5" transform="rotate(-18 7.2 9.4)" fill="${o.tail}"/><circle cx="6.2" cy="8.8" r="${o.stroke ? 0.95 : 0.8}" fill="${o.eye}"/><path d="M25.2 19.2c1.9 2.3 2.8 3.8 2.8 5.1a2.8 2.8 0 0 1-5.6 0c0-1.3.9-2.8 2.8-5.1z" fill="${o.drop}"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

type El = { type: string; props: Record<string, unknown> };
const h = (type: string, style: Record<string, unknown>, ...children: unknown[]): El =>
  ({ type, props: { style: { display: "flex", ...style }, children: children.length === 1 ? children[0] : children } });
const img = (src: string, size: number, style: Record<string, unknown> = {}): El => ({ type: "img", props: { src, width: size, height: size, style } });

async function render(file: string, el: El, w: number, h0: number, scale: number) {
  const svg = await satori(el as never, { width: w, height: h0, fonts });
  const r = new Resvg(svg, { fitTo: { mode: "width", value: w * scale } });
  fs.writeFileSync(file, r.render().asPng());
  r.free();
  console.log(`wrote ${file}`);
}

const out = path.resolve("docs", "x-brand");
fs.mkdirSync(out, { recursive: true });

/* ---------- profile pictures (400×400 at 2×). The mark sits inside the circle X crops to. ---------- */
const pfp = (bg: string, m: string) => h("div", { width: 400, height: 400, background: bg, alignItems: "center", justifyContent: "center" }, img(m, 336, { marginLeft: 8 }));
await render(path.join(out, "pfp-1-green.png"), pfp(C.brand, mark({ bg: null, tail: C.white, drop: C.lime, eye: C.brand, stroke: 3.6 })), 400, 400, 2);
await render(path.join(out, "pfp-2-dark.png"), pfp(C.bg, mark({ bg: null, tail: C.green, drop: C.lime, eye: C.bg, stroke: 3.6 })), 400, 400, 2);
await render(path.join(out, "pfp-3-lime.png"), pfp(C.lime, mark({ bg: null, tail: C.bg, drop: C.brand, eye: C.lime, stroke: 3.6 })), 400, 400, 2);

/* ---------- headers (1500×500 at 2×) ---------- */
const wordmark = (size: number, tail = C.ink, drop = C.green) =>
  h("div", { fontSize: size, fontWeight: 800, letterSpacing: -1 }, h("span", { color: tail }, "Tail"), h("span", { color: drop }, "Drop"));

/**
 * The idea, drawn for someone new to it: bar k = how big a sale still fits after the worst k LP wallets
 * leave. The first bar under "your sale" is the Exit Quorum. Numbered bars, a plain title and an axis
 * label say what the bars are; the callout sits in the empty space above the line, right of the hit.
 */
function stepChart(o: { bar: string; hit: string; line: string; label: string; ink: string }) {
  const H = [100, 84, 69, 55, 43, 33, 25, 18, 13, 9, 6], sale = 38, Q = H.findIndex((x) => x < sale);
  const BW = 34, GAP = 10, PLOT = 230, sy = (x: number) => PLOT - x * (PLOT / 100), LAB = 106, W = LAB + H.length * (BW + GAP) - GAP;
  const qx = LAB + Q * (BW + GAP);
  return h("div", { flexDirection: "column", width: W },
    h("div", { fontSize: 26, fontWeight: 700, color: o.ink, marginLeft: LAB }, "Room to sell, as LP wallets leave"),
    h("div", { width: W, height: PLOT, marginTop: 22, position: "relative" },
      ...H.map((x, k) => h("div", { position: "absolute", left: LAB + k * (BW + GAP), top: sy(x), width: BW, height: PLOT - sy(x), background: k === Q ? o.hit : o.bar, borderRadius: "7px 7px 2px 2px", opacity: k > Q ? 0.35 : 1 })),
      h("div", { position: "absolute", left: LAB - 4, top: sy(sale), width: W - LAB + 4, borderTop: `2px dashed ${o.line}`, opacity: 0.75 }),
      h("div", { position: "absolute", left: 0, top: sy(sale) - 14, fontSize: 20, fontWeight: 700, color: o.ink }, "your sale"),
      h("div", { position: "absolute", left: qx, top: sy(sale) - 92, flexDirection: "column" },
        h("div", { fontSize: 24, fontWeight: 800, color: o.hit }, `Exit Quorum = ${Q}`),
        h("div", { fontSize: 18, color: o.ink, lineHeight: 1.25 }, `after ${Q} wallets leave,`),
        h("div", { fontSize: 18, color: o.ink, lineHeight: 1.25 }, "your sale no longer fits")),
    ),
    h("div", { marginTop: 8, marginLeft: LAB, gap: GAP }, ...H.map((_, k) =>
      h("div", { width: BW, justifyContent: "center", fontSize: 17, fontWeight: k === Q ? 800 : 400, color: k === Q ? o.hit : o.label }, String(k)))),
    h("div", { marginTop: 4, marginLeft: LAB, fontSize: 19, color: o.label }, "LP wallets withdrawn, worst first"),
  );
}

// 1 · dark, wordmark + line + chart
await render(path.join(out, "header-1-dark.png"),
  h("div", { width: 1500, height: 500, background: C.bg, fontFamily: "Inter", color: C.ink, alignItems: "center" },
    h("div", { width: 300 }),
    h("div", { flexDirection: "column", width: 520 },
      wordmark(76),
      h("div", { fontSize: 34, fontWeight: 700, marginTop: 12, lineHeight: 1.2 }, "Can you exit?"),
      h("div", { fontSize: 22, color: C.muted, marginTop: 10, lineHeight: 1.35 }, "The fewest LP wallets whose exit stops your sale, solved exactly for Solana long-tail pools."),
      h("div", { marginTop: 22, gap: 10 },
        h("div", { fontSize: 17, fontWeight: 800, color: C.bg, background: C.lime, padding: "6px 12px", borderRadius: 8 }, "Daily TailFacts"),
        h("div", { fontSize: 17, fontWeight: 600, color: C.muted, border: `1px solid ${C.line}`, padding: "6px 12px", borderRadius: 8 }, "Long Tail hackathon entry")),
    ),
    h("div", { width: 40 }),
    stepChart({ bar: C.brand, hit: C.lime, line: C.ink, label: C.muted, ink: C.ink }),
  ), 1500, 500, 2);

// 2 · brand green, one big line
await render(path.join(out, "header-2-green.png"),
  h("div", { width: 1500, height: 500, background: C.brand, fontFamily: "Inter", color: C.white, alignItems: "center", position: "relative" },
    img(mark({ bg: null, tail: "#1e9851", drop: C.lime, eye: C.brand }), 380, { position: "absolute", left: 1090, top: 60 }),
    h("div", { width: 300 }),
    h("div", { flexDirection: "column", width: 760 },
      h("div", { fontSize: 22, fontWeight: 800, color: C.lime, letterSpacing: 2 }, "TAILDROP · EXIT QUORUM"),
      h("div", { fontSize: 64, fontWeight: 800, lineHeight: 1.05, marginTop: 14, letterSpacing: -1 }, "Sometimes one wallet can stop your sale."),
      h("div", { fontSize: 24, marginTop: 18, color: "#d9f5e3", lineHeight: 1.35 }, "We count the fewest LP withdrawals that do it, for every Meteora DLMM pool we read. Exact worst case, every coalition checked."),
    ),
  ), 1500, 500, 2);

// 3 · dark, dictionary entry
await render(path.join(out, "header-3-definition.png"),
  h("div", { width: 1500, height: 500, background: C.bg, fontFamily: "Inter", color: C.ink, alignItems: "center", justifyContent: "center" },
    h("div", { flexDirection: "column", width: 940, background: C.panel, border: `2px solid #3a4452`, borderRadius: 28, padding: "38px 48px", marginLeft: 120 },
      h("div", { width: 72, height: 8, background: C.lime, borderRadius: 4, marginBottom: 18 }),
      h("div", { alignItems: "baseline", gap: 18 },
        h("div", { fontSize: 54, fontWeight: 800 }, "Exit Quorum"),
        h("div", { fontSize: 24, color: C.muted }, "noun · Solana DeFi")),
      h("div", { fontSize: 30, lineHeight: 1.35, marginTop: 16 }, "The fewest liquidity-provider wallets whose withdrawal stops your sale within your price tolerance."),
      h("div", { marginTop: 24, alignItems: "center", justifyContent: "space-between" },
        h("div", { alignItems: "center", gap: 14 }, img(mark({ bg: C.brand, tail: C.white, drop: C.lime, eye: C.brand }), 44), wordmark(30)),
        h("div", { fontSize: 18, fontWeight: 800, color: C.bg, background: C.lime, padding: "6px 14px", borderRadius: 8 }, "New TailFacts daily · Solana")),
    ),
  ), 1500, 500, 2);
