/**
 * Feature contracts (Undertow spec §6). Every feature version has one, stored in feature_contracts when it is
 * registered; changing it for the same version is refused, like a changed definition.
 *
 *   sourceClass      chain          only this pool's chain read
 *                    chain-derived  several chain reads (the previous read of the pool, or the cycle's cohort)
 *                    coingecko      only CoinGecko data
 *                    mixed          chain read and CoinGecko data
 *                    Inferred from the declared inputs; a feature that declares one must match. Anything with a
 *                    CoinGecko input is never "chain".
 *   range            invariants checked when a value is written: min, max, integer, nonIncreasing (vectors), nullable.
 *                    A violation is stored with the value as quality_flags, never fixed silently.
 *   nullPolicy       when null is written and what it means (undefined = not computable, no row).
 *   maxStalenessSec  an input older than this relative to the snapshot (CoinGecko vs the chain read) counts as absent.
 *   availability     t_avail = max over the declared inputs present (inputs_at), plus compute time (live) or latencyMs (backfill).
 *   tierRequired     the least observation tier (G1–G7, agent/observe/quality.ts) for the value to count as research-valid.
 *   expires          CoinGecko-derived values carry expires_at = fetch + 24 h (CoinGecko API Terms 6.1.1) and are purged.
 *   codeHash         sha256 of the compute function's source (whitespace-normalized): a silent edit is a new version.
 */
import { canonicalJson, sha256 } from "../store/provenance.js";
import type { FeatureDef, InputName, SourceClass, TierRequired, ValueRange } from "./features/types.js";

export const CONTRACT_VERSION = 1;

export function inferSourceClass(inputs: InputName[]): SourceClass {
  const cg = inputs.includes("coingecko");
  const chain = inputs.some((i) => i !== "coingecko");
  if (cg) return chain ? "mixed" : "coingecko";
  return inputs.includes("prev-snapshot") || inputs.includes("cohort") ? "chain-derived" : "chain";
}

export const isChainClass = (s: SourceClass) => s === "chain" || s === "chain-derived";

export interface FeatureContract {
  contractVersion: number;
  name: string;
  version: number;
  sourceClass: SourceClass;
  inputs: InputName[];
  unit: string;
  range: ValueRange | null;
  nullPolicy: string;
  maxStalenessSec: number | null;
  availability: string;
  tierRequired: TierRequired;
  expires: string | null;
  codeHash: string;
}

export const codeHashOf = (d: FeatureDef) => sha256(d.compute.toString().replace(/\s+/g, " "));

export function contractOf(d: FeatureDef): FeatureContract {
  const inferred = inferSourceClass(d.inputs);
  if (d.sourceClass && d.sourceClass !== inferred) throw new Error(`feature ${d.name}@${d.version}: declares sourceClass ${d.sourceClass}, its inputs make it ${inferred}`);
  const cg = d.inputs.includes("coingecko");
  return {
    contractVersion: CONTRACT_VERSION,
    name: d.name, version: d.version, sourceClass: inferred, inputs: [...d.inputs], unit: d.unit,
    range: d.range ?? null,
    nullPolicy: d.nullPolicy ?? "null is a real 'none' as the definition states; a value that cannot be computed from these inputs is not written",
    maxStalenessSec: d.maxStalenessSec ?? (cg ? 3600 : null),
    availability: `t_avail = max knowable time of the declared inputs present (${d.inputs.join(", ")}), then compute end (live) or + ${d.latencyMs} ms (backfill)`,
    tierRequired: d.tierRequired ?? (inferred === "coingecko" ? "any" : "research-valid"),
    expires: cg ? "values that read CoinGecko data: expires_at = CoinGecko fetch + 24 h (API Terms 6.1.1), purged with the source" : null,
    codeHash: codeHashOf(d),
  };
}

export const contractHash = (c: FeatureContract) => sha256(canonicalJson(c));

const REL_TOL = 1e-9;

/** Invariant violations of one value under its contract (empty = fine). Structures are checked only for nullability. */
export function checkValue(c: Pick<FeatureContract, "range">, value: unknown): string[] {
  const r = c.range;
  if (!r) return [];
  const out: string[] = [];
  if (value === null) return r.nullable === false ? ["null-not-allowed"] : [];
  const one = (x: unknown, where: string) => {
    if (x === null) { if (r.nullable === false) out.push(`null-not-allowed${where}`); return; }
    if (typeof x !== "number") { out.push(`not-a-number${where}`); return; }
    if (!Number.isFinite(x)) { if (!r.allowInfinite) out.push(`not-finite${where}`); return; }
    if (r.min !== undefined && x < r.min - Math.abs(r.min) * REL_TOL) out.push(`below-min${where}: ${x} < ${r.min}`);
    if (r.max !== undefined && x > r.max + Math.abs(r.max) * REL_TOL) out.push(`above-max${where}: ${x} > ${r.max}`);
    if (r.integer && !Number.isInteger(x)) out.push(`not-integer${where}: ${x}`);
  };
  if (Array.isArray(value)) {
    value.forEach((x, i) => one(x, `[${i}]`));
    if (r.nonIncreasing) for (let i = 1; i < value.length; i++) {
      const a = value[i - 1], b = value[i];
      if (typeof a === "number" && typeof b === "number" && b > a + Math.abs(a) * REL_TOL) { out.push(`increases-at[${i}]: ${b} > ${a}`); break; }
    }
  } else if (typeof value === "number") one(value, "");
  else if (r.min !== undefined || r.max !== undefined || r.integer) out.push("not-a-number");
  return out;
}
