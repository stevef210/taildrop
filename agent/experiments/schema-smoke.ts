/**
 * Feasibility experiment E2: can node:sqlite (built into Node 24, no new package) hold one day of Undertow
 * at full panel scale, and do the schema's invariants hold?
 *
 * Loads docs/agent/undertow-schema.sql into a fresh database file and writes one synthetic day:
 *   200 pools x 48 cycles (30 min) observations, 40 features each, 5 strategies deciding on every
 *   observation (trade / no-trade / rejected), 3 branches per decision, fills for taken branches,
 *   and one hash-chained audit row per decision. Then measures file size and query latency, and checks
 *   that the append-only triggers refuse UPDATE and DELETE and that the audit chain verifies.
 *
 * Synthetic values only; reads no market data, no network, no .env.
 *   npx tsx agent/experiments/schema-smoke.ts [dbPath] [--json out.json]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { performance } from "node:perf_hooks";

const args = process.argv.slice(2);
const dbPath = args[0] && !args[0].startsWith("--") ? args[0] : path.join(os.tmpdir(), `undertow-smoke-${Date.now()}.db`);
for (const f of [dbPath, dbPath + "-wal", dbPath + "-shm"]) fs.rmSync(f, { force: true });
const POOLS = 200, CYCLES = 48, FEATURES = 40, STRATEGIES = 5, BRANCHES = 3;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
let seed = 42;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);

const db = new DatabaseSync(dbPath);
db.exec(fs.readFileSync(path.resolve("docs/agent/undertow-schema.sql"), "utf8"));
db.exec("PRAGMA synchronous = NORMAL;");

const day0 = Date.parse("2026-12-05T00:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
db.prepare("INSERT INTO run VALUES (?,?,?,?,?,?,?)").run("run-smoke", iso(day0), null, "0".repeat(40), 0, sha("cfg"), "paper");
const insFeat = db.prepare("INSERT INTO feature_def VALUES (?,?,?,?,?,?,?,?)");
for (let f = 0; f < FEATURES; f++) insFeat.run(`f${f}@1`, `f${f}`, 1, sha(`f${f}`), JSON.stringify({ unit: "x" }), "chain", iso(day0), "active");
db.prepare("INSERT INTO hypothesis (hyp_id, created_at, origin, statement, mechanism, prediction, falsifier, status) VALUES (?,?,?,?,?,?,?,?)").run("h1", iso(day0), "human", "s", "m", "{}", "f", "testing");
for (let s = 0; s < STRATEGIES; s++) db.prepare("INSERT INTO strategy VALUES (?,?,?,?,?)").run(`s${s}@1`, "h1", "{}", sha(`s${s}`), iso(day0));
db.prepare("INSERT INTO experiment VALUES (?,?,?,?,?,?,?)").run("e1", "h1", "{}", sha("prereg"), iso(day0), iso(day0 + 20 * 86400e3), "running");

const insObs = db.prepare("INSERT INTO observation VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)");
const insFv = db.prepare("INSERT INTO feature_value VALUES (?,?,?,?,?,?)");
const insDec = db.prepare("INSERT INTO decision VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)");
const insRej = db.prepare("INSERT INTO rejection VALUES (?,?,?)");
const insBr = db.prepare("INSERT INTO branch VALUES (?,?,?,?)");
const insFill = db.prepare("INSERT INTO paper_fill VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)");
const insAudit = db.prepare("INSERT INTO audit_log (at, actor, action, entity, entity_id, payload_hash, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?)");

let prevHash = "genesis", nObs = 0, nFv = 0, nDec = 0, nFill = 0, nAudit = 0;
const t0 = performance.now();
for (let c = 0; c < CYCLES; c++) {
  db.exec("BEGIN");
  for (let p = 0; p < POOLS; p++) {
    const tObs = day0 + c * 1800e3 + p * 2e3, tAvail = tObs + 1500;
    const obs = `o${c}-${p}`, pool = `pool${String(p).padStart(3, "0")}`;
    insObs.run(obs, "run-smoke", pool, iso(tObs), iso(tAvail), 1000 + c, 1001 + c, null, "dlmm-static-bin/1", "0".repeat(40), "[]", rand() < 0.9 ? "research-valid" : "sensitivity-only", null);
    nObs++;
    for (let f = 0; f < FEATURES; f++) { insFv.run(obs, `f${f}@1`, rand(), 0, iso(tAvail), null); nFv++; }
    for (let s = 0; s < STRATEGIES; s++) {
      const u = rand(), action = u < 0.02 ? "trade" : u < 0.3 ? "rejected" : "no-trade";
      const dec = `d${c}-${p}-${s}`;
      insDec.run(dec, "run-smoke", "e1", `s${s}@1`, obs, iso(tAvail + 10), pool, "buy", 100, action, 0.02, sha(dec), `policy${s}@1`);
      nDec++;
      if (action === "rejected") insRej.run(dec, "exit-quorum", "Q below floor");
      for (let b = 0; b < BRANCHES; b++) {
        const kind = b === 0 ? "taken" : b === 1 ? "no-trade-control" : "cf-size";
        insBr.run(`${dec}-b${b}`, dec, kind, "{}");
        if (action === "trade" && b !== 1) { insFill.run(`${dec}-b${b}-f`, `${dec}-b${b}`, iso(tAvail + 400), obs, "buy", 100, 99.1, 0.991, 0.25, 12.5, 400, "sim@0", "{}"); nFill++; }
      }
      const at = iso(tAvail + 10), payload = sha(dec + action);
      const h = sha(prevHash + at + "policy" + "decide" + "decision" + dec + payload);
      insAudit.run(at, "policy", "decide", "decision", dec, payload, prevHash, h);
      prevHash = h; nAudit++;
    }
  }
  db.exec("COMMIT");
}
const writeMs = performance.now() - t0;
db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
const bytes = fs.statSync(dbPath).size;

// Point-in-time read: the feature vector of one pool as of a time.
const q0 = performance.now();
const pit = db.prepare(`SELECT fv.feature_id, fv.value FROM observation o JOIN feature_value fv ON fv.obs_id = o.obs_id
  WHERE o.pool = ? AND o.t_avail <= ? AND o.tier = 'research-valid' ORDER BY o.t_avail DESC LIMIT ${FEATURES}`);
for (let i = 0; i < 1000; i++) pit.all(`pool${String(i % POOLS).padStart(3, "0")}`, iso(day0 + 12 * 3600e3));
const pitMs = (performance.now() - q0) / 1000;

// Invariants.
const refuses = (sql: string) => { try { db.exec(sql); return false; } catch { return true; } };
const triggers = {
  observationUpdate: refuses("UPDATE observation SET tier='rejected' WHERE obs_id='o0-0'"),
  observationDelete: refuses("DELETE FROM observation WHERE obs_id='o0-0'"),
  decisionUpdate: refuses("UPDATE decision SET action='trade' WHERE decision_id='d0-0-0'"),
  fillDelete: refuses("DELETE FROM paper_fill"),
  auditUpdate: refuses("UPDATE audit_log SET actor='x' WHERE seq=1"),
  auditDelete: refuses("DELETE FROM audit_log WHERE seq=1"),
};
const v0 = performance.now();
let prev = "genesis", chainOk = true;
for (const r of db.prepare("SELECT * FROM audit_log ORDER BY seq").iterate() as Iterable<any>) {
  if (r.prev_hash !== prev || r.hash !== sha(prev + r.at + r.actor + r.action + r.entity + r.entity_id + r.payload_hash)) { chainOk = false; break; }
  prev = r.hash;
}
const verifyMs = performance.now() - v0;
db.close();

const result = {
  generatedAt: new Date().toISOString(), node: process.version,
  scale: { pools: POOLS, cycles: CYCLES, features: FEATURES, strategies: STRATEGIES, branches: BRANCHES },
  rows: { observations: nObs, featureValues: nFv, decisions: nDec, fills: nFill, auditRows: nAudit },
  writeSeconds: Number((writeMs / 1000).toFixed(2)), dbBytesPerDay: bytes, dbMiBPerDay: Number((bytes / 2 ** 20).toFixed(1)),
  pointInTimeQueryMs: Number(pitMs.toFixed(3)), auditChainVerified: chainOk, auditVerifyMs: Number(verifyMs.toFixed(0)), triggersRefuse: triggers,
};
console.log(JSON.stringify(result, null, 2));
const j = args.indexOf("--json");
if (j >= 0) { fs.mkdirSync(path.dirname(args[j + 1]), { recursive: true }); fs.writeFileSync(args[j + 1], JSON.stringify(result, null, 2)); }
for (const f of [dbPath, dbPath + "-wal", dbPath + "-shm"]) fs.rmSync(f, { force: true });
