/**
 * Branch builder (spec §7.2), store row shape, replayFill and the SIM_VERSION pin.
 * Committed snapshots only; no network.
 */
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import { SIM_VERSION } from "./version.js";
import { allAtOnce, branches, canonicalJson, replayFill, SELL_NOW_BASELINE, snapshotHash, splitOver, toStoreRows, type BranchSet } from "./branches.js";
import { PIN_FILE, loadFile, longTailBase, pinCases, pinsOf, runPin, sizeAt } from "./pins.js";

const DIY = "baselines/Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv";
const pairFiles = fs.readdirSync(DIY).filter((f) => f.endsWith(".json.gz")).sort().map((f) => `${DIY}/${f}`);
const pair = pairFiles.map(loadFile);
const KLED = loadFile("examples/kled-sol/certificate.json");

/**
 * observe's DDL for the three tables the rows go into (agent/store/migrations.ts at claude/undertow-observe-7f9b9d
 * 987c1af), with the provenance columns and without the foreign keys to runs/experiments.
 */
const PROV = `source TEXT NOT NULL, source_ref TEXT, read_at TEXT, slot INTEGER, code_commit TEXT NOT NULL, run_id TEXT, ingested_at TEXT NOT NULL`;
const DDL = `
CREATE TABLE opportunities (id TEXT PRIMARY KEY, experiment_id TEXT, pool TEXT NOT NULL, decided_at TEXT NOT NULL, features_json TEXT NOT NULL, ${PROV});
CREATE TABLE branches (id TEXT PRIMARY KEY, opportunity_id TEXT NOT NULL REFERENCES opportunities(id), dependence_group TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('immediate','delayed','no-trade','exit-variant')),
  is_control INTEGER NOT NULL DEFAULT 0 CHECK (is_control IN (0,1)), params_json TEXT NOT NULL, ${PROV}, CHECK (kind <> 'no-trade' OR is_control = 1));
CREATE TABLE paper_trades (id TEXT PRIMARY KEY, branch_id TEXT NOT NULL REFERENCES branches(id), pool TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy','sell')), sold_mint TEXT, size_sold REAL, size_usd REAL, decided_at TEXT NOT NULL, entry_at TEXT,
  entry_price REAL, exit_at TEXT, exit_price REAL, fees_quote REAL, pnl_quote REAL, pnl_usd REAL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','failed','cancelled')), sim_version TEXT, sim_json TEXT, ${PROV});`;

function intoSqlite(set: BranchSet) {
  const rows = toStoreRows(set, { source: "sim", run_id: "run-test" });
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;" + DDL);
  const prov = { source: rows.prov.source, source_ref: null, read_at: null, slot: null, code_commit: "test", run_id: rows.prov.run_id ?? null, ingested_at: "2026-12-05T00:00:00Z" };
  const ins = (t: string, r: Record<string, unknown>) => {
    const full: Record<string, any> = { ...r, ...prov };
    const cols = Object.keys(full);
    db.prepare(`INSERT INTO ${t} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => (typeof full[c] === "boolean" ? Number(full[c]) : full[c])));
  };
  // what store.addOpportunity does with them
  const o = rows.opportunity;
  ins("opportunities", { id: o.id, experiment_id: o.experiment_id, pool: o.pool, decided_at: o.decided_at, features_json: JSON.stringify(o.features) });
  for (const b of rows.branches) ins("branches", { id: b.id, opportunity_id: o.id, dependence_group: o.dependence_group, kind: b.kind, is_control: b.is_control, params_json: JSON.stringify(b.params) });
  for (const t of rows.paperTrades) ins("paper_trades", t as any);
  return { db, rows };
}

const kledAction = () => { const base = longTailBase(KLED); return { baseToken: base, amountIn: sizeAt(KLED, base, 0.2) }; };

describe("branches (spec §7.2)", () => {
  const base = longTailBase(pair[0]);
  const set = branches(pair[0], pair.slice(1), { baseToken: base, amountIn: sizeAt(pair[0], base, 0.1) }, { observationIds: { decision: 101, following: [102] } });

  it("builds every kind, one dependence group, one simVersion", () => {
    const kinds = set.branches.map((b) => `${b.kind}${b.variant ? ":" + b.variant : ""}`);
    expect(kinds).toEqual(["taken", "sell-now-control", "cf-size:0.5x", "cf-size:2x", "cf-delay", "cf-exit-rule:split-3", "cf-worst-k:k=1", "cf-worst-k:k=Q-1"]);
    expect(new Set(set.branches.map((b) => b.id)).size).toBe(set.branches.length);
    expect(set.opportunity.dependence_group).toBe(set.opportunity.id);
    for (const b of set.branches) { expect(b.simVersion).toBe(SIM_VERSION); expect(b.id.startsWith(set.opportunity.id + ":")).toBe(true); }
    expect(set.branches.filter((b) => b.isControl).map((b) => b.kind)).toEqual(["sell-now-control"]);
    // the control is an immediate sale, not a no-trade arm: coarse store kind "immediate", its meaning in params
    const ctl = set.branches.find((b) => b.isControl)!;
    expect(ctl.storeKind).toBe("immediate");
    expect(ctl.params.baseline).toBe(SELL_NOW_BASELINE);
    expect(ctl.calls.length).toBe(1);
  });

  it("taken lands latency seconds after t_avail; the control is the sell-now baseline; cf-size halves and doubles", () => {
    const get = (k: string, v = "") => set.branches.find((b) => b.kind === k && b.variant === v)!;
    const taken = get("taken").fills[0] as any;
    expect(taken.timing.delaySec).toBe(2);
    expect(get("taken").params.latencySec).toBe(2);
    expect(get("sell-now-control").fillHashes).toEqual(get("taken").fillHashes); // taken is all-at-once here
    const q = BigInt(get("taken").outcome.soldRaw);
    expect(BigInt(get("cf-size", "0.5x").outcome.soldRaw)).toBe(q / 2n);
    expect(BigInt(get("cf-size", "2x").outcome.soldRaw)).toBe(q * 2n);
  });

  it("cf-delay is decided on t and filled on the next observation", () => {
    const d = set.branches.find((b) => b.kind === "cf-delay")!;
    const f = d.fills[0] as any;
    expect(f.timing.decisionAt).toBe(pair[0].fetchedAt);
    expect(f.timing.fillAt).toBe(pair[1].fetchedAt);
    expect(d.params.gapSec).toBe((Date.parse(pair[1].fetchedAt) - Date.parse(pair[0].fetchedAt)) / 1000); // rounded to ms
    const none = branches(pair[0], [], { baseToken: base, amountIn: 1000n });
    const nd = none.branches.find((b) => b.kind === "cf-delay")!;
    expect(nd.outcome.status).toBe("unavailable");
    expect(nd.reason).toBe("no observation after the decision");
    expect(nd.calls).toEqual([]);
  });

  it("cf-exit-rule fills the other registered rules; split-N slices sum to the order", () => {
    const three = [pair[0], pair[1], pair[1]]; // a third observation stands in for the test; the rule only needs N states
    const s = branches(three[0], three.slice(1), { baseToken: base, amountIn: 1_000_000_001n, exitRule: "split-3" }, { exitRules: [allAtOnce, splitOver(3)] });
    const taken = s.branches.find((b) => b.kind === "taken")!;
    expect(taken.calls.length).toBe(3);
    expect(taken.calls.map((c: any) => BigInt(c.order.amountIn)).reduce((a, x) => a + x, 0n)).toBe(1_000_000_001n);
    expect(s.branches.filter((b) => b.kind === "cf-exit-rule").map((b) => b.variant)).toEqual(["all-at-once"]);
    expect(() => branches(pair[0], [], { amountIn: 1n, exitRule: "nope" })).toThrow(/not registered/);
  });

  it("cf-worst-k uses k = 1 and k = Q − 1 from the depth curve at the order's size", () => {
    expect(set.quorum.Q).not.toBeNull();
    const Q = set.quorum.Q!;
    const w = set.branches.filter((b) => b.kind === "cf-worst-k");
    expect((w[0].calls[0] as any).k).toBe(1);
    if (Q > 2) expect((w[1].calls[0] as any).k).toBe(Q - 1);
    expect((w[1].fills[0] as any)?.withdrawal?.k ?? Q - 1).toBe(Q - 1);
    // monotone: more withdrawals never realize more
    expect(BigInt(w[1].outcome.receivedRaw)).toBeLessThanOrEqual(BigInt(w[0].outcome.receivedRaw));
    // a size no coalition can block below Q ≤ 1 skips k = Q − 1 with a reason
    const huge = branches(pair[0], [], { baseToken: base, amountIn: sizeAt(pair[0], base, 2) });
    const hq = huge.branches.find((b) => b.variant === "k=Q-1")!;
    expect(huge.quorum.Q).toBe(0);
    expect(hq.outcome.status).toBe("unavailable");
  });

  it("is deterministic and does not mutate the snapshots", () => {
    const h = pair.map(snapshotHash);
    const again = branches(pair[0], pair.slice(1), { baseToken: base, amountIn: sizeAt(pair[0], base, 0.1) }, { observationIds: { decision: 101, following: [102] } });
    expect(canonicalJson(again)).toBe(canonicalJson(set));
    expect(pair.map(snapshotHash)).toEqual(h);
  });

  it("rows fit observe's opportunities / branches / paper_trades tables, with prov source sim", () => {
    const { db, rows } = intoSqlite(set);
    expect(rows.prov).toEqual({ source: "sim", run_id: "run-test" });
    const n = (t: string) => Number((db.prepare(`SELECT count(*) n FROM ${t}`).get() as any).n);
    expect(n("opportunities")).toBe(1);
    expect(n("branches")).toBe(set.branches.length);
    expect(n("paper_trades")).toBe(set.branches.reduce((a, b) => a + b.fills.length, 0));
    const ctl = db.prepare("SELECT pnl_quote FROM paper_trades t JOIN branches b ON b.id = t.branch_id WHERE b.is_control = 1").get() as any;
    expect(Math.abs(ctl.pnl_quote)).toBeLessThan(1e-12); // the control against itself
    expect(() => toStoreRows(set, { source: "observer" })).toThrow(/source must be "sim"/);
  });
});

describe("replayFill", () => {
  it("recomputes every stored paper_trades row to the same toJSONSafe hash", () => {
    const base = longTailBase(pair[0]);
    const sets = [
      branches(pair[0], pair.slice(1), { baseToken: base, amountIn: sizeAt(pair[0], base, 0.3) }, { observationIds: { decision: 1, following: [2] }, network: { priorityMicroLamportsPerCu: 5_000 } }),
      branches(KLED, [], kledAction(), { observationIds: { decision: 3 } }),
    ];
    const byId = new Map<number, PoolSnapshot>([[1, loadFile(pairFiles[0])], [2, loadFile(pairFiles[1])], [3, loadFile("examples/kled-sol/certificate.json")]]);
    let n = 0;
    for (const set of sets) {
      const { db } = intoSqlite(set);
      for (const row of db.prepare("SELECT sim_version, sim_json FROM paper_trades").all() as any[]) {
        const r = replayFill(row, (ref) => byId.get(Number(ref.observationId))!); // fresh decodes, as from the store
        expect(r.matches).toBe(true);
        expect(r.sameVersion).toBe(true);
        expect(r.hash).toBe(r.storedHash);
        n++;
      }
    }
    expect(n).toBe(11); // 7 rows on the pair (split-3 has no third observation), 4 on KLED (no next: cf-delay, split-3 unavailable)
  });

  it("refuses a snapshot that is not the stored one, and reports a different simVersion", () => {
    const set = branches(KLED, [], kledAction(), { observationIds: { decision: 3 } });
    const row = toStoreRows(set, { source: "sim" }).paperTrades[0];
    expect(() => replayFill(row, () => pair[0])).toThrow(/content hash/);
    const old = { ...row, sim_version: "undertow-sim@0" };
    expect(replayFill(old, () => KLED).sameVersion).toBe(false);
  });
});

describe("SIM_VERSION pin (spec §8.2)", () => {
  it("no pinned fill moved under the current SIM_VERSION", () => {
    const pinned = JSON.parse(fs.readFileSync(PIN_FILE, "utf8"));
    const now = pinCases();
    expect(now.map((c) => c.id)).toEqual(pinned.cases.map((c: any) => c.id));
    const moved: string[] = [];
    for (const c of pinned.cases) {
      const h = pinsOf(runPin(c));
      for (const [k, v] of Object.entries(h)) if (JSON.stringify(v) !== JSON.stringify(c.hashes[k])) moved.push(`${c.id} ${k}`);
    }
    if (pinned.simVersion === SIM_VERSION && moved.length) {
      throw new Error(`fills moved under ${SIM_VERSION} without a version bump: ${moved.slice(0, 5).join(", ")}. Bump SIM_VERSION in agent/sim/version.ts (or, if no amount moved, re-pin with npx tsx agent/sim/pin-fills.ts).`);
    }
    if (pinned.simVersion !== SIM_VERSION) throw new Error(`SIM_VERSION is ${SIM_VERSION} but ${PIN_FILE} is pinned under ${pinned.simVersion}: re-pin with npx tsx agent/sim/pin-fills.ts`);
    expect(moved).toEqual([]);
  });
});
