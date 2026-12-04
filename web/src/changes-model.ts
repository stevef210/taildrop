/**
 * Pure helpers for the pool page's "What changed" tab. No React and no DOM, so tests run them directly.
 */

export type MarginState = "crossed-worse" | "crossed-better" | "near" | "none";

/**
 * The execution-margin card's state, from the margin before (mB) and now (mA), M = R_k − q.
 * Crossing the decision boundary is "worse" when the sale went from fitting to failing and "better"
 * the other way; the card is tinted by that direction, not by the crossing alone.
 * "near": no crossing, and either margin is within 10% of the sale.
 */
export function marginState(mB: number, mA: number, q: number): MarginState {
  if ((mB >= 0) !== (mA >= 0)) return mA >= 0 ? "crossed-better" : "crossed-worse";
  return Math.min(Math.abs(mB), Math.abs(mA)) < 0.1 * q ? "near" : "none";
}

const HOUR = 3_600_000;
const STEPS = [HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, 24 * HOUR, 2 * 24 * HOUR, 7 * 24 * HOUR, 14 * 24 * HOUR, 30 * 24 * HOUR];

/**
 * A real time axis for the kept snapshots: points at their times, tick marks on round UTC hours or
 * days, and collection gaps (an interval more than `factor`× the median interval and at least
 * `minGapMs`) returned so the plot can mark them and not draw a line through them.
 * `times` are epoch milliseconds in order; `maxTicks` bounds the tick count.
 */
export function timeAxis(times: number[], maxTicks: number, opts: { factor?: number; minGapMs?: number } = {}): {
  t0: number; t1: number; ticks: number[]; step: number; gaps: Array<{ from: number; to: number; i: number }>;
} {
  const factor = opts.factor ?? 4, minGap = opts.minGapMs ?? 6 * HOUR;
  const t0 = Math.min(...times), t1raw = Math.max(...times);
  const t1 = t1raw > t0 ? t1raw : t0 + HOUR;
  const span = t1 - t0;
  const step = STEPS.find((s) => span / s <= Math.max(1, maxTicks)) ?? STEPS[STEPS.length - 1];
  const ticks: number[] = [];
  for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) ticks.push(t);
  const d = times.slice(1).map((t, i) => t - times[i]);
  const sorted = [...d].sort((x, y) => x - y);
  const median = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : 0;
  const gaps = d.flatMap((g, i) => (g >= minGap && g > factor * median ? [{ from: times[i], to: times[i + 1], i }] : []));
  return { t0, t1, ticks, step, gaps };
}

/** A tick label: "Dec 4" on a day boundary when the step is a day or more, else "Dec 4 06:00" / "06:00". */
export function tickLabel(t: number, step: number, first: boolean): string {
  const d = new Date(t);
  const day = `${d.toLocaleString("en-US", { month: "short", timeZone: "UTC" })} ${d.getUTCDate()}`;
  const hm = d.toISOString().slice(11, 16);
  if (step >= 24 * HOUR) return day;
  return first || hm === "00:00" ? `${day} ${hm}` : hm;
}
