import { useEffect, useMemo, useRef, useState } from "react";
import { usd, usdTick } from "./format";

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
              <text x={x(t)} y={H - m.b + 16} className="axis" textAnchor="middle">{usdTick(t)}</text>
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
