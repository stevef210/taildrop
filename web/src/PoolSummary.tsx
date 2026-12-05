/**
 * The pool page's Overview around the chart: what stands out about the pool, what the answer does not
 * tell you, and the advanced analysis behind expanders (with where the pool ranks among the collector
 * cycle's pools, and the terms the deeper tabs use). Styles: pool.css.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Analysis, ArchitectResult, PanelLatest } from "./api";
import { PoolDiscoveries, RecordedDiscoveriesNote } from "./Discoveries";
import { PoolTailFacts, loadPanel } from "./TailFacts";
import { pct, quorumText, usd } from "./format";
import { panelRank, type PoolTab } from "./pool-page-model";
import { RANK_VIEWS, type RankView } from "./scan-model";

/** the homepage's name for a ranking (scan-model RANK_VIEWS), so the two always match */
const view = (k: RankView) => RANK_VIEWS.find((v) => v.key === k)!;
import "./pool.css";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const utc = (iso: string) => { const d = new Date(iso); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`; };

/**
 * What stands out about this pool. A recorded pool shows its discoveries (certificate-backed, computed
 * from the same read as the page), or its TailFacts when it has none. A live page shows the TailFacts
 * of its own read, and links the recorded read's discoveries, which are a different read.
 */
export function StandsOut({ a, arch, address, recorded, highlight, latestVia }: {
  a: Analysis; arch: ArchitectResult | null; address: string; recorded: boolean; highlight: string | null; latestVia: boolean;
}) {
  const [n, setN] = useState<number | null>(null);
  const onCount = useCallback((x: number | null) => setN(x), []);
  if (recorded) {
    return (
      <>
        <PoolDiscoveries pool={address} highlight={highlight} latestVia={latestVia} onCount={onCount} />
        {n === 0 && <PoolTailFacts a={a} arch={arch} />}
      </>
    );
  }
  return (
    <>
      <PoolTailFacts a={a} arch={arch} />
      <RecordedDiscoveriesNote pool={address} />
    </>
  );
}

/** One clear list of what the answer does not establish. */
export function Limits({ a, recorded }: { a: Analysis; recorded: boolean }) {
  const traced = a.coverage.attributedFraction;
  return (
    <ul className="limits">
      <li><b>Whether anyone will withdraw.</b> The answer counts how many LP wallets <i>could</i> stop the sale. It is not a probability, and whether it predicts collapses has not been tested yet (<a href="#/method">Method</a>).</li>
      <li><b>Who the wallets belong to.</b> Each address counts as one liquidity provider. One person or fund with several wallets counts several times, so the real number of independent actors can be smaller.</li>
      <li><b>What happens during the sale.</b> This is one snapshot: no new liquidity arriving, no arbitrage, no other sellers ahead of you.</li>
      <li><b>Other places to sell.</b> This page models this one Meteora DLMM pool exactly. The token's other pools and the route to cash are under <i>Market &amp; venues</i>, approximate outside Meteora DLMM.</li>
      <li><b>{recorded ? "Today's pool." : "The next block."}</b> {recorded ? "This is one past read, kept so its certificate can be re-checked. Use Analyze live for today's answer." : "Liquidity moves. Every number here comes from one read of the pool, at the slot shown at the top."}</li>
      {traced < 0.999 && <li><b>The untraced liquidity.</b> {pct(traced, 1)} of this side's liquidity was traced to wallets; the rest is counted as fixed in the main answer, and both ways in the attribution check under <i>How firm is this answer</i>.</li>}
    </ul>
  );
}

/**
 * One advanced topic behind a toggle: the body renders only once opened. `focus`: open it and bring it
 * into view (an older link to a tab that is now this section).
 */
export function AdvancedItem({ id, title, hint, flag, focus, children }: { id: string; title: string; hint: string; flag?: ReactNode; focus?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(!!focus);
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!focus) return;
    setOpen(true);
    const t = setTimeout(() => ref.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 300);
    return () => clearTimeout(t);
  }, [focus]);
  return (
    <details ref={ref} id={`adv-${id}`} className="adv-item" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        <span className="adv-title">{title}{flag && <span className="adv-flag">{flag}</span>}</span>
        <span className="adv-hint">{hint}</span>
      </summary>
      {open && <div className="adv-body">{children}</div>}
    </details>
  );
}

/** Where this pool sits among the latest collector cycle's pools, in the homepage's three rankings, and why. */
export function PoolRanking({ a, address }: { a: Analysis; address: string }) {
  const [panel, setPanel] = useState<PanelLatest | null | undefined>(undefined);
  useEffect(() => { let on = true; loadPanel().then((p) => on && setPanel(p)); return () => { on = false; }; }, []);
  const r = useMemo(() => (panel ? panelRank(panel, address) : null), [panel, address]);
  if (panel === undefined) return <div className="busy" role="status"><span className="spinner" />Loading the latest collector cycle…</div>;
  if (!panel || !r) return <p className="faint small">The collector cycle could not be loaded, so this pool cannot be placed among the others just now.</p>;
  const sameSale = Math.abs(panel.sizeUsd - (a.params.size !== null && a.market.soldUsd ? a.params.size * a.market.soldUsd : NaN)) < 0.5 && Math.abs(panel.eps - a.params.eps) < 1e-9;
  const sale = `sell ${usd(panel.sizeUsd)} within ${pct(panel.eps, 0)}`;
  const head = <p className="small">In the latest collector cycle ({utc(panel.cycle)}: {r.total} long-tail Meteora DLMM pools discovered through CoinGecko, each read from Solana, {sale}). That cycle is a different read from this page{sameSale ? "" : ", and a different sale"}, so its numbers can differ from the ones above.</p>;
  if (!r.row) {
    return (
      <>
        {head}
        <p className="small">This pool is not in that cycle. On this page's read it needs <b>{quorumText(a.quorum)}</b> withdrawal{a.quorum === 1 ? "" : "s"}; the cycle's pools are split by that count on the <a href="#/">homepage</a>.</p>
      </>
    );
  }
  const q = r.row.q;
  return (
    <>
      {head}
      <dl className="rank-list">
        <div>
          <dt title={view("exposed").title}>{view("exposed").label}</dt>
          <dd>{q === 0 ? <>Not ranked: in that cycle the pool could not take the sale at all (like {r.cannot - 1} other{r.cannot - 1 === 1 ? "" : "s"}).</>
            : r.exposed ? <><b>#{r.exposed.rank}</b> of {r.exposed.of}. It needed <b>{quorumText(q)}</b> withdrawal{q === 1 ? "" : "s"} there; {r.fewer} pool{r.fewer === 1 ? "" : "s"} needed fewer, and {r.sameSegment - 1} other{r.sameSegment - 1 === 1 ? "" : "s"} sit in the same group ({r.segment === "10+" ? "10 or more" : r.segment === "1" ? "one" : r.segment?.replace("-", "–")} withdrawal{r.segment === "1" ? "" : "s"}). Within a group the deeper pool ranks first; the {r.cannot} pools that can't take the sale at all are listed apart.</> : "—"}</dd>
        </div>
        <div>
          <dt title={view("stress").title}>{view("stress").label}</dt>
          <dd>{r.stress ? <><b>#{r.stress.rank}</b> of {r.stress.of} pools where the largest-LP test says the sale survives withdrawals that, in the exact worst case, stop it (largest gap first).</> : <>Not listed: there the largest-LP test {r.row.lpQ === undefined ? "was not recorded for this pool" : "did not give the opposite answer, or stopped at its search limit"}.</>}</dd>
        </div>
        <div>
          <dt title={view("gap").title}>{view("gap").label}</dt>
          <dd>{r.reserveWithheld ? <span className="faint">Reserves withheld: {r.reserveWithheld}</span>
            : r.share ? <><b>{pct(r.share.value, r.share.value < 0.1 ? 2 : 1)}</b> of CoinGecko's reserve was sellable within {pct(panel.eps, 0)}: <b>#{r.share.rank}</b> of {r.share.of}, smallest share first.</> : <span className="faint">No reserve or depth recorded for this pool.</span>}</dd>
        </div>
      </dl>
      <p className="faint small">Rankings and tie-breaks: <a href="#/method">Method → Homepage ranking</a>. The full lists are on the <a href="#/">homepage</a>.</p>
    </>
  );
}

const TERMS: Array<[ReactNode, ReactNode]> = [
  ["Exit Quorum (Q)", "The fewest LP wallets whose withdrawal leaves too little liquidity for the sale within the tolerance. Some group of that size can stop it; not every group of that size can."],
  ["LP wallet", "An address that can withdraw liquidity from the pool: an ordinary wallet or a program-owned vault. An address, not an identity."],
  ["Coalition", "A group of LP wallets assumed to withdraw together. The worst coalition of size k is the one that removes the most sellable depth."],
  ["Average discount (ε, tolerance)", "How far below the reference price the sale's average execution price may fall, fees included unless set otherwise."],
  [<>R<sub>k</sub>, robust capacity</>, "The largest sale that still fits within the tolerance after the worst k wallets withdraw. Q is the first k where R_k falls below your sale."],
  ["Largest-LP stress test", "The usual check: remove the wallets with the most sell-side liquidity. It ignores where that liquidity sits in price, so it can miss the wallets the sale actually depends on."],
  ["LP duality", "A result from linear programming that lets TailDrop check every possible coalition exactly, rather than trying them one by one, and prove that none does worse."],
  ["HHI", "Herfindahl–Hirschman index: how concentrated the liquidity is among wallets, from near 0 (spread out) to 10,000 (one wallet)."],
  ["Shapley split", "The fair-share rule What changed uses to split a change in depth among the market, fees and LPs, so the three parts add up to the change."],
  ["Protected liquidity", "Liquidity that cannot be withdrawn during the sale, for example a locked position. Strengthen prices the least of it that makes the sale survive k withdrawals."],
  ["Exit Certificate", "One JSON file with the pool snapshot and every result; a separate verifier re-derives the answer from it offline."],
];

/** The terms the deeper tabs use, in plain words. */
export function Glossary() {
  return <dl className="glossary">{TERMS.map(([t, d], i) => <div key={i}><dt>{t}</dt><dd>{d}</dd></div>)}</dl>;
}

const DEEPER: Array<[PoolTab, string, string]> = [
  ["holders", "Who controls the exit", "Which wallets hold the exit, how many different groups could stop the sale, and what each wallet's own exit would remove."],
  ["changes", "What changed", "How the answer moved since an earlier read, and how much of that came from the market, fees or LPs."],
  ["market", "Market & venues", "Where else the token trades, the route to cash, a market-wide run, and CoinGecko's market context."],
  ["strengthen", "Strengthen", "The least locked liquidity, and in which price bins, that would make the sale survive more withdrawals."],
  ["verification", "Verification", "Meteora's SDK checks, how much liquidity was traced to wallets, and the evidence files."],
];

/** Where the rest of the analysis is, in one line each. */
export function DeeperGuide({ onTab }: { onTab: (t: PoolTab) => void }) {
  return (
    <ul className="deeper">
      {DEEPER.map(([t, label, what]) => <li key={t}><button type="button" className="link-btn" onClick={() => onTab(t)}>{label} →</button><span>{what}</span></li>)}
    </ul>
  );
}
