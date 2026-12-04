/**
 * Plain-language scenarios over the collector panel (#/monitor, "Ask the panel").
 *
 * A deterministic parser: "sell $5k within 3% surviving 2 withdrawals", "pools where one wallet breaks
 * a $2k sale", "USDC pools over $100k liquidity that fail now". Every phrase it used is listed with
 * the meaning it took, and every word it did not use is listed too: as filler (show, me, pools…) or
 * as ignored. Nothing is dropped silently.
 *
 * The panel holds one scenario per pool ($2,000 within 5 %): Q, the depth with everyone present (R₀)
 * and after the worst single withdrawal (R₁). For another sale size or discount, the panel still
 * answers when monotonicity settles it (R_k grows with ε and falls with k; Q falls with size and grows
 * with ε), and otherwise says "needs a live read" rather than guessing.
 */
import type { PanelLatest, PanelPool } from "./api.js";

export type Mode =
  /** the sale survives any k withdrawals: Q > k (k = 0: it fits now) */
  | { kind: "survive"; k: number }
  /** exactly k withdrawals break it: it survives k − 1 but not k (Q = k) */
  | { kind: "breaks-exactly"; k: number }
  /** it fits now but some set of at most k withdrawals breaks it (1 ≤ Q ≤ k) */
  | { kind: "breaks-within"; k: number }
  /** it does not fit even with every LP present (Q = 0) */
  | { kind: "fails-now" };

export interface ParsedScenario {
  input: string;
  sizeUsd: number; eps: number; mode: Mode;
  reserveMin: number | null; reserveMax: number | null;
  lpMin: number | null; lpMax: number | null;
  quote: string | null;
  /** phrases used, in the order they appear, with the meaning taken */
  understood: Array<{ text: string; meaning: string }>;
  /** what was assumed because the phrase did not say it */
  defaults: string[];
  filler: string[];
  ignored: string[];
  warnings: string[];
}

const NUM_WORDS: Record<string, number> = { zero: 0, no: 0, one: 1, a: 1, an: 1, single: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const FILLER = new Set(["show", "me", "find", "list", "give", "which", "what", "where", "pools", "pool", "that", "the", "a", "an", "of", "for", "with", "and", "to", "in", "on", "i", "can", "could", "my", "is", "are", "be", "it", "its", "any", "all", "there", "where", "whose", "when", "if", "still", "token", "tokens", "sale", "please", "by", "at", "or", "have", "has", "just", "only", "than", "do", "does"]);

const NUM = String.raw`\b(\d[\d,]*(?:\.\d+)?|zero|no|one|a|an|single|two|three|four|five|six|seven|eight|nine|ten)\b`;
const MONEY = String.raw`\$\s?(\d[\d,]*(?:\.\d+)?)\s?(k|m|thousand|million)?\b|\b(\d[\d,]*(?:\.\d+)?)\s?(k|m|thousand|million)\b|\b(\d[\d,]*(?:\.\d+)?)\s?(?:usd|dollars?)\b`;

const toNum = (s: string): number | null => {
  const t = s.toLowerCase();
  if (t in NUM_WORDS) return NUM_WORDS[t];
  const v = parseFloat(t.replace(/,/g, ""));
  return Number.isFinite(v) ? v : null;
};
function moneyOf(m: RegExpMatchArray | string[]): number | null {
  const [num, suf] = m[1] !== undefined ? [m[1], m[2]] : m[3] !== undefined ? [m[3], m[4]] : [m[5], undefined];
  if (num === undefined) return null;
  const v = parseFloat(num.replace(/,/g, ""));
  if (!Number.isFinite(v)) return null;
  const s = (suf ?? "").toLowerCase();
  return s === "k" || s === "thousand" ? v * 1e3 : s === "m" || s === "million" ? v * 1e6 : v;
}
const usdText = (x: number) => (x >= 1e6 ? `$${+(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${+(x / 1e3).toFixed(1)}K` : `$${x}`);
const pctText = (x: number) => `${+(x * 100).toFixed(2)} %`;

export const PANEL_SIZE_DEFAULT = 2000;
export const PANEL_EPS_DEFAULT = 0.05;

/**
 * Parse a phrase. The rules run in a fixed order over the lower-cased text; each match marks its
 * characters used, so a later rule never re-reads them. The leftovers are split into words.
 */
export function parseScenario(input: string, defaults: { sizeUsd: number; eps: number } = { sizeUsd: PANEL_SIZE_DEFAULT, eps: PANEL_EPS_DEFAULT }): ParsedScenario {
  const text = String(input ?? "").slice(0, 300);
  const low = text.toLowerCase();
  const used = new Array<boolean>(low.length).fill(false);
  const found: Array<{ at: number; text: string; meaning: string }> = [];
  const warnings: string[] = [];
  let sizeUsd: number | null = null, eps: number | null = null, mode: Mode | null = null;
  let reserveMin: number | null = null, reserveMax: number | null = null, lpMin: number | null = null, lpMax: number | null = null, quote: string | null = null;

  const rule = (re: RegExp, on: (m: RegExpExecArray) => string | null) => {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    let m: RegExpExecArray | null;
    while ((m = g.exec(low)) !== null) {
      if (m[0].length === 0) { g.lastIndex++; continue; }
      if (used.slice(m.index, m.index + m[0].length).some(Boolean)) continue;
      const meaning = on(m);
      if (meaning === null) continue;
      for (let i = m.index; i < m.index + m[0].length; i++) used[i] = true;
      found.push({ at: m.index, text: text.slice(m.index, m.index + m[0].length).trim(), meaning });
    }
  };
  const setMode = (m: Mode, phrase: string) => {
    if (mode && JSON.stringify(mode) !== JSON.stringify(m)) warnings.push(`Two conditions on withdrawals; "${phrase}" replaced the earlier one.`);
    mode = m;
  };
  const setSize = (v: number, phrase: string) => {
    if (sizeUsd !== null && sizeUsd !== v) warnings.push(`Two sale sizes; "${phrase}" (${usdText(v)}) replaced ${usdText(sizeUsd)}.`);
    sizeUsd = v;
  };

  // 1. liquidity / reserve bounds: "over $100k liquidity", "liquidity above 50k", "$100k+ reserves"
  const LIQ = String.raw`(?:liquidity|reserves?|tvl)\b`;
  const MORE = String.raw`(?:over|above|more than|at least|greater than|>=?|min(?:imum)?)`;
  const LESS = String.raw`(?:under|below|less than|at most|<=?|max(?:imum)?)`;
  const liq = (dir: "min" | "max", v: number | null) => {
    if (v === null) return null;
    if (dir === "min") reserveMin = v; else reserveMax = v;
    return `CoinGecko-reported reserve ${dir === "min" ? "at least" : "at most"} ${usdText(v)} (both sides of the pool, before any withdrawal)`;
  };
  rule(new RegExp(String.raw`(?:${LIQ}\s+(?:of\s+)?)?${MORE}\s+(?:${MONEY})\+?\s*(?:in\s+|of\s+)?${LIQ}`), (m) => liq("min", moneyOf(m)));
  rule(new RegExp(String.raw`(?:${LIQ}\s+(?:of\s+)?)?${LESS}\s+(?:${MONEY})\s*(?:in\s+|of\s+)?${LIQ}`), (m) => liq("max", moneyOf(m)));
  rule(new RegExp(String.raw`${LIQ}\s+(?:of\s+)?${MORE}\s+(?:${MONEY})`), (m) => liq("min", moneyOf(m)));
  rule(new RegExp(String.raw`${LIQ}\s+(?:of\s+)?${LESS}\s+(?:${MONEY})`), (m) => liq("max", moneyOf(m)));
  rule(new RegExp(String.raw`(?:${MONEY})\+\s*(?:in\s+|of\s+)?${LIQ}|(?:${MONEY})\s+(?:in\s+|of\s+)?${LIQ}`), (m) => {
    const v = moneyOf(m) ?? moneyOf(m.slice(5));
    return liq("min", v);
  });

  // 2. LP count: "fewer than 5 LPs", "at least 10 liquidity providers"
  const LPS = String.raw`(?:lps?|liquidity providers?|providers?)\b`;
  rule(new RegExp(String.raw`(?:fewer than|less than|under|below)\s+${NUM}\s+${LPS}`), (m) => { const v = toNum(m[1]); if (v === null) return null; lpMax = v - 1; return `at most ${v - 1} LP wallets (controllers)`; });
  rule(new RegExp(String.raw`(?:at most|no more than|max(?:imum)?)\s+${NUM}\s+${LPS}`), (m) => { const v = toNum(m[1]); if (v === null) return null; lpMax = v; return `at most ${v} LP wallets (controllers)`; });
  rule(new RegExp(String.raw`(?:more than|over|above)\s+${NUM}\s+${LPS}`), (m) => { const v = toNum(m[1]); if (v === null) return null; lpMin = v + 1; return `at least ${v + 1} LP wallets (controllers)`; });
  rule(new RegExp(String.raw`(?:at least|min(?:imum)?)\s+${NUM}\s+${LPS}`), (m) => { const v = toNum(m[1]); if (v === null) return null; lpMin = v; return `at least ${v} LP wallets (controllers)`; });

  // 3. breaking conditions
  const WALLETS = String.raw`(?:wallets?|withdrawals?|lps?|exits?|liquidity providers?|providers?)\b`;
  rule(new RegExp(String.raw`(?:fails?|breaks?|broken|impossible|can'?t sell|cannot sell)\s+(?:already\s+)?(?:now|already|today|with (?:every|all) lps? (?:present|in place)|with no withdrawals?)|already (?:fails?|breaks?|broken)|no withdrawals? (?:needed|required)`), () => {
    setMode({ kind: "fails-now" }, "fails now"); return "the sale does not fit even with every LP present (Q = 0)";
  });
  rule(new RegExp(String.raw`(?:at most|up to|no more than|or fewer)\s+${NUM}\s+${WALLETS}\s+(?:can\s+|could\s+|would\s+)?(?:breaks?|kills?|stops?|blocks?)\b|${NUM}\s+${WALLETS}\s+or\s+(?:fewer|less)\s+(?:can\s+|could\s+)?(?:breaks?|kills?|stops?)\b`), (m) => {
    const v = toNum(m[1] ?? m[2]); if (v === null || v < 1) return null;
    setMode({ kind: "breaks-within", k: v }, m[0]); return `it fits now, and some ${v === 1 ? "single withdrawal" : `set of at most ${v} withdrawals`} breaks it (1 ≤ Q ≤ ${v})`;
  });
  rule(new RegExp(String.raw`${NUM}\s+${WALLETS}\s+(?:alone\s+)?(?:can\s+|could\s+|would\s+)?(?:breaks?|kills?|stops?|blocks?|sinks?)\b|(?:breaks?|broken)\s+(?:by|after)\s+${NUM}\s+${WALLETS}`), (m) => {
    const v = toNum(m[1] ?? m[2]); if (v === null || v < 1) return null;
    setMode({ kind: "breaks-exactly", k: v }, m[0]); return v === 1
      ? "the sale fits now, and the worst single withdrawal breaks it (Q = 1)"
      : `the sale survives any ${v - 1} withdrawal${v === 2 ? "" : "s"}, and the worst ${v} break it (Q = ${v})`;
  });
  rule(new RegExp(String.raw`(?:surviv(?:e|es|ing)|withstand(?:s|ing)?|resist(?:s|ing)?|hold(?:s|ing)? (?:up )?(?:after|through)|after|despite)\s+(?:any\s+|the\s+worst\s+)?${NUM}\s+(?:lp\s+|worst\s+)?${WALLETS}|(?:survives?|surviving) (?:any|a) (?:single )?(?:lp )?(?:withdrawal|exit)`), (m) => {
    const v = m[1] !== undefined ? toNum(m[1]) : 1; if (v === null) return null;
    setMode({ kind: "survive", k: v }, m[0]); return `the sale survives any ${v} withdrawal${v === 1 ? "" : "s"} (Q > ${v})`;
  });
  rule(/\b(?:fits?|works?|possible|sellable)\s+(?:now|today)\b|\bwith (?:every|all) lps? (?:present|in place)\b/, () => {
    setMode({ kind: "survive", k: 0 }, "fits now"); return "the sale fits with every LP present (Q ≥ 1)";
  });

  // 4. discount: "within 3%", "3% discount", "under 50 bps", "max 2.5 percent"
  const setEps = (v: number, phrase: string) => {
    if (!(v > 0 && v < 1)) { warnings.push(`"${phrase}" is not a usable discount (it must be between 0 % and 100 %).`); return null; }
    if (eps !== null && eps !== v) warnings.push(`Two discounts; "${phrase}" replaced ${pctText(eps)}.`);
    eps = v; return `max average discount ${pctText(v)}`;
  };
  rule(/(?:within|under|below|at most|max(?:imum)?|less than|no more than|up to)?\s*(\d+(?:\.\d+)?)\s?(?:%|percent|pct)(?:\s+(?:average\s+|avg\.?\s+)?(?:discount|slippage|price impact|haircut))?/, (m) => setEps(parseFloat(m[1]) / 100, m[0].trim()));
  rule(/(?:within|under|below|at most|max(?:imum)?|less than|up to)?\s*(\d+(?:\.\d+)?)\s?(?:bps|bp|basis points?)(?:\s+(?:discount|slippage))?/, (m) => setEps(parseFloat(m[1]) / 10_000, m[0].trim()));

  // 5. sale size: "sell $5k", "a $2,000 sale", "selling 10k", or any remaining amount of money
  rule(new RegExp(String.raw`(?:sell(?:ing)?|exit(?:ing)?|dump(?:ing)?|unload(?:ing)?)\s+(?:${MONEY})(?:\s+(?:of|worth))?|(?:${MONEY})\s+(?:sale|sell|exit|order)`), (m) => {
    const v = moneyOf(m) ?? moneyOf(m.slice(5)); if (v === null || !(v > 0)) return null;
    setSize(v, m[0].trim()); return `sale size ${usdText(v)}`;
  });
  rule(new RegExp(MONEY), (m) => {
    const v = moneyOf(m); if (v === null || !(v > 0)) return null;
    setSize(v, m[0].trim()); return `sale size ${usdText(v)} (an amount on its own is read as the sale)`;
  });

  // 6. quote token: "USDC pools", "quoted in SOL", "against USDT"
  rule(/\b(?:quoted in|against|paired with|in)\s+(usdc|usdt|sol)\b|\b(usdc|usdt|sol)\s+(?:pools?|pairs?|quoted)\b/, (m) => {
    const t = (m[1] ?? m[2]).toUpperCase(); quote = t; return `pools quoted in ${t}`;
  });

  // leftovers
  const filler: string[] = [], ignored: string[] = [];
  const rest = low.split("").map((c, i) => (used[i] ? " " : c)).join("");
  const re = /[a-z0-9$%.,'’+\-]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rest)) !== null) {
    const w = m[0].replace(/^[.,'’\-]+|[.,'’\-]+$/g, "");
    if (!w) continue;
    const orig = text.slice(m.index, m.index + m[0].length).replace(/^[.,'’\-]+|[.,'’\-]+$/g, "");
    (FILLER.has(w) ? filler : ignored).push(orig);
  }

  const dflt: string[] = [];
  if (sizeUsd === null) dflt.push(`sale size ${usdText(defaults.sizeUsd)} (the panel's scenario; no amount given)`);
  if (eps === null) dflt.push(`max average discount ${pctText(defaults.eps)} (the panel's scenario; no discount given)`);
  if (mode === null) dflt.push("the sale fits with every LP present (no condition on withdrawals given)");
  return {
    input: text,
    sizeUsd: sizeUsd ?? defaults.sizeUsd, eps: eps ?? defaults.eps, mode: mode ?? { kind: "survive", k: 0 },
    reserveMin, reserveMax, lpMin, lpMax, quote,
    understood: found.sort((a, b) => a.at - b.at).map(({ text, meaning }) => ({ text, meaning })),
    defaults: dflt, filler, ignored, warnings,
  };
}

/* ---------------- answering from the panel ---------------- */

/** three-valued: true, false, or not settled by the panel */
export type Tri = boolean | null;
const and = (a: Tri, b: Tri): Tri => (a === false || b === false ? false : a === null || b === null ? null : true);
const not = (a: Tri): Tri => (a === null ? null : !a);

/**
 * Does a sale of sizeUsd within eps survive any k withdrawals, i.e. R_k(eps) ≥ size, from one panel row?
 * The row gives, at (S₀, ε₀): R₀ = depthUsd, R₁ = worst1Usd and Q₀ (R_{Q₀−1} ≥ S₀ > R_{Q₀}).
 * R_k is non-increasing in k and non-decreasing in ε, so values at ε₀ bound it from below for ε ≥ ε₀
 * and from above for ε ≤ ε₀. Anything they do not settle is null.
 */
export function survives(row: PanelPool, panel: { sizeUsd: number; eps: number }, sizeUsd: number, eps: number, k: number): Tri {
  const S0 = panel.sizeUsd, e0 = panel.eps;
  const D0 = row.depthUsd ?? null, D1 = row.worst1Usd ?? null, q = row.q;
  // lower bound L (R_k(ε₀) ≥ L) and upper bound: R_k(ε₀) ≤ U, or < S₀ when the quorum says so
  let L: number | null = null;
  if (k === 0 && D0 !== null) L = D0;
  else if (k === 1 && D1 !== null) L = D1;
  else if (q === null || (typeof q === "number" && q > k)) L = S0;
  let U = Infinity;
  if (D0 !== null) U = Math.min(U, D0);
  if (k >= 1 && D1 !== null) U = Math.min(U, D1);
  const belowS0 = typeof q === "number" && q <= k; // R_k(ε₀) < S₀
  const yesAt0 = L !== null && L >= sizeUsd;
  const noAt0 = U < sizeUsd || (belowS0 && sizeUsd >= S0);
  const same = Math.abs(eps - e0) < 1e-9;
  if (yesAt0 && (same || eps > e0)) return true;
  if (noAt0 && (same || eps < e0)) return false;
  return null;
}

export interface PanelMatch {
  row: PanelPool;
  verdict: Tri;
  /** why, in a few words */
  why: string;
}
export interface PanelAnswer {
  scenario: ParsedScenario;
  /** true when the scenario is the panel's own ($2,000 within 5 %): every answer is exact */
  panelScenario: boolean;
  matches: PanelMatch[]; undetermined: PanelMatch[];
  filteredOut: number; errors: number; total: number;
}

function modeVerdict(row: PanelPool, panel: PanelLatest, s: ParsedScenario): Tri {
  const sv = (k: number) => survives(row, panel, s.sizeUsd, s.eps, k);
  const m = s.mode;
  if (m.kind === "survive") return sv(m.k);
  if (m.kind === "fails-now") return not(sv(0));
  if (m.kind === "breaks-exactly") return and(sv(m.k - 1), not(sv(m.k)));
  return and(sv(0), not(sv(m.k)));
}

export function modeText(m: Mode): string {
  if (m.kind === "survive") return m.k === 0 ? "fits with every LP present" : `survives any ${m.k} withdrawal${m.k === 1 ? "" : "s"}`;
  if (m.kind === "fails-now") return "fails even with every LP present";
  if (m.kind === "breaks-exactly") return `breaks after exactly ${m.k} withdrawal${m.k === 1 ? "" : "s"}`;
  return `fits now but breaks within ${m.k} withdrawal${m.k === 1 ? "" : "s"}`;
}

export function answerFromPanel(s: ParsedScenario, panel: PanelLatest): PanelAnswer {
  const panelScenario = Math.abs(s.sizeUsd - panel.sizeUsd) < 1e-9 && Math.abs(s.eps - panel.eps) < 1e-9;
  const matches: PanelMatch[] = [], undetermined: PanelMatch[] = [];
  let filteredOut = 0, errors = 0;
  for (const row of panel.pools) {
    if (row.error || row.q === undefined) { errors++; continue; }
    const r = row.reserveUsd;
    if (s.reserveMin !== null && !(r != null && r >= s.reserveMin)) { filteredOut++; continue; }
    if (s.reserveMax !== null && !(r != null && r <= s.reserveMax)) { filteredOut++; continue; }
    const c = row.controllers;
    if (s.lpMin !== null && !(c != null && c >= s.lpMin)) { filteredOut++; continue; }
    if (s.lpMax !== null && !(c != null && c <= s.lpMax)) { filteredOut++; continue; }
    if (s.quote && !new RegExp(`/\\s*${s.quote}\\s*$`, "i").test(row.name)) { filteredOut++; continue; }
    const v = modeVerdict(row, panel, s);
    if (v === true) matches.push({ row, verdict: v, why: panelScenario ? `Q = ${row.q ?? "∞"} at the panel's scenario` : "settled by the panel's bounds" });
    else if (v === null) undetermined.push({ row, verdict: v, why: "needs a live read" });
  }
  const byRisk = (a: PanelMatch, b: PanelMatch) => (b.row.reserveUsd ?? 0) - (a.row.reserveUsd ?? 0);
  matches.sort(byRisk); undetermined.sort(byRisk);
  return { scenario: s, panelScenario, matches, undetermined, filteredOut, errors, total: panel.pools.length };
}

export const EXAMPLES = [
  "pools where one wallet breaks a $2k sale",
  "sell $5k within 3% surviving 2 withdrawals",
  "over $100k liquidity that fails now",
  "USDC pools where 2 wallets or fewer can break a $1,000 sale",
];
