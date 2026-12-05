/**
 * Release manifest: what a release was built from and whether its tests passed, written by
 * scripts/release-manifest.ts to release-manifest.json at the repository root (not committed).
 * `npm run build` (and `npm run build:web`, which Render's build command runs) writes it after the web
 * build, running the test suite on the checkout being deployed.
 *
 * /api/status shows it as `releaseManifest` together with a check against the running commit
 * (checkReleaseManifest): test results are shown only when the manifest was produced for the commit
 * that is running, from a clean tree; otherwise the check says why, e.g. "manifest is for another commit".
 *
 * Holds no secrets: commit, a clean/dirty flag and the names of changed files, the lockfile hash, the
 * locked versions of the direct dependencies, the node version, test counts, the web build result and times.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export const MANIFEST_FILE = "release-manifest.json";
export const MANIFEST_FORMAT = "taildrop-release-manifest/2";

export type TestSummary = { ok: boolean; files: number; total: number; passed: number; failed: number; skipped: number; durationMs: number };
export type BuildSummary = { ok: boolean; durationMs: number };
export type CommitSource = "git" | "RENDER_GIT_COMMIT" | "unknown";
export type ReleaseManifest = {
  format: typeof MANIFEST_FORMAT;
  /** when the manifest was written (the end of the build step) */
  builtAt: string;
  git: {
    commit: string; short: string; source: CommitSource; branch: string | null;
    /** null when the tree could not be checked (no git in the build environment) */
    clean: boolean | null;
    changedFiles: string[];
  };
  lockfile: { file: string; sha256: string | null; lockfileVersion: number | null };
  /** direct dependencies and devDependencies of package.json, at the versions package-lock.json resolves */
  dependencies: Record<string, string>;
  node: string;
  /** null when skipped (--skip-tests) */
  tests: TestSummary | null;
  /** null when skipped (--skip-build, e.g. when the npm build step built web/dist just before) */
  webBuild: BuildSummary | null;
};

/** Counts from vitest's JSON reporter (`vitest run --reporter=json`). */
export function summarizeVitest(j: any, durationMs: number): TestSummary {
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
  const failed = n(j?.numFailedTests), total = n(j?.numTotalTests);
  return {
    ok: j?.success === true && failed === 0 && total > 0,
    files: Array.isArray(j?.testResults) ? j.testResults.length : 0,
    total, passed: n(j?.numPassedTests), failed, skipped: n(j?.numPendingTests) + n(j?.numTodoTests), durationMs,
  };
}

/**
 * sha256 of the lockfile as committed: CRLF line endings are read as LF first. A Windows checkout with
 * core.autocrlf has CRLF in the working tree while the repository (and Render's Linux build) has LF, so
 * hashing the raw bytes there gave a digest that matched no committed lockfile.
 */
export function lockfileSha256(raw: Buffer | string): string {
  const text = Buffer.isBuffer(raw) ? raw.toString("utf8") : raw;
  return createHash("sha256").update(text.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

/** The locked version of each direct dependency (package.json) in package-lock.json (lockfile v2/v3 `packages`). */
export function lockedVersions(pkg: any, lock: any): Record<string, string> {
  const names = [...Object.keys(pkg?.dependencies ?? {}), ...Object.keys(pkg?.devDependencies ?? {})].sort();
  const out: Record<string, string> = {};
  for (const name of names) {
    const v = lock?.packages?.[`node_modules/${name}`]?.version ?? lock?.dependencies?.[name]?.version;
    if (typeof v === "string") out[name] = v;
  }
  return out;
}

const isStr = (x: unknown): x is string => typeof x === "string";
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const SOURCES: CommitSource[] = ["git", "RENDER_GIT_COMMIT", "unknown"];

/** Re-shape untrusted JSON into a ReleaseManifest, keeping known fields only; null if it is not one. */
export function parseReleaseManifest(j: any): ReleaseManifest | null {
  if (!j || j.format !== MANIFEST_FORMAT || !isStr(j.builtAt) || !j.git || !isStr(j.git.commit) || !(typeof j.git.clean === "boolean" || j.git.clean === null)) return null;
  const tests = j.tests && typeof j.tests.ok === "boolean"
    ? { ok: j.tests.ok, files: isNum(j.tests.files) ? j.tests.files : 0, total: isNum(j.tests.total) ? j.tests.total : 0, passed: isNum(j.tests.passed) ? j.tests.passed : 0, failed: isNum(j.tests.failed) ? j.tests.failed : 0, skipped: isNum(j.tests.skipped) ? j.tests.skipped : 0, durationMs: isNum(j.tests.durationMs) ? j.tests.durationMs : 0 }
    : null;
  const webBuild = j.webBuild && typeof j.webBuild.ok === "boolean" ? { ok: j.webBuild.ok, durationMs: isNum(j.webBuild.durationMs) ? j.webBuild.durationMs : 0 } : null;
  const dependencies: Record<string, string> = {};
  if (j.dependencies && typeof j.dependencies === "object") {
    for (const [k, v] of Object.entries(j.dependencies).slice(0, 200)) if (/^[@a-z0-9][\w./-]*$/i.test(k) && isStr(v) && v.length <= 64) dependencies[k] = v;
  }
  return {
    format: MANIFEST_FORMAT,
    builtAt: j.builtAt,
    git: {
      commit: j.git.commit, short: isStr(j.git.short) ? j.git.short : j.git.commit.slice(0, 7),
      source: SOURCES.includes(j.git.source) ? j.git.source : "unknown",
      branch: isStr(j.git.branch) ? j.git.branch : null, clean: j.git.clean,
      changedFiles: Array.isArray(j.git.changedFiles) ? j.git.changedFiles.filter(isStr).slice(0, 200) : [],
    },
    lockfile: { file: isStr(j.lockfile?.file) ? j.lockfile.file : "package-lock.json", sha256: isStr(j.lockfile?.sha256) ? j.lockfile.sha256 : null, lockfileVersion: isNum(j.lockfile?.lockfileVersion) ? j.lockfile.lockfileVersion : null },
    dependencies,
    node: isStr(j.node) ? j.node : "unknown",
    tests, webBuild,
  };
}

/** The manifest at <root>/release-manifest.json, or null when there is none (or it is not one). */
export function readReleaseManifest(root: string): ReleaseManifest | null {
  try { return parseReleaseManifest(JSON.parse(fs.readFileSync(path.join(root, MANIFEST_FILE), "utf8"))); } catch { return null; }
}

const sha = (x: string) => (/^[0-9a-f]{7,40}$/i.test(x.trim()) ? x.trim().toLowerCase() : null);

/** Two commit ids name the same commit: both are hex ids of at least 7 characters and one is a prefix of the other. */
export function sameCommit(a: string, b: string): boolean {
  const x = sha(a), y = sha(b);
  return !!x && !!y && (x.startsWith(y) || y.startsWith(x));
}

export type ManifestState = "current" | "other-commit" | "uncommitted-changes" | "running-commit-unknown";
export type ManifestCheck = { state: ManifestState; note: string; runningCommit: string; manifestCommit: string };

/**
 * Whether a manifest's results belong to the running commit. Only "current" lets its tests be shown as
 * this build's: the manifest's commit is the running one and its tree was clean (or, with no git in the
 * build environment, the commit is the one Render checked out).
 */
export function checkReleaseManifest(m: ReleaseManifest, runningCommit: string): ManifestCheck {
  const base = { runningCommit, manifestCommit: m.git.commit };
  if (!sha(runningCommit)) return { ...base, state: "running-commit-unknown", note: "the running commit is unknown, so the manifest cannot be tied to it" };
  if (!sameCommit(m.git.commit, runningCommit)) return { ...base, state: "other-commit", note: "manifest is for another commit" };
  if (m.git.clean === false) return { ...base, state: "uncommitted-changes", note: "manifest was produced from uncommitted changes, not from this commit alone" };
  const t = m.tests;
  const at = `at commit ${m.git.short}`;
  const tree = m.git.clean === null ? " (working tree not checked: no git in the build)" : "";
  const note = !t ? `no test results in the manifest ${at}`
    : t.ok ? `Tests: ${t.passed} passed${t.skipped ? `, ${t.skipped} skipped` : ""} ${at}${tree}`
    : `Tests: ${t.failed} failed, ${t.passed} passed ${at}${tree}`;
  return { ...base, state: "current", note };
}

/**
 * What /api/status shows: the manifest with its check against the running commit. Test results are
 * withheld (null) unless the check is "current", so a stale or foreign manifest never claims them.
 */
export function releaseManifestForStatus(m: ReleaseManifest | null, runningCommit: string) {
  if (!m) return null;
  const check = checkReleaseManifest(m, runningCommit);
  return { check, ...m, tests: check.state === "current" ? m.tests : null };
}
