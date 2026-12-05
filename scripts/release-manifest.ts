/**
 * Write release-manifest.json (repository root, not committed): the git commit (full and short) and
 * whether the working tree is clean, the lockfile's sha256 and the locked versions of the direct
 * dependencies, the node version, the test counts and result (runs vitest on this checkout), the web
 * build result (builds into a scratch directory, never web/dist) and the time.
 * The server shows it in /api/status as `releaseManifest`, checked against the running commit.
 *
 * `npm run build:web` (Render's build command) and `npm run build` run it after building web/dist, as
 * `npm run manifest` (--skip-build --no-fail), so every deployed build carries the results for its own commit.
 *
 *   npx tsx scripts/release-manifest.ts [--out release-manifest.json] [--skip-tests] [--skip-build] [--no-fail]
 *
 * The commit is `git rev-parse HEAD`, else Render's RENDER_GIT_COMMIT (when the build has no .git).
 * Exit code 1 when the tests or the build fail (the manifest is still written), unless --no-fail.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { MANIFEST_FILE, MANIFEST_FORMAT, summarizeVitest, lockedVersions, type ReleaseManifest, type BuildSummary, type TestSummary } from "../src/release-manifest.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (n: string, d: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const OUT = path.resolve(ROOT, opt("out", MANIFEST_FILE));

const git = (...a: string[]) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
/** npx through the shell (npx is a .cmd on Windows); arguments here are fixed, never user input */
const npx = (cmd: string) => spawnSync(`npx ${cmd}`, { cwd: ROOT, shell: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });

function gitState(): ReleaseManifest["git"] {
  let commit: string | null = null, source: ReleaseManifest["git"]["source"] = "unknown", branch: string | null = null;
  let clean: boolean | null = null, changed: string[] = [];
  try { commit = git("rev-parse", "HEAD").toLowerCase(); source = "git"; } catch { /* no .git here */ }
  if (!commit) {
    const env = (process.env.RENDER_GIT_COMMIT ?? "").trim().toLowerCase();
    if (/^[0-9a-f]{7,40}$/.test(env)) { commit = env; source = "RENDER_GIT_COMMIT"; }
  }
  if (source === "git") {
    try { const b = git("rev-parse", "--abbrev-ref", "HEAD"); branch = b === "HEAD" ? null : b; } catch { /* detached or none */ }
    // the manifest itself is ignored by .gitignore, so it never makes the tree dirty
    try { changed = git("status", "--porcelain").split("\n").filter(Boolean).map((l) => l.slice(3)); clean = changed.length === 0; } catch { changed = ["(git status failed)"]; clean = false; }
  }
  const c = commit ?? "unknown";
  return { commit: c, short: commit ? c.slice(0, 7) : "unknown", source, branch, clean, changedFiles: changed };
}

function lockfile(): ReleaseManifest["lockfile"] {
  const file = "package-lock.json";
  try {
    const raw = fs.readFileSync(path.join(ROOT, file));
    const v = JSON.parse(raw.toString("utf8")).lockfileVersion;
    return { file, sha256: createHash("sha256").update(raw).digest("hex"), lockfileVersion: typeof v === "number" ? v : null };
  } catch { return { file, sha256: null, lockfileVersion: null }; }
}

function dependencies(): Record<string, string> {
  try { return lockedVersions(JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")), JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8"))); }
  catch { return {}; }
}

function runTests(): TestSummary {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "td-manifest-"));
  const json = path.join(tmp, "vitest.json");
  const t0 = Date.now();
  npx(`vitest run --reporter=json --outputFile="${json}"`);
  const ms = Date.now() - t0;
  try { return summarizeVitest(JSON.parse(fs.readFileSync(json, "utf8")), ms); }
  catch { return { ok: false, files: 0, total: 0, passed: 0, failed: 0, skipped: 0, durationMs: ms }; }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function buildWeb(): BuildSummary {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "td-manifest-web-"));
  const t0 = Date.now();
  const r = npx(`vite build --config web/vite.config.ts --outDir "${tmp}" --emptyOutDir --logLevel error`);
  const ok = r.status === 0 && fs.existsSync(path.join(tmp, "index.html"));
  fs.rmSync(tmp, { recursive: true, force: true });
  return { ok, durationMs: Date.now() - t0 };
}

const gitAtStart = gitState(); // before tests and build, which must not change tracked files
const manifest: ReleaseManifest = {
  format: MANIFEST_FORMAT,
  builtAt: "",
  git: gitAtStart,
  lockfile: lockfile(),
  dependencies: dependencies(),
  node: process.version,
  tests: args.includes("--skip-tests") ? null : runTests(),
  webBuild: args.includes("--skip-build") ? null : buildWeb(),
};
const gitAtEnd = gitState();
// the tests ran on the tree seen at the start: if HEAD moved or the tree changed meanwhile, say so
if (gitAtEnd.commit !== gitAtStart.commit || gitAtEnd.clean !== gitAtStart.clean) {
  manifest.git = { ...gitAtEnd, clean: gitAtStart.clean === false || gitAtEnd.clean === false ? false : gitAtEnd.clean };
  if (gitAtEnd.commit !== gitAtStart.commit) { manifest.git.clean = false; manifest.git.changedFiles = [`(HEAD moved from ${gitAtStart.short} during the run)`, ...gitAtEnd.changedFiles]; }
}
manifest.builtAt = new Date().toISOString();
fs.writeFileSync(OUT, JSON.stringify(manifest, null, 2) + "\n");
const t = manifest.tests, b = manifest.webBuild;
console.log(`wrote ${path.relative(ROOT, OUT)}: ${manifest.git.short} (${manifest.git.source}${manifest.git.clean === false ? ", dirty" : manifest.git.clean === null ? ", tree not checked" : ""}), node ${manifest.node}, tests ${t ? `${t.passed}/${t.total} ${t.ok ? "ok" : "FAILED"}` : "skipped"}, web build ${b ? (b.ok ? "ok" : "FAILED") : "skipped"}`);
if (((t && !t.ok) || (b && !b.ok)) && !args.includes("--no-fail")) process.exit(1);
