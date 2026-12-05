import { describe, expect, test } from "vitest";
import { Store } from "./db.js";
import { MIGRATIONS } from "./migrations.js";

const mem = () => new Store(":memory:", { commit: "test-commit" });
const P = { source: "test", run_id: null };
const T = (m: number) => new Date(Date.UTC(2026, 11, 4, 12, m)).toISOString();

describe("migrations", () => {
  test("apply once and record their checksum", () => {
    const s = mem();
    expect(s.schemaVersion()).toBe(MIGRATIONS.at(-1)!.version);
    s.migrate(MIGRATIONS); // re-applying is a no-op
    expect((s.db.prepare("SELECT count(*) AS n FROM schema_migrations").get() as any).n).toBe(MIGRATIONS.length);
  });
  test("an applied migration that was edited is refused", () => {
    const s = mem();
    expect(() => s.migrate([{ ...MIGRATIONS[0], sql: MIGRATIONS[0].sql + "\n-- edited" }])).toThrow(/edited after it was applied/);
  });
});

describe("observations", () => {
  test("idempotent ingest with provenance on the row", () => {
    const s = mem();
    const o = { ...P, kind: "pool-snapshot", pool: "PoolA", slot: 100, read_at: T(0), observed_at: T(0), available_at: T(0), payload: { a: 1n, b: [1, 2] } };
    const a = s.insertObservation(o);
    const b = s.insertObservation(o);
    expect(a.inserted).toBe(true);
    expect(b).toEqual({ id: a.id, inserted: false });
    const row = s.db.prepare("SELECT * FROM observations WHERE id = ?").get(a.id) as any;
    expect(row.code_commit).toBe("test-commit");
    expect(row.source).toBe("test");
    expect(row.slot).toBe(100);
    expect(row.ingested_at).toMatch(/^\d{4}-/);
    expect(s.observationPayload(a.id)).toEqual({ a: "1", b: [1, 2] });
  });
  test("same identity with different content is an error, not a silent overwrite", () => {
    const s = mem();
    const o = { ...P, kind: "k", pool: "PoolA", slot: 1, observed_at: T(0), available_at: T(0), payload: { v: 1 } };
    s.insertObservation(o);
    expect(() => s.insertObservation({ ...o, payload: { v: 2 } })).toThrow(/different content/);
  });
  test("large payloads go to a deduplicated blob", () => {
    const s = mem();
    const big = { xs: Array.from({ length: 5000 }, (_, i) => i) };
    const a = s.insertObservation({ ...P, kind: "k", pool: "A", observed_at: T(0), available_at: T(0), payload: big });
    s.insertObservation({ ...P, kind: "k", pool: "B", observed_at: T(0), available_at: T(0), payload: big });
    expect(s.counts().blobs).toBe(1);
    expect(s.observationPayload(a.id)).toEqual(big);
  });
  test("available_at before observed_at is refused", () => {
    const s = mem();
    expect(() => s.insertObservation({ ...P, kind: "k", observed_at: T(5), available_at: T(4), payload: {} })).toThrow();
  });
  test("provenance source is required", () => {
    const s = mem();
    expect(() => s.insertObservation({ source: "", kind: "k", observed_at: T(0), available_at: T(0), payload: {} })).toThrow(/source/);
  });
  test("fact tables are append-only", () => {
    const s = mem();
    const { id } = s.insertObservation({ ...P, kind: "k", observed_at: T(0), available_at: T(0), payload: {} });
    expect(() => s.db.prepare("UPDATE observations SET pool = 'x' WHERE id = ?").run(id)).toThrow(/append-only/);
    expect(() => s.db.prepare("DELETE FROM observations WHERE id = ?").run(id)).toThrow(/append-only/);
  });
});

const reg = (over: Partial<Parameters<Store["registerFeature"]>[0]> = {}) => ({
  name: "f.x", version: 1, definition: "x", unit: "u", inputs: ["snapshot"], params: [{}], availability: "rule", latencyMs: 10, computeSource: "(c) => 1", module: "m.ts", ...over,
});

describe("features", () => {
  test("registration is idempotent and a silent change of meaning is refused", () => {
    const s = mem();
    expect(s.registerFeature(reg(), P).inserted).toBe(true);
    expect(s.registerFeature(reg(), P).inserted).toBe(false);
    expect(() => s.registerFeature(reg({ computeSource: "(c) => 2" }), P)).toThrow(/without a version bump/);
    expect(s.registerFeature(reg({ version: 2, computeSource: "(c) => 2" }), P).inserted).toBe(true);
  });
  test("a value must be registered", () => {
    const s = mem();
    expect(() => s.insertFeature({ ...P, name: "nope", version: 1, value: 1, inputs_at: T(0), available_at: T(0) })).toThrow();
  });
  test("featuresAsOf never returns a value before it was available", () => {
    const s = mem();
    s.registerFeature(reg(), P);
    // inputs from minute 0, but the value took until minute 10 to exist
    s.insertFeature({ ...P, name: "f.x", version: 1, pool: "A", value: 1, inputs_at: T(0), available_at: T(10) });
    s.insertFeature({ ...P, name: "f.x", version: 1, pool: "A", value: 2, inputs_at: T(20), available_at: T(21) });
    expect(s.featuresAsOf("A", T(5))).toHaveLength(0);
    expect(s.featuresAsOf("A", T(10))[0].value).toBe(1);
    expect(s.featuresAsOf("A", T(20))[0].value).toBe(1);
    expect(s.featuresAsOf("A", T(30))[0].value).toBe(2);
    expect(s.featuresAsOf("B", T(30))).toHaveLength(0);
  });
  test("vectors, null and non-finite values round-trip", () => {
    const s = mem();
    s.registerFeature(reg(), P);
    s.registerFeature(reg({ name: "f.v" }), P);
    s.registerFeature(reg({ name: "f.n" }), P);
    s.insertFeature({ ...P, name: "f.x", version: 1, pool: "A", value: Infinity, inputs_at: T(0), available_at: T(0) });
    s.insertFeature({ ...P, name: "f.v", version: 1, pool: "A", value: [3, 2, 1], inputs_at: T(0), available_at: T(0) });
    s.insertFeature({ ...P, name: "f.n", version: 1, pool: "A", value: null, inputs_at: T(0), available_at: T(0) });
    const got = Object.fromEntries(s.featuresAsOf("A", T(1)).map((r) => [r.name, r.value]));
    expect(got).toEqual({ "f.x": Infinity, "f.v": [3, 2, 1], "f.n": null });
  });
  test("available_at before inputs_at is refused", () => {
    const s = mem();
    s.registerFeature(reg(), P);
    expect(() => s.insertFeature({ ...P, name: "f.x", version: 1, value: 1, inputs_at: T(5), available_at: T(4) })).toThrow();
  });
});

describe("experiments", () => {
  const setup = () => {
    const s = mem();
    s.insert("hypotheses", { id: "h1", version: 1, statement: "s", falsification: "f", author: "agent", created_at: T(0) }, P);
    s.insert("strategies", { id: "s1", version: 1, hypothesis_id: "h1", hypothesis_version: 1, description: "d", spec_json: { entry: "x" }, spec_hash: "h", created_at: T(0) }, P);
    s.insert("experiments", { id: "e1", hypothesis_id: "h1", hypothesis_version: 1, strategy_id: "s1", strategy_version: 1, design_json: { metric: "pnl" }, design_hash: "d", registered_at: T(0) }, P);
    return s;
  };
  test("branches of one opportunity are one dependence group", () => {
    const s = setup();
    s.addOpportunity({ id: "o1", experiment_id: "e1", pool: "A", decided_at: T(1), features: { ids: [1] } }, [
      { id: "o1:now", kind: "immediate", params: {} },
      { id: "o1:5m", kind: "delayed", params: { delay_s: 300 } },
      { id: "o1:none", kind: "no-trade", params: {} },
    ], P);
    s.addOpportunity({ id: "o2", experiment_id: "e1", pool: "B", decided_at: T(2), features: {} }, [
      { id: "o2:now", kind: "immediate", params: {} },
      { id: "o2:none", kind: "no-trade", params: {} },
    ], P);
    expect(s.sampleSize("e1")).toEqual({ groups: 2, branches: 5 });
    const ctl = s.db.prepare("SELECT is_control FROM branches WHERE id = 'o1:none'").get() as any;
    expect(ctl.is_control).toBe(1);
    s.addEvaluation({ experiment_id: "e1", metric: "pnl", value: 0, method: "group bootstrap", window_start: T(0), window_end: T(3) }, P);
    const ev = s.db.prepare("SELECT n_groups, n_branches FROM evaluations").get() as any;
    expect(ev).toEqual({ n_groups: 2, n_branches: 5 });
  });
  test("a no-trade branch must be a control; a failed opportunity leaves nothing behind", () => {
    const s = setup();
    expect(() => s.addOpportunity({ id: "o3", experiment_id: "e1", pool: "A", decided_at: T(1), features: {} }, [
      { id: "o3:a", kind: "immediate", params: {} },
      { id: "o3:b", kind: "no-trade", params: {}, is_control: false },
    ], P)).toThrow();
    expect(s.counts().opportunities).toBe(0);
    expect(s.counts().branches).toBe(0);
  });
  test("updates to mutable rows are audited; there is no live promotion stage", () => {
    const s = setup();
    s.update("experiments", { id: "e1" }, { status: "running", started_at: T(1) }, "start");
    const a = s.db.prepare("SELECT * FROM audit_log WHERE action = 'update'").get() as any;
    expect(JSON.parse(a.before_json).status).toBe("registered");
    expect(JSON.parse(a.after_json).status).toBe("running");
    expect(a.reason).toBe("start");
    expect(() => s.update("observations" as any, { id: 1 }, { pool: "x" }, "no")).toThrow(/not mutable/);
    s.insert("model_versions", { id: "m@1", name: "m", version: 1, kind: "rule", params_json: {}, features_json: [], created_at: T(0) }, P);
    expect(() => s.insert("promotions", { model_version_id: "m@1", from_stage: "paper", to_stage: "live", decided_at: T(1), decided_by: "agent", reason: "r", evidence_json: [] }, P)).toThrow();
    s.insert("promotions", { model_version_id: "m@1", from_stage: "research", to_stage: "shadow", decided_at: T(1), decided_by: "agent", reason: "r", evidence_json: [] }, P);
  });
  test("runs record their outcome through the audit log", () => {
    const s = mem();
    const id = s.beginRun("observe", { x: 1 });
    s.endRun(id, "killed", { reason: "kill switch" });
    const r = s.db.prepare("SELECT status, ended_at FROM runs WHERE id = ?").get(id) as any;
    expect(r.status).toBe("killed");
    // insert and update of the runs row, plus the batch link endRun closes first
    const acts = (s.db.prepare("SELECT action FROM audit_log WHERE tbl = 'runs' ORDER BY id").all() as any[]).map((x) => x.action);
    expect(acts).toEqual(["insert", "update"]);
    expect(s.verifyAudit().ok).toBe(true);
  });
});

test("CRLF line endings in a migration are not an edit", () => {
  const s = mem();
  expect(() => s.migrate([{ ...MIGRATIONS[0], sql: MIGRATIONS[0].sql.replace(/\n/g, "\r\n") }])).not.toThrow();
});
