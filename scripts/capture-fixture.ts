/**
 * Capture live pools as offline regression fixtures for tests/model.test.ts.
 *
 * Each fixture holds the decoded snapshot (bins, positions, limit orders, token info),
 * the LbPair fee parameters, the raw mint accounts (to re-derive Token-2022 terms),
 * the clock epoch, and — per sale direction — the Meteora SDK's own swapQuote output
 * at ten sizes plus the engine's worst-case depth curve at the time of capture.
 *
 *   npx tsx scripts/capture-fixture.ts <name>=<pool> [...]
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import BN from "bn.js";
import { PublicKey } from "@solana/web3.js";
import { createConnection } from "../src/data/rpc.js";
import { loadPoolSnapshot } from "../src/data/meteora.js";
import { buildMarket } from "../src/model/build.js";
import { dualCurve } from "../src/engine/quorum.js";
import { baselineChecks } from "../src/validate/sdk.js";

/** JSON encoding that keeps bigint, BN, PublicKey and Map round-trippable. */
export function encode(v: any): any {
  if (typeof v === "bigint") return { $big: v.toString() };
  if (BN.isBN(v)) return { $bn: v.toString() };
  if (v instanceof PublicKey) return { $pk: v.toBase58() };
  if (v instanceof Map) return { $map: [...v.entries()].map(([k, x]) => [encode(k), encode(x)]) };
  if (Array.isArray(v)) return v.map(encode);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)]));
  return v;
}

async function main() {
  const { conn } = createConnection(process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com");
  const dir = path.resolve("tests/fixtures");
  fs.mkdirSync(dir, { recursive: true });
  for (const arg of process.argv.slice(2)) {
    const [name, pool] = arg.split("=");
    const snap = await loadPoolSnapshot(conn, pool);
    const epoch = (await conn.getEpochInfo()).epoch;
    const mints: Record<string, { owner: string; data: string }> = {};
    for (const t of [snap.tokenX, snap.tokenY]) {
      const info = await conn.getAccountInfo(new PublicKey(t.mint));
      mints[t.mint] = { owner: info!.owner.toBase58(), data: Buffer.from(info!.data).toString("base64") };
    }
    const nowSec = Date.now() / 1000;
    const sides: any = {};
    for (const side of ["sellX", "sellY"] as const) {
      const b = buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec });
      const quotes = baselineChecks(snap, b).filter((c) => c.sdkOut !== null && c.relError !== null && !c.note);
      const R = dualCurve(b.market, b.spotPrice * 0.95).worstDepth;
      sides[side] = {
        spot: b.spotPrice, controllers: b.market.controllers.length, bins: b.bins.length,
        quotes: quotes.map((c) => ({ amountIn: c.amountIn, sdkOut: c.sdkOut, relErrorAtCapture: c.relError })),
        worstDepth5: Array.from(R.slice(0, 11)),
      };
      console.log(`${name} ${side}: ${quotes.length} SDK quotes, max rel err ${Math.max(0, ...quotes.map((c) => c.relError!)).toExponential(2)}, controllers ${b.market.controllers.length}`);
    }
    const { dlmm, binArrayAccounts, ...rest } = snap;
    const lbPair: any = (dlmm as any).lbPair;
    const fixture = {
      name, pool, capturedAt: new Date().toISOString(), nowSec, epoch,
      snapshot: encode(rest),
      lbPair: encode({ parameters: lbPair.parameters, vParameters: lbPair.vParameters }),
      mints, sides,
    };
    fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(fixture));
    console.log(`wrote tests/fixtures/${name}.json (${(fs.statSync(path.join(dir, `${name}.json`)).size / 1024).toFixed(0)} KB)`);
  }
}

if (process.argv[1]?.includes("capture-fixture")) main();
