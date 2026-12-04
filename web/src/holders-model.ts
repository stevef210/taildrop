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

export interface BABucket { priceHigh: number; priceLow: number; total: number; locked: number; unattributed: number }
export interface BARow { priceHigh: number; priceLow: number; before: number; after: number; removed: number; inBefore: boolean; inAfter: boolean }

/**
 * The before/after view of "Who holds the exit": per display bucket, the sell capacity with everyone
 * staying (`before`) and what remains once the selected coalition withdraws (`after`). The coalition can
 * only take what is its own, so its share is capped at the bucket's withdrawable liquidity (locked and
 * unattributed liquidity stay). A bucket is within tolerance when part of it lies above the price where
 * executable depth ends (`endBefore` / `endAfter`; null = no executable depth).
 * `g` merges that many consecutive buckets, as the main chart does on a phone.
 */
export function beforeAfterRows(buckets: BABucket[], removed: ArrayLike<number>, endBefore: number | null, endAfter: number | null, g = 1): {
  rows: BARow[]; within: { before: number; after: number };
} {
  const rows: BARow[] = [];
  for (let i = 0; i < buckets.length; i += g) {
    const grp = buckets.slice(i, i + g);
    let before = 0, rem = 0;
    grp.forEach((b, j) => {
      before += b.total;
      rem += Math.min(Math.max(0, removed[i + j] ?? 0), Math.max(0, b.total - b.locked - b.unattributed));
    });
    const priceHigh = grp[0].priceHigh, priceLow = grp[grp.length - 1].priceLow;
    rows.push({
      priceHigh, priceLow, before, removed: rem, after: Math.max(0, before - rem),
      inBefore: endBefore !== null && priceHigh > endBefore, inAfter: endAfter !== null && priceHigh > endAfter,
    });
  }
  const within = rows.reduce((s, r) => ({ before: s.before + (r.inBefore ? r.before : 0), after: s.after + (r.inAfter ? r.after : 0) }), { before: 0, after: 0 });
  return { rows, within };
}
