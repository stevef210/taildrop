/**
 * The feature catalog the rule checker and the detectors check names against: every registered name@version with
 * its parameter grid (as store params keys), unit, latency and source class. Built from a store's feature_registry
 * (+ feature_contracts when present), which is what that store can actually hold, or from the code's feature
 * definitions (agent/observe/features), which is what the observer would compute.
 */
import type { DatabaseSync } from "node:sqlite";
import { canonicalJson, sha256 } from "../store/provenance.js";
import { inferSourceClass, contractOf } from "../observe/contract.js";
import { paramsKey, type InputName } from "../observe/features/types.js";
import type { RegisteredFeature } from "../observe/registry.js";

export interface CatalogEntry {
  id: string;
  name: string;
  version: number;
  unit: string;
  /** params keys of the grid ("" for a feature without parameters) */
  params: string[];
  latencyMs: number;
  inputs: string[];
  /** chain | chain-derived | coingecko | mixed */
  sourceClass: string;
  tierRequired: string;
}
export type FeatureCatalog = Map<string, CatalogEntry>;

export const isChainSource = (s: string) => s === "chain" || s === "chain-derived";

export function catalogFromDefs(defs: RegisteredFeature[]): FeatureCatalog {
  const out: FeatureCatalog = new Map();
  for (const d of defs) {
    const c = contractOf(d);
    out.set(`${d.name}@${d.version}`, {
      id: `${d.name}@${d.version}`, name: d.name, version: d.version, unit: d.unit, params: (d.params ?? [{}]).map((p) => paramsKey(p)),
      latencyMs: d.latencyMs, inputs: [...d.inputs], sourceClass: c.sourceClass, tierRequired: c.tierRequired,
    });
  }
  return out;
}

export function catalogFromStore(db: DatabaseSync): FeatureCatalog {
  const hasContracts = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'feature_contracts'").get();
  const contracts = new Map(hasContracts
    ? (db.prepare("SELECT name, version, contract_json FROM feature_contracts").all() as any[]).map((r) => [`${r.name}@${r.version}`, JSON.parse(r.contract_json)])
    : []);
  const out: FeatureCatalog = new Map();
  for (const r of db.prepare("SELECT name, version, unit, inputs_json, params_json, latency_ms FROM feature_registry ORDER BY name, version").all() as any[]) {
    const id = `${r.name}@${r.version}`;
    const inputs = JSON.parse(r.inputs_json) as string[];
    const params = (JSON.parse(r.params_json) as Record<string, unknown>[]).map((p) => paramsKey(p ?? {}));
    const c = contracts.get(id);
    const sourceClass = c?.sourceClass ?? inferSourceClass(inputs as InputName[]);
    out.set(id, {
      id, name: r.name, version: Number(r.version), unit: r.unit, params: params.length ? params : [""], latencyMs: Number(r.latency_ms), inputs,
      sourceClass, tierRequired: c?.tierRequired ?? (sourceClass === "coingecko" ? "any" : "research-valid"),
    });
  }
  return out;
}

/** hash of the catalog a registration was checked against (stored in the prereg document) */
export const catalogHash = (c: FeatureCatalog) => sha256(canonicalJson([...c.values()].sort((a, b) => a.id.localeCompare(b.id))));
