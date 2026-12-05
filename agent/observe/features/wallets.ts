/**
 * LP wallet footprints from the snapshot's positions (src/wallet-links.ts is not on main). Wallet addresses
 * are public; these features count behaviour, they do not identify anyone.
 *   lp.*        one read (snapshot), or two reads of the same pool (snapshot + prev-snapshot)
 *   cohort.*    every pool read in this cycle (cohort): available only once the whole cycle is read
 */
import type { PoolSnapshot } from "../../../src/data/meteora.js";
import { define, type FeatureCtx } from "./types.js";

const owners = (s: PoolSnapshot) => {
  const m = new Map<string, number>();
  for (const p of s.positions) m.set(p.owner, (m.get(p.owner) ?? 0) + 1);
  return m;
};
const ownersOf = (c: FeatureCtx, which: "snapshot" | "prevSnapshot") => c.memo(`owners:${which}`, () => owners(c[which]!));
const snapOnly = { inputs: ["snapshot" as const], latencyMs: 1_000, cost: "cheap" as const };
const pair = { inputs: ["snapshot" as const, "prev-snapshot" as const], latencyMs: 1_000, cost: "cheap" as const };

export const FEATURES = [
  define({ ...snapOnly, name: "lp.owners", version: 1, range: { min: 0, integer: true, nullable: false }, unit: "wallets", definition: "Distinct position owners in the pool.", compute: (c) => ownersOf(c, "snapshot").size }),
  define({ ...snapOnly, name: "lp.max_positions_per_owner", version: 1, range: { min: 0, integer: true, nullable: false }, unit: "positions", definition: "Most positions held by one owner.", compute: (c) => Math.max(0, ...ownersOf(c, "snapshot").values()) }),
  define({ ...snapOnly, name: "lp.multi_position_owners", version: 1, range: { min: 0, integer: true, nullable: false }, unit: "wallets", definition: "Owners holding more than one position.", compute: (c) => [...ownersOf(c, "snapshot").values()].filter((n) => n > 1).length }),
  define({
    ...snapOnly, name: "lp.operator_delegated_positions", version: 1, range: { min: 0, integer: true, nullable: false }, unit: "positions",
    definition: "Positions whose operator or fee owner differs from the owner (delegated management).",
    compute: (c) => c.snapshot!.positions.filter((p) => (p.operator !== p.owner && p.operator !== "11111111111111111111111111111111") || (p.feeOwner !== p.owner && p.feeOwner !== "11111111111111111111111111111111")).length,
  }),
  define({
    ...pair, name: "lp.new_owners", version: 1, range: { min: 0, integer: true, nullable: false }, unit: "wallets", definition: "Owners present now and absent at the previous read of this pool.",
    compute: (c) => { if (!c.prevSnapshot) return undefined; const a = ownersOf(c, "prevSnapshot"); return [...ownersOf(c, "snapshot").keys()].filter((o) => !a.has(o)).length; },
  }),
  define({
    ...pair, name: "lp.exited_owners", version: 1, range: { min: 0, integer: true, nullable: false }, unit: "wallets", definition: "Owners present at the previous read and absent now.",
    compute: (c) => { if (!c.prevSnapshot) return undefined; const b = ownersOf(c, "snapshot"); return [...ownersOf(c, "prevSnapshot").keys()].filter((o) => !b.has(o)).length; },
  }),
  define({
    ...pair, name: "lp.position_churn", version: 1, range: { min: 0, integer: true, nullable: false }, unit: "positions", definition: "Position accounts opened plus closed since the previous read.",
    compute: (c) => {
      if (!c.prevSnapshot) return undefined;
      const a = new Set(c.prevSnapshot.positions.map((p) => p.address)), b = new Set(c.snapshot!.positions.map((p) => p.address));
      return [...a].filter((x) => !b.has(x)).length + [...b].filter((x) => !a.has(x)).length;
    },
  }),
  define({
    inputs: ["snapshot", "cohort"], latencyMs: 1_000, cost: "cheap", name: "cohort.shared_owners", version: 1, range: { min: 0, integer: true, nullable: false }, unit: "wallets",
    definition: "Owners of this pool who also hold a position in another pool read in the same cycle.",
    compute: (c) => {
      if (!c.cohort) return undefined;
      const mine = ownersOf(c, "snapshot");
      const others = c.memo("cohort:owners", () => { const m = new Map<string, Set<string>>(); for (const x of c.cohort!) for (const p of x.snapshot.positions) { let s = m.get(p.owner); if (!s) m.set(p.owner, (s = new Set())); s.add(x.pool); } return m; });
      return [...mine.keys()].filter((o) => [...(others.get(o) ?? [])].some((pl) => pl !== c.pool)).length;
    },
  }),
];
