/**
 * "Who holds the exit": who controls the liquidity a seller can hit, and which wallets the sale
 * depends on.
 *  - Coalition explorer: pick a withdrawal budget k and see that budget's own worst coalition. Each
 *    budget is solved on its own, so the worst k-set need not contain the worst (k−1)-set.
 *  - Exit liquidity chart: sell capacity per net-price bucket, split into the selected coalition,
 *    other providers, unattributed and verified locked liquidity, with the average-price limit τ and
 *    where the sale and the executable depth end after the coalition exits.
 *  - Exit dependency profile: each wallet's own exit (depth lost if it alone withdraws) next to its
 *    share of the sell-side inventory.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Analysis, Bucket, HolderOwner, Holders } from "./api";
import { niceTicks, Tooltip } from "./charts";
import { num, pct, short, touchedBefore, usd, usdTick } from "./format";
import "./holders.css";
import { beforeAfterRows, exitChartRange } from "./holders-model";

type Conv = (x: number) => number | null;

const C_COAL = "var(--series-2)", C_OTHER = "var(--series-1)", C_UNATTR = "var(--hx-unattr)", C_LOCKED = "var(--series-3)";
const SPAN = 0.5; // the chart covers net prices from the reference down to 50% below it (liquidityMap)

function Wallet({ id, programOwned, kind }: { id: string; programOwned?: boolean; kind?: string }) {
  return (
    <span className="addr">
      <a href={`https://solscan.io/account/${id}`} target="_blank" rel="noreferrer" className="mono" title={`${id} on Solscan`}>{short(id, 4)}</a>
      {programOwned && <span className="tag" title="Off-curve address: it has no private key, so it cannot sign as an ordinary wallet. Which program, if any, can authorize its withdrawals is not checked; it may be a vault or strategy acting for many depositors.">off-curve</span>}
      {kind === "limit-order" && <span className="tag">limit orders</span>}
      {kind === "mixed" && <span className="tag">LP + orders</span>}
    </span>
  );
}

const wallets = (k: number) => (k === 1 ? "single wallet" : `${k}-wallet coalition`);

export function HoldersTab({ a, toUsd, sym, qsym }: { a: Analysis; toUsd: Conv; sym: string; qsym: string }) {
  const h = a.holders;
  if (!h) return <LegacyHolders a={a} toUsd={toUsd} />;
  return <HoldersView a={a} h={h} toUsd={toUsd} sym={sym} qsym={qsym} />;
}

function HoldersView({ a, h, toUsd, sym, qsym }: { a: Analysis; h: Holders; toUsd: Conv; sym: string; qsym: string }) {
  const Q = a.quorum;
  // start on the worst single wallet; the Exit Quorum coalition is one click away
  const defaultK = Math.min(1, h.kMax);
  const [k, setK] = useState(defaultK);
  useEffect(() => setK(defaultK), [h, defaultK]);
  const kk = Math.min(k, h.kMax);
  const coal = h.coalitions[kk];
  const byId = useMemo(() => new Map(h.owners.map((o) => [o.id, o])), [h]);
  const money = (x: number | null | undefined) => (x === null || x === undefined ? "—" : toUsd(x) !== null ? usd(toUsd(x)) : `${num(x)} ${sym}`);
  const size = a.params.size;
  const fits = size === null ? null : coal.worstDepth >= size * (1 - 1e-9);
  const prev = kk >= 2 ? h.coalitions[kk - 1] : null;
  const missing = prev ? prev.members.filter((id) => !coal.members.includes(id)) : [];

  return (
    <>
      <section className="panel">
        <h2>Who controls the exit</h2>
        <p className="sub">The {qsym} liquidity a {sym} seller can hit, by net price below the reference, and who could withdraw it. Pick a withdrawal budget to highlight that budget's own worst coalition: the {kk === 1 ? "wallet" : "wallets"} whose exit leaves the least executable depth.
          {a.liquidityMap.aboveReference > 0 && <> {money(a.liquidityMap.aboveReference)} sits above the reference price and is not drawn.</>}</p>
        <div className="hx-explorer">
          <div className="hx-budget">
            <label htmlFor="hx-k">Budget</label>
            <button className="hx-step" onClick={() => setK(Math.max(0, kk - 1))} disabled={kk <= 0} aria-label="Fewer wallets">−</button>
            <input id="hx-k" type="range" min={0} max={h.kMax} step={1} value={kk} onChange={(e) => setK(+e.target.value)} aria-valuetext={kk === 0 ? "no exits" : `${kk} wallets`} />
            <button className="hx-step" onClick={() => setK(Math.min(h.kMax, kk + 1))} disabled={kk >= h.kMax} aria-label="More wallets">+</button>
            <span className="hx-kval" aria-hidden>k={kk}</span>
          </div>
          <div className="hx-jump">
            <button aria-pressed={kk === 0} onClick={() => setK(0)}>No exits</button>
            {h.kMax >= 1 && <button aria-pressed={kk === 1} onClick={() => setK(1)}>Worst single</button>}
            {Q !== null && Q >= 2 && Q <= h.kMax && <button aria-pressed={kk === Q} onClick={() => setK(Q)} title="The budget at which your sale first breaks">Exit Quorum ({Q})</button>}
          </div>
          <p className="hx-summary">
            {kk === 0
              ? <>Everyone stays: <b>{money(h.baselineDepth)}</b> can be sold at an average net price within {pct(a.params.eps, 1)} of the reference.</>
              : <>Worst {wallets(kk)}: <b>{money(coal.worstDepth)}</b> stays executable within {pct(a.params.eps, 1)}, {(() => { const drop = h.baselineDepth > 0 ? 1 - coal.worstDepth / h.baselineDepth : 0; return pct(drop, drop > 0.99 && drop < 1 ? 1 : 0); })()} less than with everyone staying.</>}
            {size !== null && <> Your {money(size)} sale {fits ? <b>still fits</b> : <b>no longer fits</b>}{kk === 0 ? "" : " after this exit"}.</>}
            {Q !== null && Q > h.kMax && <> Exit Quorum is {Q}; budgets up to {h.kMax} are shown.</>}
          </p>
        </div>
        <ExitLiquidity a={a} h={h} k={kk} byId={byId} toUsd={toUsd} sym={sym} />
        {kk >= 1 && <BeforeAfter a={a} h={h} k={kk} byId={byId} toUsd={toUsd} sym={sym} />}
      </section>

      <section className="panel">
          <h2>{kk === 0 ? "Worst coalition" : `Worst ${wallets(kk)}`}</h2>
          <p className="sub">The exact minimizing set for this budget, over every possible set of {kk === 1 ? "one wallet" : `${kk} wallets`}. Members are addresses that can withdraw, not identities or intent.</p>
          {kk === 0 ? <p className="note">Pick a budget of 1 or more to see its coalition.</p> : (
            <div className="hx-members">
              {coal.members.map((id) => {
                const o = byId.get(id);
                return (
                  <div className="hx-member" key={id}>
                    <span className="hx-key" aria-hidden />
                    <Wallet id={id} programOwned={o?.programOwned} kind={o?.kind} />
                    {o && <span className="muted">{pct(o.inventoryShare)} of sell-side {qsym} · alone costs {money(o.depthLost)}{(() => { const t = touchedBefore(o.lastUpdatedAt, a.fetchedAt); return t ? <> · <span title={t.title}>last touched {t.text} before this read</span></> : null; })()}</span>}
                  </div>
                );
              })}
            </div>
          )}
          {kk >= 2 && (
            <p className="hx-nest">
              {missing.length
                ? <><b>Not nested.</b> The worst {kk}-wallet coalition leaves out {missing.map((id) => short(id, 4)).join(", ")} from the worst {wallets(kk - 1)}. Each budget is solved on its own, so a larger coalition need not contain a smaller one.</>
                : <>Here the worst {kk}-wallet coalition contains the worst {wallets(kk - 1)}. That is not guaranteed: each budget is solved on its own.</>}
            </p>
          )}
      </section>
      <DependencyProfile a={a} h={h} coalition={new Set(coal.members)} k={kk} money={money} qsym={qsym} />
    </>
  );
}

/**
 * Before / after: the sell capacity a seller can reach within tolerance with everyone staying, and what
 * remains once the selected coalition withdraws. Same buckets, same scale, one row each; the bars past
 * the "depth ends" price are drawn faint because a sale within ε does not reach them.
 */
function BeforeAfter({ a, h, k, byId, toUsd, sym }: { a: Analysis; h: Holders; k: number; byId: Map<string, HolderOwner>; toUsd: Conv; sym: string }) {
  const { ref, w } = useWidth<HTMLDivElement>();
  const allBuckets: Bucket[] = a.liquidityMap.buckets;
  const ref0 = a.params.refPrice;
  const c0 = h.coalitions[0], ck = h.coalitions[k];
  const dOf = (p: number | null) => (p === null ? null : 1 - p / ref0);
  const range = useMemo(() => exitChartRange(allBuckets.map((b) => b.total), SPAN, [dOf(h.tau), dOf(c0.depthEndPrice), dOf(ck.depthEndPrice)]), [allBuckets, h.tau, c0, ck, ref0]);
  const removed = useMemo(() => {
    const out = new Float64Array(allBuckets.length);
    for (const id of ck.members) {
      const o = byId.get(id);
      if (o) o.buckets.forEach((b, t) => { out[b] += o.bucketCaps[t]; });
    }
    return out;
  }, [ck, byId, allBuckets.length]);
  const W = Math.max(300, Math.round(w || 640));
  const narrow = W < 560;
  const m = { l: narrow ? 46 : 60, r: narrow ? 18 : 12 };
  const plotW = W - m.l - m.r;
  const shownBuckets = allBuckets.slice(0, range.n);
  const g = plotW / Math.max(1, shownBuckets.length) < 6 ? (plotW / shownBuckets.length < 3 ? 3 : 2) : 1;
  const { rows } = useMemo(() => beforeAfterRows(shownBuckets, removed, c0.depthEndPrice, ck.depthEndPrice, g), [shownBuckets, removed, c0, ck, g]);
  const hasUsd = toUsd(1) !== null;
  const conv = (x: number) => toUsd(x) ?? x;
  const fmt = (x: number) => (hasUsd ? usd(conv(x)) : `${num(x)} ${sym}`);
  const yMax = Math.max(...rows.map((r) => conv(r.before)), 0) || 1;
  const RH = narrow ? 70 : 80, gap = 30, top = 18;
  const H = top + RH * 2 + gap + 22;
  const band = plotW / Math.max(1, rows.length);
  const bw = Math.max(1, Math.min(22, band - 2));
  const xOf = (p: number | null) => (p === null ? null : m.l + plotW * Math.min(1, Math.max(0, (1 - p / ref0) / range.dMax)));
  const drop = h.baselineDepth > 0 ? 1 - ck.worstDepth / h.baselineDepth : 0;
  const leave = `the worst ${wallets(k)} withdraws`;
  const panel = (y0: number, label: string, which: "before" | "after", end: number | null) => {
    const ex = xOf(end);
    return (
      <g>
        <text x={m.l} y={y0 - 5} className="axis hx-ba-title">{label}</text>
        <line x1={m.l} x2={W - m.r} y1={y0 + RH} y2={y0 + RH} className="grid" />
        {rows.map((r, i) => {
          const x0 = m.l + i * band + (band - bw) / 2;
          const v = conv(which === "before" ? r.before : r.after), within = which === "before" ? r.inBefore : r.inAfter;
          const hh = (RH * v) / yMax;
          const ghost = which === "after" && r.removed > 0 ? (RH * conv(r.before)) / yMax : 0;
          return (
            <g key={i}>
              {ghost > 0 && <rect x={x0 + 0.5} y={y0 + RH - ghost} width={Math.max(0.5, bw - 1)} height={ghost} className="hx-ba-gone" />}
              {hh > 0 && <rect x={x0} y={y0 + RH - hh} width={bw} height={Math.max(0.5, hh)} className={within ? "hx-ba-in" : "hx-ba-out"} />}
            </g>
          );
        })}
        {ex !== null && <line x1={ex} x2={ex} y1={y0 - 2} y2={y0 + RH} className="depth-line" />}
      </g>
    );
  };
  return (
    <div className="chart-frame hx-ba">
      <div className="label">Before and after {leave}</div>
      <p className="hx-summary">
        Executable depth within {pct(a.params.eps, 1)}: <b>{fmt(h.baselineDepth)}</b> before, <b>{fmt(ck.worstDepth)}</b> after ({pct(drop, drop > 0.99 && drop < 1 ? 1 : 0)} less).
        {" "}Solid bars are sell capacity a sale within tolerance reaches; faint bars lie past where depth ends; outlines show what the coalition takes.
      </p>
      <div className="chart" ref={ref}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={`Sell capacity by net price before and after ${leave}`}>
          {panel(top, "Before: everyone stays", "before", c0.depthEndPrice)}
          {panel(top + RH + gap, `After: ${leave}`, "after", ck.depthEndPrice)}
          {/* a phone keeps every other tick, so the last two labels do not run together */}
          {range.ticks.filter((_, i) => !narrow || i % 2 === 0).map((d) => (
            <text key={d} x={m.l + plotW * (d / range.dMax)} y={H - 6} className="axis" textAnchor={d === 0 ? "start" : d >= range.dMax - 1e-9 ? "end" : "middle"}>{d === 0 ? "ref" : `−${pct(d, 0)}`}</text>
          ))}
        </svg>
      </div>
      <p className="note">Same buckets and scale in both rows; the dotted line is where executable depth ends. Losses are not additive: the coalition's combined effect is solved exactly, not summed from each wallet's own exit.</p>
    </div>
  );
}

/** Element width, for drawing the chart at 1:1 so text stays legible on a phone. */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(640);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, w };
}

type Agg = { priceHigh: number; priceLow: number; total: number; coal: number; other: number; unattributed: number; locked: number; bins: number; first: number; last: number };

function ExitLiquidity({ a, h, k, byId, toUsd, sym }: { a: Analysis; h: Holders; k: number; byId: Map<string, HolderOwner>; toUsd: Conv; sym: string }) {
  const { ref, w } = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<{ x: number; y: number; i: number } | null>(null);
  const [markHover, setMarkHover] = useState<{ x: number; y: number; which: "tau" | "sale" | "depth" } | null>(null);
  const [view, setView] = useState<"chart" | "table">("chart");
  const allBuckets: Bucket[] = a.liquidityMap.buckets;
  const ref0 = a.params.refPrice;
  const coal = h.coalitions[k];
  // the chart ends where the liquidity and the markers do, not at the map's fixed −50%
  const dOf = (p: number | null) => (p === null ? null : 1 - p / ref0);
  const range = useMemo(() => exitChartRange(allBuckets.map((b) => b.total), SPAN, [dOf(h.tau), dOf(coal.saleEndPrice), dOf(coal.depthEndPrice)]),
    [allBuckets, h.tau, coal, ref0]);
  const buckets = allBuckets.slice(0, range.n);
  const XSPAN = range.dMax;
  const beyond = allBuckets.slice(range.n).reduce((s, b) => s + b.total, 0);
  const hasUsd = toUsd(1) !== null;
  const conv = (x: number) => toUsd(x) ?? x;
  const fmt = (x: number) => (hasUsd ? usd(x) : num(x));

  const W = Math.max(300, Math.round(w || 640));
  const narrow = W < 560;
  const H = narrow ? 230 : 260;
  const m = { l: narrow ? 46 : 60, r: narrow ? 18 : 12, t: 14, b: 40 };
  const plotW = W - m.l - m.r;
  // merge display buckets on a narrow screen so bars stay wider than their gaps
  const g = plotW / buckets.length < 6 ? (plotW / buckets.length < 3 ? 3 : 2) : 1;

  const coalPerBucket = useMemo(() => {
    const out = new Float64Array(allBuckets.length);
    for (const id of coal.members) {
      const o = byId.get(id);
      if (!o) continue;
      o.buckets.forEach((b, t) => { out[b] += o.bucketCaps[t]; });
    }
    return out;
  }, [coal, byId, allBuckets.length]);

  const aggregate = (g: number, full = false): Agg[] => {
    const out: Agg[] = [];
    const src = g === 1 && full ? allBuckets : buckets;
    for (let i = 0; i < src.length; i += g) {
      const grp = src.slice(i, i + g);
      const s = (f: (b: Bucket, j: number) => number) => grp.reduce((acc, b, j) => acc + f(b, i + j), 0);
      const total = s((b) => b.total), locked = s((b) => b.locked), unattributed = s((b) => b.unattributed);
      const coalV = Math.min(s((_, j) => coalPerBucket[j]), Math.max(0, total - locked - unattributed));
      out.push({ priceHigh: grp[0].priceHigh, priceLow: grp[grp.length - 1].priceLow, total, locked, unattributed, coal: coalV, other: Math.max(0, total - locked - unattributed - coalV), bins: s((b) => b.bins), first: i, last: i + grp.length - 1 });
    }
    return out;
  };
  const agg = useMemo(() => aggregate(g), [buckets.length, allBuckets, g, coalPerBucket]);
  // the table always lists the display buckets at full resolution
  const rowsFull = useMemo(() => aggregate(1, true), [allBuckets, coalPerBucket]);

  const yMax = Math.max(...agg.map((b) => conv(b.total)), 0) || 1;
  const ticks = niceTicks(yMax, narrow ? 3 : 4);
  const top = ticks[ticks.length - 1];
  const n = agg.length;
  const band = plotW / n;
  const bw = Math.max(1, Math.min(22, band - 2));
  const y = (v: number) => m.t + (H - m.t - m.b) * (1 - v / top);
  const hgt = (v: number) => ((H - m.t - m.b) * v) / top;
  const xOfPrice = (p: number) => {
    const d = 1 - p / ref0;
    return { x: m.l + plotW * Math.min(1, Math.max(0, d / XSPAN)), d, clipped: d > XSPAN ? "right" : d < 0 ? "left" : null };
  };
  const tauX = xOfPrice(h.tau);
  const saleX = coal.saleEndPrice === null ? null : xOfPrice(coal.saleEndPrice);
  const depthX = coal.depthEndPrice === null ? null : xOfPrice(coal.depthEndPrice);
  // the program rounds withdrawals down, so a few raw units per bin stay unattributed: dust, not a category
  const sumTotal = buckets.reduce((s, b) => s + b.total, 0), sumUnattr = buckets.reduce((s, b) => s + b.unattributed, 0);
  const anyLocked = buckets.some((b) => b.locked > 0), anyUnattr = sumTotal > 0 && sumUnattr / sumTotal > 1e-5;
  const unattrDust = sumUnattr > 0 && !anyUnattr;
  const series: Series = [
    ["coal", C_COAL, k === 0 ? "" : `Member of the worst ${wallets(k)}`],
    ["other", C_OTHER, k === 0 ? "Liquidity providers" : "Other liquidity providers"],
    ["unattributed", C_UNATTR, "Unattributed (stays in this view)"],
    ["locked", C_LOCKED, "Verified locked"],
  ];
  const shown = series.filter(([key]) => (key === "coal" ? k > 0 : key === "unattributed" ? anyUnattr : key === "locked" ? anyLocked : true));
  const after = k === 0 ? "everyone stays" : `after the worst ${wallets(k)} exits`;
  const size = a.params.size;
  const bucketPct = (SPAN / allBuckets.length) * g;

  const hb = hover ? agg[hover.i] : null;
  const topHere = useMemo(() => {
    if (!hb) return [];
    const rows: Array<{ o: HolderOwner; v: number }> = [];
    for (const o of byId.values()) {
      let v = 0;
      o.buckets.forEach((b, t) => { if (b >= hb.first && b <= hb.last) v += o.bucketCaps[t]; });
      if (v > 0) rows.push({ o, v });
    }
    return rows.sort((x, y2) => y2.v - x.v).slice(0, 3);
  }, [hb, byId]);
  const members = new Set(coal.members);

  const markText = (which: "tau" | "sale" | "depth") => which === "tau"
    ? <><div className="tt-title">τ, the {pct(a.params.eps, 1)} average-price limit</div><div className="muted" style={{ maxWidth: 260 }}>Net price {pct(tauX.d, 2)} below the reference. The limit is on the sale's <i>average</i> price, not on each unit: bins past this line still count while better-priced bins keep the average at or above τ.</div></>
    : which === "sale"
      ? <><div className="tt-title">Your sale's last unit, {after}</div><div className="muted" style={{ maxWidth: 260 }}>Selling {size === null ? "the sale" : fmt(conv(size))} best price first, the last unit fills at a net price {saleX ? pct(saleX.d, 2) : "—"} below the reference.</div></>
      : <><div className="tt-title">Executable depth ends, {after}</div><div className="muted" style={{ maxWidth: 260 }}>The deepest bin a sale can reach while its average net price stays at τ: {depthX ? pct(depthX.d, 2) : "—"} below the reference. Depth there is {fmt(conv(coal.worstDepth))}.</div></>;

  const marker = (which: "tau" | "sale" | "depth", X: { x: number; clipped: string | null }, cls: string) => (
    <g key={which} onMouseEnter={(e) => {
      const rr = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
      setHover(null);
      setMarkHover({ x: (X.x / W) * rr.width, y: ((m.t + 30) / H) * rr.height, which });
    }} onMouseLeave={() => setMarkHover(null)}>
      <line x1={X.x} x2={X.x} y1={m.t - 4} y2={H - m.b} className={cls} />
      <line x1={X.x} x2={X.x} y1={m.t - 4} y2={H - m.b} className="mark-hit" />
      {X.clipped === "right" && <text x={X.x - 3} y={m.t + 6} className="mark-cap" textAnchor="end">beyond −{pct(XSPAN, 0)} →</text>}
    </g>
  );

  return (
    <div className="chart-frame">
      <div className="chart hx-chart" ref={ref}>
        <div className="hx-view" role="group" aria-label="Show as">
          <button aria-pressed={view === "chart"} onClick={() => setView("chart")}>Chart</button>
          <button aria-pressed={view === "table"} onClick={() => setView("table")}>Table</button>
        </div>
        {view === "table" ? (
          <BucketTable rows={rowsFull} shown={shown} ref0={ref0} conv={conv} fmt={fmt} sym={sym} hasUsd={hasUsd}
            marks={{ tau: h.tau, sale: coal.saleEndPrice, depth: coal.depthEndPrice }} after={after} />
        ) : <>
        <div className="hx-legend" aria-label="Legend">
          {shown.map(([key, color, label]) => (
            <span key={key} className="legend-item"><span className="key-box" style={{ background: color }} />{label}</span>
          ))}
          <span className="legend-item" title={`τ: the ${pct(a.params.eps, 1)} limit is on the sale's average price`}><span className="hx-mark tau" />{pct(tauX.d, 1)} price limit (τ)</span>
          {size !== null && <span className="legend-item" title={saleX ? `Your sale's last unit, ${after}` : `Your sale does not fill, ${after}`}><span className="hx-mark sale" />{saleX ? "Sale ends" : "Sale does not fill"}</span>}
          {depthX && <span className="legend-item" title={`Executable depth ends, ${after}`}><span className="hx-mark depth" />Depth ends</span>}
        </div>
        {(size !== null || depthX) && <p className="hx-ylab">Sale and depth lines: {after}. Hover a line for detail.</p>}
        <p className="hx-ylab">{hasUsd ? `${sym} each bucket can absorb, valued in USD at ${sym}'s price` : `${sym} each bucket can absorb`}</p>
        <div className="plot">
          <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={`Exit liquidity by net price below the reference, worst ${wallets(Math.max(1, k))} highlighted`} onMouseLeave={() => setHover(null)}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={m.l} x2={W - m.r} y1={y(t)} y2={y(t)} className="grid" />
                <text x={m.l - 6} y={y(t)} className="axis" textAnchor="end" dominantBaseline="middle">{hasUsd ? usdTick(t) : num(t)}</text>
              </g>
            ))}
            {agg.map((b, i) => {
              const x0 = m.l + i * band + (band - bw) / 2;
              const segs = shown.map(([key, color]) => [key, color, conv(b[key] as number)] as const).filter(([, , v]) => v > 0);
              let acc = 0;
              return (
                <g key={i} className="bucket" onMouseEnter={(e) => {
                  const rr = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
                  setMarkHover(null);
                  setHover({ x: ((x0 + bw) / W) * rr.width, y: (Math.min(y(conv(b.total)), H - m.b - 60) / H) * rr.height, i });
                }}>
                  <rect x={m.l + i * band} y={m.t} width={band} height={H - m.t - m.b} fill="transparent" />
                  {segs.map(([key, color, v], si) => {
                    const hh = hgt(v);
                    const yTop = y(acc + v);
                    acc += v;
                    const gap = si > 0 && hh > 3 ? 1 : 0;
                    const r = Math.min(3, bw / 2);
                    return si === segs.length - 1 && hh > r + 1 ? (
                      <path key={key} d={`M${x0},${yTop + hh - gap} V${yTop + r} Q${x0},${yTop} ${x0 + r},${yTop} H${x0 + bw - r} Q${x0 + bw},${yTop} ${x0 + bw},${yTop + r} V${yTop + hh - gap} Z`} style={{ fill: color }} />
                    ) : (
                      <rect key={key} x={x0} y={yTop} width={bw} height={Math.max(0.5, hh - gap)} style={{ fill: color }} />
                    );
                  })}
                </g>
              );
            })}
            <line x1={m.l} x2={W - m.r} y1={H - m.b} y2={H - m.b} className="grid" />
            {marker("tau", tauX, "tau-line")}
            {depthX && marker("depth", depthX, "depth-line")}
            {saleX && marker("sale", saleX, "sale-line")}
            {range.ticks.map((d) => (
              <text key={d} x={m.l + plotW * (d / XSPAN)} y={H - m.b + 16} className="axis" textAnchor={d === 0 ? "start" : d >= XSPAN - 1e-9 ? "end" : "middle"}>{d === 0 ? "ref" : `−${pct(d, 0)}`}</text>
            ))}
            <text x={m.l + plotW / 2} y={H - 4} className="axis" textAnchor="middle">Net execution price vs reference (fees included)</text>
          </svg>
          {hb && ref.current && (
            <Tooltip x={hover!.x} y={hover!.y} width={ref.current.clientWidth}>
              <div className="tt-title">−{pct(1 - hb.priceHigh / ref0)} to −{pct(1 - hb.priceLow / ref0)} · {hb.bins} protocol bin{hb.bins === 1 ? "" : "s"}</div>
              <div className="tt-row">Sell capacity <b>{fmt(conv(hb.total))}</b></div>
              {shown.map(([key, color, label]) => (
                <div className="tt-row" key={key}><span className="key-box" style={{ background: color }} />{label}<b>{fmt(conv(hb[key] as number))}</b></div>
              ))}
              {topHere.length > 0 && <>
                <div className="hx-tt-sep" />
                <div className="muted" style={{ fontSize: 11.5 }}>Largest listed providers here</div>
                {topHere.map(({ o, v }) => (
                  <div className="hx-tt-owner" key={o.id}>
                    <span className="key-box" style={{ background: members.has(o.id) ? C_COAL : C_OTHER }} />
                    <span className="mono">{short(o.id, 4)}</span><b>{fmt(conv(v))}</b>
                  </div>
                ))}
              </>}
            </Tooltip>
          )}
          {markHover && ref.current && (
            <Tooltip x={markHover.x} y={markHover.y} width={ref.current.clientWidth}>{markText(markHover.which)}</Tooltip>
          )}
        </div>
        </>}
        <div className="hx-foot">
          <p className="note">{view === "table" ? "Rows" : "Bars"} group the protocol's bins into display buckets {pct(view === "table" ? SPAN / allBuckets.length : bucketPct, 2)} of net price wide; the solver uses every protocol bin.{view === "chart" && range.n < allBuckets.length ? (beyond > 0 ? ` The chart stops at −${pct(XSPAN, 0)}; ${fmt(conv(beyond))} more sits further below the reference (see Table).` : ` The chart stops at −${pct(XSPAN, 0)}: there is no liquidity beyond it.`) : ""} Each {view === "table" ? "row" : "bar"} is the {sym} its bins can absorb from a seller before the price moves on{view === "table" && hasUsd ? `, valued in USD at ${sym}'s price` : ""}.</p>
          <p className="note">
            {anyLocked ? <>Verified locked: {a.coverage.lockedPositions} position{a.coverage.lockedPositions === 1 ? "" : "s"} whose on-chain lock has not expired, modeled as staying. </> : <>No verified locked liquidity on this side. </>}
            {anyUnattr ? <>Unattributed: liquidity no position or order accounts for. It stays in this view; the “unattributed liquidity can leave” scenario treats it as removable.</> : <>{unattrDust ? "Unattributed liquidity is rounding dust only (under 0.001%), so" : "No unattributed liquidity:"} all of it can be withdrawn by an identified wallet.</>}
          </p>
          <p className="note">{view === "table"
            ? <>The τ tag marks the bucket at the average-price limit. The limit is on the sale's average price, so buckets past τ still fill while better-priced ones keep the average at or above it, down to the “depth ends” bucket.</>
            : <>The dashed τ line marks bins whose net price equals the limit. The limit is on the sale's average price, so bins past τ still fill while better-priced bins keep the average at or above it; the dotted line is where that stops.</>}</p>
        </div>
      </div>
    </div>
  );
}

function DependencyProfile({ a, h, coalition, k, money, qsym }: { a: Analysis; h: Holders; coalition: Set<string>; k: number; money: (x: number | null | undefined) => string; qsym: string }) {
  const [sort, setSort] = useState<"loss" | "inventory">("loss");
  const [all, setAll] = useState(false);
  const byLoss = useMemo(() => [...h.owners].sort((x, y) => y.depthLost - x.depthLost || y.quoteValue - x.quoteValue), [h]);
  const rows = sort === "loss" ? byLoss : [...h.owners].sort((x, y) => y.inventoryShare - x.inventoryShare);
  const shown = all ? rows : rows.slice(0, 10);
  const maxLoss = Math.max(...h.owners.map((o) => o.depthLost), 0);
  const maxInv = Math.max(...h.owners.map((o) => o.inventoryShare), 0);
  const largest = [...h.owners].sort((x, y) => y.inventoryShare - x.inventoryShare)[0];
  const critical = byLoss[0];
  const rankOfLargest = largest ? byLoss.indexOf(largest) + 1 : 0;
  const lossPct = (o: HolderOwner) => (h.baselineDepth > 0 ? o.depthLost / h.baselineDepth : 0);
  // older stored reads carry no lastUpdatedAt: the column appears only when some wallet has it
  const hasTouched = h.owners.some((o) => o.lastUpdatedAt != null);
  return (
    <section className="panel">
      <h2>Exit dependency profile</h2>
      <p className="sub">Each wallet's own exit, one at a time: the executable depth lost if it alone withdraws, next to its share of the sell-side {qsym}. Liquidity priced far below the limit adds inventory but little depth.</p>
      {largest && critical && h.controllers > 1 && (
        <p className="note" style={{ marginBottom: 10 }}>
          {largest === critical
            ? <>Here the largest provider ({pct(largest.inventoryShare)} of the inventory) is also the most execution-critical: alone it costs {money(largest.depthLost)} ({pct(lossPct(largest), 0)} of the depth).</>
            : <>The largest provider ({pct(largest.inventoryShare)} of the inventory) ranks {rankOfLargest <= 20 ? `#${rankOfLargest}` : "outside the top 20"} by depth lost. The most execution-critical wallet holds {pct(critical.inventoryShare)} of it, and alone costs {money(critical.depthLost)} ({pct(lossPct(critical), 0)} of the depth).</>}
        </p>
      )}
      <div className="hx-sort" role="group" aria-label="Sort wallets">
        <button aria-pressed={sort === "loss"} onClick={() => setSort("loss")}>By depth lost</button>
        <button aria-pressed={sort === "inventory"} onClick={() => setSort("inventory")}>By inventory</button>
      </div>
      <div className="table-card">
        <div className="table-wrap">
          <table className="hx-dep">
            <thead><tr>
              <th className="rankcell">#</th><th>Wallet</th>
              <th className="r" title="Executable depth lost if this wallet alone withdraws, everyone else staying">Depth lost alone</th>
              <th className="r" title={`Share of all ${qsym} on the sale's side, locked and unattributed included`}>Inventory</th>
              <th className="r hide-sm">Positions</th>
              <th className="hide-sm" title="Positions whose on-chain lock has not expired. Their liquidity is modeled as staying, so it is not counted as this wallet's">Locked</th>
              {hasTouched && <th className="r" title="How long before this read the DLMM program last updated one of this wallet's positions (the position account's lastUpdatedAt). Shown for reads made since this field was kept">Last touched</th>}
            </tr></thead>
            <tbody>
              {shown.map((o, i) => (
                <tr key={o.id} className={coalition.has(o.id) ? "in-coalition" : undefined}>
                  <td className="rankcell">{i + 1}</td>
                  <td className="nowrap">
                    <Wallet id={o.id} programOwned={o.programOwned} kind={o.kind} />
                    {coalition.has(o.id) && <span className="tag" style={{ marginLeft: 6 }} title={`Member of the worst ${wallets(k)}`}>worst {k}</span>}
                  </td>
                  <td className="r"><span className="meter"><span className="meter-val">{money(o.depthLost)}</span><span className="meter-track"><span className="meter-fill loss" style={{ width: `${maxLoss > 0 ? (100 * o.depthLost) / maxLoss : 0}%` }} /></span></span></td>
                  <td className="r"><span className="meter"><span className="meter-val">{pct(o.inventoryShare)}</span><span className="meter-track"><span className="meter-fill inv" style={{ width: `${maxInv > 0 ? (100 * o.inventoryShare) / maxInv : 0}%` }} /></span></span></td>
                  <td className="r hide-sm">{o.positions + o.limitOrders}</td>
                  <td className="hide-sm">{o.lockedPositions ? `${o.lockedPositions} locked` : "none"}</td>
                  {hasTouched && (() => { const t = touchedBefore(o.lastUpdatedAt, a.fetchedAt); return <td className="r nowrap" title={t?.title}>{t ? `${t.text} before` : "—"}</td>; })()}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="table-foot">
          <p className="note">
            Losses are not additive: two wallets leaving together can cost more or less than the sum of their own losses, which is why the coalition explorer solves each budget exactly.
            {" "}Listed: the {Math.min(20, h.controllers)} wallets with the largest single-exit losses, the {Math.min(20, h.controllers)} largest by inventory and every coalition member shown ({h.owners.length} of {h.controllers}).
            {h.owners.length > 10 && <> <button className="linkish" onClick={() => setAll(!all)}>{all ? "Show 10" : `Show all ${h.owners.length}`}</button></>}
          </p>
        </div>
      </div>
    </section>
  );
}

type Series = Array<[keyof Agg, string, string]>;
/** column labels on a phone */
const SHORT: Record<string, string> = { coal: "Coalition", other: "Others", unattributed: "Unattrib.", locked: "Locked" };

/** The chart's data as rows: every non-empty display bucket, with the markers that fall inside it. */
function BucketTable({ rows, shown, ref0, conv, fmt, sym, hasUsd, marks, after }: {
  rows: Agg[]; shown: Series; ref0: number; conv: (x: number) => number; fmt: (x: number) => string; sym: string; hasUsd: boolean;
  marks: { tau: number; sale: number | null; depth: number | null }; after: string;
}) {
  const inBucket = (p: number | null, b: Agg, i: number) => p !== null && p <= b.priceHigh && (p > b.priceLow || (i === rows.length - 1 && p >= b.priceLow));
  let cum = 0;
  const body = rows.map((b, i) => {
    cum += b.total;
    const tags = [
      inBucket(marks.tau, b, i) && ["τ", "Bins at the average-price limit τ"],
      inBucket(marks.sale, b, i) && ["sale ends", `Your sale's last unit, ${after}`],
      inBucket(marks.depth, b, i) && ["depth ends", `Executable depth ends, ${after}`],
    ].filter(Boolean) as Array<[string, string]>;
    return { b, i, cum, tags };
  }).filter((r) => r.b.total > 0 || r.tags.length);
  return (
    <div className="table-card hx-btable">
      <div className="table-wrap">
        <table>
          <caption className="sr-only">{sym} sell capacity per net-price bucket{hasUsd ? ", in USD at the token's price" : ""}</caption>
          <thead><tr>
            <th>Net price vs reference</th>
            <th className="r hide-sm">Bins</th>
            <th className="r" title={`The ${sym} these bins can absorb from a seller${hasUsd ? `, valued in USD at ${sym}'s price` : ""}`}><span className="lbl-long">Sell capacity{hasUsd ? " (USD)" : ` (${sym})`}</span><span className="lbl-short">Total</span></th>
            {shown.map(([key, color, label]) => <th key={key} className="r" title={label}><span className="key-box" style={{ background: color }} /> <span className="lbl-long">{label}</span><span className="lbl-short">{SHORT[key as string] ?? label}</span></th>)}
            <th className="r hide-sm" title="Sell capacity from the reference down to the end of this bucket (liquidity above the reference not included)">Cumulative</th>
          </tr></thead>
          <tbody>
            {body.map(({ b, i, cum: c, tags }) => (
              <tr key={i}>
                <td className="pricecell"><span className="nowrap">{b.priceHigh >= ref0 * (1 - 1e-12) ? "ref" : `−${pct(1 - b.priceHigh / ref0)}`}<span className="lbl-long"> to </span><span className="lbl-short">…</span>−{pct(1 - b.priceLow / ref0)}</span>{tags.map(([t, title]) => <span key={t} className="tag hx-rowtag" title={title}>{t}</span>)}</td>
                <td className="r hide-sm">{b.bins}</td>
                <td className="r"><b>{fmt(conv(b.total))}</b></td>
                {shown.map(([key]) => <td key={key} className="r">{(b[key] as number) > 0 ? fmt(conv(b[key] as number)) : "—"}</td>)}
                <td className="r hide-sm">{fmt(conv(c))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** An analysis recorded before `holders` existed: each budget's coalition from `coalitions` (k ≤ 5), without the chart. */
function LegacyHolders({ a, toUsd }: { a: Analysis; toUsd: Conv }) {
  return (
    <section className="panel">
      <h2>Who controls the exit</h2>
      <p className="sub">This analysis was recorded before the coalition explorer existed. Analyze the pool live for the full view. Each budget's worst coalition is solved on its own and need not contain the smaller ones.</p>
      <div className="table-card">
        <table>
          <thead><tr><th>k</th><th>Worst coalition of k wallets</th><th className="r">Depth left</th></tr></thead>
          <tbody>
            {a.coalitions.map((c) => (
              <tr key={c.k}>
                <td>{c.k}</td>
                <td><span className="members">{c.members.map((m) => <Wallet key={m.id} id={m.id} programOwned={m.programOwned} kind={m.kind} />)}</span></td>
                <td className="r">{usd(toUsd(c.worstDepth))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
