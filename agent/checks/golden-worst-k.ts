/**
 * Phase 3 golden values for the cf-worst-k branch: the stress test of a paper trade after the worst k LP withdrawals.
 *
 * On every committed snapshot (4 certificates, 10 baselines of 9 pools), with the feature rules (agent/checks/snapshots.ts):
 *   W1  depth: removing dualCurve's own witness coalition for k leaves exactly R_k. The residual depth is recomputed
 *       with the independent verifier's fillDepth (src/verify/independent.ts). ε ∈ {2, 5, 10 %}, k = 1..10, 1e-9 relative.
 *   W2  depth: the envelope's coalition (src/engine/envelope.ts worstCoalitionForDepth) leaves R_k too.
 *   W3  proceeds: for sale sizes q = 5 %, 25 %, 50 % of the pool's sellable capacity, the envelope's worst proceeds
 *       V_k(q) equals the independent fillProceeds on the market without its witness coalition. Both are null
 *       (sale cannot fill) together. V_k is non-increasing in k.
 *   W4  proceeds: brute force over every single controller (k = 1) and every pair (k = 2, markets with ≤ 120
 *       controllers) gives the same minimum as V_k(q).
 * agent/sim's exitUnderWithdrawals takes its coalition from the same envelope. Its continuous-model bound
 * (`withdrawal` in the fill record) must equal V_k(q) here, and its integer fill must sit within its stated rounding
 * slack of it. Values are written to agent/checks/golden/worst-k-golden.json.
 *
 * Read-only; no network, no .env, no data/collector. Exit code 1 when any check fails.
 *   npx tsx agent/checks/golden-worst-k.ts
 */
import fs from "node:fs";
import { dualCurve, totalCapacity } from "../../src/engine/quorum.js";
import { buildEnvelope, worstProceeds, worstCoalitionForDepth, worstCoalitionForProceeds } from "../../src/engine/envelope.js";
import { capacityWithout, fillDepth, fillProceeds, priceOrder } from "../../src/verify/independent.js";
import { sources, buildForFeatures, plain, rel } from "./snapshots.js";

const EPS = [0.02, 0.05, 0.1];
const Q_FRACTIONS = [0.05, 0.25, 0.5];
const KMAX = 10, TOL = 1e-9, BRUTE_MAX_CONTROLLERS = 120;

const failures: string[] = [];
const fail = (m: string) => failures.push(m);
const worst = { W1: 0, W2: 0, W3: 0, W4: 0 };
const counts = { W1: 0, W2: 0, W3: 0, W4: 0 };
const rows: any[] = [];

for (const s of sources()) {
  const { side, built: b } = buildForFeatures(s.snap);
  const m = b.market, pm = plain(m), n = m.controllers.length, kTop = Math.min(KMAX, n);
  if (!m.prices.length) { rows.push({ id: s.id, side, controllers: n, empty: true }); continue; }
  const order = priceOrder(pm.prices);
  const env = buildEnvelope(m, { maxK: kTop });
  const ids = (idx: number[]) => idx.map((i) => m.controllers[i].id);

  // W1, W2: depth witnesses
  for (const eps of EPS) {
    const tau = b.spotPrice * (1 - eps);
    const d = dualCurve(m, tau), R = d.worstDepth, scale = R[0];
    for (let k = 1; k <= kTop; k++) {
      const r1 = fillDepth(capacityWithout(pm, d.coalitions[k]), pm.prices, tau, order);
      const e1 = rel(r1, R[k], scale); worst.W1 = Math.max(worst.W1, e1); counts.W1++;
      if (e1 > TOL) fail(`W1 ${s.id} eps=${eps} k=${k}: residual ${r1} vs R_k ${R[k]}`);
      const r2 = fillDepth(capacityWithout(pm, worstCoalitionForDepth(env, tau, k)), pm.prices, tau, order);
      const e2 = rel(r2, R[k], scale); worst.W2 = Math.max(worst.W2, e2); counts.W2++;
      if (e2 > TOL) fail(`W2 ${s.id} eps=${eps} k=${k}: envelope residual ${r2} vs R_k ${R[k]}`);
    }
  }

  // W3, W4: proceeds witnesses
  const capacity = totalCapacity(m).reduce((a, v) => a + v, 0);
  const sizes: any[] = [];
  for (const f of Q_FRACTIONS) {
    const q = capacity * f;
    const V = worstProceeds(env, q);
    const scale = V[0] ?? 1;
    const witness: string[][] = [];
    for (let k = 0; k <= kTop; k++) {
      const co = k ? worstCoalitionForProceeds(env, q, k) : [];
      witness.push(ids(co));
      const p = fillProceeds(capacityWithout(pm, co), pm.prices, q, order);
      counts.W3++;
      if ((p === null) !== (V[k] === null)) { fail(`W3 ${s.id} q=${f} k=${k}: fillable ${p !== null} vs envelope ${V[k] !== null}`); continue; }
      if (p !== null && V[k] !== null) {
        const e = rel(p, V[k]!, scale); worst.W3 = Math.max(worst.W3, e);
        if (e > TOL) fail(`W3 ${s.id} q=${f} k=${k}: residual proceeds ${p} vs V_k ${V[k]}`);
      }
      if (k > 0 && V[k] !== null && V[k - 1] !== null && V[k]! > V[k - 1]! * (1 + TOL)) fail(`W3 ${s.id} q=${f}: V_${k} > V_${k - 1}`);
      if (k > 0 && V[k] !== null && V[k - 1] === null) fail(`W3 ${s.id} q=${f}: V_${k} fillable but V_${k - 1} not`);
    }
    for (const k of [1, 2] as const) {
      if (k > kTop || (k === 2 && n > BRUTE_MAX_CONTROLLERS)) continue;
      let min: number | null = Infinity;
      const consider = (co: number[]) => {
        const p = fillProceeds(capacityWithout(pm, co), pm.prices, q, order);
        if (p === null) min = null; else if (min !== null && p < min) min = p;
      };
      for (let i = 0; i < n && min !== null; i++) {
        if (k === 1) consider([i]);
        else for (let j = i + 1; j < n && min !== null; j++) consider([i, j]);
      }
      counts.W4++;
      if ((min === null) !== (V[k] === null)) { fail(`W4 ${s.id} q=${f} k=${k}: brute force fillable ${min !== null} vs envelope ${V[k] !== null}`); continue; }
      if (min !== null && V[k] !== null) {
        const e = rel(min, V[k]!, scale); worst.W4 = Math.max(worst.W4, e);
        if (e > TOL) fail(`W4 ${s.id} q=${f} k=${k}: brute force ${min} vs V_k ${V[k]}`);
      }
    }
    sizes.push({ fractionOfCapacity: f, q, V, witness });
  }
  rows.push({ id: s.id, pool: s.snap.pool, side, controllers: n, spot: b.spotPrice, sellableCapacity: capacity, proceeds: sizes });
}

const out = {
  format: "undertow-golden-worst-k/1",
  rules: { side: "long-tail (MAJOR_MINTS)", partition: "address", unknown: "fixed", nowSec: "snapshot.fetchedAt", eps: EPS, qFractionsOfCapacity: Q_FRACTIONS, kmax: KMAX,
    units: "q in sold-token UI units, V in quote-token UI units (continuous bin model, no integer rounding)" },
  tolerance: TOL,
  checks: { snapshots: rows.length, counts, worst, failures },
  rows,
};
fs.mkdirSync("agent/checks/golden", { recursive: true });
fs.writeFileSync("agent/checks/golden/worst-k-golden.json", JSON.stringify(out, null, 1));
console.log(JSON.stringify(out.checks, null, 2));
process.exit(failures.length ? 1 : 0);
