/**
 * Main-thread work on the server is broken into pieces so the 0.1-CPU host keeps answering its
 * health check: the snapshot loader reads getProgramAccounts raw and pauses between accounts, and
 * verification's bin-array copies run in steps. The pieces must give the same results as before.
 */
import { describe, it, expect } from "vitest";
import BN from "bn.js";
import { PublicKey } from "@solana/web3.js";
import { gpaWithContext, type PoolSnapshot } from "../src/data/meteora.js";
import { withdrawFromBinArrays, withdrawFromBinArraysSteps } from "../src/validate/sdk.js";
import { pauser } from "../src/pause.js";

const PROGRAM = new PublicKey("LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo");
const fakeConn = (reply: any, seen: any[] = []) => ({ _rpcRequest: async (method: string, args: any[]) => { seen.push({ method, args }); return reply; } }) as any;

describe("raw getProgramAccounts", () => {
  const key = new PublicKey("zxTpi4BtaWX3mgdAPoezkMD1hxx8CdeCfrqXMWvSCLX");
  const bytes = Buffer.from([1, 2, 3, 250, 0, 7]);

  it("decodes base64 accounts and the context slot, and sends the filters as given", async () => {
    const seen: any[] = [];
    const filters = [{ memcmp: { offset: 8, bytes: key.toBase58() } }];
    const conn = fakeConn({ result: { context: { slot: 4242 }, value: [{ pubkey: key.toBase58(), account: { data: [bytes.toString("base64"), "base64"] } }] } }, seen);
    const r = await gpaWithContext(conn, PROGRAM, filters, () => {});
    expect(r.slot).toBe(4242);
    expect(r.accounts).toHaveLength(1);
    expect(r.accounts[0].pubkey.equals(key)).toBe(true);
    expect(Buffer.compare(r.accounts[0].account.data, bytes)).toBe(0);
    expect(seen[0].method).toBe("getProgramAccounts");
    expect(seen[0].args).toEqual([PROGRAM.toBase58(), { encoding: "base64", commitment: "confirmed", withContext: true, filters }]);
  });

  it("throws on an RPC error or a malformed response instead of returning a partial read", async () => {
    await expect(gpaWithContext(fakeConn({ error: { code: -32010, message: "excluded from secondary indexes" } }), PROGRAM, [], () => {})).rejects.toThrow(/excluded/);
    await expect(gpaWithContext(fakeConn({ result: { value: [] } }), PROGRAM, [], () => {})).rejects.toThrow(/unexpected/);
    await expect(gpaWithContext(fakeConn({ result: { context: { slot: 1 }, value: [{ pubkey: key.toBase58(), account: { data: ["{}", "jsonParsed"] } }] } }), PROGRAM, [], () => {})).rejects.toThrow(/unexpected account/);
  });
});

describe("pauser", () => {
  it("hands the event loop back once a slice has passed, and not before", async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    const pause = pauser(10);
    expect(pause()).toBeUndefined(); // a slice has not passed yet
    for (let i = 0; i < 20; i++) { const t = performance.now(); while (performance.now() - t < 5); await pause(); }
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(3);
  });
});

describe("withdrawFromBinArrays in steps", () => {
  // two bin arrays (ids 0–69 and 70–139); positions of two owners over bins 68–72
  const bin = (x: number, y: number, s: number) => ({ amountX: new BN(x), amountY: new BN(y), liquiditySupply: new BN(s), openOrderAmount: new BN(0), processedOrderRemainingAmount: new BN(0) });
  const arrays = [0, 1].map((index) => ({ publicKey: PROGRAM, account: { index: new BN(index), bins: Array.from({ length: 70 }, (_, i) => bin(1000 + i, 2000 + i, 300)) } }));
  const pos = (owner: string, lowerBinId: number, shares: bigint[], lock = 0n) => ({ address: owner + lowerBinId, owner, operator: owner, feeOwner: owner, lockReleasePoint: lock, lowerBinId, upperBinId: lowerBinId + shares.length - 1, shares });
  const positions = [
    ...Array.from({ length: 200 }, (_, i) => pos(`other${i}`, 60, [0n, 1n])),
    pos("A", 68, [100n, 100n, 100n, 100n, 100n]),
    pos("B", 69, [50n, 50n]),
    pos("A", 70, [10n], 999n), // locked: stays
  ];
  const snap = { binArrayAccounts: arrays, positions, limitOrders: [], currentPoint: 5n } as unknown as PoolSnapshot;
  const plain = (a: any[]) => a.map((ba) => ba.account.bins.map((b: any) => [b.amountX.toString(), b.amountY.toString(), b.liquiditySupply.toString()]));

  it("gives the same arrays as the one-shot copy, leaves the snapshot untouched, and pauses along the way", () => {
    const before = plain(arrays);
    const g = withdrawFromBinArraysSteps(snap, new Set(["A"]));
    let pauses = 0, r = g.next();
    while (!r.done) { pauses++; r = g.next(); }
    expect(pauses).toBeGreaterThanOrEqual(2 + 3); // one per bin array, one per 64 positions
    expect(plain(r.value)).toEqual(plain(withdrawFromBinArrays(snap, new Set(["A"]))));
    expect(plain(arrays)).toEqual(before);
    // bin 70 lost A's unlocked share (100 of 300) but not the locked position's 10
    expect(r.value[1].account.bins[0].liquiditySupply.toString()).toBe("200");
    expect(r.value[1].account.bins[0].amountX.toString()).toBe(String(1000 - Math.floor(100 * 1000 / 300)));
  });
});
