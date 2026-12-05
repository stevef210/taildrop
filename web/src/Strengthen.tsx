/**
 * Strengthen tab (TailDrop Architect): the least protected (locked) quote inventory to add, in the
 * permitted bins, so the sale survives ANY k withdrawals. Extracted from App.tsx so the tab's
 * components live in one file.
 *
 * Layout: objective (sale, ε, target k) → headline at the first budget that needs reinforcement
 * (k = Q) → the budgets around Q → the resilience cost curve A(k) with its marginal cost → what the
 * number is and is not → the earlier k = 1…5 table and the per-bin costs as advanced evidence.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, type Analysis, type ArchitectResult, type ArchitectStep, type ArchitectCurvePoint, type ArchitectScope, type SnapshotStamp as Stamp } from "./api";
import { SnapshotStamp } from "./SnapshotStamp";
import { pct, quorumText, usd, usdTick } from "./format";
import { EPS_INPUT, SIZE_INPUT, architectBase, bufferCase } from "./strengthen-model";

/** The capacity buffer the tab offers: +5% on the sale, re-optimised (the recordings carry the same rate). */
const BUFFER = 0.05;
type Buffered = NonNullable<ArchitectResult["buffered"]>;

export type ArchState = { key: string; r: ArchitectResult | null; err: string | null; busy: boolean };
type Req = Record<string, string | number | undefined>;

/** a small share without rounding to "0.0%" */
const share = (x: number) => (x > 0 && x < 0.001 ? "<0.1%" : pct(x, x < 0.1 ? 1 : 0));
const exits = (k: number) => `${k} withdrawal${k === 1 ? "" : "s"}`;

/** The cost curve's heading: what surviving Q withdrawals costs, and surviving every modeled LP. */
function curveTakeaway(pts: ArchitectCurvePoint[] | null, Q: number, n: number, qUsd: (x: number | null | undefined) => number | null): string | null {
  if (!pts?.length) return null;
  const cost = (k: number) => {
    const p = pts.find((x) => x.k === k);
    return !p ? null : p.status === "already-met" ? 0 : p.status === "optimal" && p.quote !== null ? qUsd(p.quote) ?? p.quote : null;
  };
  const atQ = cost(Q), all = Q < n ? cost(n) : null;
  if (atQ === null) return null;
  return `Surviving ${exits(Q)} takes ${usd(atQ)} of protected liquidity${all !== null ? `; surviving all ${n}, ${usd(all)}` : ""}`;
}

/** Fallback scope text for responses from before Dec 4 (the recorded example); the server sends the same. */
const SCOPE_FALLBACK = (n: number): ArchitectScope => ({
  objective: `Minimum protected quote inventory across the ${n} permitted bins`,
  candidates: "Permitted bins run from the active bin outward on the sale's side while the bin's net price after fees is at or above the threshold τ, so every added unit sells within the tolerance.",
  outsideBand: "The constraint is on the sale's average price, so liquidity in bins below τ also counts (better bins' surplus pays for it) and is cheaper per unit: with those bins allowed the minimum can be lower. It is a minimum over the permitted bins, not over every placement.",
  excluded: [
    "sold-token (base) inventory a deposit into the active bin may need",
    "position accounts, bin-array rent and other account rent",
    "transaction and priority fees",
    "how long the liquidity must stay locked, and what locking it costs its owner",
    "whether anyone can or will deploy it (deployability)",
  ],
  frozen: "Holds against withdrawals in this frozen snapshot. Locking stops withdrawal, not trading: other sellers can trade into the added liquidity first, turning its quote into the sold token, so it is not a guarantee after later trading.",
  optimality: "",
});

/** Every solved budget in a response, by k (frontier, targets and any on-demand extras), preferring a full re-check. */
function stepsByK(r: ArchitectResult | null, extra: ArchitectStep[]): Map<number, ArchitectStep> {
  const m = new Map<number, ArchitectStep>();
  for (const s of [...(r?.frontier ?? []), ...(r?.targets ?? []), ...extra]) {
    const prev = m.get(s.k);
    if (!prev || (prev.verifiedWith === "dualDepth" && s.verifiedWith !== "dualDepth")) m.set(s.k, s);
  }
  return m;
}

/** The budget the headline is about: Q itself, the first one that needs reinforcement. */
const defaultTarget = (q: number | null) => (q === null ? null : Math.max(0, q));

function currentText(q: number): string {
  if (q === 0) return "The sale does not fit within the tolerance even with every LP present.";
  if (q === 1) return "Survives no withdrawal: the sale fits only while every LP stays.";
  return `Survives any ${exits(q - 1)}.`;
}

/* ---------------- Overview line ---------------- */

/** One line of the Strengthen result on the Overview: the minimum to survive any Q withdrawals. */
export function StrengthenLine({ a, arch, onOpen }: { a: Analysis; arch: ArchState | null; onOpen: () => void }) {
  const q = a.quorum;
  const r = arch?.r ?? null;
  const qUsd = (x: number | null | undefined) => (x === null || x === undefined || !r?.quoteUsd ? null : x * r.quoteUsd);
  let text: ReactNode;
  if (q === null) text = "No set of withdrawals can stop this sale, so there is nothing to strengthen.";
  else if (!r && (!arch || arch.busy)) text = <span className="busy inline"><span className="spinner" />Solving how much locked liquidity would protect this sale…</span>;
  else if (!r) text = <span className="muted">Could not solve the reinforcement: {arch?.err}</span>;
  else {
    const want = defaultTarget(q)!;
    const st = stepsByK(r, []).get(want) ?? stepsByK(r, []).get(Math.max(1, Math.min(5, q)));
    if (!st) text = "No reinforcement target in range.";
    else if (st.status === "optimal") {
      text = <>{currentText(q)} {st.k === 0 ? "To fit it with every LP present" : `To survive any ${exits(st.k)}`}: at least <b>{usd(qUsd(st.quote))}</b> of protected quote across the {r.candidates} permitted bins (Exit Quorum {quorumText(st.quorumBefore)} → {quorumText(st.quorumAfter)}).</>;
    } else if (st.status === "already-met") text = <>{st.k === 0 ? "This sale already fits with every LP present." : `This sale already survives any ${exits(st.k)}.`}</>;
    else if (st.status === "infeasible") text = <>No protected liquidity within the tolerance makes this sale survive any {exits(st.k)}.</>;
    else text = <>The reinforcement solver stopped at its iteration limit for {exits(st.k)}.</>;
  }
  return (
    <div className="ov-line">
      <span className="ov-label">Strengthen</span>
      <p>{text}</p>
      <button className="link-btn" onClick={onOpen}>Open Strengthen →</button>
    </div>
  );
}

/* ---------------- the tab ---------------- */

export function StrengthenPanel({ a, arch, sym, address, q, sizeUsd, eps, onScenario, recorded }: {
  a: Analysis; arch: ArchState | null; sym: string; address: string; q: Req | null;
  sizeUsd: number; eps: number; onScenario: (s: { sizeUsd: number; eps: number }) => void; recorded: boolean;
}) {
  const r = arch?.r ?? null, err = arch?.err ?? null, busy = arch?.busy ?? false;
  const Q = a.quorum;
  const n = r?.controllers ?? a.controllers.count;
  const qsym = a.tokens.quote.symbol ?? "quote";
  const qUsd = (x: number | null | undefined) => (x === null || x === undefined || !r?.quoteUsd ? null : x * r.quoteUsd);
  const sUsd = (x: number | null | undefined) => (x === null || x === undefined || !r?.soldUsd ? null : x * r.soldUsd);

  // budgets solved on demand (target k not in the default set), and the cost curve, both per architect result
  // each on-demand budget keeps the read it was solved on, so a budget from another read can be labeled
  const [extra, setExtra] = useState<{ key: string; steps: ArchitectStep[]; stamps: Array<Stamp | null> }>({ key: "", steps: [], stamps: [] });
  const [extraBusy, setExtraBusy] = useState<number | null>(null);
  const [extraErr, setExtraErr] = useState<string | null>(null);
  const [curveState, setCurve] = useState<{ key: string; pts: ArchitectCurvePoint[] | null; snapshot?: Stamp | null; err?: string; busy: boolean } | null>(null);
  const key = arch?.key ?? "";
  // the cost curve of this result only (one solved for an earlier scenario is never shown with this one)
  const curve = curveState?.key === key ? curveState : null;
  // the result follow-up requests build on: null while the page re-solves (r is then the previous scenario's)
  const ready = architectBase(arch, address) !== null;
  const extraSteps = extra.key === key ? extra.steps : [];
  const steps = useMemo(() => stepsByK(r, extraSteps), [r, extraSteps]);

  const [target, setTarget] = useState<number | null>(defaultTarget(Q));
  useEffect(() => { setTarget(defaultTarget(Q)); }, [key, Q]);
  const step = target === null ? null : steps.get(target) ?? null;

  // solve a target k that is not among the default budgets
  useEffect(() => {
    if (!ready || !r || target === null || steps.has(target) || !q || recorded) return;
    let cancel = false;
    setExtraBusy(target); setExtraErr(null);
    // at: the same read as the table (servers with snapshot pinning answer from it; others ignore it)
    // size, not sizeUsd: the same token quantity as the table even if this server answers from another read
    api.architect(address, { ...q, sizeUsd: undefined, size: r.size, at: r.fetchedAt, kMax: 5, ks: target })
      .then((x) => {
        if (cancel) return;
        const s = x.targets?.find((t) => t.k === target);
        if (!s) { setExtraErr("The server did not return this budget."); return; }
        setExtra((prev) => ({ key, steps: [...(prev.key === key ? prev.steps : []), s], stamps: [...(prev.key === key ? prev.stamps : []), x.snapshot ?? null] }));
      })
      .catch((e) => { if (!cancel) setExtraErr((e as Error).message); })
      .finally(() => { if (!cancel) setExtraBusy(null); });
    return () => { cancel = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, r, target, key]);

  // the resilience cost curve: every k from Q − 1 to n, fetched when this tab shows a result
  useEffect(() => {
    // not ready: the page has moved to another pool, or is re-solving and r is the previous scenario's
    if (!ready || !r || Q === null || !q || curve?.key === key) return;
    // a recording made with the curve carries it; older recordings and servers do not
    // (a recording without it hides the section rather than showing an apology)
    if (recorded || !r.targets) { setCurve({ key, pts: r.curve ?? null, busy: false, err: r.curve || recorded ? undefined : "This server did not return a cost curve." }); return; }
    let cancel = false;
    setCurve({ key, pts: null, busy: true });
    api.architect(address, { ...q, sizeUsd: undefined, size: r.size, at: r.fetchedAt, kMax: 5, curve: 1 })
      .then((x) => { if (!cancel) setCurve({ key, pts: x.curve ?? null, snapshot: x.snapshot ?? null, busy: false, err: x.curve ? undefined : "The server did not return a curve." }); })
      .catch((e) => { if (!cancel) setCurve({ key, pts: null, busy: false, err: (e as Error).message }); });
    return () => { cancel = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, r, key, Q]);

  // capacity buffer: the target budgets re-optimised for a sale 5% larger, off by default; a recording carries it,
  // a live page asks for it once per architect result (and again for a target outside the default budgets)
  const [bufOn, setBufOn] = useState(false);
  const [buf, setBuf] = useState<{ key: string; data: Buffered | null; busy: boolean; err?: string } | null>(null);
  const bufKey = `${key}|${target ?? ""}`;
  useEffect(() => {
    if (!bufOn || !ready || !r || Q === null || buf?.key === bufKey) return;
    const has = (b: Buffered | null | undefined) => !!b && (target === null || b.targets.some((t) => t.k === target));
    if (has(r.buffered) || recorded || !q) { setBuf({ key: bufKey, data: r.buffered ?? null, busy: false, err: r.buffered ? undefined : "The capacity buffer is not part of this recording." }); return; }
    if (buf?.data && has(buf.data) && buf.key.startsWith(`${key}|`)) { setBuf({ ...buf, key: bufKey }); return; }
    let cancel = false;
    setBuf({ key: bufKey, data: null, busy: true });
    const ks = target !== null && !r.targets?.some((t) => t.k === target) ? target : undefined;
    // the same token quantity as the table (size, not sizeUsd: a fresh CoinGecko price would change the sale),
    // on the same read; an answer from another read is not mixed into this one
    api.architect(address, { ...q, sizeUsd: undefined, size: r.size, at: r.fetchedAt, kMax: 5, buffer: BUFFER, ks })
      .then((x) => {
        if (cancel) return;
        const other = !!x.fetchedAt && !!r.fetchedAt && x.fetchedAt !== r.fetchedAt;
        setBuf({ key: bufKey, data: other ? null : x.buffered ?? null, busy: false,
          err: other ? "This server no longer holds the read the table was computed on, so the buffer cannot be compared on it: reload the page to compute both on one read." : x.buffered ? undefined : "The server did not return a buffered design." });
      })
      .catch((e) => { if (!cancel) setBuf({ key: bufKey, data: null, busy: false, err: (e as Error).message }); });
    return () => { cancel = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bufOn, ready, r, bufKey, Q]);
  const bufData = bufOn && buf?.key === bufKey ? buf.data : null;
  const bufStep = (k: number) => bufData?.targets.find((t) => t.k === k) ?? null;

  const scope = r?.scope ?? SCOPE_FALLBACK(r?.candidates ?? 0);
  // the pool answer's read (the header); the architect asks for it with `at`, and the stamp says if it got another
  const pageRead = { fetchedAt: a.fetchedAt, slot: a.snapshot?.slot ?? a.slots.pair };
  const extraIdx = target === null ? -1 : extraSteps.findIndex((s) => s.k === target);
  const targetStamp = extraIdx >= 0 && extra.key === key ? extra.stamps[extraIdx] : null;
  const targetKs = useMemo(() => {
    if (Q === null) return [];
    const base = r?.targets?.map((t) => t.k) ?? [Q - 1, Q, Q + 1, Q + 3, n].filter((k) => k >= 0 && k <= n && steps.has(k));
    return [...new Set([...base, ...extraSteps.map((s) => s.k)])].sort((x, y) => x - y);
  }, [r, Q, n, steps, extraSteps]);
  const kLabel = (k: number) => (Q === null ? "" : k === Q - 1 ? "today" : k === Q ? "first that needs it" : k === n ? "all modeled LPs" : "");

  return (
    <section className="panel architect">
      <h2>Strengthen: protected liquidity to survive more withdrawals</h2>
      <p className="sub">
        The inverse question. Exit Quorum counts the withdrawals that break this {usd(sUsd(r?.size ?? null) ?? sizeUsd)} {sym} sale; Strengthen asks how much
        protected (locked) quote liquidity, and in which bins, would let it stay within {pct(a.params.eps, 1)} after <i>any</i> k LPs withdraw.
        An exact linear program over the same dual breakpoints as the quorum.
      </p>

      <Objective sizeUsd={sizeUsd} eps={eps} onScenario={onScenario} recorded={recorded} target={target} setTarget={setTarget} Q={Q} n={n} kLabel={kLabel}
        solvable={recorded ? [...steps.keys()].sort((x, y) => x - y) : null} />

      {Q === null && <p className="muted">No set of withdrawals can stop this sale: fixed liquidity covers it, so there is nothing to strengthen.</p>}
      {Q !== null && (busy || !arch) && !r && <div className="busy"><span className="spinner" /> Solving the reinforcement program…</div>}
      {err && <div className="error">{err}</div>}

      {r && Q !== null && target !== null && (
        <>
          {busy && <div className="busy"><span className="spinner" /> Re-solving for the new scenario: the figures below are still the previous one's…</div>}
          <SnapshotStamp s={r.snapshot} page={pageRead} label="Computed on" note="the same read as the header and every other tab" />
          {targetStamp && r.snapshot && targetStamp.fetchedAt !== r.snapshot.fetchedAt && (
            <SnapshotStamp s={targetStamp} page={{ fetchedAt: r.snapshot.fetchedAt, slot: r.snapshot.slot }} label={`Survive any ${target} computed on`} />
          )}
          <Headline Q={Q} target={target} step={step} r={r} qsym={qsym} qUsd={qUsd} sUsd={sUsd} busy={extraBusy === target} err={extraErr} scope={scope} />
          <CapacityBuffer on={bufOn} setOn={setBufOn} state={bufOn && buf?.key === bufKey ? buf : null} target={target} step={step} sUsd={sUsd} qUsd={qUsd} Q={Q} />

          <h3 className="subhead">The budgets around Exit Quorum</h3>
          <div className="table-card">
            <div className="table-wrap">
              <table className="vtable arch-targets">
                <thead><tr>
                  <th>Survive any</th>
                  <th className="r" title="Largest sale within the tolerance after the worst k withdrawals, today">Depth after worst k</th>
                  <th className="r">Minimum added protected quote</th>
                  {bufData && <th className="r" title="The same budget re-optimised for a sale 5% larger: a planning margin, not numerical feasibility">With +{pct(bufData.rate, 0)} buffer</th>}
                  <th className="r" title="Added quote as a share of the quote liquidity already on the sale's side of the pool">Of side quote</th>
                  <th className="r" title="Net price after fees, relative to spot">Where (below spot)</th>
                  <th className="r">Q after</th>
                  <th className="r" title="Weak-duality gap between the cost and the lower bound on any placement in the permitted bins">Optimality</th>
                </tr></thead>
                <tbody>
                  {targetKs.map((k) => {
                    const f = steps.get(k);
                    return (
                      <tr key={k} className={k === target ? "current" : undefined} onClick={() => setTarget(k)} style={{ cursor: "pointer" }}>
                        <td><b>{exits(k)}</b>{kLabel(k) && <span className="faint"> · {kLabel(k)}</span>}</td>
                        <td className="r">{f ? usd(sUsd(f.before)) : "…"}</td>
                        <td className="r">{!f ? "…" : f.status === "already-met" ? <span className="qbadge good"><span className="ico" aria-hidden>✓</span> already holds</span> : f.status === "optimal" ? <b>{usd(qUsd(f.quote))}</b> : f.status}</td>
                        {bufData && (() => {
                          const c = bufferCase(f, bufStep(k));
                          return <td className="r">{c.kind === "holds" ? "already holds" : c.kind === "needs" ? <b>{usd(qUsd(c.quote))}</b> : c.kind === "more" ? <><b>{usd(qUsd(c.quote))}</b> <span className="faint">×{c.ratio.toFixed(2)}</span></> : c.kind === "unreachable" ? "not reachable" : "—"}</td>;
                        })()}
                        <td className="r">{f?.quote && r.sideQuoteTotal > 0 ? share(f.quote / r.sideQuoteTotal) : "—"}</td>
                        <td className="r nowrap">{f ? where(f) : "—"}</td>
                        <td className="r">{!f ? "—" : f.status === "already-met" ? quorumText(f.quorumBefore) : `${quorumText(f.quorumBefore)} → ${quorumText(f.quorumAfter)}`}</td>
                        <td className="r">{f?.status === "optimal" ? optText(f) : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {!(recorded && !curve?.pts?.length) && <>
          <h3 className="subhead">{curveTakeaway(curve?.pts ?? null, Q, n, qUsd) ?? "Resilience cost curve"}</h3>
          <p className="sub">Resilience cost curve: the minimum protected quote to add, A(k), so the sale survives any k withdrawals, for this sale, tolerance and set of permitted bins. It never falls as k grows (each extra withdrawal can only remove depth); the bars show what one more withdrawal costs (marginal cost, MC<sub>k</sub> = A(k+1) − A(k)).</p>
          {curve?.busy && <div className="busy"><span className="spinner" /> Solving every budget from {exits(Math.max(0, Q - 1))} to all {n} LPs…</div>}
          {curve?.err && <p className="muted">{curve.err}</p>}
          {curve?.pts && curve.pts.length > 1 && (
            <div className="chart-frame">
              <CostCurve pts={curve.pts} qUsd={qUsd} Q={Q} n={n} target={target} onPick={setTarget} />
              {curve.snapshot && r.snapshot && curve.snapshot.fetchedAt !== r.snapshot.fetchedAt && (
                <SnapshotStamp s={curve.snapshot} page={{ fetchedAt: r.snapshot.fetchedAt, slot: r.snapshot.slot }} label="Curve computed on" />
              )}
              <p className="faint arch-note">Each point re-checked on its reinforced pool with the coalition-free dual curve (the headline and table use the full dual with coalitions). {curve.pts.length} budgets, {Math.round(curve.pts.reduce((s, p) => s + p.ms, 0))} ms of solving{recorded ? ", computed from this recording's own snapshot" : " on this server"}.</p>
            </div>
          )}
          </>}

          <ScopeNote scope={scope} candidates={r.candidates} bandBelowSpot={r.bandBelowSpot} />

          <details className="arch-advanced">
            <summary>Advanced evidence: k = 1…{r.frontier.length}, baselines and per-bin costs</summary>
            <FrontierTable r={r} sel={target} onSel={setTarget} qUsd={qUsd} sUsd={sUsd} />
            {step && step.status === "optimal" && step.perBin.length > 0 && (
              <div className="architect-detail">
                <div className="label">Survive any {step.k}: cost if all of it goes into one bin, by distance below spot (axis not from zero; the optimum can mix bins and cost less: {usd(qUsd(step.quote))})</div>
                <PerBinCost step={step} qUsd={qUsd} />
                <p className="faint arch-note">
                  {step.binSpan > 0 && `${step.binSpan} bin${step.binSpan === 1 ? "" : "s"} wide: ${step.positionsNeeded} position${step.positionsNeeded === 1 ? "" : "s"}. `}
                  {step.constraints} constraints, {step.pivots} pivots, {step.ms} ms.
                </p>
              </div>
            )}
            <ul className="assumptions">{r.assumptions.map((x) => <li key={x}>{x}</li>)}</ul>
          </details>
        </>
      )}
    </section>
  );
}

function where(f: ArchitectStep): string {
  if (!f.allocation.length) return "—";
  const lo = Math.min(...f.allocation.map((x) => x.belowSpot)), hi = Math.max(...f.allocation.map((x) => x.belowSpot));
  return `${f.allocation.length > 1 ? `${f.allocation.length} bins, ` : ""}${hi - lo < 1e-4 ? pct(lo, 1) : `${pct(lo, 1)}–${pct(hi, 1)}`}`;
}

function optText(f: ArchitectStep): string {
  const o = f.optimality;
  if (!o) return "by construction";
  if (o.proven) return o.gap < 1e-9 ? "proven, gap 0" : `proven, gap ${o.gap.toExponential(0)}`;
  return `gap ${pct(o.gap, 2)}`;
}

/* ---------------- objective selector ---------------- */

function Objective({ sizeUsd, eps, onScenario, recorded, target, setTarget, Q, n, kLabel, solvable }: {
  sizeUsd: number; eps: number; onScenario: (s: { sizeUsd: number; eps: number }) => void; recorded: boolean;
  target: number | null; setTarget: (k: number) => void; Q: number | null; n: number; kLabel: (k: number) => string;
  /** the only budgets that can be shown (a recorded pool cannot solve new ones); null = any k */
  solvable: number[] | null;
}) {
  const [size, setSize] = useState(String(sizeUsd));
  const [e, setE] = useState(String(+(eps * 100).toFixed(2)));
  useEffect(() => setSize(String(sizeUsd)), [sizeUsd]);
  useEffect(() => setE(String(+(eps * 100).toFixed(2))), [eps]);
  const sz = Number(size), ep = Number(e) / 100;
  const valid = sz > 0 && ep > 0 && ep < 1;
  const changed = valid && (sz !== sizeUsd || Math.abs(ep - eps) > 1e-9);
  const options = Q === null ? [] : solvable ?? Array.from({ length: n + 1 }, (_, k) => k);
  return (
    <form className="arch-objective" onSubmit={(ev) => { ev.preventDefault(); if (changed) onScenario({ sizeUsd: sz, eps: ep }); }}>
      {/* a recorded read's sale is fixed: shown as text, not as fields that cannot be changed (audit B9) */}
      {recorded ? (
        <p className="arch-fixed">Sale: <b>{usd(sizeUsd)}</b> within <b>{pct(eps, 1)}</b>, fixed in the recording</p>
      ) : (<>
        <label className="field">Target sale (USD)
          <input type="number" {...SIZE_INPUT} value={size} onChange={(ev) => setSize(ev.target.value)} />
        </label>
        <label className="field" title="Max average discount of the sale against the reference price">Max average discount (%)
          <input type="number" {...EPS_INPUT} value={e} onChange={(ev) => setE(ev.target.value)} />
        </label>
        <button type="submit" className="ghost" disabled={!changed} title="Sale size and discount are the page's scenario: changing them re-reads the pool and recomputes every tab">Recompute all tabs</button>
      </>)}
      <label className="field">Target: survive any k
        <select value={target ?? ""} onChange={(ev) => setTarget(Number(ev.target.value))} disabled={Q === null}>
          {options.map((k) => <option key={k} value={k}>{k}{kLabel(k) ? ` (${kLabel(k)})` : ""}</option>)}
        </select>
      </label>
      <p className="faint arch-objective-note">
        {recorded ? "Only the budgets this recording solved can be shown. Analyze live to change the sale." : <>Sale size and discount are shared with the whole page: <b>Recompute all tabs</b> re-reads the pool. Changing k only solves that budget, on demand.</>}
      </p>
    </form>
  );
}

/* ---------------- headline ---------------- */

function Headline({ Q, target, step, r, qsym, qUsd, sUsd, busy, err, scope }: {
  Q: number; target: number; step: ArchitectStep | null; r: ArchitectResult; qsym: string;
  qUsd: (x: number | null | undefined) => number | null; sUsd: (x: number | null | undefined) => number | null;
  busy: boolean; err: string | null; scope: ArchitectScope;
}) {
  const certK = Math.max(1, Q);
  let main: ReactNode;
  if (!step) main = busy ? <span className="busy inline"><span className="spinner" />Solving survive any {exits(target)}…</span> : <span className="muted">{err ?? "Not solved yet."}</span>;
  else if (step.status === "already-met") main = <>Already holds: <b>$0</b> needed. {target === 0 ? "The sale fits with every LP present today." : `The sale survives any ${exits(target)} today.`}</>;
  else if (step.status === "infeasible") main = <>No amount of protected quote does it: no bin on the sale's side within the tolerance after fees can take added quote{r.candidates === 0 ? " (there are no permitted bins)" : ""}.</>;
  else if (step.status !== "optimal") main = <>The solver stopped at its iteration limit.</>;
  else main = (
    <>
      {scope.objective}: <b className="arch-big">{usd(qUsd(step.quote))}</b>
      <span className="muted"> ({fmtQuote(step.quote)} {qsym}{r.sideQuoteTotal > 0 && step.quote ? `, ${share(step.quote / r.sideQuoteTotal)} of the quote already on the sale's side` : ""})</span>
    </>
  );
  return (
    <div className="arch-headline">
      <div className="arch-hl-rows">
        <div><span className="arch-hl-label">Current</span><span>{currentText(Q)}</span></div>
        <div><span className="arch-hl-label">Target</span><span>{target === 0 ? "Fit the sale with every LP present." : `Survive any ${exits(target)}.`}{target === Q && Q > 0 && " The first budget that needs reinforcement."}</span></div>
        <div><span className="arch-hl-label">Minimum</span><span>{main}</span></div>
        {step?.status === "optimal" && (
          <div><span className="arch-hl-label">Where</span><span>{step.allocation.map((x) => `${usd(qUsd(x.quote))} in bin ${x.binId} (${pct(x.belowSpot, 2)} below spot)`).join(" + ")}. Exit Quorum {quorumText(step.quorumBefore)} → {quorumText(step.quorumAfter)}.</span></div>
        )}
      </div>
      {step?.status === "optimal" && (
        <ul className="vbadges arch-evidence">
          <li className={step.verified ? "ok" : "no"} title="Recomputed independently of the LP: the allocation is merged into the pool and the worst case after any k withdrawals is solved again">
            <span aria-hidden>{step.verified ? "✓" : "✕"}</span> Feasibility verified: after any {exits(step.k)} the reinforced pool still takes {usd(sUsd(step.after))} ≥ the sale
          </li>
          {step.optimality ? (
            <li className={step.optimality.proven ? "ok" : "na"} title={scope.optimality || "Weak duality: the solver's dual weights, checked against the constraint matrix, bound the cost of any placement in the permitted bins from below"}>
              <span aria-hidden>{step.optimality.proven ? "✓" : "–"}</span> Optimality {step.optimality.proven ? "proven" : "bounded"}: no placement in the {r.candidates} permitted bins costs less than {usd(qUsd(step.optimality.lowerBound))} (gap {step.optimality.gap < 1e-9 ? "0" : pct(step.optimality.gap, step.optimality.gap < 0.001 ? 4 : 2)})
            </li>
          ) : (
            <li className="na"><span aria-hidden>–</span> Feasibility verified; optimality from the solver's construction (METHOD §4c)</li>
          )}
          {step.k === certK && <li className="ok" title="The Exit Certificate carries this reinforcement with its dual weights; the offline verifier re-checks feasibility and the dual bound"><span aria-hidden>✓</span> In the Exit Certificate (k = {certK}), re-checked offline</li>}
        </ul>
      )}
    </div>
  );
}

/**
 * Capacity buffer: the selected budget re-optimised for a sale 5% larger. The cost is solved again
 * for the larger sale (other bins can win), not the unbuffered cost scaled by 1.05. A planning margin
 * the user opts into; the solver's numerical margin (each design clears its sale by 1e-7 relative,
 * then the reinforced pool is re-verified) is separate and always on.
 */
function CapacityBuffer({ on, setOn, state, target, step, sUsd, qUsd, Q }: {
  on: boolean; setOn: (x: boolean) => void; state: { data: Buffered | null; busy: boolean; err?: string } | null;
  target: number; step: ArchitectStep | null; Q: number;
  sUsd: (x: number | null | undefined) => number | null; qUsd: (x: number | null | undefined) => number | null;
}) {
  const data = state?.data ?? null;
  const bs = data?.targets.find((t) => t.k === target) ?? null;
  const c = bufferCase(step, bs);
  const what = target === 0 ? "fit it with every LP present" : `survive any ${exits(target)}`;
  let body: ReactNode = null;
  if (state?.busy) body = <span className="busy inline"><span className="spinner" />Re-optimising for the larger sale…</span>;
  else if (state?.err) body = <span className="muted">{state.err}</span>;
  else if (data) {
    const sale = <b>{usd(sUsd(data.size))}</b>;
    body = <>
      {c.kind === "holds" && <>Designed for a {sale} sale: the pool already holds it after any {exits(target)}, so the buffer adds nothing here.</>}
      {c.kind === "needs" && <>Designed for a {sale} sale: <b className="arch-big">{usd(qUsd(c.quote))}</b> of protected quote to {what}. The unbuffered sale needs nothing at this budget.</>}
      {c.kind === "more" && <>Designed for a {sale} sale: <b className="arch-big">{usd(qUsd(c.quote))}</b> of protected quote to {what}, {c.ratio.toFixed(2)}× the unbuffered {usd(qUsd(step?.quote))}. The program is solved again for the larger sale, so the cost is not the unbuffered one scaled by {(1 + data.rate).toFixed(2)}.</>}
      {c.kind === "unreachable" && <>No placement in the permitted bins lets a {sale} sale {what}.</>}
      {c.kind === "unknown" && <>This budget was not solved with the buffer.</>}
      {data.quorum !== Q && <> Exit Quorum for the {sale} sale is {quorumText(data.quorum)}, against {quorumText(Q)} for the sale itself.</>}
    </>;
  }
  return (
    <div className="arch-buffer">
      <label className="field check"><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> Add a capacity buffer: +{pct(BUFFER, 0)} on the sale, re-optimised</label>
      {on && <p className="arch-buffer-body">{body}</p>}
      {on && <p className="faint arch-buffer-note">A capacity buffer is planning headroom you choose, in case the sale or the pool moves before it executes. It is not numerical feasibility: every design, buffered or not, is solved to clear its own sale by a relative 10<sup>−7</sup> and then re-verified on the reinforced pool, which only guards against rounding.</p>}
    </div>
  );
}

function fmtQuote(x: number | null): string {
  if (x === null || !isFinite(x)) return "—";
  return x >= 100 ? Math.round(x).toLocaleString("en-US") : Number(x.toPrecision(4)).toLocaleString("en-US");
}

/* ---------------- scope ---------------- */

function ScopeNote({ scope, candidates, bandBelowSpot }: { scope: ArchitectScope; candidates: number; bandBelowSpot: number | null }) {
  return (
    <div className="arch-scope">
      <h3 className="subhead">What this number is, and what it is not</h3>
      <ul>
        <li><b>A minimum over {candidates} permitted bins.</b> {scope.candidates}{bandBelowSpot !== null && ` Here: net prices from spot to ${pct(bandBelowSpot, 1)} below it.`}</li>
        <li><b>Not a minimum over every placement.</b> {scope.outsideBand}</li>
        <li><b>Quote inventory, not the total cost of deploying it.</b> Not included: {scope.excluded.join("; ")}.</li>
        <li><b>A frozen snapshot.</b> {scope.frozen}</li>
      </ul>
    </div>
  );
}

/* ---------------- the earlier k = 1…5 table ---------------- */

function FrontierTable({ r, sel, onSel, qUsd, sUsd }: {
  r: ArchitectResult; sel: number | null; onSel: (k: number) => void;
  qUsd: (x: number | null | undefined) => number | null; sUsd: (x: number | null | undefined) => number | null;
}) {
  return (
    <div className="table-card">
      <div className="table-wrap">
        <table className="vtable">
          <thead><tr><th>Survive any</th><th className="r">Depth after worst k</th><th className="r">Add (locked)</th><th className="r" title="Added quote liquidity as a share of the quote liquidity already on the sale's side of the pool">Of side liquidity</th><th className="r" title="Net price after fees, relative to spot">Where (net, below spot)</th><th className="r">Q after</th><th className="r" title="Cost of reaching the same guarantee with the cheapest single bin">Best single bin</th><th className="r" title="Cost of reaching the same guarantee by spreading liquidity evenly over every in-band bin">Spread evenly</th></tr></thead>
          <tbody>
            {r.frontier.map((f) => (
              <tr key={f.k} className={f.k === sel ? "current" : undefined} onClick={() => onSel(f.k)} style={{ cursor: "pointer" }}>
                <td><b>{exits(f.k)}</b></td>
                <td className="r">{usd(sUsd(f.before))}</td>
                <td className="r">{f.status === "already-met" ? <span className="qbadge good"><span className="ico" aria-hidden>✓</span> already holds</span> : f.status === "optimal" ? <b>{usd(qUsd(f.quote))}</b> : f.status}</td>
                <td className="r">{f.quote && r.sideQuoteTotal > 0 ? share(f.quote / r.sideQuoteTotal) : "—"}</td>
                <td className="r nowrap">{where(f)}</td>
                <td className="r">{f.status === "already-met" ? quorumText(f.quorumBefore) : `${quorumText(f.quorumBefore)} → ${quorumText(f.quorumAfter)}`}</td>
                <td className="r">{f.singleBin ? usd(qUsd(f.singleBin.quote)) : "—"}</td>
                <td className="r">{f.uniformInBand ? `${usd(qUsd(f.uniformInBand.quote))} (+${pct(f.quote ? f.uniformInBand.quote / f.quote - 1 : 0, 0)})` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------------- charts ---------------- */

/** Container width in CSS pixels, so chart text stays at its real size on phones. */
function useWidth(fallback = 640) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(260, Math.round(el.clientWidth))));
    ro.observe(el);
    setW(Math.max(260, Math.round(el.clientWidth)));
    return () => ro.disconnect();
  }, []);
  return { ref, w };
}

function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const mag = 10 ** Math.floor(Math.log10(v));
  return ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((m) => m * mag >= v) ?? 10) * mag;
}

/**
 * A(k) as a line with a marker per budget, and below it, on its own axis (one measure per axis), the
 * marginal cost MC_k = A(k+1) − A(k) as bars. One hover state drives both.
 */
function CostCurve({ pts, qUsd, Q, n, target, onPick }: {
  pts: ArchitectCurvePoint[]; qUsd: (x: number | null | undefined) => number | null; Q: number; n: number; target: number; onPick: (k: number) => void;
}) {
  const { ref, w: W } = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const val = (p: ArchitectCurvePoint) => (p.status === "already-met" ? 0 : p.quote === null ? null : qUsd(p.quote) ?? p.quote);
  const A = pts.map(val);
  const k0 = pts[0].k, k1 = pts[pts.length - 1].k;
  const mc = pts.slice(0, -1).map((p, i) => (A[i] !== null && A[i + 1] !== null ? Math.max(0, A[i + 1]! - A[i]!) : null));
  const narrow = W < 480;
  const m = { l: narrow ? 46 : 58, r: 12, t: 14, b: 22 };
  const H1 = narrow ? 170 : 210, H2 = narrow ? 76 : 92;
  // half a slot of padding at each end, so the end bars sit inside the plot and line up with the markers
  const x = (k: number) => m.l + ((W - m.l - m.r) * (k - k0 + 0.5)) / (k1 - k0 + 1);
  const top1 = niceMax(Math.max(...A.map((v) => v ?? 0)));
  const y1 = (v: number) => m.t + (H1 - m.t - m.b) * (1 - v / top1);
  const top2 = niceMax(Math.max(...mc.map((v) => v ?? 0)));
  const y2 = (v: number) => 8 + (H2 - 8 - m.b) * (1 - v / top2);
  const step = (W - m.l - m.r) / (k1 - k0 + 1);
  const bw = Math.max(2, Math.min(28, step - 2));
  const path = pts.map((p, i) => (A[i] === null ? "" : `${i && A[i - 1] !== null ? "L" : "M"}${x(p.k).toFixed(1)},${y1(A[i]!).toFixed(1)}`)).join("");
  const span = k1 - k0;
  const tickStep = span <= 12 ? 1 : span <= 30 ? (narrow ? 5 : 2) : span <= 80 ? (narrow ? 10 : 5) : 10;
  const xTicks = Array.from({ length: span + 1 }, (_, i) => k0 + i).filter((k) => k === k0 || k === k1 || (k % tickStep === 0 && k - k0 >= tickStep / 2 && k1 - k >= tickStep / 2));
  const markers = pts.length <= 40;
  const pick = (e: React.MouseEvent<SVGSVGElement>) => {
    const rct = e.currentTarget.getBoundingClientRect();
    const k = Math.round(k0 - 0.5 + ((e.clientX - rct.left - m.l) / (W - m.l - m.r)) * (span + 1));
    return k >= k0 && k <= k1 ? k : null;
  };
  const hi = hover === null ? -1 : hover - k0;
  const hp = hi >= 0 ? pts[hi] : null;
  const yTicks = [0, top1 / 2, top1];

  return (
    <div className="chart arch-curve" ref={ref}>
      <div className="plot">
        <svg width={W} height={H1} viewBox={`0 0 ${W} ${H1}`} role="img" aria-label={`Minimum added protected quote A(k) for k = ${k0} to ${k1}`}
          onMouseMove={(e) => setHover(pick(e))} onMouseLeave={() => setHover(null)} onClick={(e) => { const k = pick(e); if (k !== null) onPick(k); }} style={{ cursor: "pointer" }}>
          {yTicks.map((t) => (
            <g key={t}>
              <line x1={m.l} x2={W - m.r} y1={y1(t)} y2={y1(t)} className="grid" />
              <text x={m.l - 6} y={y1(t)} className="axis" textAnchor="end" dominantBaseline="middle">{usdTick(t)}</text>
            </g>
          ))}
          {Q >= k0 && Q <= k1 && (
            <g>
              <line x1={x(Q)} x2={x(Q)} y1={m.t} y2={H1 - m.b} className="refline" />
              {/* at the top, unless the curve is up there at Q (Q = 0 with a large sale): then just above the axis */}
              <text x={x(Q) + 5} y={(A[Q - k0] ?? 0) > top1 * 0.6 ? H1 - m.b - 6 : m.t + 10} className="axis strong halo">Q = {Q}</text>
            </g>
          )}
          <path d={path} className="line" style={{ stroke: "var(--series-1)" }} />
          {markers && pts.map((p, i) => A[i] !== null && <circle key={p.k} cx={x(p.k)} cy={y1(A[i]!)} r={3.5} className="dot" style={{ fill: "var(--series-1)" }} />)}
          {target >= k0 && target <= k1 && A[target - k0] !== null && (
            <g>
              <circle cx={x(target)} cy={y1(A[target - k0]!)} r={6.5} className="dot" style={{ fill: "var(--series-1)" }} />
              <text x={Math.min(W - m.r - 4, x(target) + 9)} y={y1(A[target - k0]!) + (A[target - k0]! > top1 * 0.7 ? 16 : -9)} className="axis strong" textAnchor={x(target) > W * 0.75 ? "end" : "start"}>{usd(A[target - k0])}</text>
            </g>
          )}
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={m.t} y2={H1 - m.b} className="crosshair" />}
          {hover !== null && A[hi] !== null && <circle cx={x(hover)} cy={y1(A[hi]!)} r={4.5} className="dot" style={{ fill: "var(--series-1)" }} />}
          <text x={m.l} y={H1 - 4} className="axis">A(k), minimum added protected quote</text>
        </svg>
        <svg width={W} height={H2} viewBox={`0 0 ${W} ${H2}`} role="img" aria-label="Marginal cost of surviving one more withdrawal, MC_k = A(k+1) − A(k)"
          onMouseMove={(e) => setHover(pick(e))} onMouseLeave={() => setHover(null)} onClick={(e) => { const k = pick(e); if (k !== null) onPick(k); }} style={{ cursor: "pointer" }}>
          <line x1={m.l} x2={W - m.r} y1={y2(0)} y2={y2(0)} className="grid" />
          <line x1={m.l} x2={W - m.r} y1={y2(top2)} y2={y2(top2)} className="grid" />
          <text x={m.l - 6} y={y2(top2)} className="axis" textAnchor="end" dominantBaseline="middle">{usdTick(top2)}</text>
          <text x={m.l - 6} y={y2(0)} className="axis" textAnchor="end" dominantBaseline="middle">$0</text>
          {mc.map((v, i) => {
            if (v === null || !(v > 0)) return null;
            const k = pts[i].k, h = y2(0) - y2(v);
            const r = Math.min(4, bw / 2, h);
            const x0 = x(k) - bw / 2, yt = y2(v);
            // rounded data-end, square at the baseline
            const d = `M${x0},${y2(0)}V${yt + r}Q${x0},${yt} ${x0 + r},${yt}H${x0 + bw - r}Q${x0 + bw},${yt} ${x0 + bw},${yt + r}V${y2(0)}Z`;
            return <path key={k} d={d} style={{ fill: "var(--series-1)", opacity: hover === null || hover === k ? 0.85 : 0.45 }} />;
          })}
          {xTicks.map((t) => <text key={t} x={x(t)} y={H2 - 6} className="axis" textAnchor="middle">{t === n ? `${t} (all)` : t}</text>)}
        </svg>
        <div className="arch-curve-caption faint">Bars: MC<sub>k</sub>, the cost of surviving one more withdrawal (k → k+1). x axis: withdrawals survived, k. Click a budget to make it the target.</div>
        <details className="table-view">
          <summary>Table view: every k</summary>
          <div className="table-wrap"><table className="vtable">
            <thead><tr><th>Survive any</th><th className="r">Minimum protected quote, A(k)</th><th className="r">One more withdrawal costs (MC)</th><th className="r">Q after</th><th className="r">Re-checked</th></tr></thead>
            <tbody>
              {pts.map((p, i) => (
                <tr key={p.k} className={p.k === target ? "current" : undefined}>
                  <td><button type="button" className="linklike" onClick={() => onPick(p.k)} title="Make this budget the target">{exits(p.k)}</button>{p.k === Q ? <span className="faint"> · Q</span> : p.k === n ? <span className="faint"> · all</span> : null}</td>
                  <td className="r">{p.status === "infeasible" ? "not reachable" : usd(A[i])}</td>
                  <td className="r">{i < mc.length && mc[i] !== null ? `+${usd(mc[i])}` : "—"}</td>
                  <td className="r">{quorumText(p.status === "already-met" ? Q : p.quorumAfter)}</td>
                  <td className="r">{p.verified ? "✓" : "✕"}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </details>
        {hp && (
          <div className="tooltip" style={{ left: x(hp.k) > W * 0.6 ? undefined : x(hp.k) + 14, right: x(hp.k) > W * 0.6 ? W - x(hp.k) + 14 : undefined, top: 0 }}>
            <div className="tt-title">Survive any {exits(hp.k)}</div>
            <div className="tt-row">A(k) <b>{hp.status === "infeasible" ? "not reachable" : usd(A[hi])}</b></div>
            {hi < mc.length && <div className="tt-row">MC: one more withdrawal <b>{mc[hi] === null ? "—" : `+${usd(mc[hi])}`}</b></div>}
            <div className="tt-row muted">Q {quorumText(Q)} → {quorumText(hp.status === "already-met" ? Q : hp.quorumAfter)}{hp.bins > 0 ? ` · ${hp.bins} bin${hp.bins === 1 ? "" : "s"}` : ""}{hp.gap !== null ? ` · gap ${hp.gap < 1e-9 ? "0" : hp.gap.toExponential(0)}` : ""}</div>
            <div className="tt-row muted">{hp.verified ? "✓ re-checked on the reinforced pool" : "✕ not verified"}</div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Cost of reaching the target with all of it in one bin, by the bin's distance below spot. */
export function PerBinCost({ step, qUsd }: { step: ArchitectStep; qUsd: (x: number | null | undefined) => number | null }) {
  const pts = step.perBin.map((p) => ({ x: p.belowSpot, y: qUsd(p.quote) })).filter((p) => p.y !== null && Number.isFinite(p.y)) as Array<{ x: number; y: number }>;
  if (pts.length < 2) return null;
  const W = 640, H = 170, P = { l: 56, r: 12, t: 10, b: 28 };
  const xMax = Math.max(...step.perBin.map((p) => p.belowSpot), 0.001);
  // y range fitted to the data (not from zero), so differences between bins are visible
  const lo = Math.min(...pts.map((p) => p.y)), hi = Math.max(...pts.map((p) => p.y)), pad = 0.12 * (hi - lo) + 0.03 * hi;
  const yMin = Math.max(0, lo - pad), yMax = hi + pad;
  const X = (x: number) => P.l + (x / xMax) * (W - P.l - P.r), Y = (y: number) => H - P.b - ((y - yMin) / (yMax - yMin)) * (H - P.t - P.b);
  const best = step.allocation.length ? step.allocation.reduce((m, x) => (x.quote > m.quote ? x : m)) : null;
  const firstInfeasible = step.perBin.find((p) => p.quote === null);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="arch-chart" role="img" aria-label="Cost of reaching the target with liquidity in a single bin, by distance below spot">
      {[0, 0.5, 1].map((t) => { const v = yMin + (yMax - yMin) * t; return <g key={t}><line x1={P.l} x2={W - P.r} y1={Y(v)} y2={Y(v)} className="grid" /><text x={P.l - 6} y={Y(v) + 4} textAnchor="end" className="axis">{usd(v)}</text></g>; })}
      <polyline className="line" stroke="var(--series-1)" points={pts.map((p) => `${X(p.x)},${Y(p.y)}`).join(" ")} />
      {firstInfeasible && <g><line x1={X(firstInfeasible.belowSpot)} x2={X(firstInfeasible.belowSpot)} y1={P.t} y2={H - P.b} className="refline" /><text x={X(firstInfeasible.belowSpot) + 4} y={P.t + 12} className="axis">beyond here one bin can't do it</text></g>}
      {best && qUsd(best.quote) !== null && <circle cx={X(best.belowSpot)} cy={Y(Math.min(yMax, pts.find((p) => Math.abs(p.x - best.belowSpot) < 1e-9)?.y ?? qUsd(best.quote)!))} r={5} className="dot" fill="var(--series-2)" />}
      <text x={(P.l + W - P.r) / 2} y={H - 6} textAnchor="middle" className="axis">bin net price below spot, after fees → (0 to {pct(xMax, 1)})</text>
    </svg>
  );
}
