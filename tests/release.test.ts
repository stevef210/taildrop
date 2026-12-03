/**
 * Release identity in /api/status (src/service.ts readRelease): which build is running, never a secret.
 */
import { describe, it, expect } from "vitest";
import { readRelease } from "../src/service.js";
import { CERT_FORMAT } from "../src/certificate.js";
import { PASSPORT_FORMAT } from "../src/passport.js";

describe("release identity", () => {
  it("prefers Render's commit and the declared build time", () => {
    const r = readRelease({ RENDER_GIT_COMMIT: "39BF9A09E5629A30065DD1C8BB99888FE458F56D", BUILD_TIME: "2026-12-03T10:00:00Z" });
    expect(r.gitCommit).toBe("39bf9a09e5629a30065dd1c8bb99888fe458f56d");
    expect(r.gitCommitSource).toBe("RENDER_GIT_COMMIT");
    expect(r.buildTime).toBe("2026-12-03T10:00:00.000Z");
    expect(r.release).toMatch(/^\d+\.\d+\.\d+/);
    expect(r.certificateVersion).toBe(CERT_FORMAT);
    expect(r.passportFormat).toBe(PASSPORT_FORMAT);
  });

  it("ignores a malformed commit and falls back to git or unknown", () => {
    const r = readRelease({ RENDER_GIT_COMMIT: "not a sha; rm -rf /" });
    expect(r.gitCommitSource).not.toBe("RENDER_GIT_COMMIT");
    expect(r.gitCommit === "unknown" || /^[0-9a-f]{40}$/.test(r.gitCommit)).toBe(true);
  });

  it("is unknown outside a repository with no package.json", () => {
    const r = readRelease({}, "Z:/no/such/dir");
    expect(r).toMatchObject({ release: "unknown", gitCommit: "unknown", gitCommitSource: "unknown", buildTime: null });
  });

  it("carries no environment values beyond the commit and build time", () => {
    const r = readRelease({ RPC_URL: "https://rpc.example.com/?api-key=SECRET", COINGECKO_API_KEY: "SECRET" });
    expect(JSON.stringify(r)).not.toContain("SECRET");
  });
});
