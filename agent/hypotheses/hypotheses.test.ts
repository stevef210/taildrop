/** Phase 5: rule checker, hypothesis registry (migration 6), detectors and their leakage test, LLM switch. */
import { beforeAll, describe, expect, test } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../store/db.js";
import { canonicalJson, REPO_ROOT, sha256 } from "../store/provenance.js";
import { loadFeatures, registerAll, type RegisteredFeature } from "../observe/registry.js";
import { ESTIMAND_ID as EVALUATOR_ESTIMAND } from "../evaluator/evaluate.js";
import { catalogFromDefs, catalogFromStore, isChainSource, type FeatureCatalog } from "./catalog.js";
import { checkDraft, type IssueCode } from "./checker.js";
import { DETECTORS, PitReader, anomalyId, detectorId, runDetector } from "./detectors.js";
import { ESTIMANDS } from "./estimands.js";
import { detect, detectorProblems, draftFromCandidates, proposeTemplates, readTimes, scan } from "./pipeline.js";
import { concludeHypothesis, familyTrials, passedContent, preregChecks, proposeDraft, recordAnomalies, registerHypothesis, retireHypothesis, startTesting, trialCount } from "./registry.js";
import { leakageCheck } from "./leakage.js";
import { LLM_DRAFTING, llmDrafter } from "./llm.js";
import { TEMPLATES, templateById } from "./templates.js";
import { contentHash, draftId, type HypothesisDraft } from "./types.js";
import { APPEND_ONLY_RESEARCH } from "../store/migrations.js";

let defs: RegisteredFeature[];
let catalog: FeatureCatalog;
const P = { source: "test" };
const MIN = 60_000;

beforeAll(async () => {
  defs = await loadFeatures();
  catalog = catalogFromDefs(defs);
});

const draft = (over: Partial<HypothesisDraft> = {}, tid = "depth-damage-persists@1"): HypothesisDraft => ({ ...templateById(tid)!.make("human"), ...over });
const codes = (d: unknown, existing?: Set<string>) => checkDraft(d, { catalog, existing }).issues.map((i) => i.code);
const has = (d: unknown, c: IssueCode) => expect(codes(d)).toContain(c);

describe("rule checker", () => {
  test("every template passes against the code's feature registry", () => {
    for (const t of TEMPLATES) {
      const r = checkDraft(t.make("research-note"), { catalog });
      expect(r.issues, `${t.id}`).toEqual([]);
      expect(r.verdict).toBe("pass");
    }
  });

  test("rejects a draft that names an unknown feature, or a registered feature with unregistered parameters", () => {
    const d = draft();
    has({ ...d, features: [...d.features, { name: "eq.made_up", version: 1, params: "", role: "predictor", lag: 0 }] }, "unknown-feature");
    has({ ...d, features: [...d.features, { name: "eq.worst1", version: 9, params: "eps=0.05", role: "predictor", lag: 0 }] }, "unknown-feature");
    has({ ...d, features: [...d.features, { name: "eq.worst1", version: 1, params: "eps=0.07", role: "predictor", lag: 0 }] }, "unknown-params");
    expect(checkDraft({ ...d, features: [{ name: "nope", version: 1, params: "", role: "predictor", lag: 0 }] }, { catalog }).verdict).toBe("fail");
  });

  test("rejects a draft without a falsifier (missing, blank or a token)", () => {
    for (const f of [undefined, "", "   ", "it fails"]) has({ ...draft(), falsifier: f }, "no-falsifier");
  });

  test("rejects a draft without an estimand, with one not in ESTIMANDS.md, or with another family's", () => {
    has({ ...draft(), estimand: undefined }, "no-estimand");
    has({ ...draft(), estimand: "F9.profit@1" }, "unknown-estimand");
    has({ ...draft(), estimand: "F1.seller-execution.advantage-bps@1" }, "estimand-family");
  });

  test("rejects a draft without an outcome window or units, or whose window does not start after the decision", () => {
    const d = draft();
    has({ ...d, outcome: { ...d.outcome, windowStartMs: undefined } }, "no-outcome-window");
    has({ ...d, outcome: undefined }, "no-outcome-window");
    has({ ...d, outcome: { ...d.outcome, windowStartMs: 0 } }, "outcome-window-not-after-decision");
    has({ ...d, outcome: { ...d.outcome, windowStartMs: 10, windowEndMs: 5 } }, "outcome-window-not-after-decision");
    has({ ...d, outcome: { ...d.outcome, units: "" } }, "no-units");
  });

  test("rejects features unavailable at decision time: read after the decision, too slow for the budget, or CoinGecko-derived", () => {
    const d = draft();
    // a predictor read at the next observation leaks the future
    has({ ...d, features: [...d.features, { name: "eq.depth0", version: 1, params: "eps=0.05", role: "predictor", lag: 1 }] }, "future-input");
    // an outcome must come after the decision
    has({ ...d, features: d.features.map((f) => (f.role === "outcome" ? { ...f, lag: 0 } : f)) }, "outcome-not-after-decision");
    // chg.* take 20 s after the read; a 5 s budget cannot use them at lag 0 (an earlier read is fine)
    const slow = { ...d, decision: { latencyBudgetMs: 5_000 }, features: [...d.features, { name: "chg.r0_delta_rel", version: 1, params: "eps=0.05;rel=0.25", role: "predictor" as const, lag: 0 }] };
    expect(checkDraft(slow, { catalog }).issues.filter((i) => i.code === "unavailable-at-decision").map((i) => i.feature)).toEqual(["chg.r0_delta_rel@1"]);
    expect(codes({ ...slow, features: slow.features.map((f) => (f.name === "chg.r0_delta_rel" ? { ...f, lag: -1 } : f)) })).not.toContain("unavailable-at-decision");
    // CoinGecko-derived values are purged after 24 h, so no test of them could be recomputed
    has({ ...d, features: [...d.features, { name: "cg.volume_24h_usd", version: 1, params: "", role: "predictor", lag: 0 }] }, "unavailable-during-test");
    has({ ...d, features: [...d.features, { name: "eq.quorum", version: 1, params: "eps=0.05;usd=2000", role: "condition", lag: 0 }] }, "unavailable-during-test");
    has({ ...d, decision: undefined }, "no-decision-time");
  });

  test("a signal needs an outcome feature, any draft a predictor or condition; the same content twice is a duplicate", () => {
    const d = draft();
    has({ ...d, features: d.features.filter((f) => f.role !== "outcome") }, "no-outcome-feature");
    has({ ...d, features: d.features.filter((f) => f.role === "outcome") }, "no-predictor");
    has({ ...d, features: [] }, "no-features");
    // F1's outcome comes from the ledger: no outcome feature needed
    expect(codes(draft({}, "fee-decay@1"))).toEqual([]);
    // rewording or a different origin is the same test
    const seen = new Set([contentHash(d)]);
    expect(codes({ ...d, statement: d.statement + " Reworded.", origin: "detector" }, seen)).toEqual(["duplicate"]);
    expect(codes({ ...d, outcome: { ...d.outcome, minEffect: -0.2 } }, seen)).toEqual([]);
  });

  test("every failed rule is reported at once; not a draft at all is a schema failure", () => {
    const c = codes({ ...draft(), falsifier: "", estimand: "nope", features: [{ name: "x", version: 1, params: "", role: "predictor", lag: 2 }] });
    expect(c).toEqual(["no-falsifier", "unknown-estimand", "unknown-feature"]);
    expect(codes({ ...draft(), falsifier: "", features: [{ name: "x", version: 1, params: "", role: "predictor", lag: 2 }] })).toEqual(["no-falsifier", "unknown-feature", "no-outcome-feature"]);
    expect(codes(null)).toEqual(["schema"]);
    expect(codes({ statement: "x" })).toEqual(["schema"]);
  });
});

describe("estimands", () => {
  test("every estimand id is defined in docs/agent/ESTIMANDS.md, and F1's is the evaluator's own", () => {
    const doc = fs.readFileSync(path.join(REPO_ROOT, "docs", "agent", "ESTIMANDS.md"), "utf8");
    for (const id of Object.keys(ESTIMANDS)) expect(doc, id).toContain(`\`${id}\``);
    expect(ESTIMANDS[EVALUATOR_ESTIMAND]?.evaluator).toBe("built");
  });
});

/* ---------------- fixture store ---------------- */

const T0 = Date.parse("2026-12-05T00:15:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const [A, B] = ["PoolAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "PoolBbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"];

/** one read of a pool at T0 + i·30 min; features available `lat` ms after the read */
function read(s: Store, pool: string, i: number, values: Record<string, number | null>, lat: Record<string, number> = {}) {
  const t = T0 + i * 30 * MIN;
  const obs = s.insertObservation({ source: "test", kind: "pool-snapshot", pool, slot: 1000 + i, observed_at: iso(t), available_at: iso(t), payload: { pool, i }, quality_tier: "research-valid" }).id;
  for (const [key, v] of Object.entries(values)) {
    const [name, params = ""] = key.split("|");
    s.insertFeature({ source: "test", name, version: 1, params_key: params, pool, observation_id: obs, value: v, inputs_at: iso(t), available_at: iso(t + (lat[key] ?? 5_000)) });
  }
  return { obs, t };
}

const W1 = "eq.worst1|eps=0.05", EX = "lp.exited_owners", D0 = "eq.depth0|eps=0.05", FEE = "pool.active_fee", DQ = "chg.quorum_delta_rel|eps=0.05;rel=0.25";

function fixture(file = ":memory:") {
  const s = new Store(file, { commit: "test" });
  registerAll(s, defs, P);
  // pool A: steady, then R_1 falls 40 % with no exit at read 6; R_0 jumps at read 7; a fee spike at read 8; Q flips at read 9
  const fees = [0.01, 0.011, 0.01, 0.012, 0.01, 0.011, 0.01, 0.01, 0.03, 0.01];
  for (let i = 0; i < 10; i++) {
    read(s, A, i, {
      [W1]: i < 6 ? 100 : 60, [EX]: i === 0 ? null : 0, [D0]: i < 7 ? 1000 : 1500, [FEE]: fees[i], [DQ]: i === 9 ? -2 : 0,
    });
  }
  // pool B: R_1 falls 50 % but an LP exited (not a no-withdrawal crunch); a later fall after a 3-hour gap (too far apart)
  read(s, B, 0, { [W1]: 100, [D0]: 500 });
  read(s, B, 1, { [W1]: 50, [EX]: 1, [D0]: 500 });
  read(s, B, 7, { [W1]: 20, [EX]: 0, [D0]: 500 });
  s.auditBatch("fixture");
  return s;
}

describe("detectors (point in time)", () => {
  test("each detector reads only chain features of the registry, at parameters it computes", () => {
    for (const d of DETECTORS) {
      expect(detectorProblems(d, catalog), detectorId(d)).toEqual([]);
      for (const f of d.reads) expect(isChainSource(catalog.get(`${f.name}@${f.version}`)!.sourceClass)).toBe(true);
      expect(templateById(d.template), d.template).toBeTruthy();
    }
  });

  test("hits where the rules say, nothing elsewhere", () => {
    const s = fixture();
    const cat = catalogFromStore(s.db);
    const at = (i: number) => iso(T0 + i * 30 * MIN + 30_000);
    const hits = (i: number, pools = [A, B]) => detect(s, { asOf: at(i), catalog: cat, pools }).candidates.map((c) => `${c.detector} ${c.pool.slice(0, 5)} ${c.direction}`);
    expect(hits(5)).toEqual([]);
    expect(hits(6, [A])).toEqual(["depth-crunch@1 PoolA down"]);
    expect(hits(7, [A])).toEqual(["depth-move@1 PoolA up"]);
    expect(hits(8, [A])).toEqual(["fee-spike@1 PoolA up"]);
    expect(hits(9, [A])).toEqual(["quorum-flip@1 PoolA down"]);
    // B: the 50 % fall had an LP exit; the later fall is 3 h after the read before it
    expect(hits(1, [B])).toEqual([]);
    expect(hits(7, [B])).toEqual([]);
    const c = detect(s, { asOf: at(6), catalog: cat, pools: [A] }).candidates[0];
    expect(c.score).toBeCloseTo(0.4, 12);
    expect(c.inputsAt <= c.asOf).toBe(true);
    expect(c.inputs.map((v) => v.name).sort()).toEqual(["eq.worst1", "eq.worst1", "lp.exited_owners"]);
    expect(c.template).toBe("depth-damage-persists@1");
  });

  test("a value is invisible until its available_at: the crunch is seen only once R_1 of the new read is available", () => {
    const s = fixture();
    const cat = catalogFromStore(s.db);
    const readAt = T0 + 6 * 30 * MIN;
    // the read happened, but its features become available 5 s later
    expect(detect(s, { asOf: iso(readAt + 4_999), catalog: cat, pools: [A] }).candidates).toEqual([]);
    expect(detect(s, { asOf: iso(readAt + 5_000), catalog: cat, pools: [A] }).candidates.map((c) => c.detector)).toEqual(["depth-crunch@1"]);
  });

  test("the reader refuses any time after the detection time", () => {
    const s = fixture();
    const r = new PitReader(s, A, iso(T0));
    expect(() => (r as any).read("eq.worst1", 1, "eps=0.05", iso(T0 + 1))).toThrow(/point in time/);
    // and a store that returned a later value would be caught too
    const liar = { featuresAsOf: () => [{ id: 1, name: "eq.worst1", version: 1, params_key: "eps=0.05", value: 1, inputs_at: iso(T0), available_at: iso(T0 + 1) }] } as any;
    expect(() => new PitReader(liar, A, iso(T0)).latest("eq.worst1", 1, "eps=0.05")).toThrow(/point in time/);
  });

  test("leakage: rows that become available after the detection time change nothing", () => {
    const s = fixture();
    const cat = catalogFromStore(s.db);
    const asOf = iso(T0 + 6 * 30 * MIN + 30_000);
    const before = canonicalJson(detect(s, { asOf, catalog: cat }).candidates);
    // a later read, a late-arriving value for an earlier read (inputs_at before asOf, available after), and a future R_1 recovery
    read(s, A, 6.5, { [W1]: 200, [EX]: 3 });
    s.insertFeature({ source: "test", name: "pool.active_fee", version: 1, pool: A, value: 0.9, inputs_at: iso(T0 + 6 * 30 * MIN + 1_000), available_at: iso(T0 + 8 * 30 * MIN) });
    expect(canonicalJson(detect(s, { asOf, catalog: cat }).candidates)).toBe(before);
  });

  test("leakage check on a VACUUM INTO copy: every read time gives the same candidates with all later values deleted; the source is untouched", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "undertow-hyp-"));
    const file = path.join(dir, "fixture.sqlite");
    fixture(file).close();
    const hash = sha256(fs.readFileSync(file));
    const r = leakageCheck(file);
    expect(r.ok).toBe(true);
    expect(r.mismatches).toEqual([]);
    expect(r.times).toBe(13);
    expect(r.candidates).toBe(4);
    expect(r.deletedRows).toBeGreaterThan(0);
    expect(sha256(fs.readFileSync(file))).toBe(hash);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("scan detects at every read once its values are available; anomaly ids are one per detector and read", () => {
    const s = fixture();
    const cat = catalogFromStore(s.db);
    expect(readTimes(s)).toHaveLength(13);
    const r = scan(s, { catalog: cat });
    expect(r.candidates.map((c) => c.detector).sort()).toEqual(["depth-crunch@1", "depth-move@1", "fee-spike@1", "quorum-flip@1"]);
    const c = r.candidates[0];
    expect(anomalyId(c)).toBe(anomalyId({ ...c, inputsAt: "other" }));
    // a store whose registry lacks a detector's feature skips that detector and says why
    expect(detectorProblems(DETECTORS.find((d) => d.name === "quorum-flip")!, new Map())).toEqual(["chg.quorum_delta_rel@1 is not in this store's feature registry"]);
  });
});

/* ---------------- registry ---------------- */

const future = (h = 2) => iso(Date.now() + h * 3_600_000);

describe("hypothesis registry (migration 6)", () => {
  test("a passing draft is proposed; a failing one is proposed and rejected at once, with the checker's issues", () => {
    const s = fixture();
    const good = draft();
    const p = proposeDraft(s, good, checkDraft(good, { catalog }), P);
    expect(p).toMatchObject({ verdict: "pass", inserted: true });
    const bad = { ...draft({}, "crunch-clustering@1"), falsifier: "" };
    const q = proposeDraft(s, bad, checkDraft(bad, { catalog }), P);
    expect(q.verdict).toBe("fail");
    const st = (id: string) => (s.db.prepare("SELECT status, verdict, errors_json FROM hypothesis_status WHERE draft_id = ?").get(id) as any);
    expect(st(p.id).status).toBe("proposed");
    expect(st(q.id)).toMatchObject({ status: "rejected", verdict: "fail" });
    expect(JSON.parse(st(q.id).errors_json).map((i: any) => i.code)).toEqual(["no-falsifier"]);
    expect(s.db.prepare("SELECT to_status FROM hypothesis_events WHERE draft_id = ? ORDER BY id").all(q.id).map((r: any) => r.to_status)).toEqual(["proposed", "rejected"]);
    // the same draft again changes nothing
    expect(proposeDraft(s, good, checkDraft(good, { catalog }), P).inserted).toBe(false);
    expect(passedContent(s).has(contentHash(good))).toBe(true);
  });

  test("registration writes a prereg hash of the frozen document before the first outcome window, and counts trials per family", () => {
    const s = fixture();
    const ids = TEMPLATES.map((t) => { const d = t.make("research-note"); return proposeDraft(s, d, checkDraft(d, { catalog }), P).id; });
    const r1 = registerHypothesis(s, ids[0], catalog, {}, P);
    const r2 = registerHypothesis(s, ids[2], catalog, { outcomeFrom: future(3) }, P);
    const r3 = registerHypothesis(s, ids[3], catalog, {}, P);
    expect([r1.id, r2.id, r3.id]).toEqual(["H-F2-001", "H-F2-002", "H-F1-001"]);
    const row = s.db.prepare("SELECT * FROM hypothesis_registry WHERE id = 'H-F2-001'").get() as any;
    expect(row.prereg_hash).toBe(sha256(row.prereg_json));
    expect(row.ingested_at < row.outcome_from).toBe(true);
    const doc = JSON.parse(row.prereg_json);
    expect(doc).toMatchObject({ schema: "undertow-prereg/1", hypothesisId: "H-F2-001", family: "F2.signals", trialNo: 1, draftId: ids[0], checker: "rule-checker@1" });
    expect(doc.design).toMatchObject({ developmentDays: 14, holdoutDays: 7, minDayUnits: 20 });
    expect(doc.estimand.id).toBe("F2.signal.event-contrast@1");
    expect(row.outcome_from.endsWith("T00:00:00.000Z")).toBe(true); // next UTC midnight: day units
    expect(trialCount(s, "F2.signals")).toBe(2);
    expect(trialCount(s, "F1.seller-execution")).toBe(1);
    expect(trialCount(s, "F9")).toBe(0);
    expect(familyTrials(s).map((f) => [f.family, f.trials, f.registered])).toEqual([["F1.seller-execution", 1, 1], ["F2.signals", 2, 2]]);
    const chk = preregChecks(s);
    expect(chk).toMatchObject({ ok: true, registered: 3, gaps: [], hashMismatch: [], auditLate: [] });
    expect(s.verifyAudit()).toMatchObject({ ok: true, uncovered: {} });
  });

  test("the store refuses registrations that come too late, twice, out of order, or for a failed draft", () => {
    const s = fixture();
    const d = draft();
    const id = proposeDraft(s, d, checkDraft(d, { catalog }), P).id;
    expect(() => registerHypothesis(s, id, catalog, { outcomeFrom: iso(Date.now() - 1000) }, P)).toThrow(/must open after the registration/);
    expect(() => registerHypothesis(s, id, catalog, { developmentDays: 7 }, P)).toThrow(/14 development days/);
    // bypassing the API: the trigger refuses a registration whose own clock is at or after the window
    const raw = (over: Record<string, unknown>) => s.insert("hypothesis_registry", {
      id: "H-X", draft_id: id, family: "F2.signals", trial_no: 1, content_hash: contentHash(d), prereg_json: "{}", prereg_hash: sha256("{}"),
      registered_at: iso(Date.now() - 10_000), outcome_from: iso(Date.now() - 5_000), holdout_from: future(400), ...over,
    }, P);
    expect(() => raw({})).toThrow(/before the first outcome window/);
    expect(() => raw({ outcome_from: future(), trial_no: 2 })).toThrow(/next trial number/);
    expect(() => raw({ outcome_from: future(), content_hash: "other" })).toThrow(/hypothesis_registry/);
    expect(() => raw({ outcome_from: future(), prereg_hash: "short" })).toThrow(/CHECK/);
    registerHypothesis(s, id, catalog, {}, P);
    expect(() => registerHypothesis(s, id, catalog, {}, P)).toThrow(/is registered, not proposed/);
    // a failed draft
    const bad = { ...draft({}, "depth-momentum@1"), estimand: "" };
    const bid = proposeDraft(s, bad, checkDraft(bad, { catalog }), P).id;
    expect(() => registerHypothesis(s, bid, catalog, {}, P)).toThrow(/failed the rule checker/);
    expect(() => s.insert("hypothesis_events", { draft_id: bid, hypothesis_id: null, from_status: "rejected", to_status: "registered", at: iso(Date.now()), reason: "x" }, P)).toThrow(/hypothesis_events/);
  });

  test("lifecycle follows §4.3: testing only once the window opens, verdicts need an evaluation, supported can retire", () => {
    const s = fixture();
    const d = draft();
    const id = proposeDraft(s, d, checkDraft(d, { catalog }), P).id;
    const reg = registerHypothesis(s, id, catalog, { outcomeFrom: future(1) }, P);
    const ev = (to: string, from: string, at = iso(Date.now())) => () => s.insert("hypothesis_events", { draft_id: id, hypothesis_id: reg.id, from_status: from, to_status: to, at, reason: "test" }, P);
    expect(ev("supported", "registered")).toThrow(/§4.3/);
    expect(ev("testing", "proposed")).toThrow(/hypothesis_events/);
    expect(ev("rejected", "proposed")).toThrow(/hypothesis_events/); // the status is registered, not proposed
    expect(ev("testing", "registered")).toThrow(/first outcome window/);
    expect(startTesting(s, P)).toEqual([]);
    expect(startTesting(s, P, future(1))).toEqual([reg.id]);
    expect(() => concludeHypothesis(s, reg.id, "supported", "gates pass", { evaluations: [] }, P)).toThrow(/evaluation records/);
    concludeHypothesis(s, reg.id, "supported", "gates pass on walk-forward and the sealed holdout", { evaluations: ["eval-1"] }, P);
    expect(() => concludeHypothesis(s, reg.id, "rejected", "x", { evaluations: ["e"] }, P)).toThrow(/is supported, not testing/);
    retireHypothesis(s, reg.id, "drift alarm", P);
    expect(s.db.prepare("SELECT to_status FROM hypothesis_events WHERE draft_id = ? ORDER BY id").all(id).map((r: any) => r.to_status))
      .toEqual(["proposed", "registered", "testing", "supported", "retired"]);
    expect(familyTrials(s)[0]).toMatchObject({ trials: 1, retired: 1 });
    expect(preregChecks(s).ok).toBe(true);
  });

  test("every Phase 5 table is append-only", () => {
    const s = fixture();
    const d = draft();
    const id = proposeDraft(s, d, checkDraft(d, { catalog }), P).id;
    registerHypothesis(s, id, catalog, {}, P);
    recordAnomalies(s, scan(s, { catalog: catalogFromStore(s.db) }).candidates, P);
    for (const t of APPEND_ONLY_RESEARCH) {
      expect(() => s.db.exec(`UPDATE ${t} SET rowid = rowid`), t).toThrow(/append-only/);
      expect(() => s.db.exec(`DELETE FROM ${t}`), t).toThrow(/append-only/);
    }
  });

  test("preregChecks catches an edited document and a registration no audit link dates", () => {
    const s = fixture();
    const d = draft();
    const id = proposeDraft(s, d, checkDraft(d, { catalog }), P).id;
    const reg = registerHypothesis(s, id, catalog, {}, P);
    expect(preregChecks(s).ok).toBe(true);
    s.db.exec("DROP TRIGGER hypothesis_registry_no_update");
    s.db.prepare("UPDATE hypothesis_registry SET prereg_json = replace(prereg_json, 'F2.signals', 'F2.signalz') WHERE id = ?").run(reg.id);
    expect(preregChecks(s)).toMatchObject({ ok: false, hashMismatch: [reg.id] });
    s.db.prepare("UPDATE hypothesis_registry SET outcome_from = '2000-01-01T00:00:00.000Z', registered_at = '1999-01-01T00:00:00.000Z', holdout_from = '2000-01-02T00:00:00.000Z' WHERE id = ?").run(reg.id);
    const c = preregChecks(s);
    expect(c.auditLate).toEqual([reg.id]);
    expect(c.gaps.map((g) => g.problem)).toEqual(["written at or after its first outcome window opened"]);
  });
});

describe("pipeline", () => {
  test("detector hits become anomaly rows (once) and one draft per template, through the checker", () => {
    const s = fixture();
    const cat = catalogFromStore(s.db);
    const c = scan(s, { catalog: cat }).candidates;
    const out = draftFromCandidates(s, c, cat, P);
    expect(out.map((o) => [o.template, o.proposal?.verdict, o.anomalies]).sort()).toEqual([
      ["depth-damage-persists@1", "pass", 1], ["depth-momentum@1", "pass", 1], ["fee-decay@1", "pass", 1], ["quorum-persistence@1", "pass", 1],
    ]);
    const row = s.db.prepare("SELECT origin, anomalies_json FROM hypothesis_drafts WHERE template = 'depth-damage-persists@1'").get() as any;
    expect(row.origin).toBe("detector");
    expect(JSON.parse(row.anomalies_json)).toEqual([anomalyId(c.find((x) => x.detector === "depth-crunch@1")!)]);
    expect(Number((s.db.prepare("SELECT count(*) AS n FROM anomalies").get() as any).n)).toBe(4);
    // again: no new anomaly, no new draft
    const again = draftFromCandidates(s, scan(s, { catalog: cat }).candidates, cat, P);
    expect(again.every((o) => o.proposal === null && o.skipped)).toBe(true);
    expect(Number((s.db.prepare("SELECT count(*) AS n FROM anomalies").get() as any).n)).toBe(4);
    // the research-note proposals of the same templates are skipped too; the one with no detector is proposed
    const notes = proposeTemplates(s, cat, P);
    expect(notes.filter((n) => n.proposal).map((n) => n.template)).toEqual(["crunch-clustering@1"]);
    s.auditBatch("test");
    expect(s.verifyAudit()).toMatchObject({ ok: true, uncovered: {} });
  });

  test("a store whose registry lacks a template's features rejects its draft, and says which features", () => {
    const s = new Store(":memory:", { commit: "test" });
    registerAll(s, defs.filter((d) => !d.name.startsWith("chg.")), P);
    const out = proposeTemplates(s, catalogFromStore(s.db), P);
    const q = out.find((o) => o.template === "quorum-persistence@1")!;
    expect(q.proposal?.verdict).toBe("fail");
    expect(q.proposal?.issues.map((i) => `${i.code} ${i.feature}`)).toEqual(["unknown-feature chg.quorum_delta_rel@1"]);
  });
});

describe("LLM drafting", () => {
  test("is off: no drafter, and an LLM draft cannot be stored without its model and token counts", () => {
    expect(LLM_DRAFTING.enabled).toBe(false);
    expect(llmDrafter()).toBeNull();
    const s = fixture();
    const d = draft({ origin: "llm" });
    expect(() => proposeDraft(s, d, checkDraft(d, { catalog }), P)).toThrow(/CHECK/);
    expect(proposeDraft(s, d, checkDraft(d, { catalog }), P, { llm: { model: "none", inputTokens: 1, outputTokens: 1 } }).inserted).toBe(true);
    expect(draftId(d)).toMatch(/^D-[0-9a-f]{16}$/);
  });
});
