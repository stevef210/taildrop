/**
 * Two research results on the pool page, served per pool by /api/research/:pool (src/server.ts). Each slot
 * renders nothing when its report has no entry for the pool, so the page never shows an empty promise:
 *
 *  - IndependenceSlot, "Independence of the LP wallets" (reports/independence.json): in the
 *    "Who controls the exit" tab (App.tsx PoolView, tab "holders").
 *  - RoutedExitSlot, "Is this pool the exit?" (reports/routed-exit.json via src/research-ui.ts): in
 *    "Market & venues" (App.tsx PoolView, tab "market").
 *
 * An entry of an unknown shape shows as a labelled list of its top-level values.
 */
import type { ReactNode } from "react";
import { usd } from "./format";

/** one pool's entry in a report; the reports' exact schemas belong to their producers */
export type ResearchEntry = Record<string, unknown>;

function SlotFrame({ id, title, sub, children }: { id: string; title: string; sub: string; children: ReactNode }) {
  return (
    <section className="panel research-slot" id={id} aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{title}</h2>
      <p className="sub">{sub}</p>
      {children}
    </section>
  );
}

const show = (v: unknown): string => (typeof v === "number" ? v.toLocaleString("en-US", { maximumSignificantDigits: 6 }) : typeof v === "string" ? v : typeof v === "boolean" ? (v ? "yes" : "no") : v === null ? "—" : JSON.stringify(v));

/** A placeholder body: the entry's top-level values, labelled by key. */
function Entry({ data }: { data: ResearchEntry }) {
  return <dl className="kvlist research-kv">{Object.entries(data).filter(([k]) => k !== "pool").map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{show(v)}</dd></div>)}</dl>;
}

/** reports/independence.json ui[] entry (src/independence.ts, scripts/independence-study.ts) */
interface IndependenceEntry {
  q: number | null; qLinked: number | null; walletsTraced: number; walletsTotal: number; criticalTraced: number; criticalTotal: number;
  criticalClusters: Array<{ wallets: string[]; critical: string[]; evidence: string[] }>; summary: string;
}
const isIndependence = (d: ResearchEntry): d is ResearchEntry & IndependenceEntry => typeof d.summary === "string" && typeof d.walletsTotal === "number";

/**
 * "Independence of the LP wallets": whether the wallets that can stop the sale look like separate actors.
 * Checked on the pool's recorded read (its LP wallets and Q), so a live page says which read it describes.
 */
export function IndependenceSlot({ data, recorded }: { pool: string; data: ResearchEntry | null; recorded?: boolean }) {
  if (!data) return null;
  if (!isIndependence(data)) return <SlotFrame id="independence" title="Independence of the LP wallets" sub="Whether the wallets that could stop this sale look like separate actors, or move together."><Entry data={data} /></SlotFrame>;
  const merged = data.q !== null && data.qLinked !== null && data.qLinked < data.q;
  return (
    <SlotFrame id="independence" title="Independence of the LP wallets" sub="Exit Quorum counts wallets, not owners: one operator splitting liquidity across wallets would inflate it. We look for on-chain links between the wallets: a shared first funder of SOL, or a shared fee payer that created their positions.">
      <p className="research-lead">{merged ? <><b>{data.q} wallets, as few as {data.qLinked} independent parties.</b> </> : null}{data.summary}</p>
      {data.criticalClusters.length > 0 && (
        <ul className="research-evidence">
          {data.criticalClusters.map((c, i) => <li key={i}>{c.evidence.join("; ")}</li>)}
        </ul>
      )}
      <p className="faint small">
        Funders traced for {data.walletsTraced} of {data.walletsTotal} LP wallets and {data.criticalTraced} of {data.criticalTotal} of the wallets that can stop the sale; wallets with very long histories can't be traced back to their first funder.
        Busy addresses (exchanges, programs, keepers) never count as a link. "No link found" is not proof of independence.
        {!recorded && <> Checked on the pool's recorded read, whose Exit Quorum was {data.q ?? "∞"}; live reads can differ.</>}
      </p>
    </SlotFrame>
  );
}

/** reports/routed-exit.json, per pool (src/research-ui.ts RoutedExitUi) */
interface RoutedExitEntry {
  kind: "pool" | "token"; measuredAt: string; sizeUsd: number; eps: number;
  allUsd: number | null; dlmmUsd: number | null; noDlmmUsd: number | null; poolOnlyUsd: number | null;
  share: number | null; shareNote: string | null; venues: string[]; otherDlmmPools: number;
  needsThisPool: { verdict: string; why: string } | null; tokenPools: Array<{ name: string; q: number | null }>;
  cohort: { measured: number; tokens: number; cut80Tokens: number; cut80QLe1Tokens: number; medianShare: number | null } | null;
}
const isRouted = (d: ResearchEntry): d is ResearchEntry & RoutedExitEntry => (d.kind === "pool" || d.kind === "token") && Array.isArray(d.venues);
const pc = (x: number | null) => (x === null ? "—" : `${Math.round(Math.min(1, x) * 100)}%`);
const when = (iso: string) => { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "—"; };

/**
 * "Is this pool the exit?": the same sale quoted by Jupiter across every venue it routes, against this pool
 * alone (demo pools, kind "pool") or against all Meteora DLMM pools of the token (scanned pools, kind "token").
 * When the pool is most of the exit, its Exit Quorum is the seller's; when other venues carry the sale, a
 * seller can route around a withdrawal here.
 */
export function RoutedExitSlot({ data }: { pool: string; data: ResearchEntry | null }) {
  if (!data) return null;
  if (!isRouted(data)) return <SlotFrame id="routed-exit" title="Is this pool the exit?" sub="The same sale routed by Jupiter across every venue, next to this pool alone."><Entry data={data} /></SlotFrame>;
  const d = data;
  const size = usd(d.sizeUsd), e = `${Math.round(d.eps * 100)}%`;
  const v = d.needsThisPool?.verdict;
  const lead = d.kind === "pool"
    ? v === "no" ? <><b>A {size} sale doesn't depend on this pool.</b> Jupiter routes it through other venues: without any Meteora DLMM pool they still take {usd(d.noDlmmUsd)} within {e}. This pool alone is {pc(d.share)} of the routed exit.</>
      : v?.startsWith("yes") ? <><b>This pool is the exit for a {size} sale.</b> Without Meteora DLMM, other venues take only {usd(d.noDlmmUsd)} within {e}, so the LP wallets counted here can stop the sale.</>
      : v === "no route takes it" ? <><b>No route takes a {size} sale within {e}.</b> All venues together take {usd(d.allUsd)}.</>
      : <>Jupiter's routed exit: {usd(d.allUsd)} within {e}.</>
    : d.share !== null && d.share >= 0.8 ? <><b>Meteora DLMM is this token's exit.</b> Its pools alone take {usd(d.dlmmUsd)}, {pc(d.share)} of what Jupiter can sell within {e} across every venue. If DLMM liquidity is withdrawn, other venues can't carry the sale.</>
      : <><b>Meteora DLMM pools carry {pc(d.share)} of this token's routed exit.</b> Jupiter sells {usd(d.allUsd)} within {e} across every venue; a seller can route around part of a withdrawal here.</>;
  const rows: Array<[string, string]> = d.kind === "pool"
    ? [["This pool alone (same price floor)", usd(d.poolOnlyUsd)], ["All venues Jupiter routes", usd(d.allUsd)], ["Meteora DLMM pools only", usd(d.dlmmUsd)], ["Every venue except Meteora DLMM", usd(d.noDlmmUsd)]]
    : [["All venues Jupiter routes", usd(d.allUsd)], ["Meteora DLMM pools only", usd(d.dlmmUsd)], ["DLMM share of the exit", pc(d.share)]];
  return (
    <SlotFrame id="routed-exit" title="Is this pool the exit?" sub={`Exit Quorum counts the LP wallets of one pool. A seller can also route through other venues, so we asked Jupiter for the largest sale within ${e} of its small-size price, with and without Meteora DLMM.`}>
      <p className="research-lead">{lead}</p>
      {d.kind === "pool" && d.share !== null && (
        <div className="routed-bar" role="img" aria-label={`This pool is ${pc(d.share)} of the routed exit`}>
          <span style={{ width: `${Math.min(100, Math.max(2, d.share * 100))}%` }} />
        </div>
      )}
      <dl className="kvlist">{rows.map(([k, val]) => <div key={k}><dt>{k}</dt><dd>{val}</dd></div>)}</dl>
      <p className="note">
        {d.venues.length > 0 && <>Venues Jupiter used: {d.venues.join(", ")}. </>}
        {d.otherDlmmPools > 0 && <>{d.otherDlmmPools} other Meteora DLMM pool{d.otherDlmmPools === 1 ? "" : "s"} of this token in the route. </>}
        {d.kind === "token" && <>Measured per token, not per pool{d.tokenPools.length > 0 ? `; also scanned: ${d.tokenPools.map((p) => `${p.name} (Q ${p.q ?? "∞"})`).join(", ")}` : ""}. </>}
        {d.shareNote && <>{d.shareNote}. </>}
        Jupiter quotes taken {when(d.measuredAt)}; routes and depth change by the minute. Only venues Jupiter indexes count.
      </p>
      {d.cohort && (
        <p className="note">
          Across {d.cohort.measured} tokens from the latest scan, Meteora DLMM is at least 80% of the routed exit for {d.cohort.cut80Tokens}; {d.cohort.cut80QLe1Tokens} of those have a pool with Exit Quorum 1 or less. Median DLMM share: {pc(d.cohort.medianShare)}.
        </p>
      )}
    </SlotFrame>
  );
}
