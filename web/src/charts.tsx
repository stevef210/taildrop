import { useEffect, useMemo, useRef, useState } from "react";
import { pct, usd } from "./format";

/* ---------- shared bits ---------- */

export function niceTicks(max: number, count = 4): number[] {
  if (!(max > 0)) return [0];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = 0; v <= max * 1.0001; v += step) out.push(v);
  if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}

/** The rendered width of a chart's container, so a narrow screen gets a narrower viewBox (text stays legible) instead of a scaled-down one. */
export function useWidth(ref: React.RefObject<HTMLElement | null>) {
  const [w, setW] = useState(0);
  const cur = useRef<{ el: HTMLElement | null; ro: ResizeObserver | null }>({ el: null, ro: null });
  // after every render: the element may mount later (after a loading state) or be replaced
  useEffect(() => {
    const el = ref.current;
    if (el === cur.current.el) return;
    cur.current.ro?.disconnect();
    cur.current = { el, ro: null };
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    cur.current.ro = ro;
  });
  useEffect(() => () => cur.current.ro?.disconnect(), []);
  return w;
}

function useHover<T>() {
  const [hover, setHover] = useState<{ x: number; y: number; d: T } | null>(null);
  return { hover, setHover };
}

export function Tooltip({ x, y, children, width }: { x: number; y: number; width: number; children: React.ReactNode }) {
  const left = x > width * 0.6 ? undefined : x + 14;
  const right = x > width * 0.6 ? width - x + 14 : undefined;
  return (
    <div className="tooltip" style={{ left, right, top: Math.max(0, y - 10) }}>
      {children}
    </div>
  );
}

function Legend({ items }: { items: Array<{ color: string; label: string; kind?: "line" | "box" }> }) {
  return (
    <div className="legend">
      {items.map((it) => (
        <span key={it.label} className="legend-item">
          <span className={it.kind === "line" ? "key-line" : "key-box"} style={{ background: it.color }} />
          {it.label}
        </span>
      ))}
    </div>
  );
}

/* ---------- 1. Withdrawal-depth curve ---------- */

export function DepthCurve({ exact, naive, saleSize, toUsd, quorum }: {
  exact: number[]; naive: number[]; saleSize: number | null; toUsd: (x: number) => number | null; quorum: number | null;
}) {
  const W = 640, H = 280, m = { l: 64, r: 20, t: 16, b: 40 };
  const ref = useRef<HTMLDivElement>(null);
  const { hover, setHover } = useHover<number>();
  const kMax = Math.max(exact.length, naive.length) - 1;
  const conv = (x: number) => toUsd(x) ?? x;
  const yMax = Math.max(...exact.map(conv), ...naive.map(conv), saleSize ? conv(saleSize) : 0) || 1;
  const ticks = niceTicks(yMax);
  const top = ticks[ticks.length - 1];
  const x = (k: number) => m.l + ((W - m.l - m.r) * k) / Math.max(1, kMax);
  const y = (v: number) => m.t + (H - m.t - m.b) * (1 - v / top);
  const path = (arr: number[]) => arr.map((v, k) => `${k ? "L" : "M"}${x(k).toFixed(1)},${y(conv(v)).toFixed(1)}`).join("");
  const xTicks = niceTicks(kMax, Math.min(kMax, 8)).filter((t) => Number.isInteger(t) && t <= kMax);

  return (
    <div className="chart" ref={ref}>
      <Legend items={[
        { color: "var(--series-1)", label: "Exact worst case (Exit Quorum engine)", kind: "line" },
        { color: "var(--series-2)", label: "Usual test: largest sell-side liquidity removed", kind: "line" },
      ]} />
      <div className="plot">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Executable depth after k liquidity providers withdraw"
          onMouseLeave={() => setHover(null)}
          onMouseMove={(e) => {
            const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
            const px = ((e.clientX - r.left) / r.width) * W;
            const k = Math.round(((px - m.l) / (W - m.l - m.r)) * kMax);
            if (k >= 0 && k <= kMax) setHover({ x: (x(k) / W) * r.width, y: ((e.clientY - r.top) / r.height) * r.height, d: k });
          }}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={m.l} x2={W - m.r} y1={y(t)} y2={y(t)} className="grid" />
              <text x={m.l - 8} y={y(t)} className="axis" textAnchor="end" dominantBaseline="middle">{usd(t)}</text>
            </g>
          ))}
          {xTicks.map((t) => (
            <text key={t} x={x(t)} y={H - m.b + 18} className="axis" textAnchor="middle">{t}</text>
          ))}
          <text x={(m.l + W - m.r) / 2} y={H - 4} className="axis" textAnchor="middle">Liquidity providers (by wallet) withdrawing, k</text>
          {saleSize !== null && (
            <g>
              <line x1={m.l} x2={W - m.r} y1={y(conv(saleSize))} y2={y(conv(saleSize))} className="refline" />
              <text x={W - m.r} y={y(conv(saleSize)) - 6} className="axis strong" textAnchor="end">Your sale {usd(conv(saleSize))}</text>
            </g>
          )}
          <path d={path(naive)} className="line" style={{ stroke: "var(--series-2)" }} />
          <path d={path(exact)} className="line" style={{ stroke: "var(--series-1)" }} />
          {quorum !== null && quorum <= kMax && (
            <g>
              <circle cx={x(quorum)} cy={y(conv(exact[quorum]))} r={6} className="dot" style={{ fill: "var(--series-1)" }} />
              <text x={x(quorum) + 10} y={y(conv(exact[quorum])) - 10} className="axis strong">Q = {quorum}</text>
            </g>
          )}
          {hover && (
            <g>
              <line x1={x(hover.d)} x2={x(hover.d)} y1={m.t} y2={H - m.b} className="crosshair" />
              <circle cx={x(hover.d)} cy={y(conv(exact[hover.d] ?? 0))} r={4} className="dot" style={{ fill: "var(--series-1)" }} />
              {naive[hover.d] !== undefined && <circle cx={x(hover.d)} cy={y(conv(naive[hover.d]))} r={4} className="dot" style={{ fill: "var(--series-2)" }} />}
            </g>
          )}
        </svg>
        {hover && ref.current && (
          <Tooltip x={hover.x} y={hover.y} width={ref.current.clientWidth}>
            <div className="tt-title">{hover.d} withdrawal{hover.d === 1 ? "" : "s"}</div>
            <div className="tt-row"><span className="key-line" style={{ background: "var(--series-1)" }} />Exact worst <b>{usd(conv(exact[hover.d] ?? 0))}</b></div>
            {naive[hover.d] !== undefined && <div className="tt-row"><span className="key-line" style={{ background: "var(--series-2)" }} />Largest sell-side removed <b>{usd(conv(naive[hover.d]))}</b></div>}
            {naive[hover.d] !== undefined && exact[hover.d] > 0 && <div className="tt-row muted">Usual test overstates by {pct(naive[hover.d] / exact[hover.d] - 1)}</div>}
          </Tooltip>
        )}
      </div>
    </div>
  );
}

/* ---------- Change bridge: before → market → fees → LPs → after ---------- */

export interface BridgeStep { key: string; label: string; value: number; color?: string; total?: boolean; detail?: string }

/**
 * Horizontal waterfall of one worst-case depth. The axis is zoomed to the range the change covers
 * (changes are often small next to the depth itself), so the totals are markers, not bars from zero,
 * and each factor floats from the running sum.
 */
export function ChangeBridge({ steps, sale, caption }: { steps: BridgeStep[]; sale: number | null; caption: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const { hover, setHover } = useHover<BridgeStep & { from: number; to: number }>();
  const rows = useMemo(() => {
    let run = 0;
    return steps.map((s) => {
      const from = s.total ? 0 : run;
      const to = s.total ? s.value : run + s.value;
      run = s.total ? s.value : to;
      return { ...s, from, to };
    });
  }, [steps]);
  const vals = rows.flatMap((r) => (r.total ? [r.value] : [r.from, r.to]));
  const vMin = Math.min(...vals), vMax = Math.max(...vals);
  // the sale line is drawn only when it is near the change; otherwise it would squash the change
  const near = Math.max(vMax - vMin, vMax * 0.15);
  const showSale = sale !== null && sale > 0 && sale >= vMin - near && sale <= vMax + near;
  const saleOff = sale !== null && sale > 0 && !showSale ? (sale < vMin ? "left" : "right") : null;
  const span0 = Math.max(...vals, showSale ? sale! : -Infinity) - Math.min(...vals, showSale ? sale! : Infinity);
  const top0 = Math.max(...vals.map(Math.abs), 1e-9);
  const pad = Math.max(span0 * 0.12, top0 * 0.01);
  let lo = Math.min(...vals, showSale ? sale! : Infinity) - pad, hi = Math.max(...vals, showSale ? sale! : -Infinity) + pad;
  if (lo < 0 && Math.min(...vals) >= 0) lo = 0;
  const raw = (hi - lo) / 4, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((v) => v * mag).find((v) => v >= raw) ?? raw;
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step * 1e-6; v += step) ticks.push(v);
  const cw = useWidth(ref);
  const W = cw > 0 ? Math.max(330, Math.min(640, cw)) : 640, narrow = W < 480;
  const rowH = 34, m = { l: narrow ? 92 : 132, r: narrow ? 72 : 92, t: 22, b: 42 };
  const H = m.t + rows.length * rowH + m.b;
  const x = (v: number) => m.l + ((W - m.l - m.r) * (v - lo)) / (hi - lo || 1);
  const signed = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "±") + usd(Math.abs(v));
  return (
    <div className="chart" ref={ref}>
      <div className="plot">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={caption} onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={x(t)} x2={x(t)} y1={m.t} y2={H - m.b} className="grid" />
              <text x={x(t)} y={H - m.b + 16} className="axis" textAnchor="middle">{usd(t)}</text>
            </g>
          ))}
          {rows.map((r, i) => {
            const y0 = m.t + i * rowH + 7, bh = rowH - 14;
            const a = x(Math.min(r.from, r.to)), b = x(Math.max(r.from, r.to));
            const w = Math.max(r.value === 0 ? 0 : 2, b - a);
            const fill = r.color ?? "var(--series-1)";
            return (
              <g key={r.key} onMouseEnter={(e) => {
                const rr = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
                setHover({ x: (Math.min(W - m.r, b + 6) / W) * rr.width, y: (y0 / H) * rr.height, d: r });
              }}>
                <rect x={0} y={m.t + i * rowH} width={W} height={rowH} fill="transparent" />
                <text x={m.l - 10} y={y0 + bh / 2} className={`axis${r.total ? " strong" : ""}`} textAnchor="end" dominantBaseline="middle">{r.label}</text>
                {r.total
                  ? <rect x={x(r.value) - 3} y={y0 - 2} width={6} height={bh + 4} rx={2} style={{ fill: "var(--text-secondary)" }} />
                  : w > 0 && <rect x={a} y={y0} width={w} height={bh} rx={2} style={{ fill }} />}
                {i > 0 && <line x1={x(r.total ? r.value : r.from)} x2={x(r.total ? r.value : r.from)} y1={y0 - 7} y2={y0} className="refline" style={{ strokeDasharray: "2 2" }} />}
                <text x={Math.min((r.total ? x(r.value) + 3 : a + w) + 8, W - m.r + 8)} y={y0 + bh / 2} className="axis strong" dominantBaseline="middle">{r.total ? usd(r.value) : signed(r.value)}</text>
              </g>
            );
          })}
          {showSale && (
            <g>
              <line x1={x(sale!)} x2={x(sale!)} y1={m.t - 6} y2={H - m.b} className="refline" />
              <text x={x(sale!)} y={m.t - 10} className="axis strong" textAnchor="middle">your sale {usd(sale)}</text>
            </g>
          )}
          <text x={W - m.r} y={H - 4} className="axis" textAnchor="end">axis zoomed, not from zero</text>
          {saleOff && <text x={saleOff === "left" ? m.l : W - m.r} y={m.t - 10} className="axis strong" textAnchor={saleOff === "left" ? "start" : "end"}>{saleOff === "left" ? `← your sale ${usd(sale)}` : `your sale ${usd(sale)} →`}</text>}
        </svg>
        {hover && ref.current && (
          <Tooltip x={hover.x} y={hover.y} width={ref.current.clientWidth}>
            <div className="tt-title">{hover.d.label}</div>
            {hover.d.total
              ? <div className="tt-row">Depth <b>{usd(hover.d.value)}</b></div>
              : <div className="tt-row">{usd(hover.d.from)} → {usd(hover.d.to)} <b>{signed(hover.d.value)}</b></div>}
            {hover.d.detail && <div className="tt-row">{hover.d.detail}</div>}
          </Tooltip>
        )}
      </div>
      <p className="sr-only">{caption}: {rows.map((r) => `${r.label} ${r.total ? usd(r.value) : signed(r.value)}`).join(", ")}</p>
    </div>
  );
}
