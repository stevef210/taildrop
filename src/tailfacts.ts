/**
 * TailFacts: deterministic facts about a pool's liquidity structure (no LLM, no randomness, no clock).
 *
 * Each rule reads numbers the analysis already computed (src/analysis.ts, src/service.ts summarize(),
 * reports/panel-latest.json, the Strengthen result) and either produces one fact with its supporting
 * numbers and an evidence link, or nothing. Ranking: surprise (percentile within a reference
 * population), magnitude, confidence, relevance to the chosen sale and, in feeds, novelty.
 * Design, thresholds and their reasons: docs/TAILFACTS.md.
 *
 * This file has no imports so the web app can use it unchanged (web/src/TailFacts.tsx).
 */

export const TAILFACTS_VERSION = 1;

/**
 * Historical facts (types 7–10) read a pool's past states. The collector panel feeds the
 * pre-registered test T1, which has not run, so these rules are coded and tested on synthetic
 * series only and stay off until T1 is done. Nothing in the app turns this on.
 */
export const HISTORICAL_FACTS_ENABLED = false;

/* ---------------- types ---------------- */

export type FactType =
  | "reserve-gap" | "hidden-dependency" | "concentration-paradox" | "single-withdrawal" | "withdrawal-tolerance"
  | "shared-lifeline" | "cheap-fix" | "expensive-fix" | "expiry-cliff" | "benchmark-decision" | "fragile-threshold" | "peer-outlier"
  | "value-depth-divergence"
  | "silent-collapse" | "invisible-improvement" | "fleeting-depth" | "persistent-quorum";

export type PoolTab = "overview" | "sensitivity" | "holders" | "strengthen" | "changes" | "market" | "verification";

/** verified: model exact and the SDK re-checked the quotes; model: the bin model only; reduced: attribution or a check is incomplete */
export type Confidence = "verified" | "model" | "reduced";

export interface FactTypeInfo {
  /** number in the original 20-type proposal (docs/TAILFACTS.md) */
  n: number;
  /** short neutral label shown above the fact */
  kicker: string;
  /** the proposal's name for it */
  proposal: string;
  /** surprise used when no reference population is available */
  prior: number;
  tab: PoolTab;
  /** needs other pools to be stated at all */
  cohortNative?: boolean;
  historical?: boolean;
}

export const FACT_TYPES: Record<FactType, FactTypeInfo> = {
  "reserve-gap": { n: 1, kicker: "Reserve vs executable depth", proposal: "Liquidity illusion", prior: 0.5, tab: "overview" },
  "hidden-dependency": { n: 2, kicker: "Largest LP is not the worst exit", proposal: "Hidden dependency", prior: 0.5, tab: "overview" },
  "concentration-paradox": { n: 3, kicker: "Concentrated, still deeper", proposal: "Concentration paradox", prior: 0.6, tab: "overview", cohortNative: true },
  "single-withdrawal": { n: 5, kicker: "One withdrawal stops the sale", proposal: "Single point of failure", prior: 0.4, tab: "holders" },
  "withdrawal-tolerance": { n: 6, kicker: "Withdrawal tolerance", proposal: "Liquidity fortress", prior: 0.5, tab: "overview" },
  "shared-lifeline": { n: 11, kicker: "Same wallet, several pools", proposal: "Shared lifeline", prior: 0.7, tab: "holders", cohortNative: true },
  "cheap-fix": { n: 13, kicker: "Small reinforcement", proposal: "Cheap fix", prior: 0.5, tab: "strengthen" },
  "expensive-fix": { n: 14, kicker: "Costly reinforcement", proposal: "Expensive fix", prior: 0.5, tab: "strengthen" },
  "expiry-cliff": { n: 15, kicker: "Lock expiry", proposal: "Expiry cliff", prior: 0.6, tab: "strengthen" },
  "benchmark-decision": { n: 16, kicker: "Largest-LP test, different answer", proposal: "Misleading benchmark", prior: 0.5, tab: "overview" },
  "fragile-threshold": { n: 18, kicker: "Near a threshold", proposal: "Fragile threshold", prior: 0.5, tab: "sensitivity" },
  "peer-outlier": { n: 20, kicker: "Outlier among similar reserves", proposal: "Outlier vs comparable markets", prior: 0.6, tab: "overview", cohortNative: true },
  "value-depth-divergence": { n: 21, kicker: "Value and depth diverge", proposal: "Reported value vs executable depth (What-changed tab)", prior: 0.6, tab: "changes" },
  "silent-collapse": { n: 7, kicker: "Depth fell, reserve flat", proposal: "Silent collapse", prior: 0.6, tab: "changes", historical: true },
  "invisible-improvement": { n: 8, kicker: "Depth rose, reserve flat", proposal: "Invisible improvement", prior: 0.6, tab: "changes", historical: true },
  "fleeting-depth": { n: 9, kicker: "Depth moves, reserve steady", proposal: "Fleeting market", prior: 0.6, tab: "changes", historical: true },
  "persistent-quorum": { n: 10, kicker: "Held across every read", proposal: "Survivor", prior: 0.5, tab: "changes", historical: true },
};

/** One pool, one scenario (sale size in USD and tolerance), in USD. Adapters below build it. */
export interface PoolFactInput {
  pool: string;
  /** "SPCX / ANT" */
  name: string;
  /** the token being sold; defaults to the first half of name */
  sold?: string;
  source: "live" | "scan" | "panel" | "recorded";
  /** ISO time of the chain read (or the collector cycle) */
  at: string | null;
  sizeUsd: number;
  eps: number;
  /** CoinGecko reserve (both tokens, every price) */
  reserveUsd: number | null;
  /** executable depth R_0 within eps, USD */
  depthUsd: number | null;
  /** exact worst-case depth R_k after the worst k withdrawals, USD (index k; [0] = depthUsd) */
  worstUsd: Array<number | null> | null;
  /** depth after removing the k LPs with the most sell-side liquidity (index k), USD */
  naiveUsd?: Array<number | null> | null;
  /** Exit Quorum; null = no set of withdrawals stops the sale; undefined = not computed */
  quorum: number | null | undefined;
  /** Q's range across the four attribution scenarios; null bounds mean ∞ */
  quorumRange?: { low: number | null; high: number | null } | null;
  /** the largest-LP test's quorum; null = no break within largestLpKMax; undefined = derive from naiveUsd */
  largestLpQ?: number | null;
  largestLpKMax?: number;
  controllers?: number;
  /** the controller in the worst single withdrawal */
  worst1Member?: string | null;
  robustness?: {
    holdsFromUsd: number | null; holdsToUsd: number | null; margin: number | null;
    qEpsDown: number | null; qEpsUp: number | null; epsDown: number; epsUp: number;
    numericallyStable?: boolean | null;
  } | null;
  locks?: {
    nowSec: number; nowQuorum: number | null; nowWorst1Usd: number | null;
    events: Array<{ atSec: number; approximate: boolean; positionsReleased: number; quorum: number | null; worst1Usd: number | null }>;
  } | null;
  /**
   * The Strengthen step for k = Q (the first budget that needs reinforcement), from /api/architect `targets`;
   * older responses without `targets` fall back to the frontier step k = max(1, min(5, Q)).
   * `candidates`: the number of permitted bins; `proven`: the LP's dual bound proves the minimum within them
   * (null when the response has no optimality certificate).
   */
  /**
   * Two snapshots of this pool from the server's own history (the What-changed tab's /api/changes), never the
   * collector panel. dDepth = R_k after / before − 1 in sold-token units (price-free); dValue = CoinGecko's
   * reported reserve (USD at each time's price) or, for older snapshots, the on-chain pool value in quote units.
   */
  change?: {
    fromAt: string | null; minutes: number; k: number;
    dDepth: number | null; dValue: number | null; valueBasis: "reported" | "onchain";
    dPrice?: number | null; quorumBefore?: number | null; quorumAfter?: number | null;
  } | null;
  strengthen?: {
    k: number; status: string; costUsd: number | null; quorumBefore: number | null; quorumAfter: number | null; bins: number;
    candidates?: number | null; proven?: boolean | null;
  } | null;
  quality: Confidence;
  qualityNote?: string;
  /** extra pool-page link parameters, so the evidence link reopens the same scenario */
  link?: { sell?: string; ref?: "market"; basis?: "impact"; recorded?: boolean };
}

export interface FactScore {
  /** share of the reference population this pool is more extreme than, or the type's prior */
  surprise: number;
  magnitude: number;
  confidence: number;
  relevance: number;
  novelty: number;
  /** (surprise + magnitude) / 2 × confidence × relevance */
  base: number;
  /** 100 × base × novelty */
  total: number;
  surpriseBasis: "reference" | "prior";
  referenceSize: number;
}

export interface TailFact {
  id: string;
  type: FactType;
  n: number;
  kicker: string;
  pool: string;
  name: string;
  /** one sentence with the key numbers; used for sharing */
  headline: string;
  /** how the numbers were obtained and what they do not say */
  detail: string;
  /** supporting numbers as shown */
  numbers: Array<{ label: string; value: string }>;
  /** raw values behind the text, for tests and the API */
  values: Record<string, number | string | null>;
  magnitudeUsd: number | null;
  magnitudePct: number | null;
  confidence: Confidence;
  score: FactScore;
  evidence: { tab: PoolTab; hash: string; label: string };
  scenario: { sizeUsd: number; eps: number; at: string | null; source: PoolFactInput["source"] };
  /** other pools the fact names */
  peers?: Array<{ pool: string; name: string }>;
}

/* ---------------- formatting (mirrors web/src/format.ts, so the fact and the page print the same) ---------------- */

export function fmtUsd(x: number | null | undefined): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return "—";
  const a = Math.abs(x);
  const s = x < 0 ? "−" : "";
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `${s}$${(a / 1e3).toFixed(1)}K`;
  if (a >= 1) return `${s}$${Math.round(a).toLocaleString("en-US")}`;
  if (a < 0.005) return "$0";
  return `${s}$${a.toFixed(2)}`;
}

/** 0.77 → "77%", 0.0095 → "0.95%", 0.05 → "5%", 0.025 → "2.5%" */
export function fmtPct(x: number | null | undefined): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return "—";
  const p = x * 100, a = Math.abs(p);
  if (a > 0 && a < 0.01) return `${p < 0 ? "−" : ""}<0.01%`;
  const d = a >= 10 || Number.isInteger(Math.round(a * 100) / 100) ? 0 : a >= 1 ? 1 : 2;
  return `${Number(p.toFixed(d)).toLocaleString("en-US", { maximumFractionDigits: d })}%`;
}

export function fmtTimes(x: number): string {
  return x >= 10 ? `${Math.round(x)}×` : `${Number(x.toFixed(1))}×`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Dec 3, 19:30 UTC" */
export function fmtUtc(iso: string | number | null | undefined): string {
  if (iso === null || iso === undefined) return "time not recorded";
  const d = new Date(typeof iso === "number" ? iso * 1000 : iso);
  if (Number.isNaN(d.getTime())) return "time not recorded";
  const hh = String(d.getUTCHours()).padStart(2, "0"), mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${hh}:${mm} UTC`;
}

export const shortAddr = (a: string) => (a.length > 9 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const qText = (q: number | null | undefined) => (q === undefined ? "–" : q === null ? "∞" : String(q));
const clamp01 = (x: number) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : x > 0 ? 1 : 0);
const qv = (q: number | null) => (q === null ? Infinity : q);
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const soldOf = (i: PoolFactInput) => i.sold ?? (i.name.split("/")[0]?.trim() || "token");
const saleText = (i: PoolFactInput) => `${fmtUsd(i.sizeUsd)} sale`;
type StrengthenIn = NonNullable<PoolFactInput["strengthen"]>;
const permittedBins = (s: StrengthenIn) => (s.candidates ? `the ${plural(s.candidates, "permitted bin")}` : "the permitted bins");
/** what the target k buys: k = 0 makes the sale fit at all; k ≥ 1 survives any k withdrawals */
const targetText = (i: PoolFactInput, k: number) => (k === 0 ? `fit the ${saleText(i)} within ${fmtPct(i.eps)} at all` : `let the ${saleText(i)} survive any ${plural(k, "withdrawal")}`);
const fixScope = (i: PoolFactInput, s: StrengthenIn) =>
  `${s.proven === true ? "Proven minimum within the permitted bins: the linear program's dual bound matches the cost." : s.proven === false ? "Placement from the Strengthen linear program; its optimality was not proven in this read." : "Placement from the Strengthen linear program; no optimality certificate in this read."} Permitted bins are those whose net price after fees keeps the sale within ${fmtPct(i.eps)}; bins outside them could lower it. Excludes rent, fees and any sold-token inventory. Assumes the inventory stays locked through the sale, with prices, fees and existing positions held at this read.`;
/** "+24.8%", "−39.5%" */
const signedPct = (x: number) => (x > 0 ? "+" : x < 0 ? "−" : "") + fmtPct(Math.abs(x));
/** 45 → "45 min", 960 → "16 h", 1344 → "22.4 h", 4320 → "3 days" */
export function fmtSpan(minutes: number): string {
  if (minutes < 90) return `${Math.round(minutes)} min`;
  const h = minutes / 60;
  if (h < 48) return `${Number(h.toFixed(h < 10 ? 1 : h < 24 ? 1 : 0))} h`;
  const d = h / 24;
  return `${Number(d.toFixed(1))} days`;
}
type ChangeIn = NonNullable<PoolFactInput["change"]>;
/** type 21: the gate. Depth and value differ by at least 10 points, and either move in opposite directions (both ≥ 2%) or one moves at least twice as much */
function divergence(c: ChangeIn): "opposite" | "depth" | "value" | null {
  const a = c.dDepth!, v = c.dValue!;
  if (Math.abs(a - v) < 0.1) return null;
  if (Math.sign(a) !== Math.sign(v) && Math.abs(a) >= 0.02 && Math.abs(v) >= 0.02) return "opposite";
  const A = Math.abs(a), V = Math.abs(v);
  if (A >= 2 * V) return "depth";
  if (V >= 2 * A) return "value";
  return null;
}
/** magnitude that is 0.25 at the rule's threshold and 1 at saturation */
const ramp = (x: number) => 0.25 + 0.75 * clamp01(x);

/* ---------------- evidence links and sharing ---------------- */

/** The pool page's link for this scenario (same parameters and order as poolHash in web/src/App.tsx). */
export function evidenceHash(i: Pick<PoolFactInput, "pool" | "sizeUsd" | "eps" | "link">, tab: PoolTab): string {
  const qs = new URLSearchParams();
  if (i.link?.recorded) qs.set("recorded", "1");
  if (tab !== "overview") qs.set("tab", tab);
  qs.set("sizeUsd", String(Math.round(i.sizeUsd * 100) / 100));
  qs.set("eps", String(i.eps));
  if (i.link?.sell) qs.set("sell", i.link.sell);
  if (i.link?.ref === "market") qs.set("ref", "market");
  if (i.link?.basis === "impact") qs.set("basis", "impact");
  return `#/pool/${i.pool}?${qs}`;
}

const TAB_LABEL: Record<PoolTab, string> = {
  overview: "Overview", sensitivity: "How firm is this answer", holders: "Who controls the exit", strengthen: "Strengthen",
  changes: "What changed", market: "Market & venues", verification: "Verification",
};

/** X counts every link as 23 characters. */
const X_LINK = 23, X_MAX = 280;

/**
 * Text to post: pair, the headline, the scenario and snapshot time, and the link. Fits X's 280
 * characters (the scenario note is dropped first, then the headline is cut at a word boundary).
 */
export function shareText(f: TailFact, origin: string): string {
  const url = `${origin.replace(/\/$/, "")}/${f.evidence.hash}`;
  const scen = `(sell ${fmtUsd(f.scenario.sizeUsd)} within ${fmtPct(f.scenario.eps)}; Solana state ${fmtUtc(f.scenario.at)})`;
  const len = (s: string) => s.length + 1 + X_LINK;
  let body = `${f.name}: ${f.headline} ${scen}`;
  if (len(body) > X_MAX) body = `${f.name}: ${f.headline}`;
  if (len(body) > X_MAX) {
    const room = X_MAX - X_LINK - 2;
    body = body.slice(0, room).replace(/\s+\S*$/, "") + "…";
  }
  return `${body} ${url}`;
}

/* ---------------- rules ---------------- */

/** USD depth after k worst withdrawals, or null */
const W = (i: PoolFactInput, k: number) => (i.worstUsd && isNum(i.worstUsd[k]) ? (i.worstUsd[k] as number) : null);
const N = (i: PoolFactInput, k: number) => (k === 0 ? i.depthUsd : i.naiveUsd && isNum(i.naiveUsd[k]) ? (i.naiveUsd[k] as number) : null);
const valid = (i: PoolFactInput) => isNum(i.depthUsd) && i.quorum !== undefined;

/** benchmark: share of reserve a full-range constant-product pool (reserve split 50/50) can sell within an average discount eps, before fees */
export const cpmmDepthShare = (eps: number) => eps / (1 - eps) / 2;

/** The largest-LP test's quorum and how far it was searched. */
export function largestLpQuorum(i: PoolFactInput): { q: number | null; kMax: number } | null {
  if (i.largestLpQ !== undefined) return { q: i.largestLpQ, kMax: i.largestLpKMax ?? Infinity };
  if (!i.naiveUsd || !isNum(i.depthUsd)) return null;
  const tol = i.sizeUsd * 1e-9;
  for (let k = 0; k < i.naiveUsd.length; k++) {
    const v = k === 0 ? i.depthUsd : i.naiveUsd[k];
    if (!isNum(v)) return { q: null, kMax: k - 1 };
    if (v < i.sizeUsd - tol) return { q: k, kMax: i.naiveUsd.length - 1 };
  }
  return { q: null, kMax: i.naiveUsd.length - 1 };
}

/** Q-based facts are "reduced" when the attribution scenarios disagree on Q */
const rangeAgrees = (i: PoolFactInput) => !i.quorumRange || i.quorumRange.low === i.quorumRange.high;

interface Ctx { cohort: PoolFactInput[] }

interface Draft {
  metric: number;
  magnitude: number;
  relevance: number;
  headline: string;
  detail: string;
  numbers: Array<[string, string]>;
  values: Record<string, number | string | null>;
  magnitudeUsd: number | null;
  magnitudePct: number | null;
  /** lowers confidence for this fact only */
  reduce?: string;
  peers?: Array<{ pool: string; name: string }>;
}

interface Rule {
  type: FactType;
  /** null: data missing; -Infinity: the rule's gate does not hold; otherwise how extreme (higher = more) */
  metric(i: PoolFactInput, ctx: Ctx): number | null;
  draft(i: PoolFactInput, ctx: Ctx, m: number): Draft | null;
}

const RULES: Rule[] = [
  /* 1 — reported reserve vs executable depth */
  {
    type: "reserve-gap",
    metric(i) {
      const R = i.reserveUsd, D = i.depthUsd;
      if (!isNum(R) || !(R > 0) || !isNum(D)) return null;
      const rho = D / R, b = cpmmDepthShare(i.eps);
      if (!(rho <= b / 2) || R < 20 * i.sizeUsd) return -Infinity;
      return Math.log10(b / Math.max(rho, 1e-9));
    },
    draft(i, _c, m): Draft | null {
      const R = i.reserveUsd!, D = i.depthUsd!, rho = D / R, b = cpmmDepthShare(i.eps);
      return {
        metric: m,
        magnitude: ramp(Math.log10(b / 2 / Math.max(rho, 1e-9)) / 2),
        relevance: i.quorum === 0 || i.quorum === 1 ? 1 : 0.8,
        headline: `CoinGecko reports ${fmtUsd(R)} in reserves; the largest ${soldOf(i)} sale that stays within a ${fmtPct(i.eps)} average discount is ${fmtUsd(D)} (${fmtPct(rho)} of reserves).`,
        detail: `Reserves count both tokens at every price. Executable depth counts only the liquidity a seller reaches before the average discount passes ${fmtPct(i.eps)}, fees included. A full-range constant-product pool holding the same reserve would take about ${fmtUsd(b * R)} before fees.`,
        numbers: [["CoinGecko reserve", fmtUsd(R)], [`Executable within ${fmtPct(i.eps)}`, fmtUsd(D)], ["Depth / reserve", fmtPct(rho)], ["Constant-product benchmark", fmtPct(b)]],
        values: { reserveUsd: R, depthUsd: D, depthShare: rho, benchmarkShare: b },
        magnitudeUsd: D, magnitudePct: rho,
      };
    },
  },
  /* 2 — the largest LP is not the worst single withdrawal (numerical disagreement) */
  {
    type: "hidden-dependency",
    metric(i) {
      const D = i.depthUsd, W1 = W(i, 1), N1 = N(i, 1);
      if (!isNum(D) || !(D > 0) || W1 === null || N1 === null) return null;
      const gap = N1 - W1;
      if (!(N1 > 1.1 * W1) || gap < 0.05 * D) return -Infinity;
      // when the two disagree about the sale at one withdrawal, type 16 states it instead
      if (i.quorum === 1 && N1 >= i.sizeUsd * (1 - 1e-9)) return -Infinity;
      return gap / D;
    },
    draft(i, _c, m): Draft | null {
      const D = i.depthUsd!, W1 = W(i, 1)!, N1 = N(i, 1)!;
      const over = W1 > 0 ? N1 / W1 - 1 : null;
      return {
        metric: m,
        magnitude: ramp((m - 0.05) / 0.45),
        relevance: 0.8,
        headline: `Removing the LP wallet with the most sell-side liquidity leaves ${fmtUsd(N1)} executable within ${fmtPct(i.eps)}; the worst single withdrawal, by a different wallet, leaves ${fmtUsd(W1)}.`,
        detail: `The usual largest-LP stress test overstates depth after one exit${over === null ? "" : ` by ${fmtPct(over)}`}.${i.worst1Member ? ` The worst single withdrawal is ${i.worst1Member === "UNATTRIBUTED" ? "the unattributed liquidity" : `wallet ${shortAddr(i.worst1Member)}`}.` : ""} Both give the same answer for the ${saleText(i)} at one withdrawal.`,
        numbers: [["Depth now", fmtUsd(D)], ["Largest LP removed", fmtUsd(N1)], ["Worst single withdrawal", fmtUsd(W1)]],
        values: { depthUsd: D, naive1Usd: N1, worst1Usd: W1, worst1Member: i.worst1Member ?? null },
        magnitudeUsd: N1 - W1, magnitudePct: over,
      };
    },
  },
  /* 3 — loses a larger share of depth, yet keeps more dollars than a pool that looks distributed */
  {
    type: "concentration-paradox",
    metric(i, ctx) {
      const b = paradoxPeer(i, ctx);
      return b === undefined ? null : b === null ? -Infinity : b.fB - b.fA;
    },
    draft(i, ctx, m): Draft | null {
      const p = paradoxPeer(i, ctx)!;
      const W1 = W(i, 1)!, ratio = W1 / p.W1B;
      const decides = W1 >= i.sizeUsd && p.W1B < i.sizeUsd;
      return {
        metric: m,
        magnitude: ramp(0.5 * clamp01((p.fB - p.fA - 0.3) / 0.5) + 0.5 * clamp01(Math.log2(ratio / 2) / 3)),
        relevance: decides ? 1 : 0.8,
        headline: `Loses ${fmtPct(1 - p.fA)} of its executable depth to the worst single withdrawal, yet keeps ${fmtUsd(W1)}: ${fmtTimes(ratio)} ${p.b.name}, which keeps ${fmtPct(p.fB)} of its depth (${fmtUsd(p.W1B)}).`,
        detail: `Share of depth kept and dollars kept rank these two pools in opposite order.${decides ? ` After the worst single withdrawal, only this pool still takes the ${saleText(i)} within ${fmtPct(i.eps)}.` : ""} Both from the same ${sourceText(i)}.`,
        numbers: [["Depth kept here", `${fmtPct(p.fA)} · ${fmtUsd(W1)}`], [`Depth kept, ${p.b.name}`, `${fmtPct(p.fB)} · ${fmtUsd(p.W1B)}`]],
        values: { keptShare: p.fA, worst1Usd: W1, peerKeptShare: p.fB, peerWorst1Usd: p.W1B, peer: p.b.pool },
        magnitudeUsd: W1 - p.W1B, magnitudePct: 1 - p.fA,
        peers: [{ pool: p.b.pool, name: p.b.name }],
      };
    },
  },
  /* 5 — Exit Quorum 1 */
  {
    type: "single-withdrawal",
    metric(i) {
      const D = i.depthUsd, W1 = W(i, 1);
      if (i.quorum === undefined || !isNum(D) || W1 === null) return null;
      if (i.quorum !== 1) return -Infinity;
      return Math.log10(Math.max(D, i.sizeUsd) / i.sizeUsd);
    },
    draft(i, _c, m): Draft | null {
      const D = i.depthUsd!, W1 = W(i, 1)!;
      return {
        metric: m,
        magnitude: ramp(0.5 * clamp01(m / 2) + 0.5 * clamp01(1 - W1 / i.sizeUsd)),
        relevance: 1,
        headline: `One LP wallet's withdrawal leaves ${fmtUsd(W1)} executable within ${fmtPct(i.eps)}, below the ${saleText(i)}; with every LP present the pool takes sales up to ${fmtUsd(D)}.`,
        detail: `Exit Quorum is 1: the exact worst single withdrawal is enough to push this sale past a ${fmtPct(i.eps)} average discount.${i.worst1Member && i.worst1Member !== "UNATTRIBUTED" ? ` That withdrawal is by wallet ${shortAddr(i.worst1Member)}.` : ""} A count of withdrawals, not a statement about any wallet's intent.`,
        numbers: [["Exit Quorum", "1"], ["Depth now", fmtUsd(D)], ["After the worst single withdrawal", fmtUsd(W1)]],
        values: { quorum: 1, depthUsd: D, worst1Usd: W1, worst1Member: i.worst1Member ?? null },
        magnitudeUsd: D - W1, magnitudePct: D > 0 ? 1 - W1 / D : null,
        reduce: rangeAgrees(i) ? undefined : `Exit Quorum is ${qText(i.quorumRange!.low)}–${qText(i.quorumRange!.high)} across the attribution scenarios`,
      };
    },
  },
  /* 6 — wide withdrawal tolerance: locked floor, a large Q, or depth that barely moves */
  {
    type: "withdrawal-tolerance",
    metric(i) {
      const D = i.depthUsd, W1 = W(i, 1);
      if (i.quorum === undefined || !isNum(D)) return null;
      if (i.quorum === null && i.quorumRange && i.quorumRange.low === null && i.quorumRange.high === null) return 3;
      if (i.quorum !== null && i.quorum - 1 >= 10) return 2 + Math.min(i.quorum, 1000) / 1001;
      if (W1 !== null && D > 0 && W1 / D >= 0.8 && W1 >= i.sizeUsd) return 1 + (W1 / D) / 1.01;
      return -Infinity;
    },
    draft(i, _c, m): Draft | null {
      const D = i.depthUsd!, W1 = W(i, 1);
      const kept = W1 !== null && D > 0 ? W1 / D : null;
      const lps = i.controllers ? ` across ${plural(i.controllers, "LP wallet")}` : "";
      if (m >= 3) {
        return {
          metric: m, magnitude: 1, relevance: 0.8,
          headline: `No combination of LP withdrawals stops a ${saleText(i)} within ${fmtPct(i.eps)}: liquidity no wallet can withdraw right now covers it on its own.`,
          detail: `Exit Quorum is unbounded in all four attribution scenarios, including the one where unattributed liquidity can leave, so locked positions alone hold enough within the tolerance. Locks expire: see when on Strengthen.`,
          numbers: [["Exit Quorum", "∞"], ["Depth now", fmtUsd(D)]],
          values: { quorum: null, depthUsd: D },
          magnitudeUsd: D, magnitudePct: null,
        };
      }
      if (m >= 2) {
        const q = i.quorum as number;
        return {
          metric: m, magnitude: ramp((q - 11) / 40), relevance: 0.8,
          headline: `The ${saleText(i)} stays within ${fmtPct(i.eps)} after any ${q - 1} LP withdrawals; it takes ${q} to stop it.`,
          detail: `Exit Quorum ${q}${lps}, solved exactly over every coalition.${W1 !== null ? ` The worst single withdrawal leaves ${fmtUsd(W1)} of ${fmtUsd(D)}.` : ""}`,
          numbers: [["Exit Quorum", String(q)], ["Depth now", fmtUsd(D)], ...(W1 !== null ? [["After the worst single withdrawal", fmtUsd(W1)] as [string, string]] : [])],
          values: { quorum: q, depthUsd: D, worst1Usd: W1 },
          magnitudeUsd: W1, magnitudePct: kept,
          reduce: rangeAgrees(i) ? undefined : `Exit Quorum is ${qText(i.quorumRange!.low)}–${qText(i.quorumRange!.high)} across the attribution scenarios`,
        };
      }
      return {
        metric: m, magnitude: ramp((kept! - 0.8) / 0.2), relevance: 0.8,
        headline: `Keeps ${fmtPct(kept)} of its executable depth after the worst single withdrawal (${fmtUsd(W1)} of ${fmtUsd(D)}).`,
        detail: `The exact worst single withdrawal removes ${fmtPct(1 - kept!)} of the depth a seller reaches within ${fmtPct(i.eps)}; the ${saleText(i)} still fits after it.`,
        numbers: [["Depth now", fmtUsd(D)], ["After the worst single withdrawal", fmtUsd(W1)], ["Depth kept", fmtPct(kept)]],
        values: { depthUsd: D, worst1Usd: W1, keptShare: kept },
        magnitudeUsd: W1, magnitudePct: kept,
      };
    },
  },
  /* 11 — the same wallet is the worst single withdrawal in several pools */
  {
    type: "shared-lifeline",
    metric(i, ctx) {
      const s = sharedPools(i, ctx);
      return s === null ? null : s.length === 0 ? -Infinity : s.length;
    },
    draft(i, ctx, m): Draft | null {
      const s = sharedPools(i, ctx)!;
      const D = i.depthUsd!, W1 = W(i, 1)!;
      const names = s.slice(0, 3).map((p) => p.name).join(", ") + (s.length > 3 ? `, +${s.length - 3}` : "");
      return {
        metric: m,
        magnitude: ramp((s.length - 1) / 4),
        relevance: i.quorum === 1 ? 1 : 0.8,
        headline: `The worst single withdrawal here and in ${plural(s.length, "other pool")} of this ${sourceText(i)} is the same LP wallet (${shortAddr(i.worst1Member!)}).`,
        detail: `Also the worst single withdrawal in: ${names}. Here it would remove ${fmtPct(1 - W1 / D)} of the depth executable within ${fmtPct(i.eps)}. A shared address, not a claim about who controls it.`,
        numbers: [["Wallet", shortAddr(i.worst1Member!)], ["Other pools", String(s.length)], ["Depth it removes here", fmtUsd(D - W1)]],
        values: { member: i.worst1Member!, otherPools: s.length, depthUsd: D, worst1Usd: W1 },
        magnitudeUsd: D - W1, magnitudePct: 1 - W1 / D,
        peers: s,
      };
    },
  },
  /* 13 — a small locked reinforcement adds one withdrawal of tolerance */
  {
    type: "cheap-fix",
    metric(i) {
      const s = i.strengthen;
      if (!s) return null;
      if (s.status !== "optimal" || !isNum(s.costUsd) || !(qv(s.quorumAfter) > qv(s.quorumBefore))) return -Infinity;
      if (!(s.costUsd <= 0.5 * i.sizeUsd)) return -Infinity;
      return i.sizeUsd / Math.max(s.costUsd, 1e-9);
    },
    draft(i): Draft | null {
      const s = i.strengthen!, cost = s.costUsd!;
      return {
        metric: i.sizeUsd / Math.max(cost, 1e-9),
        magnitude: ramp(1 - cost / (0.5 * i.sizeUsd)),
        relevance: 1,
        headline: `${s.proven ? `A minimum of ${fmtUsd(cost)}` : fmtUsd(cost)} of protected quote inventory across ${permittedBins(s)} would ${targetText(i, s.k)} (Exit Quorum ${qText(s.quorumBefore)} → ${qText(s.quorumAfter)}).`,
        detail: `${fixScope(i, s)} The placement uses ${plural(s.bins, "bin")}.`,
        numbers: [["Protected quote inventory", fmtUsd(cost)], ["Sale", fmtUsd(i.sizeUsd)], ["Exit Quorum", `${qText(s.quorumBefore)} → ${qText(s.quorumAfter)}`]],
        values: { costUsd: cost, k: s.k, quorumBefore: s.quorumBefore, quorumAfter: s.quorumAfter, bins: s.bins, candidates: s.candidates ?? null, proven: s.proven == null ? null : s.proven ? 1 : 0 },
        magnitudeUsd: cost, magnitudePct: cost / i.sizeUsd,
      };
    },
  },
  /* 14 — protecting the sale takes far more than the sale, or cannot be done inside the band */
  {
    type: "expensive-fix",
    metric(i) {
      const s = i.strengthen;
      if (!s) return null;
      if (s.status === "infeasible") return 1e6;
      if (s.status !== "optimal" || !isNum(s.costUsd) || s.costUsd < 10 * i.sizeUsd) return -Infinity;
      return s.costUsd / i.sizeUsd;
    },
    draft(i, _c, m): Draft | null {
      const s = i.strengthen!;
      if (s.status === "infeasible") {
        return {
          metric: m, magnitude: 1, relevance: 0.8,
          headline: `No amount of protected quote inventory across ${permittedBins(s)} would ${targetText(i, s.k)} in this model.`,
          detail: `The Strengthen linear program is infeasible for this target. Permitted bins are those whose net price after fees keeps the sale within ${fmtPct(i.eps)}; bins outside them are not considered. Prices, fees and existing positions held at this read.`,
          numbers: [["Target", s.k === 0 ? "fit the sale" : `survive any ${plural(s.k, "withdrawal")}`], ["Exit Quorum now", qText(s.quorumBefore)]],
          values: { k: s.k, status: "infeasible", quorumBefore: s.quorumBefore, candidates: s.candidates ?? null },
          magnitudeUsd: null, magnitudePct: null,
        };
      }
      const cost = s.costUsd!;
      return {
        metric: m, magnitude: ramp(Math.log10(cost / (10 * i.sizeUsd)) / 2), relevance: 0.8,
        headline: `To ${targetText(i, s.k)} would take ${s.proven ? "a minimum of " : ""}${fmtUsd(cost)} of protected quote inventory across ${permittedBins(s)}: ${fmtTimes(cost / i.sizeUsd)} the sale.`,
        detail: `${fixScope(i, s)} The placement uses ${plural(s.bins, "bin")} (Exit Quorum ${qText(s.quorumBefore)} → ${qText(s.quorumAfter)}).`,
        numbers: [["Protected quote inventory", fmtUsd(cost)], ["Sale", fmtUsd(i.sizeUsd)], ["Ratio", fmtTimes(cost / i.sizeUsd)]],
        values: { costUsd: cost, k: s.k, quorumBefore: s.quorumBefore, quorumAfter: s.quorumAfter, bins: s.bins, candidates: s.candidates ?? null, proven: s.proven == null ? null : s.proven ? 1 : 0 },
        magnitudeUsd: cost, magnitudePct: cost / i.sizeUsd,
      };
    },
  },
  /* 15 — locked positions release within a week and the sale's worst case drops */
  {
    type: "expiry-cliff",
    metric(i) {
      const e = expiryEvent(i);
      if (e === undefined) return null;
      if (e === null) return -Infinity;
      return e.qDrop ? 1 + clamp01(e.loss) : clamp01(e.loss);
    },
    draft(i, _c, m): Draft | null {
      const e = expiryEvent(i)!, L = i.locks!;
      const when = `${e.ev.approximate ? "around " : ""}${fmtUtc(e.ev.atSec)}`;
      const change = e.qDrop
        ? `Exit Quorum for the ${saleText(i)} within ${fmtPct(i.eps)} would go from ${qText(L.nowQuorum)} to ${qText(e.ev.quorum)}`
        : `the worst single withdrawal would leave ${fmtUsd(e.ev.worst1Usd)} executable within ${fmtPct(i.eps)} instead of ${fmtUsd(L.nowWorst1Usd)}`;
      return {
        metric: m,
        magnitude: e.qDrop && qv(e.ev.quorum) <= 1 ? 1 : ramp(e.loss),
        relevance: e.qDrop ? 1 : 0.7,
        headline: `Locked positions release ${when}; holding prices and amounts at this read, ${change}.`,
        detail: `${plural(e.ev.positionsReleased, "position")} release by then. Not a forecast: only the lock state changes in this recomputation${e.ev.approximate ? "; slot-based release points are converted to dates at 0.4 s per slot" : ""}.`,
        numbers: [["Release", when], ["Exit Quorum", `${qText(L.nowQuorum)} → ${qText(e.ev.quorum)}`], ["After worst single withdrawal", `${fmtUsd(L.nowWorst1Usd)} → ${fmtUsd(e.ev.worst1Usd)}`]],
        values: { atSec: e.ev.atSec, quorumNow: L.nowQuorum, quorumAfter: e.ev.quorum, worst1NowUsd: L.nowWorst1Usd, worst1AfterUsd: e.ev.worst1Usd, positionsReleased: e.ev.positionsReleased },
        magnitudeUsd: isNum(L.nowWorst1Usd) && isNum(e.ev.worst1Usd) ? L.nowWorst1Usd - e.ev.worst1Usd : null,
        magnitudePct: e.loss,
      };
    },
  },
  /* 16 — the largest-LP stress test reaches a different decision about the sale */
  {
    type: "benchmark-decision",
    metric(i) {
      const lp = largestLpQuorum(i);
      if (i.quorum === undefined || lp === null) return null;
      const Q = i.quorum;
      if (Q === null || Q < 1) return -Infinity;
      if (lp.q === null ? !(lp.kMax >= Q) : !(lp.q > Q)) return -Infinity;
      const eff = lp.q ?? lp.kMax + 1;
      return (eff - Q) / Q;
    },
    draft(i, _c, m): Draft | null {
      const lp = largestLpQuorum(i)!, Q = i.quorum as number;
      const NQ = N(i, Q), WQ = W(i, Q);
      const headline = lp.q === null
        ? `The largest-LP stress test finds no break within ${plural(lp.kMax, "withdrawal")}; the exact worst case stops the ${saleText(i)} within ${fmtPct(i.eps)} with ${Q}.`
        : `The largest-LP stress test says ${lp.q} withdrawals stop the ${saleText(i)} within ${fmtPct(i.eps)}; the exact worst case needs ${Q}.`;
      return {
        metric: m,
        magnitude: lp.q === null && Number.isFinite(lp.kMax) && lp.kMax >= 2 * Q ? 1 : ramp(m / 2),
        relevance: 1,
        headline,
        detail: NQ !== null && WQ !== null
          ? `Removing the ${plural(Q, "LP wallet")} with the most sell-side liquidity leaves ${fmtUsd(NQ)} within ${fmtPct(i.eps)}, enough for the sale; the worst ${Q} for this sale leave ${fmtUsd(WQ)}.`
          : `The usual test removes the LPs with the most sell-side liquidity, one by one; the exact worst case searches every coalition of the same size.`,
        numbers: [["Exit Quorum (exact)", String(Q)], ["Largest-LP test", lp.q === null ? `> ${lp.kMax}` : String(lp.q)], ...(NQ !== null && WQ !== null ? [[`Depth after ${Q}: largest / worst`, `${fmtUsd(NQ)} / ${fmtUsd(WQ)}`] as [string, string]] : [])],
        values: { quorum: Q, largestLpQ: lp.q, largestLpKMax: Number.isFinite(lp.kMax) ? lp.kMax : null, naiveAtQUsd: NQ, worstAtQUsd: WQ },
        magnitudeUsd: NQ !== null && WQ !== null ? NQ - WQ : null,
        magnitudePct: NQ !== null && WQ !== null && WQ > 0 ? NQ / WQ - 1 : null,
        reduce: rangeAgrees(i) ? undefined : `Exit Quorum is ${qText(i.quorumRange!.low)}–${qText(i.quorumRange!.high)} across the attribution scenarios`,
      };
    },
  },
  /* 18 — the chosen sale sits close to a size where Q changes */
  {
    type: "fragile-threshold",
    metric(i) {
      const r = i.robustness;
      if (!r || i.quorum === undefined) return null;
      if (r.margin === null || !(r.margin < 0.05)) return -Infinity;
      return -r.margin;
    },
    draft(i, _c, m): Draft | null {
      const r = i.robustness!, Q = i.quorum!, S = i.sizeUsd, margin = r.margin!;
      const up = isNum(r.holdsToUsd) ? r.holdsToUsd - S : Infinity;
      const down = isNum(r.holdsFromUsd) ? S - r.holdsFromUsd : Infinity;
      let change: string;
      if (up <= down) {
        const pctUp = fmtPct(up / S);
        change = Q === null ? `a sale ${pctUp} larger could be stopped by LP withdrawals`
          : Q <= 1 ? `a sale ${pctUp} larger would not fit within ${fmtPct(i.eps)} even with every LP present`
            : `a sale ${pctUp} larger could be stopped by ${Q - 1} or fewer withdrawals`;
      } else {
        const pctDown = fmtPct(down / S);
        change = Q === 0 ? `a sale ${pctDown} smaller would fit with every LP present`
          : `a sale ${pctDown} smaller would survive at least one more withdrawal (Exit Quorum ${(Q as number) + 1} or more)`;
      }
      const range = r.holdsFromUsd === null ? `any sale up to ${fmtUsd(r.holdsToUsd)}` : r.holdsToUsd === null ? `any sale above ${fmtUsd(r.holdsFromUsd)}` : `sales from ${fmtUsd(r.holdsFromUsd)} to ${fmtUsd(r.holdsToUsd)}`;
      const epsMoves = r.qEpsDown !== Q || r.qEpsUp !== Q;
      return {
        metric: m,
        magnitude: ramp(1 - margin / 0.05),
        relevance: 1,
        headline: `Exit Quorum ${qText(Q)} for the ${saleText(i)} within ${fmtPct(i.eps)} is ${fmtPct(margin)} from changing: ${change}.`,
        detail: `The same Exit Quorum holds for ${range}.${epsMoves ? ` At a ${fmtPct(r.epsDown)} / ${fmtPct(r.epsUp)} tolerance it is ${qText(r.qEpsDown)} / ${qText(r.qEpsUp)}.` : ""}`,
        numbers: [["Exit Quorum", qText(Q)], ["Holds for", range], ["Margin to the nearest change", fmtPct(margin)]],
        values: { quorum: Q, holdsFromUsd: r.holdsFromUsd, holdsToUsd: r.holdsToUsd, margin, qEpsDown: r.qEpsDown, qEpsUp: r.qEpsUp },
        magnitudeUsd: Math.min(up, down), magnitudePct: margin,
        reduce: r.numericallyStable === false ? "the margin is within 10× of the largest measured quote error" : undefined,
      };
    },
  },
  /* 21 — between two snapshots of this pool, executable depth and pool value moved apart */
  {
    type: "value-depth-divergence",
    metric(i) {
      const c = i.change;
      if (!c || !isNum(c.dDepth) || !isNum(c.dValue) || !(c.minutes > 0)) return null;
      return divergence(c) ? Math.abs(c.dDepth - c.dValue) : -Infinity;
    },
    draft(i, _c, m): Draft | null {
      const c = i.change!, a = c.dDepth!, v = c.dValue!, kind = divergence(c)!;
      const depth = `executable depth ${c.k === 0 ? "with every LP present" : `after the worst ${c.k === 1 ? "single withdrawal" : plural(c.k, "withdrawal")}`}`;
      const value = c.valueBasis === "reported" ? "the reported reserve" : "the pool's on-chain value";
      const span = fmtSpan(c.minutes);
      const qMoved = c.quorumBefore !== undefined && c.quorumAfter !== undefined && c.quorumBefore !== c.quorumAfter;
      const headline = kind === "value"
        ? `Over ${span}, ${value} moved ${signedPct(v)} while ${depth} moved ${signedPct(a)}.`
        : `Over ${span}, ${depth} moved ${signedPct(a)} while ${value} moved ${signedPct(v)}.`;
      const numbers: Array<[string, string]> = [
        [c.k === 0 ? "Executable depth" : `Depth after ${plural(c.k, "withdrawal")}`, signedPct(a)],
        [c.valueBasis === "reported" ? "Reported reserve (USD)" : "On-chain pool value", signedPct(v)],
        ["Interval", span],
      ];
      if (qMoved) numbers.push(["Exit Quorum", `${qText(c.quorumBefore)} → ${qText(c.quorumAfter)}`]);
      return {
        metric: m,
        magnitude: ramp((m - 0.1) / 0.9),
        relevance: qMoved ? 1 : 0.8,
        headline,
        detail: `Depth is counted in ${soldOf(i)} for a ${saleText(i)} within ${fmtPct(i.eps)}, so price alone does not move it; ${c.valueBasis === "reported" ? "the reserve is CoinGecko's USD figure at each time" : "pool value is the on-chain total in quote tokens (no reported reserve was stored for the earlier snapshot)"}.${isNum(c.dPrice) ? ` The ${soldOf(i)} price moved ${signedPct(c.dPrice)} over the same interval.` : ""}${qMoved ? ` Exit Quorum went from ${qText(c.quorumBefore)} to ${qText(c.quorumAfter)}.` : ""} Two snapshots compared, from ${fmtUtc(c.fromAt)}; this states what moved, not why.`,
        numbers,
        values: { dDepth: a, dValue: v, valueBasis: c.valueBasis, k: c.k, minutes: c.minutes, kind, dPrice: isNum(c.dPrice) ? c.dPrice : null },
        magnitudeUsd: null, magnitudePct: a - v,
      };
    },
  },
  /* 20 — depth after the worst exit far from pools with similar reserves */
  {
    type: "peer-outlier",
    metric(i, ctx) {
      const p = reservePeers(i, ctx);
      return p === undefined ? null : p === null ? -Infinity : Math.abs(Math.log10(p.ratio));
    },
    draft(i, ctx, m): Draft | null {
      const p = reservePeers(i, ctx)!, W1 = W(i, 1)!, R = i.reserveUsd!;
      const low = p.ratio < 1;
      const decides = low ? W1 < i.sizeUsd && p.median >= i.sizeUsd : W1 >= i.sizeUsd && p.median < i.sizeUsd;
      return {
        metric: m,
        magnitude: ramp((m - Math.log10(3)) / 1.5),
        relevance: decides ? 1 : 0.8,
        headline: `Keeps ${fmtUsd(W1)} executable after the worst single withdrawal; the median of ${p.peers.length} pools with similar reserves (${fmtUsd(R / 1.5)}–${fmtUsd(R * 1.5)}) keeps ${fmtUsd(p.median)}.`,
        detail: `${fmtTimes(low ? 1 / Math.max(p.ratio, 1e-9) : p.ratio)} ${low ? "less" : "more"} than comparable reserves suggest, in the same ${sourceText(i)}, for a ${saleText(i)} within ${fmtPct(i.eps)}.${decides ? ` ${low ? "The median peer still takes the sale after its worst exit; this pool does not." : "This pool still takes the sale after its worst exit; the median peer does not."}` : ""}`,
        numbers: [["After the worst single withdrawal", fmtUsd(W1)], ["Median of similar reserves", fmtUsd(p.median)], ["Pools compared", String(p.peers.length)]],
        values: { worst1Usd: W1, peerMedianUsd: p.median, peers: p.peers.length, reserveUsd: R },
        magnitudeUsd: W1 - p.median, magnitudePct: p.ratio - 1,
        peers: p.peers.slice(0, 5).map((x) => ({ pool: x.pool, name: x.name })),
      };
    },
  },
];

function sourceText(i: PoolFactInput) {
  return i.source === "panel" ? `collector cycle (${fmtUtc(i.at)})` : i.source === "scan" ? "live scan" : "set of pools";
}

/** type 3: the peer that keeps a much larger share but far fewer dollars; undefined = no data, null = none */
function paradoxPeer(i: PoolFactInput, ctx: Ctx) {
  const D = i.depthUsd, W1 = W(i, 1);
  if (!isNum(D) || !(D > 0) || W1 === null || ctx.cohort.length === 0) return undefined;
  const fA = W1 / D;
  // concentrated (loses at least half its depth), yet still takes the sale after the worst exit
  if (fA > 0.5 || W1 < i.sizeUsd) return null;
  let best: { b: PoolFactInput; fB: number; W1B: number } | null = null;
  for (const b of ctx.cohort) {
    if (b.pool === i.pool || !sameScenario(b, i)) continue;
    const DB = b.depthUsd, W1B = W(b, 1);
    // the peer must be a real comparison: it keeps at least half the sale after its own worst exit
    if (!isNum(DB) || !(DB > 0) || W1B === null || W1B < 0.5 * i.sizeUsd) continue;
    const fB = W1B / DB;
    if (fB < fA + 0.3 || W1 < 2 * W1B) continue;
    if (!best || fB - fA > best.fB - fA + 1e-12 || (Math.abs(fB - best.fB) <= 1e-12 && (W1B < best.W1B || (W1B === best.W1B && b.pool < best.b.pool)))) best = { b, fB, W1B };
  }
  return best && { ...best, fA };
}

/** type 11: other pools whose worst single withdrawal is the same controller; null = no data */
function sharedPools(i: PoolFactInput, ctx: Ctx) {
  const id = i.worst1Member, D = i.depthUsd, W1 = W(i, 1);
  if (!id || ctx.cohort.length === 0 || !isNum(D) || W1 === null) return null;
  if (id === "UNATTRIBUTED" || !(D > 0) || W1 > 0.8 * D) return [];
  return ctx.cohort.filter((b) => b.pool !== i.pool && b.worst1Member === id && sameScenario(b, i))
    .map((b) => ({ pool: b.pool, name: b.name })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.pool < b.pool ? -1 : 1));
}

/** type 15: the first release within 7 days that lowers Q or cuts the worst single exit by a quarter */
function expiryEvent(i: PoolFactInput) {
  const L = i.locks;
  if (!L) return undefined;
  for (const ev of [...L.events].sort((a, b) => a.atSec - b.atSec)) {
    const dt = ev.atSec - L.nowSec;
    if (dt <= 0) continue;
    if (dt > 7 * 86_400) break;
    const qDrop = qv(ev.quorum) < qv(L.nowQuorum);
    const loss = isNum(L.nowWorst1Usd) && L.nowWorst1Usd > 0 && isNum(ev.worst1Usd) ? 1 - ev.worst1Usd / L.nowWorst1Usd : 0;
    if (qDrop || loss >= 0.25) return { ev, qDrop, loss };
  }
  return null;
}

/** type 20: pools with reserve within ×/÷1.5 and the ratio of this pool's worst-1 depth to their median */
function reservePeers(i: PoolFactInput, ctx: Ctx) {
  const R = i.reserveUsd, W1 = W(i, 1);
  if (!isNum(R) || !(R > 0) || W1 === null || ctx.cohort.length === 0) return undefined;
  const peers = ctx.cohort.filter((b) => b.pool !== i.pool && sameScenario(b, i) && isNum(b.reserveUsd) && b.reserveUsd >= R / 1.5 && b.reserveUsd <= R * 1.5 && W(b, 1) !== null)
    .sort((a, b) => (a.pool < b.pool ? -1 : 1));
  if (peers.length < 4) return null;
  const v = peers.map((b) => W(b, 1)!).sort((a, b) => a - b);
  const median = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  if (!(median > 0)) return null;
  const ratio = Math.max(W1, 1e-9) / median;
  if (ratio > 1 / 3 && ratio < 3) return null;
  if (Math.abs(W1 - median) < 0.5 * i.sizeUsd) return null;
  if (ratio >= 3 && W1 < i.sizeUsd) return null;
  return { peers, median, ratio };
}

/* ---------------- scoring and ranking ---------------- */

export const CONFIDENCE_FACTOR: Record<Confidence, number> = { verified: 1, model: 0.85, reduced: 0.6 };
const CONF_RANK: Record<Confidence, number> = { reduced: 0, model: 1, verified: 2 };
/** the fewest reference values for a percentile; below it the type's prior is used */
export const MIN_REFERENCE = 8;

export const sameScenario = (a: Pick<PoolFactInput, "sizeUsd" | "eps">, b: Pick<PoolFactInput, "sizeUsd" | "eps">) =>
  Math.abs(a.sizeUsd - b.sizeUsd) <= 1e-6 * Math.max(1, b.sizeUsd) && Math.abs(a.eps - b.eps) <= 1e-9;

export interface FactOptions {
  /** other pools of the same scan or cycle: needed by the cohort types (3, 11, 20) */
  cohort?: PoolFactInput[];
  /** population for surprise percentiles (defaults to the cohort); only pools with the same sale and tolerance count */
  reference?: PoolFactInput[];
  /** drop facts below this confidence (default: keep all) */
  minConfidence?: Confidence;
}

type RefCache = Map<FactType, number[]>;

function referenceValues(rule: Rule, ref: PoolFactInput[], ctx: Ctx, cache: RefCache): number[] {
  let v = cache.get(rule.type);
  if (!v) {
    v = [];
    for (const r of ref) { const m = rule.metric(r, ctx); if (m !== null) v.push(m); }
    cache.set(rule.type, v);
  }
  return v;
}

/** share of the reference strictly less extreme, ties counted half */
export function percentile(values: number[], m: number): number {
  let less = 0, eq = 0;
  for (const x of values) { if (x < m) less++; else if (x === m) eq++; }
  return values.length ? (less + 0.5 * eq) / values.length : 0.5;
}

function factsOf(i: PoolFactInput, ctx: Ctx, ref: PoolFactInput[], cache: RefCache, minConfidence?: Confidence): TailFact[] {
  const out: TailFact[] = [];
  for (const rule of RULES) {
    const info = FACT_TYPES[rule.type];
    let m: number | null;
    try { m = rule.metric(i, ctx); } catch { m = null; }
    if (m === null || m === -Infinity || Number.isNaN(m)) continue;
    const d = rule.draft(i, ctx, m);
    if (!d) continue;
    let surprise = info.prior, basis: FactScore["surpriseBasis"] = "prior", refSize = 0;
    if (!info.cohortNative) {
      const vals = referenceValues(rule, ref, ctx, cache);
      if (vals.length >= MIN_REFERENCE) { surprise = percentile(vals, m); basis = "reference"; refSize = vals.length; }
    }
    const confidence: Confidence = d.reduce || i.quality === "reduced" ? "reduced" : i.quality;
    if (minConfidence && CONF_RANK[confidence] < CONF_RANK[minConfidence]) continue;
    const c = CONFIDENCE_FACTOR[confidence];
    const base = ((surprise + d.magnitude) / 2) * c * d.relevance;
    const note = d.reduce ?? (i.quality === "reduced" ? i.qualityNote : undefined);
    out.push({
      id: `${rule.type}:${i.pool}`,
      type: rule.type, n: info.n, kicker: info.kicker,
      pool: i.pool, name: i.name,
      headline: d.headline,
      detail: note ? `${d.detail} Bound, not exact: ${note}.` : d.detail,
      numbers: d.numbers.map(([label, value]) => ({ label, value })),
      values: d.values,
      magnitudeUsd: d.magnitudeUsd, magnitudePct: d.magnitudePct,
      confidence,
      score: { surprise, magnitude: d.magnitude, confidence: c, relevance: d.relevance, novelty: 1, base, total: Math.round(1000 * base) / 10, surpriseBasis: basis, referenceSize: refSize },
      evidence: { tab: info.tab, hash: evidenceHash(i, info.tab), label: TAB_LABEL[info.tab] },
      scenario: { sizeUsd: i.sizeUsd, eps: i.eps, at: i.at, source: i.source },
      ...(d.peers ? { peers: d.peers } : {}),
    });
  }
  return out.sort(byScore);
}

const byScore = (a: TailFact, b: TailFact) => b.score.base - a.score.base || a.n - b.n || (a.pool < b.pool ? -1 : a.pool > b.pool ? 1 : 0);

/** Every eligible fact for one pool, best first. Empty when nothing stands out. */
export function poolFacts(input: PoolFactInput, opts: FactOptions = {}): TailFact[] {
  if (!valid(input)) return [];
  const cohort = (opts.cohort ?? []).filter((c) => valid(c) && sameScenario(c, input));
  const ref = (opts.reference ?? cohort).filter((c) => valid(c) && sameScenario(c, input));
  return factsOf(input, { cohort }, ref, new Map(), opts.minConfidence);
}

/** novelty multiplier for the (count+1)-th fact of a type already placed in a feed */
export const novelty = (count: number) => 1 / (1 + 0.5 * count);

/**
 * One fact per pool for a set of pools (a scan or a collector cycle), ordered for a feed. Greedy and
 * deterministic: repeatedly take the candidate with the highest base score × novelty, where novelty
 * falls with each fact of the same type already taken; ties go to the lower type number, then the
 * pool address. Pools with no eligible fact are left out. Reduced-confidence facts are left out
 * unless minConfidence says otherwise.
 */
export function cohortFacts(inputs: PoolFactInput[], opts: { limit?: number; reference?: PoolFactInput[]; minConfidence?: Confidence } = {}): TailFact[] {
  const ok = inputs.filter(valid);
  if (!ok.length) return [];
  const scen = ok[0];
  const cohort = ok.filter((c) => sameScenario(c, scen));
  const ref = (opts.reference ?? cohort).filter((c) => valid(c) && sameScenario(c, scen));
  const ctx: Ctx = { cohort };
  const cache: RefCache = new Map();
  const cands = new Map<string, TailFact[]>();
  for (const i of cohort) {
    if (cands.has(i.pool)) continue;
    const f = factsOf(i, ctx, ref, cache, opts.minConfidence ?? "model");
    if (f.length) cands.set(i.pool, f);
  }
  const counts = new Map<FactType, number>();
  const out: TailFact[] = [];
  const limit = opts.limit ?? Infinity;
  while (cands.size && out.length < limit) {
    let best: TailFact | null = null, bestScore = -1;
    for (const list of cands.values()) for (const f of list) {
      const s = f.score.base * novelty(counts.get(f.type) ?? 0);
      if (s > bestScore + 1e-12 || (Math.abs(s - bestScore) <= 1e-12 && best && (f.n < best.n || (f.n === best.n && f.pool < best.pool)))) { best = f; bestScore = s; }
    }
    if (!best) break;
    const nv = novelty(counts.get(best.type) ?? 0);
    out.push({ ...best, score: { ...best.score, novelty: nv, total: Math.round(1000 * best.score.base * nv) / 10 } });
    counts.set(best.type, (counts.get(best.type) ?? 0) + 1);
    cands.delete(best.pool);
  }
  return out;
}

/* ---------------- historical (off until T1 is done) ---------------- */

export interface HistoryPoint { at: string; reserveUsd: number | null; depthUsd: number | null; worst1Usd: number | null; quorum: number | null | undefined }

const cv = (v: number[]) => {
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  if (!(mean > 0)) return Infinity;
  return Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length) / mean;
};

/**
 * Facts from one pool's past reads (types 7–10). Returns nothing unless `enabled` is true; the app
 * never passes true while HISTORICAL_FACTS_ENABLED is false (pre-registered test T1).
 */
export function historicalFacts(
  pool: Pick<PoolFactInput, "pool" | "name" | "sizeUsd" | "eps" | "source" | "link">,
  series: HistoryPoint[],
  opts: { enabled: boolean },
): TailFact[] {
  if (!opts.enabled) return [];
  const pts = series.filter((p) => isNum(p.depthUsd) && isNum(p.reserveUsd) && p.quorum !== undefined && !Number.isNaN(Date.parse(p.at)))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (pts.length < 3) return [];
  const first = pts[0], last = pts[pts.length - 1];
  const hours = (Date.parse(last.at) - Date.parse(first.at)) / 3_600_000;
  const R0 = first.reserveUsd!, R1 = last.reserveUsd!, D0 = first.depthUsd!, D1 = last.depthUsd!;
  const reserveFlat = R0 > 0 && Math.abs(R1 / R0 - 1) <= 0.1;
  const span = hours < 48 ? `${Math.round(hours)} h` : `${(hours / 24).toFixed(1)} days`;
  const between = `between ${fmtUtc(first.at)} and ${fmtUtc(last.at)}`;
  const out: Array<{ type: FactType; magnitude: number; headline: string; detail: string; numbers: Array<[string, string]>; values: Record<string, number | null>; mUsd: number | null; mPct: number | null }> = [];

  if (hours >= 6 && reserveFlat && D0 > 0 && D1 <= 0.6 * D0) {
    out.push({
      type: "silent-collapse", magnitude: ramp((1 - D1 / D0 - 0.4) / 0.5),
      headline: `Executable depth within ${fmtPct(pool.eps)} fell from ${fmtUsd(D0)} to ${fmtUsd(D1)} over ${span} while the reported reserve stayed within ${fmtPct(Math.abs(R1 / R0 - 1))} of ${fmtUsd(R0)}.`,
      detail: `Recorded reads ${between}. A change in where liquidity sits, not in how much is reported.`,
      numbers: [["Depth", `${fmtUsd(D0)} → ${fmtUsd(D1)}`], ["Reserve", `${fmtUsd(R0)} → ${fmtUsd(R1)}`]],
      values: { depthBeforeUsd: D0, depthAfterUsd: D1, reserveBeforeUsd: R0, reserveAfterUsd: R1 }, mUsd: D0 - D1, mPct: 1 - D1 / D0,
    });
  }
  const q0 = first.quorum ?? null, q1 = last.quorum ?? null;
  if (hours >= 6 && reserveFlat && D0 > 0 && (D1 >= 1.6 * D0 || (q0 !== null && qv(q1) >= q0 + 2))) {
    out.push({
      type: "invisible-improvement", magnitude: ramp(Math.max((D1 / D0 - 1.6) / 2.4, q0 !== null ? (qv(q1) - q0 - 2) / 8 : 0)),
      headline: `Executable depth within ${fmtPct(pool.eps)} went from ${fmtUsd(D0)} to ${fmtUsd(D1)} and Exit Quorum from ${qText(q0)} to ${qText(q1)} over ${span}, with the reported reserve within ${fmtPct(Math.abs(R1 / R0 - 1))}.`,
      detail: `Recorded reads ${between}.`,
      numbers: [["Depth", `${fmtUsd(D0)} → ${fmtUsd(D1)}`], ["Exit Quorum", `${qText(q0)} → ${qText(q1)}`], ["Reserve", `${fmtUsd(R0)} → ${fmtUsd(R1)}`]],
      values: { depthBeforeUsd: D0, depthAfterUsd: D1, quorumBefore: q0, quorumAfter: q1 }, mUsd: D1 - D0, mPct: D1 / D0 - 1,
    });
  }
  if (pts.length >= 6) {
    const cD = cv(pts.map((p) => p.depthUsd!)), cR = cv(pts.map((p) => p.reserveUsd!));
    if (cD >= 0.5 && cR <= 0.1) {
      const ds = pts.map((p) => p.depthUsd!);
      out.push({
        type: "fleeting-depth", magnitude: ramp((cD - 0.5) / 1),
        headline: `Across ${pts.length} reads over ${span}, executable depth within ${fmtPct(pool.eps)} ranged from ${fmtUsd(Math.min(...ds))} to ${fmtUsd(Math.max(...ds))} while the reported reserve varied by ${fmtPct(cR)} (coefficient of variation).`,
        detail: `Recorded reads ${between}. Depth coefficient of variation ${fmtPct(cD)}.`,
        numbers: [["Reads", String(pts.length)], ["Depth range", `${fmtUsd(Math.min(...ds))}–${fmtUsd(Math.max(...ds))}`], ["Depth variation", fmtPct(cD)], ["Reserve variation", fmtPct(cR)]],
        values: { reads: pts.length, depthCv: cD, reserveCv: cR }, mUsd: Math.max(...ds) - Math.min(...ds), mPct: cD,
      });
    }
  }
  if (pts.length >= 12 && hours >= 72 && pts.every((p) => p.quorum === null || (p.quorum as number) >= 2)) {
    const minQ = Math.min(...pts.map((p) => qv(p.quorum as number | null)));
    out.push({
      type: "persistent-quorum", magnitude: ramp((minQ - 2) / 8),
      headline: `In each of ${pts.length} recorded reads over ${span}, the ${fmtUsd(pool.sizeUsd)} sale survived any ${minQ === Infinity ? "number of" : minQ - 1} withdrawal${minQ === 2 ? "" : "s"}.`,
      detail: `Recorded reads ${between}. Describes those reads only; it says nothing about later ones.`,
      numbers: [["Reads", String(pts.length)], ["Lowest Exit Quorum", qText(minQ === Infinity ? null : minQ)]],
      values: { reads: pts.length, minQuorum: minQ === Infinity ? null : minQ }, mUsd: null, mPct: null,
    });
  }
  return out.map((d) => {
    const info = FACT_TYPES[d.type];
    const base = ((info.prior + d.magnitude) / 2) * CONFIDENCE_FACTOR.model;
    return {
      id: `${d.type}:${pool.pool}`, type: d.type, n: info.n, kicker: info.kicker, pool: pool.pool, name: pool.name,
      headline: d.headline, detail: d.detail, numbers: d.numbers.map(([label, value]) => ({ label, value })), values: d.values,
      magnitudeUsd: d.mUsd, magnitudePct: d.mPct, confidence: "model" as Confidence,
      score: { surprise: info.prior, magnitude: d.magnitude, confidence: CONFIDENCE_FACTOR.model, relevance: 1, novelty: 1, base, total: Math.round(1000 * base) / 10, surpriseBasis: "prior" as const, referenceSize: 0 },
      evidence: { tab: info.tab, hash: evidenceHash(pool, info.tab), label: TAB_LABEL[info.tab] },
      scenario: { sizeUsd: pool.sizeUsd, eps: pool.eps, at: last.at, source: pool.source },
    };
  }).sort(byScore);
}

/* ---------------- adapters ---------------- */

/** The fields of a pool analysis (server Analysis + service market/tokens, or web/src/api.ts Analysis) the rules read. */
export interface AnalysisLike {
  pool: string;
  fetchedAt: string;
  params: { eps: number; size: number | null; nowSec?: number };
  baselineDepth: number;
  worstDepth: number[];
  naiveDepth: number[];
  quorum: number | null;
  bounds?: { low: number | null; high: number | null } | null;
  scenarioSpread?: { low: number | null; high: number | null; allAgree: boolean } | null;
  robustness?: { holdsFrom: number | null; holdsTo: number | null; margin: number | null; qEpsDown: number | null; qEpsUp: number | null; epsDown: number; epsUp: number } | null;
  lockSchedule?: { now: { worstDepth: number[]; quorum: number | null }; events: Array<{ atSec: number; approximate: boolean; positionsReleased: number; worstDepth: number[]; quorum: number | null }> } | null;
  coalitions: Array<{ k: number; members: Array<{ id: string }> }>;
  controllers: { count: number };
  coverage: { attributedFraction: number; shareReconciliation: { mismatchedBins: number }; traversalViolations?: number };
  status?: { modelExact?: boolean; sdkVerified?: boolean | null; decisiveConfirmed?: boolean | null; transferFeeCapBinds?: boolean | null; numericallyStable?: boolean | null } | null;
  market: { coingecko: { name?: string; reserveUsd?: number | null } | null; soldUsd: number | null; quoteUsd: number | null };
  tokens: { sold: { mint: string; symbol?: string }; quote: { mint: string; symbol?: string } };
}

/** The Strengthen result's fields the rules read (src/architect.ts via /api/architect). */
export interface ArchitectStepLike {
  k: number; status: string; quote: number | null; quorumBefore: number | null; quorumAfter: number | null; allocation: unknown[];
  optimality?: { proven: boolean } | null;
}
export interface ArchitectLike {
  quoteUsd: number | null;
  /** Exit Quorum on the architect's own read (newer responses) */
  quorum?: number | null;
  /** number of permitted bins (newer responses) */
  candidates?: number;
  frontier: ArchitectStepLike[];
  /** steps for k = Q−1, Q, Q+1, Q+3, n (newer responses) */
  targets?: ArchitectStepLike[];
}

const fin = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : x);

/** Confidence of a live pool analysis: verified needs the SDK checks; any attribution gap or failed check reduces it. */
export function analysisConfidence(a: AnalysisLike): { quality: Confidence; note?: string } {
  const s = a.status ?? {};
  const notes: string[] = [];
  if (a.coverage.attributedFraction < 0.95) notes.push(`${fmtPct(a.coverage.attributedFraction)} of side liquidity attributed`);
  if (a.coverage.shareReconciliation.mismatchedBins > 0) notes.push("position shares did not reconcile in every bin");
  if ((a.coverage.traversalViolations ?? 0) > 0) notes.push("bins break price order along the swap path");
  if (s.transferFeeCapBinds) notes.push("a transfer-fee cap binds, so depth is a conservative bound");
  if (s.sdkVerified === false) notes.push("the Meteora SDK disagreed with at least one engine quote");
  if (s.decisiveConfirmed === false) notes.push("the SDK did not confirm the decisive coalitions");
  if (s.modelExact === false) notes.push("the bin model is not exact for this pool");
  if (notes.length) return { quality: "reduced", note: notes.join("; ") };
  return { quality: s.sdkVerified === true && s.modelExact !== false ? "verified" : "model" };
}

export function factInputFromAnalysis(
  a: AnalysisLike,
  extras: { architect?: ArchitectLike | null; link?: PoolFactInput["link"]; sizeUsd?: number } = {},
): PoolFactInput | null {
  const px = a.market.soldUsd;
  if (!px || a.params.size === null) return null;
  const usd = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : x * px);
  const sizeUsd = extras.sizeUsd ?? Math.round(a.params.size * px * 1e6) / 1e6;
  const sold = a.tokens.sold.symbol ?? "token", quote = a.tokens.quote.symbol ?? "quote";
  const range = a.scenarioSpread ?? a.bounds ?? null;
  const conf = analysisConfidence(a);
  const Q = a.quorum;
  let strengthen: PoolFactInput["strengthen"] = null;
  if (extras.architect) {
    const ar = extras.architect;
    let st: ArchitectStepLike | undefined;
    if (ar.targets?.length) {
      // k = Q: the first budget that needs reinforcement (the frontier stops at k = 5, so for Q > 5 it only says "already holds")
      const q = ar.quorum !== undefined ? ar.quorum : Q;
      st = q === null ? undefined : ar.targets.find((t) => t.k === q);
    } else if (Q !== null) {
      const want = Math.max(1, Math.min(5, Q));
      st = ar.frontier.find((f) => f.k === want) ?? ar.frontier[0];
    }
    const qUsd = ar.quoteUsd;
    if (st) strengthen = {
      k: st.k, status: st.status, costUsd: st.quote === null || !qUsd ? null : st.quote * qUsd,
      quorumBefore: st.quorumBefore, quorumAfter: st.quorumAfter, bins: st.allocation.length,
      candidates: ar.candidates ?? null, proven: st.optimality ? st.optimality.proven : null,
    };
  }
  const ls = a.lockSchedule;
  const nowSec = a.params.nowSec ?? Date.parse(a.fetchedAt) / 1000;
  const w1 = a.coalitions.find((c) => c.k === 1)?.members[0]?.id ?? null;
  return {
    pool: a.pool,
    name: a.market.coingecko?.name ?? `${sold} / ${quote}`,
    sold,
    source: extras.link?.recorded ? "recorded" : "live",
    at: a.fetchedAt,
    sizeUsd,
    eps: a.params.eps,
    reserveUsd: fin(a.market.coingecko?.reserveUsd),
    depthUsd: usd(a.baselineDepth),
    worstUsd: a.worstDepth.map(usd),
    naiveUsd: a.naiveDepth.map(usd),
    quorum: Q,
    quorumRange: range ? { low: fin(range.low), high: fin(range.high) } : null,
    largestLpKMax: a.naiveDepth.length - 1,
    controllers: a.controllers.count,
    worst1Member: w1,
    robustness: a.robustness ? {
      holdsFromUsd: usd(a.robustness.holdsFrom), holdsToUsd: usd(a.robustness.holdsTo), margin: fin(a.robustness.margin),
      qEpsDown: a.robustness.qEpsDown, qEpsUp: a.robustness.qEpsUp, epsDown: a.robustness.epsDown, epsUp: a.robustness.epsUp,
      numericallyStable: a.status?.numericallyStable ?? null,
    } : null,
    locks: ls ? {
      nowSec, nowQuorum: ls.now.quorum, nowWorst1Usd: usd(ls.now.worstDepth[1]),
      events: ls.events.map((e) => ({ atSec: e.atSec, approximate: e.approximate, positionsReleased: e.positionsReleased, quorum: e.quorum, worst1Usd: usd(e.worstDepth[1]) })),
    } : null,
    strengthen,
    quality: conf.quality,
    qualityNote: conf.note,
    link: extras.link,
  };
}

/** A live-scan row (/api/compare, src/service.ts summarize). */
export interface CompareRowLike {
  pool: string; name?: string | null; sold?: string; quote?: string; reserveUsd?: number | null;
  controllers?: number; baselineDepthUsd?: number | null; worst1DepthUsd?: number | null; worst2DepthUsd?: number | null; naive1DepthUsd?: number | null;
  quorum?: number | null; bounds?: { low: number | null; high: number | null } | null;
  largestLpQuorum?: number | null; largestLpKMax?: number; worst1Member?: string | null;
  attributedFraction?: number; reconciled?: boolean; fetchedAt?: string; error?: string;
}

export function factInputFromCompareRow(r: CompareRowLike, scen: { sizeUsd: number; eps: number; at?: string | null }): PoolFactInput | null {
  if (r.error || r.quorum === undefined || !isNum(r.baselineDepthUsd)) return null;
  const reduced = r.reconciled === false || (r.attributedFraction !== undefined && r.attributedFraction < 0.95);
  const sold = r.sold ?? r.name?.split("/")[0]?.trim() ?? "token";
  return {
    pool: r.pool,
    name: r.sold && r.quote ? `${r.sold} / ${r.quote}` : r.name ?? r.pool.slice(0, 6),
    sold,
    source: "scan",
    at: r.fetchedAt ?? scen.at ?? null,
    sizeUsd: scen.sizeUsd, eps: scen.eps,
    reserveUsd: fin(r.reserveUsd),
    depthUsd: r.baselineDepthUsd,
    worstUsd: [r.baselineDepthUsd, fin(r.worst1DepthUsd), fin(r.worst2DepthUsd)],
    naiveUsd: [r.baselineDepthUsd, fin(r.naive1DepthUsd)],
    quorum: r.quorum,
    quorumRange: r.bounds ? { low: fin(r.bounds.low), high: fin(r.bounds.high) } : null,
    ...(r.largestLpQuorum !== undefined ? { largestLpQ: r.largestLpQuorum, largestLpKMax: r.largestLpKMax } : { largestLpKMax: 1 }),
    controllers: r.controllers,
    worst1Member: r.worst1Member ?? null,
    quality: reduced ? "reduced" : "model",
    qualityNote: reduced ? (r.reconciled === false ? "position shares did not reconcile in every bin" : `${fmtPct(r.attributedFraction)} of side liquidity attributed`) : undefined,
  };
}

/** A row of reports/panel-latest.json (/api/panel-latest). */
export interface PanelPoolLike { pool: string; name: string; reserveUsd: number | null; depthUsd?: number; worst1Usd?: number | null; q?: number | null; kMax?: number; largestLpQ?: number | null; controllers?: number; error?: string }

export function factInputFromPanelPool(p: PanelPoolLike, panel: { cycle: string; sizeUsd: number; eps: number }): PoolFactInput | null {
  if (p.error || p.q === undefined || !isNum(p.depthUsd)) return null;
  return {
    pool: p.pool, name: p.name, source: "panel", at: panel.cycle,
    sizeUsd: panel.sizeUsd, eps: panel.eps,
    reserveUsd: fin(p.reserveUsd),
    depthUsd: p.depthUsd,
    worstUsd: [p.depthUsd, fin(p.worst1Usd)],
    naiveUsd: null,
    quorum: p.q,
    // the collector's largest-LP curve stops at kMax; null there means "no break within kMax"
    ...(p.largestLpQ !== undefined ? { largestLpQ: p.largestLpQ, largestLpKMax: p.kMax ?? 0 } : {}),
    controllers: p.controllers,
    quality: "model",
  };
}

/** Panel rows → inputs, dropping rows without a result. */
export function panelInputs(panel: { cycle: string; sizeUsd: number; eps: number; pools: PanelPoolLike[] }): PoolFactInput[] {
  return panel.pools.map((p) => factInputFromPanelPool(p, panel)).filter((x): x is PoolFactInput => x !== null);
}
