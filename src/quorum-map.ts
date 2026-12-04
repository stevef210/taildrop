/**
 * Exit Quorum map: Q over a grid of max-discount tolerances ε × sale sizes, on the primary scenario.
 *
 * Every row is the full worst-depth curve R_0..R_n at that row's threshold, so a null cell is Q = ∞
 * (no set of withdrawals, up to every controller, breaks the sale), never "not evaluated past k".
 * `exhaustive` states that per map. The selected scenario (its ε and sale size) is added as its own row
 * and column when it is not a grid point, so nothing is rounded to the nearest grid cell.
 *
 * Q is monotone by construction of the model at a fixed reference and pool state: a larger sale needs
 * fewer withdrawals (non-increasing in size), and a wider tolerance lowers τ, which raises every R_k,
 * so it needs more (non-decreasing in ε). `monotone` checks this on the map actually served, so a
 * violation (numerical or a bug) reaches the page as a data-quality warning instead of passing silently.
 */
import { breakpoints, quorumFromCurve } from "./engine/quorum.js";

export const MAP_EPS = [0.005, 0.01, 0.02, 0.03, 0.05, 0.075, 0.1, 0.15, 0.2, 0.3];

/** 16 log-spaced sale sizes from 0.05 % to 60 % of the pool's total capacity on the sold side. */
export function mapSizes(totalCap: number): number[] {
  return totalCap > 0 ? Array.from({ length: 16 }, (_, i) => totalCap * Math.exp(Math.log(0.0005) + (Math.log(0.6 / 0.0005) * i) / 15)) : [];
}

export interface QuorumMapRow {
  eps: number;
  /** R_0: executable depth with every controller present, at this row's threshold */
  baseline: number;
  /** Q per size; null = ∞ */
  row: Array<number | null>;
  /** R_{Q−1}: the worst depth with one withdrawal fewer, which still covers the sale (null when Q = 0; R_n when Q = ∞) */
  fits: Array<number | null>;
  /** R_Q: the worst depth after Q withdrawals, below the sale (null when Q = ∞) */
  fails: Array<number | null>;
  /** dual breakpoints λ solved for this row's threshold */
  breakpoints: number;
}

export interface QuorumMapCell { eps: number; q: number | null; fits: number | null; fails: number | null }

export interface MonotoneViolation {
  along: "size" | "eps";
  eps: number; size: number; q: number | null;
  /** the neighbouring cell it was compared with (smaller size, or smaller ε) */
  prevEps: number; prevSize: number; prevQ: number | null;
}

function cellsOf(d: Float64Array, sizes: number[]) {
  const n = d.length - 1;
  const row = sizes.map((s) => quorumFromCurve(d, s));
  return {
    row,
    fits: row.map((q) => (q === null ? d[n] : q === 0 ? null : d[q - 1])),
    fails: row.map((q) => (q === null ? null : d[q])),
  };
}

const asNum = (q: number | null) => (q === null ? Infinity : q);

/**
 * Cells where Q rises with sale size (same ε) or falls with ε (same size). `eps` and `sizes` must be
 * ascending; `q[i][j]` is the cell at eps[i], sizes[j]; null = ∞.
 */
export function monotoneViolations(eps: number[], sizes: number[], q: Array<Array<number | null>>): MonotoneViolation[] {
  const out: MonotoneViolation[] = [];
  for (let i = 0; i < eps.length; i++) for (let j = 0; j < sizes.length; j++) {
    if (j > 0 && asNum(q[i][j]) > asNum(q[i][j - 1])) out.push({ along: "size", eps: eps[i], size: sizes[j], q: q[i][j], prevEps: eps[i], prevSize: sizes[j - 1], prevQ: q[i][j - 1] });
    if (i > 0 && asNum(q[i][j]) < asNum(q[i - 1][j])) out.push({ along: "eps", eps: eps[i], size: sizes[j], q: q[i][j], prevEps: eps[i - 1], prevSize: sizes[j], prevQ: q[i - 1][j] });
  }
  return out;
}

export function buildQuorumMap(opts: {
  totalCap: number;
  controllers: number;
  prices: Float64Array;
  tauFor: (eps: number) => number;
  depthAt: (tau: number) => Float64Array;
  selected: { eps: number; size?: number };
}) {
  const { controllers, prices, tauFor, depthAt, selected } = opts;
  const sizes = mapSizes(opts.totalCap);
  let exhaustive = true;
  const rowAt = (e: number): QuorumMapRow & { curve: Float64Array } => {
    const t = tauFor(e);
    const d = depthAt(t);
    if (d.length - 1 < controllers) exhaustive = false;
    return { eps: e, baseline: d[0], ...cellsOf(d, sizes), breakpoints: breakpoints(prices, t).length, curve: d };
  };
  const strip = ({ curve: _c, ...r }: QuorumMapRow & { curve: Float64Array }): QuorumMapRow => r;
  const grid = MAP_EPS.map(rowAt);

  // The selected scenario: its ε row (only when it is not a grid row) and its sale-size column.
  const epsOnGrid = MAP_EPS.some((e) => e === selected.eps);
  const selRow = epsOnGrid ? null : rowAt(selected.eps);
  const size = selected.size !== undefined && selected.size > 0 ? selected.size : null;
  const sizeOnGrid = size !== null && sizes.some((s) => s === size);
  const allRows = [...grid, ...(selRow ? [selRow] : [])].sort((x, y) => x.eps - y.eps);
  const column: QuorumMapCell[] | null = size === null ? null : allRows.map((r) => {
    const c = cellsOf(r.curve, [size]);
    return { eps: r.eps, q: c.row[0], fits: c.fits[0], fails: c.fails[0] };
  });

  // Monotonicity on the map as served: grid rows and sizes plus the selected row and column.
  const colSizes = size === null || sizeOnGrid ? sizes : [...sizes, size].sort((x, y) => x - y);
  const at = colSizes.indexOf(size ?? NaN);
  const qGrid = allRows.map((r, i) => {
    if (size === null || sizeOnGrid) return r.row;
    const row = [...r.row];
    row.splice(at, 0, column![i].q);
    return row;
  });
  const violations = monotoneViolations(allRows.map((r) => r.eps), colSizes, qGrid);

  return {
    sizes,
    rows: grid.map(strip),
    /** every row's curve covers all controllers, so null cells are Q = ∞ (not "beyond the budget evaluated") */
    exhaustive,
    controllers,
    selected: { eps: selected.eps, size, epsOnGrid, sizeOnGrid, row: selRow ? strip(selRow) : null, column },
    monotone: { ok: violations.length === 0, checked: allRows.length * colSizes.length, violations: violations.slice(0, 10), count: violations.length },
  };
}

export type QuorumMap = ReturnType<typeof buildQuorumMap>;
