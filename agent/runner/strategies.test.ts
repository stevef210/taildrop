/** Seller-execution strategies (spec §7.1): the rules as written, and why quorum-guard is only a sanity check. */
import { describe, expect, it } from "vitest";
import { quorumFromCurve } from "../../src/engine/quorum.js";
import { coin } from "./runner.js";
import { DRAIN_FALL, MARGIN_SPLIT_MIN, RULE_IDS, STRATEGIES, depthChange1, margin1 } from "./strategies.js";
import type { DecisionInputs } from "./types.js";

const X: DecisionInputs = {
  observationId: 2, observedAt: "2026-12-06T00:16:00.000Z", availableAt: "2026-12-06T00:16:00.000Z", qualityTier: "research-valid", side: "sellX",
  spot: 1, activeFee: 0.01, baseFee: 0.01, R0: 1000, R1: 400, qUi: 10, amountInRaw: "10000000", Q: null, controllers: 5,
  prevObservationId: 1, prevAvailableAt: "2026-12-05T23:46:00.000Z", R1Prev: 400,
};
const S = Object.fromEntries(STRATEGIES.map((s) => [s.id, s]));
const choose = (id: string, over: Partial<DecisionInputs> = {}) => S[id].choose({ ...X, ...over });

describe("seller-execution strategies", () => {
  it("every rule is registered; every policy carries a hypothesis and a falsifier; roles are explicit", () => {
    for (const s of STRATEGIES) {
      expect(["baseline", "policy", "sanity-check"]).toContain(s.role);
      if (s.role === "policy") { expect(s.hypothesis).toBeTruthy(); expect(s.falsifier).toBeTruthy(); }
    }
    expect(STRATEGIES.filter((s) => s.role === "sanity-check").map((s) => s.id).sort()).toEqual(["quorum-guard", "sell-now"]);
    expect(STRATEGIES.filter((s) => s.role === "baseline").map((s) => s.id).sort()).toEqual(["split-3", "wait-one"]);
    // every rule a strategy can choose is one the randomization and cf-exit-rule know
    const inputs: Array<Partial<DecisionInputs>> = [{}, { R1Prev: null }, { R1: 300 }, { R1: 50 }, { activeFee: 0.02 }, { qUi: 100 }];
    for (const s of STRATEGIES) for (const o of inputs) expect(RULE_IDS).toContain(s.choose({ ...X, ...o }));
  });

  it("wait-one waits unconditionally, at fee-wait's horizon (one observation)", () => {
    for (const o of [{}, { activeFee: 0.02 }, { R1Prev: null }, { R1: 1 }]) expect(choose("wait-one", o)).toBe("wait-1");
    expect(choose("fee-wait", { activeFee: 0.0105 })).toBe("wait-1");
    expect(choose("fee-wait", { activeFee: 0.0104 })).toBe("all-at-once");
  });

  it("depth-drain: sells at once after a fall of R_1 by the registered share, or with no previous read; waits otherwise", () => {
    expect(DRAIN_FALL).toBe(0.1);
    expect(depthChange1(X)).toBe(0);
    expect(choose("depth-drain")).toBe("wait-1");
    expect(choose("depth-drain", { R1: 361 })).toBe("wait-1"); // −9.75 %
    expect(choose("depth-drain", { R1: 360 })).toBe("all-at-once"); // −10 %
    expect(choose("depth-drain", { R1: 800 })).toBe("wait-1"); // depth grew
    expect(choose("depth-drain", { R1Prev: null })).toBe("all-at-once");
    expect(choose("depth-drain", { R1Prev: 0 })).toBe("all-at-once");
  });

  it("margin-split: splits while R_1 ≥ m·q, sells at once below", () => {
    expect(MARGIN_SPLIT_MIN).toBe(10);
    expect(margin1(X)).toBe(40);
    expect(choose("margin-split")).toBe("split-3");
    expect(choose("margin-split", { R1: 100 })).toBe("split-3");
    expect(choose("margin-split", { R1: 99.99 })).toBe("all-at-once");
    expect(choose("margin-split", { qUi: null })).toBe("all-at-once");
  });

  it("quorum-guard is redundant with the liquidity gate: q ≤ 0.25·R_1 implies Q ≥ 2 (or no finite quorum)", () => {
    // seeded random non-increasing depth curves R_0 ≥ R_1 ≥ … ≥ R_n ≥ 0, every size that passes the gate
    let checked = 0;
    for (let i = 0; i < 5000; i++) {
      const n = 1 + Math.floor(coin("qg", `${i}|n`) * 12);
      const R = new Float64Array(n + 1);
      R[0] = 10 ** (coin("qg", `${i}|r0`) * 12 - 3);
      for (let k = 1; k <= n; k++) R[k] = R[k - 1] * coin("qg", `${i}|${k}`) ** 2;
      const R1 = R[1];
      const q = 0.25 * R1 * coin("qg", `${i}|q`);
      if (!(q > 0)) continue;
      const Q = quorumFromCurve(R, q);
      expect(Q === null || Q >= 2, `R ${Array.from(R)}, q ${q}: Q ${Q}`).toBe(true);
      checked++;
    }
    expect(checked).toBeGreaterThan(4900);
    // at the boundary itself (q = 0.25·R_1) R_1 is still 4q: no tolerance or rounding can make Q < 2
    expect(quorumFromCurve(new Float64Array([8, 4, 0]), 1)).toBe(2);
    // the guard only decides once the gate is looser than q ≤ R_1
    expect(quorumFromCurve(new Float64Array([8, 0.9, 0]), 1)).toBe(1);
  });
});
