/** Captured live pools (tests/fixtures, from scripts/capture-fixture.ts), decoded for offline use. */
import fs from "node:fs";
import path from "node:path";
import BN from "bn.js";
import { PublicKey } from "@solana/web3.js";
import type { PoolSnapshot } from "../src/data/meteora.js";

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

const dir = path.resolve(__dirname, "fixtures");
export const fixtures = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => {
  const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
  const lbPair = decode(j.lbPair);
  const snap = { ...decode(j.snapshot), dlmm: { lbPair }, binArrayAccounts: [] } as unknown as PoolSnapshot;
  return { ...j, snap } as any;
});
