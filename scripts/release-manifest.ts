/**
 * Write release-manifest.json (repository root, not committed): the git commit and whether the working
 * tree is clean, the lockfile's sha256, the node version, the test count and result (runs vitest),
 * the web build result (builds into a scratch directory, never web/dist) and the time.
 * The server shows it in /api/status as `releaseManifest` when the file exists.
 *
 *   npx tsx scripts/release-manifest.ts [--out release-manifest.json] [--skip-tests] [--skip-build]
 *
 * Exit code 1 when the tests or the build fail (the manifest is still written).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { MANIFEST_FILE, MANIFEST_FORMAT, summarizeVitest, type ReleaseManifest, type BuildSummary, type TestSummary } from "../src/release-manifest.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (n: string, d: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const OUT = path.resolve(ROOT, opt("out", MANIFEST_FILE));

const git = (...a: string[]) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
/** npx through the shell (npx is a .cmd on Windows); arguments here are fixed, never user input */
const npx = (cmd: string) => spawnSync(`npx ${cmd}`, { cwd: ROOT, shell: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });

function gitState(): ReleaseManifest["git"] {
  let commit = "unknown", branch: string | null = null, changed: string[] = [];
  try { commit = git("rev-parse", "HEAD"); } catch { /* not a checkout */ }
  try { branch = git("rev-parse", "--abbrev-ref", "HEAD"); } catch { /* detached or none */ }
  try { changed = git("status", "--porcelain").split("\n").filter(Boolean).map((l) => l.slice(3)); } catch { changed = ["(git status failed)"]; }
  // the manifest itself is ignored by .gitignore, so it never makes the tree dirty
  return { commit, branch, clean: changed.length === 0, changedFiles: changed };
}

function lockfile(): ReleaseManifest["lockfile"] {
  const file = "package-lock.json";
  try { return { file, sha256: createHash("sha256").update(fs.readFileSync(path.join(ROOT, file))).digest("hex") }; } catch { return { file, sha256: null }; }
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
  generatedAt: "",
  git: gitAtStart,
  lockfile: lockfile(),
  node: process.version,
  tests: args.includes("--skip-tests") ? null : runTests(),
  webBuild: args.includes("--skip-build") ? null : buildWeb(),
};
const gitAtEnd = gitState();
if (gitAtEnd.commit !== gitAtStart.commit || gitAtEnd.clean !== gitAtStart.clean) manifest.git = { ...gitAtEnd, clean: gitAtStart.clean && gitAtEnd.clean };
manifest.generatedAt = new Date().toISOString();
fs.writeFileSync(OUT, JSON.stringify(manifest, null, 2) + "\n");
const t = manifest.tests, b = manifest.webBuild;
console.log(`wrote ${path.relative(ROOT, OUT)}: ${manifest.git.commit.slice(0, 12)}${manifest.git.clean ? "" : " (dirty)"}, node ${manifest.node}, tests ${t ? `${t.passed}/${t.total} ${t.ok ? "ok" : "FAILED"}` : "skipped"}, web build ${b ? (b.ok ? "ok" : "FAILED") : "skipped"}`);
if ((t && !t.ok) || (b && !b.ok)) process.exit(1);
