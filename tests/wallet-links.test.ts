import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { accountKind, firstSeen, footprint, otherPools, presence, loadNexus, type HoldingsSnapshot } from "../src/wallet-links.js";
import { linkWallets } from "../src/wallet-pick.js";

const pos = (address: string, owner: string, lowerBinId: number, shares: number[]) => ({ address, owner, lowerBinId, shares: shares.map(BigInt) });
const snap = (positions: HoldingsSnapshot["positions"], limitOrders: HoldingsSnapshot["limitOrders"] = []): HoldingsSnapshot => ({ positions, limitOrders });

describe("footprint", () => {
  it("counts positions with shares, limit orders, and the bin range they cover", () => {
    const s = snap([pos("P1", "W", 10, [0, 5, 5]), pos("P2", "W", 20, [0, 0]), pos("P3", "X", 0, [1])], [{ address: "L1", owner: "W", bins: [{ binId: 30, amount: 7n }] }]);
    const f = footprint(s, "W");
    expect(f).toMatchObject({ positions: 1, limitOrders: 1, bins: [11, 30] });
    expect(footprint(s, "Z")).toMatchObject({ positions: 0, limitOrders: 0, bins: null });
  });
});

describe("presence", () => {
  const A = snap([pos("P1", "W", 10, [5])]);
  const B = snap([pos("P1", "W", 10, [6])]);
  const C = snap([pos("P1", "X", 10, [6])]);
  it("marks arrival and changed positions across reads, oldest first", () => {
    const here = presence([
      { at: "2026-12-03T00:00:00Z", source: "baseline", slot: 1, snap: C },
      { at: "2026-12-03T06:00:00Z", source: "history", slot: 2, snap: A },
      { at: "2026-12-03T12:00:00Z", source: "history", slot: 3, snap: A },
      { at: "2026-12-04T00:00:00Z", source: "current", slot: 4, snap: B },
    ], "W");
    expect(here.map((r) => r.present)).toEqual([false, true, true, true]);
    expect(here.map((r) => r.changed)).toEqual([null, true, false, true]);
    expect(firstSeen(here)).toBe("2026-12-03T06:00:00Z");
  });
  it("takes a recording's presence from its holder set, with no positions", () => {
    const here = presence([{ at: "t", source: "recording", slot: null, holders: new Set(["W"]) }], "W");
    expect(here[0]).toMatchObject({ present: true, positions: null, changed: null });
  });
});

describe("otherPools", () => {
  it("groups by pool, leaves out this pool, most accounts first, with names when known", () => {
    const out = otherPools([
      { pool: "HERE", kind: "position" }, { pool: "B", kind: "position" }, { pool: "A", kind: "position" },
      { pool: "A", kind: "limit-order" }, { pool: "A", kind: "position" },
    ], "HERE", new Map([["A", "KLED / SOL"]]));
    expect(out).toEqual([{ pool: "A", name: "KLED / SOL", positions: 2, limitOrders: 1 }, { pool: "B", name: null, positions: 1, limitOrders: 0 }]);
  });
});

describe("accountKind", () => {
  it("tells an on-curve system account from an off-curve or program-owned one, and says when there is none", () => {
    expect(accountKind("11111111111111111111111111111111")?.kind).toBe("wallet");
    expect(accountKind("LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo")?.kind).toBe("program");
    expect(accountKind(null)?.kind).toBe("none");
    expect(accountKind(undefined)).toBeNull();
    // an off-curve address (no private key) is kind "program" even when the system program owns its account;
    // that does not say which program, if any, can authorize a withdrawal
    expect(accountKind("11111111111111111111111111111111", false)?.kind).toBe("program");
    expect(accountKind("11111111111111111111111111111111", true)?.kind).toBe("wallet");
  });
});

describe("linkWallets", () => {
  const an = (Q: number | null, common: string[] | null, parts: Array<[string, number]>) => ({
    quorum: { Q }, census: { levels: [{ k: Q ?? 0, common: common?.map((id) => ({ id })) ?? null, participants: parts.map(([id, share]) => ({ id, share })) }] },
  });
  it("links the wallets in every failing coalition at Q", () => {
    expect(linkWallets(an(8, ["a", "b"], [["a", 1], ["b", 1], ["c", 0.4]]))).toEqual(["a", "b"]);
  });
  it("falls back to the wallets in the most failing coalitions, at most five", () => {
    expect(linkWallets(an(1, [], [["a", 0.1], ["b", 0.5], ["c", 0.3], ["d", 0.2], ["e", 0.2], ["f", 0.05]]))).toEqual(["b", "c", "d", "e", "a"]);
  });
  it("links none when the sale never fails or already fails", () => {
    expect(linkWallets(an(null, null, []))).toEqual([]);
    expect(linkWallets({ quorum: { Q: 0 }, census: null })).toEqual([]);
  });
});

describe("recorded wallet links", () => {
  it("KLED/SOL's recording links the five wallets every failing 8-coalition needs, and the Nexus study lists 8ryc…", () => {
    const w = JSON.parse(fs.readFileSync("examples/kled-sol/wallets.json", "utf8"));
    expect(w.format).toBe("taildrop-wallet-links/1");
    expect(w.wallets.map((x: { id: string }) => x.id.slice(0, 4)).sort()).toEqual(["7uXE", "8ryc", "ACNs", "BBgb", "gh7g"]);
    const e = w.wallets.find((x: { id: string }) => x.id.startsWith("8ryc"));
    expect(e.nexus.poolsTouched).toBe(loadNexus().byOwner.get(e.id)!.poolsTouched);
    for (const x of w.wallets) expect(x.here.at(-1)).toMatchObject({ source: "recording", present: true });
  });
});
