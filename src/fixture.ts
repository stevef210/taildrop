/**
 * JSON encoding of a pool snapshot that keeps bigint, BN, PublicKey and Map round-trippable.
 * Used by the regression fixtures (scripts/capture-fixture.ts, tests/load-fixtures.ts) and by
 * Exit Certificates, which carry the decoded snapshot so the result can be rebuilt offline.
 */
import BN from "bn.js";
import { PublicKey } from "@solana/web3.js";
import type { PoolSnapshot } from "./data/meteora.js";

export function encode(v: any): any {
  if (typeof v === "bigint") return { $big: v.toString() };
  if (BN.isBN(v)) return { $bn: v.toString() };
  if (v instanceof PublicKey) return { $pk: v.toBase58() };
  if (v instanceof Map) return { $map: [...v.entries()].map(([k, x]) => [encode(k), encode(x)]) };
  if (Array.isArray(v)) return v.map(encode);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)]));
  return v;
}

export function decode(v: any): any {
  if (Array.isArray(v)) return v.map(decode);
  if (v && typeof v === "object") {
    if ("$big" in v) return BigInt(v.$big);
    if ("$bn" in v) return new BN(v.$bn);
    if ("$pk" in v) return new PublicKey(v.$pk);
    if ("$map" in v) return new Map(v.$map.map(([k, x]: any) => [decode(k), decode(x)]));
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decode(x)]));
  }
  return v;
}

/** The snapshot without the live SDK instance and raw bin-array accounts, plus the LbPair fee parameters. */
export function encodeSnapshot(snap: PoolSnapshot) {
  const { dlmm, binArrayAccounts, ...rest } = snap;
  const lbPair: any = (dlmm as any).lbPair;
  return { snapshot: encode(rest), lbPair: encode({ parameters: lbPair.parameters, vParameters: lbPair.vParameters }) };
}

/** Inverse of encodeSnapshot: enough of a PoolSnapshot for buildMarket (no SDK quotes). */
export function decodeSnapshot(j: { snapshot: any; lbPair: any }): PoolSnapshot {
  return { ...decode(j.snapshot), dlmm: { lbPair: decode(j.lbPair) }, binArrayAccounts: [] } as unknown as PoolSnapshot;
}

/**
 * The snapshot as sent to the server's worker thread: the decoded fields as they are (postMessage's
 * structured clone copies bigint and Map natively, much faster than encode() on the main thread),
 * plus the LbPair fee parameters encoded (they hold BN objects, which do not survive the clone).
 */
export type WireSnapshot = { snapshot: Omit<PoolSnapshot, "dlmm" | "binArrayAccounts">; lbPair: any };
export function toWire(snap: PoolSnapshot): WireSnapshot {
  const { dlmm, binArrayAccounts, ...rest } = snap;
  const lbPair: any = (dlmm as any).lbPair;
  return { snapshot: rest, lbPair: encode({ parameters: lbPair.parameters, vParameters: lbPair.vParameters }) };
}
export function fromWire(w: WireSnapshot): PoolSnapshot {
  return { ...w.snapshot, dlmm: { lbPair: decode(w.lbPair) }, binArrayAccounts: [] } as unknown as PoolSnapshot;
}
