import { useMemo, useRef, useState } from "react";
import type { Bucket } from "./api";
import { pct, quorumText, usd } from "./format";

/* ---------- shared bits ---------- */

function niceTicks(max: number, count = 4): number[] {
  if (!(max > 0)) return [0];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = 0; v <= max * 1.0001; v += step) out.push(v);
  if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}

function useHover<T>() {
  const [hover, setHover] = useState<{ x: number; y: number; d: T } | null>(null);
  return { hover, setHover };
}

function Tooltip({ x, y, children, width }: { x: number; y: number; width: number; children: React.ReactNode }) {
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
        { color: "var(--series-2)", label: "Conventional: remove largest LPs by value", kind: "line" },
      ]} />
      <div className="plot">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Executable depth after k controller withdrawals"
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
          <text x={(m.l + W - m.r) / 2} y={H - 4} className="axis" textAnchor="middle">Controllers withdrawing (k)</text>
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
            {naive[hover.d] !== undefined && <div className="tt-row"><span className="key-line" style={{ background: "var(--series-2)" }} />Largest LPs <b>{usd(conv(naive[hover.d]))}</b></div>}
            {naive[hover.d] !== undefined && exact[hover.d] > 0 && <div className="tt-row muted">Conventional overstates by {pct(naive[hover.d] / exact[hover.d] - 1)}</div>}
          </Tooltip>
        )}
      </div>
    </div>
  );
}

/* ---------- 2. Quorum map (eps × sale size) ---------- */

const QSTEPS = ["var(--seq-150)", "var(--seq-250)", "var(--seq-350)", "var(--seq-450)", "var(--seq-550)", "var(--seq-650)"];
function qColor(q: number | null): string {
  if (q === null) return "var(--seq-700)";
  if (q === 0) return "var(--neutral-cell)";
  if (q === 1) return QSTEPS[0];
  if (q === 2) return QSTEPS[1];
  if (q <= 3) return QSTEPS[2];
  if (q <= 5) return QSTEPS[3];
  if (q <= 10) return QSTEPS[4];
  return QSTEPS[5];
}
function qInk(q: number | null) {
  return q === null || (q !== 0 && q > 3) ? "#ffffff" : "var(--text-primary)";
}

export function QuorumMap({ sizes, rows, toUsd, current }: {
  sizes: number[]; rows: Array<{ eps: number; row: Array<number | null> }>; toUsd: (x: number) => number | null; current: { eps: number; size: number | null };
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { hover, setHover } = useHover<{ eps: number; size: number; q: number | null }>();
  const cellW = 40, cellH = 26, left = 64, topPad = 8, bottom = 46;
  const W = left + sizes.length * cellW + 8;
  const H = topPad + rows.length * cellH + bottom;
  return (
    <div className="chart" ref={ref}>
      <div className="legend">
        {[["0", "var(--neutral-cell)", "Already infeasible"], ["1", QSTEPS[0], ""], ["2", QSTEPS[1], ""], ["3", QSTEPS[2], ""], ["4–5", QSTEPS[3], ""], ["6–10", QSTEPS[4], ""], [">10", QSTEPS[5], ""], ["∞", "var(--seq-700)", "No withdrawal set breaks it"]].map(([l, c, d]) => (
          <span key={l} className="legend-item"><span className="key-box" style={{ background: c }} />{l}{d ? ` · ${d}` : ""}</span>
        ))}
      </div>
      <div className="plot">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Exit Quorum by sale size and discount tolerance" onMouseLeave={() => setHover(null)}>
          {rows.map((r, i) => (
            <g key={r.eps}>
              <text x={left - 8} y={topPad + i * cellH + cellH / 2} className="axis" textAnchor="end" dominantBaseline="middle">{pct(r.eps, r.eps < 0.01 ? 1 : 0)}</text>
              {r.row.map((q, j) => (
                <g key={j}
                  onMouseEnter={(e) => {
                    const rr = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
                    setHover({ x: ((left + j * cellW + cellW) / W) * rr.width, y: ((topPad + i * cellH) / H) * rr.height, d: { eps: r.eps, size: sizes[j], q } });
                  }}>
                  <rect x={left + j * cellW + 1} y={topPad + i * cellH + 1} width={cellW - 2} height={cellH - 2} rx={3} style={{ fill: qColor(q) }}
                    className={Math.abs(r.eps - current.eps) < 1e-9 ? "cell current-row" : "cell"} />
                  <text x={left + j * cellW + cellW / 2} y={topPad + i * cellH + cellH / 2 + 1} textAnchor="middle" dominantBaseline="middle" className="cell-label" style={{ fill: qInk(q) }}>{quorumText(q)}</text>
                </g>
              ))}
            </g>
          ))}
          {sizes.map((s, j) => (j % 3 === 0 || j === sizes.length - 1 ? (
            <text key={j} x={left + j * cellW + cellW / 2} y={topPad + rows.length * cellH + 16} className="axis" textAnchor="middle">{usd(toUsd(s) ?? s)}</text>
          ) : null))}
          <text x={left + (sizes.length * cellW) / 2} y={H - 6} className="axis" textAnchor="middle">Sale size</text>
          <text x={12} y={topPad + (rows.length * cellH) / 2} className="axis" textAnchor="middle" transform={`rotate(-90 12 ${topPad + (rows.length * cellH) / 2})`}>Max discount</text>
        </svg>
        {hover && ref.current && (
          <Tooltip x={hover.x} y={hover.y} width={ref.current.clientWidth}>
            <div className="tt-title">Sell {usd(toUsd(hover.d.size) ?? hover.d.size)} within {pct(hover.d.eps)}</div>
            <div className="tt-row">Exit Quorum <b>{quorumText(hover.d.q)}</b></div>
            <div className="tt-row muted">{hover.d.q === 0 ? "Not executable even with all liquidity in place" : hover.d.q === null ? "Locked/fixed liquidity alone covers it" : `${hover.d.q} controller${hover.d.q === 1 ? "" : "s"} withdrawing is enough to break it`}</div>
          </Tooltip>
        )}
      </div>
    </div>
  );
}

/* ---------- 3. Liquidity map: who holds the exit ---------- */

export function LiquidityMap({ buckets, toUsd, eps }: { buckets: Bucket[]; toUsd: (x: number) => number | null; eps: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const { hover, setHover } = useHover<Bucket & { idx: number }>();
  const W = 640, H = 240, m = { l: 64, r: 12, t: 12, b: 40 };
  const conv = (x: number) => toUsd(x) ?? x;
  const stacks = useMemo(() => buckets.map((b) => {
    const fixed = b.locked + b.unattributed;
    const w1 = b.worst1, w2 = b.worst2;
    const other = Math.max(0, b.total - fixed - w1 - w2);
    return { other: conv(other), w1: conv(w1), w2: conv(w2), fixed: conv(fixed), total: conv(b.total) };
  }), [buckets]);
  const yMax = Math.max(...stacks.map((s) => s.total)) || 1;
  const ticks = niceTicks(yMax);
  const top = ticks[ticks.length - 1];
  const n = buckets.length;
  const band = (W - m.l - m.r) / n;
  const bw = Math.min(24, band - 2);
  const y = (v: number) => m.t + (H - m.t - m.b) * (1 - v / top);
  const hgt = (v: number) => ((H - m.t - m.b) * v) / top;
  const series: Array<[keyof (typeof stacks)[number], string]> = [["other", "var(--series-1)"], ["w1", "var(--series-2)"], ["w2", "var(--series-3)"], ["fixed", "var(--series-4)"]];
  const epsX = m.l + band * n * (eps / 0.5);
  return (
    <div className="chart" ref={ref}>
      <Legend items={[
        { color: "var(--series-1)", label: "Other controllers" },
        { color: "var(--series-2)", label: "Worst single withdrawer (k=1)" },
        { color: "var(--series-3)", label: "Joins at k=2" },
        { color: "var(--series-4)", label: "Locked / unattributed (modeled fixed)" },
      ]} />
      <div className="plot">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Exit liquidity by price discount" onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={m.l} x2={W - m.r} y1={y(t)} y2={y(t)} className="grid" />
              <text x={m.l - 8} y={y(t)} className="axis" textAnchor="end" dominantBaseline="middle">{usd(t)}</text>
            </g>
          ))}
          {stacks.map((s, i) => {
            let acc = 0;
            const x0 = m.l + i * band + (band - bw) / 2;
            const segs = series.filter(([k]) => (s[k] as number) > 0);
            return (
              <g key={i} onMouseEnter={(e) => {
                const rr = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
                setHover({ x: ((x0 + bw) / W) * rr.width, y: (y(s.total) / H) * rr.height, d: { ...buckets[i], idx: i } });
              }}>
                <rect x={m.l + i * band} y={m.t} width={band} height={H - m.t - m.b} fill="transparent" />
                {segs.map(([k, color], si) => {
                  const v = s[k] as number;
                  const h = hgt(v);
                  const yTop = y(acc + v);
                  acc += v;
                  const last = si === segs.length - 1;
                  const gap = si > 0 ? 1 : 0;
                  return last && h > 4 ? (
                    <path key={k} d={`M${x0},${yTop + h - gap} V${yTop + 4} Q${x0},${yTop} ${x0 + 4},${yTop} H${x0 + bw - 4} Q${x0 + bw},${yTop} ${x0 + bw},${yTop + 4} V${yTop + h - gap} Z`} style={{ fill: color }} />
                  ) : (
                    <rect key={k} x={x0} y={yTop} width={bw} height={Math.max(0, h - gap)} style={{ fill: color }} />
                  );
                })}
              </g>
            );
          })}
          <line x1={epsX} x2={epsX} y1={m.t} y2={H - m.b} className="refline" />
          <text x={epsX + 4} y={m.t + 10} className="axis strong">{pct(eps, 1)} tolerance</text>
          {[0, 0.1, 0.2, 0.3, 0.4, 0.5].map((d) => (
            <text key={d} x={m.l + band * n * (d / 0.5)} y={H - m.b + 18} className="axis" textAnchor="middle">−{pct(d, 0)}</text>
          ))}
          <text x={(m.l + W - m.r) / 2} y={H - 4} className="axis" textAnchor="middle">Net execution price vs reference (fees included)</text>
        </svg>
        {hover && ref.current && (
          <Tooltip x={hover.x} y={hover.y} width={ref.current.clientWidth}>
            <div className="tt-title">−{pct(1 - hover.d.priceHigh / buckets[0].priceHigh)} to −{pct(1 - hover.d.priceLow / buckets[0].priceHigh)} · {hover.d.bins} bins</div>
            <div className="tt-row">Exit liquidity <b>{usd(conv(hover.d.total))}</b></div>
            <div className="tt-row"><span className="key-box" style={{ background: "var(--series-2)" }} />Worst single withdrawer <b>{usd(conv(hover.d.worst1))}</b></div>
            <div className="tt-row"><span className="key-box" style={{ background: "var(--series-3)" }} />Joins at k=2 <b>{usd(conv(hover.d.worst2))}</b></div>
            <div className="tt-row"><span className="key-box" style={{ background: "var(--series-4)" }} />Locked / unattributed <b>{usd(conv(hover.d.locked + hover.d.unattributed))}</b></div>
          </Tooltip>
        )}
      </div>
    </div>
  );
}
