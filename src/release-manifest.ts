/**
 * Release manifest: what a release was built from and whether it passed, written by
 * scripts/release-manifest.ts to release-manifest.json at the repository root (not committed) and
 * shown in /api/status as `releaseManifest` when the file exists. Holds no secrets: commit, a
 * clean/dirty flag and the names of changed files, the lockfile hash, the node version, test counts,
 * the web build result and times.
 */
import fs from "node:fs";
import path from "node:path";

export const MANIFEST_FILE = "release-manifest.json";
export const MANIFEST_FORMAT = "taildrop-release-manifest/1";

export type TestSummary = { ok: boolean; files: number; total: number; passed: number; failed: number; skipped: number; durationMs: number };
export type BuildSummary = { ok: boolean; durationMs: number };
export type ReleaseManifest = {
  format: typeof MANIFEST_FORMAT;
  generatedAt: string;
  git: { commit: string; branch: string | null; clean: boolean; changedFiles: string[] };
  lockfile: { file: string; sha256: string | null };
  node: string;
  /** null when skipped (--skip-tests) */
  tests: TestSummary | null;
  /** null when skipped (--skip-build) */
  webBuild: BuildSummary | null;
};

/** Counts from vitest's JSON reporter (`vitest run --reporter=json`). */
export function summarizeVitest(j: any, durationMs: number): TestSummary {
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
  const failed = n(j?.numFailedTests), total = n(j?.numTotalTests);
  return {
    ok: j?.success === true && failed === 0 && total > 0,
    files: n(j?.numTotalTestSuites) || (Array.isArray(j?.testResults) ? j.testResults.length : 0),
    total, passed: n(j?.numPassedTests), failed, skipped: n(j?.numPendingTests) + n(j?.numTodoTests), durationMs,
  };
}

const isStr = (x: unknown): x is string => typeof x === "string";
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** Re-shape untrusted JSON into a ReleaseManifest, keeping known fields only; null if it is not one. */
export function parseReleaseManifest(j: any): ReleaseManifest | null {
  if (!j || j.format !== MANIFEST_FORMAT || !isStr(j.generatedAt) || !j.git || !isStr(j.git.commit) || typeof j.git.clean !== "boolean") return null;
  const tests = j.tests && typeof j.tests.ok === "boolean"
    ? { ok: j.tests.ok, files: isNum(j.tests.files) ? j.tests.files : 0, total: isNum(j.tests.total) ? j.tests.total : 0, passed: isNum(j.tests.passed) ? j.tests.passed : 0, failed: isNum(j.tests.failed) ? j.tests.failed : 0, skipped: isNum(j.tests.skipped) ? j.tests.skipped : 0, durationMs: isNum(j.tests.durationMs) ? j.tests.durationMs : 0 }
    : null;
  const webBuild = j.webBuild && typeof j.webBuild.ok === "boolean" ? { ok: j.webBuild.ok, durationMs: isNum(j.webBuild.durationMs) ? j.webBuild.durationMs : 0 } : null;
  return {
    format: MANIFEST_FORMAT,
    generatedAt: j.generatedAt,
    git: { commit: j.git.commit, branch: isStr(j.git.branch) ? j.git.branch : null, clean: j.git.clean, changedFiles: Array.isArray(j.git.changedFiles) ? j.git.changedFiles.filter(isStr).slice(0, 200) : [] },
    lockfile: { file: isStr(j.lockfile?.file) ? j.lockfile.file : "package-lock.json", sha256: isStr(j.lockfile?.sha256) ? j.lockfile.sha256 : null },
    node: isStr(j.node) ? j.node : "unknown",
    tests, webBuild,
  };
}

/** The manifest at <root>/release-manifest.json, or null when there is none (or it is not one). */
export function readReleaseManifest(root: string): ReleaseManifest | null {
  try { return parseReleaseManifest(JSON.parse(fs.readFileSync(path.join(root, MANIFEST_FILE), "utf8"))); } catch { return null; }
}
