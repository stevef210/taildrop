/**
 * Golden match (Phase 2): the chain features stored by the engine equal the values in agent/checks/golden/features-golden.json
 * to 5e-8 relative (stored values keep 8 significant digits). The golden file is a copy of the one produced by
 * agent/checks/golden-features.ts on claude/undertow-architecture-1e033d (2a83669), which checks the engine curve against an
 * independent solver, brute force and the 4 example certificates. Values go through computeFeatures → persistFeatures →
 * the store, so the check covers rounding and storage, not only the computation.
 */
import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { decodeSnapshot } from "../../src/fixture.js";
import { loadSnapshotFile } from "../../src/history.js";
import { quorumFromCurve } from "../../src/engine/quorum.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import { Store } from "../store/db.js";
import { computeFeatures, persistFeatures } from "./engine.js";
import { loadFeatures, registerAll, type RegisteredFeature } from "./registry.js";

const ROOT = path.resolve(__dirname, "../..");
const GOLDEN = JSON.parse(fs.readFileSync(path.join(ROOT, "agent/checks/golden/features-golden.json"), "utf8"));
const TOL = GOLDEN.tolerances.storedFeatureVsGolden as number;
const EPS: number[] = GOLDEN.rules.eps;

const STATE: Record<string, string> = {
  "pool.spot": "spot", "pool.active_id": "activeId", "pool.active_fee": "activeFee", "pool.positions": "positions", "pool.limit_orders": "limitOrders",
  "pool.controllers": "controllers", "pool.hhi": "hhi", "pool.top1_share": "top1Share", "pool.top3_share": "top3Share", "pool.attributed_fraction": "attributedFraction",
};
const CURVE = ["eq.worst_depth", "eq.depth0", "eq.worst1", "eq.floor"];

function snapshotOf(id: string): PoolSnapshot {
  if (id.startsWith("examples/")) return decodeSnapshot(JSON.parse(fs.readFileSync(path.join(ROOT, id, "certificate.json"), "utf8")).snapshot);
  return loadSnapshotFile(path.join(ROOT, id));
}

/** relative difference with an absolute floor of scale·1e-6 (as the golden generator compares) */
const rel = (a: number, b: number, scale: number) => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), scale * 1e-6, 1e-300);

let defs: RegisteredFeature[];
beforeAll(async () => { defs = (await loadFeatures()).filter((d) => d.name in STATE || CURVE.includes(d.name)); });

describe("golden features", () => {
  test("golden file is the checked one", () => {
    expect(GOLDEN.format).toBe("undertow-golden-features/1");
    expect(GOLDEN.checks.failures).toEqual([]);
    expect(GOLDEN.rows.length).toBe(14);
  });

  for (const row of GOLDEN.rows as any[]) {
    test(`stored values match ${row.id}`, () => {
      const snap = snapshotOf(row.id);
      expect(snap.pool).toBe(row.pool);
      expect(snap.fetchedAt).toBe(row.fetchedAt);
      const store = new Store(":memory:", { commit: "golden" });
      registerAll(store, defs, { source: "golden-test" });
      const r = computeFeatures(defs, { pool: snap.pool, snapshot: { at: snap.fetchedAt, value: snap } }, { mode: "backfill" });
      expect(r.errors).toEqual([]);
      persistFeatures(store, snap.pool, r.values, { source: "golden-test" });
      const got = new Map(store.featuresAsOf(snap.pool, "9999-12-31T00:00:00.000Z").map((x: any) => [`${x.name}|${x.params_key}`, x]));
      const bad: string[] = [];
      const cmp = (key: string, want: number | null, scale: number) => {
        const v = got.get(key);
        if (!v) { bad.push(`${key}: not stored`); return; }
        if (want === null || v.value === null) { if (want !== v.value) bad.push(`${key}: ${v.value} vs golden ${want}`); return; }
        const d = rel(v.value, want, scale);
        if (d > TOL) bad.push(`${key}: ${v.value} vs golden ${want} (rel ${d.toExponential(2)})`);
      };
      for (const [name, field] of Object.entries(STATE)) cmp(`${name}|`, row.state[field], Math.abs(row.state[field] ?? 0));
      for (const eps of EPS) {
        const g = row.curves[String(eps)], pk = `eps=${eps}`, R0 = g.R[0];
        const vec = got.get(`eq.worst_depth|${pk}`)?.value as number[] | undefined;
        if (!vec) bad.push(`eq.worst_depth|${pk}: not stored`);
        else {
          if (vec.length !== g.R.length) bad.push(`eq.worst_depth|${pk}: ${vec.length} entries vs golden ${g.R.length}`);
          g.R.forEach((w: number, k: number) => { const d = rel(vec[k], w, R0); if (d > TOL) bad.push(`eq.worst_depth|${pk}[${k}]: ${vec[k]} vs ${w}`); });
        }
        cmp(`eq.depth0|${pk}`, g.R[0], R0);
        cmp(`eq.worst1|${pk}`, g.R[Math.min(1, g.R.length - 1)], R0);
        cmp(`eq.floor|${pk}`, g.floor, R0);
      }
      if (row.certificate) {
        // the certified quorum, from the stored (rounded, k ≤ 10) curve at the certified sale size
        const vec = got.get(`eq.worst_depth|eps=${row.certificate.eps}`)!.value as number[];
        expect(quorumFromCurve(Float64Array.from(vec), row.certificate.saleSize)).toBe(row.certificate.quorum);
      }
      expect(bad).toEqual([]);
    });
  }
});
