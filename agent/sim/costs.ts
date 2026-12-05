/**
 * Network costs of one swap transaction. Solana charges the base fee per signature and the
 * priority fee on the compute-unit limit the transaction requests (not on the units it uses), and
 * a transaction that fails on chain (slippage, liquidity) still pays both.
 */
export const WSOL_MINT = "So11111111111111111111111111111111111111112";

export interface NetworkCostConfig {
  /** signatures on the transaction (default 1) */
  signatures?: number;
  /** lamports per signature (default 5000) */
  baseFeeLamportsPerSignature?: number;
  /** compute-unit limit requested (default 200_000; a DLMM swap crossing many bins needs more) */
  computeUnitLimit?: number;
  /** priority fee, micro-lamports per compute unit (default 0) */
  priorityMicroLamportsPerCu?: number;
  /**
   * SOL price in the quote token's UI units, to express the fee in quote. Not needed when the quote
   * token is wSOL. When missing for another quote token, the fee is reported in lamports only.
   */
  solPriceInQuote?: number;
}

export interface NetworkCost {
  baseFeeLamports: bigint;
  priorityFeeLamports: bigint;
  totalLamports: bigint;
  /** total in quote UI units, or null when no SOL price was given for a non-SOL quote token */
  quoteUi: number | null;
}

export function networkCost(cfg: NetworkCostConfig = {}, quoteMint: string): NetworkCost {
  const sigs = BigInt(Math.max(1, Math.floor(cfg.signatures ?? 1)));
  const base = sigs * BigInt(Math.floor(cfg.baseFeeLamportsPerSignature ?? 5000));
  const cu = BigInt(Math.floor(cfg.computeUnitLimit ?? 200_000));
  const micro = BigInt(Math.floor(cfg.priorityMicroLamportsPerCu ?? 0));
  const priority = (cu * micro + 999_999n) / 1_000_000n; // the runtime rounds the priority fee up
  const total = base + priority;
  const sol = Number(total) / 1e9;
  const quoteUi = quoteMint === WSOL_MINT ? sol : cfg.solPriceInQuote !== undefined && Number.isFinite(cfg.solPriceInQuote) ? sol * cfg.solPriceInQuote : null;
  return { baseFeeLamports: base, priorityFeeLamports: priority, totalLamports: total, quoteUi };
}
