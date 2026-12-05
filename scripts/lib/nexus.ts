/**
 * Nexus: for every attributed controller (an owner address), the share of a pool's depth within ε it removes by
 * withdrawing alone, M = 1 − E({i}) / E(∅), and the owners that matter in several pools. Shared by
 * scripts/reinforcement-study.ts (reports/nexus.{json,md}) and scripts/nexus-index.ts (reports/nexus-owners.json).
 */
import fs from "node:fs";
import type { BuiltMarket } from "../../src/model/build.js";
import { capacityWithout, depth, totalCapacity } from "../../src/engine/quorum.js";

/** shares below this are not recorded (the Nexus definition of "touches a pool") */
export const NEXUS_MIN_SHARE = 0.01;
export const r4 = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : Number(x.toPrecision(4)));

export interface NexusEntry { owner: string; programOwned: boolean; share: number; removedUsd: number; valueUsd: number }
export interface NexusPool { address: string; name: string; at: number; nexus: NexusEntry[] }

/** Every attributed controller's M at tolerance eps (shares ≥ NEXUS_MIN_SHARE), in controller order. */
export function poolNexus(b: BuiltMarket, eps: number, soldUsd: number, quoteUsd: number): NexusEntry[] {
  const tau = b.spotPrice * (1 - eps);
  const E0 = depth(totalCapacity(b.market), b.market.prices, tau);
  const out: NexusEntry[] = [];
  if (!(E0 > 0)) return out;
  b.market.controllers.forEach((ctl, i) => {
    const meta = b.controllers[i];
    if (!meta || meta.kind === "unattributed") return;
    const Ei = depth(capacityWithout(b.market, [i]), b.market.prices, tau);
    const share = 1 - Ei / E0;
    if (share < NEXUS_MIN_SHARE) return;
    out.push({ owner: ctl.id, programOwned: meta.programOwned, share: r4(share)!, removedUsd: r4((E0 - Ei) * soldUsd)!, valueUsd: r4(meta.quoteValue * quoteUsd)! });
  });
  return out;
}

export interface NexusOwner {
  owner: string; programOwned: boolean; poolsTouched: number; poolsAbove25: number; poolsAbove50: number; removedUsd: number | null;
  pools: Array<{ name: string; address: string; share: number; removedUsd: number; valueUsd: number }>;
}

/** Owners across pools, most pools ≥ 25 % first, then the most depth removed. */
export function nexusOwners(results: NexusPool[]): NexusOwner[] {
  const byOwner = new Map<string, { programOwned: boolean; pools: NexusOwner["pools"] }>();
  for (const r of results) for (const n of r.nexus) {
    const e = byOwner.get(n.owner) ?? { programOwned: n.programOwned, pools: [] };
    e.pools.push({ name: r.name, address: r.address, share: n.share, removedUsd: n.removedUsd, valueUsd: n.valueUsd });
    byOwner.set(n.owner, e);
  }
  return [...byOwner.entries()].map(([owner, e]) => ({
    owner, programOwned: e.programOwned,
    poolsTouched: e.pools.length,
    poolsAbove25: e.pools.filter((p) => p.share >= 0.25).length,
    poolsAbove50: e.pools.filter((p) => p.share >= 0.5).length,
    removedUsd: r4(e.pools.reduce((s, p) => s + p.removedUsd, 0)),
    pools: e.pools.sort((a, b) => b.share - a.share),
  })).sort((a, b) => b.poolsAbove25 - a.poolsAbove25 || b.removedUsd! - a.removedUsd!);
}

/** The summary counts reports/nexus.json carries. */
export function nexusSummary(results: NexusPool[], owners: NexusOwner[]) {
  const shared = owners.filter((o) => o.poolsTouched >= 2);
  const poolsDependingOnShared = new Set(shared.flatMap((o) => o.pools.filter((p) => p.share >= 0.25).map((p) => p.address)));
  return {
    pools: results.length, owners: owners.length, sharedOwners: shared.length,
    sharedOwnersAbove25In2Plus: shared.filter((o) => o.poolsAbove25 >= 2).length,
    poolsWithAShared25PctOwner: poolsDependingOnShared.size,
  };
}

/**
 * The full owner index: every owner with M ≥ 1 % in some pool, every such pool, and the pools read.
 * One owner per line, so a rerun's diff shows which owners changed.
 */
export function writeNexusIndex(file: string, head: { generatedAt: string; stamp: string; eps: number }, results: NexusPool[], owners: NexusOwner[]) {
  const meta = {
    ...head, minShare: NEXUS_MIN_SHARE, ...nexusSummary(results, owners),
    definition: "M = 1 − E({i}) / E(∅): the share of the pool's depth within eps that this owner address removes by withdrawing alone (address-level owners, unattributed liquidity fixed). Owners and pools below minShare are left out.",
    poolList: results.map((r) => ({ address: r.address, name: r.name, at: new Date(r.at).toISOString(), owners: r.nexus.length })),
  };
  const lines = [JSON.stringify(meta).slice(0, -1) + ',"index":['];
  owners.forEach((o, i) => lines.push(JSON.stringify(o) + (i < owners.length - 1 ? "," : "")));
  lines.push("]}");
  fs.writeFileSync(file, lines.join("\n") + "\n");
}
