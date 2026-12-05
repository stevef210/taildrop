/**
 * Full-page and per-section screenshots of the TailDrop UI, for the submission and for review.
 * Drives a headless Chrome (throwaway profile) over the DevTools protocol, no extra packages.
 *
 *   node scripts/capture-screens.mjs [--base http://localhost:8788] [--out showcase/screens] [--only name,...]
 *   node scripts/capture-screens.mjs --readme [--pool <address>] [--base ...]
 *
 * --readme writes the three README images to docs/screens, each cropped to its part of the page:
 * the pool Overview, the landing's matched pair and the Strengthen tab (--pool, default KLED/SOL).
 *
 * The bottom ticker is hidden in every shot (it is fixed to the viewport); --with-ticker keeps it.
 *
 * Each shot writes <out>/<name>.png (whole page) and <out>/<name>/<NN>-<section>.png (each panel),
 * and appends to <out>/manifest.json.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg("base", "http://localhost:8788");
const OUT = path.resolve(arg("out", "showcase/screens"));
const ONLY = arg("only", "") ? new Set(arg("only", "").split(",")) : null;
const README = process.argv.includes("--readme");
const WITH_TICKER = process.argv.includes("--with-ticker");
const README_POOL = arg("pool", "Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv"); // KLED / SOL
const CHROME = arg("chrome", "C:/Program Files/Google/Chrome/Application/chrome.exe");
const DESKTOP = 1440, PORT = 9333;
let WIDTH = DESKTOP;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const matched = JSON.parse(fs.readFileSync("reports/matched-markets.json", "utf8"));
const POOLS = {
  btc: "2tFYCTqYJ2pyrb7CeA824o2Ybq3jq7agvr3Qpv2uVDmL", // BTC / SOL
  tOpenAI: "2ZWxT3niYjyudmDMDVar9ajNE42RkwYdzZBh6TiMuKQY", // tOpenAI / USDC
  fragile: matched.pairs[0].fragile.pool,
  resilient: matched.pairs[0].resilient.pool,
  metJup: "EoFtFBgdBXzKeqZc5dtYGvnKicWEvfEZGTZQM9eFTJ6b", // MET / JUP: quoted in JUP, not cash
};

// ---------- Chrome + CDP ----------
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "taildrop-shots-"));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, `--window-size=${DESKTOP},1000`, "--hide-scrollbars", "--force-device-scale-factor=1", "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
let ws, seq = 0;
const pending = new Map();
async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((t) => t.type === "page");
      if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); break; }
    } catch { /* not up yet */ }
    await sleep(200);
  }
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); } };
}
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
async function js(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function go(hash) {
  // via a blank page, so a new hash always mounts the app fresh (no stale content passing the waits)
  await send("Page.navigate", { url: "about:blank" });
  await sleep(200);
  await send("Page.navigate", { url: `${BASE}/${hash}` });
  for (let i = 0; i < 100 && (await js("document.readyState").catch(() => "")) !== "complete"; i++) await sleep(100);
}
/** wait until nothing on the page says it is loading, for 1.5 s in a row */
async function settle(timeoutMs = 180_000, extra = "true") {
  const t0 = Date.now(); let quiet = 0;
  while (Date.now() - t0 < timeoutMs) {
    const busy = await js(`(() => { const t = document.body.innerText; return !!document.querySelector('.spinner') || /Reading every position|Reading Solana|Loading CoinGecko|connecting…|Reading pool \\d|Discovering/.test(t) || !(${extra}); })()`).catch(() => true);
    quiet = busy ? 0 : quiet + 1;
    if (quiet >= 3) return true;
    await sleep(500);
  }
  console.warn("  (settle timed out)");
  return false;
}
const click = (text, sel = "button") => js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.trim().includes(${JSON.stringify(text)}) && !x.disabled); if (b) b.click(); return !!b; })()`);
/** page width for the next shots: a phone (375, touch) or the desktop default */
async function setWidth(w) {
  WIDTH = w;
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: w < 768 ? 812 : 1000, deviceScaleFactor: 1, mobile: w < 768 });
}
async function setTheme(t) { if (!(await js("location.origin")).startsWith("http")) await go("#/"); await js(`localStorage.setItem("taildrop-theme", "${t}")`); }

const manifest = fs.existsSync(path.join(OUT, "manifest.json")) ? JSON.parse(fs.readFileSync(path.join(OUT, "manifest.json"), "utf8")) : {};
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "section";

async function shot(name, description) {
  // the ticker is fixed to the viewport, so a full-page capture paints it mid-page and over crops: hide it (--with-ticker keeps it)
  if (!WITH_TICKER) await js(`(() => { if (!document.getElementById("shots-hide-ticker")) { const s = document.createElement("style"); s.id = "shots-hide-ticker"; s.textContent = ".ticker { display: none !important; }"; document.head.append(s); } })()`);
  await js("window.scrollTo(0, 0)");
  await sleep(300);
  const { cssContentSize } = await send("Page.getLayoutMetrics");
  const H = Math.min(16000, Math.ceil(cssContentSize.height));
  const full = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: WIDTH, height: H, scale: 1 } });
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(full.data, "base64"));
  // top-level panels: sections, the pool sidebar, the hero
  const parts = await js(`(() => {
    const sel = "main .stack > .page-head, main .stack > .stat-cards, main .stack > .toolbar, main .stack > .table-card, main section, main .coin-side > *, main article";
    const all = [...document.querySelectorAll(sel)].filter((e) => { const r = e.getBoundingClientRect(); return r.height > 60 && r.width > 200; });
    const top = all.filter((e) => !all.some((o) => o !== e && o.contains(e)));
    const out = [];
    for (const e of top) {
      const r = e.getBoundingClientRect();
      const heads = e.tagName === "ARTICLE" ? [...e.querySelectorAll("h2")] : [];
      if (heads.length > 1) { // long article: one crop per h2 block
        heads.forEach((h, i) => {
          const y0 = h.getBoundingClientRect().top, y1 = i + 1 < heads.length ? heads[i + 1].getBoundingClientRect().top : r.bottom;
          out.push({ x: r.left + scrollX, y: y0 + scrollY, w: r.width, h: y1 - y0, title: h.textContent.trim() });
        });
        continue;
      }
      const h = e.querySelector("h1,h2,h3,.label,.fp-title,.coin-title,th");
      const name = e.classList.contains("stat-cards") ? "headline tiles" : e.classList.contains("toolbar") ? "cohort controls" : e.classList.contains("table-card") && !e.closest("section") ? "cohort table" : (h?.textContent || e.className || e.tagName);
      out.push({ x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height, title: String(name).trim() });
    }
    return out;
  })()`);
  const dir = path.join(OUT, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
  const files = [];
  for (const [i, p] of parts.entries()) {
    const pad = 8;
    const clip = { x: Math.max(0, p.x - pad), y: Math.max(0, p.y - pad), width: Math.min(WIDTH, p.w + 2 * pad), height: Math.min(8000, p.h + 2 * pad), scale: 1 };
    const img = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip });
    const file = `${String(i + 1).padStart(2, "0")}-${slug(p.title)}.png`;
    fs.writeFileSync(path.join(dir, file), Buffer.from(img.data, "base64"));
    files.push({ file: `${name}/${file}`, title: p.title });
  }
  manifest[name] = { description, file: `${name}.png`, height: H, url: await js("location.href"), sections: files, capturedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(`${name}: full ${WIDTH}×${H}, ${files.length} sections`);
}

/** a full-width crop of the page between two vertical positions (page coordinates), as one PNG */
async function crop(file, rangeExpr) {
  await js("window.scrollTo(0, 0)");
  await sleep(300);
  const { y0, y1 } = await js(rangeExpr);
  const clip = { x: 0, y: Math.max(0, y0 - 12), width: WIDTH, height: Math.ceil(y1 - y0 + 24), scale: 1 };
  const img = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip });
  const out = path.resolve("docs/screens", file);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(img.data, "base64"));
  console.log(`${file}: ${WIDTH}×${clip.height}, captured ${new Date().toISOString()}`);
}
const pageY = (sel, edge) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); const r = e.getBoundingClientRect(); return r.${edge} + scrollY; })()`;
const README_SHOTS = [
  ["pool-overview-opposite-answer.png", async () => {
    await go(`#/pool/${README_POOL}?tab=overview&sizeUsd=2000&eps=0.05`);
    await settle(240_000, "!!document.querySelector('.worst-exec') && !!document.querySelector('.ov-line')");
    await sleep(2000); await settle(120_000);
  }, `({ y0: ${pageY("main", "top")}, y1: ${pageY("section.panel.overview", "bottom")} })`],
  ["landing-matched-pair.png", async () => {
    await go("#/"); await settle(60_000, "!!document.querySelector('.hero-pair:not(.loading)')");
  }, `({ y0: ${pageY("main", "top")}, y1: ${pageY("section.hero-pair", "bottom")} })`],
  ["strengthen.png", async () => {
    await go(`#/pool/${README_POOL}?tab=strengthen&sizeUsd=2000&eps=0.05`);
    await settle(240_000, "!!document.querySelector('.architect table')");
    await sleep(1000); await settle(120_000);
  }, `({ y0: ${pageY(".coin-main .tabs", "top")}, y1: ${pageY("section.panel.architect", "bottom")} })`],
];

const KLED = "Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv"; // KLED / SOL, a recorded demo pool
const HOME_READY = "!!document.querySelector('.qdist') && !!document.querySelector('.hero-pair:not(.loading)')";
// the header's read (slot and time) shows on every tab once the analysis is in
const POOL_READY = "!!document.querySelector('.snap-meta')";
/** a pool tab: the analysis first, then what that tab waits on */
const TAB_READY = {
  overview: "!!document.querySelector('.worst-exec')",
  strengthen: "!!document.querySelector('.architect table')",
  changes: "!!document.querySelector('.panel.changes')",
  anatomy: "!!document.querySelector('.ax-cards')",
};
async function poolTab(pool, tab, { recorded = false } = {}) {
  await go(`#/pool/${pool}?tab=${tab}&sizeUsd=2000&eps=0.05${recorded ? "&recorded=1" : ""}`);
  await settle(240_000, POOL_READY);
  await sleep(recorded ? 1500 : 3000);
  await settle(240_000, TAB_READY[tab] ?? "true");
}
const TAB_TEXT = {
  overview: "Overview: Exit Quorum, the depth curve against the largest-LP stress test, the worst execution, TailFacts for this pool, certificate and passport downloads",
  sensitivity: "Sensitivity: the Exit Quorum map over sale size and discount, and how Q moves with the reference price",
  holders: "Who holds the exit: each LP's share of the in-tolerance depth, the worst coalitions, ranges and legend",
  anatomy: "Exit anatomy: the exact count of failing coalitions at each size (29 of 2,558,620,845 at Q = 8), the wallets every failure needs, how many of the largest-LP stress test's wallets must be swapped to reach a failure, and hypothetical protection",
  strengthen: "Strengthen (Architect): the least locked liquidity, and where, that makes the sale survive any k withdrawals, with the cost curve",
  changes: "What changed: since an earlier read of the pool, the change in depth and Q split into trades, fees and LP actions, with each LP's own effect and the series of kept reads",
  market: "Market & venues: CoinGecko market context, every venue the token trades on, the token-level quorum and the route to cash",
  verification: "Verification: the SDK checks, the coverage of the model and the Exit Certificate that re-derives Q offline",
};

const SHOTS = [
  ["01-home", "Homepage (dark): plain lead with Q 0 and Q 1 named separately, the featured discovery (KLED/SOL) beside the real matched pair, demo pools with their read, sale, engine and certificate (Recorded / Live), the Exit Quorum distribution bar of the latest collector cycle, the ranked table (Most withdrawal-dependent / Stress test is wrong / Reserve vs sellable), and Market insights (the bottom ticker is hidden in shots; see examples/api-ticker.json)", async () => {
    await go("#/"); await settle(90_000, HOME_READY); await sleep(1500);
  }],
  ["02-home-stress-test-wrong", "Homepage ranking switched to 'Stress test is wrong': pools where the largest-LP stress test's answer differs from the exact Exit Quorum", async () => {
    await go("#/"); await settle(90_000, HOME_READY);
    await click("Stress test is wrong"); await sleep(1500); await settle(30_000);
  }],
  ["03-home-live-scan", "Homepage Live scan: a CoinGecko-discovered cohort of Meteora DLMM pools, each read from Solana now and solved", async () => {
    await go("#/"); await settle(90_000, HOME_READY);
    // the live view discovers a CoinGecko cohort, then "Scan N pools" reads each one from Solana
    const scanReady = "[...document.querySelectorAll('button')].some((b) => /^Scan \d+ pools$/.test(b.textContent.trim()) && !b.disabled)";
    await click("Live scan"); await sleep(1500);
    if (!(await settle(60_000, scanReady))) { await click("Discover"); await sleep(1500); await settle(180_000, scanReady); }
    await click("pools"); await sleep(2000);
    await settle(1_200_000, scanReady);
  }],
  // file names stay as before; the Exit anatomy tab (added later) is 06a
  ...Object.keys(TAB_TEXT).map((tab, i, all) => [`${tab === "anatomy" ? "06a" : String(4 + all.filter((t) => t !== "anatomy").indexOf(tab)).padStart(2, "0")}-pool-kled-recorded-${tab}`, `Recorded read of KLED/SOL (sell $2,000 within 5%, Exit Quorum 8 where the largest-LP stress test says 19). ${TAB_TEXT[tab]}`, () => poolTab(KLED, tab, { recorded: true })]),
  ["11-pool-btc-live-overview", "BTC/SOL read live from Solana now: Overview", () => poolTab(POOLS.btc, "overview")],
  ["12-pool-btc-live-changes", "BTC/SOL live: What changed since the committed baseline", () => poolTab(POOLS.btc, "changes")],
  ["13-pool-matched-fragile", `Matched pair, fragile side: ${matched.pairs[0].fragile.name} (Exit Quorum ${matched.pairs[0].fragile.q} in the collector), live`, () => poolTab(POOLS.fragile, "overview")],
  ["14-pool-matched-resilient", `Matched pair, resilient side: ${matched.pairs[0].resilient.name} (Exit Quorum ${matched.pairs[0].resilient.q} in the collector), live`, () => poolTab(POOLS.resilient, "overview")],
  ["15-pool-tOpenAI-token-view", "A Q = 1 pool (tOpenAI/USDC), Market & venues with the token-level quorum computed: the same sale across every venue the token trades on", async () => {
    await poolTab(POOLS.tOpenAI, "market");
    await click("Compute token-level quorum"); await sleep(2000);
    await settle(300_000, "!!document.querySelector('.redundancy')");
  }],
  ["16-pool-route-to-cash", "A pool quoted in a token that is not cash (MET/JUP): Market & venues with the route to cash computed, through this pool and then JUP's own markets", async () => {
    await poolTab(POOLS.metJup, "market");
    await click("Compute the route through"); await sleep(2000);
    await settle(400_000, "!!document.querySelector('.route .stat-cards')");
  }],
  ["17-method", "Method page", async () => { await go("#/method"); await settle(30_000); }],
  ["17a-discoveries", "Discoveries: certificate-backed claims about the recorded pools, each with its snapshot, engine version and certificate digest", async () => {
    await go("#/discoveries"); await settle(60_000, "!!document.querySelector('main a[href*=\"#/discoveries/\"]')"); await sleep(1000);
  }],
  ["17b-discovery-kled", "One discovery (KLED/SOL): the largest-LP stress test, greedy removal and the exact answer side by side, why they differ, the cheapest fix, a peer comparison, provenance and limitations", async () => {
    await go("#/discoveries/kled-sol/opposite-answer"); await settle(60_000); await sleep(1000);
  }],
  ["17c-monitor", "Exit Monitor: a watch on KLED/SOL (sell $2,000 within 5%, must survive any 1 withdrawal), checked live, with whether it holds, by how much and who it depends on", async () => {
    await go(`#/monitor?add=${KLED}&name=${encodeURIComponent("KLED / SOL")}&sizeUsd=2000&eps=0.05&k=1`); await settle(30_000);
    await click("Add watch"); await sleep(2000);
    await settle(300_000, "!!document.querySelector('.mon-list')"); await sleep(1000); // the check shows a spinner while it runs
  }],
  ["18-home-light", "Homepage in light mode", async () => {
    await setTheme("light"); await go("#/"); await send("Page.reload"); await sleep(1500); await settle(90_000, HOME_READY);
  }],
  ["19-pool-kled-recorded-light", "Recorded KLED/SOL Overview in light mode", () => poolTab(KLED, "overview", { recorded: true })],
  ["20-home-phone", "Homepage on a phone (375 px, dark)", async () => {
    await setTheme("dark"); await setWidth(375); await go("#/"); await send("Page.reload"); await sleep(1500); await settle(90_000, HOME_READY);
  }],
  ["21-pool-kled-recorded-phone", "Recorded KLED/SOL Overview on a phone (375 px)", async () => {
    await setWidth(375); await poolTab(KLED, "overview", { recorded: true });
  }],
];

try {
  await connect();
  await send("Page.enable"); await send("Runtime.enable");
  await setWidth(DESKTOP);
  await go("#/"); await setTheme("dark");
  if (README) for (const [file, prep, range] of README_SHOTS) { await prep(); await crop(file, range); }
  for (const [name, desc, prep] of README ? [] : SHOTS) {
    if (ONLY && !ONLY.has(name)) continue;
    if (WIDTH !== DESKTOP && !name.includes("phone")) await setWidth(DESKTOP);
    const t0 = Date.now();
    await prep();
    await shot(name, desc);
    console.log(`  ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  chrome.kill();
  await sleep(500);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* chrome may still hold files */ }
}
