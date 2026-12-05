/** Committed snapshots and shared helpers for the agent/checks scripts. Read-only; no network. */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { decodeSnapshot } from "../../src/fixture.js";
import { buildMarket, type Side } from "../../src/model/build.js";
import { MAJOR_MINTS } from "../../src/data/coingecko.js";
import type { Market } from "../../src/engine/quorum.js";
import type { PlainMarket } from "../../src/verify/independent.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";

/** Same rule as agent/observe/features/types.ts longTailSide. */
export function longTailSide(snap: PoolSnapshot): Side {
  const xMajor = MAJOR_MINTS.has(snap.tokenX.mint), yMajor = MAJOR_MINTS.has(snap.tokenY.mint);
  return xMajor && !yMajor ? "sellY" : "sellX";
}

/** The feature rules: long-tail side, one controller per owner address, unknown liquidity fixed, fees at read time. */
export function buildForFeatures(snap: PoolSnapshot) {
  const side = longTailSide(snap);
  return { side, built: buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec: Date.parse(snap.fetchedAt) / 1000 }) };
}

/** Engine Market → the independent verifier's plain form (as src/certificate.ts does). */
export const plain = (m: Market): PlainMarket => ({
  prices: Array.from(m.prices), fixed: Array.from(m.fixed),
  controllers: m.controllers.map((c) => ({ id: c.id, bins: Array.from(c.alloc.bins), caps: Array.from(c.alloc.caps) })),
});

/** Relative difference with an absolute floor of scale·1e-6, so values near 0 compare sensibly. */
export const rel = (a: number, b: number, scale: number) => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), scale * 1e-6, 1e-300);

export interface Source { id: string; kind: "certificate" | "baseline"; snap: PoolSnapshot; cert?: any }

/** The 4 example certificates (examples/*\/certificate.json) and the committed baselines (baselines/<pool>/*.json.gz). */
export function sources(): Source[] {
  const out: Source[] = [];
  for (const d of fs.readdirSync("examples").sort()) {
    const f = path.join("examples", d, "certificate.json");
    if (!fs.existsSync(f)) continue;
    const cert = JSON.parse(fs.readFileSync(f, "utf8"));
    out.push({ id: `examples/${d}`, kind: "certificate", snap: decodeSnapshot(cert.snapshot), cert });
  }
  for (const pool of fs.readdirSync("baselines").sort()) {
    for (const f of fs.readdirSync(path.join("baselines", pool)).sort()) {
      if (!f.endsWith(".json.gz")) continue;
      const file = path.join("baselines", pool, f);
      out.push({ id: file.replace(/\\/g, "/"), kind: "baseline", snap: decodeSnapshot(JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8"))) });
    }
  }
  return out;
}
