/**
 * Full audit verification of a store, recorded for the GUI.
 *
 *   npx tsx agent/observe/verify-audit-record.ts --db <store> [--out <file>]
 *
 * Copies the store with VACUUM INTO from a read-only connection (safe on a store a running observer is writing), runs
 * `Store.verifyAudit()` on the copy (every link's hash and every batch digest recomputed; the same check as
 * `npx tsx agent/store/cli.ts verify-audit`), and writes a small JSON record. The GUI (agent/ui/api.mjs) shows
 * "content verified at <time>, by verify-audit" only when such a record exists, passed, and names a link this store
 * has with the same hash; links appended after it are shown as linkage-checked only.
 *
 * Default --out: agent/data/verify-audit/<store file name>.json in this checkout (gitignored), which is where
 * `node agent/ui/serve.mjs --db <store>` looks. The store's own folder is never written.
 * Opening the copy applies this checkout's pending migrations to the copy only; the record names the source head
 * (the last link of the store as copied), so links a migration adds to the copy are not credited to the store.
 * Exit code 1 when verification finds a problem (the record is still written).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../store/db.js";
import { codeCommit } from "../store/provenance.js";
import { defaultVerifyFile, VERIFY_FORMAT } from "../ui/api.mjs";

const args = process.argv.slice(2);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const src = val("db");
if (!src) { console.error("usage: verify-audit-record.ts --db <store> [--out <file>]"); process.exit(2); }
if (!fs.existsSync(src)) { console.error(`${src}: no such store`); process.exit(2); }
const out = path.resolve(val("out") ?? defaultVerifyFile(path.resolve(src)));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "undertow-verify-"));
const copy = path.join(tmp, "copy.sqlite");
const copiedAt = new Date().toISOString();
const ro = new DatabaseSync(src, { readOnly: true });
try { ro.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`); } finally { ro.close(); }

// the source head and schema, read from the copy before anything opens it for writing
const pre = new DatabaseSync(copy, { readOnly: true });
const head = pre.prepare("SELECT id, at, hash FROM audit_log WHERE hash IS NOT NULL ORDER BY id DESC LIMIT 1").get() as any;
const sourceLinks = Number((pre.prepare("SELECT count(*) AS n FROM audit_log").get() as any).n);
const schemaFrom = Number((pre.prepare("SELECT max(version) AS v FROM schema_migrations").get() as any)?.v ?? 0);
pre.close();

const store = new Store(copy);
let record: Record<string, unknown>;
try {
  const t0 = Date.now();
  const r = store.verifyAudit();
  record = {
    format: VERIFY_FORMAT,
    verifiedAt: new Date().toISOString(),
    copiedAt,
    store: path.resolve(src),
    sourceHead: head ? { id: Number(head.id), at: head.at, hash: head.hash } : null,
    sourceLinks,
    copySchema: { from: schemaFrom, to: store.schemaVersion() },
    codeCommit: codeCommit(),
    ms: Date.now() - t0,
    result: { ok: r.ok, links: r.links, legacyRows: r.legacyRows, digests: r.digests, problemCount: r.problems.length, problems: r.problems.slice(0, 50), uncovered: r.uncovered, head: r.head },
  };
} finally {
  store.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(record, null, 1) + "\n");
const res = record.result as any;
console.log(`${res.ok ? "verified" : "FAILED"}: ${res.links} links, ${res.digests} batch digests, ${res.problemCount} problems; source head link ${(record.sourceHead as any)?.id ?? "—"}`);
console.log(`record: ${out}`);
if (!res.ok) process.exitCode = 1;
