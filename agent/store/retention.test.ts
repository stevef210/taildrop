/**
 * Phase 1 follow-ups in the store: CoinGecko retention and purge, the per-day call ledger, the hash-chained audit
 * log, and keyframe + delta snapshot storage.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { loadSnapshotFile } from "../../src/history.js";
import { encodeSnapshot } from "../../src/fixture.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import { CG_RETENTION_MS, cgExpiry, Store } from "./db.js";
import { canonicalJson, sha256 } from "./provenance.js";
import { applyDelta, canonicalize, DELTA_CODEC, diffSnapshots } from "./snapshot-codec.js";

const mem = () => new Store(":memory:", { commit: "test-commit" });
const P = { source: "test", run_id: null };
const H = 3_600_000;
const T0 = Date.parse("2026-12-04T12:00:00Z");
const iso = (t: number) => new Date(t).toISOString();
const REG = { version: 1, definition: "test value derived from CoinGecko", unit: "usd", inputs: ["coingecko"], params: [{}], availability: "at fetch", latencyMs: 0, computeSource: "x", module: "test" };

/** a CoinGecko observation fetched at t, and one derived feature value, as the observer writes them */
function cgRead(s: Store, pool: string, t: number) {
  const at = iso(t);
  const o = s.insertObservation({ ...P, kind: "cg-pool", pool, observed_at: at, available_at: at, payload: { address: pool, reserveUsd: 1000 + t / 1e9 }, retention: { kind: "coingecko", fetchedAt: at, expiresAt: cgExpiry(at) } }, t);
  s.insertFeature({ ...P, name: "cg.test", version: 1, pool, value: 1, inputs_at: at, available_at: at, observation_id: o.id, expires_at: cgExpiry(at) }, t);
  // a chain-only value next to it: never purged
  s.insertFeature({ ...P, name: "chain.test", version: 1, pool, value: 2, inputs_at: at, available_at: at, observation_id: o.id }, t);
  return o.id;
}
const setup = () => {
  const s = mem();
  s.registerFeature({ ...REG, name: "cg.test" }, P);
  s.registerFeature({ ...REG, name: "chain.test", inputs: ["snapshot"] }, P);
  return s;
};

describe("CoinGecko retention", () => {
  test("nothing CoinGecko-derived older than 24 h survives a purge; the observation keeps its hash and a tombstone", () => {
    const s = setup();
    const ids = [0, 6, 12, 20, 23.5, 30].map((h, i) => cgRead(s, `Pool${i}`, T0 + h * H));
    const now = T0 + 48 * H;
    const r = s.purge({ now });
    // reads at 0, 6, 12, 20 h expire by 44 h; 23.5 h → 47.5 h expired; 30 h → 54 h still live
    expect(r.payloads).toBe(5);
    expect(r.features).toBe(5);
    const old = s.db.prepare("SELECT count(*) AS n FROM ephemeral_payloads WHERE fetched_at <= ?").get(iso(now - CG_RETENTION_MS)) as any;
    expect(old.n).toBe(0);
    const oldF = s.db.prepare("SELECT count(*) AS n FROM features WHERE expires_at IS NOT NULL AND expires_at <= ?").get(iso(now)) as any;
    expect(oldF.n).toBe(0);
    expect(s.observationPayload(ids[0])).toBeNull();
    expect(s.observationPayload(ids[5])).not.toBeNull();
    const row = s.db.prepare("SELECT content_hash, retention FROM observations WHERE id = ?").get(ids[0]) as any;
    expect(row.content_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.retention).toBe("coingecko");
    expect((s.db.prepare("SELECT count(*) AS n FROM purged_payloads").get() as any).n).toBe(5);
    // chain-only values stay
    expect((s.db.prepare("SELECT count(*) AS n FROM features WHERE name = 'chain.test'").get() as any).n).toBe(6);
    expect(s.verifyAudit().ok).toBe(true);
  });

  test("purge --all-coingecko removes every CoinGecko payload and derived value", () => {
    const s = setup();
    cgRead(s, "PoolA", T0);
    cgRead(s, "PoolB", T0 + H);
    const r = s.purge({ now: T0 + 2 * H, all: true });
    expect(r).toMatchObject({ scope: "all-coingecko", payloads: 2, features: 2 });
    expect((s.db.prepare("SELECT count(*) AS n FROM ephemeral_payloads").get() as any).n).toBe(0);
    expect((s.db.prepare("SELECT count(*) AS n FROM features WHERE expires_at IS NOT NULL").get() as any).n).toBe(0);
  });

  test("already-expired data is not stored at all; permanent features cannot be deleted", () => {
    const s = setup();
    const at = iso(T0);
    const o = s.insertObservation({ ...P, kind: "cg-pool", pool: "P", observed_at: at, available_at: at, payload: { v: 1 }, retention: { kind: "coingecko", fetchedAt: at, expiresAt: cgExpiry(at) } }, T0 + 25 * H);
    expect(s.observationPayload(o.id)).toBeNull();
    expect(() => s.insertFeature({ ...P, name: "cg.test", version: 1, pool: "P", value: 1, inputs_at: at, available_at: at, expires_at: cgExpiry(at) }, T0 + 25 * H)).toThrow(/retention/);
    s.insertFeature({ ...P, name: "chain.test", version: 1, pool: "P", value: 1, inputs_at: at, available_at: at }, T0);
    expect(() => s.db.prepare("DELETE FROM features WHERE name = 'chain.test'").run()).toThrow(/append-only/);
  });
});

describe("daily budget ledger", () => {
  test("counts add up per UTC day across store handles", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "undertow-")), "s.sqlite");
    const a = new Store(file, { commit: "test-commit" });
    a.ledgerAdd("2026-12-04", "gpa", 40);
    a.ledgerAdd("2026-12-04", "gpa", 2);
    a.ledgerAdd("2026-12-05", "gpa", 7);
    a.ledgerAdd("2026-12-04", "gpa", 0);
    a.close();
    const b = new Store(file, { commit: "test-commit" });
    b.ledgerAdd("2026-12-04", "coingecko", 3);
    expect(b.ledger("2026-12-04")).toEqual({ gpa: 42, coingecko: 3 });
    expect(b.ledger("2026-12-05")).toEqual({ gpa: 7 });
    b.close();
  });
});

describe("audit hash chain", () => {
  const filled = () => {
    const s = setup();
    for (let i = 0; i < 3; i++) s.insertObservation({ ...P, kind: "k", pool: "P", observed_at: iso(T0 + i), available_at: iso(T0 + i), payload: { i } });
    s.auditBatch("test-batch");
    const id = s.beginRun("observe");
    s.endRun(id, "ok");
    return s;
  };
  test("verifies, with every append-only row covered by a batch", () => {
    const s = filled();
    const v = s.verifyAudit();
    expect(v.ok).toBe(true);
    expect(v.links).toBeGreaterThanOrEqual(4);
    expect(v.uncovered).toEqual({});
    expect(v.head).toMatch(/^[0-9a-f]{64}$/);
  });
  test("detects an edited data row", () => {
    const s = filled();
    s.db.exec("DROP TRIGGER observations_no_update");
    s.db.prepare("UPDATE observations SET summary_json = '{\"x\":1}' WHERE id = 2").run();
    const v = s.verifyAudit();
    expect(v.ok).toBe(false);
    expect(v.problems.join("\n")).toMatch(/observations rows .* changed since the batch/);
  });
  test("detects a deleted data row", () => {
    const s = filled();
    s.db.exec("DROP TRIGGER observations_no_delete");
    s.db.prepare("DELETE FROM observations WHERE id = 1").run();
    expect(s.verifyAudit().ok).toBe(false);
  });
  test("detects an edited or removed audit link", () => {
    const s = filled();
    s.db.exec("DROP TRIGGER audit_log_no_update; DROP TRIGGER audit_log_no_delete;");
    s.db.prepare("UPDATE audit_log SET reason = 'rewritten' WHERE id = (SELECT min(id) FROM audit_log WHERE action = 'update')").run();
    expect(s.verifyAudit().problems.join("\n")).toMatch(/hash does not recompute/);
    const t = filled();
    t.db.exec("DROP TRIGGER audit_log_no_delete");
    t.db.prepare("DELETE FROM audit_log WHERE id = 2").run();
    expect(t.verifyAudit().problems.join("\n")).toMatch(/prev_hash does not match/);
  });
  test("INSERT OR REPLACE cannot rewrite an append-only row or an audit link past the no-delete guards", () => {
    const s = filled();
    // REPLACE deletes the conflicting row first; SQLite fires delete triggers on it only with recursive_triggers on
    expect(() => s.db.exec(`INSERT OR REPLACE INTO observations (id, kind, pool, observed_at, available_at, key, content_hash, payload_json, source, code_commit, ingested_at)
      SELECT id, kind, pool, observed_at, available_at, key, content_hash, '{"i":99}', source, code_commit, ingested_at FROM observations WHERE id = 1`)).toThrow(/append-only/);
    expect(() => s.db.exec(`REPLACE INTO audit_log (id, at, tbl, row_key, action, code_commit, prev_hash, hash)
      SELECT id, at, tbl, row_key, 'rewritten', code_commit, NULL, NULL FROM audit_log WHERE id = (SELECT max(id) FROM audit_log)`)).toThrow(/append-only/);
    const sha = s.putBlob({ big: "payload" });
    expect(() => s.db.prepare("REPLACE INTO blobs (sha256, encoding, bytes, size, created_at) SELECT sha256, encoding, x'00', size, created_at FROM blobs WHERE sha256 = ?").run(sha)).toThrow(/append-only/);
    expect(s.getBlob(sha)).toEqual({ big: "payload" });
    expect(s.verifyAudit().ok).toBe(true);
  });
  test("a link stripped of its hash after the chain started is a problem, not a legacy row (it would hide the head)", () => {
    const s = filled();
    const head = s.verifyAudit().head;
    s.db.exec("DROP TRIGGER audit_log_no_update");
    s.db.prepare("UPDATE audit_log SET hash = NULL, prev_hash = NULL WHERE id = (SELECT max(id) FROM audit_log)").run();
    const v = s.verifyAudit();
    expect(v.head).not.toBe(head);
    expect(v.ok).toBe(false);
    expect(v.problems.join("\n")).toMatch(/link without a hash after the chain started/);
  });
  test("rows written after the last batch are reported as uncovered", () => {
    const s = filled();
    s.insertObservation({ ...P, kind: "k", pool: "P", observed_at: iso(T0 + 9), available_at: iso(T0 + 9), payload: { i: 9 } });
    expect(s.verifyAudit().uncovered).toEqual({ observations: 1 });
  });
});

describe("keyframe + delta snapshots", () => {
  const DIY8 = "Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv";
  let A: PoolSnapshot, B: PoolSnapshot;
  beforeAll(() => {
    const dir = path.resolve(__dirname, "../../baselines", DIY8);
    [A, B] = fs.readdirSync(dir).filter((f) => f.endsWith(".json.gz")).sort().map((f) => loadSnapshotFile(path.join(dir, f)));
  });

  test("a delta rebuilds the next snapshot byte for byte", () => {
    const ea = encodeSnapshot(A), eb = encodeSnapshot(B);
    const d = diffSnapshots(ea, eb)!;
    expect(d).not.toBeNull();
    expect(d.stats.changedBins + d.stats.changedPositions).toBeGreaterThan(0);
    expect(canonicalJson(applyDelta(canonicalize(ea), d))).toBe(canonicalJson(eb));
    expect(canonicalJson(d).length).toBeLessThan(canonicalJson(eb).length);
  });

  test("the store resolves a delta chain to the exact snapshot and checks its hash", () => {
    const s = mem();
    const ea = canonicalize(encodeSnapshot(A)), eb = canonicalize(encodeSnapshot(B));
    const k = s.insertObservation({ ...P, kind: "pool-snapshot", pool: DIY8, observed_at: A.fetchedAt, available_at: A.fetchedAt, payload: ea });
    const d1 = s.insertObservation({ ...P, kind: "pool-snapshot", pool: DIY8, observed_at: B.fetchedAt, available_at: B.fetchedAt, payload: { base: k.id, delta: diffSnapshots(ea, eb) }, payload_codec: DELTA_CODEC, content_hash: sha256(canonicalJson(eb)) });
    // a second delta on the first (back to A's content at a later time)
    const later = iso(Date.parse(B.fetchedAt) + 60_000);
    const ea2 = { ...ea, snapshot: { ...(ea as any).snapshot, fetchedAt: later } };
    const d2 = s.insertObservation({ ...P, kind: "pool-snapshot", pool: DIY8, observed_at: later, available_at: later, payload: { base: d1.id, delta: diffSnapshots(eb, ea2) }, payload_codec: DELTA_CODEC, content_hash: sha256(canonicalJson(ea2)) });
    expect(canonicalJson(s.observationPayload(d1.id))).toBe(canonicalJson(encodeSnapshot(B)));
    expect(sha256(canonicalJson(s.observationPayload(d1.id)))).toBe((s.db.prepare("SELECT content_hash FROM observations WHERE id = ?").get(d1.id) as any).content_hash);
    expect(canonicalJson(s.observationPayload(d2.id))).toBe(canonicalJson(ea2));
    // a delta whose content hash does not match is caught on read
    const bad = s.insertObservation({ ...P, kind: "pool-snapshot", pool: DIY8, key: "bad", observed_at: later, available_at: later, payload: { base: k.id, delta: diffSnapshots(ea, eb) }, payload_codec: DELTA_CODEC, content_hash: sha256("other") });
    expect(() => s.observationPayload(bad.id)).toThrow(/does not match/);
  });
});
