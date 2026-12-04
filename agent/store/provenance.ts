/** Code provenance for store rows: the git commit of this checkout, marked dirty when agent/ or src/ has local changes. */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

let cached: string | null = null;
/** "<sha>" or "<sha>-dirty"; "unknown" outside a git checkout. */
export function codeCommit(): string {
  if (cached) return cached;
  const git = (...a: string[]) => execFileSync("git", a, { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  let sha = "unknown";
  try { sha = git("rev-parse", "HEAD"); } catch { return (cached = sha); }
  let dirty = false;
  try { dirty = git("status", "--porcelain", "--", "agent", "src").length > 0; } catch { /* unknown: treat as clean */ }
  return (cached = dirty ? `${sha}-dirty` : sha);
}

export const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

/** JSON with sorted keys and bigint as decimal strings, so equal content hashes equal. */
export function canonicalJson(v: unknown): string {
  return JSON.stringify(v, (_k, x) => {
    if (typeof x === "bigint") return x.toString();
    if (x instanceof Map) return Object.fromEntries([...x.entries()].map(([k, val]) => [String(k), val]));
    if (x && typeof x === "object" && !Array.isArray(x) && !ArrayBuffer.isView(x)) {
      return Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as any)[k]]));
    }
    if (ArrayBuffer.isView(x)) return Array.from(x as any);
    return x;
  });
}

export const newRunId = (kind: string, at = new Date()) => `${kind}-${at.toISOString().replace(/[-:.]/g, "").slice(0, 15)}Z-${randomUUID().slice(0, 8)}`;

/** Repo-relative path with forward slashes (stable across machines). */
export const repoPath = (abs: string) => path.relative(REPO_ROOT, abs).split(path.sep).join("/");
