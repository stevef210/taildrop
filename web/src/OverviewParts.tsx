/**
 * The pool page's Overview tab and its shared header (the left column, or the block above the tabs
 * on narrow screens): the answer, the evidence behind it, and how the simpler stress tests compare.
 * Kept out of App.tsx so the other tabs' work does not collide with it.
 */
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Analysis } from "./api";
import { niceTicks } from "./charts";
import { pct, quorumText, short, usd, usdTick } from "./format";
import "./overview.css";
import { curveInvariants, depthTakeaway, proceedsRows, methodBenchmark, stressTestDisagrees, thresholdWindow, type Benchmark, type MethodQ, type Violation } from "./overview-model";

type ToUsd = (x: number) => number | null;
const wallets = (n: number) => `${n} wallet${n === 1 ? "" : "s"}`;
const withdrawals = (n: number) => `${n} modeled wallet withdrawal${n === 1 ? "" : "s"}`;
const utcStamp = (iso: string) => `${new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZone: "UTC" })} UTC`;
const fitsSale = (depth: number, size: number) => depth >= size * (1 - 1e-9);

/** The checks every valid result passes, and the method benchmark, once per analysis. */
export function useCurveChecks(a: Analysis) {
  return useMemo(() => ({ violations: curveInvariants(a), bench: methodBenchmark(a) }), [a]);
}

/* ---------------- shared header ---------------- */

/** When the snapshot was read and what the discount is measured against. */
export function SnapshotMeta({ a }: { a: Analysis }) {
  const market = a.market.referenceUsed === "market";
  const gap = a.market.poolVsMarket;
  // the pair account's slot: the snapshot's slot everywhere else (certificate, /api/pool `snapshot.slot`);
  // not the topbar's slot, which is the live network slot
  const slot = a.slots.pair ?? a.slots.binArrays;
  return (
    <p className="snap-meta">
      <span title="When this pool was read from Solana: the pair account's slot and the read time. Every tab of this page answers from this one read; the topbar's slot is the live network slot.">Snapshot {slot ? <>slot {slot.toLocaleString()} · </> : null}{utcStamp(a.fetchedAt)}<span className="faint"> · every tab uses this read</span></span>
      <span title={`The price the sale's average discount is measured against${gap !== null && Number.isFinite(gap) ? `; pool spot is ${gap >= 0 ? "+" : "−"}${pct(Math.abs(gap), 2)} vs the CoinGecko market price` : ""}. Change it under Scenario.`}>
        Reference: {market ? "CoinGecko market price" : "pool spot"}
        {gap !== null && Number.isFinite(gap) && <span className="faint"> ({market ? "pool spot " : ""}{gap >= 0 ? "+" : "−"}{pct(Math.abs(gap), 2)} vs CoinGecko)</span>}
      </span>
      <span>{a.params.epsBasis === "impact" ? "price impact only" : "all-in (impact + fees)"}</span>
    </p>
  );
}

/** Neutral: a count of withdrawals for this sale, not a rating. */
function HeroBadge({ q }: { q: number | null }) {
  const text = q === 0 ? "Fails with every wallet present" : q === null ? "No modeled withdrawal set breaches it" : q === 1 ? "One wallet withdrawal can breach it" : `Survives any ${withdrawals(q - 1)}`;
  return <span className="qbadge neutral lg">{text}</span>;
}

/** `sizeUsd`: the sale size that produced `a` (not the live input); `stale`: a new analysis is loading. */
export function SideHero({ a, toUsd, sizeUsd, stale }: { a: Analysis; toUsd: ToUsd; sizeUsd: number; stale?: boolean }) {
  const sym = a.tokens.sold.symbol ?? "token";
  const q = a.quorum;
  const exact1 = a.worstDepth[1];
  const { violations } = useCurveChecks(a);
  const lowCoverage = a.coverage.attributedFraction < 0.95 || a.coverage.shareReconciliation.mismatchedBins > 0;
  const sale = `a ${usd(sizeUsd)} ${sym} sale`, within = `${pct(a.params.eps, 1)} average discount`;
  const headline = q === 0
    ? <>Current liquidity cannot complete {sale} within a {within}, even with every wallet present.</>
    : q === null
      ? <>No set of modeled wallet withdrawals can breach this sale's price constraint: fixed liquidity completes {sale} within a {within}.</>
      : <>{q === 1 ? "One LP wallet" : `${q} LP wallets`} withdrawing {q === 1 ? "" : "together "}could stop {sale} from completing within a {within}.</>;
  const basisNote = a.params.epsBasis === "impact" ? " (price impact only)" : "";
  // the sale on the same scale as the bar (share of depth now), so the bar reads against the decision
  const saleAt = a.params.size !== null && a.baselineDepth > 0 ? a.params.size / a.baselineDepth : null;
  const kept = a.baselineDepth > 0 && exact1 !== undefined ? Math.max(0, Math.min(1, exact1 / a.baselineDepth)) : null;
  return (
    <>
      <SnapshotMeta a={a} />
      <div className={`hero-block${stale ? " stale" : ""}`} aria-busy={stale || undefined}>
        <div className="label">Exit Quorum · sell {usd(sizeUsd)} within {pct(a.params.eps, 1)}{basisNote}{stale && <span className="stale-note"> · updating…</span>}</div>
        <div className="hero-q">
          <span className={`hero-number q${q === null ? "inf" : Math.min(q, 4)}`}>{quorumText(q)}</span>
          <HeroBadge q={q} />
        </div>
        <p className="headline" title="Exit Quorum: the fewest wallets whose modeled withdrawal leaves too little liquidity for this sale within the tolerance. At least one coalition of that size can do it; not every group of that size can.">{headline}</p>
        {violations.length > 0 && <p className="warn">⚠ Data-quality check failed on the depth curves. See Overview before relying on this number.</p>}
        {lowCoverage && <p className="warn">⚠ Attribution is incomplete ({pct(a.coverage.attributedFraction)} of side liquidity attributed). Treat as a bound, not a certificate.</p>}
      </div>
      {kept !== null && (
        <div className="range" title="Executable depth kept after the worst single-wallet withdrawal">
          <div className="range-bar">
            <div className="range-track"><div className="range-fill" style={{ width: `${kept * 100}%` }} /></div>
            {saleAt !== null && <span className="range-sale" style={{ left: `${Math.min(1, saleAt) * 100}%` }} aria-hidden />}
          </div>
          {saleAt !== null && (
            <div className="range-sale-note"><span className="range-sale-key" aria-hidden />Your {usd(sizeUsd)} sale{saleAt > 1 ? ", more than the depth now" : kept < saleAt ? ": more than is left after the worst single withdrawal" : ": fits after the worst single withdrawal"}</div>
          )}
          <div className="range-labels">
            <span><b>{usd(toUsd(exact1 ?? 0))}</b> after worst single-wallet withdrawal</span>
            <span><b>{pct(kept, 1)}</b> retained</span>
            <span><b>{usd(toUsd(a.baselineDepth))}</b> now</span>
          </div>
        </div>
      )}
    </>
  );
}

/* ---------------- Overview ---------------- */

/**
 * The exit card: the pool page's answer in plain words, before any chart. Three numbers (sellable now,
 * still sellable after the worst single LP wallet leaves, how many wallets could stop the sale) and one
 * sentence. On a live read it also sets the exit against the reserve CoinGecko reports for the pool, both
 * read in the same minute; a recorded read whose CoinGecko figures are withheld (over 24 h old) leaves
 * that line out.
 */
export function ExitCard({ a, toUsd, recorded }: { a: Analysis; toUsd: ToUsd; recorded: boolean }) {
  const q = a.quorum;
  const now = toUsd(a.baselineDepth), after1 = a.worstDepth[1] !== undefined ? toUsd(a.worstDepth[1]) : null;
  const reserve = a.market.coingecko?.reserveUsd ?? null;
  const eps = pct(a.params.eps, 1);
  const qLabel = q === 0 ? "the sale fails with every LP present" : q === null ? "no set of LP wallets can stop it" : q === 1 ? "LP wallet could stop this sale" : "LP wallets could stop this sale";
  // complements the header's sentence (which names the sale) rather than repeating it
  const verdict = q === 0
    ? <>This pool can't take the sale even with every LP present.</>
    : q === null
      ? <>No combination of LP withdrawals stops this sale: liquidity that can't be withdrawn covers it.</>
      : q === 1
        ? <>The worst single LP wallet leaving stops this sale.</>
        : <>Survives any {q - 1} LP wallets leaving. The worst {q} together stop it.</>;
  return (
    <section className="panel exit-card" aria-label="The answer">
      <div className="exit-stats">
        <div><b>{usd(now)}</b><span>Sellable now within {eps}</span></div>
        <div><b>{after1 === null ? "—" : usd(after1)}</b><span>Still sellable if the worst LP wallet leaves</span></div>
        <div className="exit-q"><b>{quorumText(q)}</b><span>{qLabel}</span></div>
      </div>
      <p className="exit-verdict">{verdict}</p>
      {reserve !== null && reserve > 0 && now !== null
        ? <p className="exit-reality" title="CoinGecko's reserve counts both tokens of the pool at every price; sellable depth is what one sale of this token can actually get within the tolerance.">
            <span className="ov-label">CoinGecko vs the exit</span> CoinGecko reports a <b>{usd(reserve)}</b> reserve for this pool. <b>{pct(now / reserve, now / reserve < 0.1 ? 2 : 1)}</b> of it is sellable within {eps} now{after1 !== null ? <>, <b>{pct(after1 / reserve, after1 / reserve < 0.1 ? 2 : 1)}</b> if the worst LP wallet leaves</> : null}.
          </p>
        : recorded
          ? <p className="exit-reality faint">Use <b>Analyze live</b> to set this exit against the reserve CoinGecko reports for the pool now.</p>
          : null}
    </section>
  );
}

export function DataQualityWarning({ violations }: { violations: Violation[] }) {
  if (!violations.length) return null;
  return (
    <div className="dq-warn" role="alert">
      <b>⚠ Data-quality check failed.</b> The depth curves break {violations.length === 1 ? "a check" : `${violations.length} checks`} that every valid result passes
      ({violations[0].detail}{violations.length > 1 ? `, and ${violations.length - 1} more` : ""}).
      The curves below are faded and shown for inspection only. Do not read Exit Quorum from them; re-run the analysis on a fresh read.
    </div>
  );
}

/**
 * The usual stress test removes the Q wallets with the largest sell-side liquidity. When that leaves at
 * least the sale while the exact worst coalition of the same size does not, it gives the opposite answer.
 */
export function FalseReassurance({ a, toUsd }: { a: Analysis; toUsd: ToUsd }) {
  const q = a.quorum, size = a.params.size;
  if (q === null || q < 1 || size === null || q >= a.naiveDepth.length || q >= a.worstDepth.length) return null;
  const naive = a.naiveDepth[q], exact = a.worstDepth[q];
  if (!(naive >= size)) return null;
  return (
    <div className="false-reassurance" title="Usual stress test: remove the wallets with the largest sell-side liquidity at bin prices. Exact: the worst coalition of the same size for this sale and tolerance.">
      <div className="label">The usual stress test gives the opposite answer</div>
      <p>Removing the {wallets(q)} with the largest sell-side liquidity leaves <b>{usd(toUsd(naive))}</b> of depth within {pct(a.params.eps, 1)}, so the sale appears to fit. The worst {q} for this sale leave <b>{usd(toUsd(exact))}</b>, and it cannot complete within the specified average discount. The usual test overstates depth here by {pct(exact > 0 ? naive / exact - 1 : Infinity, 0)}.</p>
    </div>
  );
}

/** Hover content shared by both depth plots: the three curves at k, the sale, and the worst coalition. */
function HoverBody({ a, k, conv }: { a: Analysis; k: number; conv: (x: number) => number }) {
  const size = a.params.size;
  const ids = a.coalitionIds?.[k];
  const e = a.worstDepth[k], n = a.naiveDepth[k], g = a.greedyDepth?.[k];
  return (
    <>
      <div className="tt-title">k = {k}: {k === 0 ? "no withdrawal" : `worst ${withdrawals(k)}`}</div>
      <div className="tt-row"><span className="key-line" style={{ background: "var(--series-1)" }} />Exact worst case <b>{usd(conv(e))}</b></div>
      {n !== undefined && <div className="tt-row"><DashKey />Largest-LP test <b>{usd(conv(n))}</b></div>}
      {g !== undefined && <div className="tt-row"><span className="key-line" aria-hidden />Greedy heuristic (not drawn) <b>{usd(conv(g))}</b></div>}
      {size !== null && <div className="tt-row tt-verdict">{fitsSale(e, size) ? `Your ${usd(conv(size))} sale fits` : "Cannot complete the sale within the specified average discount"}</div>}
      {k > 0 && ids && (
        <div className="tt-coal">
          <div className="muted">Worst coalition ({wallets(ids.length)}; other liquidity providers stay):</div>
          <div className="mono">{ids.slice(0, 6).map((id) => short(id, 4)).join(", ")}{ids.length > 6 ? ` +${ids.length - 6} more` : ""}</div>
        </div>
      )}
      {k > 0 && !ids && <div className="tt-row muted">Members: see Who holds the exit</div>}
    </>
  );
}

/**
 * A tooltip that stays inside its chart: beside the point where it fits, else centered below it.
 * `dock` puts it under the plot instead, so it never covers the few points of the zoom.
 */
function FitTooltip({ x, y, width, dock, children }: { x: number; y: number; width: number; dock?: boolean; children: ReactNode }) {
  const tw = Math.min(250, width);
  if (dock) return <div className="tooltip" style={{ left: Math.max(0, Math.min(width - tw, x - tw / 2)), top: "calc(100% + 6px)", width: tw, minWidth: 0 }}>{children}</div>;
  const left = width - x - 14 >= tw ? x + 14 : x - 14 >= tw ? x - 14 - tw : Math.max(0, Math.min(width - tw, x - tw / 2));
  const below = !(width - x - 14 >= tw || x - 14 >= tw);
  return <div className="tooltip" style={{ left, top: Math.max(0, below ? y + 24 : y - 10), width: tw, minWidth: 0 }}>{children}</div>;
}

const DashKey = () => (
  <svg width="14" height="4" aria-hidden className="key-dash"><line x1="0" x2="14" y1="2" y2="2" style={{ stroke: "var(--series-2)" }} strokeWidth="2" strokeDasharray="4 2" /></svg>
);

/**
 * One depth plot over k ∈ [k0, k1]: the exact worst case (solid), the largest-LP test (dashed, on top,
 * so the two stay distinguishable where they coincide) and the sale. `zoom` marks each k and labels the
 * two budgets that decide Q; otherwise the zoomed window is shaded.
 */
function DepthPlot({ a, conv, k0, k1, W: W0, H, zoom, band, invalid }: {
  a: Analysis; conv: (x: number) => number; k0: number; k1: number; W: number; H: number; zoom?: boolean; band?: [number, number] | null; invalid?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // draw at the container's width, so axis text stays at its CSS size on a phone
  const [cw, setCw] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setCw(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const W = cw && cw > 0 ? Math.max(260, cw) : W0;
  const clip = useId().replace(/:/g, "");
  const [hover, setHover] = useState<{ x: number; y: number; k: number } | null>(null);
  const exact = a.worstDepth, naive = a.naiveDepth, size = a.params.size, Q = a.quorum;
  const m = { l: zoom ? 52 : 64, r: zoom ? 12 : 20, t: 16, b: 40 };
  const span = Math.max(1, k1 - k0);
  const inWin = (k: number) => k >= k0 && k <= k1;
  // zoom: scale to the decision (R_{Q−1} and the sale), and clip what lies above
  // (with the largest-LP depth at Q when it is still above the sale: that is the disagreement to see)
  const naiveAtQ = Q !== null && Q < naive.length && size !== null ? Math.min(conv(naive[Q]), 3 * conv(size)) : 0;
  const curveMax = Math.max(...exact.map(conv), ...naive.map(conv));
  // full view: a sale far above every depth (Q = 0 with a large sale) would flatten the curves onto the
  // baseline, so the axis stays on the curves and the sale is named at the top instead of drawn
  const saleAbove = !zoom && size !== null && conv(size) > 1.5 * curveMax;
  const yMax = zoom
    ? Math.max(conv(exact[Math.max(k0, (Q ?? k0) - 1)] ?? 0), size !== null ? conv(size) : 0, naiveAtQ) * 1.25
    : Math.max(curveMax, size !== null && !saleAbove ? conv(size) : 0);
  const ticks = niceTicks(yMax || 1, zoom ? 3 : 4);
  const top = ticks[ticks.length - 1] || 1;
  const x = (k: number) => m.l + ((W - m.l - m.r) * (k - k0)) / span;
  const y = (v: number) => m.t + (H - m.t - m.b) * (1 - v / top);
  const path = (arr: number[]) => arr.map((v, k) => [k, v] as const).filter(([k]) => inWin(k)).map(([k, v], i) => `${i ? "L" : "M"}${x(k).toFixed(1)},${y(conv(v)).toFixed(1)}`).join("");
  const xTicks = zoom ? Array.from({ length: k1 - k0 + 1 }, (_, i) => k0 + i) : niceTicks(k1, Math.min(k1, 8)).filter((t) => Number.isInteger(t) && t <= k1);
  const sizeY = size !== null && !saleAbove ? y(conv(size)) : null;
  const decide = zoom && Q !== null && Q >= 1 ? [Q - 1, Q].filter(inWin) : [];
  return (
    <div className={`chart${invalid ? " invalid" : ""}`} ref={ref}>
      <div className="plot">
        <svg viewBox={`0 0 ${W} ${H}`} role="img"
          aria-label={zoom ? `Depth for k = ${k0} to ${k1} withdrawals, around the Exit Quorum` : "Executable depth after k modeled wallet withdrawals"}
          onMouseLeave={() => setHover(null)}
          onMouseMove={(e) => {
            const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
            const px = ((e.clientX - r.left) / r.width) * W;
            const k = Math.round(k0 + ((px - m.l) / (W - m.l - m.r)) * span);
            if (k >= k0 && k <= k1) setHover({ x: (x(k) / W) * r.width, y: e.clientY - r.top, k });
          }}>
          <defs><clipPath id={clip}><rect x={m.l - 6} y={m.t - 2} width={W - m.l - m.r + 12} height={H - m.t - m.b + 8} /></clipPath></defs>
          {band && <rect x={x(band[0]) - 6} y={m.t} width={x(band[1]) - x(band[0]) + 12} height={H - m.t - m.b} className="zoom-band" rx={4} />}
          {ticks.map((t) => (
            <g key={t}>
              <line x1={m.l} x2={W - m.r} y1={y(t)} y2={y(t)} className="grid" />
              <text x={m.l - 8} y={y(t)} className="axis" textAnchor="end" dominantBaseline="middle">{usdTick(t)}</text>
            </g>
          ))}
          {xTicks.map((t) => <text key={t} x={x(t)} y={H - m.b + 18} className={`axis${zoom && t === Q ? " strong" : ""}`} textAnchor="middle">{t}</text>)}
          <text x={(m.l + W - m.r) / 2} y={H - 4} className="axis" textAnchor="middle">{zoom ? "k, wallets withdrawing" : "Wallets withdrawing (worst case for each k)"}</text>
          {sizeY !== null && size !== null && (
            <g>
              <line x1={m.l} x2={W - m.r} y1={sizeY} y2={sizeY} className="refline" />
              {zoom && <text x={W - m.r} y={sizeY - 6} className="axis strong halo" textAnchor="end">{usd(conv(size))}</text>}
            </g>
          )}
          {saleAbove && size !== null && (
            <text x={W - m.r} y={m.t + 4} className="axis strong halo" textAnchor="end">↑ Your {usd(conv(size))} sale is above this chart</text>
          )}
          <g clipPath={`url(#${clip})`}>
            <path d={path(exact)} className="line" style={{ stroke: "var(--series-1)" }} />
            <path d={path(naive)} className="line dashed" style={{ stroke: "var(--series-2)" }} />
            {zoom && exact.map((v, k) => inWin(k) && <circle key={k} cx={x(k)} cy={y(conv(v))} r={4} className="dot" style={{ fill: "var(--series-1)" }} />)}
          </g>
          {decide.map((k) => {
            const v = conv(exact[k]);
            const above = k === (Q ?? 0) - 1;
            const cy = y(v);
            const ty = above ? Math.max(m.t + 10, cy - 12) : Math.min(H - m.b - 6, cy + 20);
            return (
              <g key={`d${k}`}>
                <circle cx={x(k)} cy={cy} r={6} className="dot" style={{ fill: "var(--series-1)" }} />
                <text x={x(k)} y={ty} className="axis strong halo" textAnchor={k === k0 ? "start" : k === k1 ? "end" : "middle"}>R<tspan dy="3" fontSize="9">{k}</tspan><tspan dy="-3"> {usd(v)}</tspan></text>
              </g>
            );
          })}
          {!zoom && Q !== null && Q <= k1 && (() => {
            const cx = x(Q), cy = y(conv(exact[Q]));
            // below the dot, unless that is the x-axis tick row (R_Q near zero, the usual case) or Q = 0
            // (the curve falls away below-right of k = 0); then above
            const ty = H - m.b - cy < 26 || Q === 0 ? Math.max(m.t + 10, cy - 12) : cy + 17;
            const right = cx > W - m.r - 56;
            return (
              <g>
                <circle cx={cx} cy={cy} r={6} className="dot" style={{ fill: "var(--series-1)" }} />
                <text x={right ? cx - 9 : cx + 9} y={ty} className="axis strong halo" textAnchor={right ? "end" : "start"}>Q = {Q}</text>
              </g>
            );
          })()}
          {hover && (
            <g pointerEvents="none">
              <line x1={x(hover.k)} x2={x(hover.k)} y1={m.t} y2={H - m.b} className="crosshair" />
              <circle cx={x(hover.k)} cy={y(conv(exact[hover.k] ?? 0))} r={4} className="dot" style={{ fill: "var(--series-1)" }} />
            </g>
          )}
        </svg>
        {hover && ref.current && (
          <FitTooltip x={hover.x} y={hover.y} width={ref.current.clientWidth} dock={zoom}>
            <HoverBody a={a} k={hover.k} conv={conv} />
          </FitTooltip>
        )}
      </div>
    </div>
  );
}

/**
 * The decision first: a zoom on k = Q−2…Q+2, where the sale stops fitting, beside the full curve for
 * context (its shaded band is the zoom). Without a threshold to zoom on, the full curve alone.
 */
export function DepthCharts({ a, toUsd, bench, invalid }: { a: Analysis; toUsd: ToUsd; bench: Benchmark | null; invalid: boolean }) {
  const conv = (x: number) => toUsd(x) ?? x;
  const kMax = a.worstDepth.length - 1;
  const win = thresholdWindow(a.quorum, kMax);
  const same = bench?.identical.largestLp;
  const legend = (
    <div className="legend">
      <span className="legend-item"><span className="key-line" style={{ background: "var(--series-1)" }} />Exact worst case (Exit Quorum engine)</span>
      <span className="legend-item"><DashKey />Usual test: largest sell-side liquidity removed{same ? " (identical at every k)" : ""}</span>
      <span className="legend-item"><svg width="14" height="4" aria-hidden><line x1="0" x2="14" y1="2" y2="2" className="refline" /></svg>Your sale{a.params.size !== null ? ` ${usd(conv(a.params.size))}` : ""}</span>
    </div>
  );
  if (!win) {
    return (
      <div className="depth-grid single">
        <div className="chart-frame">
          {legend}
          <DepthPlot a={a} conv={conv} k0={0} k1={kMax} W={640} H={280} invalid={invalid} />
        </div>
      </div>
    );
  }
  return (
    <div className="depth-grid">
      <div className="chart-frame zoom-frame">
        <div className="frame-title">Where the sale stops fitting: k = {win[0]}–{win[1]}</div>
        {legend}
        <DepthPlot a={a} conv={conv} k0={win[0]} k1={win[1]} W={560} H={280} zoom invalid={invalid} />
      </div>
      <div className="chart-frame context-frame">
        <div className="frame-title">All k = 0–{kMax}, for context</div>
        <div className="legend"><span className="legend-item"><span className="key-box zoom-key" />Shaded: the zoom</span></div>
        <DepthPlot a={a} conv={conv} k0={0} k1={kMax} W={320} H={280} band={win} invalid={invalid} />
      </div>
    </div>
  );
}

/** The depth curves as rows, for keyboard and screen-reader use and for exact values. */
function DepthTable({ a, toUsd }: { a: Analysis; toUsd: ToUsd }) {
  const conv = (x: number) => toUsd(x) ?? x;
  const size = a.params.size, Q = a.quorum, g = a.greedyDepth;
  return (
    <details className="table-view">
      <summary>Table view: every k</summary>
      <div className="table-wrap"><table className="vtable">
        <thead><tr><th>Withdrawals, k</th><th className="r">Exact worst case</th><th className="r">Largest-LP test</th>{g && <th className="r">Greedy</th>}{size !== null && <th>Your {usd(conv(size))} sale</th>}</tr></thead>
        <tbody>
          {a.worstDepth.map((e, k) => (
            <tr key={k} className={k === Q ? "current" : undefined}>
              <td>{k}{k === Q ? <span className="faint"> · Q</span> : null}</td>
              <td className="r">{usd(conv(e))}</td>
              <td className="r">{a.naiveDepth[k] === undefined ? "—" : usd(conv(a.naiveDepth[k]))}</td>
              {g && <td className="r">{g[k] === undefined ? "—" : usd(conv(g[k]))}</td>}
              {size !== null && <td>{fitsSale(e, size) ? "fits" : "does not fit"}</td>}
            </tr>
          ))}
        </tbody>
      </table></div>
    </details>
  );
}

/** The two numbers behind the headline: R_{Q−1} (the sale still fits) and R_Q (it does not). */
export function ThresholdEvidence({ a, toUsd }: { a: Analysis; toUsd: ToUsd }) {
  const Q = a.quorum, size = a.params.size;
  if (size === null) return null;
  const r = a.robustness;
  const at = (k: number) => (k < a.worstDepth.length ? a.worstDepth[k] : null);
  const sale = <b>{usd(toUsd(size))}</b>;
  let body: ReactNode;
  if (Q === 0) body = <>With every wallet present, R<sub>0</sub> = <b>{usd(toUsd(a.baselineDepth))}</b> of depth is within {pct(a.params.eps, 1)}, less than the {sale} sale.</>;
  else if (Q === null) {
    const floor = r?.holdsTo ?? null;
    body = <>Even with every withdrawable wallet gone, {floor !== null ? <><b>{usd(toUsd(floor))}</b> of fixed or locked depth</> : "fixed or locked depth"} remains within {pct(a.params.eps, 1)}, at least the {sale} sale.</>;
  } else {
    const before = r?.holdsTo ?? at(Q - 1), after = r?.holdsFrom ?? at(Q);
    body = <>
      After the worst {withdrawals(Q - 1)}, R<sub>{Q - 1}</sub> = <b>{usd(toUsd(before ?? NaN))}</b> of depth remains within {pct(a.params.eps, 1)}: the {sale} sale fits.
      After the worst {Q}, R<sub>{Q}</sub> = <b>{usd(toUsd(after ?? NaN))}</b>: it cannot complete within the specified average discount.
      {r?.margin !== null && r?.margin !== undefined && before !== null && after !== null && (
        <> The sale size is {pct(r.margin, 1)} from R<sub>{before - size <= size - after ? Q - 1 : Q}</sub>, the nearer of the two: Q changes if the sale size moves past it.</>
      )}
    </>;
  }
  return <p className="evidence"><span className="ov-label">Why Q = {quorumText(Q)}</span> {body}</p>;
}

const mq = (m: MethodQ) => (m.q !== null ? String(m.q) : m.beyond !== null ? `> ${m.beyond}` : "∞");

/** Exact Q against the two simpler stress tests: their Q, the widest depth gap, and whether the decision changes. */
export function MethodBenchmark({ a, toUsd, bench }: { a: Analysis; toUsd: ToUsd; bench: Benchmark | null }) {
  if (!bench) return null;
  const conv = (x: number | undefined) => (x === undefined ? null : toUsd(x));
  const rows: Array<[string, string, MethodQ, number | undefined, boolean | null]> = [
    ["Exact worst case", "LP duality, every coalition of k", bench.exact, a.worstDepth[1], null],
    ["Largest-LP stress test", "removes the wallets with the most sell-side liquidity", bench.largestLp, a.naiveDepth[1], bench.decisionChanged.largestLp],
    ...(bench.greedy ? [["Greedy search", "removes the most damaging wallet, one at a time", bench.greedy, a.greedyDepth?.[1], bench.decisionChanged.greedy] as [string, string, MethodQ, number | undefined, boolean | null]] : []),
  ];
  const kMax = a.worstDepth.length - 1;
  const g = bench.maxGap;
  const agree = !bench.decisionChanged.largestLp && bench.decisionChanged.greedy !== true;
  return (
    <div className="benchmark">
      <div className="label">Exact model vs simpler stress tests, for this sale</div>
      <div className="table-card">
        <table>
          <thead><tr><th>Method</th><th className="r">Exit Quorum</th><th className="r">After worst 1</th><th className="r">Decision</th></tr></thead>
          <tbody>
            {rows.map(([name, how, q, d1, changed]) => (
              <tr key={name}>
                <td title={how}><b>{name}</b><small className="how">{how}</small></td>
                <td className="r">{mq(q)}</td>
                <td className="r">{usd(conv(d1))}</td>
                <td className="r">{changed === null ? <span className="faint">reference</span> : changed ? <span className="changed">different</span> : "same"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="bench-note">
        {g
          ? <>Largest depth gap (k = 0–{kMax}): at k = {g.k} the {g.method === "greedy" ? "greedy" : "largest-LP"} curve shows <b>{usd(conv(g.other))}</b> against <b>{usd(conv(g.exact))}</b> exact{Number.isFinite(g.rel) ? `, ${pct(g.rel, g.rel < 0.1 ? 1 : 0)} more` : ""}.</>
          : <>The curves are identical at every k = 0–{kMax}.</>}{" "}
        {agree
          ? <b>The conventional stress test agrees with the exact model for this sale.</b>
          : <b>{[bench.decisionChanged.largestLp && `the largest-LP test finds ${mq(bench.largestLp)}`, bench.decisionChanged.greedy && `greedy finds ${mq(bench.greedy!)}`].filter(Boolean).join(" and ").replace(/^./, (c) => c.toUpperCase())} instead of {mq(bench.exact)}: a simpler method changes the decision for this sale.</b>}
      </p>
    </div>
  );
}

/**
 * The chosen sale after the worst k withdrawals, k = 0, 1, …, Q−1, Q: the worst average discount any
 * k-coalition leaves it and the proceeds at that price (exact over every coalition, same bin model as
 * R_k). Proceeds are shown in quote units and marked at the recorded quote-token USD price.
 */
export function WorstExecution({ a, toUsd, qsym }: { a: Analysis; toUsd: ToUsd; qsym?: string }) {
  const rows = proceedsRows(a);
  if (rows.length < 2 || a.params.size === null) return null;
  const qs = qsym ?? "quote";
  const qfmt = (x: number) => `${x.toLocaleString("en-US", { maximumSignificantDigits: 5 })} ${qs}`;
  const Q = a.quorum;
  const last = rows[rows.length - 1].k;
  // k = 0…5 when Q is near; else k = 0…3, then Q−1 and Q, with a gap row between
  const head = Q !== null && Q > 6 ? [0, 1, 2, 3] : [0, 1, 2, 3, 4, 5];
  const want = [...new Set([...head, ...(Q !== null && Q >= 1 ? [Q - 1, Q] : [])])].filter((k) => k <= last).sort((x, y) => x - y);
  const eps = pct(a.params.eps, 1);
  return (
    <div className="worst-exec">
      <div className="label">Your {usd(toUsd(a.params.size))} sale after the worst k modeled wallet withdrawals</div>
      <div className="table-card">
        <table>
          <thead><tr><th>k</th><th className="r">Worst average discount</th><th className="r">Proceeds ({qs})</th><th className="r">Marked value</th><th className="r">Within {eps}?</th></tr></thead>
          <tbody>
            {want.map((k, i) => {
              const r = rows.find((x) => x.k === k);
              if (!r) return null;
              const gap = i > 0 && k - want[i - 1] > 1;
              const status = r.quote === null ? "cannot fill" : r.fits ? "yes" : "no";
              return [
                gap && <tr key={`gap${k}`} className="gap"><td colSpan={5}>k = {want[i - 1] + 1}–{k - 1}: within {eps} (see the chart)</td></tr>,
                <tr key={k} className={`${r.fits ? "" : "hit"}${k === Q ? " q" : ""}`}>
                  <td>{k}{k === 0 ? <span className="faint"> all present</span> : k === Q ? <span className="faint"> = Q</span> : null}</td>
                  <td className="r">{r.discount === null ? "—" : `−${pct(Math.max(0, r.discount), 2)}`}</td>
                  <td className="r">{r.quote === null ? "—" : qfmt(r.quote)}</td>
                  <td className="r">{r.markedUsd === null ? "—" : usd(r.markedUsd)}</td>
                  <td className="r">{status === "yes" ? "yes" : <b>{status}</b>}</td>
                </tr>,
              ];
            })}
          </tbody>
        </table>
      </div>
      {((Q !== null && Q >= 1 && Q <= last) || rows.some((r) => r.quote === null)) && (
        <p className="faint small">
          {Q !== null && Q >= 1 && Q <= last && <>From k = {Q}, the sale cannot complete within the specified average discount. </>}
          {rows.some((r) => r.quote === null) && <>"Cannot fill": {rows[0].quote === null ? "even with every wallet present, the pool holds" : "some coalition leaves"} too little liquidity for the whole sale at any price.</>}
        </p>
      )}
      <p className="faint small">Proceeds are the {qs} received; the marked value prices them at the recorded {qs} USD price. The discount is the average execution price against the selected reference{a.params.epsBasis === "impact" ? ", net of the active bin's fees" : ""}.</p>
    </div>
  );
}

/**
 * When the usual stress test disagrees, the top of the Overview reads as one argument: the usual test
 * gives the wrong answer, then the exact decision boundary (R_{Q−1} / R_Q), then what fixes it (`facts`,
 * the pool's TailFacts). Otherwise the TailFacts lead and the boundary sits under the charts.
 */
export function OverviewEvidence({ a, toUsd, sym, facts, more }: { a: Analysis; toUsd: ToUsd; sym: string; facts?: ReactNode; more?: ReactNode }) {
  const { violations, bench } = useCurveChecks(a);
  const invalid = violations.length > 0;
  const disagree = stressTestDisagrees(a);
  return (
    <>
      {disagree && <FalseReassurance a={a} toUsd={toUsd} />}
      <h2>{depthTakeaway(a.quorum, a.params.size !== null ? usd(toUsd(a.params.size) ?? a.params.size) : null)}</h2>
      <p className="sub">The largest {sym} sale within {pct(a.params.eps, 1)} after the <i>worst</i> k LP wallets withdraw, next to the usual stress test that removes the biggest LPs. Hover a k to see which wallets.</p>
      <DataQualityWarning violations={violations} />
      <DepthCharts a={a} toUsd={toUsd} bench={bench} invalid={invalid} />
      {facts}
      <details className="more-numbers">
        <summary>The numbers behind it</summary>
        <ThresholdEvidence a={a} toUsd={toUsd} />
        <DepthTable a={a} toUsd={toUsd} />
        <MethodBenchmark a={a} toUsd={toUsd} bench={bench} />
        {more}
      </details>
    </>
  );
}
