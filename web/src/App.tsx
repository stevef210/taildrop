import { Suspense, lazy, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, type Analysis, type CompareRow, type MarketContext, type PoolSummary, type QuoteCheck, type Section, type TokenQuorum, type TokenScenario, type Featured, type FeaturedPair, type ArchitectResult, type ArchitectStep, type RouteResult, type PanelLatest, type PoolAssetTags, type RecordedManifest, type ApiError, SETTLEMENT_MINTS, SNAPSHOT_EXPIRED_EVENT, downloadEvidence, setRecordedMode, isRecordedMode } from "./api";
import { PoolTailFacts, TailFactsSection } from "./TailFacts";
import { AnatomyTab, ChangesPanel, HoldersTab, NumbersBehind, ProtectionPanel, QuorumMapPanel, SnapshotMeta, StrengthenLine, StrengthenPanel, Verdict, WhyChart, WorstExecution, preloadPoolChunks } from "./pool-chunks";
import { POOL_TABS, POOL_TABS_SPLIT, resolvePoolTab, type PoolFocus, type PoolTab } from "./pool-page-model";
import { AdvancedItem, DeeperGuide, Glossary, Limits, PoolRanking, StandsOut } from "./PoolSummary";
import { IndependenceSlot, RoutedExitSlot, type ResearchEntry } from "./ResearchSlots";
import { DEFS, QDistribution, RetainedChart, ScanTable, soldTag, taggedKind, tip, type TableSection } from "./ScanParts";
import { bandSections, countDisagreements, distribution, fromCompare, fromPanel, rankRows, RANK_VIEWS as VIEWS, readSpan, scanScenario, segmentRows, type Band, type RankView, type ScanRow, type Segment } from "./scan-model";
import { num, pct, quorumText, short, usd } from "./format";
import { routeVerdicts } from "./route-model";
import { articleFor, parseSaleSize } from "./overview-model";
import { referenceSwing, refShiftText } from "./sensitivity-model";
import { LogoMark, Wordmark } from "./Logo";
import type { ArchState } from "./Strengthen";
import { Ticker } from "./Ticker";
import { MethodDiagram } from "./MethodDiagram";
import { PoolTabBar, ScenarioBar } from "./PoolNav";
import { DiscoveriesIndex, DiscoveriesSection, DiscoveryPage, HeroDiscovery, discoveryHref, loadDiscoveries } from "./Discoveries";
import { addWatchHref } from "./monitor-model";
import "./nav-fit.css";

const Monitor = lazy(() => import("./Monitor"));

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
  useEffect(() => { window.scrollTo(0, 0); }, [parts.join("/")]);
  const page = parts[0] === "pool" && parts[1] ? "pool" : parts[0] === "method" ? "method" : parts[0] === "discoveries" ? "discoveries" : parts[0] === "monitor" ? "monitor" : "scan";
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
          {page === "pool" && (recordedView
            ? <span className="mode-badge recorded" title="This page reads one committed read of the pool: no Solana RPC or CoinGecko call, and its numbers do not move">Recorded</span>
            : <span className="mode-badge live" title="This page reads the pool from Solana now, with CoinGecko prices from the same minute">Live</span>)}
          {status && <span className="stat">API tier<b>{status.coingeckoTier}</b></span>}
          <span className="stat">Venue<b>Meteora DLMM</b></span>
          {/* a recorded page makes no Solana call: the live RPC and network slot would only blur that */}
          {!recordedView && <span className="stat">Solana RPC<b>{status?.rpc ?? "—"}</b></span>}
          {!recordedView && <span className={`stat live${status?.slot ? "" : " off"}`} title="The latest Solana slot, read once when this page opened. A pool's results carry their own snapshot slot.">Network slot<b>{status?.slot ? status.slot.toLocaleString() : status ? "—" : "connecting…"}</b></span>}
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
            <a href="#/discoveries" className={page === "discoveries" ? "active" : ""}>Discoveries</a>
            <a href="#/method" className={page === "method" ? "active" : ""}>Method</a>
            <a href="#/monitor" className={page === "monitor" ? "active" : ""}>Monitor</a>
          </nav>
          <form className="search" role="search" onSubmit={(e) => { e.preventDefault(); if (addr.trim()) { go(`#/pool/${addr.trim()}`); setAddr(""); } }}>
            <SearchIcon />
            <input aria-label="Meteora DLMM pool address" placeholder="Analyze a Meteora DLMM pool address" value={addr} onChange={(e) => setAddr(e.target.value)} />
            <kbd>↵</kbd>
          </form>
        </div>
      </header>

      <main className="wrap page">
        {page === "pool" ? <PoolView key={parts[1]} address={parts[1]} query={query} /> : page === "method" ? <Method /> : page === "monitor" ? <Suspense fallback={<span className="busy"><span className="spinner" />Loading the monitor…</span>}><Monitor query={query} /></Suspense> : page === "discoveries" ? (parts[1] && parts[2] ? <DiscoveryPage key={parts.slice(1).join("/")} path={parts.slice(1).join("/")} /> : <DiscoveriesIndex />) : <ScanView />}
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
              <li><a href="#/discoveries">Discoveries</a></li>
              <li><a href="#/method">Method</a></li>
              <li><a href="#/monitor">Exit Monitor</a></li>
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
      <Ticker />
    </div>
  );
}

/* ---------------- Market scan ---------------- */


/**
 * The recorded pools (examples/<dir>/): one committed read each, opening instantly with no Solana or
 * CoinGecko call, next to the same pool computed live. The two are always labeled apart.
 */
function DemoPools() {
  const [list, setList] = useState<RecordedManifest[] | null>(null);
  useEffect(() => { api.recordedManifests().then(setList).catch(() => setList([])); }, []);
  if (!list?.length) return null;
  return (
    <section className="demo-pools" aria-label="Demo pools">
      <div className="demo-head">
        <h2>Demo pools</h2>
        <p className="faint small">
          <span className="mode-badge recorded sm">Recorded</span> one committed read: opens instantly, never changes, certificate verifies offline.{" "}
          <span className="mode-badge live sm">Live</span> the same pool read from Solana now.
        </p>
      </div>
      <ul className="demo-list">
        {list.map((m) => {
          const q = `sizeUsd=${m.scenario.sizeUsd}&eps=${m.scenario.eps}`;
          return (
            <li className="demo-card" key={m.pool}>
              <a className="demo-name" href={`#/pool/${m.pool}?recorded=1`} title={`Open the committed read of ${utcTime(m.read.fetchedAt)}`}><b>{m.name}</b></a>
              <span className="demo-q" title={`Exit Quorum for selling ${usd(m.scenario.sizeUsd)} within ${pct(m.scenario.eps, 0)}, read ${utcTime(m.read.fetchedAt)}`}>Q <b>{quorumText(m.quorum)}</b></span>
              <span className="demo-prov" title={`Read from Solana ${utcTime(m.read.fetchedAt)} at slot ${m.read.slot.toLocaleString()}${m.build ? `; engine ${m.build.release}, commit ${m.build.gitCommit}` : ""}; Exit Certificate sha256 ${m.certificateDigest}`}>
                {utcTime(m.read.fetchedAt)} · {usd(m.scenario.sizeUsd)} within {pct(m.scenario.eps, 0)} · slot {m.read.slot.toLocaleString()}{m.build ? <> · v{m.build.release} <code>{m.build.gitCommit.slice(0, 7)}</code></> : null} · cert <code>{m.certificateDigest.slice(0, 8)}</code>
              </span>
              <span className="demo-actions">
                <a className="link-pill" href={`#/pool/${m.pool}?recorded=1`} title={`The committed read of ${utcTime(m.read.fetchedAt)}: instant, no Solana or CoinGecko call`}>Recorded</a>
                <a className="link-pill" href={`#/pool/${m.pool}?${q}`} title="Read this pool from Solana now">Live</a>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * The proof beside the headline: a real pair from the collector panel with the same reserve and the
 * same depth now, and a different Exit Quorum in every cycle where both were read
 * (reports/matched-markets.md). Space is held while it loads, so the page does not jump.
 */
function FeaturedPairs() {
  const [f, setF] = useState<Featured | null | undefined>(undefined);
  useEffect(() => { api.featured().then(setF).catch(() => setF(null)); }, []);
  if (f === undefined) return <div className="hero-pair loading" aria-hidden />;
  if (!f?.top) return null;
  const p = f.top;
  /** the outcome in words, so the two sides differ by more than a colour */
  const verdict = (q: number | null) => q === 0 ? "can't take the sale now" : q === null ? "no set of withdrawals breaks it" : q === 1 ? "1 withdrawal breaks the sale" : `${q} withdrawals needed to break it`;
  const side = (s: FeaturedPair["fragile"]) => {
    const after = s.depth > 0 ? Math.max(0, Math.min(1, s.worst1 / s.depth)) : 0;
    const sale = s.depth > 0 ? f.sizeUsd / s.depth : null;
    return (
      <a className="fp-side" href={`#/pool/${s.pool}?sizeUsd=${f.sizeUsd}&eps=${f.eps}`} title={`Open ${s.name}: recomputed live from Solana`}>
        <span className="fp-name"><Avatar sym={s.name} /><b>{s.name}</b></span>
        <span className="fp-q"><span className="fp-qn">{quorumText(s.q)}</span><span className="fp-ql">Exit Quorum</span></span>
        <span className="fp-verdict">{s.q === 0 || s.q === 1 ? <span className="qmark serious" aria-hidden>!</span> : null}{verdict(s.q)}</span>
        <span className="fp-barrow" title={`Sellable now (full bar) and after the worst exit (fill); the tick is the ${usd(f.sizeUsd)} sale`}>
          <span className="fp-bar" aria-hidden>
            <span className="fp-fill" style={{ width: `${after * 100}%` }} />
            {sale !== null && sale <= 1 && <span className="fp-sale" style={{ left: `${sale * 100}%` }} />}
          </span>
          {/* a near-empty fill reads like missing data, so say what is left */}
          {after < 0.05 && <span className="fp-left">{usd(s.worst1)} left</span>}
        </span>
      <dl>
        {s.reserve !== null
          ? <><dt title="Pool reserve as reported by CoinGecko">Reserve</dt><dd>{usd(s.reserve)}</dd></>
          : p.reserveGap != null && <><dt title={p.reserveWithheld ?? "CoinGecko's reserve figures are not shown after 24 h"}>Reserves</dt><dd>within {pct(p.reserveGap, 0)}</dd></>}
        <dt>Sellable now</dt><dd>{usd(s.depth)}</dd>
        <dt title="Sellable after the single LP withdrawal that hurts the sale most">After worst exit</dt><dd>{usd(s.worst1)}</dd>
      </dl>
    </a>
    );
  };
  return (
    <section className="hero-pair" aria-label="Same liquidity, different exits">
      <div className="fp-title"><b>Same reserve, same depth</b> <span className="faint small">· collector cycle {utcTime(f.latestCycle)}</span></div>
      <div className="fp-sides">{side(p.fragile)}{side(p.resilient)}</div>
      <p className="fp-note faint small">
        Real pools, sell {usd(f.sizeUsd)} within {pct(f.eps, 0)}. One of {f.pairCount} pairs among {f.pools} pools with reserve and depth within {pct(f.tol, 0)} of each other
        and a 3× different Exit Quorum in all {p.cycles} collector cycles to {utcTime(f.latestCycle)}.
        {p.fragile.controllers === 1 || p.fragile.hhi >= 9999
          ? <> {p.fragile.name} has a single LP wallet (HHI {Math.round(p.fragile.hhi).toLocaleString()}), so concentration alone explains this pair; the featured discovery above is a case it does not.</>
          : null}
      </p>
    </section>
  );
}

/**
 * The main call to action opens the featured discovery: a recorded read where the usual stress test gives the
 * opposite answer. A live pool would not do: its state moves, and the contrast can disappear (BTC/SOL's did
 * between Dec 3 and Dec 4). Until the list loads, the button points at the discoveries page.
 */
function FeaturedCta() {
  const [d, setD] = useState<Exclude<Awaited<ReturnType<typeof loadDiscoveries>>, "error">[number] | null>(null);
  useEffect(() => { let on = true; loadDiscoveries().then((x) => on && setD(x === "error" ? null : x[0] ?? null)); return () => { on = false; }; }, []);
  const c = d?.counterfactual;
  return (
    <a className="btn-cta" href={d ? discoveryHref(d) : "#/discoveries"}>
      {d && c?.disagrees
        ? <>See why the usual stress test says {d.name} survives {c.k} withdrawals, and why it doesn't →</>
        : <>See the verified discoveries →</>}
    </a>
  );
}
const utcTime = (iso: string) => `${new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" })} UTC`;

const SCAN_KEY = "taildrop-scan-v1";
interface SavedScan { at: string; params: { sizeUsd: number; eps: number }; pools: PoolSummary[]; rows: CompareRow[]; ms: Record<string, number>; complete: boolean }
const loadScan = (): SavedScan | null => { try { const s = sessionStorage.getItem(SCAN_KEY); return s ? JSON.parse(s) as SavedScan : null; } catch { return null; } };
const saveScan = (s: SavedScan | null) => { try { if (s) sessionStorage.setItem(SCAN_KEY, JSON.stringify(s)); else sessionStorage.removeItem(SCAN_KEY); } catch { /* private mode */ } };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Progress = { i: number; n: number; name: string; t0: number; done: number; failed: number; waitUntil?: number };

/** rows shown per Exit Quorum band before "Show more" in the grouped ranking, and in a flat list */
const PER_BAND = 3, FLAT = 20;
const BAND_HEAD: Record<Band, string> = {
  "0": "can't take the sale even with every LP present",
  "1": "one LP wallet's withdrawal breaks the sale",
  "2": "two wallets' withdrawals break the sale",
  "3": "three wallets' withdrawals break the sale",
  "4-9": "4 to 9 withdrawals break the sale",
  "10+": "it takes 10 or more withdrawals to break the sale",
};
const bandName = (b: Band) => b === "4-9" ? "4–9" : b;

/** true below the phone breakpoint (the homepage's priority order and folds), following resizes */
function usePhone(query = "(max-width: 640px)") {
  const q = () => typeof window !== "undefined" && !!window.matchMedia?.(query).matches;
  const [on, setOn] = useState(q);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const f = () => setOn(mq.matches);
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, [query]);
  return on;
}
/** on a phone, a collapsed section with its title; elsewhere the content as is. Nothing is removed. */
function Fold({ phone, title, children }: { phone: boolean; title: string; children: ReactNode }) {
  return phone ? <details className="m-fold"><summary>{title}</summary><div className="m-fold-body">{children}</div></details> : <>{children}</>;
}
/** rows of the ranking a phone shows before "Show the full ranking" */
const PHONE_TOP = 5;

function ScanView() {
  const saved = useMemo(loadScan, []);
  const phone = usePhone();
  const [fullRank, setFullRank] = useState(false);
  const [panel, setPanel] = useState<PanelLatest | null | undefined>(undefined);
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
  /** recorded: the latest collector cycle; live: a scan of a CoinGecko-discovered cohort, run here */
  const [source, setSource] = useState<"recorded" | "live">(saved?.rows.length ? "live" : "recorded");
  const [view, setView] = useState<RankView>("exposed");
  const [seg, setSeg] = useState<Segment | null>(null);
  /** the ranking table opens on demand: the homepage leads with the distribution, not 30 rows */
  const [showTable, setShowTable] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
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
  // the cohort is discovered when the live view is first opened, not on every visit to the page
  useEffect(() => { if (source === "live" && !pools && !busy) discover(); }, [source]);

  /** One /api/compare call per pool, in order. resume: keep the computed rows and do the rest. */
  const scan = async (resume = false) => {
    if (!pools?.length) return;
    const params = resume && scanned ? scanned.params : { sizeUsd, eps };
    if (!resume) { setSizeUsd(params.sizeUsd); setEps(params.eps); }
    setErr(null); setSource("live"); stop.current = false;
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
  const panelRows = useMemo(() => panel ? panel.pools.map(fromPanel) : null, [panel]);

  const live = source === "live";
  const base: ScanRow[] = live ? liveRows : panelRows ?? [];
  const dist = useMemo(() => distribution(base), [base]);
  /** asset kind per pool from CoinGecko (tokenized stock, from another chain…), loaded after the rows; tags only add context */
  const [tags, setTags] = useState<Record<string, PoolAssetTags>>({});
  const tagKey = base.filter((r) => !r.error).map((r) => r.pool).filter((p) => !(p in tags)).join(",");
  useEffect(() => {
    if (!tagKey) return;
    let gone = false;
    api.assetTags(tagKey.split(",")).then((t) => { if (!gone) setTags((x) => ({ ...x, ...t })); }).catch(() => { /* tags are optional */ });
    return () => { gone = true; };
  }, [tagKey]);
  const taggedRows = base.filter((r) => taggedKind(soldTag(r, tags[r.pool]))).length;
  const dis = useMemo(() => countDisagreements(base), [base]);
  const reserve = base.reduce((s, r) => s + (!r.error && r.q !== undefined ? r.reserveUsd ?? 0 : 0), 0);
  const failedLive = liveRows.filter((r) => r.error).length;
  /** the sale the live rows were computed at (not the toolbar's inputs, which may have been edited since) */
  const liveSale = scanScenario(scanned, { sizeUsd, eps });
  const sp = live ? liveSale : { sizeUsd: panel?.sizeUsd ?? 2_000, eps: panel?.eps ?? 0.05 };
  const href = (r: ScanRow) => `#/pool/${r.pool}?sizeUsd=${sp.sizeUsd}&eps=${sp.eps}`;
  const sale = `${usd(sp.sizeUsd)} sale within ${pct(sp.eps, 0)}`;
  const changed = !!scanned && !progress && (sizeUsd !== scanned.params.sizeUsd || eps !== scanned.params.eps);
  const incomplete = !!scanned && !progress && !scanned.complete && !!pools?.length && (rows?.length ?? 0) > 0;
  const now = Date.now();
  const pickView = (v: RankView) => { setView(v); setSeg(null); setOpen(new Set()); };
  const span = live ? readSpan(liveRows) : null;
  const pickSeg = (s: Segment | null) => { setSeg(s); setOpen(new Set()); };
  const toggleOpen = (k: string) => setOpen((o) => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const more = (k: string, n: number, what: string) => (
    <button type="button" className="link-btn" aria-expanded={open.has(k)} onClick={() => toggleOpen(k)}>
      {open.has(k) ? "Show fewer" : `Show ${n} more ${what}`}
    </button>
  );

  /** what the table shows: one segment of the bar, the grouped ranking, or a flat view */
  let table: ReactNode = null;
  if (base.length) {
    const flat = (xs: ScanRow[], note?: "stress" | "gap") => {
      const k = `flat:${seg ?? view}`;
      const shown = open.has(k) ? xs : xs.slice(0, FLAT);
      return <ScanTable sections={[{ key: k, rows: shown.map((r, i) => ({ r, rank: i + 1 })), foot: xs.length > FLAT ? more(k, xs.length - FLAT, `pool${xs.length - FLAT === 1 ? "" : "s"}`) : undefined }]}
        href={href} live={live} note={note} sizeUsd={sp.sizeUsd} tags={tags} empty={progress ? "Computing the first pool…" : "No pool in this view."} />;
    };
    if (phone && !fullRank) {
      // phone: the top rows of the current view first; the full ranking (bands, Q = 0, errors) one tap away
      const xs = seg ? segmentRows(base, seg) : view === "exposed" ? rankRows(base, "exposed") : rankRows(base, view);
      const label = seg ? "in this band" : VIEWS.find((v) => v.key === view)!.label.toLowerCase();
      const rest = base.length - Math.min(PHONE_TOP, xs.length);
      table = <ScanTable sections={[{
        key: "top", head: <><b>Top {Math.min(PHONE_TOP, xs.length)}</b> · {label}</>, rows: xs.slice(0, PHONE_TOP).map((r, i) => ({ r, rank: i + 1 })),
        foot: rest > 0 ? <button type="button" className="link-btn" onClick={() => setFullRank(true)}>Show the full ranking ({base.length} pools{!seg && view === "exposed" ? ", by band, with insufficient depth now" : ""})</button> : undefined,
      }]} href={href} live={live} note={!seg && view !== "exposed" ? view : undefined} sizeUsd={sp.sizeUsd} tags={tags} empty={progress ? "Computing the first pool…" : "No pool in this view."} />;
    }
    else if (seg) table = flat(segmentRows(base, seg));
    else if (view !== "exposed") table = flat(rankRows(base, view), view);
    else {
      const parts: TableSection[] = bandSections(rankRows(base, "exposed")).map(({ band, rows: rs }) => {
        const k = `band:${band}`;
        return {
          key: k,
          head: <><span className={`band-dot b-${band}`} aria-hidden /><b>Exit Quorum {bandName(band)}</b> · {BAND_HEAD[band]} · {rs.length} pool{rs.length === 1 ? "" : "s"}</>,
          rows: open.has(k) ? rs : rs.slice(0, PER_BAND),
          foot: rs.length > PER_BAND ? more(k, rs.length - PER_BAND, `with Exit Quorum ${bandName(band)}`) : undefined,
        };
      });
      const zero = dist.counts["0"];
      if (zero) parts.push({
        key: "band:0", rows: [],
        head: <><span className="band-dot b-0" aria-hidden /><b>Insufficient depth now</b> · Exit Quorum 0 · {zero} pool{zero === 1 ? "" : "s"} {BAND_HEAD["0"]}. Not ranked: no withdrawal is needed to break the sale <button type="button" className="link-btn" onClick={() => pickSeg("0")}>Show them</button></>,
      });
      const errs = base.filter((r) => r.error);
      if (errs.length) parts.push({ key: "errors", head: <><b>Not computed</b> · {errs.length} pool{errs.length === 1 ? "" : "s"}</>, rows: errs.map((r, i) => ({ r, rank: i + 1 })) });
      table = <ScanTable sections={parts} href={href} live={live} plainQ sizeUsd={sp.sizeUsd} tags={tags} empty={progress ? "Computing the first pool…" : "No pools computed."} />;
    }
  }

  const fragile = dist.counts["0"] + dist.counts["1"];
  const nPools = (n: number) => `${n} pool${n === 1 ? "" : "s"}`;
  // two different problems, named apart: the sale is already too big (Q 0), or one wallet's exit breaks it (Q 1)
  const headline = !dist.computed ? (live ? "Live scan" : "Every pool, by how few LP wallets can break the sale")
    : dist.counts["0"] && dist.counts["1"] ? `${nPools(dist.counts["0"])} can't take a ${sale} even with every LP present; ${dist.counts["1"]} more lose it to one wallet's withdrawal`
    : dist.counts["0"] ? `${nPools(dist.counts["0"])} can't take a ${sale} even with every LP present`
    : dist.counts["1"] ? `${nPools(dist.counts["1"])} lose a ${sale} to one wallet's withdrawal`
    : fragile ? `${fragile} of ${dist.computed} pool${dist.computed === 1 ? "" : "s"} can't take a ${sale}, or lose it to one wallet's withdrawal`
    : dist.computed === 1 ? `The computed pool takes a ${sale} and survives any single withdrawal`
    : `All ${dist.computed} pools take a ${sale} and survive any single withdrawal`;

  return (
    <div className="stack home">
      <section className="home-hero">
        <div className="hero-copy">
          <h1>Same headline liquidity. Very different exits.</h1>
          <p className="lead lead-plain">TailDrop shows how much of a token you can sell, and how that changes when liquidity providers withdraw.</p>
          <p className="lead lead-tech">
            <b>Exit Quorum</b> = how many LP wallets withdrawing would stop your sale. TailDrop proves it from every Meteora DLMM position on Solana,
            checks it against Meteora's own quote engine, and prices the cheapest fix. <a href="#/method">How it's computed</a>
          </p>
          <div className="cta-row">
            <FeaturedCta />
            <a className="link-pill ask-link" href="#/monitor" title="Ask the 191-pool panel in plain words, for example: pools where one wallet breaks a $2k sale">Ask in plain words</a>
          </div>
          {!phone && <DemoPools />}
        </div>
        <div className="hero-side">
          <HeroDiscovery />
        </div>
      </section>

      <section className="rank" aria-labelledby="rank-title">
        <div className="rank-head">
          <div>
            <h2 id="rank-title">{headline}</h2>
            <p className="rank-source">
              {live
                ? <><span className="src-tag live">Live</span>{scanned ? <>{fragile > 0 && <><b>{fragile} of {dist.computed}</b> in all · </>}Scan started {utcTime(scanned.at)}{span && span.n > 1 ? <> · a sequence of reads, one per pool, from {span.first.slice(11, 19)} to {span.last.slice(11, 19)} UTC</> : null} · {dist.computed} of {pools?.length ?? 0} CoinGecko-discovered pools (reserve {usd(min)}–{usd(max)}) computed from Solana{failedLive ? ` · ${failedLive} not computed` : ""}</> : <>CoinGecko discovers the cohort; each pool is then read from Solana</>}</>
                : panel ? <><span className="src-tag">Recorded</span>{fragile > 0 && <><b>{fragile} of {dist.computed}</b> in all · </>}A selected cohort, not all of Solana: {dist.computed} Meteora DLMM pools CoinGecko listed by 24 h volume (reserve $10K–$2M, majors left out), fixed when the collector started · cycle {utcTime(panel.cycle)}{reserve > 0 ? <> · {usd(reserve)} combined CoinGecko reserve</> : panel.reserveWithheld ? <> · <span title={panel.reserveWithheld}>CoinGecko reserves not shown after 24 h</span></> : null}</>
                : panel === null ? <>The latest collector cycle is not available; run a live scan instead.</>
                : <>Loading the latest collector cycle…</>}
            </p>
          </div>
          <div className="seg-switch" role="group" aria-label="Data source">
            <button type="button" aria-pressed={!live} onClick={() => setSource("recorded")} disabled={!panel}>Recorded <span className="count">{panel ? distribution(panelRows ?? []).computed : "…"}</span></button>
            <button type="button" aria-pressed={live} onClick={() => setSource("live")}>Live scan <span className="count">{rows ? `${liveRows.filter((r) => !r.error).length}${pools && liveRows.length < pools.length ? ` / ${pools.length}` : ""}` : "new"}</span></button>
          </div>
        </div>

        {dist.computed > 0 && (
          <>
            <QDistribution counts={dist.counts} active={seg} onPick={pickSeg} sale={sale} />
            {dis.breakable > 0 && (
              <p className="rank-stress">
                The usual largest-LP stress test: <b>{dis.decision} confirmed disagreement{dis.decision === 1 ? "" : "s"}</b> across {dis.breakable} breakable pool{dis.breakable === 1 ? "" : "s"}
                {dis.unresolved > 0 && <>; {dis.unresolved} unresolved beyond the stress test's search limit</>}
                {dis.missing > 0 && <>; {dis.missing} without a stress test</>}
                {dis.agree > 0 && <> ({dis.agree} agree)</>}.{" "}
                {view !== "stress" && <button type="button" className="link-btn" onClick={() => pickView("stress")}>See them</button>}
              </p>
            )}
          </>
        )}

        {live && (
          <div className="toolbar">
            <label className="field">Reserve from (USD)<input type="number" value={min} onChange={(e) => setMin(+e.target.value)} /></label>
            <label className="field">to<input type="number" value={max} onChange={(e) => setMax(+e.target.value)} /></label>
            <button className="ghost" onClick={discover} disabled={!!busy || !!progress}>Discover</button>
            <span className="sep" />
            <label className="field">Sale size (USD)<input type="number" value={sizeUsd} onChange={(e) => setSizeUsd(+e.target.value)} disabled={!!progress} /></label>
            <label className="field">Max discount<select value={eps} onChange={(e) => setEps(+e.target.value)} disabled={!!progress}>
              {[0.01, 0.02, 0.03, 0.05, 0.1, 0.2].map((x) => <option key={x} value={x}>{pct(x, 0)}</option>)}
            </select></label>
            <span className="grow" />
            {progress
              ? <button className="ghost" onClick={() => { stop.current = true; }}>Stop after this pool</button>
              : <>
                {incomplete && !changed && <button className="ghost" onClick={() => scan(true)}>Continue scan ({(pools?.length ?? 0) - liveRows.filter((r) => !r.error).length} left)</button>}
                <button onClick={() => scan(false)} disabled={!!busy || !pools?.length}>Scan {pools?.length ?? ""} pools</button>
              </>}
          </div>
        )}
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
        {live && changed && <div className="warn">These results are for {usd(scanned!.params.sizeUsd)} within {pct(scanned!.params.eps, 0)}. Press Scan to recompute at {usd(sizeUsd)} within {pct(eps, 0)}.</div>}
        {live && incomplete && !changed && <div className="warn">This scan stopped after {rows?.length} of {pools?.length} pools. The figures above count only the {dist.computed} computed pool{dist.computed === 1 ? "" : "s"}.</div>}
        {err && <div className="error">{err}</div>}

        {!(showTable || live || phone || seg !== null || view !== "exposed") ? (base.length > 0 && (
          <div className="explore-row">
            <button type="button" className="btn" onClick={() => setShowTable(true)}>Explore all {dist.computed} pools →</button>
            <span className="faint small">Ranked by how few LP wallets can stop the sale, with the usual stress test beside each.</span>
          </div>
        )) : <>
        {base.length > 0 && (
          <div className="rank-bar">
            <div className="pill-tabs" role="group" aria-label="Rank by">
              {VIEWS.filter((v) => v.key !== "gap" || reserve > 0).map((v) => {
                const n = v.key === "stress" ? dis.decision : null;
                return (
                  <button key={v.key} type="button" className={`pill-tab${!seg && view === v.key ? " active" : ""}`} aria-pressed={!seg && view === v.key} title={v.title} onClick={() => pickView(v.key)}>
                    {v.label}{n !== null && <span className="count">{n}</span>}
                  </button>
                );
              })}
            </div>
            {seg && <span className="rank-filter">Filtered to {seg === "0" ? "insufficient depth now (Exit Quorum 0)" : `Exit Quorum ${seg === "2-3" ? "2–3" : seg === "4-9" ? "4–9" : seg}`} <button type="button" className="link-btn" onClick={() => pickSeg(null)}>Clear</button></span>}
            <span className="grow" />
            {!live && <button type="button" className="ghost" onClick={() => setSource("live")}>Run a live scan</button>}
          </div>
        )}

        {table ? (
          <div className="table-card">
            <div className="table-wrap">{table}</div>
            <div className="table-foot">
              {taggedRows > 0 && (
                <p className="note asset-note">
                  <b>Tagged tokens</b> ({taggedRows}): <span className="asset-tag k-tokenized-stock">Tokenized stock</span> <span className="asset-tag k-bridged">From another chain</span> come from the coin's CoinGecko categories and home chain (a token CoinGecko does not list is tagged only when its own name says it is wrapped, which is unverified; each tag's tooltip gives its evidence).
                  Exit Quorum measures selling through this Solana pool. A coin from another chain can be moved back and sold there, and a tokenized stock may have other exits depending on its issuer's terms (no redemption right is implied); those exits are not modeled.
                </p>
              )}
              <p className="note">
                {seg === "10+" ? "Most withdrawals to break the sale first. " : seg === "0" ? "Largest reserve first. " : seg ? "Fewest withdrawals first, then the deepest pool. " : `${VIEWS.find((v) => v.key === view)!.title}. `}
                Click a row for LP wallets, HHI and the largest-LP stress test; open a pool to recompute it live. <b>Sellable now</b>: {DEFS.now} <b>After worst 1 withdrawal</b>: {DEFS.worst1} <b>Retained</b>: {DEFS.retained}
              </p>
            </div>
          </div>
        ) : live ? (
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
            {pools && pools.length > 0 && <div className="table-foot"><p className="note">Discovered via CoinGecko. Press Scan to compute each pool's Exit Quorum from Solana, one pool at a time.</p></div>}
          </div>
        ) : panel === undefined ? (
          <div className="table-card rank-loading" aria-busy="true"><span className="spinner" />Loading the latest collector cycle…</div>
        ) : null}
        </>}
        {live && liveRows.length > 0 && <RetainedChart rows={liveRows} sizeUsd={sp.sizeUsd} />}
      </section>

      {phone && <Fold phone title="Demo pools: recorded and live"><DemoPools /></Fold>}
      <Fold phone={phone} title="Discoveries: certificate-backed claims"><DiscoveriesSection /></Fold>
      <details className="home-fold">
        <summary>Market insights: one shareable fact per pool</summary>
        <TailFactsSection panel={panel ?? null} rows={rows} sizeUsd={liveSale.sizeUsd} eps={liveSale.eps} />
      </details>
      <details className="home-fold">
        <summary>A matched pair: same reserve, same depth, different exits</summary>
        <FeaturedPairs />
      </details>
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

/** The pool page's shareable URL: #/pool/<address>?tab=…&sizeUsd=…&eps=… (plus sell, ref, basis when not the default, recorded=1 for a recorded pool, and dx for an open discovery). */
function poolHash(address: string, p: { tab: PoolTab; sizeUsd: number; eps: number; sell?: string; ref: "pool" | "market"; basis: "all-in" | "impact"; recorded?: boolean; dx?: string | null; dxLatest?: boolean }) {
  const qs = new URLSearchParams();
  if (p.recorded) qs.set("recorded", "1");
  if (p.tab !== "overview") qs.set("tab", p.tab);
  qs.set("sizeUsd", String(p.sizeUsd));
  qs.set("eps", String(p.eps));
  if (p.sell) qs.set("sell", p.sell);
  if (p.ref === "market") qs.set("ref", "market");
  if (p.basis === "impact") qs.set("basis", "impact");
  if (p.dx && p.tab === "overview") { qs.set("dx", p.dx); if (p.dxLatest) qs.set("dxv", "latest"); }
  return `#/pool/${address}?${qs}`;
}


/** Above a recorded pool, in one line: which read it is, that nothing on it is live, and the way back to live; how to check it behind a toggle. */
function RecordedBanner({ m, address, liveHref }: { m: RecordedManifest | null; address: string; liveHref: string }) {
  return (
    <div className="recorded-banner" role="note">
      <div>
        <b>Recorded read{m ? <> of {m.name}</> : null}.</b>{" "}
        {m ? <>
          Read from Solana on {utcTime(m.read.fetchedAt)}, selling {usd(m.scenario.sizeUsd)} within {pct(m.scenario.eps, 0)}. Its numbers do not move with the market.
          {m.pool !== address && <> This pool is not the recorded one.</>}{" "}
          <details className="rb-more">
            <summary>How to check it</summary>
            Slot {m.read.slot.toLocaleString()}, with CoinGecko prices from the same minute. This page makes no Solana or CoinGecko call. The Exit Certificate behind it re-derives offline:{" "}
            <code>npx tsx scripts/verify-certificate.ts examples/{m.dir}/certificate.json</code>
          </details>
        </> : <>Loading which read was recorded…</>}
      </div>
      <a className="link-pill" href={liveHref}>Analyze live</a>
    </div>
  );
}
type Req = Record<string, string | number | undefined>;

function PoolView({ address, query }: { address: string; query: URLSearchParams }) {
  const tabParam = query.get("tab");
  const { tab, focus: linkFocus } = resolvePoolTab(tabParam);
  // an older link to a retired tab opens the section it became; kept until another tab is chosen
  const [focus, setFocus] = useState<PoolFocus | null>(linkFocus);
  useEffect(() => { if (linkFocus) setFocus(linkFocus); }, [linkFocus]);
  // a discovery link (#/discoveries/…) lands here with the discovery open: dx = its permanent id
  const qDx = query.get("dx"), qDxv = query.get("dxv");
  const [dx, setDx] = useState<string | null>(qDx);
  const [dxLatest, setDxLatest] = useState(qDxv === "latest");
  useEffect(() => { if (qDx) { setDx(qDx); setDxLatest(qDxv === "latest"); } }, [qDx, qDxv]);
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
  // venues of one sold mint: a list loaded for another mint (before a switch of side) is never shown
  const [venues, setVenues] = useState<{ mint: string; r: Awaited<ReturnType<typeof api.venues>> | null; err: string | null } | null>(null);
  const [ctx, setCtx] = useState<MarketContext | null>(null);
  const [ctxErr, setCtxErr] = useState<string | null>(null);
  const [marketOpened, setMarketOpened] = useState(tab === "market");
  const [arch, setArch] = useState<ArchState | null>(null);
  // evidence asked for a read the server no longer pins (409): say so and offer a fresh analysis
  const [expired, setExpired] = useState<string | null>(null);
  const [refreshN, setRefreshN] = useState(0);
  useEffect(() => {
    const on = (e: Event) => setExpired(String((e as CustomEvent).detail ?? "Snapshot expired"));
    window.addEventListener(SNAPSHOT_EXPIRED_EVENT, on);
    return () => window.removeEventListener(SNAPSHOT_EXPIRED_EVENT, on);
  }, []);
  // the tab modules load on demand (pool-chunks.ts): fetch them while the pool is read from Solana
  useEffect(preloadPoolChunks, []);
  const mainRef = useRef<HTMLDivElement>(null);
  // Recorded pool: the scenario is the one recorded (examples/<dir>/manifest.json) and cannot change here.
  const recorded = query.get("recorded") === "1";
  const [manifest, setManifest] = useState<RecordedManifest | null>(null);
  const [manifestErr, setManifestErr] = useState<string | null>(null);
  useEffect(() => {
    if (!recorded) { setManifest(null); setManifestErr(null); return; }
    let cancel = false;
    api.recordedManifest(address).then((m) => {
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
    setRoute(poolHash(address, { tab, sizeUsd, eps, sell, ref: reference, basis, recorded, dx, dxLatest }), "replace");
  }, [address, tab, sizeUsd, eps, sell, reference, basis, recorded, dx, dxLatest]);
  useEffect(() => { if (tab === "market") setMarketOpened(true); }, [tab]);

  const selectTab = (t: PoolTab) => {
    setFocus(null); setDx(null);
    setRoute(poolHash(address, { tab: t, sizeUsd, eps, sell, ref: reference, basis, recorded }), "push");
    // keep the tab bar in view when switching from far down a long tab
    const el = mainRef.current;
    const nav = document.querySelector<HTMLElement>(".site-nav")?.offsetHeight ?? 64;
    if (el) { const top = el.getBoundingClientRect().top + window.scrollY - nav - 8; if (window.scrollY > top) window.scrollTo({ top }); }
  };

  useEffect(() => {
    if (recorded && !manifest) { if (manifestErr) { setErr(manifestErr); setLoading(false); } return; }
    if (recorded && manifest && manifest.pool !== address) {
      setA(null); setLoading(false);
      setErr(`This pool is not recorded. Use "Analyze live" to compute it from Solana now.`);
      return;
    }
    let cancel = false;
    setLoading(true); setErr(null);
    const req: Req = { sizeUsd, eps, sell, ref: reference, basis: basis === "impact" ? "impact" : undefined };
    const t = setTimeout(() => {
      api.pool(address, { ...req, verify: verify ? 1 : undefined })
        .then((r) => { if (!cancel) { setA(r); setAReq({ ...req, sell: req.sell ?? r.tokens.sold.mint }); setExpired(null); } })
        .catch((e) => !cancel && setErr((e as Error).message))
        .finally(() => !cancel && setLoading(false));
    }, 250);
    return () => { cancel = true; clearTimeout(t); };
  }, [address, sizeUsd, eps, sell, reference, basis, verify, recorded, manifest, manifestErr, refreshN]);

  // Strengthen (architect): fetched once per analysis and shared by the Overview line and the Strengthen tab.
  // (only once `a` is this pool's: right after switching pools it still holds the previous one's sell mint)
  const archKey = a && aReq && a.pool === address ? JSON.stringify({ address, aReq, at: a.fetchedAt }) : null;
  useEffect(() => {
    if (!archKey || !aReq || a?.quorum === null) return;
    let cancel = false;
    setArch((prev) => ({ key: archKey, r: prev?.r ?? null, err: null, busy: true }));
    api.architect(address, { ...aReq, at: a?.fetchedAt, kMax: 5 })
      .then((r) => { if (!cancel) setArch({ key: archKey, r, err: null, busy: false }); })
      .catch((e) => { if (!cancel) setArch({ key: archKey, r: null, err: (e as Error).message, busy: false }); });
    return () => { cancel = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [archKey]);

  // Market & venues: CoinGecko requests (~3–8 s), made once that tab has been opened.
  useEffect(() => {
    const mint = a?.tokens.sold.mint;
    if (!marketOpened || !mint) return;
    let cancel = false;
    setVenues(null);
    api.venues(mint)
      .then((r) => { if (!cancel) setVenues({ mint, r, err: null }); })
      .catch((e) => { if (!cancel) setVenues({ mint, r: null, err: (e as Error).message }); });
    return () => { cancel = true; };
  }, [marketOpened, a?.tokens.sold.mint]);
  const sellMint = sell ?? a?.tokens.sold.mint;
  useEffect(() => {
    if (!marketOpened || !sellMint) return;
    let cancel = false;
    setCtx(null); setCtxErr(null);
    api.context(address, sellMint, a?.fetchedAt).then((r) => { if (!cancel) setCtx(r); }).catch((e) => { if (!cancel) setCtxErr((e as Error).message); });
    return () => { cancel = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marketOpened, address, sellMint, a?.fetchedAt]);

  /**
   * Research results for this pool, shown in the deeper tabs once wired (ResearchSlots.tsx):
   * independence = this pool's entry in reports/independence.json, routedExit = its entry in reports/routed-exit.json.
   */
  const research: { independence: ResearchEntry | null; routedExit: ResearchEntry | null } = { independence: null, routedExit: null };

  const toUsd = (x: number) => (a?.market.soldUsd ? x * a.market.soldUsd : null);
  const cg = a?.market.coingecko;
  const sym = a?.tokens.sold.symbol ?? "token";
  const qsym = a?.tokens.quote.symbol ?? "quote";
  const title = cg?.name ?? (a ? `${sym} / ${qsym}` : short(address, 6));
  // downloads carry this page's read (at), so the certificate and passport match what is on screen
  const dlq = { sizeUsd, eps, sell, ref: reference, basis: basis === "impact" ? "impact" : undefined, at: a?.fetchedAt };
  const certUrl = api.certificateUrl(address, dlq), passportUrl = api.passportUrl(address, dlq);
  const ready = !!(a && aReq && a.pool === address);
  const top = a?.controllers.top[0];
  const onScenario = recorded ? undefined : (s: number, e: number) => { setSizeUsd(s); setEps(e); };

  return (
    <div className="stack pool-page">
      <div className="crumbs"><a href="#/">Market scan</a><span aria-hidden>›</span><span className="here">{title}</span></div>
      {expired && !recorded && (
        <div className="expired-banner" role="alert">
          <span>{expired.replace(/\.?$/, ".")} The page's read is no longer kept on the server, so nothing new was generated from it.</span>
          <button className="btn" onClick={() => { setExpired(null); setRefreshN((n) => n + 1); }} disabled={loading}>Refresh analysis</button>
        </div>
      )}
      {recorded && <RecordedBanner m={manifest} address={address} liveHref={poolHash(address, { tab, sizeUsd, eps, sell, ref: reference, basis })} />}
      <div className="coin-layout">
        <aside className="coin-side">
          <div className="coin-title">
            <Avatar sym={a?.tokens.sold.symbol} lg />
            <h1>{title}</h1>
            <span className="pill">Meteora DLMM</span>
            {a && <span className="pill" title="The price step between neighbouring liquidity bins">bin step {a.pair.binStep} bps</span>}
            {a && aReq && !recorded && <a className="link-pill watch-link" href={addWatchHref({ pool: address, name: title, sell: aReq.sell as string | undefined, sizeUsd: Number(aReq.sizeUsd), eps: Number(aReq.eps), ref: String(aReq.ref ?? ""), basis: String(aReq.basis ?? "") })} title="Get told while the Exit Monitor is open if this sale stops surviving withdrawals">Watch this sale</a>}
          </div>
          {a && <Suspense fallback={null}><SnapshotMeta a={a} /></Suspense>}

          {/* below 1060 px only: the scenario form itself moves under the analysis */}
          <ScenarioBar sizeUsd={sizeUsd} eps={eps} sym={sell && a && sell === a.tokens.quote.mint ? qsym : sym} recorded={recorded} loading={loading}
            onApply={(x) => { setSizeUsd(x.sizeUsd); setEps(x.eps); }} />

          <fieldset className="side-card" disabled={recorded} title={recorded ? "This recorded read has a fixed scenario. Use Analyze live to change it." : undefined}>
            <h3>Your sale{recorded && <span className="faint"> · fixed in the recording</span>}</h3>
            {a && (
              <label className="field">Sell
                <select value={sellMint} onChange={(e) => setSell(e.target.value)}>
                  <option value={a.tokens.sold.mint}>{sym}</option>
                  <option value={a.tokens.quote.mint}>{qsym}</option>
                </select>
              </label>
            )}
            <SaleSizeField value={sizeUsd} onCommit={setSizeUsd} />
            <label className="field">
              <span className="slider-head"><span>Max average discount</span><span className="val">{pct(eps, 1)}</span></span>
              <input type="range" min={0.005} max={0.3} step={0.005} value={eps} onChange={(e) => setEps(+e.target.value)} />
            </label>
            <details className="advanced">
            <summary>Advanced</summary>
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
            </details>
            {loading && <span className="busy inline"><span className="spinner" />{recorded ? "Loading the recording…" : "Reading Solana…"}</span>}
          </fieldset>

          <dl className="kvlist">
            <div><dt>CoinGecko reserve</dt><dd>{usd(cg?.reserveUsd)}</dd></div>
            <div><dt>24h volume</dt><dd>{usd(cg?.volume24hUsd)}</dd></div>
            <div><dt>{sym} price</dt><dd>{a?.market.soldUsd ? usd(a.market.soldUsd, 6) : "—"}</dd></div>
            {a && (
              <div title={`Owner addresses that can withdraw liquidity: an ordinary wallet, or an off-curve address such as a vault. Not a claim about identity. Concentration (HHI): ${num(a.controllers.hhi)} of 10,000.`}>
                <dt>Liquidity providers (wallets)</dt>
                <dd>{a.controllers.count}{top && <small>largest holds {pct(top.share, 0)}</small>}</dd>
              </div>
            )}
          </dl>
        </aside>

        <div className="coin-main" ref={mainRef}>
          {ready && a && <Suspense fallback={null}><Verdict a={a} toUsd={toUsd} sizeUsd={Number(aReq?.sizeUsd ?? sizeUsd)} stale={loading} recorded={recorded} /></Suspense>}
          <PoolTabBar tabs={POOL_TABS} tab={tab} onSelect={selectTab} disabled={!a} split={POOL_TABS_SPLIT} splitLabel="Deeper analysis" />

          {err && <div className="error">{err}</div>}
          {!a && !err && <div className="loading-main"><div className="busy"><span className="spinner" />{recorded ? "Loading the recorded read…" : "Reading every position in this pool from Solana…"}</div></div>}

          {ready && a && aReq && (
            <div id="pool-tabpanel" role="tabpanel" aria-labelledby={`tab-${tab}`} key={tab}>
              <Suspense fallback={<div className="loading-main"><div className="busy"><span className="spinner" />Loading this tab…</div></div>}>
              {tab === "overview" && <OverviewTab a={a} toUsd={toUsd} sym={sym} arch={arch?.key === archKey ? arch : null} certUrl={certUrl} passportUrl={passportUrl} onTab={selectTab}
                recorded={recorded} address={address} focus={focus} dx={dx} dxLatest={dxLatest} loading={loading} onScenario={onScenario} />}

              {tab === "holders" && (
                <>
                  <HoldersTab a={a} toUsd={toUsd} sym={sym} qsym={qsym} />
                  <div id="anatomy" className="anchor-target"><AnatomyTab address={address} q={aReq} at={a.fetchedAt} recorded={recorded} /></div>
                  <FocusScroll target={focus === "anatomy" ? "anatomy" : null} />
                  <IndependenceSlot pool={address} data={research.independence} />
                </>
              )}

              {tab === "strengthen" && (
                <>
                  <StrengthenPanel a={a} arch={a.quorum === null ? null : arch?.key === archKey ? arch : null} sym={sym} address={address} q={aReq}
                    sizeUsd={sizeUsd} eps={eps} onScenario={(x) => { setSizeUsd(x.sizeUsd); setEps(x.eps); }} recorded={recorded} />
                  {a.quorum !== null && a.quorum >= 1 && <ProtectionPanel address={address} q={aReq} at={a.fetchedAt} qsym={qsym} />}
                  <LockSchedulePanel a={a} toUsd={toUsd} sym={sym} />
                </>
              )}

              {tab === "changes" && <ChangesPanel address={address} a={a} q={aReq} sym={sym} qsym={qsym} />}

              {tab === "market" && (
                <>
                  <section className="panel"><MarketRun a={a} sym={sym} /></section>
                  <MarketContextPanel ctx={ctx} err={ctxErr} sym={sym} />
                  {!(a.tokens.quote.mint in SETTLEMENT_MINTS) && <RoutePanel address={address} sell={sellMint} eps={eps} sizeUsd={sizeUsd} sym={sym} qsym={qsym} at={a.fetchedAt} reference={a.market.referenceUsed === "market" ? "market" : "pool"} basis={a.params.epsBasis === "impact" ? "impact" : "all-in"} />}
                  <RoutedExitSlot pool={address} data={research.routedExit} />
                  <TokenQuorumPanel mint={a.tokens.sold.mint} pool={address} eps={eps} sizeUsd={sizeUsd} sym={sym} />
                  {venues?.mint === a.tokens.sold.mint && venues.r
                    ? <Venues venues={venues.r} current={address} sym={sym} />
                    : <section className="panel"><h2>Where else {sym} trades</h2>{venues?.mint === a.tokens.sold.mint && venues.err
                      ? <div className="error">Venues unavailable: {venues.err}</div>
                      : <div className="busy" role="status"><span className="spinner" />Loading venues from CoinGecko…</div>}</section>}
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
              </Suspense>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Scroll a section into view once it has laid out (an older tab link that now opens a section). */
function FocusScroll({ target }: { target: string | null }) {
  useEffect(() => {
    if (!target) return;
    const t = setTimeout(() => document.getElementById(target)?.scrollIntoView({ behavior: "smooth", block: "start" }), 400);
    return () => clearTimeout(t);
  }, [target]);
  return null;
}

/**
 * Overview: why the answer is what it is (the chart, and the usual stress test's opposite answer when it
 * has one), what stands out about the pool, the cheapest fix and the proof, what the answer does not
 * tell you, then the advanced analysis behind expanders. The verdict itself sits above the tabs.
 */
function OverviewTab({ a, toUsd, sym, arch, certUrl, passportUrl, onTab, recorded, address, focus, dx, dxLatest, loading, onScenario }: {
  a: Analysis; toUsd: (x: number) => number | null; sym: string; arch: ArchState | null; certUrl: string; passportUrl: string; onTab: (t: PoolTab) => void;
  recorded: boolean; address: string; focus: PoolFocus | null; dx: string | null; dxLatest: boolean; loading: boolean; onScenario?: (sizeUsd: number, eps: number) => void;
}) {
  const swing = referenceSwing(a.referenceSensitivity);
  const fragile = a.robustness?.margin !== null && a.robustness?.margin !== undefined && a.robustness.margin < 0.05;
  return (
    <>
      <section className="panel overview ov-sec" aria-label="Why">
        <p className="ov-kicker">Why</p>
        <WhyChart a={a} toUsd={toUsd} sym={sym} />
      </section>

      <section className="panel ov-sec" aria-labelledby="ov-stands">
        <h2 id="ov-stands">What stands out about this pool</h2>
        <StandsOut a={a} arch={arch?.r ?? null} address={address} recorded={recorded} highlight={dx} latestVia={dxLatest} />
      </section>

      <section className="panel ov-sec overview-next" aria-labelledby="ov-fix">
        <h2 id="ov-fix">The cheapest fix, and the proof</h2>
        <StrengthenLine a={a} arch={arch} onOpen={() => onTab("strengthen")} />
        <VerificationBadges a={a} certUrl={certUrl} onOpen={() => onTab("verification")} />
        <Downloads certUrl={certUrl} passportUrl={passportUrl} />
      </section>

      <section className="panel ov-sec" aria-labelledby="ov-limits">
        <h2 id="ov-limits">What this doesn't tell you</h2>
        <Limits a={a} recorded={recorded} />
      </section>

      <section className="panel ov-sec adv" aria-labelledby="ov-adv">
        <h2 id="ov-adv">Advanced analysis</h2>
        <p className="sub">For readers who want the exact numbers, how firm the answer is, and how this pool compares with the rest of the market.</p>
        <AdvancedItem id="numbers" title="The numbers behind the answer" hint="The exact tipping point, every withdrawal count, the simpler stress tests, and your sale's proceeds after each withdrawal.">
          <NumbersBehind a={a} toUsd={toUsd} />
          <RobustCapacity a={a} toUsd={toUsd} />
          <WorstExecution a={a} toUsd={toUsd} qsym={a.tokens.quote.symbol ?? undefined} />
        </AdvancedItem>
        <AdvancedItem id="sensitivity" title="How firm is this answer" focus={focus === "sensitivity"}
          hint="The answer across sale sizes and tolerances, another reference price, a weighted count, and other ways of grouping wallets."
          flag={swing?.changes ? "the reference price changes it" : fragile ? "close to a threshold" : undefined}>
          <h3 className="adv-h">The answer for other sales{onScenario ? <span className="faint"> · click a cell to use it</span> : null}</h3>
          <div className="chart-frame">
            <QuorumMapPanel a={a} toUsd={toUsd} sym={sym} loading={loading} onSelect={onScenario} />
          </div>
          <h3 className="adv-h">The same sale, checked other ways</h3>
          {swing?.changes
            ? <><ReferenceSensitivity a={a} /><Robustness a={a} toUsd={toUsd} /></>
            : <><Robustness a={a} toUsd={toUsd} /><ReferenceSensitivity a={a} /></>}
        </AdvancedItem>
        <AdvancedItem id="ranking" title="How this pool ranks among the market" hint="Where it sits in the homepage's rankings of the latest collector cycle's pools, and why.">
          <PoolRanking a={a} address={address} />
        </AdvancedItem>
        <AdvancedItem id="terms" title="Terms used on this page" hint="Exit Quorum, coalition, tolerance, robust capacity, LP duality, HHI and the rest, in plain words.">
          <Glossary />
        </AdvancedItem>
        <h3 className="adv-h deeper-h">More analysis</h3>
        <DeeperGuide onTab={onTab} />
      </section>
    </>
  );
}

function VerificationBadges({ a, certUrl, onOpen }: { a: Analysis; certUrl: string; onOpen: () => void }) {
  const s = a.status;
  const complete = a.coverage.attributedFraction >= 0.95 && a.coverage.shareReconciliation.mismatchedBins === 0;
  const items: Array<[string, boolean | null, string]> = [
    ["Exact answer", s ? s.modelExact && !s.transferFeeCapBinds : null, "Model exact: the worst case is solved exactly for the pool's bin model, over every group of wallets"],
    ["Meteora's SDK agrees", s ? s.sdkVerified : null, "SDK verified: engine quotes re-checked with Meteora's own SDK, live and with the worst coalitions removed"],
    ["Tipping point confirmed", s?.decisiveConfirmed ?? null, "Decisive coalitions confirmed: the SDK fills the sale with the worst Q−1 wallets removed and fails it with the worst Q removed"],
    ["Liquidity traced", complete, `Liquidity attributed: ${pct(a.coverage.attributedFraction)} of this side's liquidity traced to positions and wallets`],
  ];
  return (
    <div className="ov-line">
      <span className="ov-label">Proof</span>
      <ul className="vbadges">
        {items.map(([label, ok, tip]) => <li key={label} className={ok ? "ok" : ok === false ? "no" : "na"} title={tip}><span aria-hidden>{ok ? "✓" : ok === false ? "✕" : "–"}</span><span className="sr-only">{ok ? "Passed: " : ok === false ? "Not passed: " : "Not run: "}</span> {label}</li>)}
        <li className="ok"><EvidenceLink href={certUrl} name="exit-certificate.json" title="Exit Certificate: re-derive every number offline">Certificate ↓</EvidenceLink></li>
      </ul>
      <button className="link-btn" onClick={onOpen}>Details →</button>
    </div>
  );
}

/**
 * A certificate or passport download for the page's read: fetched first, so an expired read (409)
 * raises the refresh prompt instead of saving the error as a file.
 */
function EvidenceLink({ href, name, className, title, children }: { href: string; name: string; className?: string; title?: string; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setErr(null), [href]);
  return (
    <>
      <a className={className} href={href} download title={title} aria-busy={busy || undefined} onClick={(e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true); setErr(null);
        // an expired read is announced to the page (refresh banner); other failures show here
        downloadEvidence(href, name).catch((x: ApiError) => { if (!x.expired) setErr(x.message); }).finally(() => setBusy(false));
      }}>{busy ? <><span className="spinner" /> {children}</> : children}</a>
      {err && <span className="error small evidence-err">{err}</span>}
    </>
  );
}

function Downloads({ certUrl, passportUrl, long }: { certUrl: string; passportUrl: string; long?: boolean }) {
  if (!long) {
    return (
      <div className="downloads">
        <EvidenceLink className="btn-ghost" href={certUrl} name="exit-certificate.json">Download Exit Certificate</EvidenceLink>
        <EvidenceLink className="btn-ghost" href={passportUrl} name="liquidity-passport.json">Download Liquidity Passport</EvidenceLink>
        <span className="faint small">Certificate: every input and result, re-derivable offline. Passport: a short summary for a listing or a risk memo.</span>
      </div>
    );
  }
  return (
    <>
      <p className="cert-link">
        <EvidenceLink className="btn-ghost" href={certUrl} name="exit-certificate.json">Download Exit Certificate</EvidenceLink>
        <span>One JSON file with the pool snapshot, the bin market, the depth curve, Q, a witness coalition and the Meteora SDK quotes. Re-derive it offline: <code>npx tsx scripts/verify-certificate.ts &lt;file&gt;</code></span>
      </p>
      <p className="cert-link">
        <EvidenceLink className="btn-ghost" href={passportUrl} name="liquidity-passport.json">Download Liquidity Passport</EvidenceLink>
        <span>The same numbers in a short versioned summary for a listing or a risk memo (<a href="https://github.com/stevef210/taildrop/blob/main/docs/PASSPORT.md" target="_blank" rel="noreferrer">format</a>): reported vs executable depth, depth after the worst exits, Exit Quorum, who controls the liquidity, the cost to strengthen it, and the certificate's digest.</span>
      </p>
    </>
  );
}

/** The snapshot's slot, as the header, the certificate and every other tab name it: the pair account's read. */
const snapshotSlot = (a: Analysis) => a.slots.pair ?? a.slots.binArrays;
const readSlotsTitle = (a: Analysis) => `Read slots: ${Object.entries(a.slots).filter(([, v]) => typeof v === "number").map(([k, v]) => `${k} ${(v as number).toLocaleString()}`).join(", ")}`;

/**
 * The scenario form's sale size. The typed text is kept as typed, and the page recomputes only for a usable
 * size (at least $1): clearing the field to type a new size no longer snaps it to $1 and starts a read.
 */
function SaleSizeField({ value, onCommit }: { value: number; onCommit: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  // follow a size set elsewhere (the URL, the map, the compact bar), not the echo of what was typed
  useEffect(() => { setText((t) => (parseSaleSize(t) === value ? t : String(value))); }, [value]);
  // (a size below $1 that came from a link is shown as it is, not flagged)
  const bad = parseSaleSize(text) === null && Number(text) !== value;
  return (
    <label className="field">Sale size (USD)
      <input type="number" inputMode="decimal" min={1} value={text} aria-invalid={bad || undefined}
        onChange={(e) => { setText(e.target.value); const v = parseSaleSize(e.target.value); if (v !== null && v !== value) onCommit(v); }}
        onBlur={() => { if (bad) setText(String(value)); }} />
      {bad && <small className="faint">At least $1. The analysis keeps {usd(value)} until then.</small>}
    </label>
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
          <tr><td>Snapshot slot</td><td className="r" title={readSlotsTitle(a)}>{snapshotSlot(a)?.toLocaleString() ?? "—"}</td></tr>
          <tr><td>Pool fee at active bin</td><td className="r">{pct(a.params.activeFee, 2)} <span className="faint">({a.market.referenceUsed === "market" ? "CoinGecko" : "pool"} reference)</span></td></tr>
          <tr><td>Bins on this side</td><td className="r">{a.binCount.toLocaleString()} <span className="faint">price levels a seller can hit</span></td></tr>
          <tr><td>Bin step</td><td className="r">{a.pair.binStep} bps</td></tr>
        </tbody></table>
      </div>
    </section>
  );
}

/* ---------------- Quote asset dependency: the route to settlement ---------------- */

/**
 * For a pool quoted in a token that is not SOL, USDC or USDT, the exit is two legs: this pool, then
 * the quote token's own markets. The seller splits the tolerance; withdrawals can hit either leg.
 * src/route.ts; the labels (bound, approximate, not evaluated) come from route-model.ts.
 */
function RoutePanel({ address, sell, eps, sizeUsd, sym, qsym, at, reference, basis }: { address: string; sell?: string; eps: number; sizeUsd: number; sym: string; qsym: string; at?: string; reference: "pool" | "market"; basis: "all-in" | "impact" }) {
  const [r, setR] = useState<RouteResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = `${address}|${sell}|${eps}|${sizeUsd}|${at}|${reference}|${basis}`;
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const run = () => {
    setBusy(true); setErr(null);
    api.route(address, { sell, eps, sizeUsd, at, ref: reference === "market" ? "market" : undefined, basis: basis === "impact" ? "impact" : undefined })
      .then((x) => { setR(x); setLoadedKey(key); }).catch((e) => setErr((e as Error).message)).finally(() => setBusy(false));
  };
  const u = (x: number | null | undefined) => (x === null || x === undefined || !r?.soldUsd ? null : x * r.soldUsd);
  const all = r?.scenarios?.allVenues, dl = r?.scenarios?.dlmm;
  const ks = r ? Array.from({ length: r.kMax + 1 }, (_, k) => k) : [];
  const verdicts = r && !r.settled ? routeVerdicts(r, qsym) : [];
  const sc = r?.scenario;
  return (
    <section className="panel route">
      <h2>Route to settlement</h2>
      <p className="sub">This pool pays {qsym}, not SOL, USDC or USDT. A seller who wants to settle must then sell the {qsym}, so the exit runs through two legs: this pool, then {qsym}'s own markets. The seller splits the {pct(eps, 0)} tolerance between the legs, here knowing how many withdrawals hit each leg (not which LPs); a seller who must fix the split in advance can get less. Withdrawals can hit either leg, and an LP in both legs hits both. Every other number on this page treats {qsym} as settled.</p>
      {!r || loadedKey !== key ? (
        <div className="tq-actions">
          <button className="btn" onClick={run} disabled={busy}>{busy ? <><span className="spinner" /> Reading {qsym} markets…</> : r ? "Recompute for current sale" : `Compute the route through ${qsym}`}</button>
          {!isRecordedMode() && <span className="faint small" role="status">{busy ? `This reads ${qsym}'s own pools from Solana and CoinGecko: it can take about a minute.` : "Reads several pools: it can take about a minute."}</span>}
          {err && <div className="error">{err}</div>}
        </div>
      ) : null}
      {r && !r.settled && all && dl && (
        <>
          <div className="stat-cards">
            {verdicts.map((v) => <div key={v.key} className={`stat-card route-${v.key}`}><div className="stat-label">{v.label}</div><div className="stat-value">{v.value}</div><div className="stat-sub">{v.sub}</div></div>)}
          </div>
          {sc && (
            <p className="faint small route-scenario">
              <b>Route scenario.</b> First leg (this pool): {sc.reference === "market" ? "CoinGecko market price" : "pool spot"} reference, {sc.epsBasis === "impact" ? "price impact only" : "all-in (impact + fees)"}, fees at this page's read ({new Date(sc.evaluatedAtSec * 1000).toISOString().replace("T", " ").slice(0, 19)} UTC), as on every other tab.
              {!sc.matchesPage && <> This route is its own scenario: {sc.differences.join("; ")}.</>}
            </p>
          )}
          <div className="table-card" style={{ marginTop: 14 }}>
            <div className="table-wrap">
              <table className="vtable">
                <thead><tr><th>Depth after</th><th className="r">{qsym} treated as settled</th><th className="r" title="Second leg on Meteora DLMM pools only, exact from chain: a conditional lower bound on depth">DLMM only (bound)</th><th className="r" title="Second leg on every modeled venue, other AMMs approximated as constant product: approximate, not a bound">All venues (approx.)</th><th className="r" title="DLMM-only route: the worst split of the withdrawals between this pool and the quote token's markets">Exits split</th><th className="r" title="DLMM-only route: the seller's best split of the tolerance, this pool + the quote token's markets">Tolerance split</th><th>Binds</th></tr></thead>
                <tbody>
                  {ks.map((k) => {
                    const s = dl.steps[k];
                    return (
                      <tr key={k}>
                        <td><b>{k === 0 ? "no withdrawals" : `worst ${k} exit${k === 1 ? "" : "s"}`}</b></td>
                        <td className="r">{usd(u(r.direct.worstDepth[k]))}</td>
                        <td className="r"><b>{usd(u(dl.depth[k]))}</b></td>
                        <td className="r">{usd(u(all.depth[k]))}</td>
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
      <h2>Market run <span className="faint" style={{ fontSize: 14, fontWeight: 500 }}>hypothetical stress</span></h2>
      <p className="sub">What if holders sold while LPs withdraw? Not a forecast. Share of {cap ? "circulating" : "total (FDV)"} {sym} supply ({usd(basisUsd)} {cap ? "market cap" : "FDV"} on CoinGecko) that can be sold within {pct(a.params.eps, 1)} in this pool:</p>
      <ol className="robust-cap-list">
        {ks.map((x) => <li key={x}><span>{x === 0 ? "no exit" : `after worst ${x}`}</span><b>{pct(Rk(x) / supply, 3)}</b></li>)}
      </ol>
      <div className="run-controls">
        <label title="A hypothetical stress, not expected selling">Hypothetical supply offered <input type="range" min={-3} max={-1} step={0.05} value={Math.log10(f)} onChange={(e) => setF(10 ** Number(e.target.value))} /> <b>{pct(f, 2)}</b> ({usd(demand * a.market.soldUsd)})</label>
        <label>LPs withdrawing <select value={k} onChange={(e) => setK(Number(e.target.value))}>{ks.map((x) => <option key={x} value={x}>{x}</option>)}</select></label>
        <span className={`qbadge ${covered >= 1 ? "good" : covered >= 0.5 ? "warning" : "critical"}`}><span className="ico" aria-hidden>{covered >= 1 ? "✓" : "!"}</span> {pct(covered, 0)} of that run fits within {pct(a.params.eps, 1)}</span>
      </div>
      <p className="faint">A hypothetical stress: {pct(f, 2)} of supply offered at once is a what-if, not expected or forecast selling. This pool only; other venues are in the token view. Excess demand is not unsellable, it just clears more than {pct(a.params.eps, 1)} below the reference.</p>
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
      {ctx?.retention && <p className="faint">CoinGecko's token record, holders, tickers and pool balances in this recording are over 24 h old and are not shown (CoinGecko API Terms 6.1.1). Trade flow and volatility computed from its trades and OHLCV stay. Analyze the pool live for current values.</p>}
      {!ctx && !err && <div className="busy"><span className="spinner" />Loading CoinGecko market context…</div>}
      {ctx && (
        <>
          <div className="stat-cards">
            <div className="stat-card" title="Holdings are not necessarily for sale; vaults and custodians may be misclassified as holders; holders may use other venues. This is not a forecast of selling.">
              <div className="stat-label">Holder value / executable depth</div>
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
                            <td className="r"><span className={`qbadge ${over ? "critical" : "neutral"}`} title={over ? "This holding alone exceeds the whole exit depth" : "Below the exit depth: holdings are not a forecast of selling, so this is not a safety signal"}>{over && <span className="ico" aria-hidden>!</span>}{over ? " " : ""}{x === null ? "—" : `${num(x, 3)}×`}</span></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <div className="table-foot"><p className="note">
                    {pressure.holdersAboveDepth ?? "—"} of {pressure.top.length} each exceed the whole exit depth ({usd(pressure.depthUsd)} within 5%); {pressure.holdersAboveWorst1 ?? "—"} exceed it after the worst single LP exit ({usd(pressure.worst1Usd)}). LP vaults are excluded. Holdings are not necessarily for sale; vaults and custodians may be misclassified as holders; holders may use other venues. This is not a forecast of selling.
                  </p></div>
                </div>
              ) : <p className="muted">Top holders <Unavailable s={ctx.pressure} />.</p>}
            </div>

            <div>
              <h3 style={{ marginTop: 0 }}>Cross-checks</h3>
              <div className="table-card">
                <table className="kvtable"><tbody>
                  <tr><td>Base reserve — CoinGecko (indexed) vs chain</td><td className="r">{comp ? `${num(comp.coingecko.base)} vs ${num(comp.chain.base)} (${comp.relDiff.base === null ? "—" : `${comp.relDiff.base >= 0 ? "+" : ""}${pct(comp.relDiff.base, 2)}`})` : <Unavailable s={ctx.composition} />}</td>
                    <td className={comp && Math.abs(comp.relDiff.base ?? 0) < 0.05 ? "ok" : "bad"}>{comp ? (Math.abs(comp.relDiff.base ?? 0) < 0.05 ? "✓" : "⚠") : ""}</td></tr>
                  <tr><td>Quote reserve — CoinGecko (indexed) vs chain</td><td className="r">{comp ? `${num(comp.coingecko.quote)} vs ${num(comp.chain.quote)} (${comp.relDiff.quote === null ? "—" : `${comp.relDiff.quote >= 0 ? "+" : ""}${pct(comp.relDiff.quote, 2)}`})` : <Unavailable s={ctx.composition} />}</td>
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
                {comp && (Math.abs(comp.relDiff.base ?? 0) >= 0.05 || Math.abs(comp.relDiff.quote ?? 0) >= 0.05) && (
                  <div className="table-foot"><p className="note">Indexed reserve differs from the on-chain reserve; execution uses on-chain state.</p></div>
                )}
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
        <dd>{range}{r.margin !== null && <small className={fragile ? "warn-text" : undefined}>{fragile ? "⚠ " : ""}{articleFor(pct(r.margin, 1)) === "an" ? "An" : "A"} {pct(r.margin, 1)} change in the sale size reaches the nearest quorum boundary, holding the model fixed.</small>}</dd>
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

/** Same sale quantity and ε; only the reference price moves. Liquidity and ownership are unchanged. */
function ReferenceSensitivity({ a }: { a: Analysis }) {
  const rows = a.referenceSensitivity;
  if (!rows || rows.length < 2) return null;
  const used = rows.find((r) => r.label === "used");
  const swing = referenceSwing(rows);
  return (
    <div className={`robust-cap ref-sens${swing?.changes ? " lead" : ""}`} title="Exit Quorum for the same token quantity and tolerance if the reference price were different. Liquidity, ownership and bins are identical in every column: only the price the sale is judged against moves.">
      {swing?.changes && (
        <div className="ref-sens-alert">
          <div className="label">The reference price changes the conclusion</div>
          <p>Q is <b>{quorumText(swing.high.quorum)}</b> at {refShiftText(swing.high)} and <b>{quorumText(swing.low.quorum)}</b> at {refShiftText(swing.low)}, with the same token quantity, tolerance, liquidity and ownership: only the price the sale is judged against moves. Read Q = {quorumText(swing.used.quorum)} as one point in that range.</p>
        </div>
      )}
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
      <div className="label">Largest sale that survives any k modeled wallet withdrawals (within {pct(a.params.eps, 1)})</div>
      <ol>
        {ks.map((k) => {
          const v = a.worstDepth[k];
          const hit = a.params.size !== null && v < a.params.size;
          return <li key={k} className={hit ? "hit" : undefined}><span>{k === 0 ? "none" : `${k} withdrawal${k === 1 ? "" : "s"}`}</span><b>{usd(toUsd(v))}</b>{hit && <span>below your sale</span>}</li>;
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
      {programOwned && <span className="tag" title="Off-curve address: it has no private key, so it cannot sign as an ordinary wallet. Which program, if any, can authorize its withdrawals is not checked; it may be a vault or strategy acting for many depositors.">off-curve</span>}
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
    ["Snapshot consistency", `reads within ${c.slotSpread} slot${c.slotSpread === 1 ? "" : "s"}`, c.slotSpread < 50],
    ["Swap order = price order", c.traversalViolations === undefined ? "—" : c.traversalViolations === 0 ? "net price never rises along the swap path, so the optimal fill is the sequential fill" : `${c.traversalViolations} bins break price order: depth is an optimistic bound`, !c.traversalViolations],
    ["Token-2022 transfer fee", c.transferFee ? "present — modeled in prices (cap ignored, conservative)" : c.token2022 ? "Token-2022, no transfer fee" : "none", !c.transferFee],
    ["Pool vs CoinGecko price", a.market.poolVsMarket === null ? "—" : `${a.market.poolVsMarket >= 0 ? "+" : ""}${pct(a.market.poolVsMarket, 2)}`, a.market.poolVsMarket === null || Math.abs(a.market.poolVsMarket) < 0.02],
  ];
  return (
    <section className="panel">
      <h2>Data coverage</h2>
      <p className="sub" title={readSlotsTitle(a)}>Every result is scoped to what was actually read and reconciled in the snapshot at slot {snapshotSlot(a)?.toLocaleString() ?? "—"} (every account within {c.slotSpread} slot{c.slotSpread === 1 ? "" : "s"} of it).</p>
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
  return <tr><td>{label}</td><td className="r">{num(c.amountIn)}</td><td className="r">{num(c.sdkOut)}</td><td className="r">{num(c.engineOut)}</td><td className="r" title={c.resolvable === false ? `dust-sized: integer-rounding allowance ${c.allowance?.toExponential(1)}` : c.note}>{c.relError === null || (c.note && c.engineOut === null) ? (c.note ? shortNote(c.note) : "—") : c.relError.toExponential(1)}{c.resolvable === false && <small className="faint"> dust{c.withinTolerance ? ", within rounding" : ""}</small>}{(c.verdict === "disagree" || c.verdict === "error") && <small className="faint"> ✕ not verified</small>}</td></tr>;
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
      <h2>{t && loadedKey === key ? <>Quorum across modeled venues — {pct(t.coverage.reserveShare.dlmmExact + t.coverage.reserveShare.cpmmApprox, 0)} of indexed reserve represented</> : "Quorum across modeled venues"}</h2>
      <p className="sub">A seller can split the sale across the pools {sym} trades in. This merges the modeled pools' price levels in USD at CoinGecko prices and counts an LP present in several Meteora pools once. Depth after exits assumes the seller re-routes after seeing which LPs left; a split fixed in advance can get less. Proceeds in a non-stable quote token are marked at its CoinGecko price, not liquidated, and pools outside the model (see the coverage line) are left out, so this is a set of scenarios, not an exhaustive bound.</p>
      {!t || loadedKey !== key ? (
        <div className="tq-actions">
          <button className="btn" onClick={run} disabled={busy}>{busy ? <><span className="spinner" /> Reading pools…</> : t ? "Recompute for current sale" : "Compute token-level quorum"}</button>
          {!isRecordedMode() && <span className="faint small" role="status">{busy ? "Reading each modeled pool from Solana: this can take up to a minute." : "Reads several pools: it can take up to a minute."}</span>}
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
          <p className="faint">Reserves modeled: {pct(t.coverage.reserveShare.dlmmExact)} exact (Meteora DLMM), {pct(t.coverage.reserveShare.cpmmApprox)} approximated, {pct(t.coverage.reserveShare.excluded)} excluded (launchpad curves, proprietary AMMs, smaller DLMM pools). Reserve coverage is not depth coverage: a venue's share of the indexed reserve says nothing about how much of it can be sold within the tolerance. Reference: CoinGecko price {usd(t.refUsd)}. Other venues' LPs are not read: the two all-venue rows are sensitivity scenarios (no one can leave, or each venue is one controller), not bounds. Constant-product approximations whose balance ratio is off the market price (concentrated-liquidity pools) are excluded; the others can still be materially off.</p>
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
  // the share comes from each venue's reserve share, which stays when CoinGecko's reserves are withheld (over 24 h old)
  const modeledShare = venues.pools.filter((p) => p.supported).reduce((s, p) => s + (p.reserveShare ?? 0), 0);
  return (
    <section className="panel">
      <h2>Where else {sym} trades</h2>
      <p className="sub">CoinGecko indexes {venues.pools.length} pools{venues.totalReserveUsd != null ? <> with {usd(venues.totalReserveUsd)} total reserves</> : <span title={venues.retention}> (reserve figures not shown after 24 h)</span>}. {pct(modeledShare)} sits in Meteora DLMM pools this engine models exactly{venues.pools.some((p) => p.dex.startsWith("meteora") && p.supportedBy !== "program") ? " (where the pool's program could not be read, by CoinGecko's dex label)" : " (decided by each pool's owner program, not CoinGecko's dex label, which also covers other Meteora pools)"}; the token-level view above approximates the other AMMs.</p>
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
  ["m-summary", "Summary"], ["m-question", "The question"], ["m-model", "Market model"], ["m-exact", "Exact computation"], ["m-stress", "Why not TVL, HHI or the usual stress test"], ["m-greedy", "Heuristics vs exact"], ["m-prior", "Related work"],
  ["m-reads", "Live and recorded reads"], ["m-pool", "The pool page"], ["m-verify", "Verification"], ["m-strengthen", "Strengthen"],
  ["m-changes", "What changed"], ["m-home", "Homepage ranking"], ["m-facts", "TailFacts"], ["m-discoveries", "Discoveries"], ["m-data", "CoinGecko and Solana"], ["m-limits", "What this does not claim"],
];

/**
 * One line from /api/status: the test results in this deployment's release manifest, only when the
 * manifest was produced for the running commit (the server checks; otherwise its note says why).
 */
function BuildTests() {
  const [m, setM] = useState<Awaited<ReturnType<typeof api.status>>["releaseManifest"]>(undefined);
  useEffect(() => { api.status().then((s) => setM(s.releaseManifest ?? null)).catch(() => setM(null)); }, []);
  if (!m) return null;
  return <p className="muted">{m.check.state === "current" ? `${m.check.note}.` : `Test results: ${m.check.note}.`} Built {m.builtAt.slice(0, 10)}; details in <a href="/api/status">/api/status</a>.</p>;
}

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
          <p className="lead">The fewest liquidity-provider wallets whose withdrawal stops your sale. Computed exactly from every Meteora DLMM position on Solana, then checked against Meteora's own quote engine.</p>

          <section className="method-summary" aria-labelledby="m-summary">
            <h2 id="m-summary">Summary</h2>
            <dl>
              <div><dt>Question</dt><dd>Selling <i>q</i> tokens into one pool within an average discount ε: what is the fewest LP wallets whose withdrawal makes the sale impossible? That is the Exit Quorum Q. <a href="#/method" onClick={(e) => { e.preventDefault(); scrollToId("m-question"); }}>More</a></dd></div>
              <div><dt>Market model</dt><dd>Each Meteora DLMM bin is a fixed-price venue, fees included, its capacity split among the wallets that can withdraw it. Read from every position on Solana; one static snapshot. <a href="#/method" onClick={(e) => { e.preventDefault(); scrollToId("m-model"); }}>More</a></dd></div>
              <div><dt>Result</dt><dd>The exact worst-case depth after k withdrawals, for every k, by LP duality, and Q from it. The same dual gives worst-case proceeds, every sale size and tolerance from one precomputation, and the inverse: the least locked liquidity that makes the sale survive. <a href="#/method" onClick={(e) => { e.preventDefault(); scrollToId("m-exact"); }}>More</a></dd></div>
              <div><dt>Evidence</dt><dd>Meteora's SDK re-quotes the sale, also with the worst wallets removed. An Exit Certificate names a witness set and proves no smaller set suffices; it re-derives offline. Heuristics are shown on the same snapshots: the largest-LP test is often wrong; price-aware rankings and greedy usually find the exact Q, but cannot certify it. <a href="#/method" onClick={(e) => { e.preventDefault(); scrollToId("m-verify"); }}>Verification</a> · <a href="#/method" onClick={(e) => { e.preventDefault(); scrollToId("m-greedy"); }}>Heuristics</a></dd></div>
              <div><dt>Limitations</dt><dd>Addresses, not identities. No probability of withdrawal. One snapshot, one pool exact; other venues approximate. <a href="#/method" onClick={(e) => { e.preventDefault(); scrollToId("m-limits"); }}>More</a></dd></div>
            </dl>
          </section>

          <h2 id="m-question">The question</h2>
          <p>You want to sell <i>q</i> tokens into one pool and accept at most an average discount <i>ε</i> to a reference price <i>P</i>. The Exit Quorum is the smallest number of liquidity controllers, counted per address, whose withdrawal makes that sale impossible:</p>
          <pre>Q(q, ε) = min {"{"} |S| : E_ε(S) &lt; q {"}"}</pre>
          <p>where <i>E_ε(S)</i> is the largest quantity sellable at an average net price of at least τ = P·(1 − ε) after the controllers in <i>S</i> withdraw. Q = 0 means the sale already fails with every LP present; ∞ means no set of withdrawals can stop it.</p>
          <ul>
            <li><b>Sale size.</b> Entered in USD and converted to tokens at the CoinGecko price.</li>
            <li><b>Reference price.</b> The pool's active bin by default; the pool page can switch to the CoinGecko market price.</li>
            <li><b>Discount.</b> All-in by default: pool fees and Token-2022 transfer fees count toward ε. "Price impact only" leaves fees out.</li>
            <li><b>Controllers.</b> Addresses, not proven identities: one entity with several wallets counts as several.</li>
          </ul>

          <MethodDiagram />
          <h2 id="m-model">Market model</h2>
          <p>Each Meteora DLMM bin is a fixed-price venue. Selling into bin <i>j</i> pays the net price <i>p_j</i> = price·(1 − fee_j), where fee_j is the protocol's base fee plus the variable fee the swap would charge in that bin. The volatility accumulator depends only on the bin's distance from the reference index, so each bin's fee is a constant of the snapshot.</p>
          <p>Each bin's capacity is split among controllers by their position liquidity shares, with the same pro-rata rule the program applies on withdrawal, plus resting limit orders. Positions locked past the read count as liquidity that cannot leave. Every bin's liquidity supply must equal the sum of its position shares; the snapshot is re-read until it does, and the slots of each read are reported.</p>

          <h2 id="m-exact">Exact computation without enumerating coalitions</h2>
          <p>By LP duality, <code>E(S) = min_λ≥0 Σ_j c_j(S)·max(0, 1 + λ(p_j − τ))</code>. The two minimizations commute, and for a fixed λ the worst k-coalition simply removes the k controllers with the largest weighted contributions. Between breakpoints the objective is concave, so evaluating λ ∈ {"{"}0{"}"} ∪ {"{"}1/(τ − p_j){"}"} is enough. One pass gives the worst-case depth R<sub>k</sub> for every withdrawal budget k = 0…n, and Q is the first k with R<sub>k</sub> &lt; q.</p>
          <p>Two implementations of that one minimization:</p>
          <ul>
            <li><b>dualCurve</b> also returns the worst coalition for each k. It gives the headline Q, the witness wallets and the certificate. Cost O(L·(nnz + n log n)).</li>
            <li><b>dualDepth</b> returns R<sub>k</sub> only, in O(nnz + L·n log n). It is used where many thresholds are needed: the sensitivity grids, the lock schedule, the token and route views, and the checks on Strengthen's cost curve. It agrees with dualCurve to float rounding (about 10⁻¹⁵).</li>
          </ul>
          <p>Both match exhaustive enumeration on 1,000 randomized markets in the test suite.</p>

          <h2 id="m-stress">Why it isn't TVL, HHI or the usual stress test</h2>
          <p>Two markets can share total liquidity, every LP's value, the aggregate price curve and HHI, yet have different exit quorums. Resilience lives in the <i>joint</i> distribution of who owns which price bins.</p>
          <div className="callout"><p>Exit Quorum is a property of <b>who owns which price bins</b>, not of how much liquidity there is.</p></div>
          <p>The usual stress test removes the LPs with the most sell-side liquidity (each LP's capacity on the side the sale consumes, at bin prices), one at a time. That is one possible coalition, so it can never report less depth than the exact worst case. It reports more whenever the wallet that matters for <i>this</i> sale sits near the price without being the largest overall.</p>
          <p><b>Counted strictly.</b> The stress test "gets the decision wrong" only when it says the sale survives more withdrawals than the exact worst case allows, in a pool that some withdrawals can break (Q ≥ 1 and finite). When it found no break within the withdrawals it tried (up to 10 in the collector panel), that counts as wrong only if Q is within that range. On the collector cycle of 3 Dec 2026, 19:30 UTC ($2,000 within 5 %, 191 pools), that is 40 of 142 pools.</p>

          <h2 id="m-greedy">Greedy and price-aware rankings against the exact worst case</h2>
          <p>Another method sits between the two: <b>greedy removal</b>, which at each step removes the wallet whose exit lowers depth most. On the collector panel it is usually right. In the study's latest cycle with full curves (4 Dec 2026, 20:30 UTC), it matched the exact Exit Quorum in all 116 pools with Q from 1 to 10 at $2,000 within 5 %. Over the 31 cycles with full curves, it matched in more than 99.4 % of snapshots in every size and tolerance tested. It differed in 38 snapshots, and every time it overstated Q. Its depth after Q exits was up to 579 % above the exact worst case (<code>reports/panel-study.md</code> and <code>.json</code>). On the four recorded pools it finds the same Q. On wNEAR/USDC its depth curve runs up to 8.7 % above the exact one.</p>
          <p><b>Price-aware rankings.</b> The largest-LP test ranks wallets by aggregate inventory, wherever it sits in price. Two simple rankings look at price instead, ranking once: by tokens held in bins within the tolerance (<b>in-band capacity</b>), and by the depth each wallet's exit alone removes (<b>solo impact</b>). On the KLED/SOL recording ($2,000 within 5 %), after 8 withdrawals the largest-LP test leaves $4,059.53 (its Q is 19); both price-aware rankings leave $1,821.93, the same as the exact worst case (Q 8). On all four recordings they find the exact Q, and every discovery's counterfactual shows them. On the 40-pool audit cohort of Dec 2 the in-band ranking gave a different Q in 45 of 236 cases.</p>
          <p>So the claim is narrow. The largest-LP stress test, which ranks by aggregate inventory, is often wrong: it misses execution-critical positions. Simple price-aware heuristics usually agree with the exact Q. On the panel's 120 pools with Q from 1 to 10 at $2,000 within 5 %, greedy found the exact Q in 120, in-band capacity in 119 and solo impact in 116; the largest-LP test in 76 (<code>reports/panel-study.md</code>). TailDrop does not claim that only the exact computation finds Q or the worst set. What only the exact engine gives is certification:</p>
          <ul>
            <li><b>A proven minimum.</b> No heuristic says whether a worse set exists. Greedy has no guarantee. In a three-bin market its unambiguous first step leads to a pair whose removal leaves 6 where the worst pair leaves 5, so a sale of 5.5 gets greedy Q = 3 and exact Q = 2 (<code>tests/engine.test.ts</code>, "greedy has no guarantee").</li>
            <li><b>A witness anyone can re-check.</b> The certificate names Q wallets whose removal stops the sale, and proves that no Q − 1 wallets can. The offline verifier re-derives both.</li>
            <li><b>Every sale size and tolerance from one precomputation.</b> The exact curve comes from a dual that does not depend on the tolerance (<code>src/engine/envelope.ts</code>). Greedy's path changes with the tolerance, so it has to be rerun for each one.</li>
            <li><b>Worst-case proceeds</b> for the sale itself, not only depth.</li>
            <li><b>The structure of failure.</b> The Exit anatomy tab counts the failing coalitions of each size, names the wallets every failure needs, and gives the minimum number of the largest-LP test's wallets that must be swapped before it finds a failure. A heuristic names one set and says nothing about the others.</li>
            <li><b>The inverse question.</b> Strengthen's least-cost reinforcement is a linear program over the same dual, and protection is optimized over the exact failure conditions. A heuristic gives nothing to build either on.</li>
          </ul>

          <h2 id="m-prior">Related work</h2>
          <p>The closest prior work is Liu, Jiang, Huang, Fan, Ren and Cai, <i>Structure Over Scale: Diagnosing Liquidity Fragility in Concentrated-Liquidity AMMs</i> (ACM Web Conference 2026). On 4,454 pool-days of PancakeSwap V3, they find that the largest LP's share of active liquidity and the presence of buffer liquidity 5–30 % from the price predict crashes, while TVL does not. TailDrop shares their premise: structure, not scale. It takes that premise from a pool statistic to a specific trade. For your sale and tolerance, which withdrawals break it? It answers exactly and with a certificate, over every set of wallets rather than the largest one. Simple trade-aware heuristics (in-band capacity, solo impact, greedy) often reach the same answer; what TailDrop adds is the guarantee, a witness anyone can re-check, an envelope reusable across sale sizes and tolerances, worst-case proceeds and the inverse design. In risk-management terms, that is a <b>reverse stress test</b>: start from the failure (the sale no longer fits) and find the smallest scenario that causes it.</p>
          <p>The exact step is not new mathematics. For a fixed dual point, the worst budget-k adversary removes the k largest contributions. That is the budgeted-uncertainty argument of Bertsimas and Sim, <i>The Price of Robustness</i> (Operations Research, 2004). TailDrop applies it to Meteora DLMM bins and wallets, adds the tolerance-free envelope and the inverse (Strengthen), and checks the result against Meteora's own SDK.</p>

          <h2 id="m-reads">Live and recorded reads</h2>
          <p>Every pool page carries a badge saying which kind of read it shows.</p>
          <ul>
            <li><span className="mode-badge live sm">Live</span> Every position is read from Solana when you open the page, with CoinGecko prices from the same minute.</li>
            <li><span className="mode-badge recorded sm">Recorded</span> One read committed to the repository, served from disk with no Solana or CoinGecko call. It opens instantly, its numbers never move, and its scenario is fixed at $2,000 within 5 %. Four pools are recorded: BTC/SOL ("BTC" is the Solana token C5xph2…pump, not Bitcoin), KLED/SOL, OPENAI/USDC and wNEAR/USDC. Each has a Live link next to it.</li>
          </ul>
          <p><b>One read per page.</b> A live pool page pins its snapshot. The pool answer carries the time of its read, and the other tabs (Strengthen, What changed, the market context and route, the downloads) ask the server for that same read, which it keeps for 15 minutes after its last use. Strengthen and What changed show the slot and UTC time of the read they used, and say so if the server no longer had the page's read and used a newer one.</p>
          <p>The homepage has the same choice. <b>Recorded</b> shows one collector cycle: about 190 Meteora DLMM pools, read from Solana by a collector that runs every 30 minutes. <b>Live scan</b> lets CoinGecko discover a cohort by reserve range, then reads each pool from Solana, one at a time.</p>

          <h2 id="m-pool">The pool page</h2>
          <ul>
            <li><b>Overview.</b> Q, the depth left after the worst k withdrawals next to the usual stress test, the largest sale that survives any k exits (R<sub>k</sub>), and the pool's TailFacts.</li>
            <li><b>Sensitivity.</b> Q across sale sizes and tolerances, and how firm it is: another reference price, a weighted count (the least quote liquidity whose removal stops the sale), greedy search, and other ways of grouping positions into owners.</li>
            <li><b>Who holds the exit.</b> The worst coalition for each budget k (each solved on its own, so the worst k-set need not contain the worst (k−1)-set), and each wallet's own exit next to its share of the inventory.</li>
            <li><b>Strengthen.</b> The least protected liquidity that makes the sale survive k withdrawals, and when locks expire.</li>
            <li><b>What changed.</b> The change since an earlier read, split among market, fees and LPs.</li>
            <li><b>Market &amp; venues.</b> A market run against circulating supply, CoinGecko context, the route to settlement for pools not quoted in SOL, USDC or USDT, and the token across its other venues.</li>
            <li><b>Verification.</b> The Exit Certificate and Liquidity Passport downloads, the SDK checks and attribution coverage.</li>
          </ul>

          <h2 id="m-verify">Verification</h2>
          <p>"Exact" is never used for more than it covers. Each pool reports three levels separately:</p>
          <ul>
            <li><b>Model exact.</b> The worst case is the exact optimum of the bin model above. Net price never rises along the order the swap visits bins, so the best-first optimum is the program's own sequential fill. This is checked on every analysis; on 60 live pools in both directions (56,540 bins) there were no exceptions.</li>
            <li><b>SDK verified.</b> Sales are re-quoted with the official Meteora SDK, on the live state and on states where each worst coalition's liquidity is removed bin by bin with protocol rounding. That includes the two states where the answer changes, the worst Q−1 and the worst Q removed. <i>Numerically stable at tested precision</i> means Q is further from flipping than ten times the largest quote error seen: a diagnostic at the quotes taken, not a proof for every coalition.</li>
            <li><b>Protocol certified.</b> Not claimed: nothing is executed on chain.</li>
          </ul>
          <p><b>Exit Certificate.</b> Any pool result downloads as one JSON file: the decoded snapshot with the slots it was read at, the bin market, the curve R<sub>0</sub>…R<sub>n</sub>, Q, a witness coalition of size Q, the SDK quotes, the Strengthen answer and a sha256 digest. Check it offline:</p>
          <pre>npx tsx scripts/verify-certificate.ts &lt;file&gt;</pre>
          <p>The verifier checks the digest and the slot window, and rebuilds the bin market from the snapshot. From there it uses only its own code, which imports nothing from the engine. It re-derives the curve, Q, the witness and the bound R<sub>Q−1</sub> ≥ q, and brute-forces every one- and two-LP coalition. It checks the recorded SDK quotes, including the decisive Q−1 and Q states, and the Strengthen answer: the reinforced pool survives, and its dual weights prove no cheaper placement exists in the permitted bins. The four recorded pools' certificates are in <code>examples/&lt;pool&gt;/certificate.json</code>, and all four pass.</p>
          <p>What a certificate does not establish: that the snapshot is the chain state at those slots (re-read them with an archive RPC to check), on-chain execution, or whether the reference price is fair. The <b>Liquidity Passport</b> is a short JSON summary of the same result that carries the certificate's digest.</p>

          <BuildTests />

          <h2 id="m-strengthen">Strengthen: the inverse question</h2>
          <p>Exit Quorum asks how many withdrawals break a sale. TailDrop Architect asks what would make it survive them: the least <i>protected</i> liquidity (for example a locked position) to add, and in which bins, so that R<sub>k</sub> ≥ q. Added liquidity cannot withdraw, so by the same duality the least-cost answer is a covering linear program over the same breakpoints:</p>
          <pre>minimize Σ_j g_j b_j   s.t.   Σ_j w_j(λ) b_j ≥ q − D_k(λ)  for every breakpoint λ,   b ≥ 0</pre>
          <p>where D<sub>k</sub>(λ) is the weighted depth left after the k largest controller contributions at λ, and g<sub>j</sub> the quote inventory per unit of capacity in bin j. It is exact for the model, not a relaxation, and solves in milliseconds. By default only bins within the tolerance are allowed, so every added unit sells at an acceptable price.</p>
          <ul>
            <li><b>Budgets.</b> Below Q nothing is needed, so the tab leads with k = Q, and also solves Q−1, Q+1, Q+3 and every controller withdrawing. The resilience cost curve A(k) shows the cost for each k, with its marginal cost.</li>
            <li><b>Checks.</b> Feasibility: the allocation is added to the pool and the worst case recomputed. Optimality: the LP's dual weights give a lower bound on any placement in the permitted bins, and the tab reports the gap.</li>
            <li><b>Baselines.</b> Each answer is shown next to the cheapest single bin and an even spread over the same bins.</li>
            <li><b>Not priced.</b> Base-token inventory for an active-bin deposit, account rent, transaction fees and lock duration. Locking stops withdrawal, not trading: other sellers can use the added liquidity first.</li>
          </ul>
          <p><b>When locks expire.</b> Locked liquidity counts as fixed until its release point. The tab re-models the snapshot at each future release, everything else held still, and shows the worst-case depth and Q after each. A schedule, not a forecast.</p>

          <h2 id="m-changes">What changed</h2>
          <p>Between two reads of a pool, depth and Q move for three reasons: trades moved the price through the bins (<b>market</b>), the fee state changed (<b>fees</b>: the variable fee decays with time, with no trade), or LPs added, withdrew or moved liquidity (<b>LPs</b>). The tab splits the change in R<sub>k</sub> among the three with Shapley values over the eight mixed states, such as today's market with the earlier LPs. The three parts always add up to the observed change.</p>
          <p>Mixed states rest on a DLMM invariant: swaps keep each bin's liquidity supply and the value of each share at the bin price. The tab also shows each changed LP's effect on its own (these need not add up, because LP actions interact) and Q with only one factor changed.</p>
          <p>Earlier reads come from two places: <b>committed baselines</b> for the showcase pools, in the repository so a fresh deploy can compare at once, and <b>snapshots this server kept</b>, at most one per pool every 10 minutes and the newest 48. The split says which part of the state changed, not why anyone traded.</p>

          <h2 id="m-home">Homepage ranking</h2>
          <p>The homepage ranks pools for one sale, $2,000 within 5 % for the collector cycle. A bar splits them by Exit Quorum: 0 (the sale fails with every LP present), 1, 2–3, 4–9 and 10+ (∞ included). Click a segment to list its pools. Three views:</p>
          <ul>
            <li><b>Most withdrawal-dependent.</b> Pools that can take the sale now, fewest withdrawals to break it first, then the deepest pool. Grouped by band. Pools with Q = 0 are a separate group, <i>Insufficient depth now</i>, collapsed at the end: they fail before any withdrawal, so they are not ranked.</li>
            <li><b>Stress test is wrong.</b> Confirmed disagreements only: pools where the largest-LP test says the sale survives withdrawals that, in the exact worst case, break it, counted strictly as above. Largest gap first. When the test finds no break within its search limit and the exact Q lies beyond that limit, the pool is <i>unresolved</i>, counted apart and not listed.</li>
            <li><b>Reserve vs sellable.</b> What can be sold within ε now, as a share of CoinGecko's reported reserve. Smallest share first.</li>
          </ul>
          <p>Ties go to the deeper pool, then the pool address, so the order never depends on the order pools were read.</p>

          <h2 id="m-facts">TailFacts</h2>
          <p>A TailFact is one sentence about a pool's liquidity that stands out for the sale being looked at, for example a reserve far above what is sellable, a stress test that gives the opposite answer, or the same wallet holding the exit of several pools. Facts come from fixed rules over the numbers above: no language model and no randomness. A pool where no rule passes its threshold gets no fact. Each fact carries its numbers, a confidence (SDK-verified, model, or bound) and a link to the tab with the evidence. They appear on a pool's Overview and on the homepage.</p>

          <h2 id="m-discoveries">Discoveries</h2>
          <p>A <a href="#/discoveries">discovery</a> is a TailFact about a recorded pool, packaged so you can check it. It has six parts:</p>
          <ul>
            <li><b>Claim.</b> One sentence with the sale it is about.</li>
            <li><b>Counterfactual.</b> The largest-LP test, the in-band capacity and solo-impact rankings, greedy removal and the exact worst case for the same budget.</li>
            <li><b>Why the methods disagree.</b> The wallets only the largest-LP test or only the exact answer removes, how much sell-side liquidity each holds, how much of it sits in bins where the sale fills within the tolerance, and what each removes on its own. It is computed with the offline verifier's code on the certificate's own bin market.</li>
            <li><b>Peers.</b> Robust z-scores, (x − median) / (1.4826 × MAD), against pools of the latest collector cycle with a similar reserve and the same quote token. A measure without a z-score is no comparison.</li>
            <li><b>Provenance and verification.</b> The snapshot's time and slots, the engine release and git commit, and the certificate digest with the command that re-derives it. The badge covers the underlying execution model only; separate statuses cover the optimization, data coverage, history, reinforcement and deployment (not claimed).</li>
            <li><b>Limitations.</b> What the claim does not say.</li>
          </ul>
          <p>Each discovery has two links. The <b>permanent</b> link is content-addressed: pool, snapshot slot, scenario hash, claim and certificate digest (<code>#/discoveries/kled-Diy8bJcV/477460877/…/opposite-answer/c39a0510</code>). It opens only that exact evidence; if the recording is replaced, the page says it is gone and shows nothing in its place. The <b>latest</b> link (<code>#/discoveries/latest/&lt;recording&gt;/&lt;kind&gt;</code>) follows whichever recording is committed, so its numbers can change.</p>

          <h2 id="m-data">Where CoinGecko is used, and where Solana decides</h2>
          <p><b>Solana decides Q.</b> Positions, bins, liquidity shares, limit orders, fee parameters, volatility state and locks are read directly from the Meteora DLMM program at the reported slots. Every worst-case number comes from that state.</p>
          <p><b><a href={CG_API} target="_blank" rel="noreferrer">CoinGecko API</a></b> (onchain endpoints) supplies:</p>
          <ul>
            <li>pool discovery for the live scan and the collector panel;</li>
            <li>USD prices, which turn the sale size into tokens and depth into dollars, and the optional market reference price;</li>
            <li>the reported reserve and 24h volume shown next to sellable depth;</li>
            <li>the Market &amp; venues context: holders and top holders, recent trades, volatility, other venues and their ±2 % depth, and circulating supply for the market run;</li>
            <li>balances for venues other than Meteora DLMM in the token view, approximated as constant-product pools.</li>
          </ul>
          <p>With the default reference (the pool's active bin), a CoinGecko price changes the sale's size in tokens and the dollar labels, never who can withdraw what.</p>

          <h2 id="m-stable">Is Q stable? Does it predict anything?</h2>
          <p><b>Stable: yes, over days.</b> Across the 191 panel pools read every 30 minutes from Dec 3 to Dec 5, 2026 (70 cycles), <b>95 % of pools at Q ≤ 1 were still at Q ≤ 1 a day later</b> (95 % pool-clustered CI 92–97 %, 119 pools), against 16 % of pools at Q ≥ 2 that fell to Q ≤ 1. The ranking of pools by Q correlated at a median Spearman 0.87 from one day to the next, and pools stayed in the same Q band 72 % of the time (21 % if bands were unrelated). So Q reads a pool's structure, not noise between reads. The panel drifted toward lower Q over the period, which flatters the "stays at Q ≤ 1" rate a little. <a href="https://github.com/stevef210/taildrop/blob/main/reports/persistence.md" target="_blank" rel="noreferrer">reports/persistence.md</a></p>
          <p><b>Predictive: not tested yet.</b> The pre-registered test (T1: does Q add to CoinGecko-based signals in forecasting a 24 h depth or price collapse?) cannot be evaluated: every 24 h outcome window so far crosses a collection gap, so 0 samples are labelled. Its acceptance rule is fixed in advance and no outcome statistic has been computed. Until it runs, TailDrop makes no claim that Exit Quorum predicts anything. <a href="https://github.com/stevef210/taildrop/blob/main/reports/t1-status.md" target="_blank" rel="noreferrer">reports/t1-status.md</a></p>

          <h2 id="m-limits">What this does not claim</h2>
          <ul>
            <li>No probability that anyone will withdraw. Q is a structural property, not a forecast.</li>
            <li>Addresses are controllers, not identities. The "linked" scenario merges owners sharing an operator or fee owner; true common ownership may be broader.</li>
            <li>A pool view models one Meteora DLMM pool exactly. The token view adds the token's other DLMM pools exactly and other AMMs as approximations from CoinGecko balances; their LP ownership is not read.</li>
            <li>A static snapshot: no liquidity re-entry or arbitrage during the sale. A recorded page is one past read, not today's pool.</li>
          </ul>
        </article>
      </div>
    </div>
  );
}
