/**
 * Pieces of the market scan page: the compact table with an expandable details row, the
 * retained-depth chart and the findings strip. Rows come from scan-model.ts.
 */
import { Fragment, useState, type ReactNode } from "react";
import { pct, quorumText, short, usd } from "./format";
import { disagreement, lpSurvives, retained, type Finding, type ScanRow } from "./scan-model";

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
export function QCell({ q, bounds }: { q: number | null | undefined; bounds?: { low: number | null; high: number | null } | null }) {
  if (q === undefined) return <span className="muted">—</span>;
  const sub = q === 0 ? "sale exceeds depth now" : q === null ? "no withdrawal set breaks it" : q === 1 ? "one wallet can break it" : "withdrawals to break";
  const range = bounds && bounds.low !== bounds.high ? `${quorumText(bounds.low)}–${quorumText(bounds.high)}` : null;
  const flag = q === 0 || q === 1;
  return (
    <span className={`qcell${flag ? " flag" : ""}`} title={range ? `Across the four ownership scenarios Q ranges ${range}` : undefined}>
      <span className="qcell-n">{flag && <span className={`qmark ${q === 0 ? "critical" : "serious"}`} aria-hidden>!</span>}{quorumText(q)}{range && <span className="qcell-range"> ({range})</span>}</span>
      <span className="qcell-sub">{sub}</span>
    </span>
  );
}

function Retained({ r }: { r: ScanRow }) {
  const f = retained(r);
  if (f === null) return <span className="muted">—</span>;
  return (
    <span className="meter" title={`${pct(f, 0)} of sellable depth survives the worst single withdrawal`}>
      <span className="meter-track"><span className="meter-fill" style={{ width: `${f * 100}%` }} /></span>
      <span className="meter-val">{pct(f, 0)}</span>
    </span>
  );
}

function Verdict({ r }: { r: ScanRow }) {
  const d = disagreement(r);
  if (d === "decision") return <span className="overstated">Wrong answer: it says the sale survives {lpSurvives(r)} withdrawal{lpSurvives(r) === "1" ? "" : "s"}; the exact worst case breaks it with {r.q}.</span>;
  if (d === "numerical") return <span>Same answer about the sale, but it overstates the depth left after one exit: {usd(r.naive1Usd)} vs {usd(r.worst1Usd)}.</span>;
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
    ["HHI", r.hhi === undefined ? "—" : Math.round(r.hhi).toLocaleString()],
    ...(live ? [["Ownership coverage", <>{pct(r.attributedFraction)}{r.reconciled === false ? " ⚠" : ""}</>, tip("Ownership coverage", DEFS.coverage)] as [string, ReactNode, string]] : []),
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

/**
 * Pool · Reserve · Exit Quorum · Sellable now · After worst 1 withdrawal · Retained, and a details
 * row per pool. Reserve and "after" fold into the details row on a phone.
 */
export function ScanTable({ rows, href, live, empty }: { rows: ScanRow[]; href: (r: ScanRow) => string; live: boolean; empty?: string }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <table className="scan-table">
      <thead><tr>
        <th className="rank">#</th><th>Pool</th>
        <Th className="r col-opt" def={DEFS.reserve}>Reserve</Th>
        <Th className="r" def={DEFS.q}>Exit Quorum</Th>
        <Th className="r" def={DEFS.now}>Sellable now</Th>
        <Th className="r col-opt" def={DEFS.worst1}>After worst 1 withdrawal</Th>
        <Th className="r" def={DEFS.retained}>Retained</Th>
        <th className="xcol"><span className="sr-only">Details</span></th>
      </tr></thead>
      <tbody>
        {rows.length === 0 && empty && <tr><td colSpan={8} className="empty">{empty}</td></tr>}
        {rows.map((r, i) => {
          const isOpen = open.has(r.pool);
          const name = (
            <span className="pair"><a href={href(r)} onClick={(e) => e.stopPropagation()}><b>{r.base}</b> <span className="q">/ {r.quote}</span></a><span className="pair-sub">{short(r.pool)}</span></span>
          );
          if (r.error) return (
            <tr key={r.pool}><td className="rank">{i + 1}</td><td><div className="token-cell">{name}</div></td><td colSpan={6} className="muted err-cell">Not computed: {r.error}</td></tr>
          );
          return (
            <Fragment key={r.pool}>
              <tr className={`click${isOpen ? " open" : ""}`} onClick={() => toggle(r.pool)}>
                <td className="rank">{i + 1}</td>
                <td><div className="token-cell">{name}</div></td>
                <td className="r col-opt">{usd(r.reserveUsd)}</td>
                <td className="r"><QCell q={r.q} bounds={live ? r.bounds : undefined} /></td>
                <td className="r">{usd(r.depthUsd)}</td>
                <td className="r col-opt">{usd(r.worst1Usd)}</td>
                <td className="r"><Retained r={r} /></td>
                <td className="xcol">
                  <button className="xbtn" aria-expanded={isOpen} aria-label={`${isOpen ? "Hide" : "Show"} details for ${r.base}/${r.quote}`} onClick={(e) => { e.stopPropagation(); toggle(r.pool); }}>
                    <svg viewBox="0 0 16 16" aria-hidden><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  </button>
                </td>
              </tr>
              {isOpen && <tr className="details-row"><td colSpan={8}><Details r={r} href={href(r)} live={live} /></td></tr>}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

/**
 * Before/after per pool, each normalized to its own depth now: the light track is the depth now
 * (100%), the dark fill what survives the worst single withdrawal, the tick the sale.
 */
export function RetainedChart({ rows, sizeUsd }: { rows: ScanRow[]; sizeUsd: number }) {
  const data = rows.filter((r) => retained(r) !== null).sort((a, b) => retained(a)! - retained(b)! || (b.depthUsd ?? 0) - (a.depthUsd ?? 0));
  const [hover, setHover] = useState<string | null>(null);
  if (!data.length) return null;
  const seen = new Map<string, number>();
  for (const r of data) seen.set(`${r.base}/${r.quote}`, (seen.get(`${r.base}/${r.quote}`) ?? 0) + 1);
  return (
    <section className="retained-chart" aria-label="Sellable depth before and after the worst single withdrawal">
      <h2>How much sellable depth survives one withdrawal?</h2>
      <p className="sub">
        Each bar is one pool, scaled to its own depth now. <span className="key key-now" aria-hidden /> sellable now (100%),{" "}
        <span className="key key-after" aria-hidden /> after the worst single LP withdrawal, <span className="key key-sale" aria-hidden /> your {usd(sizeUsd)} sale.
        A fill that ends left of the tick means one withdrawal already breaks the sale. Most sensitive first.
      </p>
      <ol className="rc-rows">
        {data.map((r) => {
          const f = retained(r)!;
          const sale = r.depthUsd! > 0 ? sizeUsd / r.depthUsd! : null;
          const label = `${r.base}/${r.quote}: ${usd(r.depthUsd)} sellable now, ${usd(r.worst1Usd)} after the worst single withdrawal (${pct(f, 0)} retained); Exit Quorum ${quorumText(r.q)}.`;
          return (
            <li key={r.pool} className={`rc-row${hover === r.pool ? " hover" : ""}`} tabIndex={0} aria-label={label}
              onMouseEnter={() => setHover(r.pool)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(r.pool)} onBlur={() => setHover(null)}>
              <span className="rc-name"><b>{r.base}</b><span className="muted"> / {r.quote}</span>{seen.get(`${r.base}/${r.quote}`)! > 1 && <span className="faint small"> {short(r.pool, 3)}</span>}</span>
              <span className="rc-bar">
                <span className="rc-track" />
                <span className="rc-fill" style={{ width: `${f * 100}%` }} />
                {sale !== null && sale <= 1 && <span className="rc-sale" style={{ left: `${sale * 100}%` }} />}
              </span>
              <span className="rc-vals"><span className="rc-usd">{usd(r.depthUsd)} → {usd(r.worst1Usd)}</span><b>{pct(f, 0)}</b></span>
              {hover === r.pool && (
                <span className="tooltip rc-tip" role="presentation">
                  <span className="tt-title">{r.base} / {r.quote}</span>
                  <span className="tt-row">Sellable now<b>{usd(r.depthUsd)}</b></span>
                  <span className="tt-row">After worst 1 withdrawal<b>{usd(r.worst1Usd)}</b></span>
                  <span className="tt-row">Lost to one withdrawal<b>{usd(r.depthUsd! - r.worst1Usd!)}</b></span>
                  <span className="tt-row">Your sale<b>{usd(sizeUsd)}{sale !== null && sale > 1 ? " (more than depth now)" : ""}</b></span>
                  <span className="tt-row">Exit Quorum<b>{quorumText(r.q)}</b></span>
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** names shared by more than one pool in a set of rows (three ZEC/SOL pools, say) */
export function sharedNames(rows: ScanRow[]): Set<string> {
  const n = new Map<string, number>();
  for (const r of rows) n.set(`${r.base}/${r.quote}`, (n.get(`${r.base}/${r.quote}`) ?? 0) + 1);
  return new Set([...n].filter(([, c]) => c > 1).map(([k]) => k));
}

function findingText(f: Finding, href: (r: ScanRow) => string, shared: Set<string>): ReactNode {
  const P = ({ r }: { r: ScanRow; href?: unknown }) => <a href={href(r)}><b>{r.base}/{r.quote}</b>{shared.has(`${r.base}/${r.quote}`) && <span className="faint"> ({short(r.pool, 3)})</span>}</a>;
  const [a, b] = f.pools, v = f.values;
  switch (f.key) {
    case "reserveGap":
      return <><P r={a} href={href} />: CoinGecko reserve {usd(v.reserve)}, sellable now {usd(v.depth)}, {pct(v.ratio, v.ratio! < 0.01 ? 2 : 1)} of the reserve.</>;
    case "sensitive":
      return <><P r={a} href={href} /> keeps {pct(v.retained, 0)} of its sellable depth after its worst single withdrawal ({usd(v.depth)} → {usd(v.after)}){v.ties! > 1 ? <>, the deepest of {v.ties} pools that keep {pct(v.retained, 0)}</> : null}.</>;
    case "absLoss":
      return <><P r={a} href={href} /> loses {usd(v.lost)} of sellable depth to one withdrawal ({usd(v.depth)} → {usd(v.after)}).</>;
    case "heuristic":
      return f.kind === "decision"
        ? <><P r={a} href={href} />: the largest-LP stress test says the sale survives {lpSurvives(a)} withdrawals; the exact worst case breaks it with {v.q}.</>
        : <><P r={a} href={href} />: removing the largest LP leaves {usd(v.naive1)}; the worst single withdrawal leaves {usd(v.worst1)}. Same answer about the sale.</>;
    case "quorumInversion":
      return <><P r={a} href={href} /> needs {a.q} withdrawals to break the sale and <P r={b} href={href} /> only {b.q}, yet after one withdrawal {b.base}/{b.quote} keeps {usd(b.worst1Usd)}, {v.ratio!.toFixed(1)}× the {usd(a.worst1Usd)} of {a.base}/{a.quote}.</>;
    case "concentrationInversion":
      return <><P r={a} href={href} /> is less concentrated (HHI {Math.round(a.hhi!).toLocaleString()} vs {Math.round(b.hhi!).toLocaleString()}) but breaks with {a.q} withdrawal{a.q === 1 ? "" : "s"}; <P r={b} href={href} /> needs {b.q}.</>;
  }
}

/** Findings computed from the rows on screen; facts about the layout of liquidity, not verdicts. */
export function FindingsStrip({ items, source, href, shared }: { items: Finding[]; source: ReactNode; href: (r: ScanRow) => string; shared: Set<string> }) {
  if (!items.length) return null;
  return (
    <section className="findings" aria-label="Findings">
      <div className="findings-head">
        <h2>What stands out</h2>
        <span className="muted small">{source}</span>
      </div>
      <ul className="findings-grid">
        {items.map((f) => (
          <li key={f.key} className="finding">
            <span className="finding-title">{f.title}{f.kind === "decision" ? " · wrong answer" : f.kind === "numerical" ? " · overstated depth" : ""}</span>
            <span className="finding-body">{findingText(f, href, shared)}</span>
          </li>
        ))}
      </ul>
      <p className="note">Computed in your browser from the rows below, without any model or AI. These are structural facts about how liquidity was laid out in this snapshot: they say nothing about anyone's intent, and they are not fraud or safety ratings.</p>
    </section>
  );
}
