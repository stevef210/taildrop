/**
 * Release manifest (src/release-manifest.ts, written by scripts/release-manifest.ts): vitest counts,
 * and /api/status only ever shows known fields of a well-formed manifest.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { summarizeVitest, parseReleaseManifest, readReleaseManifest, MANIFEST_FORMAT, MANIFEST_FILE } from "../src/release-manifest.js";

const good = {
  format: MANIFEST_FORMAT, generatedAt: "2026-12-04T20:00:00.000Z",
  git: { commit: "a".repeat(40), branch: "main", clean: true, changedFiles: [] },
  lockfile: { file: "package-lock.json", sha256: "b".repeat(64) }, node: "v22.0.0",
  tests: { ok: true, files: 40, total: 500, passed: 498, failed: 0, skipped: 2, durationMs: 9000 },
  webBuild: { ok: true, durationMs: 4000 },
};

describe("release manifest", () => {
  it("summarizes vitest's JSON report", () => {
    expect(summarizeVitest({ success: true, testResults: [{}, {}, {}], numTotalTestSuites: 9, numTotalTests: 10, numPassedTests: 9, numFailedTests: 0, numPendingTests: 1, numTodoTests: 0 }, 5)).toEqual({ ok: true, files: 3, total: 10, passed: 9, failed: 0, skipped: 1, durationMs: 5 });
    expect(summarizeVitest({ success: false, numTotalTests: 10, numPassedTests: 9, numFailedTests: 1 }, 5).ok).toBe(false);
    expect(summarizeVitest({ success: true, numTotalTests: 0 }, 5).ok).toBe(false); // no tests is not a pass
    expect(summarizeVitest(null, 5).ok).toBe(false);
  });

  it("keeps known fields only and rejects anything that is not a manifest", () => {
    expect(parseReleaseManifest(good)).toEqual(good);
    const extra = parseReleaseManifest({ ...good, secret: "x", git: { ...good.git, token: "y" } })!;
    expect(JSON.stringify(extra)).not.toMatch(/secret|token/);
    expect(parseReleaseManifest({ ...good, format: "other" })).toBeNull();
    expect(parseReleaseManifest({ ...good, git: { commit: 1 } })).toBeNull();
    expect(parseReleaseManifest({ ...good, tests: null, webBuild: undefined })).toMatchObject({ tests: null, webBuild: null });
  });

  it("reads <root>/release-manifest.json, or null when there is none", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdman-"));
    expect(readReleaseManifest(dir)).toBeNull();
    fs.writeFileSync(path.join(dir, MANIFEST_FILE), "{not json");
    expect(readReleaseManifest(dir)).toBeNull();
    fs.writeFileSync(path.join(dir, MANIFEST_FILE), JSON.stringify(good));
    expect(readReleaseManifest(dir)?.git.commit).toBe("a".repeat(40));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
