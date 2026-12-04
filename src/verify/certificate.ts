/**
 * Checks an Exit Certificate (src/certificate.ts). Step 1 rebuilds the bin market from the
 * certificate's snapshot with TailDrop's bin model; every later step uses only
 * ./independent.ts, which shares no code with the engine that produced the certificate.
 */
import { createHash } from "node:crypto";
import { decodeSnapshot } from "../fixture.js";
import { buildMarket } from "../model/build.js";
import { bracketAfterTopK, bruteForce, capacityWithout, exactCurve, fillDepth, fillProceeds, priceOrder, quorumOf, quoteRoundingAllowance, totalCapacity, type PlainMarket } from "./independent.js";

export interface Check { name: string; pass: boolean | null; detail: string }

const rel = (a: number, b: number, scale = Math.max(Math.abs(a), Math.abs(b))) => (scale > 0 ? Math.abs(a - b) / scale : 0);

export function verifyCertificate(cert: any, opts: { bruteForceLimit?: number } = {}): { ok: boolean; checks: Check[] } {
  const checks: Check[] = [];
  const add = (name: string, pass: boolean | null, detail: string) => checks.push({ name, pass, detail });
  const c = cert.claim, m: PlainMarket = cert.market;
  const q: number = c.saleSize, tau: number = c.tau, Q: number | null = c.quorum;

  // 0. integrity
  add("format", cert.format === "taildrop-exit-certificate/1", String(cert.format));
  const { digest, ...rest } = cert;
  const recomputed = createHash("sha256").update(JSON.stringify(rest)).digest("hex");
  add("digest matches content (sha256, no edits since generation)", recomputed === digest, recomputed.slice(0, 16) + "…");
  const slots = Object.values(cert.snapshotRead.slots as Record<string, number>);
  add("snapshot read within a bounded slot window", Math.max(...slots) - Math.min(...slots) <= 150, `slots ${JSON.stringify(cert.snapshotRead.slots)} (spread ${Math.max(...slots) - Math.min(...slots)})`);

  // 0b. domain (TD-12): every number the later checks rely on is finite and in range, so NaN,
  // Infinity or a negative capacity cannot make a comparison pass by accident
  const fin = (x: unknown) => typeof x === "number" && Number.isFinite(x);
  const domainErrors: string[] = [];
  if (!(fin(q) && q > 0)) domainErrors.push("sale size");
  if (!(fin(tau) && tau > 0)) domainErrors.push("τ");
  if (!(fin(c.eps) && c.eps >= 0 && c.eps < 1)) domainErrors.push("ε");
  if (!(Q === null || (Number.isInteger(Q) && Q >= 0))) domainErrors.push("quorum");
  const nb = Array.isArray(m?.prices) ? m.prices.length : -1;
  if (!(nb >= 0 && m.prices.every((p) => fin(p) && p > 0))) domainErrors.push("bin prices");
  if (!(Array.isArray(m?.fixed) && m.fixed.length === nb && m.fixed.every((x) => fin(x) && x >= 0))) domainErrors.push("fixed capacity");
  if (!(Array.isArray(m?.controllers) && m.controllers.every((x) => Array.isArray(x.bins) && Array.isArray(x.caps) && x.bins.length === x.caps.length
    && x.bins.every((j) => Number.isInteger(j) && j >= 0 && j < nb) && new Set(x.bins).size === x.bins.length && x.caps.every((v) => fin(v) && v >= 0)))) domainErrors.push("controller allocations");
  if (!(Array.isArray(c.worstDepth) && c.worstDepth.every((x: unknown) => fin(x) && (x as number) >= 0))) domainErrors.push("worst-depth curve");
  add("every number is finite and in range (prices > 0, capacities ≥ 0, bin indices valid)", domainErrors.length === 0, domainErrors.length ? `invalid: ${domainErrors.join(", ")}` : `${nb} bins, ${m.controllers?.length ?? 0} controllers`);
  if (domainErrors.length) return { ok: false, checks };

  // 1. model rebuild from the raw snapshot
  const snap = decodeSnapshot(cert.snapshot);
  const built = buildMarket(snap, { side: c.side, partition: "address", unknown: "fixed", nowSec: cert.snapshotRead.nowSec });
  const bm = built.market;
  let modelDiff = bm.prices.length === m.prices.length && bm.controllers.length === m.controllers.length ? 0 : Infinity;
  if (Number.isFinite(modelDiff)) {
    bm.prices.forEach((p, j) => { modelDiff = Math.max(modelDiff, rel(p, m.prices[j]), rel(bm.fixed[j], m.fixed[j], Math.max(1e-30, bm.fixed[j], m.fixed[j]))); });
    bm.controllers.forEach((x, i) => {
      const y = m.controllers[i];
      if (x.id !== y.id || x.alloc.bins.length !== y.bins.length) { modelDiff = Infinity; return; }
      x.alloc.bins.forEach((j, t) => { if (j !== y.bins[t]) modelDiff = Infinity; else modelDiff = Math.max(modelDiff, rel(x.alloc.caps[t], y.caps[t])); });
    });
  }
  add("bin market rebuilt from the snapshot matches the certificate", modelDiff <= 1e-12, `${bm.prices.length} bins, ${bm.controllers.length} controllers, max rel diff ${modelDiff.toExponential(1)}`);
  const ff = built.bins.length && built.bins[0].grossPrice > 0 ? built.bins[0].netPrice / built.bins[0].grossPrice : 1 - built.activeFee;
  const refOk = c.reference === "market" || rel(c.refPrice, built.spotPrice) < 1e-12;
  const tauExpected = c.refPrice * (c.epsBasis === "impact" ? ff : 1) * (1 - c.eps);
  add("threshold τ = reference × (1 − ε)" + (c.epsBasis === "impact" ? " × active-bin fee factor" : ""), refOk && rel(tau, tauExpected) < 1e-12, `τ = ${tau}, reference ${c.reference} ${c.refPrice}`);
  const traversal = built.coverage.traversalViolations;
  add("net price never rises along the swap's traversal order (best-first fill = program's fill)", traversal === 0, `${traversal} bins out of order`);

  // 2. independent curve
  const order = priceOrder(m.prices);
  const T = totalCapacity(m);
  const R0p = fillDepth(T, m.prices, tau, order);
  const { R, candidates } = exactCurve(m, tau);
  const scale = Math.max(R0p, 1e-30);
  add("R_0: primal fill equals independent dual", rel(R0p, R[0], scale) < 1e-9, `R_0 = ${R0p}`);
  const n = m.controllers.length;
  let curveDiff = c.worstDepth.length === n + 1 ? 0 : Infinity;
  if (Number.isFinite(curveDiff)) for (let k = 0; k <= n; k++) curveDiff = Math.max(curveDiff, Math.abs(c.worstDepth[k] - R[k]) / scale);
  add("worst-case depth curve R_0..R_n matches the independent dual", curveDiff < 1e-9, `${n + 1} values, ${candidates} dual breakpoints, max diff ${curveDiff.toExponential(1)} of R_0`);
  const Qi = quorumOf(R, q);
  add("Exit Quorum recomputed independently", Qi === Q, `certificate Q = ${Q ?? "∞"}, recomputed ${Qi ?? "∞"}`);

  // 3. witness and bound
  const tol = q * 1e-9;
  if (Q !== null && Q >= 1) {
    const wit = (Array.isArray(c.witness) ? c.witness : []) as Array<{ index: number; id: string }>;
    const idx = wit.map((w) => w.index);
    // TD-12: Q distinct, valid controllers; a repeated index would count one withdrawal twice
    const distinct = new Set(idx).size === idx.length && idx.every((i) => Number.isInteger(i) && i >= 0 && i < n);
    const idsOk = distinct && wit.every((w) => m.controllers[w.index]?.id === w.id);
    const left = idsOk ? fillDepth(capacityWithout(m, idx), m.prices, tau, order) : NaN;
    add(`witness: removing these ${idx.length} distinct controllers leaves less than the sale`, idsOk && idx.length === Q && left < q - tol, idsOk ? `depth left ${left} < sale ${q}` : "witness indices repeat, are out of range, or name other controllers");
    add(`bound: no ${Q - 1} withdrawal${Q - 1 === 1 ? "" : "s"} can stop the sale (R_${Q - 1} ≥ sale)`, R[Q - 1] >= q - tol, `R_${Q - 1} = ${R[Q - 1]}`);
  } else if (Q === 0) {
    add("Q = 0: the pool cannot take the sale even with everyone present", R0p < q - tol, `R_0 = ${R0p} < sale ${q}`);
  } else {
    add("Q = ∞: even with every controller gone the sale fits", R[n] >= q - tol, `R_n = ${R[n]} ≥ sale ${q}`);
  }

  // 3b. minimum withdrawn capital: its coalition must stop the sale and cost what it says
  const mc = c.minWithdrawnCapital;
  if (mc && mc.quote !== null) {
    const idx = (mc.coalition as Array<{ index: number; id: string; quoteValue: number }>).map((x) => x.index);
    const meta = new Map(built.controllers.map((x) => [x.id, x.quoteValue]));
    const valuesOk = (mc.coalition as Array<{ index: number; id: string; quoteValue: number }>).every((x) => m.controllers[x.index]?.id === x.id && rel(meta.get(x.id) ?? NaN, x.quoteValue, Math.max(1e-30, x.quoteValue)) < 1e-12);
    const sum = (mc.coalition as Array<{ quoteValue: number }>).reduce((s2, x) => s2 + x.quoteValue, 0);
    const left = fillDepth(capacityWithout(m, idx), m.prices, tau, order);
    add(`minimum withdrawn capital: these ${idx.length} controllers (${mc.quote.toPrecision(6)} quote) stop the sale`, valuesOk && rel(sum, mc.quote, Math.max(1e-30, mc.quote)) < 1e-9 && left < q - tol, `depth left ${left} < sale ${q}; values match the rebuilt model; ${mc.exact ? "optimality from TailDrop's exact solver (not re-proved here)" : `solver bracket: ≥ ${mc.lower}`}`);
  }

  // 3c. Strengthen: the reinforcement works (recomputed on the reinforced market) and is least-cost (dual certificate)
  const st = cert.strengthen;
  if (st && st.status === "optimal") {
    const k: number = st.k;
    const grid = new Map(built.grid(Math.max(...(st.candidates as Array<{ binId: number }>).map((x) => Math.abs(x.binId - snap.activeId))) + 2).map((g) => [g.binId, g]));
    let gridDiff = 0, belowTau = 0;
    for (const x of st.candidates as Array<{ binId: number; netPrice: number; quotePerCapacity: number }>) {
      const g = grid.get(x.binId);
      if (!g) { gridDiff = Infinity; continue; }
      gridDiff = Math.max(gridDiff, rel(g.netPrice, x.netPrice), rel(g.quotePerCapacity, x.quotePerCapacity));
      if (x.netPrice < tau * (1 - 1e-12)) belowTau++;
    }
    const cand = new Map((st.candidates as Array<{ binId: number; netPrice: number; quotePerCapacity: number }>).map((x) => [x.binId, x]));
    const alloc = st.allocation as Array<{ binId: number; netPrice: number; capacity: number; quote: number }>;
    let allocOk = alloc.every((x) => cand.has(x.binId) && x.capacity >= 0 && rel(cand.get(x.binId)!.netPrice, x.netPrice) < 1e-12);
    const cost = alloc.reduce((s2, x) => s2 + x.capacity * (cand.get(x.binId)?.quotePerCapacity ?? NaN), 0);
    allocOk = allocOk && rel(cost, st.quote, Math.max(1e-30, st.quote)) < 1e-9;
    add("strengthen: candidate bins and their deposit cost match the rebuilt pool, all within the tolerance", gridDiff < 1e-12 && belowTau === 0, `${cand.size} bins, max rel diff ${gridDiff.toExponential(1)}, ${belowTau} below τ`);
    const aug: PlainMarket = { prices: [...m.prices, ...alloc.map((x) => x.netPrice)], fixed: [...m.fixed, ...alloc.map((x) => x.capacity)], controllers: m.controllers };
    const Ra = exactCurve(aug, tau).R;
    const kk = Math.min(k, n);
    add(`strengthen: with the added locked liquidity, any ${k} withdrawal${k === 1 ? " leaves" : "s leave"} at least the sale (independent dual on the reinforced market)`, allocOk && Ra[kk] >= q - tol, `R_${k} after = ${Ra[kk]} ≥ sale ${q}; cost ${st.quote}`);
    // weak duality: for any b ≥ 0 meeting the listed λ constraints, g·b ≥ Σ y_l (W b)_l ≥ Σ y_l d_l
    const dual = st.dual as Array<{ lambda: number; y: number }>;
    let lower = 0, dualFeasible = dual.every((x) => x.y >= 0);
    const used = new Map<number, number>();
    for (const x of dual) {
      lower += x.y * (st.target - bracketAfterTopK(m, tau, kk, x.lambda));
      for (const c of cand.values()) used.set(c.binId, (used.get(c.binId) ?? 0) + x.y * (1 + x.lambda * Math.max(0, c.netPrice - tau)));
    }
    for (const c of cand.values()) if ((used.get(c.binId) ?? 0) > c.quotePerCapacity * (1 + 1e-9)) dualFeasible = false;
    add("strengthen: least cost in the candidate bins (dual certificate: no placement there costs less)", dualFeasible && lower >= st.quote * (1 - 1e-6), `${dual.length} dual weights, lower bound ${lower} vs cost ${st.quote}`);
  }

  // 4. brute force over small coalitions
  const limit = opts.bruteForceLimit ?? 3e8;
  for (const k of [1, 2] as const) {
    if (n < k) continue;
    const work = (k === 1 ? n : (n * (n - 1)) / 2) * m.prices.length;
    if (work > limit) { add(`brute force over every ${k}-coalition`, null, `skipped (${n} controllers)`); continue; }
    const b = bruteForce(m, tau, k);
    add(`brute force over every ${k}-coalition equals R_${k}`, rel(b, R[k], scale) < 1e-9, `${k === 1 ? n : (n * (n - 1)) / 2} coalitions, least depth ${b}`);
  }

  // 5. recorded Meteora SDK quotes against the certificate's market
  const sq = cert.evidence?.sdkQuotes;
  if (sq) {
    const ids = new Map(m.controllers.map((x, i) => [x.id, i]));
    const sets: Array<{ cap: Float64Array; checks: any[] }> = [{ cap: T, checks: sq.baseline }];
    for (const cf of sq.counterfactual) sets.push({ cap: capacityWithout(m, cf.removed.map((id: string) => ids.get(id)!)), checks: cf.checks });
    for (const d of sq.decisive ?? []) sets.push({ cap: capacityWithout(m, d.removed.map((id: string) => ids.get(id)!)), checks: [d.sale] });
    // each quote within 1e-4 relative, or within its integer-rounding allowance (dust quotes).
    // Every recorded quote is judged here, notes or not (TD-02): an SDK partial fill is checked
    // against the market's capacity, and an SDK error counts as unverified.
    let worst = 0, count = 0, dust = 0, fails = 0, edge = 0, errors = 0;
    const rawS = 10 ** -built.soldToken.decimals;
    for (const s of sets) for (const x of s.checks) {
      count++;
      if (x.sdkOut === null || x.sdkConsumedIn === null || x.sdkConsumedIn === undefined) { errors++; continue; }
      const out = fillProceeds(s.cap, m.prices, x.amountIn, order);
      const capTotal = Array.from(s.cap).reduce((a: number, c: number) => a + (c > 0 ? c : 0), 0);
      const nBins = Array.from(s.cap).filter((c) => c > 0).length;
      const edgeAllow = (2 * nBins + 1) * rawS;
      const sdkFull = x.sdkConsumedIn >= x.amountIn * (1 - 1e-9) - rawS;
      if (!sdkFull || out === null) {
        // fill status: both fail agree; a mismatch passes only within rounding of the capacity edge
        if (!sdkFull && out === null) continue;
        const gap = !sdkFull ? x.amountIn - x.sdkConsumedIn : x.amountIn - capTotal;
        if (gap <= edgeAllow) edge++; else fails++;
        continue;
      }
      const allowance = quoteRoundingAllowance(s.cap, m.prices, x.amountIn, built.soldToken.decimals, built.quoteToken.decimals, order);
      if (Math.abs(out - x.sdkOut) > Math.max(1e-4 * x.sdkOut, allowance)) fails++;
      if (allowance > 1e-4 * x.sdkOut) dust++;
      else worst = Math.max(worst, rel(out, x.sdkOut));
    }
    add("recorded Meteora SDK quotes agree with the market (live and with worst coalitions removed)", count > 0 && fails === 0 && errors === 0,
      `${count} quotes, max rel error ${worst.toExponential(2)}${dust ? `; ${dust} dust-sized held to integer rounding` : ""}${edge ? `; ${edge} at the capacity edge within rounding` : ""}${fails ? `; ${fails} outside tolerance` : ""}${errors ? `; ${errors} with no SDK quote` : ""}`);
    // 5b. the decisive states: the worst Q−1 and Q coalitions removed
    const dec = (sq.decisive ?? []) as Array<{ k: number; removed: string[]; sdkDepth: number | null; sdkFeasible: boolean | null }>;
    if (Q !== null && Q >= 1) {
      const want = [Q - 1, Q];
      if (!dec.length) add("Meteora SDK at the decisive coalitions (Q−1 and Q)", null, "not recorded (certificate predates this check)");
      else {
        const lines: string[] = [];
        let ok = want.every((k) => dec.some((d) => d.k === k));
        for (const d of dec) {
          const idx = d.removed.map((id) => ids.get(id));
          if (idx.some((i) => i === undefined)) { ok = false; continue; }
          const capD = capacityWithout(m, idx as number[]);
          const dep = fillDepth(capD, m.prices, tau, order);
          const modelFits = dep >= q - tol;
          // within 1e-6 relative, or within the integer rounding of the bins the depth spans (2 raw units
          // per bin plus the input floor, as for a fill at the capacity edge): with most of the pool
          // withdrawn the depth can be a few tokens, and the SDK's sequential withdrawal empties bins
          // the engine keeps a few raw units of floor residue in
          const nBins = Array.from(capD).filter((c) => c > 0).length;
          const depthAllow = Math.max(1e-6 * dep, (2 * nBins + 1) * rawS);
          const depthOk = d.sdkDepth !== null && Math.abs(d.sdkDepth - dep) <= depthAllow;
          if (!depthOk || d.sdkFeasible !== modelFits || (d.k === Q && modelFits) || (d.k === Q - 1 && !modelFits)) ok = false;
          const within = d.sdkDepth !== null && Math.abs(d.sdkDepth - dep) > 1e-6 * dep ? ` (within ${nBins}-bin rounding)` : "";
          lines.push(`k=${d.k}: SDK depth ${d.sdkDepth === null ? "—" : d.sdkDepth.toPrecision(8)} vs ${dep.toPrecision(8)}${depthOk ? within : ""}, sale ${d.sdkFeasible ? "fits" : "fails"} in the SDK`);
        }
        add(`Meteora SDK at the decisive coalitions: sale fits with the worst ${Q - 1} removed and fails with the worst ${Q}`, ok, lines.join("; "));
      }
    }
  } else add("recorded Meteora SDK quotes", null, "none recorded");

  const ok = checks.every((x) => x.pass !== false);
  return { ok, checks };
}
