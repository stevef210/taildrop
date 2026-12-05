/**
 * Point-in-time feature computation. For each feature and parameter set, compute() receives a context with
 * only the declared inputs (an undeclared one throws), and the engine stamps:
 *   inputs_at     the latest knowable time among the declared inputs that are present;
 *   available_at  live: when the computation finished (≥ inputs_at); backfill: inputs_at + the feature's latencyMs;
 *   computed_at   the wall clock of this computation.
 * Memoized derivations are shared between features only when the reader declared every input the memo read.
 */
import { cgExpiry, type Prov, type Store } from "../store/db.js";
import { paramsKey, type Cost, type FeatureCtx, type FeatureInputs, type InputName } from "./features/types.js";
import type { RegisteredFeature } from "./registry.js";
import { checkValue, contractOf, type FeatureContract } from "./contract.js";

export interface ComputedValue {
  def: RegisteredFeature;
  params: Record<string, number | string>;
  paramsKey: string;
  value: unknown;
  inputsAt: string;
  availableAt: string;
  computedAt: string;
  ms: number;
  /** set when the computation read CoinGecko data (directly or through a memo): purged 24 h after that data's fetch */
  expiresAt: string | null;
  /** contract invariants the value breaks (stored with it as quality_flags) */
  flags: string[];
}

export interface ComputeResult {
  values: ComputedValue[];
  /** not computable from these inputs (compute returned undefined) */
  skipped: Array<{ name: string; params: string; reason: string }>;
  errors: Array<{ name: string; params: string; error: string }>;
}

const COST_RANK: Record<Cost, number> = { cheap: 0, medium: 1, expensive: 2 };
const CTX_KEY: Record<InputName, keyof FeatureCtx> = { snapshot: "snapshot", "prev-snapshot": "prevSnapshot", coingecko: "coingecko", cohort: "cohort" };

export interface ComputeOptions {
  mode: "live" | "backfill";
  /** skip features above this cost */
  maxCost?: Cost;
  /** only these feature names */
  only?: (name: string) => boolean;
  /** stop starting new features after this wall time (ms) for this pool; features run cheapest cost tier first */
  budgetMs?: number;
  now?: () => number;
}

export function computeFeatures(defs: RegisteredFeature[], allInputs: FeatureInputs, opts: ComputeOptions): ComputeResult {
  const now = opts.now ?? Date.now;
  const start = now();
  const out: ComputeResult = { values: [], skipped: [], errors: [] };
  const memo = new Map<string, { value: unknown; used: Set<InputName> }>();
  const trackers: Array<Set<InputName>> = [];
  const contracts = new Map<RegisteredFeature, FeatureContract>();

  // cheap features first: the pool time budget (budgetMs) then cuts the expensive tail, never the cheap state features
  // (defs arrive sorted by name, which would put anat.* first). Values do not depend on the order; only live stamps do.
  const ordered = defs.map((d, i) => ({ d, i })).sort((a, b) => COST_RANK[a.d.cost] - COST_RANK[b.d.cost] || a.i - b.i).map((x) => x.d);
  for (const def of ordered) {
    const contract = contracts.get(def) ?? contractOf(def);
    contracts.set(def, contract);
    // an input older than the contract's staleness limit, measured against the chain read, counts as absent
    let inputs = allInputs;
    if (contract.maxStalenessSec !== null && allInputs.snapshot) {
      const ref = Date.parse(allInputs.snapshot.at), lim = contract.maxStalenessSec * 1000;
      const stale = (["coingecko"] as const).filter((n) => allInputs[n] && Math.abs(Date.parse(allInputs[n]!.at) - ref) > lim);
      if (stale.length) { inputs = { ...allInputs }; for (const n of stale) inputs[n] = null; }
    }
    const timeOf = (n: InputName) => (inputs[n] ? inputs[n]!.at : null);
    if (opts.only && !opts.only(def.name)) continue;
    if (opts.maxCost && COST_RANK[def.cost] > COST_RANK[opts.maxCost]) { out.skipped.push({ name: def.name, params: "*", reason: `cost ${def.cost} above ${opts.maxCost}` }); continue; }
    if (opts.budgetMs !== undefined && now() - start > opts.budgetMs) { out.skipped.push({ name: def.name, params: "*", reason: "pool time budget spent" }); continue; }
    const declared = new Set(def.inputs);
    if (!def.inputs.some((n) => inputs[n])) { out.skipped.push({ name: def.name, params: "*", reason: "no declared input present" }); continue; }
    // the chain read is required by every feature that declares it; other inputs may be absent (compute decides)
    if (declared.has("snapshot") && !inputs.snapshot) { out.skipped.push({ name: def.name, params: "*", reason: "no snapshot" }); continue; }
    const times = def.inputs.map(timeOf).filter((t): t is string => t !== null);
    const inputsAt = times.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));

    const ctx = {
      pool: inputs.pool,
      memo<T>(key: string, f: () => T): T {
        const hit = memo.get(key);
        if (hit) {
          for (const u of hit.used) if (!declared.has(u)) throw new Error(`${def.name} reads input "${u}" through memo "${key}" without declaring it`);
          for (const t of trackers) for (const u of hit.used) t.add(u);
          return hit.value as T;
        }
        const used = new Set<InputName>();
        trackers.push(used);
        try {
          const value = f();
          memo.set(key, { value, used: new Set(used) });
          return value;
        } finally {
          trackers.pop();
          for (const t of trackers) for (const u of used) t.add(u);
        }
      },
    } as FeatureCtx;
    for (const n of Object.keys(CTX_KEY) as InputName[]) {
      Object.defineProperty(ctx, CTX_KEY[n], {
        enumerable: true,
        get() {
          if (!declared.has(n)) throw new Error(`${def.name} reads undeclared input "${n}"`);
          for (const t of trackers) t.add(n);
          return inputs[n]?.value ?? null;
        },
      });
    }

    for (const params of def.params ?? [{}]) {
      const pk = paramsKey(params);
      const t0 = now();
      const used = new Set<InputName>();
      trackers.push(used);
      try {
        const value = def.compute(ctx, params as any);
        if (value === undefined) { out.skipped.push({ name: def.name, params: pk, reason: "not computable from these inputs" }); continue; }
        const t1 = now();
        const computedAt = new Date(t1).toISOString();
        const availableAt = opts.mode === "live"
          ? new Date(Math.max(t1, Date.parse(inputsAt))).toISOString()
          : new Date(Date.parse(inputsAt) + def.latencyMs).toISOString();
        const expiresAt = used.has("coingecko") && inputs.coingecko ? cgExpiry(inputs.coingecko.at) : null;
        out.values.push({ def, params, paramsKey: pk, value, inputsAt, availableAt, computedAt, ms: t1 - t0, expiresAt, flags: checkValue(contract, value) });
      } catch (e) {
        out.errors.push({ name: def.name, params: pk, error: (e as Error).message.slice(0, 300) });
      } finally {
        trackers.pop();
      }
    }
  }
  return out;
}

/**
 * Write computed values; idempotent (same feature, params, pool and inputs_at is one row). Values derived from
 * CoinGecko data already past its 24 h retention are not stored; they are counted in `expired`.
 */
export function persistFeatures(store: Store, pool: string | null, values: ComputedValue[], prov: Prov, link: { observationId?: number | null; inputObs?: number[] } = {}, now = Date.now()) {
  let inserted = 0, expired = 0;
  store.tx(() => {
    for (const v of values) {
      if (v.expiresAt && Date.parse(v.expiresAt) <= now) { expired++; continue; }
      const r = store.insertFeature({
        ...prov, name: v.def.name, version: v.def.version, params_key: v.paramsKey, pool, observation_id: link.observationId ?? null,
        value: v.value, inputs_at: v.inputsAt, available_at: v.availableAt, computed_at: v.computedAt, input_obs: link.inputObs, expires_at: v.expiresAt, quality_flags: v.flags,
      }, now);
      if (r.inserted) inserted++;
    }
  });
  return { inserted, expired };
}
