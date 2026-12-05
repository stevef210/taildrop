/**
 * Exit Anatomy where it is cheap (src/anatomy.ts): for the $2,000 sale at eps 0.05, how many of the modeled
 * k-coalitions (k = Q…Q+1) make the sale fail, and which wallets are in every failing Q-coalition. Run only
 * when Q is small and the pool has few controllers, under work budgets only (no wall clock, see ANATOMY_LIMITS); an
 * unresolved census is stored as unresolved, never as a guess. Fractions are fractions of modeled coalitions, not
 * probabilities.
 */
import { exitAnatomy, type ExitAnatomy } from "../../../src/anatomy.js";
import { quorumFromCurve } from "../../../src/engine/quorum.js";
import { builtOf, curveOf, soldUsdOf } from "./common.js";
import { define, type FeatureCtx } from "./types.js";

/**
 * The budget is work, never time, so a value is a function of the read alone and replays bit for bit on any host
 * under any load. src/anatomy.ts (format 2) runs every stage under one wall-clock deadline (maxMs): any finite one
 * makes a stage stop earlier on a slow or busy host, and the same read then stores a different value (1.5 s turned an
 * exact census into null at a 10x slowdown; 10 s did under full-suite load). So maxMs is Infinity, and what bounds
 * the work is deterministic: the census node pool (maxNodes), the engine's cap on any table's BigInt cells, the
 * protection search (80 rounds, 300k nodes per size, k = Q..Q+2) and the Karp–Luby node cap (1M per unresolved
 * level), on at most maxControllers controllers with Q ≤ maxQ. A level the nodes cannot settle is "unresolved"
 * (reason "nodes"), the same on every host. On the soak cohort the whole anatomy took at most 0.64 s (n = 241).
 */
export const ANATOMY_LIMITS = { maxQ: 4, maxControllers: 300, maxNodes: 200_000, maxMs: Infinity, extra: 1, samples: 1_000 };
const grid = [{ eps: 0.05, usd: 2_000 }];

function anatomy(c: FeatureCtx, p: { eps: number; usd: number }): ExitAnatomy | undefined {
  const b = builtOf(c)!;
  const s = soldUsdOf(b, c.coingecko);
  if (s === null) return undefined;
  const q = p.usd / s;
  const Q = quorumFromCurve(curveOf(c, p.eps)!, q);
  if (Q === null || Q === 0 || Q > ANATOMY_LIMITS.maxQ || b.market.controllers.length > ANATOMY_LIMITS.maxControllers) return undefined;
  return c.memo(`anat:${p.eps}:${p.usd}`, () => {
    const m = b.market;
    return exitAnatomy({
      market: { prices: m.prices, fixed: m.fixed, controllers: m.controllers.map((x) => ({ id: x.id, bins: x.alloc.bins, caps: x.alloc.caps })) },
      q, tau: b.spotPrice * (1 - p.eps), refPrice: b.spotPrice, soldUsd: s, quoteUsd: null, soldSymbol: "sold", quoteSymbol: "quote", sizeUsd: p.usd, eps: p.eps,
    }, { maxNodes: ANATOMY_LIMITS.maxNodes, maxMs: ANATOMY_LIMITS.maxMs, extra: ANATOMY_LIMITS.extra, estimate: { samples: ANATOMY_LIMITS.samples } });
  });
}

/** Chain-only variant: the sale is f·R_0 sold units (f of the depth with every LP present), no USD price needed. */
function anatomyRel(c: FeatureCtx, p: { eps: number; f: number }): ExitAnatomy | undefined {
  const b = builtOf(c)!;
  const R = curveOf(c, p.eps)!;
  if (!(R[0] > 0)) return undefined;
  const q = p.f * R[0];
  const Q = quorumFromCurve(R, q);
  if (Q === null || Q === 0 || Q > ANATOMY_LIMITS.maxQ || b.market.controllers.length > ANATOMY_LIMITS.maxControllers) return undefined;
  return c.memo(`anatrel:${p.eps}:${p.f}`, () => {
    const m = b.market;
    return exitAnatomy({
      market: { prices: m.prices, fixed: m.fixed, controllers: m.controllers.map((x) => ({ id: x.id, bins: x.alloc.bins, caps: x.alloc.caps })) },
      q, tau: b.spotPrice * (1 - p.eps), refPrice: b.spotPrice, soldUsd: null, quoteUsd: null, soldSymbol: "sold", quoteSymbol: "quote", sizeUsd: null, eps: p.eps,
    }, { maxNodes: ANATOMY_LIMITS.maxNodes, maxMs: ANATOMY_LIMITS.maxMs, extra: ANATOMY_LIMITS.extra, estimate: { samples: ANATOMY_LIMITS.samples } });
  });
}

const base = { inputs: ["snapshot" as const, "coingecko" as const], params: grid, latencyMs: 5_000, cost: "expensive" as const };
const rel = { inputs: ["snapshot" as const], params: [{ eps: 0.05, f: 0.5 }], latencyMs: 5_000, cost: "expensive" as const };
const atQ = (a: ExitAnatomy) => a.census?.levels.find((l) => l.k === a.quorum.Q) ?? null;

export const FEATURES = [
  define<{ eps: number; usd: number }>({
    ...base, name: "anat.failing_fraction_q", version: 1, range: { min: 0, max: 1 }, unit: "fraction of modeled coalitions",
    definition: "Of all Q-wallet coalitions, the fraction whose withdrawal makes the sale fail (exact census). null when the census did not resolve within budget. Not a probability.",
    compute: (c, p) => { const a = anatomy(c, p); if (!a) return undefined; const l = atQ(a); return l && l.status === "exact" ? l.fraction : null; },
  }),
  define<{ eps: number; usd: number }>({
    ...base, name: "anat.common_wallets", version: 1, range: { min: 0, integer: true }, unit: "wallets",
    definition: "Wallets that are in every failing Q-coalition (each one is necessary for every way the sale fails at budget Q). null when unresolved.",
    compute: (c, p) => { const a = anatomy(c, p); if (!a) return undefined; const l = atQ(a); return l && l.status === "exact" && l.common ? l.common.length : null; },
  }),
  // v1 stored the anatomy's wall-clock time (ms) in the value, so no two runs and no replay gave the same value, and it
  // was written by src/anatomy.ts format 1 (estimate on by default, census-only clock). v2: no wall-clock field; the
  // anatomy's own status and each level's stop reason and common-wallet source instead.
  define<{ eps: number; usd: number }>({
    ...base, name: "anat.summary", version: 2, unit: "structure",
    definition: "Exit Anatomy (taildrop-exit-anatomy/2) summary: Q (exact) and whether the float engine agrees, wallets, overall status (complete/partial) and the stages that did not finish; census levels (k, total, status, stop reason, failing or proven bounds, fraction, count and source of wallets in every failing coalition) and the substitution distance. JSON-safe strings for big integers; no wall-clock times.",
    nullPolicy: "no value when the sale has no USD price, Q is 0, null or above 4, or the pool has more than 300 controllers; fields are null where the anatomy proved nothing",
    compute: (c, p) => {
      const a = anatomy(c, p);
      if (!a) return undefined;
      return {
        quorum: a.quorum.Q, quorumExact: a.quorum.exact, engineAgrees: a.quorum.agrees, wallets: a.wallets, status: a.status,
        unfinished: a.budget.stages.filter((s) => s.status !== "done").map((s) => `${s.stage}:${s.status}`),
        levels: (a.census?.levels ?? []).map((l) => ({ k: l.k, total: l.total, status: l.status, reason: l.reason, failing: l.failing, lower: l.lower, upper: l.upper, fraction: l.fraction, common: l.common?.length ?? null, commonSource: l.commonSource })),
        substitutionD: a.substitution?.D ?? null,
      };
    },
  }),
  define<{ eps: number; f: number }>({
    ...rel, name: "anat.failing_fraction_rel", version: 1, range: { min: 0, max: 1 }, unit: "fraction of modeled coalitions",
    definition: "Chain-only anat.failing_fraction_q: the sale is f·R_0 sold units at eps. Of all Q-wallet coalitions, the fraction whose withdrawal makes it fail (exact census); null when unresolved. Not a probability.",
    compute: (c, p) => { const a = anatomyRel(c, p); if (!a) return undefined; const l = atQ(a); return l && l.status === "exact" ? l.fraction : null; },
  }),
  define<{ eps: number; f: number }>({
    ...rel, name: "anat.common_wallets_rel", version: 1, range: { min: 0, integer: true }, unit: "wallets",
    definition: "Chain-only anat.common_wallets (sale f·R_0 sold units at eps): wallets in every failing Q-coalition. null when unresolved.",
    compute: (c, p) => { const a = anatomyRel(c, p); if (!a) return undefined; const l = atQ(a); return l && l.status === "exact" && l.common ? l.common.length : null; },
  }),
];
