/**
 * PositionV2 decoding (src/data/meteora.ts decodePosition): the fields a snapshot keeps, lastUpdatedAt included,
 * from an account built with the SDK's own coder. Offline: the program object is never asked to connect.
 */
import { describe, it, expect } from "vitest";
import BN from "bn.js";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { createProgram } from "@meteora-ag/dlmm";
import { decodePosition } from "../src/data/meteora.js";
import { decodeSnapshot, encodeSnapshot } from "../src/fixture.js";
import type { PoolSnapshot } from "../src/data/meteora.js";

const program: any = createProgram(new Connection("http://127.0.0.1:1"));

function positionAccount(fields: { owner: PublicKey; lowerBinId: number; upperBinId: number; shares: bigint[]; lastUpdatedAt: number; lockReleasePoint: bigint }) {
  const coder = program.coder.accounts;
  const size = coder.size("positionV2");
  const zero = Buffer.concat([Buffer.from(coder.accountDiscriminator("positionV2")), Buffer.alloc(size - 8)]);
  const state = coder.decode("positionV2", zero);
  state.owner = fields.owner;
  state.lbPair = Keypair.generate().publicKey;
  state.lowerBinId = fields.lowerBinId;
  state.upperBinId = fields.upperBinId;
  state.liquidityShares = state.liquidityShares.map((_: BN, i: number) => new BN((fields.shares[i] ?? 0n).toString()));
  state.lastUpdatedAt = new BN(fields.lastUpdatedAt);
  state.lockReleasePoint = new BN(fields.lockReleasePoint.toString());
  // coder.encode writes into a fixed 1,000-byte buffer, smaller than a PositionV2 account: use the layout directly
  const entry = coder.accountLayouts.get("positionV2");
  const layout = entry.layout ?? entry;
  const data = Buffer.from(zero);
  layout.encode(state, data, 8);
  return { data };
}

describe("decodePosition", () => {
  it("keeps lastUpdatedAt (unix seconds) with the other position fields", () => {
    const owner = Keypair.generate().publicKey, address = Keypair.generate().publicKey;
    const p = decodePosition(program, address, positionAccount({ owner, lowerBinId: -10, upperBinId: 59, shares: [5n, 0n, 7n], lastUpdatedAt: 1_796_405_971, lockReleasePoint: 123n }));
    expect(p.address).toBe(address.toBase58());
    expect(p.owner).toBe(owner.toBase58());
    expect(p.lowerBinId).toBe(-10);
    expect(p.upperBinId).toBe(59);
    expect(p.shares.slice(0, 3)).toEqual([5n, 0n, 7n]);
    expect(p.lockReleasePoint).toBe(123n);
    expect(p.lastUpdatedAt).toBe(1_796_405_971);
  });

  it("survives the snapshot JSON encoding, and older snapshots without it still decode", () => {
    const pos = { address: "a", owner: "o", operator: "o", feeOwner: "o", lockReleasePoint: 0n, lowerBinId: 0, upperBinId: 1, shares: [1n, 2n] };
    const snap = { pool: "p", positions: [{ ...pos, lastUpdatedAt: 1_796_405_971 }, pos], limitOrders: [], bins: new Map(), dlmm: { lbPair: { parameters: {}, vParameters: {} } }, binArrayAccounts: [] } as unknown as PoolSnapshot;
    const back = decodeSnapshot(JSON.parse(JSON.stringify(encodeSnapshot(snap))));
    expect(back.positions[0].lastUpdatedAt).toBe(1_796_405_971);
    expect(back.positions[1].lastUpdatedAt).toBeUndefined();
  });
});
