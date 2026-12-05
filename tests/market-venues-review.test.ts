/**
 * Market & venues review (Dec 5): the settlement mints the route study and the pool page use, which
 * venues count as Meteora DLMM pools, and how the CoinGecko client decides its tier when the key check
 * is rate limited.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { SETTLEMENT } from "../src/route.js";
import { SETTLEMENT_MINTS } from "../web/src/api.js";
import { CoinGecko, MAJOR_MINTS } from "../src/data/coingecko.js";
import { correctRecordedVenues, dlmmFromTokenVenue, markVenues } from "../src/venues.js";

const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

describe("settlement assets", () => {
  it("names the real SOL, USDC and USDT mints, the same on the server and the page", () => {
    // the USDT entry was a mistyped mint, so USDT-quoted pools got a "route to settlement" through USDT's own markets
    expect(SETTLEMENT).toEqual({
      So11111111111111111111111111111111111111112: "SOL",
      EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
      [USDT]: "USDT",
    });
    expect(SETTLEMENT_MINTS).toEqual(SETTLEMENT);
    // the majors list (written independently) agrees on all three
    for (const m of Object.keys(SETTLEMENT)) expect(MAJOR_MINTS.has(m)).toBe(true);
  });
});

describe("which venues are Meteora DLMM pools", () => {
  const rec = (d: string, f: string) => JSON.parse(fs.readFileSync(`examples/${d}/${f}.json`, "utf8"));

  it("does not take CoinGecko's \"meteora\" label for DLMM: KLED's largest Meteora pool is not one", () => {
    const venues = rec("kled-sol", "venues"), token = rec("kled-sol", "token");
    const raw = new Map(venues.pools.map((p: any) => [p.address, p.supported]));
    const fixed = correctRecordedVenues(venues, token);
    const by = new Map(fixed.pools.map((p) => [p.address, p]));
    const largest = fixed.pools.find((p) => p.address === "4SBYWY5UuxybWuj8FwHdFXUN6mbtACrqbJwiZ9mXworP")!;
    expect(raw.get(largest.address)).toBe(true); // as recorded, from the label
    expect(largest.dex).toBe("meteora");
    expect(largest.supported).toBe(false);
    expect(largest.supportedBy).toBe("program");
    expect(by.get("Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv")!.supported).toBe(true);
    // the share the page reports as modeled exactly falls accordingly
    const share = (ps: Array<{ supported?: boolean; reserveUsd: number | null }>) => ps.filter((p) => p.supported).reduce((s, p) => s + (p.reserveUsd ?? 0), 0) / fixed.totalReserveUsd;
    expect(share(fixed.pools)).toBeLessThan(share(venues.pools) - 0.3);
  });

  it("keeps every recording's DLMM pools that the token view read or skipped", () => {
    for (const d of fs.readdirSync("examples").filter((x) => fs.existsSync(`examples/${x}/venues.json`))) {
      const token = rec(d, "token");
      const fixed = correctRecordedVenues(rec(d, "venues"), token);
      for (const v of token.venues) {
        const p = fixed.pools.find((x) => x.address === v.pool);
        if (!p) continue;
        if (v.model === "dlmm-exact" || /^DLMM pool beyond/.test(v.note ?? "")) expect(p.supported).toBe(true);
        if (v.model === "cpmm-approx") expect(p.supported).toBe(false);
      }
      // the recorded pool itself is always a DLMM pool
      const m = rec(d, "manifest");
      expect(fixed.pools.find((x) => x.address === m.pool)?.supported ?? true).toBe(true);
    }
  });

  it("falls back to the dex label only when the owner program is not known, and says so", () => {
    const pools = [
      { address: "A", dex: "meteora", reserveUsd: 300 }, { address: "B", dex: "meteora", reserveUsd: 100 }, { address: "C", dex: "orca", reserveUsd: 600 },
    ] as any;
    const r = markVenues(pools, (a) => (a === "A" ? false : undefined));
    expect(r.pools.map((p) => [p.address, p.supported, p.supportedBy])).toEqual([["A", false, "program"], ["B", true, "dex-label"], ["C", false, "dex-label"]]);
    expect(r.totalReserveUsd).toBe(1000);
    expect(r.pools[0].reserveShare).toBeCloseTo(0.3, 12);
  });

  it("reads the token view's record: explicit field first, then model and note", () => {
    expect(dlmmFromTokenVenue({ model: "excluded", note: "x", dlmm: true })).toBe(true);
    expect(dlmmFromTokenVenue({ model: "dlmm-exact" })).toBe(true);
    expect(dlmmFromTokenVenue({ model: "excluded", note: "DLMM pool beyond the 5 largest read" })).toBe(true);
    expect(dlmmFromTokenVenue({ model: "excluded", note: "snapshot failed: timeout" })).toBe(true);
    expect(dlmmFromTokenVenue({ model: "cpmm-approx" })).toBe(false);
    expect(dlmmFromTokenVenue({ model: "excluded", note: "balance ratio implies a price 7.1% from the market" })).toBe(false);
    expect(dlmmFromTokenVenue({ model: "excluded", note: "no quote USD price" })).toBeUndefined();
    expect(dlmmFromTokenVenue({ model: "excluded", note: "launchpad bonding curve" })).toBeUndefined();
  });
});

describe("CoinGecko tier check", () => {
  afterEach(() => vi.unstubAllGlobals());
  const ok = () => new Response(JSON.stringify({ data: [] }), { status: 200 });

  it("does not settle on the keyless API when the key check is only rate limited", async () => {
    let demoCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.startsWith("https://pro-api.coingecko.com")) return new Response("{\"error\":\"demo key\"}", { status: 400 });
      return ++demoCalls === 1 ? new Response("{}", { status: 429 }) : ok();
    }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const cg = new CoinGecko("demo-key");
      expect(await cg.getTier()).toBe("public"); // for now
      expect(await cg.getTier()).toBe("public"); // no new probe within the minute
      expect(demoCalls).toBe(1);
      (cg as any).probeAgainAt = 0; // a minute later
      expect(await cg.getTier()).toBe("demo");
      expect(demoCalls).toBe(2);
      // pro answered with a definite refusal, so it was not asked again
      expect((fetch as any).mock.calls.filter(([u]: [string]) => u.startsWith("https://pro-api")).length).toBe(1);
    } finally { warn.mockRestore(); }
  });

  it("settles on the keyless API when both endpoints refuse the key", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const cg = new CoinGecko("bad-key");
      expect(await cg.getTier()).toBe("public");
      expect(await cg.getTier()).toBe("public");
      expect((fetch as any).mock.calls.length).toBe(2);
    } finally { warn.mockRestore(); }
  });
});
