/**
 * The Method page's one figure: how a pool read becomes the Exit Quorum, in four steps, ending in a
 * schematic depth curve that crosses the sale. Illustrative shapes, not a pool's numbers.
 */
import "./method.css";

const R = [100, 74, 56, 43, 33, 25, 19, 14]; // a schematic R_k, falling as k grows
const SALE = 30;

function MiniCurve() {
  const W = 220, H = 120, m = { l: 10, r: 10, t: 12, b: 22 };
  const x = (k: number) => m.l + ((W - m.l - m.r) * k) / (R.length - 1);
  const y = (v: number) => m.t + (H - m.t - m.b) * (1 - v / 100);
  const Q = R.findIndex((v) => v < SALE);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="md-curve" role="img" aria-label={`Schematic: depth R_k falls as k grows and first drops below the sale at k = ${Q}, the Exit Quorum`}>
      <line x1={m.l} x2={W - m.r} y1={y(SALE)} y2={y(SALE)} className="refline" />
      <text x={W - m.r} y={y(SALE) - 5} className="axis" textAnchor="end">sale</text>
      <path d={R.map((v, k) => `${k ? "L" : "M"}${x(k)},${y(v)}`).join("")} className="line" style={{ stroke: "var(--series-1)" }} />
      {R.map((v, k) => <circle key={k} cx={x(k)} cy={y(v)} r={k === Q ? 5 : 2.5} className="dot" style={{ fill: "var(--series-1)" }} />)}
      <text x={x(Q)} y={y(R[Q]) + 17} className="axis strong" textAnchor="middle">Q = {Q}</text>
      <text x={m.l + 14} y={m.t - 2} className="axis">depth left, Rₖ</text>
      <text x={m.l} y={H - 4} className="axis">k = 0</text>
      <text x={W - m.r} y={H - 4} className="axis" textAnchor="end">k →</text>
    </svg>
  );
}

export function MethodDiagram() {
  const steps = [
    { n: 1, title: "Read the pool", body: "Every bin's net price after fees, and how much of it each wallet can withdraw" },
    { n: 2, title: "Worst k wallets", body: "For each k, the k wallets whose exit hurts most, found exactly by LP duality, without trying every group" },
    { n: 3, title: "Depth left, Rₖ", body: "The largest sale that still averages within ε of the reference after they leave" },
    { n: 4, title: "Exit Quorum, Q", body: "The first k where Rₖ is smaller than your sale" },
  ];
  return (
    <figure className="md-figure">
      <ol className="md-steps">
        {steps.map((s) => (
          <li key={s.n} className="md-step">
            <span className="md-n" aria-hidden>{s.n}</span>
            <b>{s.title}</b>
            <span>{s.body}</span>
          </li>
        ))}
      </ol>
      <div className="md-chart"><MiniCurve /></div>
      <figcaption>From one read of the pool to Q. The curve is schematic: on a pool page, the Overview tab draws the real one.</figcaption>
    </figure>
  );
}
