/**
 * TailFacts in the web app: the pool page's facts, and the homepage's "Market insights" (the live
 * scan's grid and the feed from the latest collector cycle). Not to be confused with Discoveries
 * (Discoveries.tsx): certificate-backed claims, each tied to a recorded snapshot. The rules live in src/tailfacts.ts (shared
 * with the server's /api/discover-facts); this file only renders what they return.
 */
import { useEffect, useMemo, useState } from "react";
import { api, isRecordedMode, type Analysis, type ArchitectResult, type CompareRow, type PanelLatest } from "./api";
import {
  poolFacts, cohortFacts, factInputFromAnalysis, factInputFromCompareRow, panelInputs, shareText, sameScenario, fmtUtc,
  type TailFact, type PoolFactInput, type Confidence,
} from "../../src/tailfacts";
import { usd, pct } from "./format";

/** The collector panel, loaded once per page view (a static file on the server). */
let panelPromise: Promise<PanelLatest | null> | null = null;
export const loadPanel = () => (panelPromise ??= api.panelLatest().catch(() => null));

const CONF: Record<Confidence, [string, string]> = {
  verified: ["SDK-verified", "Exact in the bin model, and Meteora's SDK reproduced the quotes, live and with the worst coalitions removed"],
  model: ["Model", "Exact in the bin model; not re-checked with Meteora's SDK in this read"],
  reduced: ["Bound", "Attribution or a check is incomplete: the numbers are a bound, not exact (see the fact's note)"],
};
const SOURCE: Record<PoolFactInput["source"], string> = { live: "Live read", scan: "Live scan", panel: "Collector cycle", recorded: "Recorded read" };
const qText = (q: number | null | undefined) => (q === undefined ? "–" : q === null ? "∞" : String(q));

async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  try {
    const t = document.createElement("textarea");
    t.value = text; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0";
    document.body.appendChild(t); t.select();
    const ok = document.execCommand("copy");
    t.remove();
    return ok;
  } catch { return false; }
}

function ShareButtons({ fact }: { fact: TailFact }) {
  const [done, setDone] = useState<"link" | "x" | "fail" | null>(null);
  const origin = window.location.origin;
  const go = async (kind: "link" | "x") => {
    const ok = await copyText(kind === "link" ? `${origin}/${fact.evidence.hash}` : shareText(fact, origin));
    setDone(ok ? kind : "fail");
    setTimeout(() => setDone(null), 1800);
  };
  return (
    <span className="tf-share">
      <button type="button" className="tf-btn" onClick={() => go("link")} title="Copy a link to the pool page tab with the evidence">{done === "link" ? "Copied ✓" : "Copy link"}</button>
      <button type="button" className="tf-btn" onClick={() => go("x")} title="Copy a post for X: the fact, the sale, the snapshot time and the link (fits 280 characters)">{done === "x" ? "Copied ✓" : "Copy for X"}</button>
      {done === "fail" && <span className="faint small">Copy failed</span>}
    </span>
  );
}

export function FactCard({ fact, compact, here }: { fact: TailFact; compact?: boolean; here?: boolean }) {
  const [label, tip] = CONF[fact.confidence];
  return (
    <article className={`tf-card${compact ? " compact" : ""}`} aria-label={`TailFact: ${fact.kicker}`}>
      <div className="tf-head">
        <span className="tf-tag">TailFact</span>
        <span className="tf-kicker">{fact.kicker}</span>
        <span className={`tf-conf ${fact.confidence}`} title={tip}>{label}</span>
      </div>
      <p className="tf-headline">{fact.headline}</p>
      {!compact && <p className="tf-detail">{fact.detail}</p>}
      {!compact && fact.numbers.length > 0 && (
        <dl className="tf-nums">
          {fact.numbers.map((n) => <div key={n.label}><dt>{n.label}</dt><dd>{n.value}</dd></div>)}
        </dl>
      )}
      {!compact && fact.peers && fact.peers.length > 0 && (
        <p className="tf-peers faint small">Compared with: {fact.peers.map((p, k) => <span key={p.pool}>{k > 0 && ", "}<a href={`#/pool/${p.pool}?sizeUsd=${fact.scenario.sizeUsd}&eps=${fact.scenario.eps}`}>{p.name}</a></span>)}</p>
      )}
      <div className="tf-foot">
        <span className="faint small">{SOURCE[fact.scenario.source]} · {fmtUtc(fact.scenario.at)} · sell {usd(fact.scenario.sizeUsd)} within {pct(fact.scenario.eps, 0)}</span>
        <span className="tf-actions">
          <a className="tf-evidence" href={fact.evidence.hash} title={here ? "Open the tab that shows these numbers" : "Opens the pool page, recomputed live from Solana"}>Evidence: {fact.evidence.label} →</a>
          <ShareButtons fact={fact} />
        </span>
      </div>
    </article>
  );
}

/**
 * The pool page's TailFacts: the best fact large, the rest behind a toggle. Surprise percentiles use
 * the latest collector cycle when it was computed for the same sale size and tolerance.
 */
export function PoolTailFacts({ a, arch }: { a: Analysis; arch: ArchitectResult | null }) {
  const [panel, setPanel] = useState<PanelLatest | null>(null);
  const [more, setMore] = useState(false);
  useEffect(() => { let on = true; loadPanel().then((p) => on && setPanel(p)); return () => { on = false; }; }, []);
  const input = useMemo(() => factInputFromAnalysis(a, {
    architect: arch,
    // the evidence link reopens this scenario
    link: { recorded: isRecordedMode() || undefined, sell: a.tokens.sold.mint, ref: a.market.referenceUsed === "market" ? "market" : undefined, basis: a.params.epsBasis === "impact" ? "impact" : undefined },
  }), [a, arch]);
  const reference = useMemo(() => (panel && input && sameScenario(panel, input) ? panelInputs(panel) : undefined), [panel, input]);
  const facts = useMemo(() => {
    if (!input) return [];
    // the Overview's own "usual stress test gives the opposite answer" box states the benchmark
    // decision whenever it shows (Q ≥ 1 and the largest-LP removal of Q leaves the sale), so skip it then
    const q = a.quorum, size = a.params.size;
    const boxShown = q !== null && q >= 1 && size !== null && q < a.naiveDepth.length && q < a.worstDepth.length && a.naiveDepth[q] >= size;
    return poolFacts(input, { reference }).filter((f) => !(boxShown && f.type === "benchmark-decision"));
  }, [input, reference, a]);
  if (!input) return null;
  if (!facts.length) {
    return <p className="tf-none faint small" title="TailFacts are computed by fixed rules (docs/TAILFACTS.md); when none passes its threshold, none is shown.">TailFacts: nothing in this pool's structure passes a rule's threshold for a {usd(input.sizeUsd)} sale within {pct(a.params.eps, 1)}.</p>;
  }
  const [top, ...rest] = facts;
  return (
    <div className="tf-pool">
      <FactCard fact={top} here />
      {rest.length > 0 && (
        <>
          <button type="button" className="link-btn tf-more" onClick={() => setMore((x) => !x)} aria-expanded={more}>{more ? "Hide" : "Show"} {rest.length} more TailFact{rest.length === 1 ? "" : "s"} for this pool</button>
          {more && <div className="tf-list">{rest.map((f) => <FactCard key={f.id} fact={f} compact here />)}</div>}
        </>
      )}
    </div>
  );
}

function Tile({ fact, input }: { fact: TailFact; input?: PoolFactInput }) {
  const [base, quote] = fact.name.split("/").map((s) => s.trim());
  return (
    <li className="tf-tile">
      <div className="tf-tile-head">
        <a className="tf-pair" href={fact.evidence.hash}><b>{base}</b><span className="muted"> / {quote}</span></a>
        <span className="tf-tile-q" title="Exit Quorum: the fewest LP withdrawals that stop the sale within the tolerance">Q <b>{qText(input?.quorum)}</b></span>
      </div>
      <div className="tf-tile-sub faint small">Reserve {usd(input?.reserveUsd)} · depth {usd(input?.depthUsd)}</div>
      <div className="tf-tile-kicker"><span className="tf-tag">TailFact</span> {fact.kicker}</div>
      <p className="tf-headline">{fact.headline}</p>
      <div className="tf-foot">
        <span className="tf-actions">
          <a className="tf-evidence" href={fact.evidence.hash} title="Opens the pool page, recomputed live from Solana">Evidence: {fact.evidence.label} →</a>
          <ShareButtons fact={fact} />
        </span>
      </div>
    </li>
  );
}

function Grid({ facts, inputs }: { facts: TailFact[]; inputs: Map<string, PoolFactInput> }) {
  return <ul className="tf-grid">{facts.map((f) => <Tile key={f.id} fact={f} input={inputs.get(f.pool)} />)}</ul>;
}

/**
 * The market scan's TailFacts as "Market insights": one grid for the pools of a live scan (filled in as
 * rows complete), and one for the latest collector cycle.
 */
export function TailFactsSection({ panel, rows, sizeUsd, eps }: { panel: PanelLatest | null; rows: CompareRow[] | null; sizeUsd: number; eps: number }) {
  const [all, setAll] = useState(false);
  const panelIn = useMemo(() => (panel ? panelInputs(panel) : []), [panel]);
  const discover = useMemo(() => cohortFacts(panelIn), [panelIn]);
  const liveIn = useMemo(
    () => (rows ?? []).map((r) => factInputFromCompareRow(r, { sizeUsd, eps })).filter((x): x is PoolFactInput => x !== null),
    [rows, sizeUsd, eps],
  );
  const live = useMemo(() => {
    if (!liveIn.length) return [];
    const reference = panel && sameScenario(panel, { sizeUsd, eps }) ? [...liveIn, ...panelIn.filter((p) => !liveIn.some((l) => l.pool === p.pool))] : undefined;
    return cohortFacts(liveIn, { reference });
  }, [liveIn, panelIn, panel, sizeUsd, eps]);
  const byPool = (list: PoolFactInput[]) => new Map(list.map((i) => [i.pool, i]));
  const SHOW = 6;
  return (
    <>
      {liveIn.length > 0 && (
        <section className="tf-section" aria-label="Market insights for this scan">
          <div className="tf-section-head">
            <h2>Market insights <span className="faint">· this live scan</span></h2>
            <span className="muted small">{live.length} of {liveIn.length} scanned pools have a TailFact · sell {usd(sizeUsd)} within {pct(eps, 0)}</span>
          </div>
          {live.length ? <Grid facts={live} inputs={byPool(liveIn)} /> : <p className="faint small">No scanned pool passes a TailFact rule yet. Pools with nothing unusual show none.</p>}
        </section>
      )}
      {panel && discover.length > 0 && (
        <section className="tf-section" aria-label="Market insights">
          <div className="tf-section-head">
            <h2>Market insights</h2>
            <span className="muted small">{discover.length} of {panelIn.length} pools · collector cycle {fmtUtc(panel.cycle)} · sell {usd(panel.sizeUsd)} within {pct(panel.eps, 0)}</span>
          </div>
          <p className="sub" title="Ranked by how unusual each fact is among these pools, its size, how well it is verified and whether it decides the sale. Kinds rotate so no single one fills the feed; pools with nothing unusual show none.">Quick context, not verified claims: one TailFact per pool by fixed rules from the recorded table above (no model or AI), most unusual first. For claims backed by an Exit Certificate, see <a href="#/discoveries">Discoveries</a>.</p>
          <Grid facts={all ? discover : discover.slice(0, SHOW)} inputs={byPool(panelIn)} />
          {discover.length > SHOW && <button type="button" className="ghost tf-all" onClick={() => setAll((x) => !x)}>{all ? `Show the first ${SHOW}` : `Show all ${discover.length} TailFacts`}</button>}
        </section>
      )}
    </>
  );
}
