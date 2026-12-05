/**
 * Feature contract. A feature declares the inputs it reads; the engine hands its compute function a context
 * that exposes only those inputs (reading anything else throws), and sets the value's inputs_at to the latest
 * knowable time among the declared inputs that were present. A feature therefore cannot see the future by
 * accident: it cannot read an input it did not declare, and its time is never typed in by hand.
 *
 * Inputs and their knowable times:
 *   snapshot       this pool's chain read                 snapshot.fetchedAt (set after every account was read)
 *   prev-snapshot  the previous read of the same pool     its fetchedAt (earlier, so never the max in practice)
 *   coingecko      CoinGecko pool record for this cycle   when the CoinGecko response arrived (cache hits keep their first time)
 *   cohort         every snapshot of this cycle           the latest fetchedAt in the cycle (cross-pool features wait for the whole cycle)
 */
import type { PoolSnapshot } from "../../../src/data/meteora.js";
import type { PoolSummary } from "../../../src/data/coingecko.js";
import type { Side } from "../../../src/model/build.js";

export type InputName = "snapshot" | "prev-snapshot" | "coingecko" | "cohort";

export interface CgPoint { at: string; pool: PoolSummary }
export interface Timed<T> { at: string; value: T }

/** Everything a cycle knows about one pool. The engine narrows it per feature. */
export interface FeatureInputs {
  pool: string;
  snapshot?: Timed<PoolSnapshot> | null;
  "prev-snapshot"?: Timed<PoolSnapshot> | null;
  coingecko?: Timed<PoolSummary> | null;
  cohort?: Timed<Array<{ pool: string; snapshot: PoolSnapshot }>> | null;
}

/** What compute() sees: only declared inputs, plus a memo shared by the features of one pool and cycle. */
export interface FeatureCtx {
  pool: string;
  snapshot: PoolSnapshot | null;
  prevSnapshot: PoolSnapshot | null;
  coingecko: PoolSummary | null;
  cohort: Array<{ pool: string; snapshot: PoolSnapshot }> | null;
  /** memoize an expensive derivation (e.g. the built market) for other features of the same pool and cycle */
  memo<T>(key: string, f: () => T): T;
}

export type Cost = "cheap" | "medium" | "expensive";
/** see agent/observe/contract.ts */
export type SourceClass = "chain" | "chain-derived" | "coingecko" | "mixed";
export type TierRequired = "research-valid" | "sensitivity-only" | "any";
/** invariants checked when a value is written; numbers and every element of number vectors */
export interface ValueRange { min?: number; max?: number; integer?: boolean; nonIncreasing?: boolean; nullable?: boolean; allowInfinite?: boolean }

export interface FeatureDef<P extends Record<string, number | string> = Record<string, number | string>> {
  name: string;
  version: number;
  definition: string;
  unit: string;
  inputs: InputName[];
  /** parameter grid; one value per entry ([{}] when the feature has no parameters) */
  params?: P[];
  /** how long the value takes to compute after its inputs are known; used for available_at in backfills */
  latencyMs: number;
  cost: Cost;
  /** a number, null (a real "none", e.g. no finite quorum), a JSON-able structure, or undefined when not computable */
  compute(ctx: FeatureCtx, params: P): unknown;
  /* ---- contract (agent/observe/contract.ts); defaults are filled there ---- */
  /** must match what the inputs make it (inferred when absent) */
  sourceClass?: SourceClass;
  range?: ValueRange;
  nullPolicy?: string;
  maxStalenessSec?: number;
  tierRequired?: TierRequired;
}

export const define = <P extends Record<string, number | string>>(f: FeatureDef<P>) => f as unknown as FeatureDef;

/** Which token a long-tail sale sells: the one that is not a major (SOL, USDC, …); sellX when both or neither are. */
export function longTailSide(snap: PoolSnapshot, majors: Set<string>): Side {
  const xMajor = majors.has(snap.tokenX.mint), yMajor = majors.has(snap.tokenY.mint);
  return xMajor && !yMajor ? "sellY" : "sellX";
}

export const paramsKey = (p: Record<string, unknown>) => Object.keys(p).sort().map((k) => `${k}=${p[k]}`).join(";");
