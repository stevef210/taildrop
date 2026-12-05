/** Canonical JSON and hashes for evaluation records. The evaluator's own copy (no import from agent/sim, §8.4). */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Sorted keys, no undefined, non-finite numbers as strings ("Infinity", "NaN"), bigint as decimal. */
export function canonicalJson(x: unknown): string {
  const norm = (v: any): any => {
    if (typeof v === "bigint") return v.toString();
    if (typeof v === "number" && !Number.isFinite(v)) return String(v);
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === "object") {
      const o: Record<string, unknown> = {};
      for (const k of Object.keys(v).sort()) if (v[k] !== undefined && typeof v[k] !== "function") o[k] = norm(v[k]);
      return o;
    }
    return v;
  };
  return JSON.stringify(norm(x));
}
export const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
export const hashOf = (x: unknown) => sha256(canonicalJson(x));

/**
 * The evaluator's code hash: sha256 over its own non-test sources, sorted by name, line endings normalized.
 * Written on every evaluation record, so a record names the exact evaluator that produced it.
 */
export function evaluatorCodeHash(): string {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).sort();
  const h = createHash("sha256");
  for (const f of files) h.update(`${f}\n`).update(fs.readFileSync(path.join(dir, f), "utf8").replace(/\r\n/g, "\n")).update("\n");
  return h.digest("hex");
}
