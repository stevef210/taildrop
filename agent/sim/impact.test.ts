/**
 * Carried market impact (agent/sim/impact.ts). Run: npx vitest run --config agent/sim/vitest.config.ts
 * Offline and deterministic: committed baselines only.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { decodeSnapshot } from "../../src/fixture.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import { fromSnapshot, swapExactIn, snapshotSec } from "./index.js";
import { branches, fillHash } from "./branches.js";
import { longTailBase, sizeAt } from "./pins.js";
import {
  carryFlows, cpFlowModel, cpOut, dlmmFlowModel, executionEnvelope, persistence, poolStateIssues, poolTotals,
  scaleRaw, simulateSchedule, splitSlices, type CpState,
} from "./impact.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const baselines = (pool: string): PoolSnapshot[] =>
  fs.readdirSync(path.join(ROOT, "baselines", pool)).filter((f) => f.endsWith(".json.gz")).sort()
    .map((f) => decodeSnapshot(JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, "baselines", pool, f))).toString("utf8"))));
const KLED = baselines("Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv"); // two snapshots, Dec 3 and Dec 4
const BASE = longTailBase(KLED[0]);
const SFY = BASE === "X";
const NET = { priorityMicroLamportsPerCu: 10_000 };

describe("constant-product toy (1,000 × 1,000, two 100-token slices)", () => {
  const D = 1_000_000n; // 6 decimals
  const s0: CpState = { x: 1000n * D, y: 1000n * D };
  const slice = 100n * D;
  const twoSlices = (rho: number) => {
    const out1 = cpOut(s0, true, slice);
    // nothing else trades: the next recorded state equals the first
    const next = carryFlows(cpFlowModel, s0, [{ obs: 0, swapForY: true, amountIn: slice }], 1, rho, 0).state;
    return Number(out1 + cpOut(next, true, slice)) / Number(D);
  };
  it("resetting gives 181.82, carried impact 166.67: a 9.09% overstatement", () => {
    expect(twoSlices(0)).toBeCloseTo(181.82, 2);
    expect(twoSlices(1)).toBeCloseTo(166.67, 2);
    expect(twoSlices(0) / twoSlices(1) - 1).toBeCloseTo(0.0909, 4);
  });
  it("ρ = 1 equals one 200-token swap; partial ρ sits strictly between", () => {
    expect(Math.abs(twoSlices(1) - Number(cpOut(s0, true, 2n * slice)) / Number(D))).toBeLessThan(2e-6);
    const mid = twoSlices(0.5);
    expect(mid).toBeLessThan(twoSlices(0));
    expect(mid).toBeGreaterThan(twoSlices(1));
  });
});

describe("persistence and scaling", () => {
  it("ρ^steps, with steps 0 chaining in full and bounds checked", () => {
    expect(persistence(0, 1)).toBe(0);
    expect(persistence(0, 0)).toBe(1);
    expect(persistence(0.5, 2)).toBe(0.25);
    expect(persistence(1, 7)).toBe(1);
    expect(() => persistence(1.1, 1)).toThrow();
    expect(() => persistence(-0.1, 1)).toThrow();
    expect(() => persistence(0.5, -1)).toThrow();
  });
  it("scaleRaw is exact at 0 and 1 and floors in between", () => {
    const x = 123_456_789_012_345_678n;
    expect(scaleRaw(x, 0)).toBe(0n);
    expect(scaleRaw(x, 1)).toBe(x);
    expect(scaleRaw(10n, 0.25)).toBe(2n);
    expect(() => scaleRaw(x, 1.5)).toThrow();
  });
  it("carryFlows refuses to carry a later flow back", () => {
    expect(() => carryFlows(cpFlowModel, { x: 1n, y: 1n }, [{ obs: 2, swapForY: true, amountIn: 1n }], 1, 1, 0)).toThrow();
  });
});

describe("ρ = 0 equals today's fills exactly", () => {
  const [a, b] = KLED;
  for (const frac of [0.01, 0.25]) {
    it(`split-3 taken branch and its cf-delay, size ${frac} of capacity`, () => {
      const q = sizeAt(a, BASE, frac);
      const set = branches(a, [b, b, b], { baseToken: BASE, amountIn: q, exitRule: "split-3" }, { network: NET });
      const taken = set.branches.find((x) => x.kind === "taken")!;
      const delay = set.branches.find((x) => x.kind === "cf-delay")!;
      const control = set.branches.find((x) => x.kind === "sell-now-control")!;
      const snaps = [a, b, b, b];
      const s0 = simulateSchedule({ snapshots: snaps, baseToken: BASE, slices: splitSlices(q, 3), rho: 0, cfg: { network: NET } });
      expect(s0.fills.map(fillHash)).toEqual(taken.fillHashes);
      const d0 = simulateSchedule({ snapshots: snaps, baseToken: BASE, slices: splitSlices(q, 3, 0, 1), rho: 0, cfg: { network: NET } });
      expect(d0.fills.map(fillHash)).toEqual(delay.fillHashes);
      const env = executionEnvelope({ snapshots: snaps, baseToken: BASE, slices: splitSlices(q, 3), cfg: { network: NET } });
      expect(fillHash(env.control.fill)).toBe(control.fillHashes[0]);
      // nothing was carried at ρ = 0
      for (const t of s0.trace) for (const c of t.carried) if (c.steps > 0) expect(c.carriedIn).toBe(0n);
    });
  }
});

describe("carried states are valid protocol states", () => {
  const b = KLED[1];
  const pool = fromSnapshot(b);
  const at = snapshotSec(b);
  const recordedIssues = new Set(poolStateIssues(pool));
  // up to three times the sale side's capacity: the replay drains the side and stops
  const sizes = [0.001, 0.05, 0.5, 3].map((f) => sizeAt(b, BASE, Math.min(f, 1)) * (f > 1 ? BigInt(f) : 1n));
  for (const q of sizes) for (const rho of [0, 0.25, 0.5, 0.75, 1]) {
    it(`flow ${q} at ρ = ${rho}: no negative reserve, sides consistent, tokens accounted`, () => {
      const { state, carried } = carryFlows(dlmmFlowModel, pool, [{ obs: 0, swapForY: SFY, amountIn: q }], 1, rho, at);
      const issues = poolStateIssues(state).filter((x) => !recordedIssues.has(x));
      expect(issues.filter((x) => x.includes("negative"))).toEqual([]);
      expect(issues).toEqual([]);
      for (const bin of state.bins.values()) for (const v of [bin.amountX, bin.amountY, bin.orderAmountX, bin.orderAmountY]) expect(v >= 0n).toBe(true);
      const inAmt = carried[0].carriedIn;
      expect(inAmt).toBe(scaleRaw(q, rho));
      const t0 = poolTotals(pool), t1 = poolTotals(state);
      if (inAmt === 0n) { expect(state).toBe(pool); return; }
      const r = swapExactIn(pool, SFY, inAmt, at);
      const fee = r.lpFee + r.protocolFee;
      const into = r.feeOn === "in" ? r.poolIn - fee : r.poolIn;
      const gone = r.feeOn === "in" ? r.poolOut : r.poolOut + fee;
      const [dIn, dOut] = SFY ? [t1.x - t0.x, t0.y - t1.y] : [t1.y - t0.y, t0.x - t1.x];
      expect(dIn).toBe(into);
      expect(dOut).toBe(gone);
      // the active bin moves with the sale, never against it, and only to a bin the replay filled
      if (SFY) expect(state.activeId).toBeLessThanOrEqual(pool.activeId); else expect(state.activeId).toBeGreaterThanOrEqual(pool.activeId);
      expect(state.activeId).toBe(r.endBin);
      expect(state.vParams).toBe(pool.vParams);
    });
  }
});

describe("schedules and the envelope", () => {
  const [a, b] = KLED;
  const snaps = [a, b, b];
  it("more persistence never pays more on the same states; ρ = 1 on a repeated state is a chained sale", () => {
    const q = sizeAt(a, BASE, 0.25);
    const out = [0, 0.25, 0.5, 0.75, 1].map((rho) => simulateSchedule({ snapshots: snaps, baseToken: BASE, slices: splitSlices(q, 3), rho, cfg: { sdkQuote: false } }));
    for (const r of out) expect(r.status).toBe("filled");
    for (let i = 1; i < out.length; i++) expect(out[i].receivedRaw).toBeLessThanOrEqual(out[i - 1].receivedRaw);
    expect(out[4].receivedRaw).toBeLessThan(out[0].receivedRaw);
    // at ρ = 1 the third slice sees both earlier slices: its fill state's active bin is the second slice's end bin
    expect(out[4].trace[2].carried.map((c) => c.fraction)).toEqual([1, 1]);
    expect(out[4].trace[2].carriedActiveId).toBe(out[4].fills[1].bins.end);
  });
  it("the envelope spans the ρ grid and the adverse case, and its verdict follows the signs", () => {
    const q = sizeAt(a, BASE, 0.05);
    const env = executionEnvelope({ snapshots: snaps, baseToken: BASE, slices: splitSlices(q, 3), cfg: { sdkQuote: false } }, { adverse: true });
    expect(env.points.map((p) => p.case)).toEqual(["rho=0", "rho=0.25", "rho=0.5", "rho=0.75", "rho=1", "adverse"]);
    expect(env.vMinus).toBe(Math.min(...env.points.map((p) => p.advantage)));
    expect(env.vPlus).toBe(Math.max(...env.points.map((p) => p.advantage)));
    const adverse = env.points[5], full = env.points[4];
    expect(adverse.receivedRaw).toBeLessThanOrEqual(full.receivedRaw);
    expect(env.bounds).toEqual([env.vMinus - env.slack, env.vPlus + env.slack]);
    expect(env.verdict).toBe(env.bounds[0] > 0 ? "advantage" : env.bounds[1] < 0 ? "disadvantage" : "not robust");
  });
  it("refuses an inconsistent schedule", () => {
    expect(() => simulateSchedule({ snapshots: [a], baseToken: BASE, slices: splitSlices(10n, 3), rho: 0 })).toThrow(/observation/);
    expect(() => simulateSchedule({ snapshots: snaps, baseToken: BASE, slices: [{ obs: 1, fillObs: 0, amountIn: 1n }], rho: 0 })).toThrow();
    expect(() => simulateSchedule({ snapshots: snaps, baseToken: BASE, slices: splitSlices(10n, 3), rho: 2 })).toThrow();
  });
});
