/**
 * Discoveries in the web app (src/discovery.ts, GET /api/discoveries): certificate-backed claims about the
 * recorded pools. Three views:
 *   - HeroDiscovery: the featured one, compact, beside the homepage headline;
 *   - DiscoveriesSection: a persistent homepage section with the featured claim's explanation behind a toggle;
 *   - DiscoveryPage / DiscoveriesIndex: one claim with everything needed to check it, and the list.
 * Every link opens the recorded snapshot the claim was computed from, so the numbers match. A discovery's
 * permanent link is content-addressed (pool, slot, scenario, kind, certificate: src/discovery-id.ts) and resolves
 * only to that evidence; its latest link follows whichever recording of the pool is committed.
 */
import { Suspense, useCallback, useEffect, useState } from "react";
import type { Discovery, DiscoveryMember } from "./api";
import { parseDiscoveryPath, resolveDiscovery } from "../../src/discovery-id";
import { pct, short, usd } from "./format";
import "./discoveries.css";
import { RecordedAnatomy } from "./pool-chunks";
import { conventionalVerdict, loadDiscoveries, methodsCaption, methodsHeading, survivesWrongly, type DiscoveryList } from "./discoveries-model";

export { loadDiscoveries };
/** the list and a retry; a failed load is "error", never an empty list (see discoveries-model.ts) */
function useDiscoveries(): [DiscoveryList, () => void] {
  const [d, setD] = useState<DiscoveryList>(undefined);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { let on = true; loadDiscoveries().then((x) => on && setD(x)); return () => { on = false; }; }, [attempt]);
  const retry = useCallback(() => { setD(undefined); setAttempt((n) => n + 1); }, []);
  return [d, retry];
}
/** The request failed: say so, and say nothing about what the build contains. */
function LoadFailed({ retry, what }: { retry: () => void; what: string }) {
  return (
    <div className="error" role="alert">
      <p>Could not load {what} just now. This is a loading error: it says nothing about whether the claim or its recording is in this build.</p>
      <button type="button" className="ghost" onClick={retry}>Try again</button>
    </div>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const utc = (iso: string) => { const d = new Date(iso); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`; };
/** The permanent, content-addressed link. */
export const discoveryHref = (d: Pick<Discovery, "id">) => `#/discoveries/${d.id}`;
/** The badge says what it covers: the underlying execution model, not the whole claim (see the statuses). */
function Badge({ d }: { d: Discovery }) {
  return <span className="dx-level" title="Covers the execution model only (Meteora's SDK reproduced the quotes). The page lists what else is and is not established.">{d.verification.badge}</span>;
}
/** "The largest-LP …" → "the largest-LP …": only the first letter, so acronyms keep their case */
const lowerFirst = (x: string) => x.charAt(0).toLowerCase() + x.slice(1);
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
  const says = conventionalVerdict(c);
  const wrong = survivesWrongly(c, says);
  // data-label: on a phone each row becomes a card and the cell names itself
  return (
    <table className="dx-cf">
      <caption className="sr-only">{methodsCaption(c)}</caption>
      <thead><tr><th>Method</th><th className="r">{left}</th><th>Says the sale</th><th className="r">Its Exit Quorum</th></tr></thead>
      <tbody>
        <tr className={wrong ? "dx-wrong" : ""}>
          <td>Largest-LP stress test<span className="dx-sub">{c.conventional.method}</span></td>
          <td className="r" data-label={left}>{usd(c.conventional.depthUsd)}</td>
          <td data-label="Says the sale"><span>{says === "not-reached" ? `no answer: stops at ${c.conventional.kMax} removals` : says === "fails" ? "fails" : wrong ? <>survives <b className="dx-wrong-tag">(wrong)</b></> : "survives"}</span></td>
          <td className="r" data-label="Its Exit Quorum">{qText(c.conventional.quorum, c.conventional.kMax)}</td>
        </tr>
        {c.baselines.map((b) => (
          <tr key={b.key}>
            <td>{b.name}<span className="dx-sub">{b.how}; ranked once, no guarantee</span></td>
            <td className="r" data-label={left}><span>{usd(b.depthUsd)}{b.recoversExact && <span className="dx-sub">same as exact</span>}</span></td>
            <td data-label="Says the sale">{b.depthUsd === null ? "–" : b.fails ? "fails" : survivesWrongly(c, "survives") ? <>survives <b className="dx-wrong-tag">(wrong)</b></> : "survives"}</td>
            <td className="r" data-label="Its Exit Quorum">{b.quorum ?? "–"}</td>
          </tr>
        ))}
        <tr>
          <td>Greedy removal<span className="dx-sub">each step removes the wallet that hurts most; no guarantee</span></td>
          <td className="r faint" data-label={left}>{c.greedy.maxDepthGap !== null && c.greedy.maxDepthGap > 1e-6 ? `at most ${pct(c.greedy.maxDepthGap, 1)} above exact, at any k` : "same as exact"}</td>
          <td data-label="Says the sale">{c.greedy.agrees === null ? "–" : c.greedy.agrees ? "agrees with exact" : "differs"}</td>
          <td className="r" data-label="Its Exit Quorum">{c.greedy.quorum ?? "–"}</td>
        </tr>
        <tr className="dx-exact">
          <td><b>Exact worst case</b><span className="dx-sub">every set of {c.k} wallets (LP duality): proven, with a witness and a certificate</span></td>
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
  const [list] = useDiscoveries();
  if (list === undefined) return <div className="dx-hero loading" aria-hidden />;
  // a failed load leaves the hero out: the homepage works without it
  const d = list === "error" ? undefined : list[0];
  if (!d) return null;
  const c = d.counterfactual;
  return (
    <section className="dx-hero" aria-label="Featured discovery">
      <div className="dx-hero-head">
        <span className="dx-tag">Featured discovery</span>
        <Badge d={d} />
      </div>
      <h2 className="dx-hero-title"><a href={discoveryHref(d)}>{d.name}: {lowerFirst(d.kicker)}</a></h2>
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
  const [list] = useDiscoveries();
  if (!Array.isArray(list) || !list.length) return null;
  const [d, ...rest] = list;
  return (
    <section className="dx-section" aria-labelledby="dx-title">
      <div className="dx-section-head">
        <h2 id="dx-title">Discoveries</h2>
        <span className="muted small">Claims you can check: each one opens the exact recorded snapshot it was computed from, and its Exit Certificate re-derives offline.</span>
      </div>
      <article className="dx-card">
        <div className="dx-hero-head"><span className="dx-tag">Featured</span><span className="dx-kicker">{d.kicker}</span><Badge d={d} /></div>
        <p className="dx-claim"><a href={discoveryHref(d)}><b>{d.name}</b></a>: {d.claim}</p>
        <details className="dx-details">
          <summary>Why the methods disagree</summary>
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
              <span className="faint small">Read {utc(x.provenance.fetchedAt)} · {x.verification.badge}</span>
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

const STATE_LABEL: Record<Discovery["statuses"][number]["state"], string> = { ok: "Established", partial: "With caveats", none: "Not established", "not-claimed": "Not claimed" };

/** The link is gone, or never existed: say which, and never show other numbers in its place. */
function Missing({ path, current }: { path: string; current: Discovery | null }) {
  const ref = parseDiscoveryPath(path);
  return (
    <div className="stack dx-page">
      <div className="crumbs"><a href="#/">TailDrop</a><span aria-hidden>›</span><a href="#/discoveries">Discoveries</a><span aria-hidden>›</span><span className="here">Not in this build</span></div>
      {ref.type === "permanent" ? (
        <div className="error" role="alert">
          <p><b>This recording is gone.</b> The permanent link names one exact piece of evidence: pool <code>{ref.parts.poolPrefix}…</code>, the read at slot {ref.parts.slot.toLocaleString("en-US")}, scenario <code>{ref.parts.scenario}</code>, claim <code>{ref.parts.kind}</code> and Exit Certificate <code>{ref.parts.digest}…</code>. That recording is not in this build, so its evidence cannot be shown, and nothing else is shown in its place.</p>
          {current && <p>This build has a different recording of the same pool: <a href={current.links.permanent}>the read at slot {current.provenance.slot.toLocaleString("en-US")}</a> (certificate <code>{current.verification.certificateDigest.slice(0, 8)}</code>). Its numbers are its own, not the ones this link pointed to.</p>}
        </div>
      ) : <div className="error" role="alert">No discovery <code>{path}</code> in this build.</div>}
      <p><a href="#/discoveries">All discoveries</a></p>
    </div>
  );
}

/**
 * One discovery, with everything needed to check it. `path` is what follows #/discoveries/: a permanent id
 * (<symbol>-<pool8>/<slot>/<scenario8>/<kind>/<digest8>) or a latest link (latest/<recording>/<kind>).
 */
export function DiscoveryPage({ path }: { path: string }) {
  const [list, retry] = useDiscoveries();
  const [copied, setCopied] = useState<"" | "permanent" | "latest">("");
  if (list === undefined) return <div className="busy"><span className="spinner" />Loading the discovery…</div>;
  // a failed request must not read as "this recording is gone": that is a claim about the build
  if (list === "error") return <div className="stack dx-page"><div className="crumbs"><a href="#/">TailDrop</a><span aria-hidden>›</span><a href="#/discoveries">Discoveries</a></div><LoadFailed retry={retry} what="this discovery" /></div>;
  const ref = parseDiscoveryPath(path);
  const { found: d, current } = resolveDiscovery(list, ref);
  if (!d) return <Missing path={path} current={current} />;
  const v = d.verification, p = d.provenance;
  const doCopy = async (which: "permanent" | "latest") => { if (await copy(`${window.location.origin}/${which === "permanent" ? d.links.permanent : d.links.latest}`)) { setCopied(which); setTimeout(() => setCopied(""), 1800); } };
  const others = list.filter((x) => x.recording === d.recording && x.id !== d.id);
  return (
    <div className="stack dx-page">
      <div className="crumbs"><a href="#/">TailDrop</a><span aria-hidden>›</span><a href="#/discoveries">Discoveries</a><span aria-hidden>›</span><span className="here">{d.name}</span></div>
      <header className="dx-page-head">
        <div className="dx-hero-head"><span className="dx-tag">Discovery</span><span className="dx-kicker">{d.kicker}</span><Badge d={d} /></div>
        <h1>{d.name}: {lowerFirst(d.kicker)}</h1>
        <p className="lead">{d.plain}</p>
        <Provenance d={d} />
        <div className="cta-row">
          <a className="btn-cta" href={d.links.evidence}>Open the recorded snapshot ({d.links.evidenceLabel}) →</a>
          <a className="link-pill" href={d.links.live}>Analyze it live now</a>
          <button type="button" className="ghost" onClick={() => doCopy("permanent")} title="Content-addressed: opens only this recording's evidence, and says so if it is gone">{copied === "permanent" ? "Link copied ✓" : "Copy permanent link"}</button>
          <button type="button" className="ghost" onClick={() => doCopy("latest")} title="Follows whichever recording of this pool is committed: the numbers can change">{copied === "latest" ? "Link copied ✓" : "Copy latest link"}</button>
        </div>
        {ref.type === "latest"
          ? <p className="faint small dx-linknote">You opened a <b>latest</b> link: it follows the newest recording of this pool, so its numbers can change. <a href={d.links.permanent}>Permanent link to these exact numbers</a>.</p>
          : <p className="faint small dx-linknote">Permanent link: pool, slot, scenario <code>{d.scenarioHash.slice(0, 8)}</code>, claim and certificate <code>{v.certificateDigest.slice(0, 8)}</code>. It opens only this evidence. <a href={d.links.latest}>Latest link</a> (follows newer recordings).</p>}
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
          <h2 id="dx-cf">{methodsHeading(d.counterfactual)}</h2>
          <p className="faint small">Same snapshot, same sale, same budget of {d.counterfactual.k} withdrawals. Only the method that picks the withdrawing wallets differs. Every method but the exact one is a heuristic: it names a set, but cannot say whether a worse one exists.</p>
          <div className="dx-cf-wrap"><Counterfactual d={d} /></div>
          {d.counterfactual.overstatement !== null && d.counterfactual.disagrees && <p className="small">The largest-LP test, which ranks by aggregate inventory, overstates what is left by <b>{d.counterfactual.overstatement.toFixed(2)}×</b> and gives the opposite answer about the sale.{d.counterfactual.baselines.some((b) => b.recoversExact) && <> Rankings that look at where liquidity sits in price ({d.counterfactual.baselines.filter((b) => b.recoversExact).map((b) => b.name.toLowerCase()).join(", ")}) find the exact answer in this market, as such rankings usually do. What only the exact computation adds is certification: a proof that no {d.counterfactual.k} wallets do worse, a witness, and a certificate that re-derives offline.</>}</p>}
        </section>
      )}

      {d.explanation && (
        <section className="panel dx-block" aria-labelledby="dx-why">
          <h2 id="dx-why">Why the methods disagree</h2>
          <p className="faint small">Computed on the certificate's own bin market with the offline verifier's code, which imports nothing from the engine. "In the band": liquidity in bins where the sale fills within the tolerance.</p>
          <Explanation d={d} />
        </section>
      )}

      {d.kind === "opposite-answer" && <Suspense fallback={null}><RecordedAnatomy pool={d.pool} tabHref={d.links.snapshot.replace("?recorded=1", "?recorded=1&tab=anatomy")} /></Suspense>}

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
          {d.peers.close && (
            <p className="small">Close to the peer median on the {d.peers.compared} displayed measure{d.peers.compared === 1 ? "" : "s"} that could be compared (|z| below 1){d.peers.noComparison.length ? <>; no comparison for {d.peers.noComparison.join(", ").toLowerCase()}</> : null}. These pool-level measures do not show the gap above; the counterfactual does.</p>
          )}
          {!d.peers.close && d.peers.compared === 0 && <p className="small">No measure could be compared: the peers do not vary enough for a robust z.</p>}
        </section>
      )}

      <section className="panel dx-block" aria-labelledby="dx-verify">
        <h2 id="dx-verify">Verification</h2>
        <p className="faint small">The badge covers the underlying execution model only. Each part of the claim has its own status:</p>
        <dl className="dx-status">
          {d.statuses.map((x) => (
            <div key={x.key} className={`st-${x.state}`}><dt>{x.label}</dt><dd><span className="dx-st">{STATE_LABEL[x.state]}</span> {x.value}</dd></div>
          ))}
        </dl>
        <h3 className="small-h">Checks behind the execution model</h3>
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
  const [list, retry] = useDiscoveries();
  return (
    <div className="stack dx-page">
      <div className="crumbs"><a href="#/">TailDrop</a><span aria-hidden>›</span><span className="here">Discoveries</span></div>
      <header>
        <h1>Discoveries</h1>
        <p className="lead">Claims about recorded pools that you can check yourself. Each one names its sale, compares the largest-LP stress test and simpler heuristics with the exact answer, says which read and which build produced it, and links to an Exit Certificate that re-derives offline. Each has a permanent link that opens only that exact evidence, and a latest link that follows newer recordings of the pool.</p>
      </header>
      {list === undefined ? <div className="busy"><span className="spinner" />Loading…</div> : list === "error" ? <LoadFailed retry={retry} what="the discoveries" /> : !list.length ? <p className="faint">No discoveries in this build.</p> : (
        <ul className="dx-index">
          {list.map((d) => (
            <li key={d.id} className="dx-card">
              <div className="dx-hero-head">{d.featured && <span className="dx-tag">Featured</span>}<span className="dx-kicker">{d.kicker}</span><Badge d={d} /></div>
              <p className="dx-claim"><a href={discoveryHref(d)}><b>{d.name}</b></a>: {d.claim}</p>
              <Provenance d={d} short />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
