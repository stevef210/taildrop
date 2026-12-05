export interface Member { id: string; quoteValue: number; capacity: number; programOwned: boolean; kind: string; positions: number }
export interface QuoteCheck { amountIn: number; sdkOut: number | null; sdkConsumedIn: number | null; engineOut: number | null; relError: number | null; allowance?: number; resolvable?: boolean; withinTolerance?: boolean | null; verdict?: "agree" | "boundary" | "disagree" | "error"; note?: string }
export interface PoolSummary {
  address: string; name: string; dex: string; baseToken: string; quoteToken: string; baseSymbol?: string; quoteSymbol?: string;
  reserveUsd: number | null; volume24hUsd: number | null; baseTokenPriceUsd: number | null; createdAt: string | null; transactions24h: number | null;
  /** /api/venues (src/venues.ts): a Meteora DLMM pool, decided by its owner program or, when that could not be read, by the dex label */
  supported?: boolean; supportedBy?: "program" | "dex-label"; reserveShare?: number | null; marketCapUsd?: number | null; fdvUsd?: number | null;
}
export interface Bucket { priceHigh: number; priceLow: number; total: number; worst1: number; worst2: number; worst3: number; locked: number; unattributed: number; limitOrders: number; bins: number }
/**
 * Which chain read a response was computed on. Every tab of a page view passes the pool answer's
 * fetchedAt as `at`; `pinned` is false when that read was no longer kept and a newer one was used.
 */
export interface SnapshotStamp {
  fetchedAt: string; slot: number; slots: Record<string, number>; evaluatedAtSec: number;
  pricedAt: string | null; requested: string | null; pinned: boolean | null;
}
/** One ε row of the Exit Quorum map. fits = R_{Q−1} (still covers the sale), fails = R_Q (does not), sold units. */
export interface QuorumMapRow { eps: number; baseline: number; row: Array<number | null>; fits?: Array<number | null>; fails?: Array<number | null>; breakpoints?: number }
/** A wallet (address-level owner) on the sale's side: details, its own exit, and its capacity per liquidityMap bucket. */
export interface HolderOwner {
  id: string; positions: number; limitOrders: number; programOwned: boolean; kind: string;
  /** positions of this wallet whose lock has not expired: their liquidity is modeled as fixed, not the wallet's */
  lockedPositions: number;
  /** when this wallet last touched one of its positions (unix seconds, the program's lastUpdatedAt); absent or null on older reads */
  lastUpdatedAt?: number | null;
  quoteValue: number; capacity: number;
  /** quoteValue / all quote liquidity on this side (locked and unattributed included) */
  inventoryShare: number;
  /** executable depth (sold units) if this wallet alone withdraws, and the loss vs everyone staying */
  depthWithout: number; depthLost: number;
  /** liquidityMap bucket indices and this wallet's sell capacity (sold units) in each */
  buckets: number[]; bucketCaps: number[];
}
export interface Holders {
  tau: number; baselineDepth: number;
  /** coalitions are given for k = 0..kMax */
  kMax: number; controllers: number; sideQuoteTotal: number; lockedQuote: number; unattributedQuote: number;
  /** each k's own worst coalition (not nested across k in general), the depth it leaves, and where, after it
   *  exits, the sale's last unit fills and the executable depth ends (net prices; null = does not fill) */
  coalitions: Array<{ k: number; worstDepth: number; members: string[]; saleEndPrice: number | null; depthEndPrice: number | null }>;
  /** wallets with the 20 largest single-exit losses, the 20 largest inventories, and every listed coalition member */
  owners: HolderOwner[];
}
export interface Analysis {
  pool: string; fetchedAt: string; slots: Record<string, number>; side: "sellX" | "sellY";
  snapshot?: SnapshotStamp;
  soldToken: { mint: string; decimals: number }; quoteToken: { mint: string; decimals: number };
  params: { eps: number; epsBasis?: "all-in" | "impact"; feeFactor?: number; size: number | null; refPrice: number; spotPrice: number; tau: number; activeFee: number };
  pair: { binStep: number; activeId: number; supportLimitOrder: boolean };
  baselineDepth: number; worstDepth: number[]; naiveDepth: number[]; quorum: number | null;
  /** range of Q across the four attribution scenarios (named "bounds" for API compatibility) */
  bounds: { low: number | null; high: number | null } | null;
  scenarioSpread?: { low: number | null; high: number | null; allAgree: boolean } | null;
  /** sale-size interval (sold units) over which Q stays the same, relative margin to the nearest flip, and Q at ε ± 1 pt */
  robustness?: { holdsFrom: number | null; holdsTo: number | null; margin: number | null; qEpsDown: number | null; qEpsUp: number | null; epsDown: number; epsUp: number } | null;
  /** the chosen sale after the worst k exits (k = 0…): worst-case proceeds in quote units, its average
   *  net price, the discount against the threshold's reference (fits ⇔ discount ≤ ε), or null proceeds
   *  when some k-coalition leaves too little liquidity to fill it at all */
  worstExecution?: Array<{ k: number; proceeds: number | null; avgPrice: number | null; discount: number | null; fits: boolean }> | null;
  /** greedy "remove the most damaging LP" heuristic vs the exact quorum */
  capital?: { quote: number | null; lower: number | null; exact: boolean; nodes: number; members: Array<{ id: string; quoteValue: number; capacity: number; kind: string }> } | null;
  greedyCheck?: { quorum: number | null; agrees: boolean | null; worstGapAtK: number } | null;
  greedyDepth?: number[];
  scenarios: Array<{ key: string; label: string; controllers: number; worstDepth: number[]; floorDepth: number; quorum: number | null | undefined }>;
  coalitions: Array<{ k: number; worstDepth: number; members: Member[] }>;
  /** the worst coalition's member (controller) ids for every k on worstDepth; [] at k = 0 (additive, absent on older responses) */
  coalitionIds?: string[][];
  quorumMap: {
    sizes: number[]; rows: QuorumMapRow[];
    /** additive (servers since the Sensitivity rework): every row's curve covers all controllers, so null cells are Q = ∞ */
    exhaustive?: boolean; controllers?: number;
    /** the selected scenario as its own row (ε not on the grid) and column (sale size, sold units) */
    selected?: { eps: number; size: number | null; epsOnGrid: boolean; sizeOnGrid: boolean; row: QuorumMapRow | null; column: Array<{ eps: number; q: number | null; fits: number | null; fails: number | null }> | null };
    /** Q non-increasing in size and non-decreasing in ε, checked on the cells served */
    monotone?: { ok: boolean; checked: number; count: number; violations: Array<{ along: "size" | "eps"; eps: number; size: number; q: number | null; prevEps: number; prevSize: number; prevQ: number | null }> };
  };
  executionCurve: Array<{ q: number; proceeds: number; avgPrice: number; marginalPrice: number }>;
  liquidityMap: { aboveReference: number; buckets: Bucket[] };
  /** "Who holds the exit": absent on analyses recorded before it existed */
  holders?: Holders;
  binCount: number;
  controllers: { count: number; hhi: number; top: Array<Member & { addresses: string[]; share: number; limitOrders: number }> };
  coverage: {
    quoteTotal: number; attributedLp: number; attributedLimitOrders: number; locked: number; unattributed: number; attributedFraction: number;
    shareReconciliation: { binsWithSupply: number; mismatchedBins: number; overAttributedBins: number; relativeShareGap: number };
    unknownAccounts: number; lockedPositions: number; token2022: boolean; transferFee: boolean; slotSpread: number;
    traversalViolations?: number;
  };
  breakpoints: number;
  verification: null | { baseline: QuoteCheck[]; counterfactual: Array<{ k: number; checks: QuoteCheck[] }>; decisive?: DecisiveCheck[] };
  lockSchedule?: LockSchedule | null;
  referenceSensitivity?: Array<{ label: string; refPrice: number; relToRef: number; quorum: number | null; worstAtQ: number | null; depth: number }> | null;
  market: { coingecko: PoolSummary | null; soldUsd: number | null; quoteUsd: number | null; marketReference: number | null; poolVsMarket: number | null; referenceUsed: string };
  tokens: { sold: { mint: string; symbol?: string }; quote: { mint: string; symbol?: string } };
  status?: { modelExact: boolean; snapshotConsistent?: boolean; transferFeeCapBinds?: boolean | null; sdkVerified: boolean | null; quotesChecked: number; dustQuotes?: number; quoteDisagreements?: number; quoteErrors?: number; boundaryQuotes?: number; maxQuoteRelError: number | null; roundingSafe: boolean | null; numericallyStable?: boolean | null; decisiveConfirmed?: boolean | null; protocolCertified: false };
}
export interface LockSchedule {
  activation: "slot" | "timestamp"; lockedPositions: number; distinctReleases: number;
  now: { lockedCapacityAfter: number; worstDepth: number[]; quorum: number | null };
  events: Array<{ point: string; atSec: number; approximate: boolean; positionsReleased: number; lockedCapacityAfter: number; worstDepth: number[]; quorum: number | null }>;
}
export interface ArchitectStep {
  k: number; status: "already-met" | "optimal" | "infeasible" | "iteration-limit";
  before: number; after: number | null; quorumBefore: number | null; quorumAfter: number | null;
  quote: number | null; verified: boolean;
  allocation: Array<{ binId: number; netPrice: number; capacity: number; quote: number; belowSpot: number }>;
  binSpan: number; positionsNeeded: number;
  singleBin: { binId: number; quote: number } | null; uniformInBand: { quote: number; bins: number } | null;
  perBin: Array<{ binId: number; netPrice: number; quote: number | null; belowSpot: number }>;
  constraints: number; pivots: number; ms: number;
  /** how the reinforced pool was re-checked (absent in older responses) */
  verifiedWith?: "dualCurve" | "dualDepth" | null;
  /** weak-duality lower bound on any placement in the permitted bins, and the gap to the cost (absent in older responses) */
  optimality?: { lowerBound: number; gap: number; maxViolation: number; proven: boolean } | null;
}
export interface ArchitectCurvePoint { k: number; status: ArchitectStep["status"]; quote: number | null; verified: boolean; quorumAfter: number | null; bins: number; gap: number | null; ms: number }
export interface ArchitectScope { objective: string; candidates: string; outsideBand: string; excluded: string[]; frozen: string; optimality: string }
export interface ArchitectResult {
  pool: string; side: string; eps: number; size: number; tau: number; refPrice: number;
  soldUsd: number | null; quoteUsd: number | null; sideQuoteTotal: number; candidates: number; controllers: number; floor: number; bandBelowSpot: number | null;
  frontier: ArchitectStep[]; assumptions: string[]; snapshot?: SnapshotStamp;
  /** fields below were added on Dec 4 and are absent from older responses (and the recorded example) */
  fetchedAt?: string;
  quorum?: number | null;
  prepMs?: number;
  /** Q − 1, Q, Q + 1, Q + 3, n, plus any asked for with `ks` */
  targets?: ArchitectStep[];
  /** A(k) for k = Q − 1…n, with `curve=1` */
  curve?: ArchitectCurvePoint[] | null;
  scope?: ArchitectScope;
  /** with `buffer` (e.g. 0.05): the target budgets re-optimised for a sale (1 + rate) × size, and Q at that size */
  buffered?: { rate: number; size: number; quorum: number | null; targets: ArchitectStep[] } | null;
}
export type ChangeFactor = "market" | "fees" | "lps";
export interface ChangeOwner { owner: string; change: "new" | "exited" | "left-sale-side" | "added" | "reduced" | "moved" | "rebalanced" | "locked" | "unlocked"; capacityBefore: number; capacityAfter: number; quoteBefore: number; quoteAfter: number; effect: number[] }
export interface ChangeState { fetchedAt: string; slots: Record<string, number>; worstDepth: number[]; quorum: number | null; spot: number; tau: number }
export interface ChangeAttribution {
  params: { side: string; eps: number; size: number; kMax: number };
  before: ChangeState; after: ChangeState; delta: number[];
  shapley: Record<ChangeFactor, number[]>;
  quorumOnly: Record<ChangeFactor, number | null>; quorumAllBut: Record<ChangeFactor, number | null>;
  /** the 8 mixed states: each component from before ("a") or now ("b") */
  states: Array<{ pick: Record<ChangeFactor, "a" | "b">; quorum: number | null; worstDepth: number[] }>;
  owners: ChangeOwner[];
  observed: { minutes: number; spotBefore: number; spotAfter: number; poolValueQuoteBefore: number; poolValueQuoteAfter: number; sideQuoteBefore: number; sideQuoteAfter: number; controllersBefore: number; controllersAfter: number; positionsBefore: number; positionsAfter: number; activeBefore: number; activeAfter: number; ownersChanged: number };
  patterns: Array<{ key: string; text: string }>;
  note: string;
}
/** CoinGecko's reported reserve and prices when a snapshot was kept (absent on files kept before Dec 4, 2026) */
export interface ReportedAtCapture { at: string; reserveUsd: number | null; baseToken: string; baseTokenPriceUsd: number | null; quoteToken: string; quoteTokenPriceUsd: number | null }
export interface KeptSnapshot { at: string; source: "history" | "baseline"; slot?: number | null; reported?: ReportedAtCapture | null }
export interface ChangesResult {
  pool: string; side: string; soldUsd: number | null; quoteUsd: number | null; size: number | null;
  tokens: { sold: string; quote: string };
  available: KeptSnapshot[];
  from: KeptSnapshot | null;
  attribution: ChangeAttribution | null; message?: string;
  snapshot?: SnapshotStamp; reportedNow?: ReportedAtCapture | null; model?: { release: string; gitCommit: string };
  /** set when CoinGecko's reported figures were withheld because the recording's read is over 24 h old (src/cg-retention.ts) */
  retention?: string;
}
export interface ChangesSeries {
  pool: string; side: string; size: number; soldUsd: number | null; quoteUsd: number | null;
  snapshot: SnapshotStamp; model: { release: string; gitCommit: string };
  points: Array<KeptSnapshot & { worstDepth: number[]; quorum: number | null; spot: number; tau: number; sideQuote: number; controllers: number }>;
  note: string;
}
export const SETTLEMENT_MINTS: Record<string, string> = {
  So11111111111111111111111111111111111111112: "SOL",
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT",
};
export interface RouteStep { k: number; k1: number; k2: number; eps1: number; eps2: number; binding: "leg1" | "leg2"; depth: number }
/** src/engine/quorum.ts QuorumResult: what a curve says about the quorum */
export type QuorumResultLite =
  | { kind: "finite"; value: number }
  | { kind: "infinite"; controllers: number }
  | { kind: "beyond-budget"; evaluatedThrough: number }
  | { kind: "not-evaluated"; reason: string };
export interface RouteScenario { depth: number[]; steps: RouteStep[]; quorum: number | null; quorumResult?: QuorumResultLite; basis?: "lower-bound" | "approximate" }
/** src/route.ts RouteScenarioInfo: the scenario the route was computed on, and how it differs from the page's */
export interface RouteScenarioInfo {
  reference: "pool" | "market"; refPrice: number; epsBasis: "all-in" | "impact"; evaluatedAtSec: number;
  leg2: null | { reference: "coingecko"; epsBasis: "all-in"; readAt: string };
  matchesPage: boolean; differences: string[];
}
export interface RouteResult {
  pool: string; name: string | null; side: string; eps: number; size: number; kMax: number; soldMint: string; quoteMint: string; quoteSymbol: string | null;
  ref1: number; soldUsd: number | null; quoteUsd: number | null; settled: boolean; noSettlementRoute?: boolean; bound?: "conservative";
  direct: { worstDepth: number[]; quorum: number | null; quorumResult?: QuorumResultLite };
  scenario?: RouteScenarioInfo;
  ref2?: number | null; grid?: number[]; shared?: string[];
  venues?: Array<{ pool: string; name: string; dex: string; reserveUsd: number | null; model: string; note?: string }>;
  scenarios?: { dlmm: RouteScenario; allVenues: RouteScenario };
  leg2?: { dlmm: number[]; allVenues: number[]; controllers: number; reserveUsd: { dlmmExact: number; cpmmApprox: number; excluded: number } } | null;
  note?: string;
}
export interface DecisiveCheck { k: number; removed: string[]; modelDepth: number; sdkDepth: number | null; relDiff: number | null; sale: QuoteCheck; sdkFeasible: boolean | null; modelFeasible: boolean; agree: boolean | null }
export interface CompareRow {
  pool: string; name?: string | null; sold?: string; quote?: string; reserveUsd?: number | null; volume24hUsd?: number | null;
  controllers?: number; hhi?: number; topShare?: number | null; sizeUsd?: number | null; baselineDepthUsd?: number | null;
  worst1DepthUsd?: number | null; worst2DepthUsd?: number | null; naive1DepthUsd?: number | null; quorum?: number | null;
  /** Exit Quorum by the largest-LP stress test on the same curve; null = no break within largestLpKMax removals; absent from older servers */
  largestLpQuorum?: number | null; largestLpKMax?: number;
  bounds?: { low: number | null; high: number | null } | null; attributedFraction?: number; lockedShare?: number; reconciled?: boolean; activeFee?: number; error?: string;
  /** when this pool was read from Solana (each pool of a live scan is its own read) */
  fetchedAt?: string;
}

/** /api/context/:address — CoinGecko market context. Every section may instead be { error }. */
export type Section<T> = T | { error: string };
export interface MarketContext {
  token: string;
  /** set when CoinGecko's sections were withheld because the recording's read is over 24 h old (src/cg-retention.ts) */
  retention?: string;
  risk: Section<{
    symbol?: string | null; name?: string | null; coingeckoCoinId?: string | null;
    gtScore: number | null; gtScoreDetails: { pool: number | null; transaction: number | null; creation: number | null; info: number | null; holders: number | null } | null;
    gtVerified: boolean | null; holdersCount: number | null;
    holdersDistribution: { top_10: number | null; "11_20": number | null; "21_40": number | null; rest: number | null } | null;
    mintAuthority: string | null; freezeAuthority: string | null; isHoneypot: string | boolean | null; developerHoldingPct: number | null; categories: string[] | null;
  }>;
  pressure: Section<{
    updatedAt?: string; listed?: number; lpLabeled?: number;
    depthUsd: number | null; worst1Usd: number | null; holdersAboveDepth: number | null; holdersAboveWorst1: number | null;
    topNonLpUsd: number; oversubscription: number | null;
    top: Array<{ rank: number; address: string; label: string | null; valueUsd: number | null; pct: number | null }>;
  }>;
  composition: Section<{
    coingecko: { base: number | null; quote: number | null; baseUsd?: number | null; quoteUsd?: number | null };
    chain: { base: number; quote: number; slot: number };
    relDiff: { base: number | null; quote: number | null };
    lockedLiquidityPct?: number | null;
  }>;
  flow: Section<{
    trades: number; spanHours: number; sells: number; sellUsd: { p50: number | null; p90: number | null; max: number | null };
    sellsAboveWorst1: number | null; buySell24h: { buy: number | null; sell: number | null };
  }> | null;
  volatility: Section<{ hours?: number; vol24hHourly: number | null; vol7dHourly: number | null; maxDrawdown7d: number | null; lastClose?: number | null }> | null;
  holdersTrend: Section<{ points: number; count?: number; change24h?: number; change7d?: number }>;
  otherExits: Section<
    | { listed: false; coinId: null }
    | {
      listed: true; coinId: string; cexTickers: number; dexTickers: number; cexDown2pctUsd: number; dexDown2pctUsd: number; poolDown2pctUsd: number | null;
      topCex: Array<{ market: string; target: string; down2pctUsd: number | null; spreadPct: number | null; volumeUsd: number | null }>;
    }
  > | null;
}

/** `reserve` is null once the cycle's CoinGecko read is over 24 h old (src/cg-retention.ts); `reserveGap` stays */
export interface FeaturedSide { pool: string; name: string; reserve: number | null; depth: number; q: number | null; hhi: number; top1: number; controllers: number; worst1: number }
export interface FeaturedPair { fragile: FeaturedSide; resilient: FeaturedSide; cycles: number; reserveGap?: number | null; reserveWithheld?: string }
export interface Featured { latestCycle: string; sizeUsd: number; eps: number; tol: number; pools: number; pairCount: number; invertedCount: number; top: FeaturedPair | null; inverted: FeaturedPair | null }

/** /api/panel-latest — the latest complete collector cycle (reports/panel-latest.json) */
export interface PanelPool {
  pool: string; name: string; reserveUsd: number | null; depthUsd?: number; worst1Usd?: number | null; q?: number | null; kMax?: number;
  /** Q of the largest-LP stress test (remove the k LPs with the most sell-side liquidity); null = no break within kMax; absent on older rows */
  largestLpQ?: number | null; hhi?: number; controllers?: number; error?: string;
}
/** What kind of asset a pool token is (src/asset-kind.ts on the server), from CoinGecko's coin record */
export type AssetKind = "tokenized-stock" | "tokenized-asset" | "bridged" | "solana" | "unlisted";
/** how the kind was established (src/asset-kind.ts AssetEvidence); absent from older servers */
export type AssetEvidence = "CoinGecko category" | "CoinGecko coin record" | "name suggests wrapped (unverified)" | "unknown";
export interface AssetTag { kind: AssetKind; label: string; why: string; evidence?: AssetEvidence; coinId: string | null }
export interface PoolAssetTags { base: { symbol: string | null; tag: AssetTag }; quote: { symbol: string | null; tag: AssetTag } }

/** reserveUsd of every pool is null, with `reserveWithheld` saying why, once the cycle's CoinGecko read is over 24 h old */
export interface PanelLatest { cycle: string; sizeUsd: number; eps: number; generatedAt: string; pools: PanelPool[]; reserveWithheld?: string }

export interface TokenScenario { depthUsd: number; worst1Usd: number; quorum: number | null; controllers: number; coalition: string[]; curveUsd?: number[] }
export interface TokenQuorum {
  mint: string; refUsd: number; eps: number; sizeUsd: number;
  perPool: Array<{ pool: string; name: string; depthUsd: number; quorum: number | null; controllers: number; curveUsd?: number[] }>;
  largestPool: { pool: string; name: string; depthUsd: number; quorum: number | null } | null;
  sharedControllers: number;
  token: { dlmm: TokenScenario | null; allVenuesFixed: TokenScenario | null; allVenuesWithdrawable: TokenScenario | null };
  coverage: { venues: number; reserveShare: { dlmmExact: number; cpmmApprox: number; excluded: number } };
  venues: Array<{ pool: string; name: string; dex: string; reserveUsd: number | null; model: string; note?: string }>;
}

/** examples/<dir>/manifest.json: a recorded pool's scenario and chain read */
export interface RecordedManifest {
  format: string; name: string; /** a short line for a look-alike name, e.g. "pump.fun token, not Bitcoin" */ tag?: string; note?: string; dir: string; pool: string; soldMint: string; quoteMint: string;
  scenario: { sizeUsd: number; eps: number; sell: string; ref: "pool" | "market"; basis: "all-in" | "impact" };
  read: { fetchedAt: string; slot: number }; recordedAt: string; certificateDigest: string; quorum: number | null;
  build?: { release: string; gitCommit: string; certificateVersion: string; passportFormat?: string };
  contrast?: { exactQ: number | null; largestLpQ: number | null; kMax: number; opposite: boolean };
}
export type { Discovery, DiscoveryMember, PeerContext } from "../../src/discovery.js";
import type { ExitAnatomy, AnatomyLevel as AnatomyLevelT, AnatomyWallet as AnatomyWalletT } from "../../src/anatomy.js";
/** Exit Anatomy (src/anatomy.ts), live or recorded */
export type Anatomy = ExitAnatomy & {
  pool: string; source: "live" | "recorded"; fetchedAt: string; snapshot?: SnapshotStamp;
  /** live reads only: wallet id → when it last touched one of its positions (unix seconds) */
  lastTouched?: Record<string, number>;
};
export type AnatomyLevel = AnatomyLevelT;
export type AnatomyWallet = AnatomyWalletT;
import type { Discovery } from "../../src/discovery.js";
import type { WalletLinks, WalletLink } from "../../src/wallet-links.js";
export type { WalletLinks, WalletLink };

/**
 * Recorded mode: the pool page's requests go to /api/recorded/… (committed files, no Solana RPC
 * or CoinGecko). Set by App from the link (#/pool/<address>?recorded=1) before the page renders.
 */
let recordedMode = false;
export const setRecordedMode = (on: boolean) => { recordedMode = on; };
export const isRecordedMode = () => recordedMode;
const RECORDABLE = /^\/api\/(pool|architect|changes|route|context|venues|token|passport|certificate|anatomy|wallets)\//;
const src = (url: string) => (recordedMode && RECORDABLE.test(url) ? url.replace(/^\/api\//, "/api/recorded/") : url);

/**
 * Evidence requested for a read the server no longer pins (src/pins.ts SnapshotExpiredError): a 409
 * with this code. Announced to the pool page, which offers to refresh the analysis.
 */
export const SNAPSHOT_EXPIRED_CODE = "snapshot-expired";
export const SNAPSHOT_EXPIRED_EVENT = "taildrop:snapshot-expired";
const announceExpired = (message: string) => { if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(SNAPSHOT_EXPIRED_EVENT, { detail: message })); };

/**
 * Download an evidence file (certificate, passport) for the page's read. Fetched first, so an
 * expired read shows the refresh prompt instead of saving the error as a file.
 */
export async function downloadEvidence(url: string, filename: string): Promise<void> {
  const r = await fetch(src(url));
  if (!r.ok) {
    let j: any = null;
    try { j = await r.json(); } catch { /* not JSON */ }
    const msg = j?.error ?? `HTTP ${r.status}`;
    const e = new Error(msg) as ApiError;
    e.status = r.status;
    if (r.status === 409 && j?.code === SNAPSHOT_EXPIRED_CODE) { announceExpired(msg); e.expired = true; }
    throw e;
  }
  const cd = r.headers.get("Content-Disposition");
  const name = cd?.match(/filename="([^"]+)"/)?.[1] ?? filename;
  const href = URL.createObjectURL(await r.blob());
  const el = document.createElement("a");
  el.href = href; el.download = name;
  document.body.appendChild(el); el.click(); el.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/** An API error with its HTTP status, and the seconds to wait when the per-minute budget ran out (429). */
export type ApiError = Error & { status?: number; retryAfter?: number; /** a 409 for an expired read, already announced to the page */ expired?: boolean; /** the API's error code (src/errors.ts), e.g. token_mint */ code?: string };

async function get<T>(url: string): Promise<T> {
  const r = await fetch(src(url));
  const text = await r.text();
  let j: any;
  try { j = JSON.parse(text); } catch {
    // an HTML page from the host (restart, cold start, proxy error) instead of the API's JSON
    throw new Error(`The server did not answer with data (HTTP ${r.status}${r.statusText ? ` ${r.statusText}` : ""}). It may be starting up or busy: try again in a minute.`);
  }
  if (!r.ok) {
    const e = new Error(j.error ?? r.statusText) as ApiError;
    e.status = r.status;
    if (typeof j.code === "string") e.code = j.code;
    if (r.status === 409 && j.code === SNAPSHOT_EXPIRED_CODE) announceExpired(e.message);
    const ra = Number(r.headers.get("Retry-After"));
    if (Number.isFinite(ra) && ra > 0) e.retryAfter = ra;
    throw e;
  }
  return j as T;
}

/** /api/status releaseManifest (src/release-manifest.ts releaseManifestForStatus): tests is null unless check.state is "current" */
export interface ReleaseManifestStatus {
  check: { state: "current" | "other-commit" | "uncommitted-changes" | "running-commit-unknown"; note: string; runningCommit: string; manifestCommit: string };
  builtAt: string;
  git: { commit: string; short: string };
  tests: { ok: boolean; total: number; passed: number; failed: number; skipped: number } | null;
}

export const api = {
  status: () => get<{ coingeckoTier: string; coingeckoCalls: number; rpc: string; slot: number | null; gitCommit?: string; releaseManifest?: ReleaseManifestStatus | null }>("/api/status"),
  discover: (min: number, max: number, limit: number) => get<PoolSummary[]>(`/api/discover?min=${min}&max=${max}&limit=${limit}`),
  pool: (address: string, q: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return get<Analysis>(`/api/pool/${address}?${qs}`);
  },
  /** Exit Certificate download link (same parameters as the pool analysis; SDK checks always on) */
  certificateUrl: (address: string, q: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return src(`/api/certificate/${address}?${qs}`);
  },
  /** Liquidity Passport download link (same parameters as the pool analysis) */
  passportUrl: (address: string, q: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams(Object.entries({ ...q, download: "1" } as Record<string, string | number | undefined>).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return src(`/api/passport/${address}?${qs}`);
  },
  /** Exit Anatomy for the page's scenario (recorded mode: from the committed certificate; `nodes` lowers the census budget) */
  anatomy: (address: string, q: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return get<Anatomy>(`/api/anatomy/${address}?${qs}`);
  },
  /** Exit Anatomy of a recording, by pool (for discovery pages) */
  recordedAnatomy: (pool: string) => get<Anatomy>(`/api/recorded/anatomy/${pool}`),
  /** wallet links (src/wallet-links.ts) for wallets of this pool; recorded mode serves the recording's file */
  walletLinks: (address: string, ids: string[]) => get<WalletLinks>(`/api/wallets/${address}?ids=${ids.join(",")}`),
  architect: (address: string, q: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return get<ArchitectResult>(`/api/architect/${address}?${qs}`);
  },
  changes: (address: string, q: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return get<ChangesResult>(`/api/changes/${address}?${qs}`);
  },
  /** R_k and Q of each kept earlier snapshot (in a recording only when it was recorded with one) */
  changesSeries: (address: string, q: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return get<ChangesSeries>(`/api/changes/${address}/series?${qs}`);
  },
  route: (address: string, q: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return get<RouteResult>(`/api/route/${address}?${qs}`);
  },
  context: (address: string, sell?: string, at?: string) => {
    const qs = new URLSearchParams(Object.entries({ sell, at }).filter(([, v]) => v).map(([k, v]) => [k, String(v)]));
    return get<MarketContext>(`/api/context/${address}${qs.toString() ? `?${qs}` : ""}`);
  },
  /** totalReserveUsd and the pools' market figures are null, with `retention` saying why, once a recording's CoinGecko read is over 24 h old */
  venues: (mint: string) => get<{ mint: string; totalReserveUsd: number | null; pools: PoolSummary[]; retention?: string }>(`/api/venues/${mint}`),
  featured: () => get<Featured | null>("/api/featured"),
  panelLatest: () => get<PanelLatest | null>("/api/panel-latest"),
  /** this pool's entries in the research reports (independence check, routed exit), null where it has none */
  research: (pool: string) => get<{ independence: Record<string, unknown> | null; routedExit: Record<string, unknown> | null }>(`/api/research/${pool}`),
  assetTags: (pools: string[]) => get<Record<string, PoolAssetTags>>(`/api/asset-tags?pools=${pools.join(",")}`),
  recordedManifest: (pool: string) => get<RecordedManifest>(`/api/recorded/manifest?pool=${encodeURIComponent(pool)}`),
  recordedManifests: () => get<RecordedManifest[]>("/api/recorded/manifests"),
  discoveries: () => get<{ format: string; items: Discovery[] }>("/api/discoveries"),
  token: (mint: string, q: { eps: number; sizeUsd: number; pool?: string }) =>
    get<TokenQuorum>(`/api/token/${mint}?eps=${q.eps}&sizeUsd=${q.sizeUsd}${q.pool ? `&pool=${q.pool}` : ""}`),
  compare: (q: { pools?: string; min?: number; max?: number; limit?: number; eps: number; sizeUsd: number }) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    return get<{ eps: number; sizeUsd: number; rows: CompareRow[] }>(`/api/compare?${qs}`);
  },
};
