/**
 * The bottom ticker: a paged bar that shows one TailFact at a time with the pool's CoinGecko price.
 * It fetches GET /api/ticker itself and imports nothing from the pages, so App mounts it with one line.
 *
 * - One item every 6 s with a short fade; it waits while hovered, focused, paused or in a hidden tab.
 * - prefers-reduced-motion: no auto-advance and no fade; prev/next still page by hand.
 * - The facts are Recorded (the collector cycle named on the label and before each fact); the price chip
 *   is CoinGecko's. It says "Live" only while the server's fetch time is under LIVE_MS old, by this
 *   browser's clock: a failed poll keeps the last body, so its price ages instead of staying "Live".
 * - On a pool page, that pool's item comes first, and the bar is slim and in the page's flow (after the
 *   footer) instead of fixed, so it never covers a chart, the waterfall or a button. "Hide" keeps it
 *   closed for the rest of the visit.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { LIVE_MS, STALE_MS, priceFreshness, type TickerBody, type TickerItem } from "../../src/ticker";
import "./ticker.css";

const POLL_MS = 10 * 60_000;
const STEP_MS = 6000;
const FADE_MS = 250;
const HIDE_KEY = "taildrop-ticker-hidden";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const hhmm = (iso: string) => { const d = new Date(iso); return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`; };
const dayTime = (iso: string) => { const d = new Date(iso); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${hhmm(iso)} UTC`; };

/** token prices span $3,700 to $0.0000004: enough significant digits to tell them apart */
export function tickerPrice(x: number): string {
  if (x >= 1000) return `$${Math.round(x).toLocaleString("en-US")}`;
  if (x >= 1) return `$${x.toFixed(2)}`;
  if (x <= 0) return "$0";
  return `$${Number(x.toPrecision(4))}`.replace(/e-(\d+)$/, "e−$1");
}
export function tickerUsd(x: number): string {
  const a = Math.abs(x);
  return a >= 1e9 ? `$${(x / 1e9).toFixed(1)}B` : a >= 1e6 ? `$${(x / 1e6).toFixed(1)}M` : a >= 1e4 ? `$${(x / 1e3).toFixed(1)}K` : `$${Math.round(x).toLocaleString("en-US")}`;
}

function useReducedMotion() {
  const q = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const [reduced, setReduced] = useState(q);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

/** the pool address of a #/pool/<address> page, else null */
function useCurrentPool() {
  const read = () => /^#\/pool\/([1-9A-HJ-NP-Za-km-z]{32,44})/.exec(window.location.hash)?.[1] ?? null;
  const [pool, setPool] = useState(read);
  useEffect(() => {
    const on = () => setPool(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return pool;
}

function Market({ m, at, now }: { m: NonNullable<TickerItem["market"]>; at: string | null; now: number }) {
  if (m.priceUsd === null) return null;
  const fresh = priceFreshness(at, now);
  const c = m.change24hPct;
  const up = c !== null && c >= 0;
  return (
    <span className="ticker-mkt">
      {m.symbol && <span>{m.symbol}{m.notAsset && <span className="ticker-not"> ({m.notAsset})</span>}</span>}
      <span>{tickerPrice(m.priceUsd)}</span>
      {c !== null && <span className={up ? "up" : "down"}>{up ? "▲" : "▼"} {Math.abs(c).toFixed(Math.abs(c) < 1 ? 2 : 1)}%<span className="sr-only"> in 24 hours</span></span>}
      {m.volume24hUsd !== null && <span>· vol {tickerUsd(m.volume24hUsd)}</span>}
      <span className={`ticker-live f-${fresh}`} title={at ? `CoinGecko price and 24 h pool volume, fetched ${dayTime(at)}${fresh === "live" ? "" : `: more than ${fresh === "aged" ? LIVE_MS / 60_000 : STALE_MS / 60_000} minutes ago`}` : "CoinGecko"}>
        {fresh === "live" ? "Live price" : fresh === "aged" && at ? `Price ${hhmm(at)} UTC` : "Stale price"}
      </span>
    </span>
  );
}

export function Ticker() {
  const [body, setBody] = useState<TickerBody | null>(null);
  const [hidden, setHidden] = useState(() => { try { return sessionStorage.getItem(HIDE_KEY) === "1"; } catch { return false; } });
  const [i, setI] = useState(0);
  const [fading, setFading] = useState(false);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(false);
  const reduced = useReducedMotion();
  const pool = useCurrentPool();
  const fadeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // the price chip's age is checked against this clock, once a minute
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t); }, []);

  // load now, then every 10 minutes while the tab is visible (and on return to it, if a poll was missed)
  useEffect(() => {
    if (hidden) return;
    let alive = true, last = 0;
    const load = () => {
      if (document.hidden) return;
      last = Date.now();
      fetch("/api/ticker").then((r) => (r.ok ? r.json() : null)).then((b: TickerBody | null) => { if (alive && b?.items) setBody(b); }).catch(() => { /* keep the last bar */ });
    };
    load();
    const t = setInterval(load, POLL_MS);
    const onVis = () => { if (!document.hidden && Date.now() - last >= POLL_MS) load(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { alive = false; clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, [hidden]);

  const items = useMemo(() => {
    const xs = body?.items ?? [];
    const k = pool ? xs.findIndex((x) => x.pool === pool) : -1;
    return k > 0 ? [xs[k], ...xs.slice(0, k), ...xs.slice(k + 1)] : xs;
  }, [body, pool]);
  const n = items.length;
  useEffect(() => { setI(0); }, [pool]);

  const go = useCallback((d: number) => {
    if (n < 2) return;
    if (fadeTimer.current) clearTimeout(fadeTimer.current);
    if (reduced) { setI((x) => (x + d + n) % n); return; }
    setFading(true);
    fadeTimer.current = setTimeout(() => { setI((x) => (x + d + n) % n); setFading(false); }, FADE_MS);
  }, [n, reduced]);
  useEffect(() => () => { if (fadeTimer.current) clearTimeout(fadeTimer.current); }, []);

  useEffect(() => {
    if (paused || held || reduced || n < 2) return;
    const t = setInterval(() => { if (!document.hidden) go(1); }, STEP_MS);
    return () => clearInterval(t);
  }, [paused, held, reduced, n, go]);

  const shown = !hidden && n > 0;
  // a pool page gets the slim, in-flow bar: no space is reserved under the page
  const slim = pool !== null;
  useEffect(() => {
    document.body.classList.toggle("has-ticker", shown && !slim);
    return () => document.body.classList.remove("has-ticker");
  }, [shown, slim]);

  if (!shown || !body) return null;
  const cur = items[i % n];
  const cycle = body.cycle;
  const hide = () => { setHidden(true); try { sessionStorage.setItem(HIDE_KEY, "1"); } catch { /* private mode */ } };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowRight") { go(1); e.preventDefault(); }
    else if (e.key === "ArrowLeft") { go(-1); e.preventDefault(); }
  };
  const onBlur = (e: FocusEvent<HTMLDivElement>) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHeld(false); };

  return (
    <div
      className={`ticker${slim ? " slim" : ""}`} role="region" aria-label="Pool facts ticker: recorded facts with CoinGecko prices" aria-live="off"
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={(e) => setHeld(e.currentTarget.contains(document.activeElement))}
      onFocus={() => setHeld(true)} onBlur={onBlur} onKeyDown={onKey}
    >
      <span className="ticker-lab" title={cycle ? `Pool facts: brief recorded facts from the collector cycle of ${dayTime(cycle)}, next to CoinGecko prices. The facts change only when that file is redeployed; the price is fetched every 10 minutes.` : "Pool facts"}>
        <span className="dot" aria-hidden />Pool facts{cycle && <span className="ticker-when">&nbsp;· facts recorded {dayTime(cycle)}</span>}
      </span>
      <div className="ticker-stage">
        <div className={`ticker-item${fading ? " out" : ""}`}>
          <a className="ticker-fact" href={cur.hash} title={cur.headline}>
            <span className="ticker-kick">{cur.kicker}: </span>
            {cycle && <span className="ticker-rec" title={`Recorded: collector cycle of ${dayTime(cycle)}`}>Recorded {hhmm(cycle)} · </span>}
            {cur.text}
          </a>
          {cur.market && <Market m={cur.market} at={body.marketAt} now={now} />}
        </div>
      </div>
      <div className="ticker-ctl">
        <span className="ticker-count" aria-hidden>{(i % n) + 1}/{n}</span>
        <button type="button" className="ticker-prev" aria-label="Previous fact" onClick={() => go(-1)}>‹</button>
        <button type="button" aria-pressed={paused} aria-label="Pause the ticker" title={paused ? "Resume" : "Pause"} onClick={() => setPaused((p) => !p)}>
          {paused
            ? <svg viewBox="0 0 16 16" aria-hidden><path d="M4 2.5v11l9-5.5z" fill="currentColor" /></svg>
            : <svg viewBox="0 0 16 16" aria-hidden><path d="M4 2.5h3v11H4zM9 2.5h3v11H9z" fill="currentColor" /></svg>}
        </button>
        <button type="button" aria-label="Next fact" onClick={() => go(1)}>›</button>
        <button type="button" className="ticker-close" aria-label="Hide the ticker for this visit" title="Hide for this visit" onClick={hide}>×</button>
      </div>
    </div>
  );
}
