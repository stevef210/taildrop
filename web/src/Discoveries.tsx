/**
 * Discoveries in the web app (src/discovery.ts, GET /api/discoveries): certificate-backed claims about the
 * recorded pools. Three views:
 *   - HeroDiscovery: the featured one, compact, beside the homepage headline;
 *   - DiscoveriesSection: a persistent homepage section with the featured claim's explanation behind a toggle;
 *   - DiscoveryPage / DiscoveriesIndex: one claim with everything needed to check it, and the list.
 * Every link opens the recorded snapshot the claim was computed from, so the numbers match.
 */
import { useEffect, useState } from "react";
import { api, type Discovery, type DiscoveryMember } from "./api";
import { pct, short, usd } from "./format";
import "./discoveries.css";

let listPromise: Promise<Discovery[]> | null = null;
/** The list, loaded once per page view (computed once on the server from committed files). */
export const loadDiscoveries = () => (listPromise ??= api.discoveries().then((r) => r.items).catch(() => { listPromise = null; return []; }));
function useDiscoveries(): Discovery[] | null | undefined {
  const [d, setD] = useState<Discovery[] | null | undefined>(undefined);
  useEffect(() => { let on = true; loadDiscoveries().then((x) => on && setD(x.length ? x : null)); return () => { on = false; }; }, []);
  return d;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const utc = (iso: string) => { const d = new Date(iso); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`; };
export const discoveryHref = (d: Pick<Discovery, "id">) => `#/discoveries/${d.id}`;
const sale = (d: Discovery) => `${usd(d.scenario.sizeUsd)} of ${d.scenario.sold} within ${pct(d.scenario.eps, 0)}`;

/** One line of provenance: what was read, when, by which build, and the certificate. */
export function Provenance({ d, short: compact }: { d: Discovery; short?: boolean }) {
  const p = d.provenance;
  return (
    <span className="dx-prov">
      <span className="mode-badge recorded sm">Recorded</span>
      <span>Read {utc(p.fetchedAt)}</span>
      <span>slot {p.slot.toLocaleString("en-US")}</span>
      <span>sell {usd(d.scenario.sizeUsd)} within {pct(d.scenario.eps, 0)}</span>
      {!compact && <span>engine {p.release} · <code>{p.gitCommit.slice(0, 7)}</code></span>}
      <span title={`Exit Certificate sha256 ${d.verification.certificateDigest}`}>certificate <code>{d.verification.certificateDigest.slice(0, 8)}</code></span>
    </span>
  );
}

/** The two methods side by side for the same sale and budget. */
function Counterfactual({ d }: { d: Discovery }) {
  const c = d.counterfactual;
  if (!c) return null;
  const qText = (q: number | null, kMax: number) => (q === null ? `> ${kMax}` : String(q));
  const left = `Left after ${c.k} exits`;
  // data-label: on a phone each row becomes a card and the cell names itself
  return (
    <table className="dx-cf">
      <caption className="sr-only">The usual stress test and the exact worst case after {c.k} withdrawals</caption>
      <thead><tr><th>Method</th><th className="r">{left}</th><th>Says the sale</th><th className="r">Its Exit Quorum</th></tr></thead>
      <tbody>
        <tr className={c.conventional.fails ? "" : "dx-wrong"}>
          <td>Largest-LP stress test<span className="dx-sub">{c.conventional.method}</span></td>
          <td className="r" data-label={left}>{usd(c.conventional.depthUsd)}</td>
          <td data-label="Says the sale"><span>{c.conventional.fails ? "fails" : <>survives <b className="dx-wrong-tag">(wrong)</b></>}</span></td>
          <td className="r" data-label="Its Exit Quorum">{qText(c.conventional.quorum, c.conventional.kMax)}</td>
        </tr>
        <tr>
          <td>Greedy removal<span className="dx-sub">each step removes the wallet that hurts most; no guarantee</span></td>
          <td className="r faint" data-label={left}>{c.greedy.maxDepthGap !== null && c.greedy.maxDepthGap > 1e-6 ? `at most ${pct(c.greedy.maxDepthGap, 1)} above exact, at any k` : "same as exact"}</td>
          <td data-label="Says the sale">{c.greedy.agrees === null ? "–" : c.greedy.agrees ? "agrees with exact" : "differs"}</td>
          <td className="r" data-label="Its Exit Quorum">{c.greedy.quorum ?? "–"}</td>
        </tr>
        <tr className="dx-exact">
          <td><b>Exact worst case</b><span className="dx-sub">every set of {c.k} wallets (LP duality), with a certificate</span></td>
          <td className="r" data-label={left}><b>{usd(c.exact.depthUsd)}</b></td>
          <td data-label="Says the sale"><b>{c.exact.fails ? "fails" : "survives"}</b></td>
          <td className="r" data-label="Its Exit Quorum"><b>{c.exact.quorum ?? "∞"}</b></td>
        </tr>
      </tbody>
    </table>
  );
}

function Members({ title, xs }: { title: string; xs: DiscoveryMember[] }) {
  if (!xs.length) return null;
  return (
    <div className="dx-members">
      <h4>{title}</h4>
      <table>
        <thead><tr><th>Wallet</th><th className="r" title="Sell-side liquidity at bin prices: what the largest-LP test sorts by">Liquidity</th><th className="r" title="Share of that liquidity in bins where the sale fills within the tolerance">In the band</th><th className="r" title="Sellable depth lost if this wallet alone withdrew">Alone removes</th></tr></thead>
        <tbody>{xs.map((m) => (
          <tr key={m.id}><td><code title={m.id}>{short(m.id)}</code></td><td className="r">{usd(m.valueUsd)}</td><td className="r">{pct(m.inBand, 0)}</td><td className="r">{usd(m.aloneUsd)}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function Explanation({ d, tables = true }: { d: Discovery; tables?: boolean }) {
  const e = d.explanation;
  if (!e) return null;
  return (
    <div className="dx-explain">
      <ol className="dx-facts">{e.facts.map((f) => <li key={f}>{f}</li>)}</ol>
      {tables && (
        <div className="dx-member-grid">
          <Members title={`Only in the exact worst ${e.k}`} xs={e.exactOnly} />
          <Members title={`Only in the ${e.k} largest`} xs={e.conventionalOnly} />
        </div>
      )}
    </div>
  );
}

/** The featured discovery, compact: beside the homepage headline. Space is held while it loads. */
export function HeroDiscovery() {
  const list = useDiscoveries();
  if (list === undefined) return <div className="dx-hero loading" aria-hidden />;
  const d = list?.[0];
  if (!d) return null;
  const c = d.counterfactual;
  return (
    <section className="dx-hero" aria-label="Featured discovery">
      <div className="dx-hero-head">
        <span className="dx-tag">Featured discovery</span>
        <span className="dx-level" title="The Exit Certificate behind this claim re-derives offline; Meteora's SDK reproduced the quotes">{d.verification.level}</span>
      </div>
      <h2 className="dx-hero-title"><a href={discoveryHref(d)}>{d.name}: {d.kicker.toLowerCase()}</a></h2>
      {c && c.disagrees ? (
        <div className="dx-vs" role="group" aria-label={`After ${c.k} withdrawals`}>
          <div className="dx-vs-side"><span className="dx-vs-l">Largest {c.k} LPs leave</span><b>{usd(c.conventional.depthUsd)}</b><span className="dx-vs-v">sale survives</span></div>
          <div className="dx-vs-side bad"><span className="dx-vs-l">The right {c.k} leave</span><b>{usd(c.exact.depthUsd)}</b><span className="dx-vs-v">sale fails</span></div>
        </div>
      ) : <p className="dx-claim">{d.claim}</p>}
      <p className="dx-plain">{d.plain} {d.kind === "opposite-answer" && <>Concentration doesn't explain it: {d.evidence.find((x) => x.label === "LP wallets")?.value} wallets, the largest holds {d.evidence.find((x) => x.label === "Largest wallet's share")?.value}.</>}</p>
      <div className="dx-hero-foot">
        <Provenance d={d} short />
        <a className="link-pill" href={discoveryHref(d)}>See the evidence</a>
      </div>
    </section>
  );
}

/** Homepage section: the featured claim with its explanation behind a toggle, and the other claims as a list. */
export function DiscoveriesSection() {
  const list = useDiscoveries();
  if (!list?.length) return null;
  const [d, ...rest] = list;
  return (
    <section className="dx-section" aria-labelledby="dx-title">
      <div className="dx-section-head">
        <h2 id="dx-title">Discoveries</h2>
        <span className="muted small">Claims you can check: each one opens the exact recorded snapshot it was computed from, and its Exit Certificate re-derives offline.</span>
      </div>
      <article className="dx-card">
        <div className="dx-hero-head"><span className="dx-tag">Featured</span><span className="dx-kicker">{d.kicker}</span><span className="dx-level">{d.verification.level}</span></div>
        <p className="dx-claim"><a href={discoveryHref(d)}><b>{d.name}</b></a>: {d.claim}</p>
        <details className="dx-details">
          <summary>Why the two methods disagree</summary>
          <Explanation d={d} tables={false} />
          {d.reinforcement && d.reinforcement.costUsd !== null && <p className="small">Fix: {usd(d.reinforcement.costUsd)} of locked liquidity in {d.reinforcement.bins} bin{d.reinforcement.bins === 1 ? "" : "s"} makes the sale survive any {d.reinforcement.k} withdrawals (Exit Quorum {d.reinforcement.k} → {d.reinforcement.quorumAfter ?? "∞"}){d.reinforcement.proven ? ", proven least-cost in the permitted bins" : ""}.</p>}
          <p className="small"><a href={discoveryHref(d)}>Full evidence, provenance and limitations →</a></p>
        </details>
        <Provenance d={d} />
      </article>
      {rest.length > 0 && (
        <ul className="dx-list">
          {rest.map((x) => (
            <li key={x.id}>
              <a href={discoveryHref(x)}><b>{x.name}</b> · {x.kicker}</a>
              <span className="dx-list-claim">{x.claim}</span>
              <span className="faint small">Read {utc(x.provenance.fetchedAt)} · {x.verification.level}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

/** One discovery, with everything needed to check it: #/discoveries/<recording>/<kind>. */
export function DiscoveryPage({ id }: { id: string }) {
  const list = useDiscoveries();
  const [copied, setCopied] = useState(false);
  if (list === undefined) return <div className="busy"><span className="spinner" />Loading the discovery…</div>;
  const d = list?.find((x) => x.id === id);
  if (!d) return <div className="stack"><div className="error">No discovery <code>{id}</code>. It may belong to a recording that was replaced.</div><p><a href="#/discoveries">All discoveries</a></p></div>;
  const v = d.verification, p = d.provenance;
  const others = (list ?? []).filter((x) => x.recording === d.recording && x.id !== d.id);
  return (
    <div className="stack dx-page">
      <div className="crumbs"><a href="#/">TailDrop</a><span aria-hidden>›</span><a href="#/discoveries">Discoveries</a><span aria-hidden>›</span><span className="here">{d.name}</span></div>
      <header className="dx-page-head">
        <div className="dx-hero-head"><span className="dx-tag">Discovery</span><span className="dx-kicker">{d.kicker}</span><span className="dx-level">{v.level}</span></div>
        <h1>{d.name}: {d.kicker.toLowerCase()}</h1>
        <p className="lead">{d.plain}</p>
        <Provenance d={d} />
        <div className="cta-row">
          <a className="btn-cta" href={d.links.evidence}>Open the recorded snapshot ({d.links.evidenceLabel}) →</a>
          <a className="link-pill" href={d.links.live}>Analyze it live now</a>
          <button type="button" className="ghost" onClick={async () => { setCopied(await copy(`${window.location.origin}/${discoveryHref(d)}`)); setTimeout(() => setCopied(false), 1800); }}>{copied ? "Link copied ✓" : "Copy permanent link"}</button>
        </div>
      </header>

      <section className="panel dx-block" aria-labelledby="dx-claim">
        <h2 id="dx-claim">Claim</h2>
        <p className="dx-claim-lg">{d.claim}</p>
        <p className="faint small">Scenario: sell {sale(d)} average discount ({d.scenario.basis === "impact" ? "price impact only" : "fees included"}), reference price: {d.scenario.reference === "market" ? "CoinGecko market" : "the pool's active bin"}.</p>
        <dl className="dx-nums">{d.evidence.map((x) => <div key={x.label}><dt>{x.label}</dt><dd>{x.value}</dd></div>)}</dl>
        <p className="small">{d.detail}</p>
      </section>

      {d.counterfactual && (
        <section className="panel dx-block" aria-labelledby="dx-cf">
          <h2 id="dx-cf">Counterfactual: the usual test against the exact answer</h2>
          <p className="faint small">Same snapshot, same sale, same budget of {d.counterfactual.k} withdrawals. Only the method that picks the withdrawing wallets differs.</p>
          <div className="dx-cf-wrap"><Counterfactual d={d} /></div>
          {d.counterfactual.overstatement !== null && d.counterfactual.disagrees && <p className="small">The largest-LP test overstates what is left by <b>{d.counterfactual.overstatement.toFixed(2)}×</b> and gives the opposite answer about the sale.</p>}
        </section>
      )}

      {d.explanation && (
        <section className="panel dx-block" aria-labelledby="dx-why">
          <h2 id="dx-why">Why: the smallest set of facts that explains the gap</h2>
          <p className="faint small">Computed on the certificate's own bin market with the offline verifier's code, which imports nothing from the engine. "In the band": liquidity in bins where the sale fills within the tolerance.</p>
          <Explanation d={d} />
        </section>
      )}

      {d.reinforcement && d.reinforcement.costUsd !== null && (
        <section className="panel dx-block" aria-labelledby="dx-fix">
          <h2 id="dx-fix">The inverse: what would fix it</h2>
          <p>{usd(d.reinforcement.costUsd)} of locked liquidity in {d.reinforcement.bins} bin{d.reinforcement.bins === 1 ? "" : "s"} makes this sale survive any {d.reinforcement.k} withdrawals (Exit Quorum {d.reinforcement.k} → {d.reinforcement.quorumAfter ?? "∞"}){d.reinforcement.proven ? ". The LP's dual bound proves nothing cheaper exists in the permitted bins" : ""}. <a href={d.links.snapshot.replace("?recorded=1", "?recorded=1&tab=strengthen")}>Strengthen tab →</a></p>
        </section>
      )}

      {d.peers && (
        <section className="panel dx-block" aria-labelledby="dx-peers">
          <h2 id="dx-peers">Against similar pools</h2>
          <p className="faint small">Peers: {d.peers.group}, from the collector cycle of {utc(d.peers.cycle)} (a different read from this one). Robust z = (value − peer median) / (1.4826 × median absolute deviation); |z| above 2 is unusual.</p>
          <ul className="dx-peer-list">{d.peers.metrics.map((m) => <li key={m.key}><b>{m.label}</b>: {m.text}</li>)}</ul>
          {d.kind === "opposite-answer" && d.peers.metrics.every((m) => m.z === null || Math.abs(m.z) < 1) && (
            <p className="small">By every peer measure this pool looks ordinary. Only the exact worst case shows that the stress test's answer is wrong.</p>
          )}
        </section>
      )}

      <section className="panel dx-block" aria-labelledby="dx-verify">
        <h2 id="dx-verify">Verification</h2>
        <ul className="dx-checks">
          <li>Model exact: <b>{v.modelExact === null ? "–" : v.modelExact ? "yes" : "no"}</b></li>
          <li>Meteora SDK re-quoted the sale: <b>{v.sdkVerified === null ? "–" : v.sdkVerified ? `yes, ${v.quotesChecked ?? "?"} quotes, ${v.quoteDisagreements ?? 0} disagreements` : "no"}</b></li>
          <li>Decisive coalitions confirmed by the SDK: <b>{v.decisiveConfirmed === null ? "–" : v.decisiveConfirmed ? "yes" : "no"}</b></li>
          <li>Side liquidity attributed to wallets: <b>{v.attributedFraction === null ? "–" : pct(v.attributedFraction, 1)}</b></li>
          <li>Exit Certificate sha256: <code className="dx-digest">{v.certificateDigest}</code> <a href={v.certificateUrl} download>Download</a></li>
        </ul>
        <p className="small">Re-derive it offline, with code that shares nothing with the engine:</p>
        <pre>{v.command}</pre>
      </section>

      <section className="panel dx-block" aria-labelledby="dx-prov">
        <h2 id="dx-prov">Provenance</h2>
        <dl className="dx-nums">
          <div><dt>Pool</dt><dd><code title={d.pool}>{short(d.pool)}</code></dd></div>
          <div><dt>Read from Solana</dt><dd>{utc(p.fetchedAt)}</dd></div>
          <div><dt>Slot</dt><dd>{p.slot.toLocaleString("en-US")}</dd></div>
          <div><dt>Recorded</dt><dd>{utc(p.recordedAt)}</dd></div>
          <div><dt>Engine</dt><dd>{p.release} · <code>{p.gitCommit.slice(0, 7)}</code></dd></div>
          <div><dt>Formats</dt><dd>{p.certificateFormat} · TailFacts v{p.tailfacts} · {p.discovery}</dd></div>
        </dl>
      </section>

      <section className="panel dx-block" aria-labelledby="dx-limits">
        <h2 id="dx-limits">What this does not say</h2>
        <ul>{d.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
      </section>

      {others.length > 0 && (
        <section className="dx-block" aria-label="More from this recording">
          <h2 className="small-h">More from this recording</h2>
          <ul className="dx-list">{others.map((x) => <li key={x.id}><a href={discoveryHref(x)}><b>{x.kicker}</b></a><span className="dx-list-claim">{x.claim}</span></li>)}</ul>
        </section>
      )}
    </div>
  );
}

/** #/discoveries: every claim, best first. */
export function DiscoveriesIndex() {
  const list = useDiscoveries();
  return (
    <div className="stack dx-page">
      <div className="crumbs"><a href="#/">TailDrop</a><span aria-hidden>›</span><span className="here">Discoveries</span></div>
      <header>
        <h1>Discoveries</h1>
        <p className="lead">Claims about recorded pools that you can check yourself. Each one names its sale, compares the usual stress test with the exact answer, says which read and which build produced it, and links to an Exit Certificate that re-derives offline. The link to each one keeps working for as long as its recording is in the repository.</p>
      </header>
      {list === undefined ? <div className="busy"><span className="spinner" />Loading…</div> : !list?.length ? <p className="faint">No discoveries in this build.</p> : (
        <ul className="dx-index">
          {list.map((d) => (
            <li key={d.id} className="dx-card">
              <div className="dx-hero-head">{d.featured && <span className="dx-tag">Featured</span>}<span className="dx-kicker">{d.kicker}</span><span className="dx-level">{d.verification.level}</span></div>
              <p className="dx-claim"><a href={discoveryHref(d)}><b>{d.name}</b></a>: {d.claim}</p>
              <Provenance d={d} short />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
