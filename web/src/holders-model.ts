/**
 * The exit-liquidity chart's price range. The buckets always cover 0 … `span` below the reference
 * (liquidityMap), but most pools' liquidity ends far sooner, so a fixed −50% axis left most of the plot
 * empty. The axis ends at the last visible bucket or the furthest marker (τ, sale end, depth end),
 * whichever is later, rounded up to the next 5%.
 */
export function exitChartRange(totals: number[], span: number, marks: Array<number | null>): { n: number; dMax: number; ticks: number[] } {
  const N = totals.length;
  if (N === 0) return { n: 0, dMax: span, ticks: [0] };
  const step = span / N;
  const peak = Math.max(...totals, 0);
  // a bar under 0.5% of the tallest is under a pixel tall: it does not hold the axis open
  let last = -1;
  totals.forEach((t, i) => { if (t > peak * 0.005) last = i; });
  const ends = [(last + 1) * step, ...marks.filter((d): d is number => d !== null && Number.isFinite(d))];
  const far = Math.min(span, Math.max(0, ...ends));
  const dMax = Math.min(span, Math.max(0.05, Math.ceil(far / 0.05 - 1e-9) * 0.05));
  const n = Math.min(N, Math.ceil(dMax / step - 1e-9));
  const tickStep = dMax <= 0.1 ? 0.02 : dMax <= 0.25 ? 0.05 : 0.1;
  const ticks: number[] = [];
  for (let d = 0; d <= dMax + 1e-9; d += tickStep) ticks.push(Math.round(d * 1000) / 1000);
  return { n, dMax: n * step, ticks };
}
