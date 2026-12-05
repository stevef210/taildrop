/* ---------------- What changed: state-change attribution between two snapshots ---------------- */
import { marginState, tickLabel, timeAxis } from "./changes-model";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, isRecordedMode, type Analysis, type ChangeFactor, type ChangesResult, type ChangesSeries, type KeptSnapshot, type ReportedAtCapture } from "./api";
import { ChangeBridge, Tooltip, useWidth } from "./charts";
import { num, pct, quorumText, short, usd, usdTick } from "./format";
import { SnapshotStamp, ageText, utcStamp } from "./SnapshotStamp";
import { FactCard } from "./TailFacts";
import { factInputFromAnalysis, poolFacts } from "../../src/tailfacts";

/** The three state components; color follows the component, never its rank. */
const COMPONENTS: Array<{ f: ChangeFactor; label: string; only: string; color: string; tip: string }> = [
  { f: "market", label: "Market-state component", only: "Market-state-only counterfactual", color: "var(--series-1)", tip: "Active bin and each bin's token mix (moved by trades; share values conserved)" },
  { f: "fees", label: "Fee-state component", only: "Fee-state-only counterfactual", color: "var(--series-2)", tip: "Fee parameters and the volatility state, evaluated at each read's own time" },
  { f: "lps", label: "LP-allocation component", only: "LP-allocation-only counterfactual", color: "var(--series-3)", tip: "Which wallets hold which shares in which bins; limit orders; lock state" },
];
const CHANGE_TEXT: Record<string, string> = { new: "new wallet", exited: "withdrew all", "left-sale-side": "left the sale side", added: "added", reduced: "reduced", moved: "moved bins", rebalanced: "rebalanced", locked: "locked (same shares)", unlocked: "lock ended (same shares)" };
/** Results stored before "left-sale-side" existed (recorded examples) say "reduced"; apply the same rule as src/attribution.ts. */
const changeKind = (o: { change: string; capacityBefore: number; capacityAfter: number }) =>
  o.change === "reduced" && o.capacityBefore > 0 && o.capacityAfter <= o.capacityBefore * 1e-9 ? "left-sale-side" : o.change;
/** signed USD; a change too small to show (rounds to $0) reads "±$0", never "−$0" */
const signedUsd = (x: number | null) => {
  if (x === null) return "—";
  const s = usd(Math.abs(x));
  return s === usd(0) ? `±${s}` : `${x > 0 ? "+" : "−"}${s}`;
};
const signedPct = (x: number | null, d = 1) => (x === null || !isFinite(x) ? "—" : `${x > 0 ? "+" : x < 0 ? "−" : "±"}${pct(Math.abs(x), d)}`);
const rel = (x0: number | null | undefined, x1: number | null | undefined) => (x0 && x1 !== null && x1 !== undefined && x0 > 0 ? x1 / x0 - 1 : null);
const DRIVER: Record<ChangeFactor, string> = { market: "market-state", fees: "fee-state", lps: "LP-allocation" };
/** The waterfall's heading: how R_k moved, and the component that pushed it most in that direction. */
function changeTakeaway(t: { delta: number[]; before: { worstDepth: number[] }; after: { worstDepth: number[] }; shapley: Record<ChangeFactor, number[]> }, kk: number, sUsd: (x: number | null | undefined) => number | null): string {
  const d = t.delta[kk];
  const what = `Depth after ${kk === 0 ? "no withdrawals" : `the worst ${kk} withdrawal${kk === 1 ? "" : "s"}`}`;
  if (!d || usd(Math.abs(sUsd(d) ?? d)) === usd(0)) return `${what} is unchanged`;
  const top = COMPONENTS.map((c) => ({ f: c.f, v: t.shapley[c.f][kk] })).filter((c) => Math.sign(c.v) === Math.sign(d)).sort((x, y) => Math.abs(y.v) - Math.abs(x.v))[0];
  const p = rel(t.before.worstDepth[kk], t.after.worstDepth[kk]);
  return `${what} ${d > 0 ? "rose" : "fell"} ${usd(Math.abs(sUsd(d) ?? d))}${p !== null ? ` (${signedPct(p)})` : ""}${top ? `; the largest contribution in that direction is the ${DRIVER[top.f]} component` : ""}`;
}
/** Which depth each research pattern (src/attribution.ts PATTERNS) reads; the default is R_0, null = no depth. */
const PATTERN_DEPTH: Record<string, ReactNode> = {
  "tvl-rises-quorum-falls": null,
  "more-lps-same-resilience": <>depth after the worst single withdrawal, R<sub>1</sub></>,
};
const exitsLabel = (n: number) => (n === 0 ? "no withdrawals" : `the worst ${n} withdrawal${n === 1 ? "" : "s"}`);

type Budget = "0" | "1" | "5" | "q-1" | "q" | "custom";

/**
 * What changed: the change in each R_k (worst-case depth after k withdrawals) between an earlier kept
 * snapshot and this page's read, decomposed exactly into three state components by Shapley values
 * over the 8 mixed states. Descriptive: two states compared, no causal claim.
 */
export function ChangesPanel({ address, a, q, sym, qsym }: { address: string; a: Analysis; q: Record<string, string | number | undefined>; sym: string; qsym: string }) {
  const [from, setFrom] = useState<string | undefined>(undefined);
  const [r, setR] = useState<ChangesResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [budget, setBudget] = useState<Budget | null>(null);
  const [customK, setCustomK] = useState(2);
  const [series, setSeries] = useState<ChangesSeries | null>(null);
  const [seriesErr, setSeriesErr] = useState<string | null>(null);
  const recorded = isRecordedMode();
  // every request carries this page's read (at), so the "now" side is the header's snapshot
  const key = JSON.stringify({ address, q, from, at: a.fetchedAt });
  useEffect(() => {
    let cancel = false;
    setBusy(true); setErr(null);
    api.changes(address, { ...q, from, at: a.fetchedAt })
      .then((x) => { if (!cancel) setR(x); })
      .catch((e) => { if (!cancel) setErr((e as Error).message); })
      .finally(() => { if (!cancel) setBusy(false); });
    return () => { cancel = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const hasAttribution = !!r?.attribution;
  const seriesKey = JSON.stringify({ address, q, at: a.fetchedAt });
  useEffect(() => {
    if (!hasAttribution) return;
    let cancel = false;
    // drop the previous scenario's points: they are not comparable with this read's "now" point
    setSeries(null); setSeriesErr(null);
    api.changesSeries(address, { ...q, at: a.fetchedAt })
      .then((x) => { if (!cancel) setSeries(x); })
      .catch((e) => { if (!cancel) setSeriesErr((e as Error).message); });
    return () => { cancel = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seriesKey, hasAttribution, recorded]);

  const t = r?.attribution ?? null;
  const sUsd = (x: number | null | undefined) => (x === null || x === undefined || !r?.soldUsd ? null : x * r.soldUsd);
  const qUsd = (x: number | null | undefined) => (x === null || x === undefined || !r?.quoteUsd ? null : x * r.quoteUsd);
  const kMax = t?.params.kMax ?? 0;
  const Q = t?.after.quorum ?? null;
  const qOk = (x: number | null) => x !== null && x >= 0 && x <= kMax;
  const budgets: Array<{ id: Budget; k: number | null; label: string; tip: string }> = t ? [
    { id: "0", k: 0, label: "k = 0", tip: "No withdrawals: the depth as read" },
    { id: "1", k: Math.min(1, kMax), label: "k = 1", tip: "The worst single withdrawal" },
    { id: "5", k: Math.min(5, kMax), label: "k = 5 · benchmark", tip: "The standard benchmark used across TailDrop's scans" },
    { id: "q-1", k: Q !== null && Q >= 1 && qOk(Q - 1) ? Q - 1 : null, label: Q !== null && Q >= 1 ? `Q − 1 = ${Q - 1}` : "Q − 1", tip: "The largest budget the sale survives now: the decision boundary from below" },
    { id: "q", k: Q !== null && qOk(Q) ? Q : null, label: Q !== null ? `Q = ${Q}` : "Q", tip: "The fewest withdrawals that break the sale now" },
  ] : [];
  const defaultBudget: Budget = budgets.find((b) => b.id === "q-1" && b.k !== null) ? "q-1" : "1";
  const sel = budget ?? defaultBudget;
  const kk = !t ? 0 : sel === "custom" ? Math.max(0, Math.min(kMax, Math.round(customK))) : (budgets.find((b) => b.id === sel)?.k ?? Math.min(1, kMax));

  return (
    <section className="panel changes">
      <h2>What changed</h2>
      <p className="sub">Exact additive decomposition under the chosen model (Shapley over three state components) of the change in the {sym} sale's worst-case depth R<sub>k</sub>, the depth left after the worst k withdrawals, between an earlier snapshot and this page's read.</p>
      <p className="note-line">This is state-change attribution: it compares two recorded states of the pool. It is not an observed causal effect of any transaction, and it does not say why anyone traded or withdrew.</p>

      {r && (
        <div className="toolbar">
          {recorded || !r.available.length ? (
            r.from && <span>Compared with <b>{utcStamp(r.from.at)}</b> · {keptText(r.from, t ? t.after.fetchedAt : null)}{recorded ? " (the recording holds this one comparison)" : ""}</span>
          ) : (
            <label>Compared with{" "}
              <select value={r.from?.at ?? ""} onChange={(e) => setFrom(e.target.value)} aria-label="Earlier snapshot">
                {[...r.available].reverse().map((e) => <option key={e.at} value={e.at}>{utcStamp(e.at)} · {keptText(e, r.snapshot?.fetchedAt ?? a.fetchedAt)}</option>)}
              </select>
            </label>
          )}
          {!recorded && <span>{r.available.length} earlier snapshot{r.available.length === 1 ? "" : "s"} kept on this server{r.model ? <> · evaluated by model <span className="mono">v{r.model.release} · {r.model.gitCommit.slice(0, 7)}</span></> : null}</span>}
          {busy && <span className="spinner" aria-label="Loading" />}
        </div>
      )}
      {r?.snapshot && <SnapshotStamp s={r.snapshot} page={{ fetchedAt: a.fetchedAt, slot: a.snapshot?.slot ?? a.slots.pair }} label="Now" note="the same read as the header and every other tab" />}
      {busy && !r && <div className="busy"><span className="spinner" /> Comparing with the earlier snapshot…</div>}
      {err && <div className="error">{err}</div>}
      {r && !t && <p className="faint">{r.message}</p>}
      {t && r && (
        <>
          <div className="budget-picker" role="group" aria-label="Withdrawal budget k">
            <span className="bp-label">Withdrawal budget</span>
            {budgets.map((b) => (
              <button key={b.id} className={`pill-tab${sel === b.id ? " active" : ""}`} disabled={b.k === null} title={b.k === null ? (Q === null ? "No number of withdrawals breaks this sale" : Q === 0 ? "Q = 0: the sale does not fit even with every LP present, so no budget survives" : `Q is beyond the ${kMax} budgets computed`) : b.tip} onClick={() => setBudget(b.id)} aria-pressed={sel === b.id}>{b.label}</button>
            ))}
            <label className={`pill-tab bp-custom${sel === "custom" ? " active" : ""}`}>
              custom k
              <input type="number" min={0} max={kMax} value={customK} onFocus={() => setBudget("custom")} onChange={(e) => { setBudget("custom"); setCustomK(+e.target.value); }} aria-label="Custom withdrawal budget" />
            </label>
          </div>
          <p className="faint bp-why">{budgets.find((b) => b.id === sel)?.tip ?? `Any budget from 0 to ${kMax}`}. Showing R<sub>{kk}</sub>: the depth left after {exitsLabel(kk)}.</p>

          <StatRow t={t} kk={kk} sUsd={sUsd} />

          <h3 style={{ marginTop: 18 }}>{changeTakeaway(t, kk, sUsd)}</h3>
          <div className="chart-frame" style={{ marginTop: 8 }}>
            <ChangeBridge
              caption={`R${kk}, depth after ${exitsLabel(kk)}: earlier snapshot, the three components (largest first), now`}
              sale={sUsd(t.params.size)}
              steps={[
                { key: "before", label: "Before", value: sUsd(t.before.worstDepth[kk]) ?? 0, total: true, detail: utcStamp(t.before.fetchedAt) },
                ...[...COMPONENTS].sort((x, y) => Math.abs(t.shapley[y.f][kk]) - Math.abs(t.shapley[x.f][kk])).map((c) => ({ key: c.f, label: c.label.replace(" component", ""), value: sUsd(t.shapley[c.f][kk]) ?? 0, color: c.color, detail: c.tip })),
                { key: "after", label: "Now", value: sUsd(t.after.worstDepth[kk]) ?? 0, total: true, detail: utcStamp(t.after.fetchedAt) },
              ]}
            />
          </div>

          <h3 style={{ marginTop: 18 }}>What each component contributed to R<sub>{kk}</sub></h3>
          <p className="sub">Each component's share of the change in depth (its Shapley value, φ<sub>i</sub>). The three always add up to the observed change.</p>
          <ComponentTable t={t} kk={kk} sUsd={sUsd} />

          <details className="counterfactuals">
            <summary>Standalone counterfactuals (secondary; not additive)</summary>
            <p className="faint">The earlier state with only one component replaced by today's. These do not add up to the observed change, because components interact; the Shapley contributions above are the additive view.</p>
            <div className="table-card"><div className="table-wrap"><table className="vtable">
              <thead><tr><th>State</th><th className="r">R<sub>{kk}</sub></th><th className="r">Exit Quorum</th></tr></thead>
              <tbody>
                {COMPONENTS.map((c) => {
                  const st = t.states.find((s) => s.pick[c.f] === "b" && COMPONENTS.every((o) => o.f === c.f || s.pick[o.f] === "a"));
                  return <tr key={c.f}><td><span className="factor-key" style={{ background: c.color }} />{c.only}</td><td className="r">{usd(sUsd(st?.worstDepth[kk]))}</td><td className="r">{quorumText(t.quorumOnly[c.f])}</td></tr>;
                })}
              </tbody>
            </table></div></div>
          </details>

          <ValueVsExecution a={a} r={r} kk={kk} sym={sym} qsym={qsym} qUsd={qUsd} />

          {(!recorded || series) && <HistorySeries series={series} kept={recorded ? null : r.available.length} err={seriesErr} kk={kk} now={t} sUsd={sUsd} sale={sUsd(t.params.size)} fromAt={r.from?.at ?? null} onPick={recorded ? undefined : (at) => setFrom(at)} />}

          {t.owners.length > 0 && (
            <>
              <h3 style={{ marginTop: 18 }}>Wallet allocations that changed</h3>
              <p className="sub">Each wallet's own effect on R<sub>{kk}</sub>: today's market and fee state and other wallets, with only this wallet's allocation as before versus as now. Largest change in sale-side capacity first{t.observed.ownersChanged > t.owners.length ? ` (top ${t.owners.length} of ${t.observed.ownersChanged})` : ""}. These need not add up to the LP-allocation component, because allocations interact.</p>
              <div className="table-card">
                <div className="table-wrap">
                  <table className="vtable">
                    <thead><tr><th>Wallet</th><th>Allocation</th><th className="r">{qsym} side value</th><th className="r">Effect on R<sub>{kk}</sub></th></tr></thead>
                    <tbody>
                      {t.owners.map((o) => (
                        <tr key={o.owner}>
                          <td><span className="addr"><a href={`https://solscan.io/account/${o.owner}`} target="_blank" rel="noreferrer" className="mono">{short(o.owner, 4)}</a></span></td>
                          <td>{CHANGE_TEXT[changeKind(o)] ?? o.change}</td>
                          <td className="r">{usd(qUsd(o.quoteBefore))} → {usd(qUsd(o.quoteAfter))}</td>
                          <td className="r">{signedUsd(sUsd(o.effect[Math.min(kk, o.effect.length - 1)]))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          <p className="faint" style={{ marginTop: 10 }}>{t.note} Depth in USD uses today's CoinGecko price of {sym} for both snapshots, so a USD change here is a change in {sym} units; the sale is held fixed at {num(t.params.size)} {sym}.</p>
        </>
      )}
    </section>
  );
}

const keptText = (e: KeptSnapshot, nowIso: string | null) =>
  `${nowIso ? `${ageText(e.at, nowIso)} before` : ""}${e.slot ? ` · slot ${e.slot.toLocaleString()}` : ""} · ${e.source === "baseline" ? "committed baseline" : "kept by this server"}`;

type T = NonNullable<ChangesResult["attribution"]>;
type U = (x: number | null | undefined) => number | null;

function StatRow({ t, kk, sUsd }: { t: T; kk: number; sUsd: U }) {
  const q = t.params.size;
  const mB = t.before.worstDepth[kk] - q, mA = t.after.worstDepth[kk] - q;
  const state = marginState(mB, mA, q);
  const crossed = state === "crossed-better" || state === "crossed-worse", near = state === "near";
  return (
    <div className="stat-cards">
      <div className="stat-card">
        <div className="stat-label">Depth R<sub>{kk}</sub></div>
        <div className="stat-value">{usd(sUsd(t.before.worstDepth[kk]))} → {usd(sUsd(t.after.worstDepth[kk]))}</div>
        <div className="stat-sub">{signedUsd(sUsd(t.delta[kk]))} ({signedPct(rel(t.before.worstDepth[kk], t.after.worstDepth[kk]))}) after {exitsLabel(kk)}</div>
      </div>
      <div className={`stat-card${state === "crossed-worse" ? " boundary" : state === "crossed-better" ? " improved" : near ? " near" : ""}`}>
        <div className="stat-label">Execution margin M<sub>{kk}</sub> = R<sub>{kk}</sub> − q</div>
        <div className="stat-value">{signedUsd(sUsd(mB))} → {signedUsd(sUsd(mA))}</div>
        <div className="stat-sub">{crossed
          ? <><b>{mA < 0 ? "↓ Crossed the decision boundary: the sale now fails" : "↑ Crossed the decision boundary: the sale now fits"}</b> at this budget</>
          : near ? <><b>Near the decision boundary:</b> within 10% of the {usd(sUsd(q))} sale</>
          : mA >= 0 ? `the sale of ${usd(sUsd(q))} fits at this budget, before and now` : `the sale of ${usd(sUsd(q))} fails at this budget, before and now`}</div>
      </div>
      <div className="stat-card">
        <div className="stat-label">Exit Quorum</div>
        <div className="stat-value">{quorumText(t.before.quorum)} → {quorumText(t.after.quorum)}</div>
        <div className="stat-sub">fewest withdrawals that break the sale</div>
      </div>
      <div className="stat-card">
        <div className="stat-label">Wallet allocations that changed</div>
        <div className="stat-value">{t.observed.ownersChanged}</div>
        <div className="stat-sub">{t.observed.controllersBefore} → {t.observed.controllersAfter} wallets with liquidity on the sale's side{t.observed.ownersChanged === 0 && t.observed.controllersBefore !== t.observed.controllersAfter ? ": no allocation changed, the price moved through their ranges" : ""}</div>
      </div>
    </div>
  );
}

function ComponentTable({ t, kk, sUsd }: { t: T; kk: number; sUsd: U }) {
  const d = t.delta[kk];
  const absSum = COMPONENTS.reduce((s, c) => s + Math.abs(t.shapley[c.f][kk]), 0);
  const rows = [...COMPONENTS].sort((x, y) => Math.abs(t.shapley[y.f][kk]) - Math.abs(t.shapley[x.f][kk]));
  return (
    <div className="table-card"><div className="table-wrap"><table className="vtable comp-table">
      <thead><tr><th>Component</th><th className="r">φ<sub>i</sub>(R<sub>{kk}</sub>)</th><th className="r">Share</th><th className="share-col" aria-hidden /></tr></thead>
      <tbody>
        {rows.map((c) => {
          const v = t.shapley[c.f][kk], share = absSum > 0 ? Math.abs(v) / absSum : 0;
          return (
            <tr key={c.f} title={c.tip}>
              <td><span className="factor-key" style={{ background: c.color }} />{c.label}</td>
              <td className="r">{signedUsd(sUsd(v))}</td>
              <td className="r">{pct(share, 0)}</td>
              <td className="share-col"><span className="share-bar"><span style={{ width: `${share * 100}%`, background: c.color }} /></span></td>
            </tr>
          );
        })}
        <tr className="sum-row"><td><b>Observed change</b> (sum)</td><td className="r"><b>{signedUsd(sUsd(d))}</b></td><td className="r faint" title={`Relative change in R${kk}: (now − before) ÷ before`}>{signedPct(rel(t.before.worstDepth[kk], t.after.worstDepth[kk]))} vs before</td><td className="share-col" /></tr>
      </tbody>
    </table></div></div>
  );
}

/** CoinGecko's reported pool value and price over the same interval, beside the change in executable depth. */
function ValueVsExecution({ a, r, kk, sym, qsym, qUsd }: { a: Analysis; r: ChangesResult; kk: number; sym: string; qsym: string; qUsd: U }) {
  const t = r.attribution!;
  const soldMint = r.tokens.sold;
  const priceOf = (x: ReportedAtCapture | null | undefined) => (!x ? null : x.baseToken === soldMint ? x.baseTokenPriceUsd : x.quoteToken === soldMint ? x.quoteTokenPriceUsd : null);
  const before = r.from?.reported ?? null, now = r.reportedNow ?? null;
  const dDepth = rel(t.before.worstDepth[kk], t.after.worstDepth[kk]);
  const dReserve = rel(before?.reserveUsd, now?.reserveUsd);
  const dChainValue = rel(t.observed.poolValueQuoteBefore, t.observed.poolValueQuoteAfter);
  const dValue = dReserve ?? dChainValue;
  const valueName = dReserve !== null ? "CoinGecko's reported reserve" : `the pool's value on chain (in ${qsym})`;
  const moreThan = dDepth !== null && dValue !== null && Math.abs(dDepth) > Math.abs(dValue) + 0.05;
  const lessThan = dDepth !== null && dValue !== null && Math.abs(dValue) > Math.abs(dDepth) + 0.05;
  const opposite = dDepth !== null && dValue !== null && Math.abs(dDepth) > 0.02 && Math.abs(dValue) > 0.02 && Math.sign(dDepth) !== Math.sign(dValue);
  const interval = ageText(t.before.fetchedAt, t.after.fetchedAt);
  // TailFacts type 21 (src/tailfacts.ts): the standalone fact for this budget, by the engine's stricter rule
  // (≥ 10 points apart, and opposite directions or one at least 2× the other)
  const fact = useMemo(() => {
    const base = factInputFromAnalysis(a, {
      link: { recorded: isRecordedMode() || undefined, sell: a.tokens.sold.mint, ref: a.market.referenceUsed === "market" ? "market" : undefined, basis: a.params.epsBasis === "impact" ? "impact" : undefined },
    });
    if (!base) return null;
    const change = {
      fromAt: r.from?.at ?? null, minutes: t.observed.minutes, k: kk,
      dDepth, dValue, valueBasis: (dReserve !== null ? "reported" : "onchain") as "reported" | "onchain",
      dPrice: rel(t.observed.spotBefore, t.observed.spotAfter), quorumBefore: t.before.quorum, quorumAfter: t.after.quorum,
    };
    // the earlier snapshot is re-evaluated in the bin model only (the SDK checks ran on this read, if at all), so a
    // fact comparing the two is at most "model", never "SDK-verified"
    const quality = base.quality === "verified" ? "model" as const : base.quality;
    return poolFacts({ ...base, quality, change }).find((f) => f.type === "value-depth-divergence") ?? null;
  }, [a, r, t, kk, dDepth, dValue, dReserve]);
  const row = (label: ReactNode, unit: string, b: number | null | undefined, a: number | null | undefined, fmt: (x: number | null | undefined) => string, missing?: string) => (
    <tr><td>{label} <span className="faint">{unit}</span></td><td className="r">{b === null || b === undefined ? <span className="faint">{missing ?? "—"}</span> : fmt(b)}</td><td className="r">{fmt(a)}</td><td className="r">{signedPct(rel(b ?? null, a ?? null))}</td></tr>
  );
  return (
    <>
      <h3 style={{ marginTop: 18 }}>Reported value vs executable depth</h3>
      <p className="sub">The same {interval} interval. Reported value is in USD at each time's price; depth is in {sym} units (price-free), so the two can move apart.</p>
      <div className="table-card"><div className="table-wrap"><table className="vtable">
        <thead><tr><th>Measure</th><th className="r">Before</th><th className="r">Now</th><th className="r">Change</th></tr></thead>
        <tbody>
          {row("CoinGecko reported reserve", "USD", before?.reserveUsd, now?.reserveUsd, (x) => usd(x), r.retention ? "withheld" : "not recorded")}
          {row(`CoinGecko ${sym} price`, "USD", priceOf(before), priceOf(now), (x) => usd(x, 6), r.retention ? "withheld" : "not recorded")}
          {row("Pool value on chain", qsym, t.observed.poolValueQuoteBefore, t.observed.poolValueQuoteAfter, (x) => num(x))}
          {row("Pool price on chain", `${qsym} per ${sym}`, t.observed.spotBefore, t.observed.spotAfter, (x) => num(x, 6))}
          {row(<>Executable depth R<sub>{kk}</sub></>, sym, t.before.worstDepth[kk], t.after.worstDepth[kk], (x) => num(x))}
        </tbody>
      </table></div></div>
      {r.retention && <p className="faint" style={{ marginTop: 6 }}>CoinGecko's reported reserve and price are not shown: this recording's CoinGecko read is over 24 h old (CoinGecko API Terms 6.1.1). The on-chain pool value is compared instead. Analyze the pool live for current CoinGecko figures.</p>}
      {!before && !r.retention && <p className="faint" style={{ marginTop: 6 }}>CoinGecko's reported reserve was not kept with this earlier snapshot (snapshots kept before Dec 4, 2026 hold chain state only); the on-chain pool value is shown instead{now?.reserveUsd != null ? `, and CoinGecko reports ${usd(now.reserveUsd)} now (${usd(qUsd(t.observed.poolValueQuoteAfter))} on chain)` : ""}.</p>}
      {fact ? (
        <div className="tf-pool changes-fact"><FactCard fact={fact} here /></div>
      ) : (moreThan || opposite) ? (
        <p className="observation"><b>Structural observation.</b> Executable depth R<sub>{kk}</sub> moved {signedPct(dDepth)} while {valueName} moved {signedPct(dValue)} over the same {interval}{opposite ? ", in the opposite direction" : ""}. Reported value does not show this change in what a seller can execute.</p>
      ) : lessThan ? (
        <p className="observation"><b>Structural observation.</b> {valueName[0].toUpperCase() + valueName.slice(1)} moved {signedPct(dValue)} while executable depth R<sub>{kk}</sub> moved {signedPct(dDepth)} over the same {interval}. The change in reported value did not carry through to what a seller can execute after {exitsLabel(kk)}.</p>
      ) : null}
      {/* the patterns read R_0 (and R_1 for the LP count), whatever budget is selected above: say which */}
      {t.patterns.length > 0 && <ul className="patterns">{t.patterns.map((p) => <li key={p.key}>{p.text}.{PATTERN_DEPTH[p.key] !== null && <> <span className="faint">({PATTERN_DEPTH[p.key] ?? <>depth with no withdrawals, R<sub>0</sub></>})</span></>}</li>)}</ul>}
    </>
  );
}

/** R_k of each kept earlier snapshot and this read, valued at today's price, with the sale size. */
function HistorySeries({ series, kept, err, kk, now, sUsd, sale, fromAt, onPick }: {
  series: ChangesSeries | null;
  /** how many earlier snapshots are kept in all (the series holds the newest of them); null in a recording */
  kept: number | null;
  err: string | null; kk: number; now: T; sUsd: U; sale: number | null; fromAt: string | null;
  /** absent in a recording, which holds one comparison */
  onPick?: (at: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const cw = useWidth(ref);
  const [hover, setHover] = useState<{ x: number; y: number; i: number } | null>(null);
  const pts = useMemo(() => {
    if (!series) return [];
    const kept = series.points.map((p) => ({ at: p.at, slot: p.slot ?? null, source: p.source as string, R: p.worstDepth[Math.min(kk, p.worstDepth.length - 1)], quorum: p.quorum }));
    return [...kept, { at: now.after.fetchedAt, slot: now.after.slots.pair ?? null, source: "now", R: now.after.worstDepth[kk], quorum: now.after.quorum }]
      .sort((p1, p2) => Date.parse(p1.at) - Date.parse(p2.at));
  }, [series, kk, now]);
  if (err) return <p className="faint" style={{ marginTop: 14 }}>History series unavailable: {err}</p>;
  if (!series) return <div className="busy" style={{ marginTop: 14 }}><span className="spinner" /> Evaluating the kept snapshots…</div>;
  if (pts.length < 2) return null;
  // snapshots are kept at irregular times (minutes to a day apart): placed at their times, with the
  // collection gaps marked rather than drawn through
  const W = cw > 0 ? Math.max(320, Math.min(640, cw)) : 640, H = 210, m = { l: 56, r: 20, t: 18, b: 44 };
  const vals = pts.map((p) => sUsd(p.R) ?? 0);
  const all = sale !== null ? [...vals, sale] : vals;
  const top = Math.max(...all) * 1.1 || 1;
  const ms = pts.map((p) => Date.parse(p.at));
  const ax = timeAxis(ms, Math.max(2, Math.floor(W / 95)));
  const xt = (t: number) => m.l + 12 + ((W - m.l - m.r - 24) * (t - ax.t0)) / (ax.t1 - ax.t0);
  const x = (iso: string) => xt(Date.parse(iso));
  const gapAfter = new Set(ax.gaps.map((g) => g.i));
  const y = (v: number) => m.t + (H - m.t - m.b) * (1 - v / top);
  const raw = top / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((v) => v * mag).find((v) => v >= raw) ?? raw;
  const ticks: number[] = []; for (let v = 0; v <= top; v += step) ticks.push(v);
  // solid within each run of regular collection; a gap starts a new run
  const path = pts.map((p, i) => `${i && !gapAfter.has(i - 1) ? "L" : "M"}${x(p.at).toFixed(1)},${y(vals[i]).toFixed(1)}`).join("");
  const h = hover ? pts[hover.i] : null;
  return (
    <>
      <h3 style={{ marginTop: 18 }}>R<sub>{kk}</sub> across the kept snapshots</h3>
      <p className="sub">{kept !== null && kept > series.points.length ? `The newest ${series.points.length} of the ${kept} earlier snapshots` : `The ${series.points.length} earlier snapshot${series.points.length === 1 ? "" : "s"}`} kept for this pool ({series.points.some((p) => p.source === "baseline") ? "this server's own reads and a committed baseline" : "this server's own reads"}, not the collector's), each re-evaluated now by model v{series.model.release} · {series.model.gitCommit.slice(0, 7)}, and this read. In USD at today's price.{onPick ? " Click a point to compare with it." : ""}</p>
      <div className="chart-frame">
        <div className="chart" ref={ref}>
          <div className="plot">
            <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Depth after the worst ${kk} withdrawals over time`} onMouseLeave={() => setHover(null)}>
              {ticks.map((v) => <g key={v}><line x1={m.l} x2={W - m.r} y1={y(v)} y2={y(v)} className="grid" /><text x={m.l - 8} y={y(v)} className="axis" textAnchor="end" dominantBaseline="middle">{usdTick(v)}</text></g>)}
              {sale !== null && sale <= top && <g><line x1={m.l} x2={W - m.r} y1={y(sale)} y2={y(sale)} className="refline" /><text x={m.l + 4} y={y(sale) - 6} className="axis strong">your sale {usd(sale)}</text></g>}
              {ax.gaps.map((g) => {
                const x0 = xt(g.from), x1 = xt(g.to), wide = x1 - x0 > 54;
                return (
                  <g key={g.i} className="hs-gap">
                    <rect x={x0 + 4} y={m.t} width={Math.max(0, x1 - x0 - 8)} height={H - m.t - m.b} />
                    <line x1={x0} x2={x1} y1={y(vals[g.i])} y2={y(vals[g.i + 1])} />
                    {wide && <text x={(x0 + x1) / 2} y={H - m.b - 6} className="axis" textAnchor="middle">no reads kept · {ageText(new Date(g.from).toISOString(), new Date(g.to).toISOString())}</text>}
                  </g>
                );
              })}
              <path d={path} className="line" style={{ stroke: "var(--series-1)" }} />
              {pts.map((p, i) => {
                const cx = x(p.at), cy = y(vals[i]), isFrom = p.at === fromAt, isNow = p.source === "now";
                return (
                  <g key={p.at} style={{ cursor: isNow || !onPick ? "default" : "pointer" }} onClick={() => { if (!isNow) onPick?.(p.at); }}
                    onMouseEnter={(e) => { const rr = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect(); setHover({ x: (cx / W) * rr.width, y: (cy / H) * rr.height, i }); }}>
                    <circle cx={cx} cy={cy} r={14} fill="transparent" />
                    <circle cx={cx} cy={cy} r={isFrom || isNow ? 6 : 4.5} className="dot" style={{ fill: isNow ? "var(--text-primary)" : "var(--series-1)" }} />
                    {isFrom && <circle cx={cx} cy={cy} r={9} fill="none" style={{ stroke: "var(--text-secondary)", strokeWidth: 1.5 }} />}
                  </g>
                );
              })}
              {ax.ticks.map((tk, i) => (
                <g key={tk}>
                  <line x1={xt(tk)} x2={xt(tk)} y1={H - m.b} y2={H - m.b + 4} className="grid" />
                  <text x={xt(tk)} y={H - m.b + 18} className="axis" textAnchor="middle">{tickLabel(tk, ax.step, i === 0)}</text>
                </g>
              ))}
              <text x={W - m.r} y={H - 6} className="axis" textAnchor="end">time of each read, UTC{ax.gaps.length ? ` · ${ax.gaps.length} collection gap${ax.gaps.length === 1 ? "" : "s"} shaded` : ""}</text>
            </svg>
            {h && hover && ref.current && (
              <Tooltip x={hover.x} y={hover.y} width={ref.current.clientWidth}>
                <div className="tt-title">{h.source === "now" ? "This read" : utcStamp(h.at)}</div>
                {h.source === "now" && <div className="tt-row">{utcStamp(h.at)}</div>}
                <div className="tt-row">R<sub>{kk}</sub> <b>{usd(sUsd(h.R))}</b> · Q <b>{quorumText(h.quorum)}</b></div>
                <div className="tt-row">{h.slot ? `slot ${h.slot.toLocaleString()} · ` : ""}{h.source === "now" ? "pinned page read" : `${ageText(h.at, pts[pts.length - 1].at)} earlier · ${h.source === "baseline" ? "committed baseline" : "kept by this server"}`}</div>
              </Tooltip>
            )}
          </div>
        </div>
        <details className="series-table">
          <summary className="faint">Table view</summary>
          <div className="table-card"><div className="table-wrap"><table className="vtable">
            <thead><tr><th>Read (UTC)</th><th className="r">Slot</th><th className="r">R<sub>{kk}</sub></th><th className="r">Q</th></tr></thead>
            <tbody>{[...pts].reverse().map((p, i) => <tr key={p.at}><td>{utcStamp(p.at)}{p.source === "now" ? " · now" : ""}</td><td className="r">{p.slot?.toLocaleString() ?? "—"}</td><td className="r">{usd(vals[pts.length - 1 - i])}</td><td className="r">{quorumText(p.quorum)}</td></tr>)}</tbody>
          </table></div></div>
        </details>
      </div>
      <p className="faint" style={{ marginTop: 6 }}>{series.note}</p>
    </>
  );
}
