/**
 * The Discoveries pages' rules without the DOM (web/src/discoveries-model.ts): a failed load is an error,
 * not an empty build, and the counterfactual table says only what each method computed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { conventionalVerdict, loadDiscoveries, methodCount, methodsCaption, methodsHeading, resetDiscoveries, survivesWrongly } from "../web/src/discoveries-model.js";
import type { Discovery } from "../src/discovery.js";

type Cf = NonNullable<Discovery["counterfactual"]>;
const baseline = (key: string): Cf["baselines"][number] => ({ key, name: key, how: "", depthUsd: 1_822, quorum: 8, fails: true, recoversExact: true } as Cf["baselines"][number]);
const cf = (o: { conv?: number | null; convFails?: boolean; exactFails?: boolean; baselines?: number; k?: number } = {}): Cf => ({
  k: o.k ?? 8,
  exact: { quorum: o.k ?? 8, depthUsd: 1_822, fails: o.exactFails ?? true },
  conventional: { method: "largest first", quorum: 19, kMax: 25, depthUsd: o.conv === undefined ? 4_060 : o.conv, fails: o.convFails ?? false },
  greedy: { quorum: 8, agrees: true, maxDepthGap: 0.0056 },
  baselines: Array.from({ length: o.baselines ?? 2 }, (_, i) => baseline(`b${i}`)),
  overstatement: 2.23,
  disagrees: true,
});

describe("loading the discoveries", () => {
  afterEach(() => { vi.unstubAllGlobals(); resetDiscoveries(); });
  it("a failed request is an error, never an empty list, and the next call retries", async () => {
    resetDiscoveries();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>502</html>", { status: 502 })));
    // an empty list would make a permanent link say "this recording is gone" and the index "no discoveries in this build"
    expect(await loadDiscoveries()).toBe("error");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ format: "x", items: [] }), { status: 200 })));
    expect(await loadDiscoveries()).toEqual([]);
  });
  it("is loaded once per page view when it succeeds", async () => {
    resetDiscoveries();
    const f = vi.fn(async () => new Response(JSON.stringify({ format: "x", items: [{ id: "a" }] }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    await loadDiscoveries();
    await loadDiscoveries();
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe("the counterfactual table", () => {
  it("calls the stress test's 'survives' wrong only when the exact worst case fails", () => {
    expect(conventionalVerdict(cf())).toBe("survives");
    expect(survivesWrongly(cf(), "survives")).toBe(true);
    expect(survivesWrongly(cf({ exactFails: false }), "survives")).toBe(false);
    expect(conventionalVerdict(cf({ convFails: true }))).toBe("fails");
  });
  it("gives the stress test no answer past its search limit, instead of 'survives (wrong)'", () => {
    // k beyond the removals it computed: no depth, and fails is false only because nothing was computed
    const c = cf({ conv: null, convFails: false });
    expect(conventionalVerdict(c)).toBe("not-reached");
    expect(survivesWrongly(c, conventionalVerdict(c))).toBe(false);
  });
  it("counts the methods it shows instead of assuming two baselines", () => {
    expect(methodCount(cf())).toBe(5);
    expect(methodsHeading(cf())).toBe("Counterfactual: the same budget, five ways to pick the wallets");
    expect(methodsHeading(cf({ baselines: 0 }))).toBe("Counterfactual: the same budget, three ways to pick the wallets");
    expect(methodsCaption(cf())).toBe("The largest-LP stress test, two price-aware rankings, greedy removal and the exact worst case after 8 withdrawals");
    expect(methodsCaption(cf({ baselines: 0, k: 1 }))).toBe("The largest-LP stress test, greedy removal and the exact worst case after 1 withdrawal");
  });
});
