/**
 * The pool page's structure without the DOM (web/src/pool-page-model.ts): older tab links still open
 * what they used to show, the verdict reads in plain words, discovery links land on the recorded pool
 * page, and the ranking matches the homepage's order for the same collector cycle.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { POOL_TABS, discoveryLanding, panelRank, poolDiscoveries, resolvePoolTab, verdictSentence } from "../web/src/pool-page-model.js";
import { fromPanel, rankRows } from "../web/src/scan-model.js";
import type { PanelLatest } from "../web/src/api.js";
import type { Discovery } from "../src/discovery.js";

describe("tabs", () => {
  it("has six tabs and keeps the retired ones' links working", () => {
    expect(POOL_TABS.map(([id]) => id)).toEqual(["overview", "strengthen", "verification", "holders", "changes", "market"]);
    expect(resolvePoolTab("sensitivity")).toEqual({ tab: "overview", focus: "sensitivity" });
    expect(resolvePoolTab("anatomy")).toEqual({ tab: "holders", focus: "anatomy" });
    for (const [id] of POOL_TABS) expect(resolvePoolTab(id)).toEqual({ tab: id, focus: null });
    expect(resolvePoolTab(null)).toEqual({ tab: "overview", focus: null });
    expect(resolvePoolTab("nonsense")).toEqual({ tab: "overview", focus: null });
  });
});

describe("the verdict", () => {
  it("says what the count means without the term", () => {
    expect(verdictSentence(0)).toMatch(/can't take the sale/);
    expect(verdictSentence(null)).toBe("No liquidity provider leaving can stop this sale.");
    expect(verdictSentence(1)).toBe("One liquidity provider leaving would stop this sale.");
    expect(verdictSentence(3)).toBe("Three liquidity providers leaving together would stop this sale.");
    expect(verdictSentence(8)).toBe("This sale survives any 7 liquidity providers leaving. Eight together would stop it.");
    expect(verdictSentence(12)).toBe("This sale survives any 11 liquidity providers leaving. 12 together would stop it.");
    for (const q of [0, 1, 2, 5, 12, null]) expect(verdictSentence(q)).not.toMatch(/quorum|coalition/i);
  });
});

describe("discoveries on the pool page", () => {
  const d = (pool: string, id: string) => ({ pool, id, links: { snapshot: `#/pool/${pool}?recorded=1` } }) as unknown as Discovery;
  it("lands on the recorded pool page with the discovery open", () => {
    const x = d("Diy8", "kled-Diy8bJcV/477460877/c007c8bc/opposite-answer/c39a0510");
    expect(discoveryLanding(x)).toBe("#/pool/Diy8?recorded=1&dx=kled-Diy8bJcV%2F477460877%2Fc007c8bc%2Fopposite-answer%2Fc39a0510");
    expect(discoveryLanding(x, true)).toMatch(/&dxv=latest$/);
    expect(new URLSearchParams(discoveryLanding(x).split("?")[1]).get("dx")).toBe(x.id);
  });
  it("picks one pool's discoveries, in the server's order", () => {
    const list = [d("A", "1"), d("B", "2"), d("A", "3")];
    expect(poolDiscoveries(list, "A").map((x) => x.id)).toEqual(["1", "3"]);
    expect(poolDiscoveries(list, "C")).toEqual([]);
  });
});

describe("rank among the collector cycle", () => {
  const panel = JSON.parse(fs.readFileSync("reports/panel-latest.json", "utf8")) as PanelLatest;
  const rows = panel.pools.map(fromPanel);
  it("matches the homepage's order for every pool that can take the sale", () => {
    const exposed = rankRows(rows, "exposed");
    expect(exposed.length).toBeGreaterThan(10);
    for (const [i, r] of exposed.slice(0, 25).entries()) {
      const x = panelRank(panel, r.pool);
      expect(x.exposed).toEqual({ rank: i + 1, of: exposed.length });
      // fewer withdrawals: strictly smaller Q, excluding pools that can't take the sale at all
      const q = r.q === null ? Infinity : (r.q as number);
      expect(x.fewer).toBe(rows.filter((o) => (typeof o.q === "number" || o.q === null) && o.q !== 0 && (o.q === null ? Infinity : o.q) < q).length);
      expect(x.sameSegment).toBeGreaterThanOrEqual(1);
    }
  });
  it("a pool outside the cycle has no row and no rank", () => {
    const x = panelRank(panel, "not-a-pool");
    expect(x.row).toBeNull();
    expect(x.exposed).toBeNull();
    expect(x.stress).toBeNull();
    expect(x.total).toBe(panel.pools.length);
  });
  it("a pool that can't take the sale is not ranked", () => {
    const zero = rows.find((r) => r.q === 0);
    if (!zero) return;
    expect(panelRank(panel, zero.pool).exposed).toBeNull();
  });
});
