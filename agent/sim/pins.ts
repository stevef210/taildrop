/**
 * A fixed set of seller decisions on committed snapshots whose branch fill hashes are pinned in
 * agent/sim/golden/fills.json under SIM_VERSION. If a hash moves while SIM_VERSION is unchanged, a fill moved
 * without a version bump (spec §8.2). Re-pin with `npx tsx agent/sim/pin-fills.ts`.
 */
import fs from "node:fs";
import zlib from "node:zlib";
import { decodeSnapshot } from "../../src/fixture.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import { MAJOR_MINTS } from "../../src/data/coingecko.js";
import { branches, type BranchSet } from "./branches.js";
import { totalCapacity } from "../../src/engine/quorum.js";
import { buildMarket } from "../../src/model/build.js";

export const PIN_FILE = "agent/sim/golden/fills.json";

export const loadFile = (f: string): PoolSnapshot =>
  f.endsWith("certificate.json") ? decodeSnapshot(JSON.parse(fs.readFileSync(f, "utf8")).snapshot) : decodeSnapshot(JSON.parse(zlib.gunzipSync(fs.readFileSync(f)).toString("utf8")));

/** The long-tail side (observe's longTailSide rule): sell X unless X is a major and Y is not. */
export const longTailBase = (s: PoolSnapshot): "X" | "Y" => (MAJOR_MINTS.has(s.tokenX.mint) && !MAJOR_MINTS.has(s.tokenY.mint) ? "Y" : "X");

/** Raw amount that is `frac` of the side's sellable capacity on the continuous model. */
export function sizeAt(s: PoolSnapshot, base: "X" | "Y", frac: number): bigint {
  const b = buildMarket(s, { side: base === "X" ? "sellX" : "sellY", partition: "address", unknown: "fixed", nowSec: Date.parse(s.fetchedAt) / 1000 });
  const cap = totalCapacity(b.market).reduce((a, x) => a + x, 0);
  const dec = base === "X" ? s.tokenX.decimals : s.tokenY.decimals;
  return BigInt(Math.max(1, Math.floor(cap * frac * 10 ** dec)));
}

export interface PinCase { id: string; files: string[]; frac: number; exitRule: string }

export function pinCases(): PinCase[] {
  const diy = "baselines/Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv";
  const pair = fs.readdirSync(diy).filter((f) => f.endsWith(".json.gz")).sort().map((f) => `${diy}/${f}`);
  const out: PinCase[] = [];
  for (const frac of [0.01, 0.25, 0.9]) out.push({ id: `diy8bj-pair-${frac}`, files: pair, frac, exitRule: "all-at-once" });
  for (const d of fs.readdirSync("examples").sort()) {
    const f = `examples/${d}/certificate.json`;
    if (fs.existsSync(f)) out.push({ id: `examples/${d}`, files: [f], frac: 0.1, exitRule: "all-at-once" });
  }
  return out;
}

export function runPin(c: PinCase): BranchSet {
  const snaps = c.files.map(loadFile);
  const base = longTailBase(snaps[0]);
  return branches(snaps[0], snaps.slice(1), { baseToken: base, amountIn: sizeAt(snaps[0], base, c.frac), exitRule: c.exitRule }, { network: { priorityMicroLamportsPerCu: 10_000 } });
}

export const pinsOf = (set: BranchSet) => Object.fromEntries(set.branches.map((b) => [`${b.kind}${b.variant ? ":" + b.variant : ""}`, b.fillHashes]));
