/**
 * cf-worst-k against the architecture session's golden file.
 * agent/sim/golden/worst-k-golden.json is a verbatim copy of agent/checks/golden/worst-k-golden.json at
 * claude/undertow-architecture-1e033d commit 2a83669 (read with git show, not merged).
 *
 * 1. modelBound (the continuous bound behind exitUnderWithdrawals) equals V_k(q) at the golden q, 1e-9 relative,
 *    unsellable (null) together, and picks the same worst coalitions.
 * 2. The integer fill after the worst k withdrawals sits at or below that bound, within the stated slack:
 *    at most 3 raw quote units per bin crossed; on limit-order pools (functionType 2) at most 5e-6 relative,
 *    because TailDrop's static model (src/model/build.ts) and the SDK treat limit-order bins differently there.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { decodeSnapshot } from "../../src/fixture.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import { exitUnderWithdrawals, modelBound, type Position } from "./index.js";

const golden = JSON.parse(fs.readFileSync("agent/sim/golden/worst-k-golden.json", "utf8"));
const load = (id: string): PoolSnapshot =>
  id.startsWith("examples/")
    ? decodeSnapshot(JSON.parse(fs.readFileSync(path.join(id, "certificate.json"), "utf8")).snapshot)
    : decodeSnapshot(JSON.parse(zlib.gunzipSync(fs.readFileSync(id)).toString("utf8")));
/** Same as agent/checks/snapshots.ts rel: relative difference with an absolute floor of scale·1e-6. */
const rel = (a: number, b: number, scale: number) => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), scale * 1e-6, 1e-300);
const snaps = new Map<string, PoolSnapshot>(golden.rows.map((r: any) => [r.id, load(r.id)]));

describe("cf-worst-k vs worst-k-golden.json", () => {
  it("covers the golden rules this test assumes", () => {
    expect(golden.format).toBe("undertow-golden-worst-k/1");
    expect(golden.rules.partition).toBe("address");
    expect(golden.rules.unknown).toBe("fixed");
    expect(golden.rows.length).toBe(14);
    for (const r of golden.rows) expect(r.side).toBe("sellX"); // long-tail side is X on every golden snapshot
  });

  it("the continuous bound equals V_k(q) within 1e-9 relative, nulls and witnesses together", () => {
    let cases = 0, nulls = 0, worst = 0;
    for (const r of golden.rows) {
      const snap = snaps.get(r.id)!;
      for (const p of r.proceeds) {
        const b = modelBound(snap, "X", p.q, golden.rules.kmax);
        expect(b.controllers).toBe(r.controllers);
        expect(b.V.length).toBe(p.V.length);
        for (let k = 0; k < p.V.length; k++) {
          cases++;
          if (p.V[k] == null) { expect(b.V[k]).toBeNull(); nulls++; continue; }
          expect(b.V[k]).not.toBeNull();
          const d = rel(b.V[k]!, p.V[k], p.V[0]);
          worst = Math.max(worst, d);
          expect(d).toBeLessThanOrEqual(golden.tolerance);
          expect([...b.witness[k]].sort()).toEqual([...p.witness[k]].sort());
        }
      }
    }
    expect(cases).toBe(411);
    expect(nulls).toBe(169);
    expect(worst).toBeLessThanOrEqual(1e-9);
  });

  it("the integer fill after the worst k withdrawals sits at or below the bound, within the stated slack", () => {
    let n = 0;
    for (const r of golden.rows) {
      const snap = snaps.get(r.id)!;
      const limitOrderPool = (snap.dlmm as any).lbPair.parameters.functionType === 2;
      const dX = snap.tokenX.decimals, dY = snap.tokenY.decimals;
      for (const p of r.proceeds) {
        const baseRaw = BigInt(Math.floor(p.q * 10 ** dX));
        const pos: Position = {
          pool: snap.pool, baseToken: "X", base: { mint: snap.tokenX.mint, decimals: dX }, quote: { mint: snap.tokenY.mint, decimals: dY },
          baseRaw, costQuoteRaw: 0n, entryNetwork: { baseFeeLamports: 0n, priorityFeeLamports: 0n, totalLamports: 0n, quoteUi: 0 }, openedAt: snap.fetchedAt,
        };
        for (const k of [0, 1, 2, 5, 10]) {
          const f = exitUnderWithdrawals(pos, snap, k);
          const w = f.withdrawal!;
          // the record's bound is the bound at the raw-rounded q
          expect(w.modelProceedsUi).toBe(modelBound(snap, "X", Number(baseRaw) / 10 ** dX, k).V[w.k]);
          if (w.modelProceedsUi == null) continue;
          n++;
          expect(f.status).toBe("filled");
          const bound = w.modelProceedsUi * 10 ** dY, fill = Number(f.amounts.outRaw);
          expect(fill).toBeLessThanOrEqual(bound + 1);
          if (limitOrderPool) expect((bound - fill) / bound).toBeLessThanOrEqual(5e-6);
          else expect(bound - fill).toBeLessThanOrEqual(3 * Math.max(1, f.bins.crossed));
        }
      }
    }
    expect(n).toBe(131);
  });
});
