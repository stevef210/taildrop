/**
 * Sensitivity tab: the Exit Quorum map (max average discount ε × sale size).
 *
 * An HTML grid of buttons rather than an SVG, so the numbers stay legible at phone width (the grid
 * scrolls sideways inside its frame, with the ε labels pinned) and every cell is focusable. The selected
 * scenario is drawn as its own column and row (the server adds them when they are not grid points), so
 * the headline never reads off a neighbouring grid cell. Clicking a cell (or Enter on it) sets that
 * scenario for the whole page; on touch, a tap shows the cell first and a button applies it.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Analysis, QuorumMapRow } from "./api";
import { num, quorumText, usd } from "./format";

type Cell = { q: number | null; fits: number | null; fails: number | null; size: number; selCol: boolean };
type Row = { eps: number; baseline: number; selRow: boolean; cells: Cell[] };

/** ε as a percentage with at most two decimals and no trailing zeros: 0.075 → "7.5%" (never rounded to 8%). */
export function epsText(e: number) { return `${+(e * 100).toFixed(2)}%`; }
const pctText = (x: number) => `${x >= 0.995 && x < 1 ? ">99" : Math.round(x * 100)}%`;

function bucket(q: number | null): string {
  if (q === null) return "";
  if (q <= 1) return "b1";
  if (q === 2) return "b2";
  if (q === 3) return "b3";
  if (q <= 5) return "b4";
  if (q <= 10) return "b5";
  return "b6";
}

/** Cell class and the state it names. Special states carry a mark of their own, not only a shade. */
function qState(q: number | null, exhaustive: boolean, kMax: number): { cls: string; label: string; text: string } {
  if (q === 0) return { cls: "q-zero", label: "Sale already exceeds modeled capacity", text: "0" };
  if (q === null) return exhaustive
    ? { cls: "q-inf", label: "No modeled withdrawal set breaks the sale", text: "∞" }
    : { cls: "q-open", label: `Not evaluated past k = ${kMax}`, text: `>${kMax}` };
  if (q === 1) return { cls: "q-b1 q-one", label: "Single-wallet dependency", text: "1" };
  return { cls: `q-${bucket(q)}`, label: q <= 10 ? "2–10 withdrawals" : "More than 10 withdrawals", text: String(q) };
}

function mergeMap(a: Analysis): { rows: Row[]; sizes: number[]; selColIdx: number; selRowIdx: number } {
  const qm = a.quorumMap;
  const sel = qm.selected;
  const gridRows: QuorumMapRow[] = [...qm.rows, ...(sel?.row ? [sel.row] : [])].sort((x, y) => x.eps - y.eps);
  const size = sel?.size ?? null;
  const insert = size !== null && sel && !sel.sizeOnGrid && sel.column;
  const sizes = insert ? [...qm.sizes, size].sort((x, y) => x - y) : qm.sizes;
  const selColIdx = size === null ? -1 : sizes.indexOf(size);
  const rows = gridRows.map((r) => {
    const cells: Cell[] = r.row.map((q, j) => ({ q, fits: r.fits?.[j] ?? null, fails: r.fails?.[j] ?? null, size: qm.sizes[j], selCol: !insert && j === selColIdx }));
    if (insert) {
      const c = sel!.column!.find((x) => x.eps === r.eps);
      cells.splice(selColIdx, 0, { q: c ? c.q : null, fits: c?.fits ?? null, fails: c?.fails ?? null, size: size!, selCol: true });
    }
    return { eps: r.eps, baseline: r.baseline, selRow: r.eps === a.params.eps, cells };
  });
  return { rows, sizes, selColIdx, selRowIdx: rows.findIndex((r) => r.selRow) };
}

/** Longest run of consecutive ε rows (≥ 2) with the same Q in every column, where some Q is a finite count ≥ 1
 *  (rows of only 0 and ∞ say nothing about withdrawals). */
function plateauOf(rows: Row[]): { from: Row; to: Row } | null {
  let best: { i: number; j: number } | null = null;
  for (let i = 0; i < rows.length;) {
    let j = i;
    while (j + 1 < rows.length && rows[j + 1].cells.every((c, k) => c.q === rows[i].cells[k].q)) j++;
    const counts = rows[i].cells.some((c) => c.q !== null && c.q >= 1);
    if (j > i && counts && (!best || j - i > best.j - best.i)) best = { i, j };
    i = j + 1;
  }
  return best ? { from: rows[best.i], to: rows[best.j] } : null;
}

type Picked = { sizeUsd: number; eps: number; q: number | null; from: Analysis; to?: Analysis };

export function QuorumMapPanel({ a, toUsd, sym, loading, onSelect }: {
  a: Analysis; toUsd: (x: number) => number | null; sym: string; loading: boolean;
  /** sets the page's scenario (sale size in USD, ε); undefined where the scenario is fixed (a recorded pool) */
  onSelect?: (sizeUsd: number, eps: number) => void;
}) {
  const qm = a.quorumMap;
  const { rows, sizes, selColIdx, selRowIdx } = useMemo(() => mergeMap(a), [a]);
  const exhaustive = qm.exhaustive ?? true; // every server build has returned full curves R_0..R_n
  const kMax = qm.controllers ?? a.controllers.count;
  const money = (x: number | null) => (x === null ? "—" : toUsd(x) !== null ? usd(toUsd(x)) : `${num(x)} ${sym}`);
  const sizeLabel = (s: number) => (toUsd(s) !== null ? usd(toUsd(s)) : `${num(s)} ${sym}`);

  // inspected cell: hover/focus (transient) or a tap (pinned); default is the selected scenario
  const [hover, setHover] = useState<[number, number] | null>(null);
  const [pinned, setPinned] = useState<[number, number] | null>(null);
  const [focusAt, setFocusAt] = useState<[number, number]>([Math.max(0, selRowIdx), Math.max(0, selColIdx)]);
  const lastPointer = useRef<string>("mouse");
  const gridRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setPinned(null); setHover(null); setFocusAt([Math.max(0, selRowIdx), Math.max(0, selColIdx)]); }, [a, selRowIdx, selColIdx]);

  // keep the selected column in view on a narrow screen (scrolls the map, not the page)
  useEffect(() => {
    const sc = scrollRef.current, g = gridRef.current;
    if (!sc || !g || selColIdx < 0 || sc.scrollWidth <= sc.clientWidth) return;
    const el = g.querySelector<HTMLElement>(`[data-c="${selColIdx}"]`);
    if (el) sc.scrollLeft = Math.max(0, el.offsetLeft - sc.clientWidth / 2 + el.offsetWidth / 2);
  }, [a, selColIdx]);

  // a scenario picked from the map: pending until the page's analysis changes, then compared with the cell
  const [picked, setPicked] = useState<Picked | null>(null);
  useEffect(() => {
    if (!picked) return;
    if (!picked.to && a !== picked.from) setPicked({ ...picked, to: a });
    else if (picked.to && a !== picked.to) setPicked(null);
  }, [a]); // eslint-disable-line react-hooks/exhaustive-deps
  const pending = picked && !picked.to && a === picked.from && loading;

  const isCurrent = (r: Row, c: Cell) => r.selRow && c.selCol;
  const choose = (ri: number, ci: number) => {
    const r = rows[ri], c = r.cells[ci];
    const sUsd = toUsd(c.size);
    if (!onSelect || sUsd === null || isCurrent(r, c)) return;
    const cents = Math.round(sUsd * 100) / 100;
    setPicked({ sizeUsd: cents, eps: r.eps, q: c.q, from: a });
    onSelect(cents, r.eps);
  };

  const onKey = (e: React.KeyboardEvent) => {
    const d = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], Home: [0, -999], End: [0, 999] }[e.key];
    if (!d) return;
    e.preventDefault();
    const nr = Math.min(rows.length - 1, Math.max(0, focusAt[0] + d[0]));
    const nc = Math.min(sizes.length - 1, Math.max(0, focusAt[1] + d[1]));
    setFocusAt([nr, nc]);
    gridRef.current?.querySelector<HTMLElement>(`[data-r="${nr}"][data-c="${nc}"]`)?.focus();
  };

  const shown = hover ?? pinned ?? (selRowIdx >= 0 && selColIdx >= 0 ? [selRowIdx, selColIdx] as [number, number] : null);
  const plateau = plateauOf(rows);
  const mono = qm.monotone;
  const bps = qm.rows.map((r) => r.breakpoints).filter((x): x is number => typeof x === "number");
  // x labels: every other column and the last, none touching another label or the selected column's
  const xLabelCols: number[] = [];
  for (let j = 0; j < sizes.length; j++) {
    if (!(j % 2 === 0 || j === sizes.length - 1) || Math.abs(j - selColIdx) <= 1) continue;
    if (xLabelCols.length && j - xLabelCols[xLabelCols.length - 1] < 2) { if (j === sizes.length - 1) xLabelCols[xLabelCols.length - 1] = j; continue; }
    xLabelCols.push(j);
  }
  // the map's takeaway: along your tolerance's row, the run of sale sizes sharing your cell's Q
  const takeaway = (() => {
    // an analysis made before the map carried the selected scenario (an older recording): say so rather than
    // leave the reader to find their sale between two grid columns
    if (selColIdx < 0 && a.params.size !== null) return `Your ${sizeLabel(a.params.size)} sale is not a column of this map: this analysis predates the map's own column for your scenario, so every cell is a grid size. The headline Q = ${quorumText(a.quorum)} is computed for your sale exactly.`;
    if (selRowIdx < 0 || selColIdx < 0) return null;
    const cells = rows[selRowIdx].cells, q = cells[selColIdx].q;
    let lo = selColIdx, hi = selColIdx;
    while (lo > 0 && cells[lo - 1].q === q) lo--;
    while (hi < cells.length - 1 && cells[hi + 1].q === q) hi++;
    const within = `Within ${epsText(rows[selRowIdx].eps)}`;
    const span = lo === hi ? `your ${sizeLabel(cells[selColIdx].size)} sale` : `every mapped sale from ${sizeLabel(cells[lo].size)} to ${sizeLabel(cells[hi].size)}`;
    const next = hi < cells.length - 1 ? cells[hi + 1] : null;
    if (q === 0) return `${within}, ${span} already exceeds the depth with every wallet present.`;
    if (q === null && !exhaustive) return `${within}, ${span} was not broken by any of the first ${kMax} withdrawals checked.`;
    if (q === null) return `${within}, no set of withdrawals breaks ${span}${next ? `; from ${sizeLabel(next.size)}, Q = ${quorumText(next.q)}` : ""}.`;
    return `${within}, ${span} ${lo === hi ? "has" : "all have"} Exit Quorum ${q}${next ? `; from ${sizeLabel(next.size)}, it is ${next.q === 0 ? "0 (the sale exceeds the depth outright)" : quorumText(next.q)}` : ""}.`;
  })();
  // the grid spans 0.05 %…60 % of this side's total modeled liquidity, so the total is the last grid size / 0.6
  const totalLiquidity = qm.sizes.length ? qm.sizes[qm.sizes.length - 1] / 0.6 : null;

  return (
    <div className={`qmap${pending ? " stale" : ""}`}>
      {pending && picked && (
        <div className="qmap-note" role="status">
          <span className="spinner" /> <span>Recomputing the whole page for <b>sell {usd(picked.sizeUsd, 2)} within {epsText(picked.eps)}</b>. This re-reads the pool from Solana and reruns every tab, the SDK check and the certificate; the map below is still the previous read.</span>
        </div>
      )}
      {picked?.to && a === picked.to && (
        <div className="qmap-note" role="status">
          {a.quorum === picked.q
            ? <span>Page updated to sell {usd(picked.sizeUsd, 2)} within {epsText(picked.eps)}: Exit Quorum {quorumText(a.quorum)}, as the map cell showed.</span>
            : <span>Page updated to sell {usd(picked.sizeUsd, 2)} within {epsText(picked.eps)}. The map cell showed Q = {quorumText(picked.q)}; the fresh read gives <b>Q = {quorumText(a.quorum)}</b>. The pool was read again ({new Date(picked.from.fetchedAt).toISOString().slice(11, 19)} → {new Date(a.fetchedAt).toISOString().slice(11, 19)} UTC) and the dollar size converted at the new price, so the map was computed on a different state.</span>}
        </div>
      )}
      {mono && !mono.ok && (
        <div className="warn" role="alert">
          <b>Data-quality warning:</b> {mono.count} of {mono.checked} cells break monotonicity. At a fixed reference and pool state, Q should not rise with sale size or fall as the tolerance widens.
          {mono.violations[0] && <> First: at {epsText(mono.violations[0].eps)} and {sizeLabel(mono.violations[0].size)}, Q = {quorumText(mono.violations[0].q)} next to {quorumText(mono.violations[0].prevQ)} at {mono.violations[0].along === "size" ? sizeLabel(mono.violations[0].prevSize) : epsText(mono.violations[0].prevEps)}.</>}
          {" "}Treat this map as suspect and report the pool.
        </div>
      )}

      {takeaway && <p className="qmap-takeaway">{takeaway}</p>}
      <div className="legend qmap-legend">
        <span className="legend-item"><span className="qkey q-zero">0</span>Sale already exceeds modeled capacity</span>
        <span className="legend-item"><span className="qkey q-b1 q-one">1</span>Single-wallet dependency</span>
        <span className="legend-item"><span className="qkey-ramp"><span className="qkey q-b2" /><span className="qkey q-b3" /><span className="qkey q-b4" /><span className="qkey q-b5" /></span>2–10</span>
        <span className="legend-item"><span className="qkey q-b6" />&gt;10</span>
        <span className="legend-item"><span className="qkey q-inf">∞</span>No modeled withdrawal set breaks the sale</span>
        {!exhaustive && <span className="legend-item"><span className="qkey q-open">&gt;k</span>Not evaluated past k</span>}
        {selColIdx >= 0 && selRowIdx >= 0 && <span className="legend-item"><span className="qkey qkey-sel" />Your scenario</span>}
      </div>

      <div className="qmap-scroll" ref={scrollRef}>
        <div className="qmap-grid" ref={gridRef} role="grid" aria-label="Exit Quorum by sale size (columns) and maximum average discount (rows)"
          style={{ ["--cols" as string]: sizes.length }} onKeyDown={onKey} onPointerLeave={() => setHover(null)}>
          <div className="qmap-corner" style={{ gridRow: 1, gridColumn: 1 }}>Max disc.</div>
          {selColIdx >= 0 && (
            <div className="qmap-selhead" style={{ gridRow: 1, gridColumn: selColIdx + 2 }}>Your sale<span className="faint"> ▾</span></div>
          )}
          {rows.map((r, i) => (
            <div key={`l${r.eps}`} role="rowheader" className={`qmap-rowlab${r.selRow ? " sel" : ""}`} style={{ gridRow: i + 2, gridColumn: 1 }}>
              {r.selRow && <span aria-hidden>▸ </span>}{epsText(r.eps)}
            </div>
          ))}
          {rows.map((r, i) => r.cells.map((c, j) => {
            const st = qState(c.q, exhaustive, kMax);
            const cur = isCurrent(r, c);
            return (
              <button key={`${i}-${j}`} type="button" role="gridcell" data-r={i} data-c={j}
                className={`qcell ${st.cls}${cur ? " cur" : ""}${shown && shown[0] === i && shown[1] === j ? " shown" : ""}`}
                style={{ gridRow: i + 2, gridColumn: j + 2 }}
                tabIndex={focusAt[0] === i && focusAt[1] === j ? 0 : -1}
                aria-label={`Sell ${sizeLabel(c.size)} within ${epsText(r.eps)}: Exit Quorum ${quorumText(c.q)}, ${st.label}${cur ? ", your scenario" : ""}`}
                onPointerDown={(e) => { lastPointer.current = e.pointerType; }}
                onPointerEnter={(e) => { if (e.pointerType === "mouse") setHover([i, j]); }}
                onFocus={() => { setFocusAt([i, j]); if (lastPointer.current !== "touch") setHover([i, j]); }}
                onBlur={() => setHover(null)}
                onClick={(e) => {
                  if (e.detail !== 0 && lastPointer.current === "touch") { setPinned([i, j]); return; }
                  choose(i, j);
                }}>
                {st.text}
              </button>
            );
          }))}
          {selRowIdx >= 0 && <div className="qmap-band" aria-hidden style={{ gridRow: selRowIdx + 2, gridColumn: `2 / span ${sizes.length}` }} />}
          {selColIdx >= 0 && <div className="qmap-band" aria-hidden style={{ gridRow: `2 / span ${rows.length}`, gridColumn: selColIdx + 2 }} />}
          {xLabelCols.map((j) => (
            <div key={`x${j}`} className="qmap-xlab" style={{ gridRow: rows.length + 2, gridColumn: j + 2 }}>{sizeLabel(sizes[j])}</div>
          ))}
          {selColIdx >= 0 && <div className="qmap-xlab sel" style={{ gridRow: rows.length + 2, gridColumn: selColIdx + 2 }}>{sizeLabel(sizes[selColIdx])}</div>}
        </div>
      </div>
      <div className="qmap-axis">Sale size {toUsd(1) !== null ? "(USD)" : `(${sym})`} →{onSelect ? <span className="faint"> · click a cell to analyze that scenario</span> : <span className="faint"> · the recorded read's scenario is fixed</span>}</div>

      {shown && rows[shown[0]] && (
        <Readout r={rows[shown[0]]} c={rows[shown[0]].cells[shown[1]]} st={qState(rows[shown[0]].cells[shown[1]].q, exhaustive, kMax)}
          current={isCurrent(rows[shown[0]], rows[shown[0]].cells[shown[1]])} headline={a.quorum} money={money} sizeLabel={sizeLabel} controllers={kMax}
          action={pinned && shown === pinned && onSelect && !isCurrent(rows[shown[0]], rows[shown[0]].cells[shown[1]]) ? () => choose(pinned[0], pinned[1]) : undefined} />
      )}

      {plateau && (
        <p className="qmap-plateau">
          From {epsText(plateau.from.eps)} to {epsText(plateau.to.eps)} every column shows the same Q
          {plateau.to.baseline > plateau.from.baseline * 1.005
            ? <>, while depth with all liquidity in place still grows ({money(plateau.from.baseline)} → {money(plateau.to.baseline)}). Q counts withdrawals, so it moves in whole steps: it changes only when a sale size crosses one of the worst-case depths R<sub>k</sub>. Hover a cell for the depths on either side of its Q.</>
            : <>, and depth with all liquidity in place stays at {money(plateau.to.baseline)}{totalLiquidity ? <>, {pctText(plateau.from.baseline / totalLiquidity)} of this side's modeled liquidity</> : null}{totalLiquidity && plateau.from.baseline / totalLiquidity >= 0.95
              ? <>: past {epsText(plateau.from.eps)} a wider tolerance has almost no liquidity left to reach, so neither depth nor Q moves.</>
              : <>. Q counts withdrawals, so it changes only when a sale size crosses one of the worst-case depths R<sub>k</sub>.</>}</>}
        </p>
      )}

      <details className="qmap-method">
        <summary>Methodology</summary>
        <ul>
          <li>Each cell is Q = min{"{"}k : R<sub>k</sub> &lt; sale{"}"}, where R<sub>k</sub> is the largest sale that still averages within ε of the reference after the <i>worst</i> k wallets withdraw. R<sub>0</sub>…R<sub>n</sub> come from one linear-programming dual per ε row, solved exactly at its breakpoints; no coalitions are enumerated.</li>
          <li>Your scenario ({epsText(a.params.eps)}) is one dual with <b>{a.breakpoints}</b> breakpoints: λ = 0 plus one per bin priced below the threshold τ. This is the count for your ε only.
            {bps.length > 0 && <> The {bps.length} grid rows solve {bps.length} duals with {Math.min(...bps)}–{Math.max(...bps)} breakpoints each ({bps.reduce((x, y) => x + y, 0).toLocaleString("en-US")} in all){qm.selected?.row ? `, plus your ε as its own row` : ""}.</>}</li>
          <li>{exhaustive ? <>Every row covers all {kMax.toLocaleString("en-US")} wallets, so ∞ is exact: no set of them, up to all of them, breaks the sale. No cell is "not evaluated".</> : <>Rows stop at k = {kMax}; "&gt;k" cells were not evaluated further.</>}</li>
          <li>Columns: 16 log-spaced sizes from 0.05 % to 60 % of this side's total liquidity, plus your sale as its own column{qm.selected?.sizeOnGrid ? " (here it falls on a grid point)" : ""}. Rows: 10 tolerances{qm.selected && !qm.selected.epsOnGrid ? ", plus your ε" : ""}. Your row and column are computed, not rounded to the nearest grid point.</li>
          <li>Address-level owners, unattributed liquidity fixed (the headline scenario). Rows other than your ε use a coalition-free form of the same dual that agrees to float rounding.</li>
          {mono && <li>Monotonicity checked on the {mono.checked} cells shown: Q {mono.ok ? "never rises with sale size and never falls with ε" : `breaks it in ${mono.count} places (warning above)`}.</li>}
        </ul>
      </details>
    </div>
  );
}

function Readout({ r, c, st, current, headline, money, sizeLabel, controllers, action }: {
  r: Row; c: Cell; st: { cls: string; label: string }; current: boolean; headline: number | null; controllers: number;
  money: (x: number | null) => string; sizeLabel: (s: number) => string; action?: () => void;
}) {
  const q = c.q;
  return (
    <div className="qmap-readout" aria-live="polite">
      <div className="qr-head">
        <span>Sell <b>{sizeLabel(c.size)}</b> within <b>{epsText(r.eps)}</b>{current && <span className="pill">your scenario</span>}</span>
        <span className="qr-q">Exit Quorum <b>{quorumText(q)}</b><span className="faint"> · {st.label}</span></span>
      </div>
      <div className="qr-body">
        {q === 0 && <>Even with every wallet in place, the largest sale within {epsText(r.eps)} is {money(c.fails)}, below this sale.</>}
        {q !== null && q > 0 && <>{q === 1 ? "With every wallet in place" : `After the worst ${q - 1} withdrawal${q - 1 === 1 ? "" : "s"}`}, {money(c.fits)} can be sold within {epsText(r.eps)}, enough for this sale; after the worst {q === 1 ? "single withdrawal" : q}, only {money(c.fails)}.</>}
        {q === null && <>Even if all {controllers.toLocaleString("en-US")} wallets withdraw, liquidity modeled as fixed (locked or unattributed) still covers {money(c.fits)} within {epsText(r.eps)}.</>}
        {" "}Depth with all liquidity in place at this tolerance: {money(r.baseline)}.
        {current && (q === headline ? <> This is the headline Exit Quorum.</> : <> <b>The headline says {quorumText(headline)}: the two should agree; please report this pool.</b></>)}
      </div>
      {action && <button type="button" className="qr-apply" onClick={action}>Analyze this scenario</button>}
    </div>
  );
}
