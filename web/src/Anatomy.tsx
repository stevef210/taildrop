/**
 * Exit Anatomy (src/anatomy.ts): the structure of failure behind Exit Quorum.
 *
 *   - AnatomyTab: the pool page's tab (live or recorded, same scenario as the page);
 *   - AnatomyView: the census, the wallets every failing coalition shares, D(H), the explainer;
 *   - WalletLinksTable: who those wallets are (src/wallet-links.ts): when our reads first see them here,
 *     the other DLMM pools they hold liquidity in now, their account kind and Nexus study entry;
 *   - RecordedAnatomy: the same view for a recording, used on a discovery page;
 *   - ProtectionPanel: the hypothetical "keep existing liquidity in place" option on the Strengthen tab.
 *
 * Wording: counts are fractions of modeled coalitions, never probabilities; protection is hypothetical.
 */
import { createContext, useContext, useEffect, useState } from "react";
import { api, type Anatomy, type AnatomyLevel, type AnatomyWallet, type WalletLinks, type WalletLink } from "./api";
import { linkWallets } from "../../src/wallet-pick";
import { SnapshotStamp } from "./SnapshotStamp";
import { pct, quorumText, short, touchedBefore, usd } from "./format";
import "./anatomy.css";

type Req = Record<string, string | number | undefined>;

const big = (s: string) => BigInt(s).toLocaleString("en-US");
const wallets = (k: number) => `${k} wallet${k === 1 ? "" : "s"}`;

/** "1 in 88 million" for a fraction of modeled coalitions (never a probability) */
function oneIn(level: AnatomyLevel): string | null {
  if (level.failing === null || level.failing === "0") return null;
  const r = Number(BigInt(level.total)) / Number(BigInt(level.failing));
  if (r < 1.5) return "all of them";
  const words: Array<[number, string]> = [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"]];
  for (const [v, w] of words) if (r >= v) return `1 in ${(r / v).toLocaleString("en-US", { maximumSignificantDigits: 3 })} ${w}`;
  return `1 in ${Math.round(r).toLocaleString("en-US")}`;
}

export function Wallet({ w }: { w: AnatomyWallet }) {
  return <a href={`https://solscan.io/account/${w.id}`} target="_blank" rel="noreferrer" className="mono" title={`${w.id} on Solscan`}>{short(w.id, 4)}</a>;
}

/** When each wallet last touched one of its positions, and the read it is measured against (live reads only). */
const Touched = createContext<{ map: Record<string, number>; readAt: string } | null>(null);

function TouchedNote({ id }: { id: string }) {
  const tc = useContext(Touched);
  const t = tc ? touchedBefore(tc.map[id], tc.readAt) : null;
  return t ? <span className="ax-touched faint" title={t.title}> (touched {t.text} before)</span> : null;
}

function WalletList({ xs }: { xs: AnatomyWallet[] }) {
  const tc = useContext(Touched);
  return (
    <ul className="ax-wallets">
      {xs.map((w) => {
        const t = tc ? touchedBefore(tc.map[w.id], tc.readAt) : null;
        return <li key={w.id}><Wallet w={w} />{t && <span className="ax-touched faint" title={t.title}> · touched {t.text} before</span>}</li>;
      })}
    </ul>
  );
}

/* ---------------- fetching (one request per scenario, shared by the tabs) ---------------- */

const cache = new Map<string, Promise<Anatomy>>();
function useAnatomy(key: string | null, load: () => Promise<Anatomy>) {
  const [st, setSt] = useState<{ key: string; r: Anatomy | null; err: string | null }>({ key: "", r: null, err: null });
  useEffect(() => {
    if (!key) return;
    let cancel = false;
    let p = cache.get(key);
    if (!p) { p = load(); cache.set(key, p); p.catch(() => cache.delete(key)); }
    setSt({ key, r: null, err: null });
    p.then((r) => { if (!cancel) setSt({ key, r, err: null }); }).catch((e) => { if (!cancel) setSt({ key, r: null, err: (e as Error).message }); });
    return () => { cancel = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return st.key === key ? st : { key: key ?? "", r: null, err: null };
}

const poolAnatomy = (address: string, q: Req | null, at: string | undefined, nodes?: number) => {
  const key = q ? JSON.stringify({ address, q, at, nodes }) : null;
  return { key, load: () => api.anatomy(address, { ...q!, at, nodes }) };
};

/* ---------------- the view ---------------- */

function CensusTable({ r }: { r: Anatomy }) {
  const levels = r.census?.levels ?? [];
  return (
    <div className="table-card">
      <div className="table-wrap">
        <table className="vtable ax-census">
          <thead><tr>
            <th>Coalition size</th>
            <th className="r">Stop the sale</th>
            <th className="r" title="Every coalition of that size: C(n, k)">Out of</th>
            <th className="r" title="Fraction of modeled coalitions: every set of k wallets counts once. Not a probability.">Fraction of modeled coalitions</th>
            <th className="r" title="Wallets that are in every failing coalition of that size">In every one</th>
          </tr></thead>
          <tbody>
            {levels.map((l) => (
              <tr key={l.k} className={l.k === r.quorum.Q ? "current" : undefined}>
                <td><b>{wallets(l.k)}</b>{l.k === r.quorum.Q && <span className="faint"> · Q</span>}</td>
                <td className="r">
                  {l.status === "exact" ? <b>{big(l.failing!)}</b> : <span className="ax-unresolved" title="The census ran out of its budget: only proven bounds are shown">between {big(l.lower)} and {big(l.upper)}</span>}
                </td>
                <td className="r">{big(l.total)}</td>
                <td className="r">{l.status === "exact" ? (oneIn(l) ?? "none") : "not resolved"}</td>
                <td className="r">{l.common ? (l.common.length ? l.common.length : "none") : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {levels.some((l) => l.status === "unresolved") && (
        <div className="ax-estimates">
          <p className="note"><b>Not resolved within the budget</b> ({r.census!.nodes.toLocaleString("en-US")} search nodes). The bounds above are proven; the count itself is unknown. As a separate, labelled estimate:</p>
          <ul>
            {levels.filter((l) => l.status === "unresolved").map((l) => (
              <li key={l.k}>{wallets(l.k)}: {l.estimate && "value" in l.estimate
                ? <>estimate ≈ {Math.round(l.estimate.value).toLocaleString("en-US")} ± {Math.round(l.estimate.se).toLocaleString("en-US")} (one standard error; Karp–Luby–Madras, {l.estimate.samples.toLocaleString("en-US")} samples, seed {l.estimate.seed}). An estimate, not a count.</>
                : <>no estimate: {l.estimate && "unavailable" in l.estimate ? l.estimate.unavailable : "not computed"}.</>}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Substitution({ r }: { r: Anatomy }) {
  const d = r.substitution;
  if (!d) return null;
  const k = d.k;
  return (
    <div className="ax-sub">
      <h3 className="subhead">How far is the largest-LP stress test from a failure?</h3>
      {d.D === null ? <p>No coalition of {wallets(k)} stops this sale.</p>
        : d.heuristicFails ? <p>The {k} wallets with the most sell-side liquidity already stop this sale: here the usual stress test finds a failing coalition (D = 0).</p>
        : (
          <>
            <p className="ax-big">Replace at least <b>{d.D}</b> of the {k} largest LPs</p>
            <p>The stress test removes the {wallets(k)} with the most sell-side liquidity, and the sale survives that. To reach a coalition of the same size that stops it, at least {d.D} of those {k} must be swapped for other wallets: no swap of {d.D - 1} or fewer does it. This minimum is exact (sorted swaps per failure condition), and the coalition below is one that reaches it.</p>
            <div className="ax-swap">
              <div><span className="faint small">Drop</span><WalletList xs={d.dropped} /></div>
              <div className="ax-arrow" aria-hidden>→</div>
              <div><span className="faint small">Add</span><WalletList xs={d.added} /></div>
            </div>
          </>
        )}
    </div>
  );
}

export function AnatomyView({ r, compact = false }: { r: Anatomy; compact?: boolean }) {
  const Q = r.quorum.Q;
  const lq = r.census?.levels.find((l) => l.k === Q) ?? null;
  const n = r.wallets;
  if (Q === 0) return <p>This sale does not fit even with every LP present, so every coalition, including the empty one, fails. There is nothing to count.</p>;
  if (Q === null) return <p>No set of withdrawals by these {n} wallets stops this sale, so no coalition fails. There is nothing to count.</p>;
  const partial = lq?.participants?.filter((p) => p.share < 1) ?? [];
  const touched = r.lastTouched && Object.keys(r.lastTouched).length ? { map: r.lastTouched, readAt: r.fetchedAt } : null;
  return (
    <Touched.Provider value={touched}>
    <div className="ax">
      <p className="faint small ax-sale">For selling {r.sale.sizeUsd != null ? <>{usd(r.sale.sizeUsd)} (</> : null}{Number(r.sale.q.toPrecision(4)).toLocaleString("en-US")} {r.sale.sold}{r.sale.sizeUsd != null ? ")" : ""} within {pct(r.sale.eps, 0)}. Another size or another read can give different counts and different common wallets.</p>
      <div className="stat-cards ax-cards">
        <div className="stat-card"><div className="stat-label">Exit Quorum</div><div className="stat-value">{quorumText(Q)}</div><div className="faint small">{r.quorum.agrees ? "exact; the engine agrees" : `exact; the floating-point engine says ${quorumText(r.quorum.engineQ)}`}</div></div>
        <div className="stat-card"><div className="stat-label">{Q}-wallet coalitions that stop it</div>
          <div className="stat-value">{lq?.status === "exact" ? big(lq.failing!) : "?"}<span className="ax-of"> of {lq ? big(lq.total) : "—"}</span></div>
          <div className="faint small">{lq?.status === "exact" ? `${oneIn(lq) ?? "none"} of the modeled coalitions` : lq ? `between ${big(lq.lower)} and ${big(lq.upper)}` : ""}</div></div>
        <div className="stat-card"><div className="stat-label">In every failing {Q}-coalition</div><div className="stat-value">{lq?.common ? lq.common.length : "—"}</div><div className="faint small">{lq?.common ? (lq.common.length ? "wallets the failure depends on" : "no wallet is in all of them") : "needs the exact count"}</div></div>
        {r.substitution && <div className="stat-card"><div className="stat-label">Largest-LP stress test</div><div className="stat-value">{r.substitution.D === null ? "—" : r.substitution.heuristicFails ? "finds it" : `swap ${r.substitution.D}`}</div><div className="faint small">{r.substitution.D === null ? "" : r.substitution.heuristicFails ? "its pick already stops the sale" : `of its ${Q} wallets to reach a failure`}</div></div>}
      </div>

      {lq?.status === "exact" && lq.common && lq.common.length > 0 && (
        <>
          <h3 className="subhead">Every failing {Q}-wallet coalition needs these {wallets(lq.common.length)}</h3>
          <p className="sub">{lq.common.length === 1 ? "This wallet is" : "Each of these wallets is"} in all {big(lq.failing!)} coalitions of {Q} that stop the sale: if {lq.common.length === 1 ? "it stays" : "any one of them stays"}, no {Q} withdrawals stop it.</p>
          <WalletList xs={lq.common} />
          {partial.length > 0 && !compact && (
            <p className="note ax-partial">Also often involved: {partial.slice(0, 6).map((p, i) => <span key={p.id}>{i ? ", " : ""}<Wallet w={p} /> in {big(p.count)} of {big(lq.failing!)}<TouchedNote id={p.id} /></span>)}.</p>
          )}
        </>
      )}

      {!compact && <WalletLinksTable r={r} />}

      <h3 className="subhead">Coalitions that stop the sale, by size</h3>
      <p className="sub">Exit Quorum keeps only the smallest size that fails. Below it nothing fails; from it on, this counts every coalition that does.</p>
      <CensusTable r={r} />

      <Substitution r={r} />

      <details className="ax-explain" open={!compact}>
        <summary>How to read this</summary>
        <ul>
          <li><b>A coalition</b> is any set of LP wallets that withdraw everything they can at once. "Stops the sale" means the rest cannot fill it at the required average price.</li>
          <li><b>The counts are fractions of modeled coalitions</b>: every set of the same size counts once. They are not probabilities, and a rare-looking fraction does not mean the failure is unlikely: one coordinated group is enough.</li>
          <li><b>Common wallets</b> are in every failing coalition of that size. Keeping any one of them in place blocks all of those failures (it may not block larger ones).</li>
          <li><b>Not a prediction</b>: nothing here says anyone will withdraw. Wallets are addresses, not identities.</li>
        </ul>
      </details>
      <p className="faint small ax-foot">Exact integer arithmetic on the exported bin model ({r.conditions.total} failure conditions, {n} wallets); not a prediction.{r.census ? ` Census: ${r.census.nodes.toLocaleString("en-US")} search nodes, ${r.census.ms} ms.` : ""}{touched ? " Touched: how long before this read the DLMM program last updated one of the wallet's positions (lastUpdatedAt)." : ""}</p>
    </div>
    </Touched.Provider>
  );
}

/* ---------------- who these wallets are ---------------- */

const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }) + " UTC";
const linkCache = new Map<string, Promise<WalletLinks>>();

/** where this pool's reads first see the wallet, and whether its positions moved since */
function hereText(w: WalletLink): { text: string; title: string } {
  const reads = w.here;
  const title = reads.map((r) => `${when(r.at)} (${r.source}): ${r.present ? (r.positions === null ? "present" : `${r.positions} position${r.positions === 1 ? "" : "s"}${r.limitOrders ? `, ${r.limitOrders} limit order${r.limitOrders === 1 ? "" : "s"}` : ""}${r.bins ? `, bins ${r.bins[0]}…${r.bins[1]}` : ""}`) : "absent"}${r.changed ? ", positions changed" : ""}`).join("\n");
  if (!w.firstSeen) return { text: "not in our reads", title };
  const first = reads.findIndex((r) => r.present);
  const changes = reads.filter((r) => r.present && r.changed).length;
  const base = first === 0 ? `Since our first read, ${when(reads[0].at)}` : `Arrived between ${when(reads[first - 1].at)} and ${when(reads[first].at)}`;
  return { text: `${base}${changes ? `; positions changed in ${changes} later read${changes === 1 ? "" : "s"}` : ""}`, title };
}

/**
 * Who the wallets the exit depends on are: when this pool's kept reads first see them, what else
 * they hold now, whether they are plain wallets, and the Nexus study's view of them.
 */
function WalletLinksTable({ r }: { r: Anatomy }) {
  const ids = linkWallets(r);
  const key = ids.length ? `${r.pool}|${r.fetchedAt}|${ids.join(",")}` : null;
  const [st, setSt] = useState<{ key: string | null; v: WalletLinks | null; err: string | null }>({ key: null, v: null, err: null });
  useEffect(() => {
    if (!key) return;
    let cancel = false;
    let p = linkCache.get(key);
    if (!p) { p = api.walletLinks(r.pool, ids); linkCache.set(key, p); p.catch(() => linkCache.delete(key)); }
    p.then((v) => { if (!cancel) setSt({ key, v, err: null }); }).catch((e) => { if (!cancel) setSt({ key, v: null, err: (e as Error).message }); });
    return () => { cancel = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!key) return null;
  const v = st.key === key ? st.v : null;
  const lq = r.census?.levels.find((l) => l.k === r.quorum.Q);
  const allNeed = !!lq?.common?.length;
  const shared = v ? v.wallets.filter((w) => (w.elsewhere?.pools.length ?? 0) > 0).length : 0;
  return (
    <div className="ax-links">
      <h3 className="subhead">Who {allNeed ? "these wallets are" : r.quorum.Q === 1 ? `the wallets that stop the sale alone are${(lq?.participants?.length ?? 0) > ids.length ? ` (${ids.length} of ${lq!.participants!.length})` : ""}` : `the wallets in the most failing ${r.quorum.Q}-wallet coalitions are`}</h3>
      <p className="sub">{v ? <>{shared} of {v.wallets.length} also hold liquidity in other Meteora pools right now.{" "}</> : null}An address that holds up several exits is one decision away from moving all of them. Whether one party controls an address is not established: it can be a program's vault acting for many depositors.</p>
      {st.key === key && st.err && <p className="note">Could not read these wallets: {st.err}</p>}
      {!v && !(st.key === key && st.err) && <div className="busy"><span className="spinner" />Reading these wallets' other positions…</div>}
      {v && (
        <div className="table-card"><div className="table-wrap">
          <table className="vtable ax-links-table">
            <thead><tr>
              <th>Wallet</th>
              <th title="Plain wallet (system account) or an account owned by a program">Account</th>
              <th title="This pool's kept reads: the committed baselines, the server's own history and the current read">In this pool, by our reads</th>
              <th title="Every other Meteora DLMM pool the address holds a position or limit order in now (how much is not read)">Other Meteora pools now</th>
              <th title={v.nexusStudy ? `Nexus study (${v.nexusStudy.pools ?? "?"} pools, ${v.nexusStudy.at ? when(v.nexusStudy.at) : "one read"}): the pools where this owner, withdrawing alone, removes at least ${pct(v.nexusStudy.minShare ?? 0.01, 0)} of the 5% depth; ${v.nexusStudy.listed.toLocaleString("en-US")} owners listed` : "Nexus study"}>Nexus study</th>
            </tr></thead>
            <tbody>{v.wallets.map((w) => {
              const h = hereText(w);
              const pools = w.elsewhere?.pools ?? [];
              return (
                <tr key={w.id}>
                  <td><Wallet w={{ id: w.id, index: -1 }} /></td>
                  <td>{w.account ? (w.account.kind === "wallet" ? "Wallet" : w.account.kind === "program" ? <span title={w.account.owner && w.account.owner !== "11111111111111111111111111111111" ? `Its account is owned by program ${w.account.owner}` : "A program-derived address (off the ed25519 curve): it has no private key, so only a program can sign for it"}>Program-controlled</span> : "No account") : "—"}</td>
                  <td title={h.title}>{h.text}</td>
                  <td>{!w.elsewhere ? "not read" : pools.length === 0 ? <span className="faint">none</span> : (
                    <span title={pools.map((p) => `${p.name ?? p.pool}: ${p.positions} position${p.positions === 1 ? "" : "s"}${p.limitOrders ? `, ${p.limitOrders} limit order${p.limitOrders === 1 ? "" : "s"}` : ""}`).join("\n")}>
                      <b>{pools.length}</b>{": "}{pools.slice(0, 3).map((p, i) => <span key={p.pool}>{i ? ", " : ""}<a href={`#/pool/${p.pool}`}>{p.name ?? short(p.pool, 4)}</a></span>)}{pools.length > 3 ? `, +${pools.length - 3} more` : ""}
                    </span>
                  )}</td>
                  <td>{w.nexus ? <>Matters in <b>{w.nexus.poolsTouched}</b> pool{w.nexus.poolsTouched === 1 ? "" : "s"}{w.nexus.poolsAbove25 ? <>, ≥ 25% of the depth in <b>{w.nexus.poolsAbove25}</b></> : null}{w.nexus.largest[0] ? <span className="faint"> (most: {w.nexus.largest[0].name} {pct(w.nexus.largest[0].share, 0)})</span> : null}</>
                    : <span className="faint">{v.nexusStudy?.complete ? `under ${pct(v.nexusStudy.minShare ?? 0.01, 0)} of the depth in every pool studied` : "not among the owners it lists"}</span>}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div></div>
      )}
      {v && <p className="faint small">{v.source === "recorded" ? "Recorded: " : ""}other pools and account kinds read from Solana {v.wallets[0]?.elsewhere ? when(v.wallets[0].elsewhere.at) : ""}{v.wallets[0]?.elsewhere ? `, slot ${v.wallets[0].elsewhere.slot.toLocaleString("en-US")}` : ""}. First seen means first seen in the reads this server keeps, not when the wallet first deposited.</p>}
    </div>
  );
}

/* ---------------- the pool tab ---------------- */

export function AnatomyTab({ address, q, at, recorded }: { address: string; q: Req | null; at?: string; recorded: boolean }) {
  const [nodes, setNodes] = useState<number | undefined>(undefined);
  const { key, load } = poolAnatomy(address, q, at, nodes);
  const st = useAnatomy(key, load);
  return (
    <section className="panel">
      <h2>Exit anatomy</h2>
      <p className="sub">Exit Quorum is one number: the fewest LP withdrawals that stop the sale. Behind it is a structure: how many withdrawal coalitions stop the sale, which wallets every one of them needs, and how far the usual stress test is from finding one.</p>
      {st.r?.snapshot && <SnapshotStamp s={st.r.snapshot} page={at ? { fetchedAt: at, slot: st.r.snapshot.slot } : undefined} label="Computed on" note="the same read as the header and every other tab" />}
      {st.err && <div className="error">{st.err}</div>}
      {!st.r && !st.err && <div className="busy"><span className="spinner" />Counting the coalitions that stop this sale…</div>}
      {st.r && <AnatomyView r={st.r} />}
      <details className="ax-budget">
        <summary>Search budget</summary>
        <p className="note">The census is exact until it runs out of budget; then it shows proven bounds instead of a count. Lower the budget to see that state.</p>
        <label className="field">Budget
          <select value={nodes ?? ""} onChange={(e) => setNodes(e.target.value ? Number(e.target.value) : undefined)}>
            <option value="">Default (2,000,000 nodes{recorded ? "" : ", 6 s"})</option>
            <option value="10000">10,000 nodes</option>
            <option value="1000">1,000 nodes</option>
            <option value="300">300 nodes</option>
          </select>
        </label>
      </details>
    </section>
  );
}

/** The anatomy of a recording (no Solana or CoinGecko call), for a discovery page. */
export function RecordedAnatomy({ pool, tabHref }: { pool: string; tabHref: string }) {
  const st = useAnatomy(`recorded:${pool}`, () => api.recordedAnatomy(pool));
  if (st.err) return null;
  return (
    <section className="panel dx-block" aria-labelledby="dx-anatomy">
      <h2 id="dx-anatomy">Exit anatomy: how many coalitions stop it</h2>
      {!st.r ? <div className="busy"><span className="spinner" />Counting…</div> : <AnatomyView r={st.r} compact />}
      <p className="small"><a href={tabHref}>Exit anatomy tab →</a></p>
    </section>
  );
}

/* ---------------- Strengthen: keep existing liquidity in place (hypothetical) ---------------- */

export function ProtectionPanel({ address, q, at, qsym }: { address: string; q: Req | null; at?: string; qsym: string }) {
  const { key, load } = poolAnatomy(address, q, at);
  const st = useAnatomy(key, load);
  const p = st.r?.protection;
  const Q = st.r?.quorum.Q ?? null;
  const touched = st.r?.lastTouched && Object.keys(st.r.lastTouched).length ? { map: st.r.lastTouched, readAt: st.r.fetchedAt } : null;
  return (
    <Touched.Provider value={touched}>
    <section className="panel ax-protect">
      <h2>A different lever: keep existing liquidity in place <span className="tag">hypothetical</span></h2>
      <p className="sub">Instead of adding new liquidity, some of the liquidity already in the pool could be kept from leaving. This is a separate option, not a cheaper version of the one above: it needs the provider's consent, it costs that provider the use of the funds, and whether a given Meteora position can be locked this way is not verified here.</p>
      {st.err && <p className="muted">{st.err}</p>}
      {!st.r && !st.err && <div className="busy"><span className="spinner" />Testing each provider…</div>}
      {st.r && !p && <p>{Q === null ? "No set of withdrawals can stop this sale, so there is nothing to protect." : "The sale does not fit even with every LP present: keeping liquidity in place cannot fix that."}</p>}
      {p && Q !== null && (
        <>
          <h3 className="subhead">If one provider could not withdraw</h3>
          <p className="sub">Exit Quorum with each provider's liquidity kept in place, one at a time. {p.unchanged} of {st.r!.wallets} providers change nothing.</p>
          {p.rows.length > 0 && (
            <div className="table-card"><div className="table-wrap">
              <table className="vtable">
                <thead><tr><th>Provider</th>{touched && <th className="r" title="How long before this read the DLMM program last updated one of this provider's positions (the position account's lastUpdatedAt)">Last touched</th>}<th className="r">Its sell-side liquidity</th><th className="r">Exit Quorum</th><th>With everyone else gone</th></tr></thead>
                <tbody>
                  {p.rows.map((x) => (
                    <tr key={x.id}>
                      <td><Wallet w={x} /></td>
                      {touched && <td className="r small">{(() => { const t = touchedBefore(touched.map[x.id], touched.readAt); return t ? <span title={t.title}>{t.text} before</span> : "—"; })()}</td>}
                      <td className="r">{x.inventoryUsd !== null ? usd(x.inventoryUsd) : `${x.inventoryQuote.toPrecision(4)} ${qsym}`}</td>
                      <td className="r"><b>{quorumText(Q)} → {quorumText(x.quorumAfter)}</b></td>
                      <td className="small">{x.quorumAfter === null && x.aloneAfterOthersLeave
                        ? <>the sale still fills{x.aloneAfterOthersLeave.proceedsUsd !== null ? `, for ${usd(x.aloneAfterOthersLeave.proceedsUsd)}` : ""}{x.aloneAfterOthersLeave.discount !== null ? ` (${pct(x.aloneAfterOthersLeave.discount, 2)} below the reference)` : ""}</>
                        : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div></div>
          )}
          <h3 className="subhead">The fewest providers to keep in place</h3>
          <ul className="ax-min">
            {p.minimal.map((m) => (
              <li key={m.k}>Survive any {m.k} withdrawal{m.k === 1 ? "" : "s"}: {m.status === "optimal"
                ? <><b>{m.protect.length} provider{m.protect.length === 1 ? "" : "s"}</b> ({m.protect.map((w, i) => <span key={w.id}>{i ? ", " : ""}<Wallet w={w} /><TouchedNote id={w.id} /></span>)}{m.inventoryUsd !== null ? `, holding ${usd(m.inventoryUsd)}` : ""}), Exit Quorum {quorumText(Q)} → {quorumText(m.quorumAfter)}</>
                : m.status === "infeasible" ? "no set of providers is enough" : "not resolved within the search budget"}</li>
            ))}
          </ul>
          <p className="faint small">Exact: each set is the smallest (by count of providers) found by constraint generation with the exact worst-coalition check; nothing smaller works. Their liquidity is valued at bin prices, which is not what keeping it in place would cost.</p>
          <ul className="note ax-caveats">{p.caveats.map((c) => <li key={c}>{c}</li>)}</ul>
        </>
      )}
    </section>
    </Touched.Provider>
  );
}
