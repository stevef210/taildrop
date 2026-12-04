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
