/**
 * Release manifest (src/release-manifest.ts, written by scripts/release-manifest.ts): vitest counts,
 * locked dependency versions, /api/status only ever shows known fields of a well-formed manifest, and
 * test results are shown only for the running commit.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { summarizeVitest, parseReleaseManifest, readReleaseManifest, lockedVersions, sameCommit, checkReleaseManifest, releaseManifestForStatus, MANIFEST_FORMAT, MANIFEST_FILE, type ReleaseManifest } from "../src/release-manifest.js";

const A = "a".repeat(40), B = "b".repeat(40);
const good: ReleaseManifest = {
  format: MANIFEST_FORMAT, builtAt: "2026-12-04T20:00:00.000Z",
  git: { commit: A, short: "aaaaaaa", source: "git", branch: "main", clean: true, changedFiles: [] },
  lockfile: { file: "package-lock.json", sha256: "b".repeat(64), lockfileVersion: 3 },
  dependencies: { express: "5.3.0", vitest: "5.1.2" }, node: "v24.19.0",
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
    expect(parseReleaseManifest({ ...good, format: "taildrop-release-manifest/1", generatedAt: good.builtAt })).toBeNull(); // the older format
    expect(parseReleaseManifest({ ...good, git: { ...good.git, clean: null, source: "RENDER_GIT_COMMIT" } })?.git).toMatchObject({ clean: null, source: "RENDER_GIT_COMMIT" });
    expect(parseReleaseManifest({ ...good, git: { ...good.git, source: "made up" } })?.git.source).toBe("unknown");
    expect(parseReleaseManifest({ ...good, dependencies: { express: "5.3.0", "bad key <script>": "1", vite: 8 } })?.dependencies).toEqual({ express: "5.3.0" });
  });

  it("reads the locked version of each direct dependency", () => {
    const pkg = { dependencies: { express: "^5.0.0", "@solana/web3.js": "^1.99.0" }, devDependencies: { vitest: "^5.1.2", missing: "1" } };
    const lock = { lockfileVersion: 3, packages: { "": {}, "node_modules/express": { version: "5.3.0" }, "node_modules/@solana/web3.js": { version: "1.99.1" }, "node_modules/vitest": { version: "5.1.2" } } };
    expect(lockedVersions(pkg, lock)).toEqual({ "@solana/web3.js": "1.99.1", express: "5.3.0", vitest: "5.1.2" });
    expect(lockedVersions(null, null)).toEqual({});
    const repo = lockedVersions(JSON.parse(fs.readFileSync("package.json", "utf8")), JSON.parse(fs.readFileSync("package-lock.json", "utf8")));
    expect(Object.keys(repo)).toEqual(expect.arrayContaining(["express", "vite", "vitest", "@meteora-ag/dlmm"]));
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

  it("compares commits by full id or a prefix of at least 7 hex characters", () => {
    expect(sameCommit(A, A)).toBe(true);
    expect(sameCommit(A.toUpperCase(), A)).toBe(true);
    expect(sameCommit("aaaaaaa", A)).toBe(true);
    expect(sameCommit("aaaaaa", A)).toBe(false); // too short to name a commit
    expect(sameCommit(A, B)).toBe(false);
    expect(sameCommit("unknown", "unknown")).toBe(false);
    expect(sameCommit("", "")).toBe(false);
  });
});

describe("release manifest against the running commit", () => {
  it("shows the test results when the manifest is for the running commit", () => {
    const c = checkReleaseManifest(good, A);
    expect(c).toMatchObject({ state: "current", runningCommit: A, manifestCommit: A });
    expect(c.note).toBe("Tests: 498 passed, 2 skipped at commit aaaaaaa");
    const s = releaseManifestForStatus(good, A)!;
    expect(s.tests).toEqual(good.tests);
    expect(s.check.state).toBe("current");
  });

  it("says 'manifest is for another commit' and withholds the results when the commits differ", () => {
    const c = checkReleaseManifest(good, B);
    expect(c).toMatchObject({ state: "other-commit", note: "manifest is for another commit", runningCommit: B, manifestCommit: A });
    const s = releaseManifestForStatus(good, B)!;
    expect(s.tests).toBeNull();
    expect(s.git.commit).toBe(A); // still says which commit it is for
    expect(JSON.stringify(s)).not.toMatch(/"passed":498/);
  });

  it("withholds results when the running commit is unknown or the tree was dirty", () => {
    expect(checkReleaseManifest(good, "unknown").state).toBe("running-commit-unknown");
    expect(releaseManifestForStatus(good, "unknown")!.tests).toBeNull();
    const dirty = { ...good, git: { ...good.git, clean: false, changedFiles: ["src/x.ts"] } };
    expect(checkReleaseManifest(dirty, A).state).toBe("uncommitted-changes");
    expect(releaseManifestForStatus(dirty, A)!.tests).toBeNull();
    // a manifest whose own commit is unknown never matches
    expect(checkReleaseManifest({ ...good, git: { ...good.git, commit: "unknown" } }, A).state).toBe("other-commit");
  });

  it("accepts Render's checked-out commit when the build had no git, and says the tree was not checked", () => {
    const render = { ...good, git: { ...good.git, source: "RENDER_GIT_COMMIT" as const, clean: null, branch: null } };
    const c = checkReleaseManifest(render, A);
    expect(c.state).toBe("current");
    expect(c.note).toMatch(/working tree not checked/);
  });

  it("reports failing and missing test results as they are", () => {
    expect(checkReleaseManifest({ ...good, tests: { ...good.tests!, ok: false, failed: 3, passed: 495 } }, A).note).toBe("Tests: 3 failed, 495 passed at commit aaaaaaa");
    expect(checkReleaseManifest({ ...good, tests: null }, A).note).toBe("no test results in the manifest at commit aaaaaaa");
  });

  it("is null when the build wrote no manifest", () => {
    expect(releaseManifestForStatus(null, A)).toBeNull();
  });
});
