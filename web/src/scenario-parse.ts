/**
 * Plain-language scenarios over the collector panel (#/monitor, "Ask the panel").
 *
 * A deterministic parser: "sell $5k within 3% surviving 2 withdrawals", "pools where one wallet breaks
 * a $2k sale", "USDC pools over $100k liquidity that fail now". Every phrase it used is listed with
 * the meaning it took, and every word it did not use is listed too: as filler (show, me, pools…) or
 * as ignored. Nothing is dropped silently.
 *
 * Conditions on withdrawals are read as one of three things about Q, the smallest number of LP
 * withdrawals that makes the sale impossible: at most k ("2 wallets can break it": some coalition of
 * at most two does, Q ≤ 2), exactly k ("exactly two", "the minimum is two", "it takes two": Q = 2)
 * and survives k (Q > k). Several conditions hold together, so "survives one but fails after two"
 * is Q = 2. Where a phrase could carry either of the first two readings and the choice changes the
 * answer, the reading taken is stated and the other is offered as a reworded input.
 *
 * "or" is not supported: everything from a free-standing "or" on is listed as not read, with a warning.
 *
 * The panel holds one scenario per pool ($2,000 within 5 %): Q, the depth with everyone present (R₀)
 * and after the worst single withdrawal (R₁). For another sale size or discount, the panel still
 * answers when monotonicity settles it (R_{k+1}(ε) ≤ R_k(ε), and R_k grows with ε), and otherwise
 * says "needs a live read" rather than guessing.
 */
import type { PanelLatest, PanelPool } from "./api.js";

/**
 * How one phrase constrains Q. "2 wallets can break it" only says that some coalition of at most two
 * breaks it (Q ≤ 2): a pool where one wallet already breaks it satisfies that too.
 */
export type Reading =
  /** some set of at most k withdrawals breaks the sale: Q ≤ k (this includes Q = 0, already failing) */
  | "at-most"
  /** the worst k withdrawals break it and no k − 1 do: Q = k (k = 0: it fails now) */
  | "exactly"
  /** the sale survives any k withdrawals: Q > k (k = 0: it fits now) */
  | "survives";

export interface Condition { reading: Reading; k: number; text: string }

/** The range of Q that every condition allows together, in the plainest form that states it. */
export type Mode =
  /** Q > k (k = 0: it fits now) */
  | { kind: "survive"; k: number }
  /** Q = k, k ≥ 1 */
  | { kind: "exactly"; k: number }
  /** Q ≤ k */
  | { kind: "at-most"; k: number }
  /** lo ≤ Q ≤ hi, from two conditions together ("fits now and 2 wallets can break it") */
  | { kind: "between"; lo: number; hi: number }
  /** Q = 0: it does not fit even with every LP present */
  | { kind: "fails-now" }
  /** the conditions contradict each other: no Q satisfies them */
  | { kind: "none" };

export interface ParsedScenario {
  input: string;
  sizeUsd: number; eps: number;
  /** Q ∈ [qMin, qMax]; qMax null means no upper bound (Q may be ∞) */
  qMin: number; qMax: number | null;
  /** the same range, stated plainly */
  mode: Mode;
  /** the conditions on withdrawals, in the order they appear */
  conditions: Condition[];
  reserveMin: number | null; reserveMax: number | null;
  lpMin: number | null; lpMax: number | null;
  quote: string | null;
  /**
   * Phrases used, in the order they appear, with the meaning taken. A condition on withdrawals also
   * carries its reading ("at most 2 (Q ≤ 2)"). When the phrase could also carry the other reading and
   * that would change the answer, alt is the same input reworded to take it, for one click.
   */
  understood: Array<{ text: string; meaning: string; reading?: string; alt?: { label: string; input: string } }>;
  /** what was assumed because the phrase did not say it */
  defaults: string[];
  filler: string[];
  ignored: string[];
  /** the part from a free-standing "or" on, which is not read (a warning says so); "" when there is none */
  notRead: string;
  warnings: string[];
}

const NUM_WORDS: Record<string, number> = { zero: 0, no: 0, one: 1, a: 1, an: 1, single: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const FILLER = new Set(["show", "me", "find", "list", "give", "which", "what", "where", "pools", "pool", "that", "the", "a", "an", "of", "for", "with", "and", "but", "to", "in", "on", "i", "can", "could", "my", "is", "are", "be", "it", "its", "any", "all", "there", "where", "whose", "when", "if", "still", "token", "tokens", "sale", "please", "by", "at", "have", "has", "just", "only", "than", "do", "does"]);

const NUM = String.raw`\b(\d[\d,]*(?:\.\d+)?|zero|no|one|a|an|single|two|three|four|five|six|seven|eight|nine|ten)\b`;
/** a count standing alone ("survives one but fails after two"): no a/an/no, and not an amount or a percentage */
const NUM_ALONE = String.raw`\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b(?!\s?(?:%|percent|pct|bps?\b|basis|thousand|million|usd|dollars?|\$))`;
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
const wd = (k: number) => `${k} withdrawal${k === 1 ? "" : "s"}`;
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const PANEL_SIZE_DEFAULT = 2000;
export const PANEL_EPS_DEFAULT = 0.05;

/** Q ∈ [lo, hi] allowed by every condition together; no condition at all means "it fits now" */
function rangeOf(cs: ReadonlyArray<Pick<Condition, "reading" | "k">>): { lo: number; hi: number | null } {
  if (cs.length === 0) return { lo: 1, hi: null };
  let lo = 0, hi: number | null = null;
  for (const c of cs) {
    if (c.reading === "survives") lo = Math.max(lo, c.k + 1);
    else {
      hi = hi === null ? c.k : Math.min(hi, c.k);
      if (c.reading === "exactly") lo = Math.max(lo, c.k);
    }
  }
  return { lo, hi };
}

function modeOf(lo: number, hi: number | null): Mode {
  if (hi === null) return { kind: "survive", k: Math.max(0, lo - 1) };
  if (lo > hi) return { kind: "none" };
  if (hi === 0) return { kind: "fails-now" };
  if (lo === hi) return { kind: "exactly", k: hi };
  if (lo === 0) return { kind: "at-most", k: hi };
  return { kind: "between", lo, hi };
}

function readingText(c: Pick<Condition, "reading" | "k">): string {
  if (c.reading === "at-most") return `at most ${c.k} (Q ≤ ${c.k})`;
  if (c.reading === "exactly") return c.k === 0 ? "fails now (Q = 0)" : `exactly ${c.k} (Q = ${c.k})`;
  return c.k === 0 ? "fits now (Q ≥ 1)" : `survives ${c.k} (Q > ${c.k})`;
}
function conditionMeaning(c: Pick<Condition, "reading" | "k">): string {
  if (c.reading === "at-most") return c.k === 1
    ? "some single withdrawal breaks the sale, or it already fails with every LP present"
    : `some set of at most ${wd(c.k)} breaks the sale, or it already fails with every LP present`;
  if (c.reading === "exactly") return c.k === 0
    ? "the sale does not fit even with every LP present"
    : c.k === 1 ? "the sale fits now, and the worst single withdrawal breaks it"
      : `the sale survives any ${wd(c.k - 1)}, and the worst ${c.k} break it`;
  return c.k === 0 ? "the sale fits with every LP present" : `the sale survives any ${wd(c.k)}`;
}

/**
 * Parse a phrase. The rules run in a fixed order over the lower-cased text; each match marks its
 * characters used, so a later rule never re-reads them. The leftovers are split into words.
 */
export function parseScenario(input: string, defaults: { sizeUsd: number; eps: number } = { sizeUsd: PANEL_SIZE_DEFAULT, eps: PANEL_EPS_DEFAULT }): ParsedScenario {
  const full = String(input ?? "").slice(0, 300);
  const warnings: string[] = [];
  // "or" would make a disjunction, which the panel query cannot hold: read the part before it only,
  // and say so. "2 wallets or fewer" is not a disjunction.
  const orM = /\bor\b(?!\s+(?:fewer|less)\b)/i.exec(full);
  const text = orM ? full.slice(0, orM.index) : full;
  const notRead = orM ? full.slice(orM.index).trim() : "";
  if (orM) warnings.push(`"or" is not supported, so only the first condition is read${text.trim() ? ` ("${text.trim()}")` : ""}; "${notRead}" is not read. Ask one alternative at a time.`);

  const low = text.toLowerCase();
  const used = new Array<boolean>(low.length).fill(false);
  const found: Array<{ at: number; text: string; meaning: string }> = [];
  let sizeUsd: number | null = null, eps: number | null = null;
  let reserveMin: number | null = null, reserveMax: number | null = null, lpMin: number | null = null, lpMax: number | null = null, quote: string | null = null;
  const conds: Array<Condition & { at: number; ambiguous: boolean; numAt: number }> = [];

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

  // 3. conditions on withdrawals, each read as at most k, exactly k or survives k
  const WALLETS = String.raw`(?:wallets?|withdrawals?|lps?|exits?|liquidity providers?|providers?)\b`;
  const BREAKV = String.raw`(?:break|kill|stop|block|sink)s?\b`;
  const BREAK_INF = String.raw`(?:break|kill|stop|block|sink)(?:\s+(?:it|the sale))?\b`;
  const MODAL = String.raw`(?:can\s+|could\s+|would\s+|will\s+)?`;
  const COUNT = String.raw`(?:${NUM}\s+${WALLETS}|${NUM_ALONE})`;
  /**
   * A condition rule. k is opts.k when the phrase has no count ("fails now"), else the first group that
   * matched (a missing one reads as 1: "survives a withdrawal") plus opts.shift; minN is the smallest
   * count the phrase may name.
   */
  const cond = (re: RegExp, reading: Reading, opts: { ambiguous?: boolean; minN?: number; shift?: number; k?: number } = {}) =>
    rule(re, (m) => {
      const g = opts.k !== undefined ? undefined : m.slice(1).find((x) => x !== undefined);
      const n = opts.k !== undefined ? opts.k : g === undefined ? 1 : toNum(g);
      if (n === null || !Number.isInteger(n) || (opts.k === undefined && n < (opts.minN ?? 1))) return null;
      const k = opts.k !== undefined ? opts.k : n + (opts.shift ?? 0);
      const off = g === undefined ? 0 : Math.max(0, m[0].search(new RegExp(String.raw`\b${escRe(g)}\b`)));
      conds.push({ reading, k, text: text.slice(m.index, m.index + m[0].length).trim(), at: m.index, ambiguous: !!opts.ambiguous, numAt: m.index + off });
      return conditionMeaning({ reading, k });
    });

  // fails now: exactly 0
  cond(new RegExp(String.raw`(?:fails?|breaks?|broken|impossible|can'?t sell|cannot sell)\s+(?:already\s+)?(?:now|already|today|with (?:every|all) lps? (?:present|in place)|with no withdrawals?)|already (?:fails?|breaks?|broken)|no withdrawals? (?:needed|required)`), "exactly", { k: 0 });
  // "needs at least two withdrawals to break it": no single one does, Q ≥ 2, so it survives 1
  cond(new RegExp(String.raw`(?:needs?|requires?|takes?)\s+at\s+least\s+${COUNT}(?:\s+to\s+${BREAK_INF})?`), "survives", { shift: -1 });
  // exactly: "exactly two withdrawals", "breaks after exactly two", "it takes two", "the minimum is two wallets", "Q = 2"
  cond(new RegExp(String.raw`(?:${BREAKV}|broken|fails?)\s+(?:by|after|at|with)\s+exactly\s+${COUNT}`), "exactly");
  cond(new RegExp(String.raw`(?:it\s+)?(?:takes?|needs?|requires?)\s+exactly\s+${COUNT}(?:\s+to\s+${BREAK_INF})?`), "exactly");
  cond(new RegExp(String.raw`exactly\s+(?:${NUM}\s+${WALLETS}(?:\s+(?:alone\s+)?${MODAL}${BREAKV})?|${NUM_ALONE})`), "exactly");
  cond(new RegExp(String.raw`\bit\s+takes\s+${COUNT}(?:\s+to\s+${BREAK_INF})?|\btakes?\s+${NUM}\s+${WALLETS}\s+to\s+${BREAK_INF}`), "exactly");
  cond(new RegExp(String.raw`(?:the\s+)?(?:min(?:imum)?|smallest|fewest)(?:\s+(?:number\s+of\s+)?${WALLETS})?(?:\s+(?:needed|required))?(?:\s+to\s+${BREAK_INF})?\s+(?:is|=|of)\s+${COUNT}`), "exactly");
  cond(new RegExp(String.raw`\b(?:exit\s+)?(?:quorum|q)\s*(?:is|of|==?)\s*${NUM_ALONE}`), "exactly", { minN: 0 });
  // at most, said outright: "at most 2 wallets can break", "2 wallets or fewer can break", "breaks within 2 withdrawals"
  cond(new RegExp(String.raw`(?:at most|up to|no more than)\s+${NUM}\s+${WALLETS}\s+${MODAL}${BREAKV}`), "at-most");
  cond(new RegExp(String.raw`${NUM}\s+(?:${WALLETS}\s+)?or\s+(?:fewer|less)(?:\s+${WALLETS})?\s+${MODAL}${BREAKV}`), "at-most");
  cond(new RegExp(String.raw`(?:${BREAKV}|broken|fails?)\s+within\s+${COUNT}`), "at-most");
  // at most, though people sometimes mean exactly: "2 wallets can break it", "broken by 2 wallets", "fails after two"
  cond(new RegExp(String.raw`${NUM}\s+${WALLETS}\s+(?:alone\s+)?${MODAL}${BREAKV}`), "at-most", { ambiguous: true });
  cond(new RegExp(String.raw`(?:${BREAKV}|broken|fails?)\s+(?:by|after|at|with)\s+${COUNT}`), "at-most", { ambiguous: true });
  // survives: "surviving 2 withdrawals", "survives one", "survives any single withdrawal", "fits now"
  cond(new RegExp(String.raw`(?:surviv(?:e|es|ing)|withstand(?:s|ing)?|resist(?:s|ing)?|hold(?:s|ing)? (?:up )?(?:after|through)|after|despite)\s+(?:any\s+|the\s+worst\s+)?${NUM}\s+(?:lp\s+|worst\s+)?${WALLETS}|(?:survives?|surviving) (?:any|a) (?:single )?(?:lp )?(?:withdrawal|exit)|(?:surviv(?:e|es|ing)|withstand(?:s|ing)?)\s+(?:any\s+)?${NUM_ALONE}`), "survives", { minN: 0 });
  cond(/\b(?:fits?|works?|possible|sellable)\s+(?:now|today)\b|\bwith (?:every|all) lps? (?:present|in place)\b/, "survives", { k: 0 });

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
    const t = (m[1] ?? m[2]).toUpperCase();
    if (quote !== null && quote !== t) warnings.push(`Two quote tokens; "${m[0].trim()}" replaced ${quote}.`);
    quote = t; return `pools quoted in ${t}`;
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

  // the conditions hold together
  conds.sort((a, b) => a.at - b.at);
  const { lo, hi } = rangeOf(conds);
  if (hi !== null && lo > hi) warnings.push(`The conditions on withdrawals contradict each other (${conds.map((c) => `"${c.text}": ${readingText(c)}`).join("; ")}), so no pool can match.`);
  const understood: ParsedScenario["understood"] = found.sort((a, b) => a.at - b.at).map(({ at, text: t, meaning }) => {
    const c = conds.find((x) => x.at === at);
    if (!c) return { text: t, meaning };
    const out: ParsedScenario["understood"][number] = { text: t, meaning, reading: readingText(c) };
    if (c.ambiguous) {
      // would "exactly k" change the query? Only then is the choice worth showing.
      const other = rangeOf(conds.map((x) => (x === c ? { reading: "exactly" as const, k: x.k } : x)));
      if (other.lo !== lo || other.hi !== hi) {
        out.meaning = `${meaning}. "${t}" could also mean exactly ${c.k}; read as at most ${c.k}, since a pool that ${c.k === 1 ? "already fails" : "breaks with fewer"} also satisfies it`;
        out.alt = { label: `Read as exactly ${c.k} instead`, input: full.slice(0, c.numAt) + "exactly " + full.slice(c.numAt) };
      }
    }
    return out;
  });

  const dflt: string[] = [];
  if (sizeUsd === null) dflt.push(`sale size ${usdText(defaults.sizeUsd)} (the panel's scenario; no amount given)`);
  if (eps === null) dflt.push(`max average discount ${pctText(defaults.eps)} (the panel's scenario; no discount given)`);
  if (conds.length === 0) dflt.push("the sale fits with every LP present (no condition on withdrawals given)");
  return {
    input: full,
    sizeUsd: sizeUsd ?? defaults.sizeUsd, eps: eps ?? defaults.eps,
    qMin: lo, qMax: hi, mode: modeOf(lo, hi),
    conditions: conds.map(({ reading, k, text: t }) => ({ reading, k, text: t })),
    reserveMin, reserveMax, lpMin, lpMax, quote,
    understood, defaults: dflt, filler, ignored, notRead, warnings,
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

/**
 * Q ∈ [qMin, qMax] is "survives qMin − 1 withdrawals" and "does not survive qMax", each three-valued
 * from survives(); a contradiction matches nothing.
 */
export function rangeVerdict(row: PanelPool, panel: { sizeUsd: number; eps: number }, s: Pick<ParsedScenario, "sizeUsd" | "eps" | "qMin" | "qMax">): Tri {
  if (s.qMax !== null && s.qMin > s.qMax) return false;
  const sv = (k: number) => survives(row, panel, s.sizeUsd, s.eps, k);
  const lower: Tri = s.qMin > 0 ? sv(s.qMin - 1) : true;
  const upper: Tri = s.qMax !== null ? not(sv(s.qMax)) : true;
  return and(lower, upper);
}

export function modeText(m: Mode): string {
  switch (m.kind) {
    case "survive": return m.k === 0 ? "fits with every LP present (Q ≥ 1)" : `survives any ${wd(m.k)} (Q > ${m.k})`;
    case "fails-now": return "fails even with every LP present (Q = 0)";
    case "exactly": return m.k === 1 ? "fits now, and the worst single withdrawal breaks it (Q = 1)" : `survives any ${wd(m.k - 1)}, and the worst ${m.k} break it (Q = ${m.k})`;
    case "at-most": return `is broken by some set of at most ${wd(m.k)}, or already fails (Q ≤ ${m.k})`;
    case "between": return m.lo === 1
      ? `fits now, and some set of at most ${wd(m.hi)} breaks it (1 ≤ Q ≤ ${m.hi})`
      : `survives any ${wd(m.lo - 1)}, and some set of at most ${m.hi} breaks it (${m.lo} ≤ Q ≤ ${m.hi})`;
    case "none": return "meets conditions on withdrawals that contradict each other, so no pool can match";
  }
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
    const v = rangeVerdict(row, panel, s);
    if (v === true) matches.push({ row, verdict: v, why: panelScenario ? `Q = ${row.q ?? "∞"} at the panel's scenario` : "settled by the panel's bounds" });
    else if (v === null) undetermined.push({ row, verdict: v, why: "needs a live read" });
  }
  const byRisk = (a: PanelMatch, b: PanelMatch) => (b.row.reserveUsd ?? 0) - (a.row.reserveUsd ?? 0);
  matches.sort(byRisk); undetermined.sort(byRisk);
  return { scenario: s, panelScenario, matches, undetermined, filteredOut, errors, total: panel.pools.length };
}

/** Each example says what it is read as (the tests hold them to it). */
export const EXAMPLES = [
  /** Q ≤ 1: one wallet breaks it, or it already fails; "exactly one" is offered */
  "pools where one wallet breaks a $2k sale",
  /** Q > 3: the panel's own scenario, so every pool is decided */
  "sell $2k within 5% surviving 3 withdrawals",
  /** Q = 2 */
  "a $2k sale survives one withdrawal but fails after two",
  /** Q = 0 */
  "over $100k liquidity that fails now",
  /** Q ≤ 2 */
  "USDC pools where 2 wallets or fewer can break a $1,000 sale",
];
