/**
 * Liquidity Passport: a short, versioned summary of one pool's exit liquidity for a given sale,
 * meant to be attached to a listing, a risk memo or an integration. Each number points back to
 * the Exit Certificate it was derived from (by sha256 digest), which re-derives the claim offline.
 *
 * Format "taildrop-liquidity-passport/1" (docs/PASSPORT.md, docs/passport.schema.json). Pure: built
 * from a certificate, the analysis behind it, and optional live context (CoinGecko reserve, the
 * token's other venues, change since an earlier snapshot, the route to settlement).
 *
 * The sections come from different reads at different times (the chain snapshot, CoinGecko records that
 * may be cached, an earlier kept snapshot), so `provenance` (format 1.2) says, per section, which read
 * and when. The digest anchors this document as written, not one atomic market state.
 */
import { createHash } from "node:crypto";
import type { Analysis } from "./analysis.js";
import type { exitCertificate } from "./certificate.js";
import type { QuorumResult } from "./engine/quorum.js";

export const PASSPORT_FORMAT = "taildrop-liquidity-passport/1";

type Certificate = ReturnType<typeof exitCertificate>;

export interface PassportContext {
  /** CoinGecko's reported pool reserve and volume */
  reported?: { reserveUsd: number | null; volume24hUsd: number | null } | null;
  /** the sold token's pools on CoinGecko: total reserve and how much of it is this pool */
  venues?: { pools: number; totalReserveUsd: number; poolReserveUsd: number | null } | null;
  /** change since an earlier kept snapshot (src/attribution.ts), already summarized */
  change?: {
    since: string; minutes: number; quorumBefore: number | null; quorumAfter: number | null;
    depthAfterWorstExitBefore: number; depthAfterWorstExitAfter: number; largestPart: "market" | "fees" | "lps" | null;
  } | null;
  /**
   * whether the quote token is cash; if not, the route's quorum when it was computed (src/route.ts).
   * The route curve stops at kMax, so a null `quorum` / `quorumDlmmOnly` means "no failure within
   * kMax withdrawals", not infinite: `quorumResult` / `quorumDlmmOnlyResult` say which.
   */
  route?: {
    quoteIsCash: boolean; computed: boolean; noSettlementRoute?: boolean; quorum?: number | null; quorumDlmmOnly?: number | null; kMax?: number; bound?: "conservative";
    quorumResult?: QuorumResult; quorumDlmmOnlyResult?: QuorumResult;
  } | null;
  certificateUrl?: string | null;
  /** when and from which reads the context sections were observed (src/service.ts fills it) */
  provenance?: {
    /** CoinGecko's pool record behind `reported` */
    reportedObservedAt?: string | null;
    /** the CoinGecko prices behind every USD figure */
    pricesObservedAt?: string | null;
    /** CoinGecko's pool list behind `venueCoverage` (cached responses keep their first fetch time) */
    venuesObservedAt?: { oldest: string | null; newest: string | null } | null;
    /** the two snapshots `change` compares */
    change?: { earlier: SnapshotRefInput & { source?: string | null }; later: SnapshotRefInput } | null;
  } | null;
}

interface SnapshotRefInput { pool?: string; fetchedAt: string; slot: number | null }

/** A chain read's id: the pool, the pair account's slot and the read time ("<pool>@<slot>/<fetchedAt>"). */
export const snapshotId = (pool: string, slot: number | null, fetchedAt: string) => `${pool}@${slot ?? "?"}/${fetchedAt}`;

/** what `provenance.anchor` says, verbatim */
export const PROVENANCE_ANCHOR = "The digest anchors this document as written. Its sections were observed by different sources at different times (below), so together they do not describe one atomic market state.";

const r6 = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : Number(x.toPrecision(6)));

/** sha256 over the passport without its `digest` field (JSON key order as written). */
export function passportDigest(body: Record<string, unknown>): string {
  const { digest: _omit, ...rest } = body;
  return createHash("sha256").update(JSON.stringify(rest)).digest("hex");
}

export function liquidityPassport(cert: Certificate, a: Analysis, ctx: PassportContext = {}) {
  const soldUsd = cert.tokens.sold.usd ?? null;
  const usd = (x: number | null | undefined) => (x === null || x === undefined ? null : soldUsd ? r6(x * soldUsd) : null);
  const R = cert.claim.worstDepth;
  const at = (k: number) => R[Math.min(k, R.length - 1)];
  const baselineAt = (eps: number) => a.quorumMap.rows.find((r) => Math.abs(r.eps - eps) < 1e-12)?.baseline ?? null;
  const cov = a.coverage;
  const side = cov.quoteTotal > 0 ? cov.quoteTotal : null;
  const top = a.controllers.top[0];
  const st = cert.strengthen;
  const next = a.lockSchedule?.events?.[0] ?? null;
  const reserve = ctx.reported?.reserveUsd ?? null;
  const depthNow = usd(R[0]);
  const pv = ctx.provenance ?? {};
  const read = cert.snapshotRead;
  const claimId = snapshotId(cert.pool.address, read.slots.pair, read.fetchedAt);
  const route = ctx.route;

  const body = {
    format: PASSPORT_FORMAT,
    generatedAt: new Date().toISOString(),
    pool: { address: cert.pool.address, name: cert.pool.name, program: cert.pool.program, binStep: cert.pool.binStep },
    state: { fetchedAt: cert.snapshotRead.fetchedAt, slots: cert.snapshotRead.slots },
    tokens: {
      sold: { mint: cert.tokens.sold.mint, symbol: cert.tokens.sold.symbol, usd: soldUsd },
      quote: { mint: cert.tokens.quote.mint, symbol: cert.tokens.quote.symbol, usd: cert.tokens.quote.usd ?? null },
    },
    sale: {
      size: r6(cert.claim.saleSize), sizeUsd: r6(cert.claim.saleSizeUsd ?? null), side: cert.claim.side,
      eps: cert.claim.eps, epsBasis: cert.claim.epsBasis ?? "all-in", reference: cert.claim.reference,
    },
    reported: ctx.reported ? { source: "CoinGecko", reserveUsd: r6(reserve), volume24hUsd: r6(ctx.reported.volume24hUsd) } : null,
    depth: {
      unit: soldUsd ? "USD at the sold token's CoinGecko price" : "sold-token units (no USD price)",
      definition: "the largest sale whose average net price (fees included) stays within the tolerance of the reference",
      noWithdrawals: {
        at2pct: soldUsd ? usd(baselineAt(0.02)) : r6(baselineAt(0.02)),
        at5pct: soldUsd ? usd(baselineAt(0.05)) : r6(baselineAt(0.05)),
        atSaleTolerance: soldUsd ? depthNow : r6(R[0]),
      },
      afterWorstWithdrawals: [1, 2, 3].map((k) => (soldUsd ? usd(at(k)) : r6(at(k)))),
      /** executable depth at the sale's tolerance as a share of the reported reserve */
      ofReportedReserve: reserve && depthNow !== null ? r6(depthNow / reserve) : null,
    },
    exitQuorum: {
      quorum: cert.claim.quorum,
      meaning: cert.claim.quorum === null ? "no set of withdrawals stops the sale" : cert.claim.quorum === 0 ? "the pool cannot take the sale even with every LP present" : `${cert.claim.quorum} LP withdrawal${cert.claim.quorum === 1 ? "" : "s"} can stop the sale`,
      acrossAttributionScenarios: a.bounds,
      scenariosAgree: a.scenarioSpread?.allAgree ?? null,
      sameQuorumForSales: a.robustness && a.robustness.holdsFrom !== null
        ? { from: soldUsd ? usd(a.robustness.holdsFrom) : r6(a.robustness.holdsFrom), to: a.robustness.holdsTo === null ? null : soldUsd ? usd(a.robustness.holdsTo) : r6(a.robustness.holdsTo) }
        : null,
      leastLiquidityToStop: a.capital ? { quote: r6(a.capital.quote), usd: a.capital.quote !== null && cert.tokens.quote.usd ? r6(a.capital.quote * cert.tokens.quote.usd) : null, exact: a.capital.exact } : null,
    },
    control: {
      model: "controller = owner address; its positions and limit orders count together; locked and unattributed liquidity cannot leave",
      controllers: a.controllers.count,
      hhi: r6(a.controllers.hhi),
      largestShare: top ? r6(top.share) : null,
      largestIsProgram: top ? top.programOwned : null,
      attributedShare: r6(cov.attributedFraction),
      lockedShare: side ? r6(cov.locked / side) : null,
      unattributedShare: side ? r6(cov.unattributed / side) : null,
    },
    venueCoverage: ctx.venues ? {
      source: "CoinGecko pools of the sold token",
      pools: ctx.venues.pools, totalReserveUsd: r6(ctx.venues.totalReserveUsd),
      thisPoolShare: ctx.venues.poolReserveUsd !== null && ctx.venues.totalReserveUsd > 0 ? r6(ctx.venues.poolReserveUsd / ctx.venues.totalReserveUsd) : null,
    } : null,
    verification: {
      modelExact: a.status?.modelExact ?? null,
      sdkVerified: a.status?.sdkVerified ?? null,
      quotesChecked: a.status?.quotesChecked ?? 0,
      maxQuoteRelError: r6(a.status?.maxQuoteRelError ?? null),
      decisiveConfirmed: a.status?.decisiveConfirmed ?? null,
      certificate: {
        format: cert.format, digest: cert.digest, generatedAt: cert.generatedAt,
        url: ctx.certificateUrl ?? null,
        verify: "npx tsx scripts/verify-certificate.ts <certificate.json>",
      },
    },
    strengthen: st ? {
      survivesAny: st.k, status: st.status,
      lockedQuote: "quote" in st ? r6(st.quote) : null,
      lockedUsd: "quoteUsd" in st ? r6(st.quoteUsd ?? null) : null,
      ofSideLiquidity: "quote" in st && st.quote !== undefined && side ? r6(st.quote / side) : null,
      quorumAfter: "quorumAfter" in st ? st.quorumAfter : null,
    } : null,
    lockSchedule: a.lockSchedule ? {
      lockedPositions: a.lockSchedule.lockedPositions,
      nextRelease: next ? { atSec: next.atSec, approximate: next.approximate, quorumAfter: next.quorum } : null,
    } : null,
    routeDependency: ctx.route ?? null,
    change: ctx.change ?? null,
    provenance: {
      anchor: PROVENANCE_ANCHOR,
      claim: {
        sections: ["state", "sale", "depth", "exitQuorum", "control", "verification", "strengthen", "lockSchedule"],
        snapshot: {
          id: claimId, fetchedAt: read.fetchedAt, slots: read.slots,
          /** sha256 of the certificate's encoded snapshot (its `snapshot` field) */
          contentSha256: createHash("sha256").update(JSON.stringify(cert.snapshot)).digest("hex"),
        },
        scenario: {
          side: cert.claim.side, size: r6(cert.claim.saleSize), sizeUsd: r6(cert.claim.saleSizeUsd ?? null),
          eps: cert.claim.eps, epsBasis: cert.claim.epsBasis ?? "all-in", reference: cert.claim.reference,
        },
        certificate: { digest: cert.digest, generatedAt: cert.generatedAt },
        method: "Exact worst case under the modeled withdrawal assumptions (controllers are owner addresses; locked and unattributed liquidity stays), solved on this one chain read and re-derivable offline from the certificate.",
      },
      marketContext: {
        sections: ["reported", "tokens.sold.usd", "tokens.quote.usd", "USD conversions of depth"],
        source: "CoinGecko",
        reportedObservedAt: ctx.reported ? pv.reportedObservedAt ?? null : null,
        pricesObservedAt: pv.pricesObservedAt ?? null,
      },
      history: ctx.change ? {
        sections: ["change"],
        earlier: pv.change ? { id: snapshotId(cert.pool.address, pv.change.earlier.slot, pv.change.earlier.fetchedAt), fetchedAt: pv.change.earlier.fetchedAt, slot: pv.change.earlier.slot, source: pv.change.earlier.source ?? null } : { id: null, fetchedAt: ctx.change.since, slot: null, source: null },
        later: pv.change ? { id: snapshotId(cert.pool.address, pv.change.later.slot, pv.change.later.fetchedAt), fetchedAt: pv.change.later.fetchedAt, slot: pv.change.later.slot } : null,
        method: "Both kept snapshots re-evaluated by this build on the same sale and threshold rule; the change in depth after the worst single withdrawal split into trades (market), fees and LP moves by Shapley attribution (src/attribution.ts).",
      } : null,
      venues: [
        { section: "depth, exitQuorum", venue: "this pool (Meteora DLMM)", source: "Solana chain read", observedAt: read.fetchedAt, exact: true },
        ...(ctx.venues ? [{ section: "venueCoverage", venue: `CoinGecko pools of the sold token (${ctx.venues.pools})`, source: "CoinGecko", observedAt: pv.venuesObservedAt?.oldest ?? null, exact: false, note: "Reported reserves, not executable depth." }] : []),
        ...(route?.computed && !route.noSettlementRoute ? [
          { section: "routeDependency.quorumDlmmOnly", venue: "second leg on Meteora DLMM pools", source: "Solana chain reads", observedAt: null, exact: true, note: "Read when the route was computed, after this pool's read." },
          { section: "routeDependency.quorum", venue: "second leg on every modeled venue", source: "Solana chain reads", observedAt: null, exact: false, note: "Other AMMs approximated as constant product." },
        ] : []),
      ],
    },
    caveats: [
      "A snapshot of one pool at the recorded slots; liquidity can move at any time.",
      "Withdrawals are counted by owner address; one entity can control several addresses.",
      "Depth counts this pool only; the sold token may trade elsewhere (venueCoverage).",
      ...(ctx.route && !ctx.route.quoteIsCash ? ["The quote token is not SOL, USDC or USDT: proceeds still have to be sold (routeDependency)."] : []),
      ...(ctx.route?.noSettlementRoute ? ["No supported settlement route was found for the quote token: the route to settlement could not be evaluated (not a quorum of 0)."] : []),
      ...(ctx.route?.computed && !ctx.route.noSettlementRoute ? [
        "Route to settlement: quorumDlmmOnly (second leg on Meteora DLMM pools, exact from chain) is a conditional, conservative bound: at most the true route quorum under the model. quorum (second leg on every modeled venue, other AMMs approximated as constant product) is an approximate scenario, not a bound.",
        `The route was evaluated for at most ${ctx.route.kMax ?? "kMax"} withdrawals: a null route quorum means none of those budgets stops the sale (quorumResult "beyond-budget"), not that no set of withdrawals does.`,
      ] : []),
      "The digest anchors this document, not one atomic market state: its sections were observed at different times (provenance).",
      "Not investment advice and not a protocol guarantee.",
    ],
    digest: "",
  };
  body.digest = passportDigest(body);
  return body;
}

export type LiquidityPassport = ReturnType<typeof liquidityPassport>;
