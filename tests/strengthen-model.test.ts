/** The Strengthen tab's capacity-buffer comparison (web/src/strengthen-model.ts), on the recordings too. */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { bufferCase } from "../web/src/strengthen-model.js";

describe("bufferCase", () => {
  it("holds, needs, more, unreachable", () => {
    expect(bufferCase({ k: 3, status: "already-met", quote: 0 }, { k: 3, status: "already-met", quote: 0 })).toEqual({ kind: "holds" });
    expect(bufferCase({ k: 3, status: "already-met", quote: 0 }, { k: 3, status: "optimal", quote: 2 })).toEqual({ kind: "needs", quote: 2 });
    expect(bufferCase({ k: 4, status: "optimal", quote: 2 }, { k: 4, status: "optimal", quote: 3 })).toEqual({ kind: "more", quote: 3, ratio: 1.5 });
    expect(bufferCase({ k: 4, status: "optimal", quote: 2 }, { k: 4, status: "infeasible", quote: null })).toEqual({ kind: "unreachable" });
    expect(bufferCase({ k: 4, status: "optimal", quote: 2 }, undefined)).toEqual({ kind: "unknown" });
  });
  it("recorded KLED at k = Q: +5% on the sale costs far more than +5% (re-optimised, not scaled)", () => {
    const r = JSON.parse(readFileSync(new URL("../examples/kled-sol/architect.json", import.meta.url), "utf8"));
    const Q = r.quorum;
    const plain = r.targets.find((t: { k: number }) => t.k === Q), buf = r.buffered.targets.find((t: { k: number }) => t.k === Q);
    const c = bufferCase(plain, buf);
    expect(c.kind).toBe("more");
    if (c.kind === "more") expect(c.ratio).toBeGreaterThan(1.05);
  });
});

// While the page re-solves after a scenario change, the previous result stays on screen under the new key (busy): the
// tab must not fetch the cost curve, extra budgets or the buffer for it, or they are filed as the new result's.
describe("architectBase", async () => {
  const { architectBase } = await import("../web/src/strengthen-model.js");
  const r = { pool: "P" };
  it("none while busy, for another pool, or without a result", () => {
    expect(architectBase({ key: "k2", r, busy: true }, "P")).toBeNull();
    expect(architectBase({ key: "k2", r, busy: false }, "Q")).toBeNull();
    expect(architectBase({ key: "k2", r: null, busy: false }, "P")).toBeNull();
    expect(architectBase(null, "P")).toBeNull();
  });
  it("the settled result, filed under its own key", () => {
    expect(architectBase({ key: "k2", r, busy: false }, "P")).toEqual({ key: "k2", r });
  });
});

// "Recompute all tabs" is a form submit: an input the browser finds invalid blocks it without a word. With the old
// min 0.1 / step 0.5, 5 % (the default) and every whole percent were invalid.
describe("objective form inputs accept the values the page uses", async () => {
  const { EPS_INPUT, SIZE_INPUT, numberInputAccepts } = await import("../web/src/strengthen-model.js");
  it("the rule itself: min 0.1, step 0.5 refuses 5", () => {
    expect(numberInputAccepts(5, { min: 0.1, max: 99, step: 0.5 })).toBe(false);
    expect(numberInputAccepts(5.1, { min: 0.1, max: 99, step: 0.5 })).toBe(true);
  });
  it("ε: whole and fractional percents", () => {
    for (const v of [0.5, 1, 2, 2.5, 3, 4, 5, 7.25, 10, 30]) expect(numberInputAccepts(v, EPS_INPUT)).toBe(true);
    expect(numberInputAccepts(0.05, EPS_INPUT)).toBe(false);
    expect(numberInputAccepts(100, EPS_INPUT)).toBe(false);
  });
  it("sale size: whole and fractional dollars (a Quorum map pick can be fractional)", () => {
    for (const v of [1, 2000, 2500.5, 123456.78]) expect(numberInputAccepts(v, SIZE_INPUT)).toBe(true);
  });
});

// The Monitor form takes the same sale size and ε, so it uses the same attributes (not min 0.1 / step 0.5).
describe("Monitor form inputs", () => {
  it("use the shared size and ε attributes", () => {
    const src = readFileSync(new URL("../web/src/Monitor.tsx", import.meta.url), "utf8");
    expect(src).toContain("{...SIZE_INPUT} value={form.sizeUsd}");
    expect(src).toContain("{...EPS_INPUT} value={form.epsPct}");
    expect(src).not.toMatch(/step=\{0\.5\}/);
  });
});
