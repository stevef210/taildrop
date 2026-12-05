/**
 * Phase 2 golden values for Undertow's chain features, checked three ways.
 *
 * For every committed snapshot (the 4 recorded examples' certificates and the 9 baselines) this script computes,
 * with the same rules as agent/observe/features (long-tail side, partition by address, unknown = fixed, fee
 * reference time = read time, τ = spot·(1−ε), k ≤ 10):
 *   - state values: spot, active fee, positions, limit orders, controllers, HHI, top-1/top-3 share, attributed fraction;
 *   - R_0..R_10 and the floor at ε ∈ {2, 5, 10 %} with the engine (src/engine/quorum.ts dualCurve).
 * Then it checks them:
 *   C1  engine curve = independent curve (src/verify/independent.ts, which imports nothing from the engine) to 1e-9 relative
 *       for k ≤ 10 (the feature range); the rest of the curve is held to 1e-8 (the two LP solvers drift up to ~3e-9 deep in
 *       the floor region, k ≥ 25, on the committed snapshots);
 *   C2  for k = 1, 2 on markets with ≤ 120 controllers, independent curve = brute force over every coalition, to 1e-9 relative;
 *   C3  on the 4 certificates: the rebuilt market equals the certified market (prices, fixed, every controller cap) to 1e-12
 *       relative, and the engine curve at the certificate's ε equals the certified worstDepth to 1e-9 relative, with the same Q
 *       at the certified sale size.
 * The values are written to agent/checks/golden/features-golden.json. The feature tests compare against them; stored
 * feature values are rounded to 8 significant digits, so that comparison uses 5e-8 relative.
 *
 * Read-only; no network, no .env, no data/collector. Exit code 1 when any check fails.
 *   npx tsx agent/checks/golden-features.ts
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { decodeSnapshot } from "../../src/fixture.js";
import { buildMarket, type Side } from "../../src/model/build.js";
import { MAJOR_MINTS } from "../../src/data/coingecko.js";
import { dualCurve, hhi, quorumFromCurve, type Market } from "../../src/engine/quorum.js";
import { exactCurve, bruteForce, type PlainMarket } from "../../src/verify/independent.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";

const EPS = [0.02, 0.05, 0.1];
const KMAX = 10;
const TOL_CURVE = 1e-9, TOL_TAIL = 1e-8, TOL_MARKET = 1e-12, BRUTE_MAX_CONTROLLERS = 120;

/** Same rule as agent/observe/features/types.ts longTailSide. */
function longTailSide(snap: PoolSnapshot): Side {
  const xMajor = MAJOR_MINTS.has(snap.tokenX.mint), yMajor = MAJOR_MINTS.has(snap.tokenY.mint);
  return xMajor && !yMajor ? "sellY" : "sellX";
}
const plain = (m: Market): PlainMarket => ({
  prices: Array.from(m.prices), fixed: Array.from(m.fixed),
  controllers: m.controllers.map((c) => ({ id: c.id, bins: Array.from(c.alloc.bins), caps: Array.from(c.alloc.caps) })),
});
/** relative difference with an absolute floor scaled to the curve (R_0), so values near 0 compare sensibly */
const rel = (a: number, b: number, scale: number) => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), scale * 1e-6, 1e-300);

interface Source { id: string; kind: "certificate" | "baseline"; snap: PoolSnapshot; cert?: any }
function sources(): Source[] {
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

const failures: string[] = [];
const fail = (msg: string) => { failures.push(msg); };
let worstC1 = 0, worstC1tail = 0, worstC2 = 0, worstC3 = 0, bruteChecks = 0;
const rows: any[] = [];

for (const s of sources()) {
  const snap = s.snap, side = longTailSide(snap);
  const b = buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec: Date.parse(snap.fetchedAt) / 1000 });
  const vals = b.controllers.filter((c) => c.kind !== "unattributed").map((c) => c.quoteValue).sort((x, y) => y - x);
  const tot = vals.reduce((a, v) => a + v, 0);
  const pm = plain(b.market);
  const curves: Record<string, { R: number[]; floor: number; n: number }> = {};
  for (const eps of EPS) {
    const tau = b.spotPrice * (1 - eps);
    const R = b.market.prices.length ? dualCurve(b.market, tau).worstDepth : new Float64Array([0]);
    const I = b.market.prices.length ? exactCurve(pm, tau).R : new Float64Array([0]);
    const scale = R[0];
    for (let k = 0; k < R.length; k++) {
      const d = rel(R[k], I[k], scale), tol = k <= KMAX ? TOL_CURVE : TOL_TAIL;
      if (k <= KMAX) worstC1 = Math.max(worstC1, d); else worstC1tail = Math.max(worstC1tail, d);
      if (d > tol) fail(`C1 ${s.id} eps=${eps} k=${k}: engine ${R[k]} vs independent ${I[k]} (rel ${d.toExponential(2)})`);
    }
    if (pm.controllers.length <= BRUTE_MAX_CONTROLLERS && pm.prices.length) {
      for (const k of [1, 2] as const) {
        if (k > pm.controllers.length) continue;
        const bf = bruteForce(pm, tau, k);
        const d = rel(I[k], bf, scale);
        worstC2 = Math.max(worstC2, d); bruteChecks++;
        if (d > TOL_CURVE) fail(`C2 ${s.id} eps=${eps} k=${k}: independent ${I[k]} vs brute force ${bf} (rel ${d.toExponential(2)})`);
      }
    }
    curves[String(eps)] = { R: Array.from(R.slice(0, KMAX + 1)), floor: R[R.length - 1], n: R.length - 1 };
  }

  let cert: any = undefined;
  if (s.cert) {
    const c = s.cert.claim, cm = s.cert.market;
    if (c.side !== side) fail(`C3 ${s.id}: certificate sells ${c.side}, the feature rule picks ${side}`);
    // market identity
    let dm = 0;
    const cmp = (a: number, x: number, what: string) => { const d = rel(a, x, 1); dm = Math.max(dm, d); if (d > TOL_MARKET) fail(`C3 ${s.id} market ${what}: rebuilt ${a} vs certified ${x}`); };
    if (cm.prices.length !== pm.prices.length) fail(`C3 ${s.id}: ${pm.prices.length} bins rebuilt vs ${cm.prices.length} certified`);
    else {
      cm.prices.forEach((p: number, j: number) => cmp(pm.prices[j], p, `price[${j}]`));
      cm.fixed.forEach((f: number, j: number) => cmp(pm.fixed[j], f, `fixed[${j}]`));
      const byId = new Map(pm.controllers.map((x) => [x.id, x]));
      if (cm.controllers.length !== pm.controllers.length) fail(`C3 ${s.id}: ${pm.controllers.length} controllers rebuilt vs ${cm.controllers.length} certified`);
      for (const cc of cm.controllers) {
        const mine = byId.get(cc.id);
        if (!mine) { fail(`C3 ${s.id}: certified controller ${cc.id} missing`); continue; }
        const capOf = new Map(mine.bins.map((j, i) => [j, mine.caps[i]]));
        cc.bins.forEach((j: number, i: number) => cmp(capOf.get(j) ?? 0, cc.caps[i], `cap ${cc.id.slice(0, 6)}@${j}`));
      }
    }
    // curve and quorum at the certificate's scenario
    const R = dualCurve(b.market, b.spotPrice * (1 - c.eps)).worstDepth;
    const certR: number[] = c.worstDepth;
    let dc = 0;
    for (let k = 0; k < Math.min(R.length, certR.length); k++) dc = Math.max(dc, rel(R[k], certR[k], R[0]));
    if (R.length !== certR.length) fail(`C3 ${s.id}: curve length ${R.length} vs certified ${certR.length}`);
    if (dc > TOL_CURVE) fail(`C3 ${s.id}: curve differs from certificate (rel ${dc.toExponential(2)})`);
    const Q = quorumFromCurve(R, c.saleSize);
    if (Q !== c.quorum) fail(`C3 ${s.id}: Q ${Q} vs certified ${c.quorum}`);
    worstC3 = Math.max(worstC3, dc, dm);
    cert = { eps: c.eps, saleSize: c.saleSize, quorum: Q, certifiedQuorum: c.quorum, curveMaxRel: dc, marketMaxRel: dm };
  }

  rows.push({
    id: s.id, kind: s.kind, pool: snap.pool, fetchedAt: snap.fetchedAt, side,
    state: {
      spot: b.spotPrice, activeId: snap.activeId, activeFee: b.activeFee, positions: snap.positions.length, limitOrders: snap.limitOrders.length,
      controllers: b.market.controllers.length, hhi: hhi(b.market),
      top1Share: tot > 0 ? vals[0] / tot : null, top3Share: tot > 0 ? vals.slice(0, 3).reduce((a, v) => a + v, 0) / tot : null,
      attributedFraction: b.coverage.attributedFraction,
    },
    curves, certificate: cert,
  });
}

const out = {
  format: "undertow-golden-features/1",
  rules: { side: "long-tail (MAJOR_MINTS)", partition: "address", unknown: "fixed", nowSec: "snapshot.fetchedAt", tau: "spot*(1-eps)", eps: EPS, kmax: KMAX },
  tolerances: { engineVsIndependent: TOL_CURVE, engineVsIndependentBeyondK10: TOL_TAIL, bruteForce: TOL_CURVE, certificateCurve: TOL_CURVE, certificateMarket: TOL_MARKET, storedFeatureVsGolden: 5e-8 },
  checks: { snapshots: rows.length, worstEngineVsIndependent: worstC1, worstEngineVsIndependentBeyondK10: worstC1tail, bruteForceChecks: bruteChecks, worstBruteForce: worstC2, worstCertificate: worstC3, failures },
  rows,
};
fs.mkdirSync("agent/checks/golden", { recursive: true });
fs.writeFileSync("agent/checks/golden/features-golden.json", JSON.stringify(out, null, 1));
console.log(JSON.stringify(out.checks, null, 2));
process.exit(failures.length ? 1 : 0);
