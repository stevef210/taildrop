export interface Member { id: string; quoteValue: number; capacity: number; programOwned: boolean; kind: string; positions: number }
export interface QuoteCheck { amountIn: number; sdkOut: number | null; sdkConsumedIn: number | null; engineOut: number | null; relError: number | null; note?: string }
export interface PoolSummary {
  address: string; name: string; dex: string; baseToken: string; quoteToken: string; baseSymbol?: string; quoteSymbol?: string;
  reserveUsd: number | null; volume24hUsd: number | null; baseTokenPriceUsd: number | null; createdAt: string | null; transactions24h: number | null;
  supported?: boolean; reserveShare?: number | null;
}
export interface Bucket { priceHigh: number; priceLow: number; total: number; worst1: number; worst2: number; worst3: number; locked: number; unattributed: number; limitOrders: number; bins: number }
export interface Analysis {
  pool: string; fetchedAt: string; slots: Record<string, number>; side: "sellX" | "sellY";
  soldToken: { mint: string; decimals: number }; quoteToken: { mint: string; decimals: number };
  params: { eps: number; size: number | null; refPrice: number; spotPrice: number; tau: number; activeFee: number };
  pair: { binStep: number; activeId: number; supportLimitOrder: boolean };
  baselineDepth: number; worstDepth: number[]; naiveDepth: number[]; quorum: number | null;
  bounds: { low: number | null; high: number | null } | null;
  scenarios: Array<{ key: string; label: string; controllers: number; worstDepth: number[]; floorDepth: number; quorum: number | null | undefined }>;
  coalitions: Array<{ k: number; worstDepth: number; members: Member[] }>;
  quorumMap: { sizes: number[]; rows: Array<{ eps: number; baseline: number; row: Array<number | null> }> };
  executionCurve: Array<{ q: number; proceeds: number; avgPrice: number; marginalPrice: number }>;
  liquidityMap: { aboveReference: number; buckets: Bucket[] };
  binCount: number;
  controllers: { count: number; hhi: number; top: Array<Member & { addresses: string[]; share: number; limitOrders: number }> };
  coverage: {
    quoteTotal: number; attributedLp: number; attributedLimitOrders: number; locked: number; unattributed: number; attributedFraction: number;
    shareReconciliation: { binsWithSupply: number; mismatchedBins: number; overAttributedBins: number; relativeShareGap: number };
    unknownAccounts: number; lockedPositions: number; token2022: boolean; transferFee: boolean; slotSpread: number;
  };
  breakpoints: number;
  verification: null | { baseline: QuoteCheck[]; counterfactual: Array<{ k: number; checks: QuoteCheck[] }> };
  market: { coingecko: PoolSummary | null; soldUsd: number | null; quoteUsd: number | null; marketReference: number | null; poolVsMarket: number | null; referenceUsed: string };
  tokens: { sold: { mint: string; symbol?: string }; quote: { mint: string; symbol?: string } };
}
export interface CompareRow {
  pool: string; name?: string | null; sold?: string; quote?: string; reserveUsd?: number | null; volume24hUsd?: number | null;
  controllers?: number; hhi?: number; topShare?: number | null; sizeUsd?: number | null; baselineDepthUsd?: number | null;
  worst1DepthUsd?: number | null; worst2DepthUsd?: number | null; naive1DepthUsd?: number | null; quorum?: number | null;
  bounds?: { low: number | null; high: number | null } | null; attributedFraction?: number; lockedShare?: number; reconciled?: boolean; activeFee?: number; error?: string;
}

async function get<T>(url: string): Promise<T> {
  const r = await fetch(url);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j as T;
}

export const api = {
  status: () => get<{ coingeckoTier: string; coingeckoCalls: number; rpc: string; slot: number | null }>("/api/status"),
  discover: (min: number, max: number, limit: number) => get<PoolSummary[]>(`/api/discover?min=${min}&max=${max}&limit=${limit}`),
  pool: (address: string, q: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return get<Analysis>(`/api/pool/${address}?${qs}`);
  },
  venues: (mint: string) => get<{ mint: string; totalReserveUsd: number; pools: PoolSummary[] }>(`/api/venues/${mint}`),
  compare: (q: { pools?: string; min?: number; max?: number; limit?: number; eps: number; sizeUsd: number }) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    return get<{ eps: number; sizeUsd: number; rows: CompareRow[] }>(`/api/compare?${qs}`);
  },
};
