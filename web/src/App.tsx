import { useEffect, useMemo, useState } from "react";
import { api, type Analysis, type CompareRow, type PoolSummary, type QuoteCheck } from "./api";
import { DepthCurve, LiquidityMap, QuorumMap } from "./charts";
import { num, pct, quorumText, short, usd } from "./format";

function useHashRoute() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const f = () => setHash(window.location.hash);
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  const [path, query] = hash.replace(/^#/, "").split("?");
  return { parts: path.split("/").filter(Boolean), query: new URLSearchParams(query ?? "") };
}

const go = (h: string) => { window.location.hash = h; };

export default function App() {
  const { parts, query } = useHashRoute();
  const [status, setStatus] = useState<Awaited<ReturnType<typeof api.status>> | null>(null);
  useEffect(() => { api.status().then(setStatus).catch(() => setStatus(null)); }, []);
  return (
    <div className="viz-root app">
      <header className="top">
        <a className="brand" href="#/">
          <span className="logo" aria-hidden>Q</span>
          <span>
            <b>Exit Quorum</b>
            <small>How many liquidity providers stand between you and an executable exit?</small>
          </span>
        </a>
        <nav>
          <a href="#/" className={parts[0] ? "" : "active"}>Market scan</a>
          <a href="#/method" className={parts[0] === "method" ? "active" : ""}>Method</a>
        </nav>
        <div className="status">
          {status ? (
            <>
              <span className="chip">CoinGecko · {status.coingeckoTier}</span>
              <span className="chip">Solana · {status.rpc}{status.slot ? ` · slot ${status.slot.toLocaleString()}` : ""}</span>
            </>
          ) : <span className="chip">connecting…</span>}
        </div>
      </header>
      <main>
        {parts[0] === "pool" && parts[1] ? <PoolView address={parts[1]} query={query} /> : parts[0] === "method" ? <Method /> : <ScanView />}
      </main>
      <footer>
        Market data from <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a> (onchain / GeckoTerminal).
        Pool state read directly from Solana via the Meteora DLMM program. Analytics only — not a prediction of LP behavior or financial advice.
      </footer>
    </div>
  );
}

/* ---------------- Market scan ---------------- */

function ScanView() {
  const [min, setMin] = useState(20_000);
  const [max, setMax] = useState(1_000_000);
  const [sizeUsd, setSizeUsd] = useState(2_000);
  const [eps, setEps] = useState(0.05);
  const [pools, setPools] = useState<PoolSummary[] | null>(null);
  const [rows, setRows] = useState<CompareRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [addr, setAddr] = useState("");

  const discover = async () => {
    setBusy("Discovering Meteora DLMM pools via CoinGecko…"); setErr(null); setRows(null);
    try { setPools(await api.discover(min, max, 15)); } catch (e) { setErr((e as Error).message); }
    setBusy(null);
  };
  useEffect(() => { discover(); }, []);

  const scan = async () => {
    if (!pools?.length) return;
    setErr(null);
    const acc: CompareRow[] = [];
    setRows([]);
    for (let i = 0; i < pools.length; i++) {
      setBusy(`Reading pool ${i + 1} of ${pools.length} from Solana and computing exact withdrawal curves…`);
      try {
        const r = await api.compare({ pools: pools[i].address, eps, sizeUsd });
        acc.push(...r.rows);
      } catch (e) {
        acc.push({ pool: pools[i].address, error: (e as Error).message });
      }
      setRows([...acc]);
    }
    setBusy(null);
  };

  const sorted = useMemo(() => rows ? [...rows].sort((a, b) => (a.error ? 1 : 0) - (b.error ? 1 : 0) || (a.reserveUsd ?? 0) - (b.reserveUsd ?? 0)) : null, [rows]);

  return (
    <div className="stack">
      <section className="hero card">
        <h1>Same headline liquidity. Very different exits.</h1>
        <p>
          TVL and LP concentration don't tell you whether you can sell. Exit Quorum reads every Meteora DLMM position on Solana, attributes each price bin's
          liquidity to the address that can withdraw it, and computes — exactly, for every withdrawal budget — the <b>minimum number of controllers</b> whose exit
          would make your sale impossible within your price tolerance.
        </p>
        <form className="row" onSubmit={(e) => { e.preventDefault(); if (addr.trim()) go(`#/pool/${addr.trim()}`); }}>
          <input className="grow" placeholder="Paste a Meteora DLMM pool address…" value={addr} onChange={(e) => setAddr(e.target.value)} />
          <button type="submit">Analyze pool</button>
        </form>
      </section>

      <section className="card">
        <div className="section-head">
          <h2>Long-tail cohort scan</h2>
          <span className="muted">CoinGecko discovers the cohort; Solana state decides the exit.</span>
        </div>
        <div className="controls">
          <label>Reserve from <input type="number" value={min} onChange={(e) => setMin(+e.target.value)} /></label>
          <label>to <input type="number" value={max} onChange={(e) => setMax(+e.target.value)} /></label>
          <button className="secondary" onClick={discover} disabled={!!busy}>Discover</button>
          <span className="sep" />
          <label>Sale size (USD) <input type="number" value={sizeUsd} onChange={(e) => setSizeUsd(+e.target.value)} /></label>
          <label>Max discount <select value={eps} onChange={(e) => setEps(+e.target.value)}>
            {[0.01, 0.02, 0.03, 0.05, 0.1, 0.2].map((x) => <option key={x} value={x}>{pct(x, 0)}</option>)}
          </select></label>
          <button onClick={scan} disabled={!!busy || !pools?.length}>Compute Exit Quorum for cohort</button>
        </div>
        {busy && <div className="busy"><span className="spinner" />{busy}</div>}
        {err && <div className="error">{err}</div>}

        {sorted ? (
          <div className="table-wrap">
            <table>
              <thead><tr>
                <th>Pool</th><th className="r">CoinGecko reserve</th><th className="r">24h volume</th><th className="r">LPs</th><th className="r">Largest LP</th>
                <th className="r">Depth now</th><th className="r">After worst exit</th><th className="r">Conventional est.</th><th className="r">Exit Quorum</th><th className="r">Attributed</th>
              </tr></thead>
              <tbody>
                {sorted.map((r) => r.error ? (
                  <tr key={r.pool}><td><code>{short(r.pool)}</code></td><td colSpan={9} className="muted">{r.error}</td></tr>
                ) : (
                  <tr key={r.pool} className="click" onClick={() => go(`#/pool/${r.pool}?sizeUsd=${sizeUsd}&eps=${eps}`)}>
                    <td><b>{r.sold}</b><span className="muted"> / {r.quote}</span></td>
                    <td className="r">{usd(r.reserveUsd)}</td>
                    <td className="r">{usd(r.volume24hUsd)}</td>
                    <td className="r">{r.controllers}</td>
                    <td className="r">{pct(r.topShare)}</td>
                    <td className="r">{usd(r.baselineDepthUsd)}</td>
                    <td className="r">{usd(r.worst1DepthUsd)}</td>
                    <td className="r muted">{usd(r.naive1DepthUsd)}</td>
                    <td className="r"><QBadge q={r.quorum} bounds={r.bounds} /></td>
                    <td className="r">{pct(r.attributedFraction)}{r.reconciled ? "" : " ⚠"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="note">Depth = largest sale of the pool's base token executable at an average price within {pct(eps, 0)} of the active-bin price, fees included.
              "After worst exit" = exact minimum over every single controller. "Conventional est." removes the largest LP by value instead. Click a row for the full certificate.</p>
          </div>
        ) : pools && (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Pool</th><th className="r">Reserve</th><th className="r">24h volume</th><th className="r">24h txns</th><th>Created</th><th /></tr></thead>
              <tbody>
                {pools.map((p) => (
                  <tr key={p.address} className="click" onClick={() => go(`#/pool/${p.address}?sizeUsd=${sizeUsd}&eps=${eps}`)}>
                    <td><b>{p.baseSymbol ?? short(p.baseToken)}</b><span className="muted"> / {p.quoteSymbol ?? short(p.quoteToken)}</span></td>
                    <td className="r">{usd(p.reserveUsd)}</td><td className="r">{usd(p.volume24hUsd)}</td><td className="r">{p.transactions24h?.toLocaleString() ?? "—"}</td>
                    <td className="muted">{p.createdAt ? new Date(p.createdAt).toLocaleDateString() : "—"}</td>
                    <td className="r"><span className="link">Analyze →</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function QBadge({ q, bounds }: { q: number | null | undefined; bounds?: { low: number | null; high: number | null } | null }) {
  const tone = q === 0 ? "critical" : q === 1 ? "serious" : q === 2 || q === 3 ? "warning" : "good";
  const icon = q === 0 ? "✕" : q === 1 ? "!" : q === 2 || q === 3 ? "▲" : "✓";
  const range = bounds && (bounds.low !== bounds.high) ? ` (${quorumText(bounds.low)}–${quorumText(bounds.high)})` : "";
  return <span className={`qbadge ${tone}`}><span aria-hidden>{icon}</span> {quorumText(q)}{range}</span>;
}

/* ---------------- Pool view ---------------- */

function PoolView({ address, query }: { address: string; query: URLSearchParams }) {
  const [sizeUsd, setSizeUsd] = useState(Number(query.get("sizeUsd") ?? 2000));
  const [eps, setEps] = useState(Number(query.get("eps") ?? 0.05));
  const [sell, setSell] = useState<string | undefined>(query.get("sell") ?? undefined);
  const [reference, setReference] = useState<"pool" | "market">("pool");
  const [verify, setVerify] = useState(true);
  const [a, setA] = useState<Analysis | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [venues, setVenues] = useState<Awaited<ReturnType<typeof api.venues>> | null>(null);

  useEffect(() => {
    let cancel = false;
    setLoading(true); setErr(null);
    const t = setTimeout(() => {
      api.pool(address, { sizeUsd, eps, sell, ref: reference, verify: verify ? 1 : undefined })
        .then((r) => { if (!cancel) { setA(r); if (!sell) setSell(r.tokens.sold.mint); } })
        .catch((e) => !cancel && setErr((e as Error).message))
        .finally(() => !cancel && setLoading(false));
    }, 250);
    return () => { cancel = true; clearTimeout(t); };
  }, [address, sizeUsd, eps, sell, reference, verify]);

  useEffect(() => { if (a?.tokens.sold.mint) api.venues(a.tokens.sold.mint).then(setVenues).catch(() => setVenues(null)); }, [a?.tokens.sold.mint]);

  const toUsd = (x: number) => (a?.market.soldUsd ? x * a.market.soldUsd : null);
  const cg = a?.market.coingecko;
  const sym = a?.tokens.sold.symbol ?? "token";
  const qsym = a?.tokens.quote.symbol ?? "quote";

  return (
    <div className="stack">
      <div className="crumbs"><a href="#/">← Market scan</a></div>
      <section className="card">
        <div className="pool-head">
          <div>
            <h1>{cg?.name ?? short(address, 6)}</h1>
            <div className="muted mono">{address} · Meteora DLMM{a ? ` · bin step ${a.pair.binStep} bps · ${a.binCount.toLocaleString()} bins on this side` : ""}</div>
          </div>
          <div className="kv">
            <span>CoinGecko reserve <b>{usd(cg?.reserveUsd)}</b></span>
            <span>24h volume <b>{usd(cg?.volume24hUsd)}</b></span>
            <span>{sym} price <b>{a?.market.soldUsd ? usd(a.market.soldUsd, 6) : "—"}</b></span>
          </div>
        </div>
        <div className="controls">
          {a && (
            <label>Sell
              <select value={sell} onChange={(e) => setSell(e.target.value)}>
                <option value={a.tokens.sold.mint}>{sym}</option>
                <option value={a.tokens.quote.mint}>{qsym}</option>
              </select>
            </label>
          )}
          <label>Sale size (USD) <input type="number" value={sizeUsd} min={1} onChange={(e) => setSizeUsd(Math.max(1, +e.target.value))} /></label>
          <label className="slider">Max average discount <b>{pct(eps, 1)}</b>
            <input type="range" min={0.005} max={0.3} step={0.005} value={eps} onChange={(e) => setEps(+e.target.value)} />
          </label>
          <label>Reference
            <select value={reference} onChange={(e) => setReference(e.target.value as "pool" | "market")}>
              <option value="pool">Pool active bin</option>
              <option value="market">CoinGecko market price</option>
            </select>
          </label>
          <label className="check"><input type="checkbox" checked={verify} onChange={(e) => setVerify(e.target.checked)} /> Verify against Meteora SDK</label>
          {loading && <span className="busy inline"><span className="spinner" />reading Solana…</span>}
        </div>
        {err && <div className="error">{err}</div>}
      </section>

      {a && <Certificate a={a} toUsd={toUsd} sizeUsd={sizeUsd} />}

      {a && (
        <div className="grid2">
          <section className="card">
            <h2>Executable depth as controllers withdraw</h2>
            <p className="sub">Largest {sym} sale within {pct(a.params.eps, 1)} after the <i>worst possible</i> set of k controllers removes its liquidity, versus the usual "remove the biggest LPs" stress test.</p>
            <DepthCurve exact={a.worstDepth} naive={a.naiveDepth} saleSize={a.params.size} toUsd={toUsd} quorum={a.quorum} />
          </section>
          <section className="card">
            <h2>Exit Quorum map</h2>
            <p className="sub">Minimum controller withdrawals that break a sale, for every size and tolerance. Computed exactly — {a.breakpoints} dual breakpoints, no coalition enumeration.</p>
            <QuorumMap sizes={a.quorumMap.sizes} rows={a.quorumMap.rows} toUsd={toUsd} current={{ eps: a.params.eps, size: a.params.size }} />
          </section>
        </div>
      )}

      {a && (
        <section className="card">
          <h2>Who holds the exit</h2>
          <p className="sub">{qsym} liquidity a {sym} seller can hit, by net price below the reference, split by the controllers in the worst withdrawal coalitions.
            {a.liquidityMap.aboveReference > 0 && <> {usd(toUsd(a.liquidityMap.aboveReference))} sits above the reference price.</>}</p>
          <LiquidityMap buckets={a.liquidityMap.buckets} toUsd={toUsd} eps={a.params.eps} />
        </section>
      )}

      {a && (
        <div className="grid2">
          <section className="card">
            <h2>Worst withdrawal coalitions</h2>
            <p className="sub">The exact minimizing set for each budget. A controller is an address that can withdraw — not a claim about identity or intent.</p>
            <table>
              <thead><tr><th>k</th><th>Members</th><th className="r">Depth left</th></tr></thead>
              <tbody>
                {a.coalitions.map((c) => (
                  <tr key={c.k}>
                    <td>{c.k}</td>
                    <td className="members">{c.members.map((m) => <Addr key={m.id} id={m.id} programOwned={m.programOwned} kind={m.kind} />)}</td>
                    <td className="r">{usd(toUsd(c.worstDepth))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section className="card">
            <h2>Largest controllers</h2>
            <p className="sub">By {qsym} they could withdraw from this side of the book. HHI {num(a.controllers.hhi)} across {a.controllers.count} controllers.</p>
            <table>
              <thead><tr><th>Controller</th><th className="r">Positions</th><th className="r">{qsym} value</th><th className="r">Share</th></tr></thead>
              <tbody>
                {a.controllers.top.slice(0, 8).map((c) => (
                  <tr key={c.id}>
                    <td><Addr id={c.id} programOwned={c.programOwned} kind={c.kind} /></td>
                    <td className="r">{c.positions + c.limitOrders}</td>
                    <td className="r">{num(c.quoteValue)}</td>
                    <td className="r">{pct(c.share)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}

      {a && (
        <div className="grid2">
          <Coverage a={a} />
          <Verification a={a} sym={sym} qsym={qsym} />
        </div>
      )}

      {a && venues && <Venues venues={venues} current={address} sym={sym} />}
    </div>
  );
}

function Addr({ id, programOwned, kind }: { id: string; programOwned: boolean; kind: string }) {
  if (id === "UNATTRIBUTED") return <span className="addr">Unattributed liquidity</span>;
  return (
    <span className="addr">
      <a href={`https://solscan.io/account/${id}`} target="_blank" rel="noreferrer" className="mono">{short(id, 4)}</a>
      {programOwned && <span className="tag" title="Off-curve address: controlled by a program (vault, strategy or protocol)">program</span>}
      {kind === "limit-order" && <span className="tag">limit orders</span>}
      {kind === "mixed" && <span className="tag">LP + orders</span>}
    </span>
  );
}

function Certificate({ a, toUsd, sizeUsd }: { a: Analysis; toUsd: (x: number) => number | null; sizeUsd: number }) {
  const sym = a.tokens.sold.symbol ?? "token";
  const q = a.quorum;
  const exact1 = a.worstDepth[1];
  const naive1 = a.naiveDepth[1];
  const lowCoverage = a.coverage.attributedFraction < 0.95 || a.coverage.shareReconciliation.mismatchedBins > 0;
  const headline = q === 0
    ? `A ${usd(sizeUsd)} ${sym} sale is already outside a ${pct(a.params.eps, 1)} average discount.`
    : q === null
      ? `No set of withdrawals can push a ${usd(sizeUsd)} ${sym} sale past ${pct(a.params.eps, 1)} — fixed liquidity covers it.`
      : `${q} controller${q === 1 ? "" : "s"} withdrawing ${q === 1 ? "is" : "are"} enough to make a ${usd(sizeUsd)} ${sym} sale impossible within ${pct(a.params.eps, 1)}.`;
  return (
    <section className="card certificate">
      <div className="cert-main">
        <div className="label">Exit Quorum</div>
        <div className={`hero-number q${q === null ? "inf" : Math.min(q, 4)}`}>{quorumText(q)}</div>
        {a.bounds && a.bounds.low !== a.bounds.high && <div className="muted">attribution bounds {quorumText(a.bounds.low)} – {quorumText(a.bounds.high)}</div>}
      </div>
      <div className="cert-body">
        <p className="headline">{headline}</p>
        {lowCoverage && <p className="warn">⚠ Attribution is incomplete ({pct(a.coverage.attributedFraction)} of side liquidity attributed). Treat as a bound, not a certificate.</p>}
        <div className="tiles">
          <Tile label="Executable depth now" value={usd(toUsd(a.baselineDepth))} sub={`${num(a.baselineDepth)} ${sym}`} />
          <Tile label="After worst single exit" value={usd(toUsd(exact1 ?? 0))} sub={a.baselineDepth > 0 && exact1 !== undefined ? `−${pct(1 - exact1 / a.baselineDepth)}` : ""} />
          <Tile label="Conventional estimate" value={usd(toUsd(naive1 ?? 0))} sub={naive1 !== undefined && exact1 > 0 && naive1 > exact1 * 1.0001 ? `overstates by ${pct(naive1 / exact1 - 1)}` : "matches exact"} />
          <Tile label="Pool fee at active bin" value={pct(a.params.activeFee, 2)} sub={`${a.market.referenceUsed === "market" ? "CoinGecko" : "pool"} reference`} />
        </div>
      </div>
    </section>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return <div className="tile"><div className="label">{label}</div><div className="value">{value}</div>{sub && <div className="muted small">{sub}</div>}</div>;
}

function Coverage({ a }: { a: Analysis }) {
  const c = a.coverage;
  const qsym = a.tokens.quote.symbol ?? "quote";
  const rows: Array<[string, string, boolean]> = [
    ["Positions read", `${a.controllers.count} controllers · ${c.lockedPositions} locked positions`, true],
    ["Share reconciliation", c.shareReconciliation.mismatchedBins === 0 ? `exact in all ${c.shareReconciliation.binsWithSupply.toLocaleString()} bins` : `${c.shareReconciliation.mismatchedBins} bins mismatched (${pct(c.shareReconciliation.relativeShareGap, 3)} gap)`, c.shareReconciliation.mismatchedBins === 0],
    ["Attributed to LP positions", `${num(c.attributedLp)} ${qsym}`, true],
    ["Attributed to limit orders", `${num(c.attributedLimitOrders)} ${qsym}`, true],
    ["Locked (cannot withdraw now)", `${num(c.locked)} ${qsym}`, true],
    ["Unattributed", `${num(c.unattributed)} ${qsym} (${pct(c.quoteTotal ? c.unattributed / c.quoteTotal : 0, 3)})`, c.unattributed / Math.max(c.quoteTotal, 1e-18) < 0.01],
    ["Snapshot consistency", `reads within ${c.slotSpread} slots`, c.slotSpread < 50],
    ["Token-2022 transfer fee", c.transferFee ? "present — quotes exclude transfer fee" : c.token2022 ? "Token-2022, no transfer fee" : "none", !c.transferFee],
    ["Pool vs CoinGecko price", a.market.poolVsMarket === null ? "—" : `${a.market.poolVsMarket >= 0 ? "+" : ""}${pct(a.market.poolVsMarket, 2)}`, a.market.poolVsMarket === null || Math.abs(a.market.poolVsMarket) < 0.02],
  ];
  return (
    <section className="card">
      <h2>Data coverage</h2>
      <p className="sub">Every result is scoped to what was actually read and reconciled at slot {a.slots.binArrays?.toLocaleString()}.</p>
      <table className="kvtable"><tbody>
        {rows.map(([k, v, ok]) => <tr key={k}><td>{k}</td><td className="r">{v}</td><td className={ok ? "ok" : "bad"}>{ok ? "✓" : "⚠"}</td></tr>)}
      </tbody></table>
      <h3>Attribution scenarios</h3>
      <table><thead><tr><th>Scenario</th><th className="r">Controllers</th><th className="r">Quorum</th></tr></thead>
        <tbody>{a.scenarios.map((s) => <tr key={s.key}><td>{s.label}</td><td className="r">{s.controllers}</td><td className="r">{quorumText(s.quorum)}</td></tr>)}</tbody>
      </table>
    </section>
  );
}

function Verification({ a, sym, qsym }: { a: Analysis; sym: string; qsym: string }) {
  if (!a.verification) return <section className="card"><h2>Protocol verification</h2><p className="muted">Enable “Verify against Meteora SDK” to compare engine quotes with the official SDK on live and counterfactual state.</p></section>;
  const all = [...a.verification.baseline, ...a.verification.counterfactual.flatMap((c) => c.checks)];
  const errs = all.map((c) => c.relError).filter((x): x is number => x !== null);
  const maxErr = errs.length ? Math.max(...errs) : null;
  return (
    <section className="card">
      <h2>Protocol verification</h2>
      <p className="sub">Engine proceeds vs the official Meteora SDK <code>swapQuote</code> — on live state and after removing each worst coalition's liquidity bin-by-bin.
        Max relative error <b>{maxErr === null ? "—" : maxErr.toExponential(1)}</b> over {errs.length} quotes.</p>
      <table>
        <thead><tr><th>State</th><th className="r">Sell {sym}</th><th className="r">SDK {qsym}</th><th className="r">Engine {qsym}</th><th className="r">Rel. error</th></tr></thead>
        <tbody>
          {a.verification.baseline.filter((_, i) => i % 2 === 1).map((c, i) => <VRow key={`b${i}`} label="live" c={c} />)}
          {a.verification.counterfactual.map((cf) => cf.checks.filter((_, i) => i === 2).map((c, i) => <VRow key={`c${cf.k}${i}`} label={`worst k=${cf.k} removed`} c={c} />))}
        </tbody>
      </table>
    </section>
  );
}
function VRow({ label, c }: { label: string; c: QuoteCheck }) {
  return <tr><td>{label}</td><td className="r">{num(c.amountIn)}</td><td className="r">{num(c.sdkOut)}</td><td className="r">{num(c.engineOut)}</td><td className="r">{c.relError === null ? (c.note ?? "—") : c.relError.toExponential(1)}</td></tr>;
}

function Venues({ venues, current, sym }: { venues: Awaited<ReturnType<typeof api.venues>>; current: string; sym: string }) {
  const modeled = venues.pools.filter((p) => p.supported).reduce((s, p) => s + (p.reserveUsd ?? 0), 0);
  return (
    <section className="card">
      <h2>Where else {sym} trades</h2>
      <p className="sub">CoinGecko indexes {venues.pools.length} pools with {usd(venues.totalReserveUsd)} total reserves. {pct(venues.totalReserveUsd ? modeled / venues.totalReserveUsd : 0)} sits in Meteora DLMM pools this engine can model; other venues are listed, not modeled.</p>
      <table>
        <thead><tr><th>Pool</th><th>Venue</th><th className="r">Reserve</th><th className="r">Share</th><th className="r">24h volume</th><th /></tr></thead>
        <tbody>
          {venues.pools.slice(0, 12).map((p) => (
            <tr key={p.address} className={p.address === current ? "current" : ""}>
              <td>{p.name}</td><td>{p.dex}</td><td className="r">{usd(p.reserveUsd)}</td><td className="r">{pct(p.reserveShare)}</td><td className="r">{usd(p.volume24hUsd)}</td>
              <td className="r">{p.address === current ? <span className="muted">this pool</span> : p.supported ? <a href={`#/pool/${p.address}`}>Analyze →</a> : <span className="muted">not modeled</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/* ---------------- Method ---------------- */

function Method() {
  return (
    <section className="card prose">
      <h1>Method</h1>
      <h2>The question</h2>
      <p>For a sale of <i>q</i> tokens with a maximum average discount <i>ε</i> to a reference price, what is the smallest number of independent liquidity controllers whose withdrawal would make the sale infeasible?</p>
      <pre>Q(q, ε) = min {"{"} |S| : E_ε(S) &lt; q {"}"}</pre>
      <p>where <i>E_ε(S)</i> is the largest quantity sellable at average net price ≥ τ = P·(1−ε) after the controllers in <i>S</i> withdraw.</p>
      <h2>Market model</h2>
      <p>Each Meteora DLMM bin is a constant-price venue. For a seller, bin <i>j</i> pays net price <i>p_j</i> = price·(1 − fee_j), where fee_j replicates the protocol's base fee plus the variable fee the swap would charge in that bin (the volatility accumulator depends only on the bin's distance from the reference index). Bin capacity is split among controllers by their position liquidity shares — the same pro-rata rule the program uses on withdrawal — and resting limit orders. Locked positions are modeled as non-withdrawable.</p>
      <h2>Exact computation without enumerating coalitions</h2>
      <p>By LP duality, <code>E(S) = min_λ≥0 Σ_j c_j(S)·max(0, 1 + λ(p_j − τ))</code>. Both minimizations commute, and for a fixed λ the worst k-coalition simply removes the k controllers with the largest weighted contributions. The objective is piecewise linear and concave between breakpoints, so evaluating λ ∈ {"{"}0{"}"} ∪ {"{"}1/(τ − p_j){"}"} is sufficient. Every withdrawal budget k = 0…n is solved in O(L·(nnz + n log n)) — checked against exhaustive enumeration on 1,000 randomized markets in the test suite.</p>
      <h2>Why it isn't TVL or HHI</h2>
      <p>Two markets can share total liquidity, every LP's total value, the aggregate price curve and HHI, yet have different exit quorums — resilience lives in the <i>joint</i> distribution of who owns which price bins. The conventional "remove the biggest LP" stress test can never report less depth than the exact worst case, and often reports more.</p>
      <h2>Verification</h2>
      <p>Every pool view re-quotes sales with the official Meteora SDK, on the live state and on counterfactual states where the worst coalition's liquidity is removed bin-by-bin with protocol rounding. Bin supplies are reconciled against the sum of all position shares.</p>
      <h2>What this does not claim</h2>
      <ul>
        <li>No probability that anyone will withdraw. Q is a structural property, not a forecast.</li>
        <li>Addresses are controllers, not identities. The "linked" scenario merges owners sharing an operator or fee owner; true common ownership may be broader.</li>
        <li>Only Meteora DLMM pools are modeled. Other venues for the same token are listed from CoinGecko but not included in depth.</li>
        <li>Static snapshot: no re-entry of liquidity, arbitrage or routing across pools during the sale.</li>
      </ul>
    </section>
  );
}
