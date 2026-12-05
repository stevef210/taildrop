/**
 * Feature discovery: every module in agent/observe/features/ that exports `FEATURES` is loaded; nothing else
 * has to be wired. A new feature is a new entry (or file) there; registerAll() records it in feature_registry.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Prov, Store } from "../store/db.js";
import { repoPath } from "../store/provenance.js";
import type { FeatureDef } from "./features/types.js";
import { contractOf } from "./contract.js";

export type RegisteredFeature = FeatureDef & { module: string };

const FEATURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "features");

export async function loadFeatures(dir = FEATURE_DIR): Promise<RegisteredFeature[]> {
  const out: RegisteredFeature[] = [];
  const files = fs.readdirSync(dir).filter((f) => /\.(ts|js|mjs)$/.test(f) && !/\.(test|d)\.[cm]?[jt]s$/.test(f)).sort();
  for (const f of files) {
    const mod = await import(pathToFileURL(path.join(dir, f)).href);
    if (!Array.isArray(mod.FEATURES)) continue;
    for (const def of mod.FEATURES as FeatureDef[]) out.push({ ...def, module: repoPath(path.join(dir, f)) });
  }
  const seen = new Map<string, string>();
  for (const d of out) {
    const id = `${d.name}@${d.version}`;
    if (seen.has(id)) throw new Error(`feature ${id} is defined twice (${seen.get(id)} and ${d.module})`);
    seen.set(id, d.module);
    if (!d.inputs.length) throw new Error(`feature ${id} declares no inputs`);
    contractOf(d); // a declared sourceClass that its inputs contradict is refused here
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.version - b.version);
}

export function registerAll(store: Store, defs: RegisteredFeature[], prov: Prov) {
  let added = 0;
  store.tx(() => {
    for (const d of defs) {
      const r = store.registerFeature({
        name: d.name, version: d.version, definition: d.definition, unit: d.unit, inputs: d.inputs, params: d.params ?? [{}],
        availability: availabilityRule(d), latencyMs: d.latencyMs, computeSource: d.compute.toString(), module: d.module,
        contract: contractOf(d) as unknown as Record<string, unknown>,
      }, { ...prov, source_ref: d.module });
      if (r.inserted) added++;
    }
  });
  return { features: defs.length, added };
}

export const availabilityRule = (d: FeatureDef) =>
  `inputs_at = latest knowable time of the declared inputs present (${d.inputs.join(", ")}); available_at = compute end (live) or inputs_at + ${d.latencyMs} ms (backfill)`;
