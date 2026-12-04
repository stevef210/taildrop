import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, type Analysis, type CompareRow, type MarketContext, type PoolSummary, type QuoteCheck, type Section, type TokenQuorum, type TokenScenario, type Featured, type FeaturedPair, type ArchitectResult, type ArchitectStep, type ChangesResult, type ChangeFactor, type RouteResult, type PanelLatest, type RecordedManifest, type ApiError, SETTLEMENT_MINTS, setRecordedMode, isRecordedMode } from "./api";
import { PoolTailFacts, TailFactsSection } from "./TailFacts";
import { ChangeBridge, DepthCurve, LiquidityMap } from "./charts";
import { DEFS, FindingsStrip, RetainedChart, ScanTable, sharedNames, tip } from "./ScanParts";
import { countDisagreements, findings, fromCompare, fromPanel, type ScanRow } from "./scan-model";
import { num, pct, quorumText, short, usd } from "./format";
import { LogoMark, Wordmark } from "./Logo";
import { QuorumMapPanel } from "./SensitivityMap";

const CG_API = "https://www.coingecko.com/en/api";

/** fired after setRoute changes the URL through the History API (which fires no hashchange) */
const ROUTE_EVENT = "taildrop:route";
function useHashRoute() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const f = () => setHash(window.location.hash);
    for (const ev of ["hashchange", "popstate", ROUTE_EVENT]) window.addEventListener(ev, f);
    return () => { for (const ev of ["hashchange", "popstate", ROUTE_EVENT]) window.removeEventListener(ev, f); };
  }, []);
  const [path, query] = hash.replace(/^#/, "").split("?");
  return { parts: path.split("/").filter(Boolean), query: new URLSearchParams(query ?? "") };
}

const go = (h: string) => { window.location.hash = h; };
const scrollToId = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
/** Change the hash without a scroll jump: "push" adds a history entry (a tab switch), "replace" does not (a scenario edit). */
function setRoute(h: string, mode: "push" | "replace") {
  if (window.location.hash === h) return;
  if (mode === "push") window.history.pushState(null, "", h); else window.history.replaceState(null, "", h);
  window.dispatchEvent(new Event(ROUTE_EVENT));
}

type Theme = "light" | "dark";
function useTheme(): [Theme, () => void] {
  const effective = (): Theme => {
    const t = document.documentElement.dataset.theme;
    if (t === "light" || t === "dark") return t;
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  };
  const [theme, setTheme] = useState<Theme>(effective);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const f = () => setTheme(effective());
    mq?.addEventListener("change", f);
    return () => mq?.removeEventListener("change", f);
  }, []);
  const toggle = () => {
    const next: Theme = effective() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("taildrop-theme", next); } catch { /* private mode */ }
    setTheme(next);
  };
  return [theme, toggle];
}

/* ---------------- icons (original, inline) ---------------- */
const SearchIcon = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><circle cx="7" cy="7" r="5" /><path d="M11 11l3.2 3.2" /></svg>
);
const SunIcon = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
    <circle cx="8" cy="8" r="3" /><path d="M8 1.2v1.6M8 13.2v1.6M1.2 8h1.6M13.2 8h1.6M3.2 3.2l1.1 1.1M11.7 11.7l1.1 1.1M3.2 12.8l1.1-1.1M11.7 4.3l1.1-1.1" />
  </svg>
);
const MoonIcon = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden><path d="M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5 5.8 5.8 0 1 0 13.5 9.6z" /></svg>
);

function Avatar({ sym, lg }: { sym?: string | null; lg?: boolean }) {
  const t = (sym ?? "?").replace(/[^A-Za-z0-9]/g, "").slice(0, 3).toUpperCase() || "?";
  return <span className={`avatar${lg ? " lg" : ""}`} aria-hidden>{t}</span>;
}

export default function App() {
  const { parts, query } = useHashRoute();
  const [status, setStatus] = useState<Awaited<ReturnType<typeof api.status>> | null>(null);
  const [theme, toggleTheme] = useTheme();
  const [addr, setAddr] = useState("");
  useEffect(() => { api.status().then(setStatus).catch(() => setStatus(null)); }, []);
  useEffect(() => { window.scrollTo(0, 0); }, [parts[0], parts[1]]);
  const page = parts[0] === "pool" && parts[1] ? "pool" : parts[0] === "method" ? "method" : "scan";
  const recordedView = page === "pool" && query.get("recorded") === "1";
  // before the pool page's effects run, so its first request already goes to the recorded files
  setRecordedMode(recordedView);
  return (
    <div className="viz-root app">
      <div className="topbar">
        <div className="wrap topbar-inner">
          <a className="powered" href={CG_API} target="_blank" rel="noreferrer" title="Market data from the CoinGecko API">
            <svg viewBox="0 0 16 16" aria-hidden><path d="M9.2 1.5 3.5 9h4l-1 5.5L12.5 7h-4z" fill="currentColor" /></svg>
            Powered by <b>CoinGecko API</b>
          </a>
          {status && <span className="stat">API tier<b>{status.coingeckoTier}</b></span>}
          <span className="stat">Venue<b>Meteora DLMM</b></span>
          <span className="stat">Solana RPC<b>{status?.rpc ?? "—"}</b></span>
          <span className={`stat live${status?.slot ? "" : " off"}`}>Slot<b>{status?.slot ? status.slot.toLocaleString() : status ? "—" : "connecting…"}</b></span>
          {recordedView && <span className="stat" title="This page reads committed files: no Solana RPC or CoinGecko call">Data<b>Recorded example</b></span>}
          <span className="spacer" />
          <button className="icon-btn" onClick={toggleTheme} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`} title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}>
            {theme === "dark" ? <SunIcon /> : <MoonIcon />}
          </button>
        </div>
      </div>

      <header className="site-nav">
        <div className="wrap nav-inner">
          <a className="brand" href="#/" aria-label="TailDrop home">
            <LogoMark size={32} />
            <Wordmark />
            <span className="brand-tag">Exit Quorum analytics</span>
          </a>
          <nav className="nav-links">
            <a href="#/" className={page === "scan" ? "active" : ""}>Market scan</a>
            <a href="#/method" className={page === "method" ? "active" : ""}>Method</a>
          </nav>
          <form className="search" role="search" onSubmit={(e) => { e.preventDefault(); if (addr.trim()) { go(`#/pool/${addr.trim()}`); setAddr(""); } }}>
            <SearchIcon />
            <input aria-label="Meteora DLMM pool address" placeholder="Analyze a Meteora DLMM pool address" value={addr} onChange={(e) => setAddr(e.target.value)} />
            <kbd>↵</kbd>
          </form>
        </div>
      </header>

      <main className="wrap page">
        {page === "pool" ? <PoolView address={parts[1]} query={query} /> : page === "method" ? <Method /> : <ScanView />}
      </main>

      <footer className="site-footer">
        <div className="wrap footer-grid">
          <div className="footer-brand">
            <a className="brand" href="#/"><LogoMark size={28} /><Wordmark /></a>
            <p>Independent analytics for long-tail Solana liquidity. The Exit Quorum is the fewest liquidity providers whose withdrawal makes your sale impossible within your price tolerance.</p>
          </div>
          <div>
            <h4>Explore</h4>
            <ul>
              <li><a href="#/">Market scan</a></li>
              <li><a href="#/method">Method</a></li>
            </ul>
          </div>
          <div>
            <h4>Data sources</h4>
            <ul>
              <li><a href={CG_API} target="_blank" rel="noreferrer">Market data: CoinGecko API</a></li>
              <li>Pool state: Solana RPC</li>
              <li>Protocol: Meteora DLMM program &amp; SDK</li>
            </ul>
          </div>
          <div>
            <h4>Disclaimer</h4>
            <ul>
              <li>Analytics only. Not a prediction of LP behavior and not financial advice. Addresses are controllers, not identities.</li>
            </ul>
          </div>
        </div>
        <div className="wrap footer-bottom">
          <span>© 2026 TailDrop · An independent project built on the CoinGecko API. Not affiliated with or endorsed by CoinGecko.</span>
          <a className="attrib" href={CG_API} target="_blank" rel="noreferrer">Market data: CoinGecko API</a>
        </div>
      </footer>
    </div>
  );
}

/* ---------------- Market scan ---------------- */

function qNum(q: number | null | undefined) { return q === null ? Infinity : q ?? NaN; }

/** Real pairs from the collector panel: same reserve and depth now, different Exit Quorum (reports/matched-markets.md). */
function FeaturedPairs() {
  const [f, setF] = useState<Featured | null>(null);
  useEffect(() => { api.featured().then(setF).catch(() => setF(null)); }, []);
  if (!f?.top) return null;
  const at = `${new Date(f.latestCycle).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" })} UTC`;
  const pairs: Array<[string, string, FeaturedPair]> = [["Same reserve, same depth today", `Exit Quorum ${quorumText(f.top.fragile.q)} vs ${quorumText(f.top.resilient.q)}`, f.top]];
  if (f.inverted && f.inverted !== f.top) pairs.push(["Concentration points the wrong way", "the less concentrated pool is the fragile one", f.inverted]);
  const side = (s: FeaturedPair["fragile"], tone: "bad" | "good") => (
    <div className={`fp-side ${tone}`}>
      <div className="fp-name"><Avatar sym={s.name} /><b>{s.name}</b></div>
      <div className="fp-q"><span className="fp-qn">{quorumText(s.q)}</span><span className="fp-ql">Exit Quorum</span></div>
      <dl>
        <dt>CoinGecko reserve</dt><dd>{usd(s.reserve)}</dd>
        <dt>Executable depth now</dt><dd>{usd(s.depth)}</dd>
        <dt>After the worst single exit</dt><dd>{usd(s.worst1)}</dd>
        <dt>HHI · largest LP</dt><dd>{Math.round(s.hhi).toLocaleString()} · {pct(s.top1, 0)}</dd>
      </dl>
      <a className="link-pill" href={`#/pool/${s.pool}?sizeUsd=${f.sizeUsd}&eps=${f.eps}`}>Analyze live</a>
    </div>
  );
  return (
    <section className="panel featured">
      <h2>Same liquidity, different exits — real pools</h2>
      <p className="sub">
        Sell {usd(f.sizeUsd)} within {pct(f.eps, 0)}. Out of {f.pools} CoinGecko-discovered Meteora pools, {f.pairCount} pairs have reserve and executable depth within {pct(f.tol, 0)} of each other
        while one needs at least 3× as many withdrawals to break the sale, in every collector cycle where both pools were read ({f.top.cycles} cycles). Snapshot {at}; "Analyze live" recomputes from Solana now.
      </p>
      <div className="fp-grid">
        {pairs.map(([title, sub, p]) => (
          <div className="fp-pair" key={title}>
            <div className="fp-title"><b>{title}</b><span className="muted"> · {sub}</span></div>
            <div className="fp-sides">{side(p.fragile, "bad")}{side(p.resilient, "good")}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

const BTC_SOL = "2tFYCTqYJ2pyrb7CeA824o2Ybq3jq7agvr3Qpv2uVDmL";
const utcTime = (iso: string) => `${new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" })} UTC`;
/** ranked by how few withdrawals break the sale; pools that cannot take the sale at all (Q = 0) go last */
const panelRank = (q: number | null | undefined) => (q === undefined ? 3e9 : q === 0 ? 2e9 : q === null ? 1e9 : q);

const SCAN_KEY = "taildrop-scan-v1";
interface SavedScan { at: string; params: { sizeUsd: number; eps: number }; pools: PoolSummary[]; rows: CompareRow[]; ms: Record<string, number>; complete: boolean }
const loadScan = (): SavedScan | null => { try { const s = sessionStorage.getItem(SCAN_KEY); return s ? JSON.parse(s) as SavedScan : null; } catch { return null; } };
const saveScan = (s: SavedScan | null) => { try { if (s) sessionStorage.setItem(SCAN_KEY, JSON.stringify(s)); else sessionStorage.removeItem(SCAN_KEY); } catch { /* private mode */ } };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Progress = { i: number; n: number; name: string; t0: number; done: number; failed: number; waitUntil?: number };

function ScanView() {
  const saved = useMemo(loadScan, []);
  const [panel, setPanel] = useState<PanelLatest | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [min, setMin] = useState(20_000);
  const [max, setMax] = useState(1_000_000);
  const [sizeUsd, setSizeUsd] = useState(saved?.params.sizeUsd ?? 2_000);
  const [eps, setEps] = useState(saved?.params.eps ?? 0.05);
  const [pools, setPools] = useState<PoolSummary[] | null>(saved?.pools ?? null);
  const [rows, setRows] = useState<CompareRow[] | null>(saved?.rows ?? null);
  /** the sale and tolerance the rows were computed at, and when (the inputs may have changed since) */
  const [scanned, setScanned] = useState<{ params: { sizeUsd: number; eps: number }; at: string; complete: boolean; ms: Record<string, number> } | null>(saved ? { params: saved.params, at: saved.at, complete: saved.complete, ms: saved.ms ?? {} } : null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [, setTick] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<"panel" | "cohort" | "quorum">(saved?.rows.length ? "quorum" : "panel");
  const stop = useRef(false);
  useEffect(() => { api.panelLatest().then(setPanel).catch(() => setPanel(null)); }, []);
  // leaving the page stops the scan after the pool in flight; its rows stay in this tab's session
  useEffect(() => () => { stop.current = true; }, []);
  useEffect(() => {
    if (!progress) return;
    const t = setInterval(() => setTick((x) => x + 1), 500);
    return () => clearInterval(t);
  }, [!!progress]);

  const discover = async () => {
    setBusy("Discovering Meteora DLMM pools via CoinGecko…"); setErr(null); setRows(null); setScanned(null); saveScan(null);
    try { setPools(await api.discover(min, max, 15)); } catch (e) { setErr((e as Error).message); }
    setBusy(null);
  };
  useEffect(() => { if (!saved) discover(); }, []);

  /** One /api/compare call per pool, in order. resume: keep the computed rows and do the rest. */
  const scan = async (resume = false) => {
    if (!pools?.length) return;
    const params = resume && scanned ? scanned.params : { sizeUsd, eps };
    if (!resume) { setSizeUsd(params.sizeUsd); setEps(params.eps); }
    setErr(null); setTab("quorum"); stop.current = false;
    const acc: CompareRow[] = resume && rows ? rows.filter((r) => !r.error) : [];
    const ms: Record<string, number> = resume && scanned ? { ...scanned.ms } : {};
    const at = resume && scanned ? scanned.at : new Date().toISOString();
    const have = new Set(acc.map((r) => r.pool));
    const todo = pools.filter((p) => !have.has(p.address));
    const write = (complete: boolean) => {
      const s = { params, at, complete, ms: { ...ms } };
      setRows([...acc]); setScanned(s);
      saveScan({ ...s, pools, rows: acc });
    };
    write(false);
    let failed = 0;
    for (const p of todo) {
      if (stop.current) break;
      let t0 = Date.now();
      const base = { i: acc.length + 1, n: pools.length, name: `${p.baseSymbol ?? short(p.baseToken)}/${p.quoteSymbol ?? short(p.quoteToken)}`, t0, done: acc.length - failed, failed };
      setProgress(base);
      for (let attempt = 0; ; attempt++) {
        try {
          const r = await api.compare({ pools: p.address, eps: params.eps, sizeUsd: params.sizeUsd });
          acc.push(...r.rows);
          if (r.rows.some((x) => x.error)) failed++;
          break;
        } catch (e) {
          const ae = e as ApiError;
          // the public server allows a few scans a minute per visitor: wait for the budget, then retry
          if (ae.status === 429 && attempt < 3 && !stop.current) {
            const until = Date.now() + (ae.retryAfter ?? 20) * 1000;
            setProgress({ ...base, waitUntil: until });
            while (Date.now() < until && !stop.current) await pause(250);
            // time the pool from the retry, not from the wait
            t0 = Date.now();
            setProgress({ ...base, t0 });
            if (stop.current) { acc.push({ pool: p.address, error: "stopped while waiting for the per-minute limit" }); failed++; break; }
            continue;
          }
          acc.push({ pool: p.address, error: ae.message });
          failed++;
          break;
        }
      }
      ms[p.address] = Date.now() - t0;
      write(false);
    }
    write(!stop.current && acc.length >= pools.length);
    setProgress(null);
  };

  const names = useMemo(() => new Map((pools ?? []).map((p) => [p.address, `${p.baseSymbol ?? short(p.baseToken)} / ${p.quoteSymbol ?? short(p.quoteToken)}`])), [pools]);
  const liveRows = useMemo(() => (rows ?? []).map((r) => ({ ...fromCompare(r, names.get(r.pool)), ms: scanned?.ms[r.pool] })), [rows, names, scanned]);
  const sorted = useMemo(() => [...liveRows].sort((a, b) => (a.error ? 1 : 0) - (b.error ? 1 : 0) || (a.reserveUsd ?? 0) - (b.reserveUsd ?? 0)), [liveRows]);

  const summary = (xs: ScanRow[]) => {
    const done = xs.filter((r) => !r.error && r.q !== undefined);
    const qs = done.map((r) => qNum(r.q)).filter((q) => !Number.isNaN(q)).sort((a, b) => a - b);
    const median = qs.length ? qs[Math.floor((qs.length - 1) / 2)] : undefined;
    return {
      done: done.length, failed: xs.length - done.length, median: median === undefined ? undefined : median === Infinity ? null : median,
      fragile: done.filter((r) => r.q === 1).length, infeasible: done.filter((r) => r.q === 0).length,
      reserve: done.reduce((s, r) => s + (r.reserveUsd ?? 0), 0), dis: countDisagreements(done),
    };
  };
  const stats = useMemo(() => summary(liveRows), [liveRows]);
  const panelRows = useMemo(() => panel ? panel.pools.map(fromPanel) : null, [panel]);
  const pstats = useMemo(() => panelRows ? summary(panelRows) : null, [panelRows]);
  const ranked = useMemo(() => panelRows ? [...panelRows].sort((a, b) => (a.error ? 1 : 0) - (b.error ? 1 : 0) || panelRank(a.q) - panelRank(b.q) || (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0)) : null, [panelRows]);
  const live = stats.done > 0;
  const ps = !live ? pstats : null;
  const cohortReserve = (pools ?? []).reduce((s, p) => s + (p.reserveUsd ?? 0), 0);
  const sp = scanned?.params ?? { sizeUsd, eps };
  const liveHref = (r: ScanRow) => `#/pool/${r.pool}?sizeUsd=${sp.sizeUsd}&eps=${sp.eps}`;
  const panelHref = (r: ScanRow) => `#/pool/${r.pool}?sizeUsd=${panel?.sizeUsd ?? 2000}&eps=${panel?.eps ?? 0.05}`;
  const facts = useMemo(() => live ? findings(liveRows) : panelRows ? findings(panelRows) : [], [live, liveRows, panelRows]);
  const shared = useMemo(() => sharedNames(live ? liveRows : panelRows ?? []), [live, liveRows, panelRows]);
  const changed = !!scanned && !progress && (sizeUsd !== scanned.params.sizeUsd || eps !== scanned.params.eps);
  const incomplete = !!scanned && !progress && !scanned.complete && !!pools?.length && (rows?.length ?? 0) > 0;
  const now = Date.now();
  const sale = live ? `sell ${usd(sp.sizeUsd)} within ${pct(sp.eps, 0)}` : panel ? `sell ${usd(panel.sizeUsd)} within ${pct(panel.eps, 0)}` : "";
  const dis = live ? stats.dis : ps?.dis;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Same headline liquidity. Very different exits.</h1>
          <p className="lead">
            TVL and LP concentration don't tell you whether you can sell. TailDrop reads every Meteora DLMM position on Solana, attributes each price bin's
            liquidity to the address that can withdraw it, and computes the <b>Exit Quorum</b>: the minimum number of liquidity providers (by wallet) whose exit would make your sale
            impossible within your price tolerance. Solved exactly for every withdrawal budget, and checked against Meteora's own quote engine.
          </p>
        </div>
      </div>

      <FeaturedPairs />
      <div className="cta-row">
        <a className="btn-cta" href={`#/pool/${BTC_SOL}?sizeUsd=2000&eps=0.05`}>Open BTC/SOL: the usual stress test gives the opposite answer →</a>
        <a className="cta-alt" href={`#/pool/${BTC_SOL}?recorded=1`} title="One committed read of this pool: opens instantly, without Solana RPC or CoinGecko, and its Exit Certificate verifies offline">or open the recorded example (loads instantly)</a>
      </div>

      <div className="stat-source">
        {live
          ? <><span className="src-tag live">Live</span>Scan started {utcTime(scanned!.at)} · {stats.done} of {pools?.length ?? 0} pools computed from Solana{stats.failed ? ` · ${stats.failed} not computed` : ""} · {sale}</>
          : panel ? <><span className="src-tag">Recorded</span>Collector cycle {utcTime(panel.cycle)} · {pstats?.done} pools · {sale} · press Scan cohort to recompute live</>
          : <>Loading the latest collector cycle…</>}
      </div>
      <div className="stat-cards">
        <div className="stat-card">
          <div className="stat-label">Pools {live ? "computed" : "in panel"}</div>
          <div className="stat-value">{live ? `${stats.done} / ${pools?.length ?? 0}` : ps ? ps.done : pools ? pools.length : "—"}</div>
          <div className="stat-sub">{live ? `${usd(stats.reserve)} combined reserve of the computed pools` : ps ? `${usd(ps.reserve)} combined reserve · CoinGecko-discovered Meteora pools` : pools ? `${usd(cohortReserve)} combined reserve · discovered via CoinGecko` : "Discovering via CoinGecko…"}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Median Exit Quorum</div>
          <div className="stat-value">{live ? quorumText(stats.median) : ps ? quorumText(ps.median) : "—"}</div>
          <div className="stat-sub">{live || ps ? `withdrawals that break the sale · ${sale}` : "Run a scan to compute"}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Single-wallet dependency (Q = 1)</div>
          <div className="stat-value">{live ? stats.fragile : ps ? ps.fragile : "—"}</div>
          <div className="stat-sub">one LP wallet's withdrawal breaks the sale{live ? ` · ${stats.infeasible} more can't take it even with everyone present (Q = 0)` : ps ? ` · ${ps.infeasible} more can't take it even with everyone present (Q = 0)` : ""}</div>
        </div>
        <div className="stat-card" title={tip("Largest-LP stress test", DEFS.stress)}>
          <div className="stat-label">Largest-LP stress test gives the wrong answer</div>
          <div className="stat-value">{dis && dis.decisionOf ? `${dis.decision} / ${dis.decisionOf}` : "—"}</div>
          <div className="stat-sub">
            {dis && dis.decisionOf ? "of the pools some withdrawals can break, it says the sale survives withdrawals that break it" : live ? "this server does not report the stress test's Exit Quorum" : ""}
            {live && dis && dis.numericalOf ? <> · {dis.numerical} more get the right answer but overstate the depth left after one exit</> : null}
            {!live && ps ? " · the collector records only its answer, not its depth" : null}
          </div>
        </div>
      </div>

      <FindingsStrip items={facts} href={live ? liveHref : panelHref} shared={shared}
        source={live ? `From the live scan: ${stats.done} of ${pools?.length ?? 0} pools${progress ? " so far" : ""} · ${sale}` : panel ? `From collector cycle ${utcTime(panel.cycle)}: ${pstats?.done} pools · ${sale}` : ""} />

      <div className="tablist-row">
        <div className="pill-tabs" role="tablist">
          <button className={`pill-tab${tab === "panel" ? " active" : ""}`} role="tab" aria-selected={tab === "panel"} onClick={() => setTab("panel")} disabled={!panel} title="Exit Quorum for every pool in the latest collector cycle">
            Ranked by Exit Quorum <span className="count">{pstats?.done ?? 0}</span>
          </button>
          <button className={`pill-tab${tab === "cohort" || (tab === "panel" && !panel) ? " active" : ""}`} role="tab" aria-selected={tab === "cohort" || (tab === "panel" && !panel)} onClick={() => setTab("cohort")}>
            Cohort <span className="count">{pools?.length ?? 0}</span>
          </button>
          <button className={`pill-tab${tab === "quorum" ? " active" : ""}`} role="tab" aria-selected={tab === "quorum"} onClick={() => setTab("quorum")} disabled={!rows} title={rows ? "Pools with Exit Quorum computed" : "Press Scan cohort to compute each pool's Exit Quorum"}>
            Live scan {rows ? <span className="count">{stats.done}{pools && (progress || stats.done < pools.length) ? ` / ${pools.length}` : ""}</span> : <span className="count muted">not scanned</span>}
          </button>
        </div>
        <span className="muted small">CoinGecko discovers the cohort; Solana state decides the exit.</span>
      </div>

      <div className="toolbar">
        <label className="field">Reserve from (USD)<input type="number" value={min} onChange={(e) => setMin(+e.target.value)} /></label>
        <label className="field">to<input type="number" value={max} onChange={(e) => setMax(+e.target.value)} /></label>
        <button className="ghost" onClick={() => { setTab("cohort"); discover(); }} disabled={!!busy || !!progress}>Discover</button>
        <span className="sep" />
        <label className="field">Sale size (USD)<input type="number" value={sizeUsd} onChange={(e) => setSizeUsd(+e.target.value)} disabled={!!progress} /></label>
        <label className="field">Max discount<select value={eps} onChange={(e) => setEps(+e.target.value)} disabled={!!progress}>
          {[0.01, 0.02, 0.03, 0.05, 0.1, 0.2].map((x) => <option key={x} value={x}>{pct(x, 0)}</option>)}
        </select></label>
        <span className="grow" />
        {progress
          ? <button className="ghost" onClick={() => { stop.current = true; }}>Stop after this pool</button>
          : <>
            {incomplete && !changed && <button className="ghost" onClick={() => scan(true)}>Continue scan ({(pools?.length ?? 0) - stats.done} left)</button>}
            <button onClick={() => scan(false)} disabled={!!busy || !pools?.length}>Scan cohort</button>
          </>}
      </div>
      {busy && <div className="busy"><span className="spinner" />{busy}</div>}
      {progress && (
        <div className="busy" role="status">
          <span className="spinner" />
          {progress.waitUntil
            ? <>Pool {progress.i} of {progress.n} · {progress.name} · the server's per-minute limit was reached: retrying in {Math.max(0, Math.ceil((progress.waitUntil - now) / 1000))} s</>
            : <>Pool {progress.i} of {progress.n} · {progress.name} · reading positions from Solana and computing exact withdrawal curves · {Math.floor((now - progress.t0) / 1000)} s so far</>}
          <span className="muted"> · {progress.done} computed{progress.failed ? `, ${progress.failed} not computed` : ""}</span>
        </div>
      )}
      {changed && <div className="warn">These results are for {usd(scanned!.params.sizeUsd)} within {pct(scanned!.params.eps, 0)}. Press Scan cohort to recompute at {usd(sizeUsd)} within {pct(eps, 0)}.</div>}
      {incomplete && !changed && <div className="warn">This scan stopped after {rows?.length} of {pools?.length} pools. The figures above count only the {stats.done} computed pool{stats.done === 1 ? "" : "s"}.</div>}
      {err && <div className="error">{err}</div>}

      {tab === "panel" && panel && ranked ? (
        <div className="table-card">
          <div className="table-head"><span className="src-tag">Recorded</span>Collector cycle {utcTime(panel.cycle)} · sell {usd(panel.sizeUsd)} within {pct(panel.eps, 0)} · fewest withdrawals to break the sale first</div>
          <div className="table-wrap">
            <ScanTable rows={showAll ? ranked : ranked.slice(0, 20)} href={panelHref} live={false} />
          </div>
          <div className="table-foot">
            {ranked.length > 20 && <button className="ghost" onClick={() => setShowAll((x) => !x)}>{showAll ? "Show the first 20" : `Show all ${ranked.length} pools`}</button>}
            <p className="note">Recorded by the collector from Solana every 30 minutes (reports/panel-latest.json). Click a row for LP count, HHI and the largest-LP stress test; open a pool to recompute it live. <b>Sellable now</b>: {DEFS.now} <b>After worst 1 withdrawal</b>: {DEFS.worst1} Exit Quorum 0: the pool cannot take the sale even with everyone present.</p>
          </div>
        </div>
      ) : tab === "quorum" && rows ? (
        <>
          <div className="table-card">
            <div className="table-head"><span className="src-tag live">Live</span>Computed from Solana, scan started {scanned ? utcTime(scanned.at) : "now"} · sell {usd(sp.sizeUsd)} within {pct(sp.eps, 0)} · smallest reserve first</div>
            <div className="table-wrap">
              <ScanTable rows={sorted} href={liveHref} live empty={progress ? "Computing the first pool…" : "No pools computed."} />
            </div>
            <div className="table-foot">
              <p className="note">Click a row for volume, LP wallets, largest LP, ownership coverage and the largest-LP stress test. <b>Sellable now</b>: {DEFS.now} <b>After worst 1 withdrawal</b>: {DEFS.worst1} <b>Retained</b>: {DEFS.retained}</p>
            </div>
          </div>
          <RetainedChart rows={liveRows} sizeUsd={sp.sizeUsd} />
        </>
      ) : (
        <div className="table-card">
          <div className="table-wrap">
            <table>
              <thead><tr><th className="rank">#</th><th>Pool</th><th className="r">Reserve</th><th className="r">24h volume</th><th className="r col-opt">24h txns</th><th className="r col-opt">Created</th><th /></tr></thead>
              <tbody>
                {!pools && <tr><td colSpan={7} className="empty">{busy ? "Loading cohort…" : "No cohort yet. Set a reserve range and press Discover."}</td></tr>}
                {pools?.length === 0 && <tr><td colSpan={7} className="empty">No Meteora DLMM pools in this reserve range.</td></tr>}
                {pools?.map((p, i) => (
                  <tr key={p.address} className="click" onClick={() => go(`#/pool/${p.address}?sizeUsd=${sizeUsd}&eps=${eps}`)}>
                    <td className="rank">{i + 1}</td>
                    <td>
                      <div className="token-cell">
                        <span className="pair"><b>{p.baseSymbol ?? short(p.baseToken)}</b> <span className="q">/ {p.quoteSymbol ?? short(p.quoteToken)}</span><span className="pair-sub">{short(p.address)}</span></span>
                      </div>
                    </td>
                    <td className="r">{usd(p.reserveUsd)}</td><td className="r">{usd(p.volume24hUsd)}</td><td className="r col-opt">{p.transactions24h?.toLocaleString() ?? "—"}</td>
                    <td className="r muted col-opt">{p.createdAt ? new Date(p.createdAt).toLocaleDateString() : "—"}</td>
                    <td className="r"><span className="link-pill">Analyze</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <TailFactsSection panel={panel} rows={rows} sizeUsd={sizeUsd} eps={eps} />
    </div>
  );
}

function QBadge({ q, bounds, lg }: { q: number | null | undefined; bounds?: { low: number | null; high: number | null } | null; lg?: boolean }) {
  const tone = q === 0 ? "critical" : q === 1 ? "serious" : q === 2 || q === 3 ? "warning" : "good";
  const icon = q === 0 ? "✕" : q === 1 ? "!" : q === 2 || q === 3 ? "▲" : "✓";
  const range = bounds && (bounds.low !== bounds.high) ? ` (${quorumText(bounds.low)}–${quorumText(bounds.high)})` : "";
  // descriptive, not a rating: what the number guarantees for this sale
  const label = lg ? (q === 0 ? " Fails with everyone present" : q === null || q === undefined ? " No withdrawal set can stop it" : q === 1 ? " One withdrawal can stop it" : ` Survives any ${q - 1} withdrawal${q - 1 === 1 ? "" : "s"}`) : "";
  return <span className={`qbadge ${tone}${lg ? " lg" : ""}`}><span className="ico" aria-hidden>{icon}</span>{lg ? label : ` ${quorumText(q)}${range}`}</span>;
}

/* ---------------- Pool view ---------------- */

type PoolTab = "overview" | "sensitivity" | "holders" | "strengthen" | "changes" | "market" | "verification";
const POOL_TABS: Array<[PoolTab, string]> = [
  ["overview", "Overview"], ["sensitivity", "Sensitivity"], ["holders", "Who holds the exit"], ["strengthen", "Strengthen"],
  ["changes", "What changed"], ["market", "Market & venues"], ["verification", "Verification"],
];
const asPoolTab = (t: string | null): PoolTab => (POOL_TABS.some(([id]) => id === t) ? (t as PoolTab) : "overview");

/** The pool page's shareable URL: #/pool/<address>?tab=…&sizeUsd=…&eps=… (plus sell, ref, basis when not the default, and recorded=1 for the recorded example). */
function poolHash(address: string, p: { tab: PoolTab; sizeUsd: number; eps: number; sell?: string; ref: "pool" | "market"; basis: "all-in" | "impact"; recorded?: boolean }) {
  const qs = new URLSearchParams();
  if (p.recorded) qs.set("recorded", "1");
  if (p.tab !== "overview") qs.set("tab", p.tab);
  qs.set("sizeUsd", String(p.sizeUsd));
  qs.set("eps", String(p.eps));
  if (p.sell) qs.set("sell", p.sell);
  if (p.ref === "market") qs.set("ref", "market");
  if (p.basis === "impact") qs.set("basis", "impact");
  return `#/pool/${address}?${qs}`;
}

type ArchState = { key: string; r: ArchitectResult | null; err: string | null; busy: boolean };

/** Above the recorded example: when it was read, that nothing on it is live, how to check it, and the way back to live. */
function RecordedBanner({ m, address, liveHref }: { m: RecordedManifest | null; address: string; liveHref: string }) {
  return (
    <div className="recorded-banner" role="note">
      <div>
        <b>Recorded example.</b>{" "}
        {m ? <>
          Read from Solana on {utcTime(m.read.fetchedAt)} (slot {m.read.slot.toLocaleString()}), with CoinGecko prices from the same minute: sell {usd(m.scenario.sizeUsd)} within {pct(m.scenario.eps, 0)}.
          This page makes no Solana or CoinGecko call, so its numbers do not move with the market. The Exit Certificate behind it re-derives offline:{" "}
          <code>npx tsx scripts/verify-certificate.ts examples/btc-sol/certificate.json</code>.
          {m.pool !== address && <> This pool is not the recorded one.</>}
        </> : <>Loading which read was recorded…</>}
      </div>
      <a className="link-pill" href={liveHref}>Analyze live</a>
    </div>
  );
}
type Req = Record<string, string | number | undefined>;

function PoolView({ address, query }: { address: string; query: URLSearchParams }) {
  const tab = asPoolTab(query.get("tab"));
  const qSize = query.get("sizeUsd"), qEps = query.get("eps"), qSell = query.get("sell"), qRef = query.get("ref"), qBasis = query.get("basis");
  const [sizeUsd, setSizeUsd] = useState(Number(qSize ?? 2000) || 2000);
  const [eps, setEps] = useState(Number(qEps ?? 0.05) || 0.05);
  // undefined = the server's default (the pool's CoinGecko base token); set only when asked for in the link or the selector
  const [sell, setSell] = useState<string | undefined>(qSell ?? undefined);
  const [reference, setReference] = useState<"pool" | "market">(qRef === "market" ? "market" : "pool");
  const [basis, setBasis] = useState<"all-in" | "impact">(qBasis === "impact" ? "impact" : "all-in");
  const [verify, setVerify] = useState(true);
  const [a, setA] = useState<Analysis | null>(null);
  /** the request that produced `a`: the panels that recompute from it (Strengthen, What changed) use the same scenario */
  const [aReq, setAReq] = useState<Req | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [venues, setVenues] = useState<Awaited<ReturnType<typeof api.venues>> | null>(null);
  const [ctx, setCtx] = useState<MarketContext | null>(null);
  const [ctxErr, setCtxErr] = useState<string | null>(null);
  const [marketOpened, setMarketOpened] = useState(tab === "market");
  const [arch, setArch] = useState<ArchState | null>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  // Recorded example: the scenario is the one recorded (examples/btc-sol/manifest.json) and cannot change here.
  const recorded = query.get("recorded") === "1";
  const [manifest, setManifest] = useState<RecordedManifest | null>(null);
  const [manifestErr, setManifestErr] = useState<string | null>(null);
  useEffect(() => {
    if (!recorded) { setManifest(null); setManifestErr(null); return; }
    let cancel = false;
    api.recordedManifest().then((m) => {
      if (cancel) return;
      setManifest(m);
      if (m.pool !== address) return;
      setSizeUsd(m.scenario.sizeUsd); setEps(m.scenario.eps); setSell(m.scenario.sell); setReference(m.scenario.ref); setBasis(m.scenario.basis); setVerify(true);
    }).catch((e) => { if (!cancel) setManifestErr((e as Error).message); });
    return () => { cancel = true; };
  }, [recorded, address]);

  // Back/forward or an edited link: take the scenario from the URL.
  useEffect(() => { const v = Number(qSize); if (qSize !== null && v > 0) setSizeUsd(v); }, [qSize]);
  useEffect(() => { const v = Number(qEps); if (qEps !== null && v > 0) setEps(v); }, [qEps]);
  useEffect(() => { if (qSell) setSell(qSell); }, [qSell]);
  useEffect(() => { setReference(qRef === "market" ? "market" : "pool"); }, [qRef]);
  useEffect(() => { setBasis(qBasis === "impact" ? "impact" : "all-in"); }, [qBasis]);
  // And write it back, so a copied link reopens the same tab and sale.
  useEffect(() => {
    setRoute(poolHash(address, { tab, sizeUsd, eps, sell, ref: reference, basis, recorded }), "replace");
  }, [address, tab, sizeUsd, eps, sell, reference, basis, recorded]);
  useEffect(() => { if (tab === "market") setMarketOpened(true); }, [tab]);

  const selectTab = (t: PoolTab) => {
    setRoute(poolHash(address, { tab: t, sizeUsd, eps, sell, ref: reference, basis, recorded }), "push");
    // keep the tab bar in view when switching from far down a long tab
    const el = mainRef.current;
    if (el) { const top = el.getBoundingClientRect().top + window.scrollY - 72; if (window.scrollY > top) window.scrollTo({ top }); }
  };

  useEffect(() => {
    if (recorded && !manifest) { if (manifestErr) { setErr(manifestErr); setLoading(false); } return; }
    if (recorded && manifest && manifest.pool !== address) {
      setA(null); setLoading(false);
      setErr(`The recorded example is ${manifest.name} only. Use "Analyze live" to compute this pool from Solana now.`);
      return;
    }
    let cancel = false;
    setLoading(true); setErr(null);
    const req: Req = { sizeUsd, eps, sell, ref: reference, basis: basis === "impact" ? "impact" : undefined };
    const t = setTimeout(() => {
      api.pool(address, { ...req, verify: verify ? 1 : undefined })
        .then((r) => { if (!cancel) { setA(r); setAReq({ ...req, sell: req.sell ?? r.tokens.sold.mint }); } })
        .catch((e) => !cancel && setErr((e as Error).message))
        .finally(() => !cancel && setLoading(false));
    }, 250);
    return () => { cancel = true; clearTimeout(t); };
  }, [address, sizeUsd, eps, sell, reference, basis, verify, recorded, manifest, manifestErr]);

  // Strengthen (architect): fetched once per analysis and shared by the Overview line and the Strengthen tab.
  const archKey = a && aReq ? JSON.stringify({ address, aReq, at: a.fetchedAt }) : null;
  useEffect(() => {
    if (!archKey || !aReq || a?.quorum === null) return;
    let cancel = false;
    setArch((prev) => ({ key: archKey, r: prev?.r ?? null, err: null, busy: true }));
    api.architect(address, { ...aReq, kMax: 5 })
      .then((r) => { if (!cancel) setArch({ key: archKey, r, err: null, busy: false }); })
      .catch((e) => { if (!cancel) setArch({ key: archKey, r: null, err: (e as Error).message, busy: false }); });
    return () => { cancel = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [archKey]);

  // Market & venues: CoinGecko requests (~3–8 s), made once that tab has been opened.
  useEffect(() => {
    if (!marketOpened || !a?.tokens.sold.mint) return;
    api.venues(a.tokens.sold.mint).then(setVenues).catch(() => setVenues(null));
  }, [marketOpened, a?.tokens.sold.mint]);
  const sellMint = sell ?? a?.tokens.sold.mint;
  useEffect(() => {
    if (!marketOpened || !sellMint) return;
    let cancel = false;
    setCtx(null); setCtxErr(null);
    api.context(address, sellMint).then((r) => { if (!cancel) setCtx(r); }).catch((e) => { if (!cancel) setCtxErr((e as Error).message); });
    return () => { cancel = true; };
  }, [marketOpened, address, sellMint]);

  const toUsd = (x: number) => (a?.market.soldUsd ? x * a.market.soldUsd : null);
  const cg = a?.market.coingecko;
  const sym = a?.tokens.sold.symbol ?? "token";
  const qsym = a?.tokens.quote.symbol ?? "quote";
  const title = cg?.name ?? (a ? `${sym} / ${qsym}` : short(address, 6));
  const dlq = { sizeUsd, eps, sell, ref: reference, basis: basis === "impact" ? "impact" : undefined };
  const certUrl = api.certificateUrl(address, dlq), passportUrl = api.passportUrl(address, dlq);
  const exact1 = a?.worstDepth[1], naive1 = a?.naiveDepth[1];

  return (
    <div className="stack">
      <div className="crumbs"><a href="#/">Market scan</a><span aria-hidden>›</span><span className="here">{title}</span></div>
      {recorded && <RecordedBanner m={manifest} address={address} liveHref={poolHash(address, { tab, sizeUsd, eps, sell, ref: reference, basis })} />}
      <div className="coin-layout">
        <aside className="coin-side">
          <div className="coin-title">
            <Avatar sym={a?.tokens.sold.symbol} lg />
            <h1>{title}</h1>
            <span className="pill">Meteora DLMM</span>
            {a && <span className="pill">bin step {a.pair.binStep} bps</span>}
          </div>

          {a ? <SideHero a={a} toUsd={toUsd} sizeUsd={sizeUsd} /> : (
            <div className="hero-block">
              <div className="label">Exit Quorum</div>
              <div className="hero-q"><span className="hero-number faint">—</span></div>
            </div>
          )}

          <fieldset className="side-card" disabled={recorded} title={recorded ? "The recorded example has a fixed scenario. Use Analyze live to change it." : undefined}>
            <h3>Scenario{recorded && <span className="faint"> · fixed in the recording</span>}</h3>
            {a && (
              <label className="field">Sell
                <select value={sellMint} onChange={(e) => setSell(e.target.value)}>
                  <option value={a.tokens.sold.mint}>{sym}</option>
                  <option value={a.tokens.quote.mint}>{qsym}</option>
                </select>
              </label>
            )}
            <label className="field">Sale size (USD)<input type="number" value={sizeUsd} min={1} onChange={(e) => setSizeUsd(Math.max(1, +e.target.value))} /></label>
            <label className="field">
              <span className="slider-head"><span>Max average discount</span><span className="val">{pct(eps, 1)}</span></span>
              <input type="range" min={0.005} max={0.3} step={0.005} value={eps} onChange={(e) => setEps(+e.target.value)} />
            </label>
            <label className="field">Reference price
              <select value={reference} onChange={(e) => setReference(e.target.value as "pool" | "market")}>
                <option value="pool">Pool active bin</option>
                <option value="market">CoinGecko market price</option>
              </select>
            </label>
            <label className="field">Discount measures
              <select value={basis} onChange={(e) => setBasis(e.target.value as "all-in" | "impact")}>
                <option value="all-in">All-in (price impact + fees)</option>
                <option value="impact">Price impact only (fees excluded)</option>
              </select>
            </label>
            <label className="field check"><input type="checkbox" checked={verify} onChange={(e) => setVerify(e.target.checked)} /> Verify against Meteora SDK</label>
            {loading && <span className="busy inline"><span className="spinner" />{recorded ? "Loading the recording…" : "Reading Solana…"}</span>}
          </fieldset>

          <dl className="kvlist">
            <div><dt>CoinGecko reserve</dt><dd>{usd(cg?.reserveUsd)}</dd></div>
            <div><dt>24h volume</dt><dd>{usd(cg?.volume24hUsd)}</dd></div>
            <div><dt>{sym} price</dt><dd>{a?.market.soldUsd ? usd(a.market.soldUsd, 6) : "—"}</dd></div>
            {a && (
              <>
                <div><dt>Executable depth now</dt><dd>{usd(toUsd(a.baselineDepth))}<small>{num(a.baselineDepth)} {sym}</small></dd></div>
                <div><dt>After the worst single exit</dt><dd>{usd(toUsd(exact1 ?? 0))}<small>{a.baselineDepth > 0 && exact1 !== undefined ? `−${pct(1 - exact1 / a.baselineDepth)}` : ""}</small></dd></div>
                <div title="The usual stress test: remove the LP with the most sell-side liquidity at bin prices (formerly 'conventional estimate')."><dt>Largest sell-side liquidity removed</dt><dd>{usd(toUsd(naive1 ?? 0))}<small>{naive1 !== undefined && exact1 !== undefined && exact1 > 0 && naive1 > exact1 * 1.0001 ? `overstates by ${pct(naive1 / exact1 - 1)}` : "matches exact"}</small></dd></div>
                <div title="Controllers: addresses that can withdraw liquidity (an LP wallet, or a program for vaults). Not a claim about identity."><dt>Liquidity providers (by wallet)</dt><dd>{a.controllers.count}<small>HHI {num(a.controllers.hhi)}</small></dd></div>
              </>
            )}
          </dl>
        </aside>

        <div className="coin-main" ref={mainRef}>
          <div className="tabs" role="tablist" aria-label="Pool analysis">
            {POOL_TABS.map(([id, label]) => (
              <button key={id} id={`tab-${id}`} role="tab" aria-selected={tab === id} aria-controls="pool-tabpanel" className={tab === id ? "active" : ""} onClick={() => selectTab(id)} disabled={!a}>{label}</button>
            ))}
          </div>

          {err && <div className="error">{err}</div>}
          {!a && !err && <div className="loading-main"><div className="busy"><span className="spinner" />{recorded ? "Loading the recorded example…" : "Reading every position in this pool from Solana…"}</div></div>}

          {a && aReq && (
            <div id="pool-tabpanel" role="tabpanel" aria-labelledby={`tab-${tab}`} key={tab}>
              {tab === "overview" && <OverviewTab a={a} toUsd={toUsd} sym={sym} arch={arch?.key === archKey ? arch : null} certUrl={certUrl} passportUrl={passportUrl} onTab={selectTab} />}

              {tab === "sensitivity" && (
                <>
                  <section className="panel">
                    <h2>Exit Quorum map</h2>
                    <p className="sub">Explore how the number of required withdrawals changes with sale size and acceptable execution discount.</p>
                    <div className="chart-frame">
                      <QuorumMapPanel a={a} toUsd={toUsd} sym={sym} loading={loading} onSelect={recorded ? undefined : (s, e) => { setSizeUsd(s); setEps(e); }} />
                    </div>
                  </section>
                  <section className="panel">
                    <h2>How firm is Q = {quorumText(a.quorum)}?</h2>
                    <p className="sub">The same answer under a different reference price, a nearby sale size or tolerance, a weighted count, a heuristic search and other ways of grouping positions into owners.</p>
                    <ReferenceSensitivity a={a} />
                    <Robustness a={a} toUsd={toUsd} />
                  </section>
                </>
              )}

              {tab === "holders" && (
                <>
                  <section className="panel">
                    <h2>Who holds the exit</h2>
                    <p className="sub">{qsym} liquidity a {sym} seller can hit, by net price below the reference, split by the liquidity providers in the worst withdrawal coalitions.
                      {a.liquidityMap.aboveReference > 0 && <> {usd(toUsd(a.liquidityMap.aboveReference))} sits above the reference price.</>}</p>
                    <div className="chart-frame">
                      <LiquidityMap buckets={a.liquidityMap.buckets} toUsd={toUsd} eps={a.params.eps} />
                    </div>
                  </section>
                  <div className="grid2 panel-row">
                    <section className="panel">
                      <h2>Worst withdrawal coalitions</h2>
                      <p className="sub">The exact minimizing set for each budget. Each member is a controller: an address that can withdraw, not a claim about identity or intent.</p>
                      <div className="table-card">
                        <table>
                          <thead><tr><th>k</th><th>Members</th><th className="r">Depth left</th></tr></thead>
                          <tbody>
                            {a.coalitions.map((c) => (
                              <tr key={c.k}>
                                <td>{c.k}</td>
                                <td><span className="members">{c.members.map((m) => <Addr key={m.id} id={m.id} programOwned={m.programOwned} kind={m.kind} />)}</span></td>
                                <td className="r">{usd(toUsd(c.worstDepth))}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </section>
                    <section className="panel">
                      <h2 title="Largest controllers">Largest liquidity providers (by wallet)</h2>
                      <p className="sub">By the {qsym} they could withdraw from this side of the book. HHI {num(a.controllers.hhi)} across {a.controllers.count} controllers.</p>
                      <div className="table-card">
                        <table>
                          <thead><tr><th>Controller</th><th className="r">Positions</th><th className="r">{qsym} value</th><th className="r">Share</th></tr></thead>
                          <tbody>
                            {a.controllers.top.slice(0, 8).map((c) => (
                              <tr key={c.id}>
                                <td><Addr id={c.id} programOwned={c.programOwned} kind={c.kind} /></td>
                                <td className="r">{c.positions + c.limitOrders}</td>
                                <td className="r">{num(c.quoteValue)}</td>
                                <td className="r">{pct(c.share)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  </div>
                </>
              )}

              {tab === "strengthen" && (
                <>
                  <StrengthenPanel a={a} arch={a.quorum === null ? null : arch?.key === archKey ? arch : null} sym={sym} />
                  <LockSchedulePanel a={a} toUsd={toUsd} sym={sym} />
                </>
              )}

              {tab === "changes" && <ChangesPanel address={address} a={a} q={aReq} sym={sym} qsym={qsym} />}

              {tab === "market" && (
                <>
                  <section className="panel"><MarketRun a={a} sym={sym} /></section>
                  <MarketContextPanel ctx={ctx} err={ctxErr} sym={sym} />
                  {!(a.tokens.quote.mint in SETTLEMENT_MINTS) && <RoutePanel address={address} sell={sellMint} eps={eps} sizeUsd={sizeUsd} sym={sym} qsym={qsym} />}
                  <TokenQuorumPanel mint={a.tokens.sold.mint} pool={address} eps={eps} sizeUsd={sizeUsd} sym={sym} />
                  {venues ? <Venues venues={venues} current={address} sym={sym} /> : <section className="panel"><h2>Where else {sym} trades</h2><div className="busy"><span className="spinner" />Loading venues from CoinGecko…</div></section>}
                </>
              )}

              {tab === "verification" && (
                <>
                  <section className="panel">
                    <h2>Evidence you can re-check</h2>
                    <Downloads certUrl={certUrl} passportUrl={passportUrl} long />
                  </section>
                  <div className="grid2 panel-row">
                    <Verification a={a} sym={sym} qsym={qsym} />
                    <Coverage a={a} />
                  </div>
                  <PoolFacts a={a} address={address} />
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Overview: the answer, the contradiction with the usual test, the curve, what survives each k, the fix and the evidence. */
function OverviewTab({ a, toUsd, sym, arch, certUrl, passportUrl, onTab }: {
  a: Analysis; toUsd: (x: number) => number | null; sym: string; arch: ArchState | null; certUrl: string; passportUrl: string; onTab: (t: PoolTab) => void;
}) {
  return (
    <>
      <section className="panel overview">
        <PoolTailFacts a={a} arch={arch?.r ?? null} />
        <FalseReassurance a={a} toUsd={toUsd} />
        <h2>Executable depth as liquidity providers withdraw</h2>
        <p className="sub">Largest {sym} sale within {pct(a.params.eps, 1)} after the <i>worst possible</i> k liquidity providers (by wallet) pull their liquidity, next to the usual stress test that removes the ones with the largest sell-side liquidity.</p>
        <div className="chart-frame">
          <DepthCurve exact={a.worstDepth} naive={a.naiveDepth} saleSize={a.params.size} toUsd={toUsd} quorum={a.quorum} />
        </div>
        <RobustCapacity a={a} toUsd={toUsd} />
        <WorstExecution a={a} toUsd={toUsd} />
      </section>
      <section className="panel overview-foot">
        <StrengthenLine a={a} arch={arch} onOpen={() => onTab("strengthen")} />
        <VerificationBadges a={a} certUrl={certUrl} onOpen={() => onTab("verification")} />
        <Downloads certUrl={certUrl} passportUrl={passportUrl} />
      </section>
    </>
  );
}

/** One line of the Strengthen result: what it costs to survive one more withdrawal than today. */
function StrengthenLine({ a, arch, onOpen }: { a: Analysis; arch: ArchState | null; onOpen: () => void }) {
  const q = a.quorum;
  const r = arch?.r ?? null;
  const qUsd = (x: number | null | undefined) => (x === null || x === undefined || !r?.quoteUsd ? null : x * r.quoteUsd);
  let text: ReactNode;
  if (q === null) text = "No set of withdrawals can stop this sale, so there is nothing to strengthen.";
  else if (!r && (!arch || arch.busy)) text = <span className="busy inline"><span className="spinner" />Solving how much locked liquidity would protect this sale…</span>;
  else if (!r) text = <span className="muted">Could not solve the reinforcement: {arch?.err}</span>;
  else {
    const want = Math.max(1, Math.min(5, q));
    const st = r.frontier.find((f) => f.k === want) ?? r.frontier[0];
    const exits = (k: number) => `${k} exit${k === 1 ? "" : "s"}`;
    if (!st) text = "No reinforcement target in range.";
    else if (st.status === "optimal") {
      const where = st.allocation.length === 1 ? `in one bin ${pct(st.allocation[0].belowSpot, 1)} below spot` : `across ${st.allocation.length} bins`;
      text = <><b>{usd(qUsd(st.quote))}</b> of locked liquidity {where} makes this sale survive any {exits(st.k)} (Exit Quorum {quorumText(st.quorumBefore)} → {quorumText(st.quorumAfter)}).</>;
    } else if (st.status === "already-met") text = <>This sale already survives any {exits(st.k)}.</>;
    else if (st.status === "infeasible") text = <>No amount of locked liquidity inside the tolerance makes this sale survive any {exits(st.k)}.</>;
    else text = <>The reinforcement solver stopped at its iteration limit for {exits(st.k)}.</>;
  }
  return (
    <div className="ov-line">
      <span className="ov-label">Strengthen</span>
      <p>{text}</p>
      <button className="link-btn" onClick={onOpen}>Open Strengthen →</button>
    </div>
  );
}

function VerificationBadges({ a, certUrl, onOpen }: { a: Analysis; certUrl: string; onOpen: () => void }) {
  const s = a.status;
  const complete = a.coverage.attributedFraction >= 0.95 && a.coverage.shareReconciliation.mismatchedBins === 0;
  const items: Array<[string, boolean | null, string]> = [
    ["Model exact", s ? s.modelExact && !s.transferFeeCapBinds : null, "Worst case solved exactly for the bin model"],
    ["SDK verified", s ? s.sdkVerified : null, "Engine quotes re-checked with Meteora's own SDK, live and with the worst coalitions removed"],
    ["Decisive coalitions confirmed", s?.decisiveConfirmed ?? null, "The SDK fills the sale with the worst Q−1 removed and fails it with the worst Q removed"],
    ["Liquidity attributed", complete, `${pct(a.coverage.attributedFraction)} of side liquidity attributed to positions`],
  ];
  return (
    <div className="ov-line">
      <span className="ov-label">Verification</span>
      <ul className="vbadges">
        {items.map(([label, ok, tip]) => <li key={label} className={ok ? "ok" : ok === false ? "no" : "na"} title={tip}><span aria-hidden>{ok ? "✓" : ok === false ? "✕" : "–"}</span> {label}</li>)}
        <li className="ok"><a href={certUrl} download title="Exit Certificate: re-derive every number offline">Certificate ↓</a></li>
      </ul>
      <button className="link-btn" onClick={onOpen}>Details →</button>
    </div>
  );
}

function Downloads({ certUrl, passportUrl, long }: { certUrl: string; passportUrl: string; long?: boolean }) {
  if (!long) {
    return (
      <div className="downloads">
        <a className="btn-ghost" href={certUrl} download>Download Exit Certificate</a>
        <a className="btn-ghost" href={passportUrl} download>Download Liquidity Passport</a>
        <span className="faint small">Certificate: every input and result, re-derivable offline. Passport: a short summary for a listing or a risk memo.</span>
      </div>
    );
  }
  return (
    <>
      <p className="cert-link">
        <a className="btn-ghost" href={certUrl} download>Download Exit Certificate</a>
        <span>One JSON file with the pool snapshot, the bin market, the depth curve, Q, a witness coalition and the Meteora SDK quotes. Re-derive it offline: <code>npx tsx scripts/verify-certificate.ts &lt;file&gt;</code></span>
      </p>
      <p className="cert-link">
        <a className="btn-ghost" href={passportUrl} download>Download Liquidity Passport</a>
        <span>The same numbers in a short versioned summary for a listing or a risk memo (<a href="https://github.com/stevef210/taildrop/blob/main/docs/PASSPORT.md" target="_blank" rel="noreferrer">format</a>): reported vs executable depth, depth after the worst exits, Exit Quorum, who controls the liquidity, the cost to strengthen it, and the certificate's digest.</span>
      </p>
    </>
  );
}

/** Identifiers and pool parameters (moved from the old left column). */
function PoolFacts({ a, address }: { a: Analysis; address: string }) {
  const sym = a.tokens.sold.symbol ?? "token", qsym = a.tokens.quote.symbol ?? "quote";
  return (
    <section className="panel">
      <h2>Pool facts</h2>
      <p className="sub">Solana tokens are identified by mint: a ticker alone does not say which asset it is.</p>
      <div className="table-card">
        <table className="kvtable"><tbody>
          <tr><td>Pool</td><td className="r"><a className="chip-link mono" href={`https://solscan.io/account/${address}`} target="_blank" rel="noreferrer">{short(address, 5)} ↗</a></td></tr>
          <tr><td>{sym} mint</td><td className="r"><a className="chip-link mono" href={`https://solscan.io/token/${a.tokens.sold.mint}`} target="_blank" rel="noreferrer">{short(a.tokens.sold.mint, 5)} ↗</a></td></tr>
          <tr><td>{qsym} mint</td><td className="r"><a className="chip-link mono" href={`https://solscan.io/token/${a.tokens.quote.mint}`} target="_blank" rel="noreferrer">{short(a.tokens.quote.mint, 5)} ↗</a></td></tr>
          <tr><td>Snapshot slot</td><td className="r">{a.slots.binArrays?.toLocaleString() ?? "—"}</td></tr>
          <tr><td>Pool fee at active bin</td><td className="r">{pct(a.params.activeFee, 2)} <span className="faint">({a.market.referenceUsed === "market" ? "CoinGecko" : "pool"} reference)</span></td></tr>
          <tr><td>Bins on this side</td><td className="r">{a.binCount.toLocaleString()} <span className="faint">price levels a seller can hit</span></td></tr>
          <tr><td>Bin step</td><td className="r">{a.pair.binStep} bps</td></tr>
        </tbody></table>
      </div>
    </section>
  );
}

/* ---------------- What changed: change attribution between two snapshots ---------------- */

const FACTOR_META: Array<[ChangeFactor, string, string, string]> = [
  ["market", "Trades", "var(--series-1)", "Trades moved the active bin and the token mix of each bin (share values conserved)"],
  ["fees", "Fees", "var(--series-2)", "Fee parameters and the volatility state, which decays with time"],
  ["lps", "LPs", "var(--series-3)", "Positions added, withdrawn or moved; limit orders; lock state"],
];
const CHANGE_TEXT: Record<string, string> = { new: "new LP", exited: "withdrew all", added: "added", reduced: "reduced", moved: "moved bins", rebalanced: "rebalanced" };
const since = (min: number) => (min < 90 ? `${Math.round(min)} min` : min < 48 * 60 ? `${(min / 60).toFixed(1)} h` : `${(min / 1440).toFixed(1)} days`);
/** signed USD; a change too small to show (rounds to $0) reads "±$0", never "−$0" */
const signedUsd = (x: number | null) => {
  if (x === null) return "—";
  const s = usd(Math.abs(x));
  return s === usd(0) ? `±${s}` : `${x > 0 ? "+" : "−"}${s}`;
};

/**
 * State-change attribution: which part of this pool's state moved worst-case depth and Exit Quorum since an earlier snapshot: the change
 * in each R_k split exactly into trades, fees and LP actions (Shapley over 8 mixed states), with
 * each LP's own effect measured alone.
 */
function ChangesPanel({ address, a, q, sym, qsym }: { address: string; a: Analysis; q: Record<string, string | number | undefined>; sym: string; qsym: string }) {
  const [from, setFrom] = useState<string | undefined>(undefined);
  const [r, setR] = useState<ChangesResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [k, setK] = useState<number | null>(null);
  const key = JSON.stringify({ address, q, from, at: a.fetchedAt });
  useEffect(() => {
    let cancel = false;
    setBusy(true); setErr(null);
    api.changes(address, { ...q, from })
      .then((x) => {
        if (cancel) return;
        setR(x);
        const t = x.attribution;
        if (t) setK((prev) => prev ?? Math.max(0, Math.min(t.params.kMax, (t.before.quorum ?? t.params.kMax + 1) - 1)));
      })
      .catch((e) => { if (!cancel) setErr((e as Error).message); })
      .finally(() => { if (!cancel) setBusy(false); });
    return () => { cancel = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const t = r?.attribution ?? null;
  const sUsd = (x: number | null | undefined) => (x === null || x === undefined || !r?.soldUsd ? null : x * r.soldUsd);
  const qUsd = (x: number | null | undefined) => (x === null || x === undefined || !r?.quoteUsd ? null : x * r.quoteUsd);
  const kk = t && k !== null ? Math.min(k, t.params.kMax) : 0;
  const exitsLabel = (n: number) => (n === 0 ? "no withdrawals" : `worst ${n} exit${n === 1 ? "" : "s"}`);
  const rel = (x0: number, x1: number) => (x0 > 0 ? x1 / x0 - 1 : null);
  return (
    <section className="panel changes">
      <h2>What changed</h2>
      <p className="sub">State-change attribution: which part of the pool's state moved the {sym} sale's worst-case depth and Exit Quorum since an earlier snapshot. Each change is split exactly into three parts: trades (the price moved through the bins), fees, and LP actions. A pure description of two states: it does not say why anyone traded or withdrew.</p>
      {r && r.available.length > 0 && isRecordedMode() && r.from && (
        <div className="toolbar">
          <span>Compared with {new Date(r.from.at).toLocaleString()} · {r.from.source === "baseline" ? "committed baseline" : "kept by this server"}{t ? ` · ${since(t.observed.minutes)} earlier` : ""} (the recording holds this one comparison)</span>
        </div>
      )}
      {r && r.available.length > 0 && !isRecordedMode() && (
        <div className="toolbar">
          <label>Compared with{" "}
            <select value={r.from?.at ?? ""} onChange={(e) => { setFrom(e.target.value); }} aria-label="Earlier snapshot">
              {[...r.available].reverse().map((e) => (
                <option key={e.at} value={e.at}>{new Date(e.at).toLocaleString()} · {e.source === "baseline" ? "committed baseline" : "kept by this server"}</option>
              ))}
            </select>
          </label>
          {t && <span>{since(t.observed.minutes)} earlier · {r.available.length} snapshot{r.available.length === 1 ? "" : "s"} kept</span>}
          {busy && <span className="spinner" aria-label="Loading" />}
        </div>
      )}
      {busy && !r && <div className="busy"><span className="spinner" /> Comparing with the earlier snapshot…</div>}
      {err && <div className="error">{err}</div>}
      {r && !t && <p className="faint">{r.message}</p>}
      {t && (
        <>
          <div className="stat-cards">
            <div className="stat-card">
              <div className="stat-label">Exit Quorum</div>
              <div className="stat-value">{quorumText(t.before.quorum)} → {quorumText(t.after.quorum)}</div>
              <div className="stat-sub">withdrawals that break the sale</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Depth after {exitsLabel(kk)}</div>
              <div className="stat-value">{usd(sUsd(t.before.worstDepth[kk]))} → {usd(sUsd(t.after.worstDepth[kk]))}</div>
              <div className="stat-sub">{signedUsd(sUsd(t.delta[kk]))} ({pct(rel(t.before.worstDepth[kk], t.after.worstDepth[kk]), 1)})</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Pool value</div>
              <div className="stat-value">{usd(qUsd(t.observed.poolValueQuoteAfter))}</div>
              <div className="stat-sub">{pct(rel(t.observed.poolValueQuoteBefore, t.observed.poolValueQuoteAfter), 1)} · price {pct(rel(t.observed.spotBefore, t.observed.spotAfter), 2)}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">LPs who changed</div>
              <div className="stat-value">{t.observed.ownersChanged}</div>
              <div className="stat-sub">{t.observed.controllersBefore} → {t.observed.controllersAfter} controllers with liquidity on the sale's side{t.observed.ownersChanged === 0 && t.observed.controllersBefore !== t.observed.controllersAfter ? ": no position changed, the price moved through their ranges" : ""}</div>
            </div>
          </div>

          <div className="only-row" aria-label="Exit Quorum with one factor changed">
            {FACTOR_META.map(([f]) => <span key={f}>{f === "market" ? "Only the trades" : f === "fees" ? "Only the fees" : "Only the LPs"}: Q <b>{quorumText(t.quorumOnly[f])}</b></span>)}
          </div>

          <div className="table-card">
            <div className="table-wrap">
              <table className="vtable">
                <thead><tr><th>Depth after</th><th className="r">Before</th>{FACTOR_META.map(([f, label, color, tip]) => <th key={f} className="r" title={tip}><span className="factor-key" style={{ background: color }} />{label}</th>)}<th className="r">After</th></tr></thead>
                <tbody>
                  {t.delta.map((_, i) => (
                    <tr key={i} className={i === kk ? "current" : undefined} onClick={() => setK(i)} style={{ cursor: "pointer" }}>
                      <td><b>{exitsLabel(i)}</b></td>
                      <td className="r">{usd(sUsd(t.before.worstDepth[i]))}</td>
                      {FACTOR_META.map(([f]) => <td key={f} className="r">{signedUsd(sUsd(t.shapley[f][i]))}</td>)}
                      <td className="r"><b>{usd(sUsd(t.after.worstDepth[i]))}</b></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="chart-frame" style={{ marginTop: 14 }}>
            <ChangeBridge
              caption={`Depth after ${exitsLabel(kk)}, from the earlier snapshot to now`}
              sale={sUsd(t.params.size)}
              steps={[
                { key: "before", label: "Before", value: sUsd(t.before.worstDepth[kk]) ?? 0, total: true, detail: new Date(t.before.fetchedAt).toLocaleString() },
                ...FACTOR_META.map(([f, label, color, tip]) => ({ key: f, label, value: sUsd(t.shapley[f][kk]) ?? 0, color, detail: tip })),
                { key: "after", label: "Now", value: sUsd(t.after.worstDepth[kk]) ?? 0, total: true, detail: new Date(t.after.fetchedAt).toLocaleString() },
              ]}
            />
          </div>

          {t.owners.length > 0 && (
            <>
              <h3 style={{ marginTop: 18 }}>LPs whose positions changed</h3>
              <p className="sub">Each one's own effect: today's trades, fees and other LPs, with only this LP as before versus as now. Largest change in capacity first{t.observed.ownersChanged > t.owners.length ? ` (top ${t.owners.length} of ${t.observed.ownersChanged})` : ""}.</p>
              <div className="table-card">
                <div className="table-wrap">
                  <table className="vtable">
                    <thead><tr><th>LP</th><th>Change</th><th className="r">{qsym} side value</th><th className="r">Effect on depth after {exitsLabel(kk)}</th></tr></thead>
                    <tbody>
                      {t.owners.map((o) => (
                        <tr key={o.owner}>
                          <td><span className="addr"><a href={`https://solscan.io/account/${o.owner}`} target="_blank" rel="noreferrer" className="mono">{short(o.owner, 4)}</a></span></td>
                          <td>{CHANGE_TEXT[o.change] ?? o.change}</td>
                          <td className="r">{usd(qUsd(o.quoteBefore))} → {usd(qUsd(o.quoteAfter))}</td>
                          <td className="r">{signedUsd(sUsd(o.effect[kk]))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {t.patterns.length > 0 && <ul className="patterns">{t.patterns.map((p) => <li key={p.key}>{p.text}.</li>)}</ul>}
          <p className="faint" style={{ marginTop: 10 }}>{t.note} The three parts are Shapley values: they always add up to the observed change; the per-LP effects need not, because LP actions interact.</p>
        </>
      )}
    </section>
  );
}

/* ---------------- Quote asset dependency: the exit route to cash ---------------- */

/**
 * For a pool quoted in a token that is not cash, the exit is two legs: this pool, then the quote
 * token's own markets to SOL / USDC / USDT. The seller splits the tolerance; withdrawals can hit
 * either leg. Conservative bound from src/route.ts.
 */
function RoutePanel({ address, sell, eps, sizeUsd, sym, qsym }: { address: string; sell?: string; eps: number; sizeUsd: number; sym: string; qsym: string }) {
  const [r, setR] = useState<RouteResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = `${address}|${sell}|${eps}|${sizeUsd}`;
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const run = () => {
    setBusy(true); setErr(null);
    api.route(address, { sell, eps, sizeUsd }).then((x) => { setR(x); setLoadedKey(key); }).catch((e) => setErr((e as Error).message)).finally(() => setBusy(false));
  };
  const u = (x: number | null | undefined) => (x === null || x === undefined || !r?.soldUsd ? null : x * r.soldUsd);
  const all = r?.scenarios?.allVenues, dl = r?.scenarios?.dlmm;
  const ks = r ? Array.from({ length: r.kMax + 1 }, (_, k) => k) : [];
  return (
    <section className="panel route">
      <h2>Exit route to cash</h2>
      <p className="sub">This pool pays {qsym}, not SOL, USDC or USDT. A seller who wants cash must then sell the {qsym}, so the exit runs through two legs: this pool, then {qsym}'s own markets. The seller splits the {pct(eps, 0)} tolerance between the legs; withdrawals can hit either one, and an LP in both legs hits both. Every other number on this page treats {qsym} as cash.</p>
      {!r || loadedKey !== key ? (
        <div className="tq-actions">
          <button className="btn" onClick={run} disabled={busy}>{busy ? <><span className="spinner" /> Reading {qsym} markets…</> : r ? "Recompute for current sale" : `Compute the route through ${qsym}`}</button>
          {err && <div className="error">{err}</div>}
        </div>
      ) : null}
      {r && !r.settled && all && dl && (
        <>
          <div className="stat-cards">
            <div className="stat-card"><div className="stat-label">Exit Quorum, {qsym} as cash</div><div className="stat-value">{quorumText(r.direct.quorum)}</div><div className="stat-sub">this pool alone</div></div>
            {r.noSettlementRoute ? (
              <div className="stat-card"><div className="stat-label">Exit Quorum to cash</div><div className="stat-value">no route</div><div className="stat-sub">no supported venue turns {qsym} into SOL, USDC or USDT; not a quorum of 0</div></div>
            ) : (
              <>
                <div className="stat-card"><div className="stat-label">Exit Quorum to cash, bound</div><div className="stat-value">{all.quorum === null ? `> ${r.kMax}` : `≤ ${all.quorum}`}</div><div className="stat-sub">{qsym} sold on every modeled venue; conservative, at most the true quorum</div></div>
                <div className="stat-card"><div className="stat-label">Meteora DLMM only, bound</div><div className="stat-value">{dl.quorum === null ? `> ${r.kMax}` : `≤ ${dl.quorum}`}</div><div className="stat-sub">second leg exact from chain</div></div>
              </>
            )}
          </div>
          <div className="table-card" style={{ marginTop: 14 }}>
            <div className="table-wrap">
              <table className="vtable">
                <thead><tr><th>Depth after</th><th className="r">{qsym} as cash</th><th className="r" title="Second leg on every modeled venue">To cash</th><th className="r" title="Second leg on Meteora DLMM pools only, exact">DLMM only</th><th className="r" title="Worst split of the withdrawals between this pool and the quote token's markets">Exits split</th><th className="r" title="The seller's best split of the tolerance: this pool + the quote token's markets">Tolerance split</th><th>Binds</th></tr></thead>
                <tbody>
                  {ks.map((k) => {
                    const s = all.steps[k];
                    return (
                      <tr key={k}>
                        <td><b>{k === 0 ? "no withdrawals" : `worst ${k} exit${k === 1 ? "" : "s"}`}</b></td>
                        <td className="r">{usd(u(r.direct.worstDepth[k]))}</td>
                        <td className="r"><b>{usd(u(all.depth[k]))}</b></td>
                        <td className="r">{usd(u(dl.depth[k]))}</td>
                        <td className="r">{k ? `${s.k1} + ${s.k2}` : "—"}</td>
                        <td className="r">{pct(s.eps1, 2)} + {pct(s.eps2, 2)}</td>
                        <td>{s.binding === "leg1" ? "this pool" : qsym}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          {r.venues && r.venues.length > 0 && (
            <details style={{ marginTop: 12 }}>
              <summary className="faint">{qsym} venues against SOL / USDC / USDT: {r.venues.filter((v) => v.model !== "excluded").length} modeled of {r.venues.length}{r.shared && r.shared.length ? ` · ${r.shared.length} LP${r.shared.length === 1 ? "" : "s"} in both legs` : ""}</summary>
              <div className="table-card"><div className="table-wrap"><table className="vtable">
                <thead><tr><th>Venue</th><th>DEX</th><th className="r">Reserve</th><th>Model</th></tr></thead>
                <tbody>{r.venues.map((v) => <tr key={v.pool}><td><a href={`#/pool/${v.pool}`}>{v.name}</a></td><td>{v.dex}</td><td className="r">{usd(v.reserveUsd)}</td><td className="muted" style={{ whiteSpace: "normal" }}>{v.model === "dlmm-exact" ? "exact (chain)" : v.model === "cpmm-approx" ? "constant-product approx., one controller" : `excluded: ${v.note ?? ""}`}</td></tr>)}</tbody>
              </table></div></div>
            </details>
          )}
          <p className="faint" style={{ marginTop: 10 }}>{r.note} {qsym} reference: CoinGecko {usd(r.ref2 ?? null, 4)}. Depth in USD at {sym}'s CoinGecko price. Redemption is not modeled: if {qsym} can be redeemed or unwrapped outside an AMM (a staking token, a receipt, a wrapped asset), the real exit can be better than this.</p>
        </>
      )}
    </section>
  );
}

/* ---------------- Strengthen: Architect, lock expiry, market run ---------------- */

/**
 * Architect: the least protected (locked) liquidity to add so the sale survives ANY k withdrawals.
 * A linear program over the same dual breakpoints as the quorum engine; every answer is checked by
 * recomputing the worst case on the reinforced pool.
 */
function StrengthenPanel({ a, arch, sym }: { a: Analysis; arch: ArchState | null; sym: string }) {
  // the architect result is fetched once per analysis by PoolView and shared with the Overview line
  const r = arch?.r ?? null, err = arch?.err ?? null, busy = arch?.busy ?? false;
  const [sel, setSel] = useState<number | null>(null);
  useEffect(() => {
    if (!r) return;
    const want = Math.max(1, Math.min(5, a.quorum ?? 1));
    setSel(r.frontier.find((f) => f.k === want) ? want : r.frontier[0]?.k ?? null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r]);
  const qUsd = (x: number | null | undefined) => (x === null || x === undefined || !r?.quoteUsd ? null : x * r.quoteUsd);
  const sUsd = (x: number | null | undefined) => (x === null || x === undefined || !r?.soldUsd ? null : x * r.soldUsd);
  const step = r?.frontier.find((f) => f.k === sel) ?? null;
  return (
    <section className="panel architect">
      <h2>Strengthen: least locked liquidity to survive k exits</h2>
      <p className="sub">The inverse question. How much protected liquidity, and in which bins, would let this {usd(sUsd(r?.size ?? null) ?? undefined)} {sym} sale stay within {pct(a.params.eps, 1)} after <i>any</i> k LPs withdraw? A linear program over the same dual breakpoints as the quorum; each answer is checked by recomputing the worst case on the reinforced pool.{r && r.bandBelowSpot !== null && ` Added liquidity goes only into the ${r.candidates} bins within the tolerance (net prices after fees 0 to ${pct(r.bandBelowSpot, 1)} below spot).`}</p>
      {a.quorum === null && <p className="muted">No set of withdrawals can stop this sale, so there is nothing to strengthen.</p>}
      {(busy || (!arch && a.quorum !== null)) && !r && <div className="busy"><span className="spinner" /> Solving the reinforcement program…</div>}
      {err && <div className="error">{err}</div>}
      {r && (
        <>
          <div className="table-card">
            <div className="table-wrap">
              <table className="vtable">
                <thead><tr><th>Survive any</th><th className="r">Depth after worst k</th><th className="r">Add (locked)</th><th className="r" title="Added quote liquidity as a share of the quote liquidity already on the sale's side of the pool">Of side liquidity</th><th className="r" title="Net price after fees, relative to spot">Where (net, below spot)</th><th className="r">Q after</th><th className="r" title="Cost of reaching the same guarantee by spreading liquidity evenly over every in-band bin">Spread evenly</th></tr></thead>
                <tbody>
                  {r.frontier.map((f) => (
                    <tr key={f.k} className={f.k === sel ? "current" : undefined} onClick={() => setSel(f.k)} style={{ cursor: "pointer" }}>
                      <td><b>{f.k} exit{f.k === 1 ? "" : "s"}</b></td>
                      <td className="r">{usd(sUsd(f.before))}</td>
                      <td className="r">{f.status === "already-met" ? <span className="qbadge good"><span className="ico" aria-hidden>✓</span> already holds</span> : f.status === "optimal" ? <b>{usd(qUsd(f.quote))}</b> : f.status}</td>
                      <td className="r">{f.quote && r.sideQuoteTotal > 0 ? pct(f.quote / r.sideQuoteTotal, f.quote / r.sideQuoteTotal < 0.1 ? 1 : 0) : "—"}</td>
                      <td className="r nowrap">{f.allocation.length ? (() => { const lo = Math.min(...f.allocation.map((x) => x.belowSpot)), hi = Math.max(...f.allocation.map((x) => x.belowSpot)); return `${f.allocation.length > 1 ? `${f.allocation.length} bins, ` : ""}${hi - lo < 1e-4 ? pct(lo, 1) : `${pct(lo, 1)}–${pct(hi, 1)}`} below spot`; })() : "—"}</td>
                      <td className="r">{f.status === "already-met" ? quorumText(f.quorumBefore) : `${quorumText(f.quorumBefore)} → ${quorumText(f.quorumAfter)}`}</td>
                      <td className="r">{f.uniformInBand ? `${usd(qUsd(f.uniformInBand.quote))} (+${pct(f.quote ? f.uniformInBand.quote / f.quote - 1 : 0, 0)})` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          {step && step.status === "optimal" && (
            <div className="architect-detail">
              <div className="label">Survive any {step.k}: cost if all of it goes into one bin, by distance below spot (axis not from zero; the optimum can mix bins and cost less: {usd(qUsd(step.quote))})</div>
              <PerBinCost step={step} qUsd={qUsd} />
              <p className="faint">
                Optimal: {step.allocation.map((x) => `${usd(qUsd(x.quote))} in bin ${x.binId} (${pct(x.belowSpot, 2)} below spot)`).join(" + ")}.
                {" "}Checked: worst depth after any {step.k} exit{step.k === 1 ? "" : "s"} on the reinforced pool is {usd(sUsd(step.after))} ≥ the sale {step.verified ? "✓" : "✕"}.
                {" "}{step.positionsNeeded > 0 && `${step.binSpan} bin${step.binSpan === 1 ? "" : "s"} wide: ${step.positionsNeeded} position${step.positionsNeeded === 1 ? "" : "s"}.`}
                {" "}{step.constraints} constraints, {step.pivots} pivots, {step.ms} ms.
              </p>
            </div>
          )}
          <ul className="assumptions">{r.assumptions.map((x) => <li key={x}>{x}</li>)}</ul>
        </>
      )}
    </section>
  );
}

function PerBinCost({ step, qUsd }: { step: ArchitectStep; qUsd: (x: number | null | undefined) => number | null }) {
  const pts = step.perBin.map((p) => ({ x: p.belowSpot, y: qUsd(p.quote) })).filter((p) => p.y !== null && Number.isFinite(p.y)) as Array<{ x: number; y: number }>;
  if (pts.length < 2) return null;
  const W = 640, H = 170, P = { l: 56, r: 12, t: 10, b: 28 };
  const xMax = Math.max(...step.perBin.map((p) => p.belowSpot), 0.001);
  // y range fitted to the data (not from zero), so differences between bins are visible
  const lo = Math.min(...pts.map((p) => p.y)), hi = Math.max(...pts.map((p) => p.y)), pad = 0.12 * (hi - lo) + 0.03 * hi;
  const yMin = Math.max(0, lo - pad), yMax = hi + pad;
  const X = (x: number) => P.l + (x / xMax) * (W - P.l - P.r), Y = (y: number) => H - P.b - ((y - yMin) / (yMax - yMin)) * (H - P.t - P.b);
  const best = step.allocation.length ? step.allocation.reduce((m, x) => (x.quote > m.quote ? x : m)) : null;
  const firstInfeasible = step.perBin.find((p) => p.quote === null);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="arch-chart" role="img" aria-label="Cost of reaching the target with liquidity in a single bin, by distance below spot">
      {[0, 0.5, 1].map((t) => { const v = yMin + (yMax - yMin) * t; return <g key={t}><line x1={P.l} x2={W - P.r} y1={Y(v)} y2={Y(v)} className="grid" /><text x={P.l - 6} y={Y(v) + 4} textAnchor="end" className="axis">{usd(v)}</text></g>; })}
      <polyline className="line" stroke="var(--series-1)" points={pts.map((p) => `${X(p.x)},${Y(p.y)}`).join(" ")} />
      {firstInfeasible && <g><line x1={X(firstInfeasible.belowSpot)} x2={X(firstInfeasible.belowSpot)} y1={P.t} y2={H - P.b} className="refline" /><text x={X(firstInfeasible.belowSpot) + 4} y={P.t + 12} className="axis">beyond here one bin can't do it</text></g>}
      {best && qUsd(best.quote) !== null && <circle cx={X(best.belowSpot)} cy={Y(Math.min(yMax, pts.find((p) => Math.abs(p.x - best.belowSpot) < 1e-9)?.y ?? qUsd(best.quote)!))} r={5} className="dot" fill="var(--series-2)" />}
      <text x={(P.l + W - P.r) / 2} y={H - 6} textAnchor="middle" className="axis">bin net price below spot, after fees → (0 to {pct(xMax, 1)})</text>
    </svg>
  );
}

/** Locked liquidity counts as fixed until it unlocks: worst-case depth at each future release, all else held still. */
function LockSchedulePanel({ a, toUsd, sym }: { a: Analysis; toUsd: (x: number) => number | null; sym: string }) {
  const s = a.lockSchedule;
  if (!s || !s.events.length) {
    return <section className="panel"><h2>When locks expire</h2><p className="sub">No position on this side of the pool is locked: every LP can withdraw at any time, so nothing here is protected the way the reinforcement above assumes.</p></section>;
  }
  const fmt = (sec: number, approx: boolean) => `${approx ? "≈ " : ""}${new Date(sec * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  return (
    <section className="panel">
      <h2>When locks expire</h2>
      <p className="sub">{s.lockedPositions} locked position{s.lockedPositions === 1 ? "" : "s"} count as liquidity no one can withdraw. As each lock releases it becomes withdrawable; prices and amounts are held at today's values, so this is a schedule, not a forecast.{s.activation === "slot" && " Release points are slots; dates assume 0.4 s per slot."}</p>
      <div className="table-card"><div className="table-wrap">
        <table>
          <thead><tr><th>When</th><th className="r">Positions unlocked</th><th className="r">Still locked ({sym})</th><th className="r">After worst 1 · 2 · 3 exits</th><th className="r">Exit Quorum</th></tr></thead>
          <tbody>
            <tr className="current"><td>now</td><td className="r">—</td><td className="r">{usd(toUsd(s.now.lockedCapacityAfter))}</td><td className="r">{[1, 2, 3].map((k) => usd(toUsd(s.now.worstDepth[Math.min(k, s.now.worstDepth.length - 1)]))).join(" · ")}</td><td className="r">{quorumText(s.now.quorum)}</td></tr>
            {s.events.map((e) => (
              <tr key={e.point}><td>{fmt(e.atSec, e.approximate)}</td><td className="r">{e.positionsReleased}</td><td className="r">{usd(toUsd(e.lockedCapacityAfter))}</td><td className="r">{[1, 2, 3].map((k) => usd(toUsd(e.worstDepth[Math.min(k, e.worstDepth.length - 1)]))).join(" · ")}</td><td className="r">{quorumText(e.quorum)}</td></tr>
            ))}
          </tbody>
        </table>
      </div></div>
    </section>
  );
}

/**
 * Market run: holders selling while LPs withdraw. With S the circulating supply (CoinGecko market
 * cap ÷ price, or FDV when no market cap is reported), R_k / S is the share of supply that can be sold
 * within ε after the worst k exits, and a run of f · S is covered min(1, R_k / (f · S)).
 */
function MarketRun({ a, sym }: { a: Analysis; sym: string }) {
  const cg = a.market.coingecko;
  const [f, setF] = useState(0.01);
  const [k, setK] = useState(1);
  if (!cg || !a.market.soldUsd || cg.baseToken !== a.tokens.sold.mint) return null;
  const cap = cg.marketCapUsd ?? null, fdv = cg.fdvUsd ?? null;
  const basisUsd = cap ?? fdv;
  if (!basisUsd) return null;
  const supply = basisUsd / a.market.soldUsd;
  const ks = [0, 1, 2, 3].filter((x) => x < a.worstDepth.length);
  const Rk = (x: number) => a.worstDepth[Math.min(x, a.worstDepth.length - 1)];
  const demand = f * supply;
  const covered = Math.min(1, Rk(k) / demand);
  return (
    <div className="market-run">
      <h2>Market run</h2>
      <p className="sub">Holders selling while LPs withdraw. Share of {cap ? "circulating" : "total (FDV)"} {sym} supply ({usd(basisUsd)} {cap ? "market cap" : "FDV"} on CoinGecko) that can be sold within {pct(a.params.eps, 1)} in this pool:</p>
      <ol className="robust-cap-list">
        {ks.map((x) => <li key={x}><span>{x === 0 ? "no exit" : `after worst ${x}`}</span><b>{pct(Rk(x) / supply, 3)}</b></li>)}
      </ol>
      <div className="run-controls">
        <label>Supply offered <input type="range" min={-3} max={-1} step={0.05} value={Math.log10(f)} onChange={(e) => setF(10 ** Number(e.target.value))} /> <b>{pct(f, 2)}</b> ({usd(demand * a.market.soldUsd)})</label>
        <label>LPs withdrawing <select value={k} onChange={(e) => setK(Number(e.target.value))}>{ks.map((x) => <option key={x} value={x}>{x}</option>)}</select></label>
        <span className={`qbadge ${covered >= 1 ? "good" : covered >= 0.5 ? "warning" : "critical"}`}><span className="ico" aria-hidden>{covered >= 1 ? "✓" : "!"}</span> {pct(covered, 0)} of that run fits within {pct(a.params.eps, 1)}</span>
      </div>
      <p className="faint">This pool only; other venues are in the token view. Excess demand is not unsellable, it just clears more than {pct(a.params.eps, 1)} below the reference.</p>
    </div>
  );
}

/* ---------------- Market context (CoinGecko) ---------------- */

function ok<T>(s: Section<T> | null | undefined): T | null {
  return s && !(typeof s === "object" && "error" in (s as object)) ? (s as T) : null;
}
function why(s: unknown): string {
  return s && typeof s === "object" && "error" in s ? String((s as { error: string }).error) : "not requested";
}
const signed = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(x).toLocaleString()}`);
const Unavailable = ({ s }: { s: unknown }) => <span className="faint" title={why(s)}>unavailable</span>;

function MarketContextPanel({ ctx, err, sym }: { ctx: MarketContext | null; err: string | null; sym: string }) {
  const risk = ok(ctx?.risk), pressure = ok(ctx?.pressure), comp = ok(ctx?.composition), flow = ok(ctx?.flow);
  const vol = ok(ctx?.volatility), trend = ok(ctx?.holdersTrend), exits = ok(ctx?.otherExits);
  return (
    <section className="panel" id="sec-context">
      <div className="panel-head">
        <h2>Market context</h2>
        <span className="pill">CoinGecko API · onchain</span>
      </div>
      <p className="sub">Who could want to sell into this exit, how trades actually flow, and whether CoinGecko's view of the pool matches the chain.</p>
      {err && <div className="error">Market context unavailable: {err}</div>}
      {!ctx && !err && <div className="busy"><span className="spinner" />Loading CoinGecko market context…</div>}
      {ctx && (
        <>
          <div className="stat-cards">
            <div className="stat-card">
              <div className="stat-label">Exit pressure</div>
              <div className="stat-value">{pressure?.oversubscription != null ? `${num(pressure.oversubscription, 3)}×` : <Unavailable s={ctx.pressure} />}</div>
              <div className="stat-sub">{pressure ? <>top {pressure.top.length} non-LP holders hold {usd(pressure.topNonLpUsd)} vs {usd(pressure.depthUsd)} exit depth (5%)</> : "top holders vs executable depth"}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Holders</div>
              <div className="stat-value">{risk?.holdersCount != null ? risk.holdersCount.toLocaleString() : trend?.count != null ? trend.count.toLocaleString() : <Unavailable s={ctx.risk} />}</div>
              <div className="stat-sub">{trend?.count != null ? `${signed(trend.change24h)} 24h · ${signed(trend.change7d)} 7d` : "trend unavailable"}{risk?.holdersDistribution?.top_10 != null ? ` · top 10 hold ${risk.holdersDistribution.top_10.toFixed(1)}%` : ""}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">GT Score</div>
              <div className="stat-value">{risk?.gtScore != null ? <>{risk.gtScore.toFixed(1)}<span className="faint" style={{ fontSize: 14, fontWeight: 600 }}> / 100</span></> : <Unavailable s={ctx.risk} />}</div>
              <div className="stat-sub">{risk ? `${risk.gtVerified ? "verified" : "unverified"}${risk.gtScoreDetails ? ` · pool ${risk.gtScoreDetails.pool ?? "—"} · holders ${risk.gtScoreDetails.holders != null ? Math.round(risk.gtScoreDetails.holders) : "—"}` : ""}` : "GeckoTerminal token score"}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">CEX −2% depth</div>
              <div className="stat-value">{exits ? (exits.listed ? usd(exits.cexDown2pctUsd) : "Not listed") : <Unavailable s={ctx.otherExits} />}</div>
              <div className="stat-sub">{exits?.listed ? `this pool −2%: ${usd(exits.poolDown2pctUsd)} · ${exits.cexTickers} CEX / ${exits.dexTickers} DEX tickers` : exits ? "no CoinGecko coin listing for this mint" : "other venues"}</div>
            </div>
          </div>

          <div className="grid2" style={{ marginTop: 20 }}>
            <div>
              <h3 style={{ marginTop: 0 }}>Top holders vs exit depth</h3>
              {pressure ? (
                <div className="table-card">
                  <table>
                    <thead><tr><th className="rank">#</th><th>Holder</th><th className="r">Value</th><th className="r">Supply</th><th className="r">× exit depth</th></tr></thead>
                    <tbody>
                      {pressure.top.map((h) => {
                        const x = pressure.depthUsd && h.valueUsd != null ? h.valueUsd / pressure.depthUsd : null;
                        const over = x !== null && x > 1;
                        return (
                          <tr key={h.address}>
                            <td className="rank">{h.rank}</td>
                            <td><span className="addr"><a className="mono" href={`https://solscan.io/account/${h.address}`} target="_blank" rel="noreferrer">{short(h.address, 4)}</a>{h.label && <span className="tag">{h.label}</span>}</span></td>
                            <td className="r">{usd(h.valueUsd)}</td>
                            <td className="r">{h.pct != null ? `${h.pct.toFixed(2)}%` : "—"}</td>
                            <td className="r"><span className={`qbadge ${over ? "critical" : "good"}`}><span className="ico" aria-hidden>{over ? "!" : "✓"}</span> {x === null ? "—" : `${num(x, 3)}×`}</span></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <div className="table-foot"><p className="note">
                    {pressure.holdersAboveDepth ?? "—"} of {pressure.top.length} each exceed the whole exit depth ({usd(pressure.depthUsd)} within 5%); {pressure.holdersAboveWorst1 ?? "—"} exceed it after the worst single LP exit ({usd(pressure.worst1Usd)}). LP vaults are excluded. Holdings are not a forecast of selling.
                  </p></div>
                </div>
              ) : <p className="muted">Top holders <Unavailable s={ctx.pressure} />.</p>}
            </div>

            <div>
              <h3 style={{ marginTop: 0 }}>Cross-checks</h3>
              <div className="table-card">
                <table className="kvtable"><tbody>
                  <tr><td>Base reserve — CoinGecko vs chain</td><td className="r">{comp ? `${num(comp.coingecko.base)} vs ${num(comp.chain.base)} (${comp.relDiff.base === null ? "—" : `${comp.relDiff.base >= 0 ? "+" : ""}${pct(comp.relDiff.base, 2)}`})` : <Unavailable s={ctx.composition} />}</td>
                    <td className={comp && Math.abs(comp.relDiff.base ?? 0) < 0.05 ? "ok" : "bad"}>{comp ? (Math.abs(comp.relDiff.base ?? 0) < 0.05 ? "✓" : "⚠") : ""}</td></tr>
                  <tr><td>Quote reserve — CoinGecko vs chain</td><td className="r">{comp ? `${num(comp.coingecko.quote)} vs ${num(comp.chain.quote)} (${comp.relDiff.quote === null ? "—" : `${comp.relDiff.quote >= 0 ? "+" : ""}${pct(comp.relDiff.quote, 2)}`})` : <Unavailable s={ctx.composition} />}</td>
                    <td className={comp && Math.abs(comp.relDiff.quote ?? 0) < 0.05 ? "ok" : "bad"}>{comp ? (Math.abs(comp.relDiff.quote ?? 0) < 0.05 ? "✓" : "⚠") : ""}</td></tr>
                  <tr><td>Recent sells (median / p90 / max)</td><td className="r">{flow ? `${usd(flow.sellUsd.p50)} / ${usd(flow.sellUsd.p90)} / ${usd(flow.sellUsd.max)}` : <Unavailable s={ctx.flow} />}</td><td /></tr>
                  <tr><td>Sells larger than worst-exit depth</td><td className="r">{flow ? `${flow.sellsAboveWorst1 ?? "—"} of ${flow.sells} in last ${flow.spanHours.toFixed(1)} h` : <Unavailable s={ctx.flow} />}</td><td /></tr>
                  <tr><td>24h buy / sell volume</td><td className="r">{flow ? `${usd(flow.buySell24h.buy)} / ${usd(flow.buySell24h.sell)}` : <Unavailable s={ctx.flow} />}</td><td /></tr>
                  <tr><td>Hourly volatility (24h / 7d)</td><td className="r">{vol ? `${pct(vol.vol24hHourly)} / ${pct(vol.vol7dHourly)}` : <Unavailable s={ctx.volatility} />}</td><td /></tr>
                  <tr><td>Max drawdown, 7d</td><td className="r">{vol ? pct(vol.maxDrawdown7d) : <Unavailable s={ctx.volatility} />}</td><td /></tr>
                  <tr><td>Mint / freeze authority</td><td className="r">{risk ? `${risk.mintAuthority ? short(risk.mintAuthority) : "none"} / ${risk.freezeAuthority ? short(risk.freezeAuthority) : "none"}` : <Unavailable s={ctx.risk} />}</td>
                    <td className={risk && !risk.mintAuthority && !risk.freezeAuthority ? "ok" : "bad"}>{risk ? (!risk.mintAuthority && !risk.freezeAuthority ? "✓" : "⚠") : ""}</td></tr>
                  <tr><td>Honeypot check</td><td className="r">{risk ? String(risk.isHoneypot ?? "unknown") : <Unavailable s={ctx.risk} />}</td><td /></tr>
                  <tr><td>Holder distribution</td><td className="r">{risk?.holdersDistribution ? `top 10 ${risk.holdersDistribution.top_10?.toFixed(1) ?? "—"}% · 11–20 ${risk.holdersDistribution["11_20"]?.toFixed(1) ?? "—"}% · 21–40 ${risk.holdersDistribution["21_40"]?.toFixed(1) ?? "—"}%` : <Unavailable s={ctx.risk} />}</td><td /></tr>
                  {risk?.categories?.length ? <tr><td>Categories</td><td className="r">{risk.categories.join(", ")}</td><td /></tr> : null}
                </tbody></table>
              </div>
            </div>
          </div>

          {exits?.listed && exits.topCex.length > 0 && (
            <>
              <h3>Centralized exchange exits (CoinGecko tickers, −2% depth)</h3>
              <div className="table-card">
                <table>
                  <thead><tr><th>Exchange</th><th>Pair</th><th className="r">−2% depth</th><th className="r">Spread</th><th className="r">24h volume</th></tr></thead>
                  <tbody>
                    {exits.topCex.map((t) => (
                      <tr key={`${t.market}-${t.target}`}>
                        <td><div className="token-cell"><Avatar sym={t.market} /><b>{t.market}</b></div></td>
                        <td>{sym} / {t.target}</td>
                        <td className="r">{usd(t.down2pctUsd)}</td>
                        <td className="r">{t.spreadPct != null ? `${t.spreadPct.toFixed(2)}%` : "—"}</td>
                        <td className="r">{usd(t.volumeUsd)}</td>
                      </tr>
                    ))}
                    <tr className="current"><td><div className="token-cell"><Avatar sym="DLM" /><b>This pool</b></div></td><td>Meteora DLMM</td><td className="r">{usd(exits.poolDown2pctUsd)}</td><td className="r">—</td><td className="r">—</td></tr>
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}

function SideHero({ a, toUsd, sizeUsd }: { a: Analysis; toUsd: (x: number) => number | null; sizeUsd: number }) {
  const sym = a.tokens.sold.symbol ?? "token";
  const q = a.quorum;
  const exact1 = a.worstDepth[1];
  const lowCoverage = a.coverage.attributedFraction < 0.95 || a.coverage.shareReconciliation.mismatchedBins > 0;
  const lp = (n: number) => `${n} liquidity provider${n === 1 ? "" : "s"} (by wallet)`;
  const headline = q === 0
    ? `A ${usd(sizeUsd)} ${sym} sale is already outside a ${pct(a.params.eps, 1)} average discount.`
    : q === null
      ? `No set of withdrawals can push a ${usd(sizeUsd)} ${sym} sale past ${pct(a.params.eps, 1)}: fixed liquidity covers it.`
      : `${lp(q)} withdrawing ${q === 1 ? "is" : "are"} enough to make a ${usd(sizeUsd)} ${sym} sale impossible within ${pct(a.params.eps, 1)}.`;
  const basisNote = a.params.epsBasis === "impact" ? " (price impact only)" : "";
  const kept = a.baselineDepth > 0 && exact1 !== undefined ? Math.max(0, Math.min(1, exact1 / a.baselineDepth)) : null;
  return (
    <>
      <div className="hero-block">
        <div className="label">Exit Quorum · sell {usd(sizeUsd)} within {pct(a.params.eps, 1)}{basisNote}</div>
        <div className="hero-q">
          <span className={`hero-number q${q === null ? "inf" : Math.min(q, 4)}`}>{quorumText(q)}</span>
          <QBadge q={q} lg />
        </div>
        <p className="headline" title="Exit Quorum: the fewest controllers (addresses that can withdraw) whose exit stops the sale within the tolerance.">{headline}</p>
        {lowCoverage && <p className="warn">⚠ Attribution is incomplete ({pct(a.coverage.attributedFraction)} of side liquidity attributed). Treat as a bound, not a certificate.</p>}
      </div>
      {kept !== null && (
        <div className="range" title="Executable depth kept after the worst single withdrawal">
          <div className="range-track"><div className="range-fill" style={{ width: `${kept * 100}%` }} /></div>
          <div className="range-labels">
            <span><b>{usd(toUsd(exact1 ?? 0))}</b> after worst exit</span>
            <span>Depth kept {pct(kept, 0)}</span>
            <span><b>{usd(toUsd(a.baselineDepth))}</b> now</span>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * How much to trust the integer: the sale-size range over which Q stays the same, the
 * margin to the nearest flip, Q one point of tolerance either side, whether a greedy
 * heuristic agrees, and whether the attribution scenarios agree.
 */
function Robustness({ a, toUsd }: { a: Analysis; toUsd: (x: number) => number | null }) {
  const r = a.robustness, g = a.greedyCheck, sp = a.scenarioSpread ?? (a.bounds ? { ...a.bounds, allAgree: a.bounds.low === a.bounds.high } : null);
  if (!r) return null;
  const range = r.holdsFrom === null && r.holdsTo !== null
    ? `any sale up to ${usd(toUsd(r.holdsTo))}`
    : r.holdsTo === null && r.holdsFrom !== null
      ? `any sale above ${usd(toUsd(r.holdsFrom))}`
      : r.holdsFrom !== null && r.holdsTo !== null ? `sales from ${usd(toUsd(r.holdsFrom))} to ${usd(toUsd(r.holdsTo))}` : "—";
  const fragile = r.margin !== null && r.margin < 0.05;
  return (
    <dl className="robust">
      <div title="Q = min{k : worst depth after k exits < sale}; it stays the same while the sale size stays between the two bracketing worst-case depths.">
        <dt>Same quorum for</dt>
        <dd>{range}{r.margin !== null && <small className={fragile ? "warn-text" : undefined}>{fragile ? "⚠ " : ""}{pct(r.margin, 1)} from flipping</small>}</dd>
      </div>
      <div title="Exit Quorum one percentage point of tolerance either side">
        <dt>At {pct(r.epsDown, 1)} / {pct(r.epsUp, 1)}</dt>
        <dd>{quorumText(r.qEpsDown)} / {quorumText(r.qEpsUp)}</dd>
      </div>
      {a.capital && (
        <div title="Least quote liquidity removed to stop it: the cheapest set of LPs, by the quote-side liquidity they hold on the side this sale consumes, whose full withdrawal stops the sale. Exit Quorum counts LPs; this weighs them. It is quote inventory removed, not the LPs' total position value, cost or loss, and partial withdrawals are not considered. Solved exactly over every coalition.">
          <dt>Smallest amount of liquidity that, if pulled, stops your sale</dt>
          <dd>{a.capital.quote === null ? "none: no withdrawal can" : a.capital.quote === 0 ? "$0: already fails" : (
            <>{a.capital.exact ? "" : "≤ "}{usd(a.capital.quote * (a.market.quoteUsd ?? NaN))}
              <small>{a.capital.members.length} LP{a.capital.members.length === 1 ? "" : "s"} withdrawing{a.capital.exact ? " · exact" : a.capital.lower !== null ? ` · at least ${usd(a.capital.lower * (a.market.quoteUsd ?? NaN))}` : ""}</small></>
          )}</dd>
        </div>
      )}
      {g && (
        <div title="Greedy heuristic: repeatedly remove the controller whose exit hurts depth most. The exact curve is a guaranteed worst case; greedy is not.">
          <dt>Greedy cross-check</dt>
          <dd>{g.agrees === null ? "not computed this far" : g.agrees ? "finds the same quorum" : `finds ${quorumText(g.quorum)} — exact search finds a worse case`}</dd>
        </div>
      )}
      {sp && (
        <div title="Address-level vs operator/fee-owner-linked owners; unattributed liquidity fixed vs withdrawable">
          <dt>Attribution scenarios</dt>
          <dd>{sp.allAgree ? "all 4 agree" : `${quorumText(sp.low)} – ${quorumText(sp.high)} across 4`}</dd>
        </div>
      )}
    </dl>
  );
}

/**
 * The conventional stress test removes the Q largest LPs by value. When that leaves at least the
 * sale while the exact worst coalition of the same size does not, the simpler method gives the
 * opposite answer to the same question.
 */
function FalseReassurance({ a, toUsd }: { a: Analysis; toUsd: (x: number) => number | null }) {
  const q = a.quorum, size = a.params.size;
  if (q === null || q === undefined || q < 1 || size === null || q >= a.naiveDepth.length || q >= a.worstDepth.length) return null;
  const naive = a.naiveDepth[q], exact = a.worstDepth[q];
  if (!(naive >= size)) return null;
  return (
    <div className="false-reassurance" title="Usual stress test: remove the LPs with the largest sell-side liquidity at bin prices. Exact: the worst coalition of the same size for this sale and tolerance.">
      <div className="label">The usual stress test gives the opposite answer</div>
      <p>Removing the {q} liquidity provider{q === 1 ? "" : "s"} with the largest sell-side liquidity leaves <b>{usd(toUsd(naive))}</b> of depth within {pct(a.params.eps, 1)}, so the sale looks safe. The worst {q} for this sale leave <b>{usd(toUsd(exact))}</b>, and it fails. The usual test overstates depth here by {pct(exact > 0 ? naive / exact - 1 : Infinity, 0)}.</p>
    </div>
  );
}

/** Same sale quantity and ε; only the reference price moves. Liquidity and ownership are unchanged. */
function ReferenceSensitivity({ a }: { a: Analysis }) {
  const rows = a.referenceSensitivity;
  if (!rows || rows.length < 2) return null;
  const used = rows.find((r) => r.label === "used");
  return (
    <div className="robust-cap ref-sens" title="Exit Quorum for the same token quantity and tolerance if the reference price were different. Liquidity, ownership and bins are identical in every column: only the price the sale is judged against moves.">
      <div className="label">Exit Quorum if the reference price were…</div>
      <ol>
        {rows.map((r) => {
          const changed = used && r.quorum !== used.quorum;
          return <li key={r.label} className={r.label === "used" ? "cur" : undefined}><span>{r.label === "used" ? `used (${a.market.referenceUsed === "market" ? "CoinGecko" : "pool spot"})` : r.label.startsWith("CoinGecko") || r.label.startsWith("pool") ? `${r.label} (${r.relToRef >= 0 ? "+" : "−"}${Math.abs(r.relToRef * 100).toFixed(2)}%)` : r.label}</span><b>{quorumText(r.quorum)}</b>{changed && <span>changes</span>}</li>;
        })}
      </ol>
    </div>
  );
}

/** Robust position capacity: the largest sale (within ε) that still fits after any k LPs withdraw = R_k. */
function RobustCapacity({ a, toUsd }: { a: Analysis; toUsd: (x: number) => number | null }) {
  const ks = [0, 1, 2, 3, 4, 5].filter((k) => k < a.worstDepth.length);
  if (ks.length < 2) return null;
  return (
    <div className="robust-cap" title="The largest sale that stays within the tolerance after any k LPs withdraw: the worst-case depth R_k, exact over every coalition of k.">
      <div className="label">Largest sale that survives any k exits (within {pct(a.params.eps, 1)})</div>
      <ol>
        {ks.map((k) => {
          const v = a.worstDepth[k];
          const hit = a.params.size !== null && v < a.params.size;
          return <li key={k} className={hit ? "hit" : undefined}><span>{k === 0 ? "no exit" : `${k} exit${k === 1 ? "" : "s"}`}</span><b>{usd(toUsd(v))}</b>{hit && <span>below your sale</span>}</li>;
        })}
      </ol>
    </div>
  );
}

/**
 * Worst-case execution of the chosen sale: after the worst k exits, the lowest average net price the
 * whole sale can get and what it pays, exact over every coalition of k (the same bin model as R_k).
 * Q is where the discount first passes ε; this shows by how much, and how fast it worsens after.
 * Proceeds in USD convert at the reference price, so they compare directly with the sale's notional.
 */
function WorstExecution({ a, toUsd }: { a: Analysis; toUsd: (x: number) => number | null }) {
  const rows = a.worstExecution;
  if (!rows || rows.length < 2 || a.params.size === null) return null;
  const ref = a.params.tau / (1 - a.params.eps);
  // k = 0…5, plus Q − 1 and Q (where the sale stops fitting) when Q is further out
  const Q = a.quorum;
  const want = new Set([0, 1, 2, 3, 4, 5, ...(Q !== null && Q > 5 ? [Q - 1, Q] : [])]);
  const shown = rows.filter((r) => want.has(r.k));
  return (
    <div className="robust-cap worst-exec" title="For your sale size: the worst average net price, against the reference, after the worst possible k liquidity providers withdraw, and the proceeds at that price. Exact over every coalition of k in the bin model. Not a forecast of withdrawals.">
      <div className="label">Your sale after the worst k exits: worst average price against the reference, and proceeds</div>
      <ol>
        {shown.map((r) => {
          const hit = !r.fits;
          const label = r.k === 0 ? "no exit" : `${r.k} exit${r.k === 1 ? "" : "s"}`;
          return (
            <li key={r.k} className={hit ? "hit" : undefined}>
              <span>{label}</span>
              <b>{r.proceeds === null || r.discount === null ? "does not fill" : `−${pct(Math.max(0, r.discount), 2)}`}</b>
              <span>{r.proceeds === null ? "too little liquidity left" : `${usd(toUsd(r.proceeds / ref))}${hit ? `, past ${pct(a.params.eps, 1)}` : ""}`}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Addr({ id, programOwned, kind }: { id: string; programOwned: boolean; kind: string }) {
  if (id === "UNATTRIBUTED") return <span className="addr">Unattributed liquidity</span>;
  return (
    <span className="addr">
      <a href={`https://solscan.io/account/${id}`} target="_blank" rel="noreferrer" className="mono">{short(id, 4)}</a>
      {programOwned && <span className="tag" title="Off-curve address: controlled by a program (vault, strategy or protocol)">program</span>}
      {kind === "limit-order" && <span className="tag">limit orders</span>}
      {kind === "mixed" && <span className="tag">LP + orders</span>}
    </span>
  );
}

function Coverage({ a }: { a: Analysis }) {
  const c = a.coverage;
  const qsym = a.tokens.quote.symbol ?? "quote";
  const rows: Array<[string, string, boolean]> = [
    ["Positions read", `${a.controllers.count} controllers · ${c.lockedPositions} locked positions`, true],
    ["Share reconciliation", c.shareReconciliation.mismatchedBins === 0 ? `exact in all ${c.shareReconciliation.binsWithSupply.toLocaleString()} bins` : `${c.shareReconciliation.mismatchedBins} bins mismatched (${pct(c.shareReconciliation.relativeShareGap, 3)} gap): state changed between reads${c.shareReconciliation.overAttributedBins ? `; ${c.shareReconciliation.overAttributedBins} bins with shares above supply are capped at supply` : ""}`, c.shareReconciliation.mismatchedBins === 0],
    ["Attributed to LP positions", `${num(c.attributedLp)} ${qsym}`, true],
    ["Attributed to limit orders", `${num(c.attributedLimitOrders)} ${qsym}`, true],
    ["Locked (cannot withdraw now)", `${num(c.locked)} ${qsym}`, true],
    ["Unattributed", `${num(c.unattributed)} ${qsym} (${pct(c.quoteTotal ? c.unattributed / c.quoteTotal : 0, 3)})`, c.unattributed / Math.max(c.quoteTotal, 1e-18) < 0.01],
    ["Snapshot consistency", `reads within ${c.slotSpread} slots`, c.slotSpread < 50],
    ["Swap order = price order", c.traversalViolations === undefined ? "—" : c.traversalViolations === 0 ? "net price never rises along the swap path, so the optimal fill is the sequential fill" : `${c.traversalViolations} bins break price order: depth is an optimistic bound`, !c.traversalViolations],
    ["Token-2022 transfer fee", c.transferFee ? "present — modeled in prices (cap ignored, conservative)" : c.token2022 ? "Token-2022, no transfer fee" : "none", !c.transferFee],
    ["Pool vs CoinGecko price", a.market.poolVsMarket === null ? "—" : `${a.market.poolVsMarket >= 0 ? "+" : ""}${pct(a.market.poolVsMarket, 2)}`, a.market.poolVsMarket === null || Math.abs(a.market.poolVsMarket) < 0.02],
  ];
  return (
    <section className="panel">
      <h2>Data coverage</h2>
      <p className="sub">Every result is scoped to what was actually read and reconciled at slot {a.slots.binArrays?.toLocaleString()}.</p>
      <div className="table-card">
        <table className="kvtable"><tbody>
          {rows.map(([k, v, ok]) => <tr key={k}><td>{k}</td><td className="r">{v}</td><td className={ok ? "ok" : "bad"} aria-label={ok ? "ok" : "check"}>{ok ? "✓" : "⚠"}</td></tr>)}
        </tbody></table>
      </div>
      <h3>Attribution scenarios</h3>
      <p className="sub">Not identity bounds: they only merge positions that share an on-chain operator or fee owner. Meteora LPs rarely set either, so the scenarios usually agree; true common ownership can only lower the quorum.</p>
      <div className="table-card">
        <table><thead><tr><th>Scenario</th><th className="r">Controllers</th><th className="r">Quorum</th></tr></thead>
          <tbody>{a.scenarios.map((s) => <tr key={s.key}><td>{s.label}</td><td className="r">{s.controllers}</td><td className="r">{quorumText(s.quorum)}</td></tr>)}</tbody>
        </table>
      </div>
    </section>
  );
}

function VerificationStatus({ s }: { s: NonNullable<Analysis["status"]> }) {
  const items: Array<[string, boolean | null, string]> = [
    ["Model exact", s.modelExact && !s.transferFeeCapBinds, !s.modelExact ? "bins break price order: depth is an optimistic bound" : s.transferFeeCapBinds ? "the Token-2022 transfer fee on this sale exceeds the token's per-transfer cap; the model charges the flat rate, so depth and Q are conservative bounds (Q can only be understated)" : "worst case solved exactly for the bin model; swap order = price order"],
    ["SDK verified", s.sdkVerified, s.sdkVerified === null ? "not run" : s.sdkVerified ? `${s.quotesChecked} quotes, live and with worst coalitions removed, ${s.dustQuotes ? `${s.dustQuotes} of them dust-sized and within integer rounding, the rest to ${s.maxQuoteRelError?.toExponential(1) ?? "—"}` : `max error ${s.maxQuoteRelError?.toExponential(1)}`}` : [s.quoteDisagreements ? `${s.quoteDisagreements} of ${s.quotesChecked} quotes disagree beyond 1e-4 and integer rounding (a different amount, or one side fills and the other does not)` : "", s.quoteErrors ? `${s.quoteErrors} with no SDK quote` : ""].filter(Boolean).join("; ") || "a quote differs by more than 1e-4 and its integer-rounding allowance"],
    ["Decisive coalitions confirmed", s.decisiveConfirmed ?? null, s.decisiveConfirmed === undefined || s.decisiveConfirmed === null ? "not run: needs a sale size with 1 ≤ Q < ∞ and an SDK quote in both states" : s.decisiveConfirmed ? "the SDK fills the sale with the worst Q−1 removed and fails it with the worst Q removed" : "the SDK disagrees with the model at Q−1 or Q"],
    ["Numerically stable at tested precision", s.numericallyStable ?? s.roundingSafe, (s.numericallyStable ?? s.roundingSafe) === null ? "needs a sale size and SDK check" : (s.numericallyStable ?? s.roundingSafe) ? "Q is further from flipping than 10× the largest quote error seen. A diagnostic, not a proof for every coalition" : "Q sits within quote error of flipping: treat as borderline"],
    ["Protocol certified", false, "not claimed: no independent on-chain execution"],
  ];
  return (
    <ul className="vstatus">
      {items.map(([label, ok, note]) => (
        <li key={label} className={ok ? "ok" : ok === false ? "no" : "na"}><b>{ok ? "✓" : ok === false ? "✕" : "–"} {label}</b><span>{note}</span></li>
      ))}
    </ul>
  );
}

function Verification({ a, sym, qsym }: { a: Analysis; sym: string; qsym: string }) {
  if (!a.verification) return <section className="panel"><h2>Protocol verification</h2><p className="muted">Enable “Verify against Meteora SDK” to compare engine quotes with the official SDK on live and counterfactual state.</p></section>;
  const decisive = a.verification.decisive ?? [];
  const all = [...a.verification.baseline, ...a.verification.counterfactual.flatMap((c) => c.checks), ...decisive.map((d) => d.sale)];
  const errs = all.filter((c) => !c.note && c.resolvable !== false).map((c) => c.relError).filter((x): x is number => x !== null);
  const maxErr = errs.length ? Math.max(...errs) : null;
  const dust = all.filter((c) => !c.note && c.resolvable === false).length;
  return (
    <section className="panel">
      <h2>Protocol verification</h2>
      {a.status && <VerificationStatus s={a.status} />}
      <p className="sub">Engine proceeds vs the official Meteora SDK <code>swapQuote</code> — on live state and after removing each worst coalition's liquidity bin-by-bin.
        Max relative error <b>{maxErr === null ? "—" : maxErr.toExponential(1)}</b> over {errs.length} quotes.
        {dust > 0 && <> {dust} more {dust === 1 ? "quote is" : "quotes are"} dust-sized: a few raw token units per bin, where the program's whole-unit rounding exceeds 10⁻⁴, so {dust === 1 ? "it is" : "they are"} held to that rounding instead.</>}</p>
      <div className="table-card vtable">
        <table>
          <thead><tr><th>State</th><th className="r">Sell {sym}</th><th className="r">SDK {qsym}</th><th className="r">Engine {qsym}</th><th className="r">Rel. error</th></tr></thead>
          <tbody>
            {a.verification.baseline.filter((_, i) => i % 2 === 1).map((c, i) => <VRow key={`b${i}`} label="live" c={c} />)}
            {a.verification.counterfactual.map((cf) => cf.checks.filter((_, i) => i === (decisive.length ? 3 : 2)).map((c, i) => <VRow key={`c${cf.k}${i}`} label={`worst k=${cf.k} removed`} c={c} />))}
          </tbody>
        </table>
      </div>
      {decisive.length > 0 && (
        <>
          <h3 className="subhead">Where the answer changes</h3>
          <p className="sub">The worst coalitions of size Q−1 and Q, removed from the bin arrays with the program's rounding. The SDK quotes your sale in each state, and its own executable depth is found by bisection.</p>
          <div className="table-card vtable">
            <table>
              <thead><tr><th>Worst removed</th><th className="r">Depth {sym}: model · SDK</th><th>Your sale in the SDK</th></tr></thead>
              <tbody>
                {decisive.map((d) => (
                  <tr key={d.k}><td>{d.k === 0 ? "nobody" : `k = ${d.k}`}</td><td className="r" title={d.relDiff === null ? undefined : `relative difference ${d.relDiff.toExponential(1)}`}>{num(d.modelDepth)} · {num(d.sdkDepth)}<small className="faint"> ({d.relDiff === null ? "—" : d.relDiff.toExponential(0)})</small></td>
                    <td><span className={`qbadge ${d.agree ? "good" : "critical"}`}><span className="ico" aria-hidden>{d.agree ? "✓" : "!"}</span> {d.sdkFeasible === null ? "no quote" : `${d.sdkFeasible ? "fills within ε" : "fails"}${d.agree ? ", as the model says" : ", model disagrees"}`}</span></td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
/** compact label for a quote that was not compared (full text in the cell's tooltip) */
const shortNote = (n: string) => (/capacity edge/i.test(n) ? "edge, within rounding" : /insufficient liquidity/i.test(n) ? (n.startsWith("both") ? "neither fills" : "no fill") : n.startsWith("SDK:") ? "SDK error" : /partial fill/i.test(n) ? "SDK partial" : n);
function VRow({ label, c }: { label: string; c: QuoteCheck }) {
  return <tr><td>{label}</td><td className="r">{num(c.amountIn)}</td><td className="r">{num(c.sdkOut)}</td><td className="r">{num(c.engineOut)}</td><td className="r" title={c.resolvable === false ? `dust-sized: integer-rounding allowance ${c.allowance?.toExponential(1)}` : c.note}>{c.relError === null ? (c.note ? shortNote(c.note) : "—") : c.relError.toExponential(1)}{c.resolvable === false && <small className="faint"> dust{c.withinTolerance ? ", within rounding" : ""}</small>}{(c.verdict === "disagree" || c.verdict === "error") && <small className="faint"> ✕ not verified</small>}</td></tr>;
}

const fmtQ = (q: number | null | undefined) => (q === undefined ? "–" : q === null ? "∞" : String(q));

/** T3: the same sale routed across every venue the token trades on (on demand: it reads several pools). */
function TokenQuorumPanel({ mint, pool, eps, sizeUsd, sym }: { mint: string; pool: string; eps: number; sizeUsd: number; sym: string }) {
  const [t, setT] = useState<TokenQuorum | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = `${mint}|${eps}|${sizeUsd}`;
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const run = () => {
    setBusy(true); setErr(null);
    api.token(mint, { eps, sizeUsd, pool }).then((r) => { setT(r); setLoadedKey(key); }).catch((e) => setErr((e as Error).message)).finally(() => setBusy(false));
  };
  const own = t?.perPool.find((p) => p.pool === pool);
  const rows: Array<[string, string, { depthUsd: number; quorum: number | null; curveUsd?: number[] } | null | undefined]> = t ? [
    ["This pool", "exact", own],
    [`All DLMM pools read (${t.perPool.length})`, `exact · ${t.sharedControllers} LPs in more than one pool counted once`, t.token.dlmm],
    ["All venues, other AMMs can't leave", "other AMMs approximated as constant-product", t.token.allVenuesFixed],
    ["All venues, each other AMM can leave", "each other venue = one controller", t.token.allVenuesWithdrawable],
  ] : [];
  return (
    <section className="panel">
      <h2>Across modeled venues</h2>
      <p className="sub">A seller can split the sale across the pools {sym} trades in. This merges the modeled pools' price levels in USD at CoinGecko prices and counts an LP present in several Meteora pools once. Proceeds in a non-stable quote token are marked at its CoinGecko price, not liquidated, and pools outside the model (see the coverage line) are left out, so this is a set of scenarios, not an exhaustive bound.</p>
      {!t || loadedKey !== key ? (
        <div className="tq-actions">
          <button className="btn" onClick={run} disabled={busy}>{busy ? <><span className="spinner" /> Reading pools…</> : t ? "Recompute for current sale" : "Compute token-level quorum"}</button>
          {err && <div className="error">{err}</div>}
        </div>
      ) : null}
      {t && (
        <>
          <div className="table-card">
            <div className="table-wrap">
              <table>
                <thead><tr><th>Scope</th><th className="r">Depth at −{(t.eps * 100).toFixed(0)}%</th><th className="r">After worst 1 · 2 · 3 exits</th><th className="r">Exit Quorum for {usd(t.sizeUsd)}</th><th>How</th></tr></thead>
                <tbody>
                  {rows.map(([label, how, s]) => (
                    <tr key={label}><td><b>{label}</b></td><td className="r">{usd(s?.depthUsd)}</td><td className="r">{s?.curveUsd ? [1, 2, 3].map((k) => usd(s.curveUsd![k] ?? s.curveUsd!.at(-1))).join(" · ") : "—"}</td><td className="r">{fmtQ(s?.quorum)}</td><td className="muted">{how}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <RedundancyPremium own={own} dlmm={t.token.dlmm} all={t.token.allVenuesWithdrawable} />
          <p className="faint">Reserves modeled: {pct(t.coverage.reserveShare.dlmmExact)} exact (Meteora DLMM), {pct(t.coverage.reserveShare.cpmmApprox)} approximated, {pct(t.coverage.reserveShare.excluded)} excluded (launchpad curves, proprietary AMMs, smaller DLMM pools). Reference: CoinGecko price {usd(t.refUsd)}. Other venues' LPs are not read: the two all-venue rows are sensitivity scenarios (no one can leave, or each venue is one controller), not bounds. Constant-product approximations whose balance ratio is off the market price (concentrated-liquidity pools) are excluded; the others can still be materially off.</p>
        </>
      )}
    </section>
  );
}

/**
 * Redundancy premium D_k = R_k(across venues) − R_k(this pool): how much worst-case depth the
 * other venues add after k exits. LPs present in several DLMM pools are one controller, so a
 * shared LP leaving cannot be counted as redundancy.
 */
function RedundancyPremium({ own, dlmm, all }: { own?: { curveUsd?: number[] }; dlmm: TokenScenario | null; all: TokenScenario | null }) {
  if (!own?.curveUsd) return null;
  const d = (s: TokenScenario | null, k: number) => (s?.curveUsd && own.curveUsd ? (s.curveUsd[k] ?? s.curveUsd.at(-1)!) - (own.curveUsd[k] ?? own.curveUsd.at(-1)!) : null);
  const line = (label: string, s: TokenScenario | null) => {
    if (!s?.curveUsd) return null;
    const v = [1, 2, 3].map((k) => d(s, k));
    return <li><b>{label}</b><span>{v.map((x) => (x === null ? "—" : `${x >= 0 ? "+" : "−"}${usd(Math.abs(x))}`)).join(" · ")}</span></li>;
  };
  return (
    <div className="redundancy" title="D_k = worst-case depth across venues after k exits − this pool's worst-case depth after k exits. Controllers are tracked across pools, so an LP in several pools counts once.">
      <div className="label">Redundancy premium: depth the other venues add after the worst 1 · 2 · 3 exits</div>
      <ul>
        {line("Other Meteora pools (exact)", dlmm)}
        {line("All venues, each other AMM can leave", all)}
      </ul>
    </div>
  );
}

function Venues({ venues, current, sym }: { venues: Awaited<ReturnType<typeof api.venues>>; current: string; sym: string }) {
  const modeled = venues.pools.filter((p) => p.supported).reduce((s, p) => s + (p.reserveUsd ?? 0), 0);
  return (
    <section className="panel">
      <h2>Where else {sym} trades</h2>
      <p className="sub">CoinGecko indexes {venues.pools.length} pools with {usd(venues.totalReserveUsd)} total reserves. {pct(venues.totalReserveUsd ? modeled / venues.totalReserveUsd : 0)} sits in Meteora DLMM pools this engine models exactly; the token-level view above approximates the other AMMs.</p>
      <div className="table-card">
        <div className="table-wrap">
          <table>
            <thead><tr><th className="rank">#</th><th>Pool</th><th>Venue</th><th className="r">Reserve</th><th className="r">Share</th><th className="r">24h volume</th><th /></tr></thead>
            <tbody>
              {venues.pools.slice(0, 12).map((p, i) => (
                <tr key={p.address} className={p.address === current ? "current" : ""}>
                  <td className="rank">{i + 1}</td>
                  <td><div className="token-cell"><Avatar sym={p.baseSymbol ?? p.name} /><b>{p.name}</b></div></td>
                  <td><span className="pill">{p.dex}</span></td>
                  <td className="r">{usd(p.reserveUsd)}</td><td className="r">{pct(p.reserveShare)}</td><td className="r">{usd(p.volume24hUsd)}</td>
                  <td className="r">{p.address === current ? <span className="muted">this pool</span> : p.supported ? <a className="link-pill" href={`#/pool/${p.address}`}>Analyze</a> : <span className="faint">not modeled here</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

/* ---------------- Method ---------------- */

const METHOD_TOC: Array<[string, string]> = [
  ["m-question", "The question"], ["m-model", "Market model"], ["m-exact", "Exact computation"], ["m-tvl", "Why it isn't TVL or HHI"], ["m-verify", "Verification"], ["m-strengthen", "Strengthen"], ["m-limits", "What this does not claim"],
];

function Method() {
  return (
    <div className="stack">
      <div className="crumbs"><a href="#/">TailDrop</a><span aria-hidden>›</span><span className="here">Method</span></div>
      <div className="article-layout">
        <nav className="toc" aria-label="On this page">
          <div className="toc-title">On this page</div>
          {METHOD_TOC.map(([id, label]) => <button key={id} onClick={() => scrollToId(id)}>{label}</button>)}
        </nav>
        <article className="prose">
          <h1>How TailDrop computes the Exit Quorum</h1>
          <p className="lead">A structural measure of exit liquidity: how many liquidity providers (counted per address) have to leave before your sale stops being executable.</p>
          <h2 id="m-question">The question</h2>
          <p>For a sale of <i>q</i> tokens with a maximum average discount <i>ε</i> to a reference price, what is the smallest number of liquidity controllers, counted per address, whose withdrawal would make the sale infeasible? Addresses are not proven independent: one entity with several wallets counts as several.</p>
          <pre>Q(q, ε) = min {"{"} |S| : E_ε(S) &lt; q {"}"}</pre>
          <p>where <i>E_ε(S)</i> is the largest quantity sellable at average net price ≥ τ = P·(1−ε) after the controllers in <i>S</i> withdraw.</p>
          <h2 id="m-model">Market model</h2>
          <p>Each Meteora DLMM bin is a constant-price venue. For a seller, bin <i>j</i> pays net price <i>p_j</i> = price·(1 − fee_j), where fee_j replicates the protocol's base fee plus the variable fee the swap would charge in that bin (the volatility accumulator depends only on the bin's distance from the reference index). Bin capacity is split among controllers by their position liquidity shares — the same pro-rata rule the program uses on withdrawal — and resting limit orders. Locked positions are modeled as non-withdrawable.</p>
          <h2 id="m-exact">Exact computation without enumerating coalitions</h2>
          <p>By LP duality, <code>E(S) = min_λ≥0 Σ_j c_j(S)·max(0, 1 + λ(p_j − τ))</code>. Both minimizations commute, and for a fixed λ the worst k-coalition simply removes the k controllers with the largest weighted contributions. The objective is piecewise linear and concave between breakpoints, so evaluating λ ∈ {"{"}0{"}"} ∪ {"{"}1/(τ − p_j){"}"} is sufficient. Every withdrawal budget k = 0…n is solved in O(L·(nnz + n log n)) — checked against exhaustive enumeration on 1,000 randomized markets in the test suite.</p>
          <h2 id="m-tvl">Why it isn't TVL or HHI</h2>
          <p>Two markets can share total liquidity, every LP's total value, the aggregate price curve and HHI, yet have different exit quorums — resilience lives in the <i>joint</i> distribution of who owns which price bins. The usual stress test, which removes the LPs with the largest sell-side liquidity, can never report less depth than the exact worst case, and often reports more.</p>
          <div className="callout"><p>Exit Quorum is a property of <b>who owns which price bins</b>, not of how much liquidity there is.</p></div>
          <h2 id="m-verify">Verification</h2>
          <p>"Exact" is never used for more than it covers. Each pool view reports three levels separately:</p>
          <ul>
            <li><b>Model exact.</b> The worst case is the exact optimum of the bin model above, and net price never rises along the order the swap visits bins, so the best-first optimum is the program's own sequential fill. Checked per analysis; on 60 live pools in both directions (56,540 bins) there were no exceptions.</li>
            <li><b>SDK verified.</b> Sales are re-quoted with the official Meteora SDK, on the live state and on states where each worst coalition's liquidity is removed bin-by-bin with protocol rounding. It also quotes the two states where the answer changes, the worst Q−1 and the worst Q removed, at your sale size, and finds the SDK's own depth there by bisection. <i>Numerically stable at tested precision</i> means Q is further from flipping than ten times the largest quote error seen; that is a diagnostic at the tested quotes, not a proof that rounding cannot change Q for some other coalition. Bin supplies are reconciled against the sum of all position shares.</li>
            <li><b>Protocol certified.</b> Not claimed: nothing is executed on chain.</li>
          </ul>
          <p><b>Exit Certificate.</b> Any pool result downloads as one JSON file: the decoded snapshot with the slots it was read at, the bin market, the curve R<sub>0</sub>…R<sub>n</sub>, Q, a witness coalition of size Q, the SDK quotes and a sha256 digest. <code>npx tsx scripts/verify-certificate.ts &lt;file&gt;</code> rebuilds the market from the snapshot, then re-derives the curve, Q, the witness and the bound R<sub>Q−1</sub> ≥ q with its own dual and brute force over every one- and two-LP coalition, without the engine's code.</p>
          <p><b>Derived measures.</b> <i>Robust position capacity</i> is R<sub>k</sub> itself: the largest sale that still fits after any k LPs leave. <i>Least quote liquidity removed</i> weighs LPs instead of counting them: the cheapest set, by the quote-side liquidity they hold on the side the sale consumes, whose full withdrawal breaks the sale. It is inventory removed, not the LPs' position value, cost or loss. It is a covering knapsack at each dual breakpoint, solved exactly. The <i>redundancy premium</i> in the token view is how much worst-case depth the other venues add after k exits, with an LP present in several pools counted once.</p>
          <h2 id="m-strengthen">Strengthen: the inverse question</h2>
          <p>Measure it, prove it, strengthen it. Exit Quorum asks how many withdrawals break a sale; TailDrop Architect asks what it would take to make the sale survive them: the least <i>protected</i> liquidity (for example a locked position) to add, and in which bins, so that R<sub>k</sub> ≥ q. Added liquidity is fixed capacity, so by the same duality R<sub>k</sub> after reinforcement is a minimum over the same breakpoints of affine functions of the amounts added, and the least-cost reinforcement is a covering linear program:</p>
          <pre>minimize Σ_j g_j b_j   s.t.   Σ_j w_j(λ) b_j ≥ q − D_k(λ)  for every breakpoint λ,   b ≥ 0</pre>
          <p>where D<sub>k</sub>(λ) is the weighted depth left after the k largest controller contributions at λ and g<sub>j</sub> the quote inventory per unit of capacity in bin j. It is exact for the model, not a relaxation, and solves in milliseconds. Only bins within the tolerance are used by default, so every added unit sells at an acceptable price. Every answer is checked independently: the allocation is added to the pool and the worst case is recomputed, and it is shown next to what spreading the same protection evenly would cost. This is reverse stress testing (start from the failure and solve for what prevents it) and a small instance of network fortification.</p>
          <p><b>When locks expire.</b> Locked liquidity counts as fixed until its release point; the pool view re-models the snapshot at each future release, everything else held still. <b>Market run.</b> R<sub>k</sub> divided by circulating supply (from CoinGecko market cap) is the share of supply that can leave through this pool within ε after k exits.</p>
          <h2 id="m-limits">What this does not claim</h2>
          <ul>
            <li>No probability that anyone will withdraw. Q is a structural property, not a forecast.</li>
            <li>Addresses are controllers, not identities. The "linked" scenario merges owners sharing an operator or fee owner; true common ownership may be broader.</li>
            <li>Pool views model one Meteora DLMM pool exactly. The token-level view adds the token's other DLMM pools exactly and other AMMs as constant-product approximations from CoinGecko balances; their LP ownership is not read, and launchpad curves and proprietary AMMs are left out.</li>
            <li>Static snapshot: no re-entry of liquidity or arbitrage during the sale; the token-level view assumes the seller routes optimally across pools.</li>
          </ul>
          <h2>Data sources</h2>
          <p>Pool discovery, reserves, volumes, prices and venue lists: <a href={CG_API} target="_blank" rel="noreferrer">CoinGecko API</a> (onchain endpoints). Positions, bins and fees: read directly from Solana via the Meteora DLMM program.</p>
        </article>
      </div>
    </div>
  );
}
