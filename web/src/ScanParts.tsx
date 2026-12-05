/**
 * Pieces of the market scan page: the Exit Quorum distribution bar, the compact table with an
 * expandable details row and band headers, and the retained-depth chart. Rows come from scan-model.ts.
 */
import { Fragment, useState, type ReactNode } from "react";
import { pct, quorumText, short, usd } from "./format";
import type { AssetTag, PoolAssetTags } from "./api";
import { chartBar, chartOrder, disagreement, lpSurvives, readSpan, retained, SALE_CAP, SEGMENTS, type ChartScale, type ScanRow, type Segment } from "./scan-model";

/** Precise definitions behind the plain column labels (header tooltips and the table footnote). */
/** Precise definitions, without their label; tip() puts the label in front. */
export const DEFS = {
  reserve: "the USD value of both tokens in the pool, at every price. Most of it is usually not sellable into within the discount.",
  q: "the fewest LP wallets whose withdrawal makes this sale breach the max average discount. Exact, over every set of wallets.",
  now: "the largest sale of the base token whose average price, fees included, stays within the max discount of the active-bin price, with every LP present.",
  worst1: "the exact minimum of that depth over every single LP wallet's withdrawal.",
  retained: "sellable after the worst 1 withdrawal ÷ sellable now.",
  stress: "the usual heuristic. It removes the LPs with the most sell-side liquidity at bin prices, one by one, instead of searching every set.",
  coverage: "the share of the sell-side liquidity attributed to the positions (wallets) that can withdraw it. ⚠ marks bins where position shares and bin supply do not reconcile.",
};

export const tip = (label: string, def: string) => `${label}: ${def.charAt(0).toUpperCase()}${def.slice(1)}`;
const Th = ({ children, def, className }: { children: string; def: string; className?: string }) => (
  <th className={className} title={tip(children, def)}><span className="th-tip">{children}</span></th>
);

/** Exit Quorum as a count of withdrawals, not a rating: no checkmark, no green. */
/** sub: undefined = the default line; null = none (a band header above says it); a string = that line */
export function QCell({ q, bounds, sub: subIn }: { q: number | null | undefined; bounds?: { low: number | null; high: number | null } | null; sub?: string | null }) {
  if (q === undefined) return <span className="muted">—</span>;
  const sub = subIn !== undefined ? subIn : q === 0 ? "sale exceeds depth now" : q === null ? "no withdrawal set breaks it" : q === 1 ? "one wallet can break it" : "withdrawals to break";
  const range = bounds && bounds.low !== bounds.high ? `${quorumText(bounds.low)}–${quorumText(bounds.high)}` : null;
  const flag = q === 0 || q === 1;
  return (
    <span className={`qcell${flag ? " flag" : ""}`} title={range ? `Across the four ownership scenarios Q ranges ${range}` : undefined}>
      <span className="qcell-n">{flag && <span className={`qmark ${q === 0 ? "critical" : "serious"}`} aria-hidden>!</span>}{quorumText(q)}{range && <span className="qcell-range"> ({range})</span>}</span>
      {sub && <span className="qcell-sub">{sub}</span>}
    </span>
  );
}

/**
 * Share of sellable depth left after the worst single withdrawal, with a tick at the sale (sale ÷ depth now).
 * A fill that ends left of the tick means one withdrawal leaves less than the sale; the fill also turns the
 * "serious" colour and the label says so to screen readers, so the tick is not the only cue.
 */
function Retained({ r, sizeUsd }: { r: ScanRow; sizeUsd?: number }) {
  const f = retained(r);
  if (f === null) return <span className="muted">—</span>;
  const sale = sizeUsd ? sizeUsd / r.depthUsd! : null;
  const under = sizeUsd !== undefined && r.worst1Usd! < sizeUsd;
  const left = `${pct(f, 0)} of sellable depth survives the worst single withdrawal (${usd(r.worst1Usd)} left)${sizeUsd ? under ? `, less than your ${usd(sizeUsd)} sale` : `, enough for your ${usd(sizeUsd)} sale` : ""}`;
  return (
    <span className={`meter${under ? " under" : ""}`} title={left}>
      <span className="meter-track" aria-hidden>
        <span className="meter-fill" style={{ width: `${f * 100}%` }} />
        {sale !== null && sale <= 1 && <span className="meter-sale" style={{ left: `${sale * 100}%` }} />}
      </span>
      <span className="meter-val">{pct(f, 0)}</span>
      {sizeUsd !== undefined && <span className="sr-only">{under ? `, less than the ${usd(sizeUsd)} sale` : `, covers the ${usd(sizeUsd)} sale`}</span>}
    </span>
  );
}

function Verdict({ r }: { r: ScanRow }) {
  const d = disagreement(r);
  if (d === "decision") return <span className="overstated">Wrong answer: it says the sale survives {lpSurvives(r)} withdrawal{lpSurvives(r) === "1" ? "" : "s"}; the exact worst case breaks it with {r.q}.</span>;
  if (d === "numerical") return <span>Same answer about the sale, but it overstates the depth left after one exit: {usd(r.naive1Usd)} vs {usd(r.worst1Usd)}.</span>;
  if (d === "unresolved") return <span className="muted">Unresolved: it finds no break within its {r.lpKMax ?? "?"}-removal search limit, and the exact worst case needs {r.q}, beyond that limit. Neither answer contradicts the other as far as it looked.</span>;
  if (d === "agree") return <span className="muted">Agrees with the exact worst case here.</span>;
  return <span className="muted">Not recorded for this row.</span>;
}

function Details({ r, href, live }: { r: ScanRow; href: string; live: boolean }) {
  const items: Array<[string, ReactNode, string?, string?]> = [
    ["CoinGecko reserve", usd(r.reserveUsd), tip("CoinGecko reserve", DEFS.reserve), "only-sm"],
    ["After worst 1 withdrawal", usd(r.worst1Usd), tip("After worst 1 withdrawal", DEFS.worst1), "only-sm"],
    ...(live ? [["24h volume", usd(r.volume24hUsd)] as [string, ReactNode]] : []),
    ["LP wallets", r.controllers ?? "—"],
    ...(live ? [["Largest LP", pct(r.topShare)] as [string, ReactNode]] : []),
    ...(live ? [["Ownership coverage", <>{pct(r.attributedFraction)}{r.reconciled === false ? " ⚠" : ""}</>, tip("Ownership coverage", DEFS.coverage)] as [string, ReactNode, string]] : []),
    ...(live && r.readAt ? [["Read from Solana", hms(r.readAt), "Each pool of a live scan is its own read; this is when this pool's positions were read"] as [string, ReactNode, string]] : []),
    ...(live && r.ms !== undefined ? [["Computed in", `${(r.ms / 1000).toFixed(1)} s`, "Time from request to answer for this pool, measured in your browser"] as [string, ReactNode, string]] : []),
    ["Largest-LP stress test", r.lpQ === undefined ? "—" : <>{r.lpQ === null ? `no break within ${r.lpKMax ?? "?"} removals` : `breaks the sale after ${r.lpQ} removal${r.lpQ === 1 ? "" : "s"}`}{r.naive1Usd != null ? <> · leaves {usd(r.naive1Usd)} after 1</> : null}</>, tip("Largest-LP stress test", DEFS.stress)],
  ];
  return (
    <div className="row-details">
      <dl>
        {items.map(([k, v, tip, cls]) => (
          <div key={k} className={cls}><dt title={tip}>{k}</dt><dd>{v}</dd></div>
        ))}
      </dl>
      <p className="verdict"><b>Stress test vs exact:</b> <Verdict r={r} /></p>
      <a className="link-pill" href={href}>Open full analysis →</a>
    </div>
  );
}

/** A run of table rows under an optional header row; each row carries its rank in the whole order. */
export interface TableSection { key: string; head?: ReactNode; rows: Array<{ r: ScanRow; rank: number }>; foot?: ReactNode }

/** the tag of the token being sold (the row's base), matched by symbol; the pool's base token if neither matches */
export function soldTag(r: ScanRow, t?: PoolAssetTags): AssetTag | null {
  if (!t) return null;
  return t.quote.symbol === r.base && t.base.symbol !== r.base ? t.quote.tag : t.base.tag;
}
/** kinds whose holders have an exit outside Solana pools: only these get a tag in the table */
export const taggedKind = (t: AssetTag | null): t is AssetTag => !!t && (t.kind === "tokenized-stock" || t.kind === "tokenized-asset" || t.kind === "bridged");
export const OTHER_EXITS: Record<"tokenized-stock" | "tokenized-asset" | "bridged", string> = {
  "tokenized-stock": "Depending on its issuer's terms, which TailDrop does not check, it may have exits outside this pool.",
  "tokenized-asset": "Depending on its issuer's terms, which TailDrop does not check, it may have exits outside this pool.",
  bridged: "A coin from another chain can also be moved back to its home chain and sold there.",
};
export function AssetTagChip({ tag }: { tag: AssetTag | null }) {
  if (!taggedKind(tag)) return null;
  // older servers send no evidence field
  const evidence = tag.evidence ? ` Evidence: ${tag.evidence}.` : "";
  const title = `${tag.label}. ${tag.why.replace(/\.$/, "")}.${evidence} ${OTHER_EXITS[tag.kind as keyof typeof OTHER_EXITS]} Exit Quorum measures selling through this Solana pool; other exits are not modeled.`;
  return <span className={`asset-tag k-${tag.kind}`} title={title}>{tag.label}</span>;
}

/** what the stress test says about the sale, as a short line under Q */
const stressLine = (r: ScanRow) => r.lpQ === undefined ? null : r.lpQ === null ? `stress test: no break within ${r.lpKMax ?? "?"}` : `stress test: breaks at ${r.lpQ}`;

/**
 * Pool · Reserve · Exit Quorum · Sellable now · After worst 1 withdrawal · Retained, and a details
 * row per pool. Reserve and "after" fold into the details row on a phone.
 * - rows: one plain list, ranked 1…n; sections: grouped rows under header rows (the grouped
 *   ranking), each row keeping its rank in the whole order;
 * - plainQ: the section header already says what Q means, so the cell shows only the number;
 * - note: "stress" adds the stress test's answer under Q; "gap" the share of the reserve under depth.
 */
export function ScanTable({ rows, sections, href, live, empty, plainQ, note, sizeUsd, tags }: {
  rows?: ScanRow[]; sections?: TableSection[]; href: (r: ScanRow) => string; live: boolean; empty?: string;
  /** asset kind per pool (/api/asset-tags); a tag shows on tokenized and bridged tokens */
  tags?: Record<string, PoolAssetTags>;
  /** the sale the rows were computed at: draws the sale tick on the Retained meter */
  sizeUsd?: number;
  plainQ?: boolean; note?: "stress" | "gap";
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const parts: TableSection[] = sections ?? [{ key: "all", rows: (rows ?? []).map((r, i) => ({ r, rank: i + 1 })) }];
  const total = parts.reduce((s, p) => s + p.rows.length, 0);
  // CoinGecko's reserves are withheld once a recorded read is over 24 h old (src/cg-retention.ts): then the column goes
  const showReserve = parts.some((p) => p.rows.some(({ r }) => (r.reserveUsd ?? 0) > 0));
  const cols = showReserve ? 8 : 7;
  const line = ({ r, rank }: { r: ScanRow; rank: number }) => {
    const isOpen = open.has(r.pool);
    const name = (
      <span className="pair"><a href={href(r)} onClick={(e) => e.stopPropagation()}><b>{r.base}</b> <span className="q">/ {r.quote}</span></a><AssetTagChip tag={soldTag(r, tags?.[r.pool])} /><span className="pair-sub">{short(r.pool)}</span></span>
    );
    if (r.error) return (
      <tr key={r.pool}><td className="rank">{rank}</td><td><div className="token-cell">{name}</div></td><td colSpan={cols - 2} className="muted err-cell">Not computed: {r.error}</td></tr>
    );
    const share = note === "gap" && r.depthUsd != null && (r.reserveUsd ?? 0) > 0 ? r.depthUsd / r.reserveUsd! : null;
    return (
      <Fragment key={r.pool}>
        <tr className={`click${isOpen ? " open" : ""}`} onClick={() => toggle(r.pool)}>
          <td className="rank">{rank}</td>
          <td><div className="token-cell">{name}</div></td>
          {showReserve && <td className="r col-opt">{usd(r.reserveUsd)}</td>}
          <td className="r"><QCell q={r.q} bounds={live ? r.bounds : undefined} sub={plainQ ? null : note === "stress" ? stressLine(r) : undefined} /></td>
          <td className="r">{usd(r.depthUsd)}{share !== null && <span className="cell-sub">{pct(share, share < 0.01 ? 2 : 1)} of reserve</span>}</td>
          <td className="r col-opt">{usd(r.worst1Usd)}</td>
          <td className="r"><Retained r={r} sizeUsd={sizeUsd} /></td>
          <td className="xcol">
            <button className="xbtn" aria-expanded={isOpen} aria-label={`${isOpen ? "Hide" : "Show"} details for ${r.base}/${r.quote}`} onClick={(e) => { e.stopPropagation(); toggle(r.pool); }}>
              <svg viewBox="0 0 16 16" aria-hidden><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
          </td>
        </tr>
        {isOpen && <tr className="details-row"><td colSpan={cols}><Details r={r} href={href(r)} live={live} /></td></tr>}
      </Fragment>
    );
  };
  return (
    <table className="scan-table">
      <thead><tr>
        <th className="rank">#</th><th>Pool</th>
        {showReserve && <Th className="r col-opt" def={DEFS.reserve}>Reserve</Th>}
        <Th className="r" def={DEFS.q}>Exit Quorum</Th>
        <Th className="r" def={DEFS.now}>Sellable now</Th>
        <Th className="r col-opt" def={DEFS.worst1}>After worst 1 withdrawal</Th>
        <Th className="r" def={DEFS.retained}>Retained</Th>
        <th className="xcol"><span className="sr-only">Details</span></th>
      </tr></thead>
      {total === 0 && empty && <tbody><tr><td colSpan={cols} className="empty">{empty}</td></tr></tbody>}
      {parts.map((p) => (
        <tbody key={p.key}>
          {p.head && <tr className="band-row"><th colSpan={cols} scope="rowgroup">{p.head}</th></tr>}
          {p.rows.map(line)}
          {p.foot && <tr className="band-foot"><td colSpan={cols}>{p.foot}</td></tr>}
        </tbody>
      ))}
    </table>
  );
}

const hms = (iso: string) => `${new Date(iso).toISOString().slice(11, 19)} UTC`;
const SCALES: Array<{ key: ChartScale; label: string }> = [
  { key: "pct", label: "% of depth retained" },
  { key: "abs", label: "Depth remaining ($)" },
  { key: "sale", label: "Depth vs the sale" },
];

/**
 * Before/after per pool on one of three scales (scan-model.ts chartBar): each bar normalized to its own
 * depth now, all bars on one dollar scale, or depth in multiples of the sale. The light track is the
 * depth now, the dark fill what survives the worst single withdrawal, the tick the sale. Each row
 * carries its own read time: a live scan reads one pool after another.
 */
export function RetainedChart({ rows, sizeUsd }: { rows: ScanRow[]; sizeUsd: number }) {
  const [scale, setScale] = useState<ChartScale>("pct");
  const [hover, setHover] = useState<string | null>(null);
  const data = chartOrder(rows, scale);
  if (!data.length) return null;
  const maxDepth = Math.max(...data.map((r) => r.depthUsd!));
  const seen = new Map<string, number>();
  for (const r of data) seen.set(`${r.base}/${r.quote}`, (seen.get(`${r.base}/${r.quote}`) ?? 0) + 1);
  const span = readSpan(data);
  const times = (x: number) => `${x >= 10 ? Math.round(x) : x >= 0.1 ? x.toFixed(1) : x > 0 ? x.toFixed(2) : "0"}×`;
  return (
    <section className="retained-chart" aria-label="Sellable depth before and after the worst single withdrawal">
      <h2>How much sellable depth survives one withdrawal?</h2>
      <div className="pill-tabs rc-scale" role="group" aria-label="Chart scale">
        {SCALES.map((x) => <button key={x.key} type="button" className={`pill-tab${scale === x.key ? " active" : ""}`} aria-pressed={scale === x.key} onClick={() => setScale(x.key)}>{x.label}</button>)}
      </div>
      <p className="sub">
        {scale === "pct" ? <>Each bar is one pool, scaled to its own depth now, so a small pool and a deep one look alike. </>
          : scale === "abs" ? <>Every bar on one dollar scale: the full width is the deepest pool's {usd(maxDepth)} sellable now. Deepest first. </>
          : <>Depth in multiples of your sale; the tick is 1× (the sale itself), the full width {SALE_CAP}×, and deeper pools are cut off (»). Least left after one exit first. </>}
        <span className="key key-now" aria-hidden /> sellable now, <span className="key key-after" aria-hidden /> after the worst single LP withdrawal, <span className="key key-sale" aria-hidden /> your {usd(sizeUsd)} sale.
        A fill that ends left of the tick means one withdrawal already breaks the sale.
        {span && <> Each pool is its own read from Solana{span.n > 1 ? <>, between {hms(span.first)} and {hms(span.last)}</> : <> at {hms(span.first)}</>}: the bars are not one snapshot.</>}
      </p>
      <ol className="rc-rows">
        {data.map((r) => {
          const f = retained(r)!;
          const b = chartBar(r, scale, sizeUsd, maxDepth)!;
          const label = `${r.base}/${r.quote}: ${usd(r.depthUsd)} sellable now, ${usd(r.worst1Usd)} after the worst single withdrawal (${pct(f, 0)} retained, ${times(r.worst1Usd! / sizeUsd)} the sale); Exit Quorum ${quorumText(r.q)}${r.readAt ? `; read ${hms(r.readAt)}` : ""}.`;
          const val = scale === "pct" ? pct(f, 0) : scale === "abs" ? usd(r.worst1Usd) : times(r.worst1Usd! / sizeUsd);
          return (
            <li key={r.pool} className={`rc-row${hover === r.pool ? " hover" : ""}`} tabIndex={0} aria-label={label}
              onMouseEnter={() => setHover(r.pool)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(r.pool)} onBlur={() => setHover(null)}>
              <span className="rc-name"><b>{r.base}</b><span className="muted"> / {r.quote}</span>{seen.get(`${r.base}/${r.quote}`)! > 1 && <span className="faint small"> {short(r.pool, 3)}</span>}
                {r.readAt && <span className="rc-read" title="When this pool was read from Solana">{hms(r.readAt).slice(0, 8)}</span>}</span>
              <span className="rc-bar">
                <span className="rc-track" style={{ width: `${b.now * 100}%` }} />
                <span className="rc-fill" style={{ width: `${b.after * 100}%` }} />
                {b.clipped && <span className="rc-clip" aria-hidden>»</span>}
                {b.sale !== null && <span className="rc-sale" style={{ left: `${b.sale * 100}%` }} />}
              </span>
              <span className="rc-vals"><span className="rc-usd">{usd(r.depthUsd)} → {usd(r.worst1Usd)}</span><b>{val}</b></span>
              {hover === r.pool && (
                <span className="tooltip rc-tip" role="presentation">
                  <span className="tt-title">{r.base} / {r.quote}</span>
                  <span className="tt-row">Sellable now<b>{usd(r.depthUsd)}</b></span>
                  <span className="tt-row">After worst 1 withdrawal<b>{usd(r.worst1Usd)}</b></span>
                  <span className="tt-row">Retained<b>{pct(f, 0)}</b></span>
                  <span className="tt-row">Left vs your {usd(sizeUsd)} sale<b>{times(r.worst1Usd! / sizeUsd)}</b></span>
                  <span className="tt-row">Exit Quorum<b>{quorumText(r.q)}</b></span>
                  {r.readAt && <span className="tt-row">Read from Solana<b>{hms(r.readAt)}</b></span>}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** q: the Exit Quorum (tooltips); label: the same in words, shown on the bar */
const SEG_TEXT: Record<Segment, { q: string; label: string; more: string }> = {
  "0": { q: "0", label: "too shallow now", more: " even with every LP" },
  "1": { q: "1", label: "1 wallet", more: " stops the sale" },
  "2-3": { q: "2–3", label: "2–3 wallets", more: "" },
  "4-9": { q: "4–9", label: "4–9 wallets", more: "" },
  "10+": { q: "10+", label: "10+ wallets", more: "" },
};

/**
 * Every computed pool in one bar, split by Exit Quorum: how many can't take the sale, break with one
 * withdrawal, and so on. Each segment filters the table; picking it again clears the filter.
 * Counts of withdrawals, not ratings: no green.
 */
export function QDistribution({ counts, active, onPick, sale }: { counts: Record<Segment, number>; active: Segment | null; onPick: (s: Segment | null) => void; sale: string }) {
  const total = SEGMENTS.reduce((s, k) => s + counts[k], 0);
  if (!total) return null;
  return (
    <div className="qdist" role="group" aria-label={`Pools by Exit Quorum for a ${sale}; pick a band to filter the table`}>
      {SEGMENTS.map((k) => counts[k] > 0 && (
        <button key={k} type="button" className={`qd-seg s-${k}`} style={{ flexGrow: counts[k] }} aria-pressed={active === k}
          title={`Exit Quorum ${SEG_TEXT[k].q}: ${counts[k]} of ${total} pools (${pct(counts[k] / total, 0)}). ${active === k ? "Click to clear the filter." : "Click to show only these pools."}`}
          onClick={() => onPick(active === k ? null : k)}>
          <span className="qd-n">{counts[k]}</span>
          <span className="qd-l"><span className="qd-q"><span className="qd-long">{SEG_TEXT[k].label}</span><span className="qd-short">{SEG_TEXT[k].q}</span></span><span className="qd-t">{SEG_TEXT[k].more}</span></span>
        </button>
      ))}
    </div>
  );
}
