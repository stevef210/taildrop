/**
 * Discoveries: certificate-backed claims about recorded pools (examples/<dir>/).
 *
 * A TailFact is one sentence that stands out. A Discovery is the same finding packaged so a reader can
 * check it without trusting the site:
 *   - claim: one sentence, with the sale it is about;
 *   - evidence: the numbers behind it;
 *   - counterfactual: what the usual largest-LP stress test says for the same sale and budget, next to the
 *     exact answer (and greedy removal, a third method);
 *   - explanation: the smallest set of facts that says WHY the two differ: which wallets each method
 *     removes, how much sell-side value each set holds and how much of it sits inside the price band;
 *   - provenance: pool, snapshot (time and slots), recording time, engine release and git commit;
 *   - verification: the Exit Certificate's digest and the offline command that re-derives it;
 *   - peers: the pool against similar pools of the latest collector cycle (robust z-scores);
 *   - limitations: what the claim does not say.
 *
 * Every discovery reads one committed recording, so its id (`<dir>/<kind>`) opens the same numbers for
 * as long as the recording is in the repository. Pure: no I/O; the server passes the parsed files.
 */
import { FACT_TYPES, TAILFACTS_VERSION, factInputFromAnalysis, fmtPct, fmtUsd, poolFacts, type AnalysisLike, type ArchitectLike, type FactType, type PoolTab } from "./tailfacts.js";
import { capacityWithout, fillDepth, priceOrder, type PlainMarket } from "./verify/independent.js";

export const DISCOVERY_FORMAT = "taildrop-discovery/1";

export type DiscoveryKind = "opposite-answer" | FactType;

export interface DiscoveryMember {
  id: string;
  /** the wallet's sell-side liquidity at bin prices, USD (what the largest-LP test sorts by) */
  valueUsd: number;
  /** share of that liquidity in bins priced at or above τ, where the sale fills at an acceptable price */
  inBand: number;
  /** depth lost if this wallet alone withdrew, USD */
  aloneUsd: number;
}

export interface Discovery {
  format: typeof DISCOVERY_FORMAT;
  /** `<recording dir>/<kind>`: stable for as long as the recording is committed */
  id: string;
  recording: string;
  kind: DiscoveryKind;
  kicker: string;
  /** one sentence, with the numbers that decide it */
  claim: string;
  /** a plain-language line for a first-time reader */
  plain: string;
  /** how the numbers were obtained */
  detail: string;
  pool: string;
  name: string;
  scenario: { sizeUsd: number; eps: number; basis: string; reference: string; sold: string; quote: string; side: string };
  evidence: Array<{ label: string; value: string }>;
  counterfactual: null | {
    k: number;
    exact: { quorum: number | null; depthUsd: number | null; fails: boolean };
    conventional: { method: string; quorum: number | null; kMax: number; depthUsd: number | null; fails: boolean };
    greedy: { quorum: number | null; agrees: boolean | null; maxDepthGap: number | null };
    /** conventional depth ÷ exact depth after k exits */
    overstatement: number | null;
    disagrees: boolean;
  };
  explanation: null | {
    k: number;
    shared: number;
    exactOnly: DiscoveryMember[];
    conventionalOnly: DiscoveryMember[];
    /** the facts, as sentences, in the order they explain the gap */
    facts: string[];
  };
  reinforcement: null | { k: number; costUsd: number | null; quorumAfter: number | null; bins: number; proven: boolean | null };
  peers: null | PeerContext;
  provenance: {
    source: "recorded";
    fetchedAt: string; slot: number; slots: Record<string, number> | null; recordedAt: string;
    release: string; gitCommit: string; certificateFormat: string; tailfacts: number; discovery: typeof DISCOVERY_FORMAT;
  };
  verification: {
    level: "SDK-verified" | "Model exact" | "Bound";
    certificateDigest: string; certificateUrl: string; command: string;
    modelExact: boolean | null; sdkVerified: boolean | null; quotesChecked: number | null; quoteDisagreements: number | null; decisiveConfirmed: boolean | null;
    attributedFraction: number | null;
  };
  limitations: string[];
  links: { snapshot: string; evidence: string; evidenceLabel: string; live: string };
  /** ranking: disagreement first, then verification, then magnitude and peer surprise (higher first) */
  rank: number;
  featured: boolean;
}

export interface PeerContext {
  /** the collector cycle the peers come from */
  cycle: string;
  group: string;
  n: number;
  metrics: Array<{ key: string; label: string; value: number; median: number; z: number | null; text: string }>;
}

/** Files of one recording (examples/<dir>/), parsed. */
export interface RecordingFiles {
  dir: string;
  manifest: {
    pool: string; name: string; scenario: { sizeUsd: number; eps: number; ref?: string; basis?: string };
    read: { fetchedAt: string; slot: number }; recordedAt: string;
    build: { release: string; gitCommit: string; certificateVersion: string };
    certificateDigest: string; quorum: number | null;
  };
  pool: AnalysisLike & {
    side?: string;
    greedyDepth?: number[];
    greedyCheck?: { quorum: number | null; agrees: boolean | null; worstGapAtK: number } | null;
    slots?: Record<string, number>;
    controllers: { count: number; hhi?: number; top?: Array<{ share: number }> };
    status?: AnalysisLike["status"] & { quotesChecked?: number; quoteDisagreements?: number };
  };
  architect?: ArchitectLike | null;
  certificate?: { digest?: string; claim: { tau: number; witness?: Array<{ index: number; id: string }> }; market: PlainMarket; tokens: { sold: { usd: number }; quote: { usd: number } } } | null;
}

/** A row of reports/panel-latest.json, as far as peers need it. */
export interface PeerPanel { cycle: string; sizeUsd: number; eps: number; pools: Array<{ pool: string; name: string; reserveUsd: number | null; depthUsd?: number; worst1Usd?: number | null; q?: number | null; error?: string }> }

/* ---------------- robust statistics ---------------- */

export function median(xs: number[]): number {
  const v = [...xs].sort((a, b) => a - b);
  const n = v.length;
  if (!n) return NaN;
  return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
}

/** Median absolute deviation (unscaled). */
export function mad(xs: number[]): number {
  const m = median(xs);
  return median(xs.map((x) => Math.abs(x - m)));
}

/**
 * Robust z-score of x against a peer sample: (x − median) / (1.4826 · MAD). 1.4826 makes the MAD a
 * consistent estimate of the standard deviation for normal data. null when the peers do not vary (MAD = 0)
 * or there are fewer than `minN` of them.
 */
export function robustZ(x: number, peers: number[], minN = 8): number | null {
  const v = peers.filter(Number.isFinite);
  if (v.length < minN || !Number.isFinite(x)) return null;
  const s = 1.4826 * mad(v);
  if (!(s > 0)) return null;
  return (x - median(v)) / s;
}

const quoteOf = (name: string) => name.split("/")[1]?.trim() ?? "";

/**
 * The pool against similar pools of one collector cycle (same sale and tolerance). Peers: reserve within a
 * factor of 2 and the same quote token; when that leaves fewer than 8, reserve alone.
 */
export function peerContext(
  self: { pool: string; name: string; reserveUsd: number | null; depthUsd: number | null; worst1Usd: number | null; q: number | null },
  panel: PeerPanel, scen: { sizeUsd: number; eps: number },
): PeerContext | null {
  if (Math.abs(panel.sizeUsd - scen.sizeUsd) > 1e-6 * scen.sizeUsd || Math.abs(panel.eps - scen.eps) > 1e-9) return null;
  const R = self.reserveUsd;
  if (!(R && R > 0)) return null;
  const ok = panel.pools.filter((p) => !p.error && p.pool !== self.pool && p.reserveUsd && p.reserveUsd >= R / 2 && p.reserveUsd <= R * 2 && Number.isFinite(p.depthUsd));
  const quote = quoteOf(self.name);
  const sameQuote = ok.filter((p) => quoteOf(p.name) === quote);
  const [peers, group] = sameQuote.length >= 8
    ? [sameQuote, `${sameQuote.length} ${quote}-quoted pools with reserve ${fmtUsd(R / 2)}–${fmtUsd(R * 2)}`]
    : [ok, `${ok.length} pools with reserve ${fmtUsd(R / 2)}–${fmtUsd(R * 2)}`];
  if (peers.length < 8) return null;
  const metrics: PeerContext["metrics"] = [];
  const add = (key: string, label: string, x: number | null, vals: number[], fmt: (v: number) => string) => {
    if (x === null || !Number.isFinite(x)) return;
    const m = median(vals), z = robustZ(x, vals);
    metrics.push({ key, label, value: x, median: m, z, text: `${fmt(x)} vs peer median ${fmt(m)}${z === null ? "" : ` (robust z ${z >= 0 ? "+" : "−"}${Math.abs(z).toFixed(1)})`}` });
  };
  const ret = (p: { depthUsd?: number | null; worst1Usd?: number | null }) => (p.depthUsd && p.depthUsd > 0 && p.worst1Usd !== null && p.worst1Usd !== undefined ? p.worst1Usd / p.depthUsd : null);
  const fin = (xs: Array<number | null>) => xs.filter((x): x is number => x !== null && Number.isFinite(x));
  // Q: ∞ has no rank on this scale, so only finite peers count
  add("q", "Exit Quorum", self.q, fin(peers.map((p) => (typeof p.q === "number" ? p.q : null))), (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1)));
  add("retained", "Depth left after the worst single exit", ret(self), fin(peers.map(ret)), (v) => fmtPct(v));
  add("depthShare", "Sellable now ÷ reserve", self.depthUsd !== null ? self.depthUsd / R : null, fin(peers.map((p) => (p.depthUsd! / p.reserveUsd!))), (v) => fmtPct(v));
  return { cycle: panel.cycle, group, n: peers.length, metrics };
}

/* ---------------- explanation: which wallets, and why ---------------- */

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/**
 * The minimum explanatory facts for "the largest-LP test and the exact worst case disagree after k exits":
 * the wallets only one of the two removes, their sell-side value and how much of it sits in bins priced at
 * or above τ. Computed on the certificate's own bin market with the independent checker's code.
 */
export function explainDisagreement(cert: NonNullable<RecordingFiles["certificate"]>, k: number, exactIdx: number[], sym: { sold: string; eps: number }) {
  const m = cert.market, tau = cert.claim.tau, order = priceOrder(m.prices);
  const soldUsd = cert.tokens.sold.usd, quoteUsd = cert.tokens.quote.usd;
  const value = m.controllers.map((c) => sum(c.caps.map((x, s) => x * m.prices[c.bins[s]])));
  const inBand = m.controllers.map((c, i) => (value[i] > 0 ? sum(c.caps.map((x, s) => (m.prices[c.bins[s]] >= tau * (1 - 1e-12) ? x * m.prices[c.bins[s]] : 0))) / value[i] : 0));
  const conventional = value.map((v, i) => [i, v] as const).sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, k).map(([i]) => i);
  const R0 = fillDepth(capacityWithout(m, []), m.prices, tau, order);
  const member = (i: number): DiscoveryMember => ({
    id: m.controllers[i].id,
    valueUsd: value[i] * quoteUsd,
    inBand: inBand[i],
    aloneUsd: (R0 - fillDepth(capacityWithout(m, [i]), m.prices, tau, order)) * soldUsd,
  });
  const E = new Set(exactIdx), C = new Set(conventional);
  const exactOnly = exactIdx.filter((i) => !C.has(i)).map(member).sort((a, b) => b.aloneUsd - a.aloneUsd);
  const conventionalOnly = conventional.filter((i) => !E.has(i)).map(member).sort((a, b) => b.valueUsd - a.valueUsd);
  const shared = exactIdx.length - exactOnly.length;
  const exactDepth = fillDepth(capacityWithout(m, exactIdx), m.prices, tau, order) * soldUsd;
  const convDepth = fillDepth(capacityWithout(m, conventional), m.prices, tau, order) * soldUsd;
  const facts: string[] = [];
  if (exactOnly.length) {
    const ev = sum(exactOnly.map((x) => x.valueUsd)), cv = sum(conventionalOnly.map((x) => x.valueUsd));
    const eBand = ev > 0 ? sum(exactOnly.map((x) => x.valueUsd * x.inBand)) / ev : 0;
    const cBand = cv > 0 ? sum(conventionalOnly.map((x) => x.valueUsd * x.inBand)) / cv : 0;
    facts.push(`${shared} of the exact worst ${k} wallets are also among the ${k} largest; the other ${exactOnly.length} are not.`);
    facts.push(`Those ${exactOnly.length} hold ${fmtUsd(ev)} of sell-side liquidity, ${fmtPct(eBand)} of it priced within the ${fmtPct(sym.eps)} band; the ${conventionalOnly.length} larger wallets the stress test removes instead hold ${fmtUsd(cv)}, ${fmtPct(cBand)} within the band.`);
    const range = (xs: number[]) => { const lo = Math.min(...xs), hi = Math.max(...xs); return Math.abs(hi - lo) < 0.5 ? fmtUsd(lo) : `${fmtUsd(lo)}–${fmtUsd(hi)}`; };
    const eAlone = exactOnly.map((x) => x.aloneUsd), cAlone = conventionalOnly.map((x) => x.aloneUsd);
    if (cAlone.length) facts.push(`Withdrawing alone, each of the ${exactOnly.length} wallets only the exact answer picks removes ${range(eAlone)} of sellable depth; each of the ${conventionalOnly.length} only the stress test picks removes ${range(cAlone)}.`);
    facts.push(`Removing the exact set leaves ${fmtUsd(exactDepth)} of ${sym.sold} sellable within ${fmtPct(sym.eps)}; removing the ${k} largest leaves ${fmtUsd(convDepth)}.`);
  } else {
    facts.push(`The exact worst ${k} wallets are the ${k} largest: both methods remove the same set here.`);
  }
  return { k, shared, exactOnly, conventionalOnly, facts, exactDepthUsd: exactDepth, conventionalDepthUsd: convDepth };
}

/* ---------------- building the discoveries of one recording ---------------- */

const TAB_LABEL: Record<PoolTab, string> = {
  overview: "Overview", sensitivity: "Sensitivity", holders: "Who holds the exit", strengthen: "Strengthen", changes: "What changed", market: "Market & venues", verification: "Verification",
};

const STANDARD_LIMITS = [
  "One recorded read: the pool has changed since. Open it live to see today's answer.",
  "Exact for the static bin model of this one Meteora DLMM pool; no liquidity re-entry or arbitrage during the sale.",
  "Wallets are addresses, not identities: one entity with several wallets counts several times.",
  "A structural property, not a forecast: nothing here says anyone will withdraw.",
];

const qWord = (q: number | null) => (q === null ? "∞" : String(q));

export function recordingDiscoveries(rec: RecordingFiles, panel?: PeerPanel | null): Discovery[] {
  const { manifest: man, pool: a } = rec;
  const soldUsd = a.market.soldUsd;
  const size = a.params.size;
  if (!soldUsd || size === null) return [];
  const usd = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : x * soldUsd);
  const sizeUsd = man.scenario.sizeUsd, eps = man.scenario.eps;
  const sold = a.tokens.sold.symbol ?? "token", quote = a.tokens.quote.symbol ?? "quote";
  const Q = a.quorum;
  const recordedHash = (tab: PoolTab) => `#/pool/${man.pool}?recorded=1${tab === "overview" ? "" : `&tab=${tab}`}`;
  const live = `#/pool/${man.pool}?sizeUsd=${sizeUsd}&eps=${eps}`;
  const st = a.status ?? {};
  const level: Discovery["verification"]["level"] = st.modelExact === false || a.coverage.attributedFraction < 0.95 ? "Bound" : st.sdkVerified ? "SDK-verified" : "Model exact";

  // the counterfactual at k = Q (the budget where the exact answer flips)
  let counterfactual: Discovery["counterfactual"] = null;
  const kMax = a.naiveDepth.length - 1;
  const firstBelow = (curve: number[]) => { const i = curve.findIndex((x) => x < size * (1 - 1e-9)); return i < 0 ? null : i; };
  if (Q !== null && Q >= 1 && Q < a.worstDepth.length) {
    const conv = Q <= kMax ? a.naiveDepth[Q] : null;
    const convQ = firstBelow(a.naiveDepth);
    const g = a.greedyCheck ?? null;
    counterfactual = {
      k: Q,
      exact: { quorum: Q, depthUsd: usd(a.worstDepth[Q]), fails: a.worstDepth[Q] < size },
      conventional: { method: "remove the largest LPs by sell-side liquidity", quorum: convQ, kMax, depthUsd: usd(conv), fails: conv !== null && conv < size },
      greedy: { quorum: g?.quorum ?? null, agrees: g?.agrees ?? null, maxDepthGap: g ? g.worstGapAtK : null },
      overstatement: conv !== null && a.worstDepth[Q] > 0 ? conv / a.worstDepth[Q] : null,
      disagrees: conv !== null && conv >= size,
    };
  }

  let explanation: Discovery["explanation"] = null;
  const cert = rec.certificate;
  if (cert && counterfactual && cert.claim.witness?.length === counterfactual.k) {
    const e = explainDisagreement(cert, counterfactual.k, cert.claim.witness.map((w) => w.index), { sold, eps });
    explanation = { k: e.k, shared: e.shared, exactOnly: e.exactOnly, conventionalOnly: e.conventionalOnly, facts: e.facts };
  }

  // the Strengthen answer for k = Q, from the recorded architect response
  let reinforcement: Discovery["reinforcement"] = null;
  const ar = rec.architect;
  if (ar && Q !== null) {
    const t = ar.targets?.find((x) => x.k === Q);
    if (t && t.status === "optimal") reinforcement = { k: t.k, costUsd: t.quote !== null && ar.quoteUsd ? t.quote * ar.quoteUsd : null, quorumAfter: t.quorumAfter, bins: t.allocation.length, proven: t.optimality ? t.optimality.proven : null };
  }

  const peers = panel ? peerContext({ pool: man.pool, name: a.market.coingecko?.name ?? `${sold} / ${quote}`, reserveUsd: a.market.coingecko?.reserveUsd ?? null, depthUsd: usd(a.baselineDepth), worst1Usd: usd(a.worstDepth[1] ?? null), q: Q }, panel, { sizeUsd, eps }) : null;

  const name = a.market.coingecko?.name ?? `${sold} / ${quote}`;
  const top1 = a.controllers.top?.[0]?.share;
  const baseEvidence: Discovery["evidence"] = [
    { label: "Exit Quorum", value: qWord(Q) },
    { label: "Sellable now", value: fmtUsd(usd(a.baselineDepth)) },
    { label: "CoinGecko reserve", value: fmtUsd(a.market.coingecko?.reserveUsd ?? null) },
    { label: "LP wallets", value: String(a.controllers.count) },
    ...(a.controllers.hhi !== undefined ? [{ label: "HHI", value: Math.round(a.controllers.hhi).toLocaleString("en-US") }] : []),
    ...(top1 !== undefined ? [{ label: "Largest wallet's share", value: fmtPct(top1) }] : []),
  ];
  const provenance: Discovery["provenance"] = {
    source: "recorded", fetchedAt: man.read.fetchedAt, slot: man.read.slot, slots: a.slots ?? null, recordedAt: man.recordedAt,
    release: man.build.release, gitCommit: man.build.gitCommit, certificateFormat: man.build.certificateVersion, tailfacts: TAILFACTS_VERSION, discovery: DISCOVERY_FORMAT,
  };
  const verification: Discovery["verification"] = {
    level, certificateDigest: man.certificateDigest, certificateUrl: `/api/recorded/certificate/${man.pool}`,
    command: `npx tsx scripts/verify-certificate.ts examples/${rec.dir}/certificate.json`,
    modelExact: st.modelExact ?? null, sdkVerified: st.sdkVerified ?? null,
    quotesChecked: (st as { quotesChecked?: number }).quotesChecked ?? null, quoteDisagreements: (st as { quoteDisagreements?: number }).quoteDisagreements ?? null,
    decisiveConfirmed: st.decisiveConfirmed ?? null, attributedFraction: a.coverage.attributedFraction,
  };
  const scenario: Discovery["scenario"] = { sizeUsd, eps, basis: man.scenario.basis ?? "all-in", reference: man.scenario.ref ?? "pool", sold, quote, side: a.side ?? "" };
  const verifRank = level === "SDK-verified" ? 2 : level === "Model exact" ? 1 : 0;
  const zMax = peers ? Math.max(0, ...peers.metrics.map((m) => Math.abs(m.z ?? 0))) : 0;
  const make = (kind: DiscoveryKind, kicker: string, claim: string, plain: string, detail: string, tab: PoolTab, evidence: Discovery["evidence"], magnitudeUsd: number | null, extra: string[] = []): Discovery => ({
    format: DISCOVERY_FORMAT, id: `${rec.dir}/${kind}`, recording: rec.dir, kind, kicker, claim, plain, detail,
    pool: man.pool, name, scenario, evidence,
    counterfactual, explanation: kind === "opposite-answer" ? explanation : null, reinforcement, peers, provenance, verification,
    limitations: [...extra, ...STANDARD_LIMITS],
    links: { snapshot: recordedHash("overview"), evidence: recordedHash(tab), evidenceLabel: TAB_LABEL[tab], live },
    rank: (kind === "opposite-answer" ? 1000 : 0) + verifRank * 100 + Math.min(50, Math.log10(1 + (magnitudeUsd ?? 0)) * 10) + Math.min(30, zMax * 5),
    featured: false,
  });

  const out: Discovery[] = [];
  if (counterfactual?.disagrees) {
    const c = counterfactual;
    const convText = c.conventional.quorum === null ? `finds no break within ${c.conventional.kMax} withdrawals` : `needs ${c.conventional.quorum} withdrawals to break it`;
    out.push(make(
      "opposite-answer", "The usual stress test gives the opposite answer",
      `Selling ${fmtUsd(sizeUsd)} of ${sold} within ${fmtPct(eps)}: removing the ${c.k} largest LPs leaves ${fmtUsd(c.conventional.depthUsd)} sellable, so the sale looks safe; the exact worst ${c.k} leave ${fmtUsd(c.exact.depthUsd)}, and it fails.`,
      `The usual test says this sale survives ${c.k} LP withdrawals. It doesn't: the right ${c.k} wallets, not the biggest ones, stop it.`,
      `The largest-LP stress test removes the LPs with the most sell-side liquidity, one at a time. The exact worst case is solved over every set of ${c.k} wallets (LP duality), and the Exit Certificate's witness lists one such set; the offline verifier re-derives it.`,
      "overview",
      [
        { label: `Largest-LP test after ${c.k} exits`, value: fmtUsd(c.conventional.depthUsd) },
        { label: `Exact worst ${c.k} exits`, value: fmtUsd(c.exact.depthUsd) },
        { label: "Overstatement", value: c.overstatement === null ? "–" : `${c.overstatement.toFixed(2)}×` },
        { label: "Largest-LP test's quorum", value: c.conventional.quorum === null ? `> ${c.conventional.kMax}` : String(c.conventional.quorum) },
        ...baseEvidence,
      ],
      c.conventional.depthUsd !== null && c.exact.depthUsd !== null ? c.conventional.depthUsd - c.exact.depthUsd : null,
      ["Concentration does not explain it: the wallets that matter are not the largest ones. The explanation below lists them."],
    ));
  }

  // every TailFact of the recorded read becomes a discovery with the same provenance and verification
  const input = factInputFromAnalysis(a, { architect: ar ?? null, link: { recorded: true }, sizeUsd });
  if (input) {
    for (const f of poolFacts(input)) {
      if (counterfactual?.disagrees && (f.type === "benchmark-decision" || f.type === "hidden-dependency")) continue; // the same claim as above
      const info = FACT_TYPES[f.type];
      const plain = PLAIN[f.type]?.(f.values) ?? f.headline;
      out.push(make(f.type, info.kicker, f.headline, plain, f.detail, info.tab, [...f.numbers.map((x) => ({ label: x.label, value: x.value })), ...baseEvidence.filter((b) => !f.numbers.some((x) => x.label === b.label))], f.magnitudeUsd));
    }
  }
  return out.sort((x, y) => y.rank - x.rank || (x.id < y.id ? -1 : 1));
}

/** a first-time reader's version of each fact type, where the headline is technical */
const PLAIN: Partial<Record<FactType, (v: Record<string, number | string | null>) => string>> = {
  "reserve-gap": () => "The reported reserve is far larger than what you can actually sell without moving the price much.",
  "single-withdrawal": () => "One liquidity provider leaving is enough to make this sale impossible at an acceptable price.",
  "withdrawal-tolerance": () => "Many liquidity providers would have to leave before this sale stops working.",
  "cheap-fix": () => "A small amount of locked liquidity would make this sale survive the withdrawals that break it today.",
  "expensive-fix": () => "Making this sale survive withdrawals would take a lot of locked liquidity.",
  "fragile-threshold": () => "This answer sits close to a threshold: a slightly different sale size or price tolerance changes it.",
  "peer-outlier": () => "Compared with pools of similar size, this one behaves very differently.",
};

/** All discoveries across recordings, best first; the first is featured. */
export function allDiscoveries(recs: RecordingFiles[], panel?: PeerPanel | null): Discovery[] {
  const all = recs.flatMap((r) => { try { return recordingDiscoveries(r, panel); } catch { return []; } });
  all.sort((x, y) => y.rank - x.rank || (x.id < y.id ? -1 : 1));
  if (all.length) all[0] = { ...all[0], featured: true };
  return all;
}
