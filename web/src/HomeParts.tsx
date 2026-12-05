/**
 * The homepage's first screen and its proof, above the ranking (App.tsx ScanView):
 * - HomeHero: the problem in one heading, the Exit Quorum in one sentence, one box that opens a pool by
 *   address or finds one of the ranked pools by token, the recorded example pools, and on the right the
 *   latest scan's actionable answer: the pools where one LP wallet can stop the sale.
 * - Differences: what TailDrop does that a stress test does not, and where CoinGecko comes in.
 * - WhyExact: one recorded case where the usual stress test gives the opposite answer.
 * Slots, build hashes and certificate digests stay on the pool pages; nothing here needs a math term.
 */
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { api, type Discovery, type PanelLatest, type RecordedManifest } from "./api";
import { loadDiscoveries } from "./discoveries-model";
import { pct, short, usd } from "./format";
import { distribution, rankRows, type ScanRow } from "./scan-model";
import "./home.css";

const go = (h: string) => { window.location.hash = h; };
import { SOLANA_ADDR } from "./NotAPool";
export { utcShort } from "./format";
import { utcShort } from "./format";

/** the Exit Quorum in words: how many wallets it takes, not a rating */
export function wallets(q: number | null | undefined): string {
  if (q === undefined) return "not computed";
  if (q === null) return "no set of wallets can stop it";
  if (q === 0) return "too shallow for the sale now";
  return q === 1 ? "1 wallet can stop it" : `${q} wallets needed to stop it`;
}

/* ---------------- the pool box: an address, or a token among the ranked pools ---------------- */

/** a search handed over from the header box (#/?q=KLED) */
const handedQuery = () => new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("q") ?? "";

function PoolFinder({ rows, href }: { rows: ScanRow[]; href: (r: ScanRow) => string }) {
  const [text, setText] = useState(handedQuery);
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(() => handedQuery() !== "");
  const [hint, setHint] = useState<string | null>(null);
  const id = useId();
  const t = text.trim();
  const isAddr = SOLANA_ADDR.test(t);
  const matches = useMemo(() => {
    if (!t || isAddr) return [];
    const k = t.toLowerCase().replace(/\s*\/\s*/g, "/");
    const score = (r: ScanRow) => {
      const b = r.base.toLowerCase(), q = r.quote.toLowerCase(), pair = `${b}/${q}`;
      return b === k || pair === k ? 0 : b.startsWith(k) || pair.startsWith(k) ? 1 : q.startsWith(k) ? 2 : r.pool.toLowerCase().startsWith(k) ? 3 : 9;
    };
    return rows.filter((r) => !r.error && score(r) < 9)
      .sort((a, b) => score(a) - score(b) || (b.depthUsd ?? 0) - (a.depthUsd ?? 0))
      .slice(0, 6);
  }, [t, isAddr, rows]);
  // a name handed over from the header box that matches no ranked pool says so once the ranking has loaded
  const handed = useRef(handedQuery());
  useEffect(() => {
    if (!handed.current || !rows.length) return;
    if (!matches.length) setHint(`No ranked pool matches "${handed.current}". Paste a pool or token address to analyze any Meteora DLMM pool.`);
    handed.current = "";
  }, [rows, matches]);
  const shown = open && matches.length > 0;
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (isAddr) { go(`#/pool/${t}`); return; }
    const m = matches[Math.min(active, matches.length - 1)];
    if (m) { go(href(m)); return; }
    setHint(t ? `No ranked pool matches "${t}". Paste the pool's address to analyze any Meteora DLMM pool.` : "Paste a Meteora DLMM pool address, or type a token such as KLED.");
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!shown) return;
    if (e.key === "ArrowDown") { setActive((a) => (a + 1) % matches.length); e.preventDefault(); }
    else if (e.key === "ArrowUp") { setActive((a) => (a - 1 + matches.length) % matches.length); e.preventDefault(); }
    else if (e.key === "Escape") setOpen(false);
  };
  return (
    <form className="finder" role="search" onSubmit={submit}>
      <label className="sr-only" htmlFor={`${id}-in`}>Meteora DLMM pool address or token</label>
      <div className="finder-box">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><circle cx="7" cy="7" r="5" /><path d="M11 11l3.2 3.2" /></svg>
        <input id={`${id}-in`} role="combobox" aria-expanded={shown} aria-controls={`${id}-list`} aria-autocomplete="list"
          aria-activedescendant={shown ? `${id}-o${active}` : undefined}
          placeholder="Pool address, or a token such as KLED" value={text} autoComplete="off" spellCheck={false}
          onChange={(e) => { setText(e.target.value); setActive(0); setOpen(true); setHint(null); }}
          onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} onKeyDown={onKey} />
        <button type="submit">{isAddr ? "Analyze" : "Check"}</button>
      </div>
      {shown && (
        <ul className="finder-list" id={`${id}-list`} role="listbox" aria-label="Ranked pools">
          {matches.map((r, i) => (
            <li key={r.pool} id={`${id}-o${i}`} role="option" aria-selected={i === active} className={i === active ? "on" : ""}
              onMouseDown={(e) => { e.preventDefault(); go(href(r)); }} onMouseEnter={() => setActive(i)}>
              <b>{r.base}</b><span className="muted"> / {r.quote}</span><span className="finder-addr">{short(r.pool)}</span>
              <span className={`finder-q${r.q === 0 || r.q === 1 ? " bad" : ""}`}>{wallets(r.q)}</span>
            </li>
          ))}
        </ul>
      )}
      {hint && <p className="finder-hint" role="status">{hint}</p>}
    </form>
  );
}

/** the committed reads (examples/<dir>/): they open instantly, with no Solana or CoinGecko call */
function Examples() {
  const [list, setList] = useState<RecordedManifest[] | null>(null);
  useEffect(() => { api.recordedManifests().then(setList).catch(() => setList([])); }, []);
  if (list && !list.length) return null;
  return (
    <div className="examples" aria-busy={!list}>
      <span className="examples-l">Or open an example:</span>
      {(list ?? []).map((m) => (
        <a key={m.pool} className="example" href={`#/pool/${m.pool}?recorded=1`}
          title={`${m.name}: a recorded read of ${utcShort(m.read.fetchedAt)}, selling ${usd(m.scenario.sizeUsd)} within ${pct(m.scenario.eps, 0)}. Opens instantly; the pool page can read it live.`}>
          <b>{m.name}</b>{m.tag && <small className="example-tag">{m.tag}</small>}<span className={m.quorum === 0 || m.quorum === 1 ? "bad" : ""}>{m.quorum === null ? "∞" : m.quorum === 1 ? "1 wallet" : `${m.quorum} wallets`}</span>
        </a>
      ))}
    </div>
  );
}

/* ---------------- the latest scan's answer ---------------- */

const TOP = 5;
function RightNow({ panel, rows, href }: { panel: PanelLatest | null | undefined; rows: ScanRow[]; href: (r: ScanRow) => string }) {
  if (panel === undefined) return <aside className="now loading" aria-busy="true" aria-label="Latest scan" />;
  if (!panel || !rows.length) {
    return (
      <aside className="now" aria-label="Latest scan">
        <p className="now-empty">The latest recorded scan is not available. <a href="#rank" onClick={(e) => { e.preventDefault(); document.getElementById("rank")?.scrollIntoView({ behavior: "smooth" }); }}>Run a live scan</a> instead.</p>
      </aside>
    );
  }
  const d = distribution(rows);
  const one = rankRows(rows, "exposed").filter((r) => r.q === 1);
  const sale = `${usd(panel.sizeUsd)} sale`;
  return (
    <aside className="now" aria-labelledby="now-h">
      <p className="now-kicker">Latest scan · {utcShort(panel.cycle)}</p>
      <h2 id="now-h" className="now-head">
        <span className="now-n">{d.counts["1"]}</span>
        <span>of {d.computed} long-tail pools lose a {sale} to <b>one wallet's</b> withdrawal.</span>
      </h2>
      {d.counts["0"] > 0 && <p className="now-sub">{d.counts["0"]} more are too shallow for it even with every LP present. Sale within {pct(panel.eps, 0)} of the pool price.</p>}
      {one.length > 0 && (
        <>
          <div className="now-cols" aria-hidden><span>Deepest of them</span><span>Sellable now → after the worst wallet leaves</span></div>
          <ol className="now-list">
            {one.slice(0, TOP).map((r) => {
              const after = r.depthUsd ? Math.max(0, Math.min(1, (r.worst1Usd ?? 0) / r.depthUsd)) : 0;
              const tick = r.depthUsd ? panel.sizeUsd / r.depthUsd : null;
              return (
                <li key={r.pool}>
                  <a href={href(r)} title={`${r.base}/${r.quote}: ${usd(r.depthUsd)} sellable now within ${pct(panel.eps, 0)}; ${usd(r.worst1Usd)} after the single withdrawal that hurts the sale most, less than the ${sale}. Opens the pool, read live from Solana.`}>
                    <span className="now-pair"><b>{r.base}</b><span className="muted"> / {r.quote}</span></span>
                    <span className="now-bar" aria-hidden>
                      <span className="now-fill" style={{ width: `${after * 100}%` }} />
                      {tick !== null && tick <= 1 && <span className="now-tick" style={{ left: `${tick * 100}%` }} />}
                    </span>
                    <span className="now-vals">{usd(r.depthUsd)} <span aria-hidden>→</span><span className="sr-only">, after the worst wallet leaves</span> <b>{usd(r.worst1Usd)}</b></span>
                  </a>
                </li>
              );
            })}
          </ol>
          <p className="now-key"><span className="key-fill" aria-hidden /> left after the worst wallet leaves <span className="key-tick" aria-hidden /> the {sale}</p>
        </>
      )}
      <a className="now-more" href="#rank" onClick={(e) => { e.preventDefault(); document.getElementById("rank")?.scrollIntoView({ behavior: "smooth" }); }}>See all {d.computed} pools ranked ↓</a>
    </aside>
  );
}

export function HomeHero({ panel, rows, href }: { panel: PanelLatest | null | undefined; rows: ScanRow[]; href: (r: ScanRow) => string }) {
  return (
    <section className="hh" aria-labelledby="hh-title">
      <div className="hh-copy">
        <h1 id="hh-title">Headline liquidity isn't your exit. <span>A few wallets can take it away.</span></h1>
        <p className="hh-lead">
          In a long-tail pool, a handful of liquidity providers can pull the depth your sale relies on. TailDrop finds the fewest
          whose withdrawal would stop your sale, the pool's <b>Exit Quorum</b>, and proves it for any Meteora DLMM pool on Solana.
        </p>
        <PoolFinder rows={rows} href={href} />
        <Examples />
      </div>
      <RightNow panel={panel} rows={rows} href={href} />
    </section>
  );
}

/* ---------------- what is different ---------------- */

export function Differences() {
  return (
    <section className="diff" aria-labelledby="diff-h">
      <h2 id="diff-h" className="sr-only">What TailDrop does differently</h2>
      <ul>
        <li><b>The exact worst case</b><span>Every combination of LP wallets is covered, not only the largest holders, and the answer is proven.</span></li>
        <li><b>Checked by Meteora's engine</b><span>Meteora's own quote engine re-prices the sale with the worst wallets removed. Each answer has a certificate anyone can re-check.</span></li>
        <li><b>The cheapest fix</b><span>For a fragile pool, the least locked liquidity that keeps the sale alive through the next exits.</span></li>
        <li><b>Pools found by CoinGecko</b><span>CoinGecko finds the long-tail pools and reports each one's reserve. TailDrop tests that reserve against what you could really sell.</span></li>
      </ul>
      <a className="diff-more" href="#/method">How it works →</a>
    </section>
  );
}

/* ---------------- one recorded case where the usual stress test is wrong ---------------- */

export function WhyExact({ wrong, breakable, onSeeWrong }: { wrong: number; breakable: number; onSeeWrong: () => void }) {
  const [d, setD] = useState<Discovery | null | undefined>(undefined);
  useEffect(() => {
    let on = true;
    loadDiscoveries().then((x) => { if (on) setD(x === "error" ? null : x.find((y) => !!y.counterfactual && y.counterfactual.disagrees && y.counterfactual.conventional.depthUsd !== null && !y.counterfactual.conventional.fails && y.counterfactual.exact.fails) ?? null); });
    return () => { on = false; };
  }, []);
  if (d === undefined) return <section className="why loading" aria-hidden />;
  const c = d?.counterfactual;
  if (!d || !c) {
    return wrong > 0 ? (
      <section className="why" aria-labelledby="why-h">
        <p className="why-kicker">Why exact matters</p>
        <h2 id="why-h">The usual stress test, pulling the largest LPs, gets {wrong} of {breakable} pools wrong.</h2>
        <button type="button" className="link-btn" onClick={onSeeWrong}>See those pools</button>
      </section>
    ) : null;
  }
  const k = c.k;
  return (
    <section className="why" aria-labelledby="why-h">
      <div className="why-copy">
        <p className="why-kicker">Why exact matters</p>
        <h2 id="why-h">The usual stress test says {d.name} survives {k} withdrawals. It doesn't.</h2>
        <p>
          Pulling the {k} largest LPs still leaves enough to sell {usd(d.scenario.sizeUsd)}. But a different {k} wallets, whose liquidity sits exactly where
          the sale fills, stop it. Size alone doesn't reveal them; TailDrop's exact search does.
        </p>
        <p className="why-links">
          <a href={`#/pool/${d.pool}?recorded=1`}>Open {d.name} with its evidence →</a>
          {wrong > 0 && <button type="button" className="link-btn" onClick={onSeeWrong}>See the {wrong} of {breakable} ranked pools where the stress test is wrong →</button>}
        </p>
      </div>
      <div className="why-vs" role="group" aria-label={`Sellable after ${k} withdrawals`}>
        <div><span className="why-l">The {k} largest LPs leave</span><b>{usd(c.conventional.depthUsd)}</b><span className="why-v ok">sale survives</span></div>
        <div className="bad"><span className="why-l">The right {k} wallets leave</span><b>{usd(c.exact.depthUsd)}</b><span className="why-v">sale fails</span></div>
      </div>
    </section>
  );
}
