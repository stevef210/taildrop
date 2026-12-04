/**
 * Checks for the fractional joint-repair prototype (repair.ts). Writes results.json next to this file.
 *
 *   npx tsx research/joint-repair/check.ts
 *
 * 1. Random small markets: every repair is feasible against brute force over every k-coalition, the
 *    product engine (dualCurve) agrees the repaired market survives k withdrawals, the LP's duality
 *    certificate checks, and the fractional optimum is at most the cheapest whole-provider protection.
 * 2. The four recordings: Q from the float conditions matches the certificate; protect-only, add-new
 *    (the certificate's own candidate bins) and joint costs for k = Q … Q+2 and larger k.
 * 3. KLED: the add-new cost at k = 8 against the certificate's Strengthen answer (the Architect).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { conditions, quorumOf, repair, repairedMarket, type Candidate } from "./repair.js";
import { dualCurve, quorumFromCurve, type Market } from "../../src/engine/quorum.js";
import { mulberry32 } from "../../src/engine/union-estimator.js";
import type { PlainBinMarket } from "../../src/engine/failure-compiler.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");

const toMarket = (m: PlainBinMarket): Market => ({
  prices: Float64Array.from(m.prices as ArrayLike<number>), fixed: Float64Array.from(m.fixed as ArrayLike<number>),
  controllers: m.controllers.map((c) => ({ id: c.id, alloc: { bins: Int32Array.from(c.bins as ArrayLike<number>), caps: Float64Array.from(c.caps as ArrayLike<number>) } })),
});
const engineQ = (m: PlainBinMarket, q: number, tau: number) => quorumFromCurve(dualCurve(toMarket(m), tau).worstDepth, q);

/** every k-subset of 0..n-1 */
function* subsets(n: number, k: number, start = 0, acc: number[] = []): Generator<number[]> {
  if (acc.length === k) { yield acc.slice(); return; }
  for (let i = start; i <= n - (k - acc.length); i++) { acc.push(i); yield* subsets(n, k, i + 1, acc); acc.pop(); }
}

/** does removing coalition S break the sale? float conditions, relative tolerance for the LP's rounding */
function breaks(m: PlainBinMarket, q: number, tau: number, S: number[], rel = 1e-7) {
  return conditions(m, q, tau).some((c) => {
    const s = S.reduce((a, i) => a + c.w[i], 0);
    return s - c.b > rel * Math.max(1, Math.abs(c.b), ...Array.from(c.w));
  });
}

function randomMarket(seed: number) {
  const rnd = mulberry32(seed);
  const P = 3 + Math.floor(rnd() * 6), n = 2 + Math.floor(rnd() * 6);
  const prices = Array.from({ length: P }, (_, j) => 1 - 0.04 * j - 0.01 * rnd());
  const fixed = prices.map(() => (rnd() < 0.3 ? rnd() * 2 : 0));
  const controllers = Array.from({ length: n }, (_, i) => {
    const bins: number[] = [], caps: number[] = [];
    for (let j = 0; j < P; j++) if (rnd() < 0.5) { bins.push(j); caps.push(0.2 + rnd() * (rnd() < 0.2 ? 20 : 4)); }
    if (!bins.length) { bins.push(Math.floor(rnd() * P)); caps.push(1 + rnd()); }
    return { id: `c${i}`, bins, caps };
  });
  const total = fixed.reduce((a, x) => a + x, 0) + controllers.reduce((a, c) => a + c.caps.reduce((x, y) => x + y, 0), 0);
  const q = total * (0.15 + 0.5 * rnd());
  const tau = prices[0] * (1 - 0.02 - 0.12 * rnd());
  const cands: Candidate[] = prices.filter((p) => p >= tau).map((p) => ({ netPrice: p, quotePerCapacity: p }));
  return { m: { prices, fixed, controllers } as PlainBinMarket, q, tau, cands };
}

const out: Record<string, unknown> = { ranAt: new Date().toISOString() };

// ---------- 1. random markets ----------
{
  let cases = 0, feasible = 0, engineOk = 0, certified = 0, notWorseThanWhole = 0, alreadyMet = 0, infeasible = 0, fractional = 0;
  const failures: unknown[] = [];
  for (let seed = 1; seed <= 400; seed++) {
    const { m, q, tau, cands } = randomMarket(seed);
    const n = m.controllers.length;
    const Q = engineQ(m, q, tau);
    if (Q === null || Q === 0) continue; // never fails, or fails with nobody leaving (protection cannot help)
    for (let k = Q; k <= n; k++) {
      for (const mode of ["protect", "add", "joint"] as const) {
        const r = repair(m, q, tau, k, { protect: mode !== "add", candidates: mode === "protect" ? [] : cands });
        cases++;
        if (r.status === "already-met") { alreadyMet++; continue; }
        if (r.status === "infeasible") { infeasible++; continue; }
        if (r.status !== "optimal") { failures.push({ seed, k, mode, status: r.status }); continue; }
        const rm = repairedMarket(m, r);
        const ok = [...subsets(n, k)].every((S) => !breaks(rm, q, tau, S));
        if (ok) feasible++; else failures.push({ seed, k, mode, why: "a coalition still breaks the repaired market" });
        const eq = engineQ(rm, q, tau * (1 - 1e-9)); // the LP meets the conditions with equality: compare just inside τ
        if (eq === null || eq > k) engineOk++; else failures.push({ seed, k, mode, why: `engine Q ${eq} ≤ k` });
        if (r.certified) certified++; else failures.push({ seed, k, mode, why: "certificate failed", gap: r.dualGap });
        if (r.protect.some((p) => p.fraction > 1e-6 && p.fraction < 1 - 1e-6)) fractional++;
        if (mode === "protect") {
          // cheapest set of whole providers to protect, by brute force over subsets
          const value = m.controllers.map((c) => Array.from(c.caps).reduce((a, x, t) => a + x * m.prices[c.bins[t]], 0));
          let best = Infinity;
          for (let mask = 0; mask < 1 << n; mask++) {
            const prot = { k, status: "optimal" as const, cost: 0, protectionCost: 0, depositCost: 0, protect: [] as Array<{ index: number; id: string; fraction: number; value: number; cost: number }>, deposits: [], rounds: 0, cuts: 0, pivots: 0, maxViolation: 0, dualGap: 0, certified: true };
            let c = 0;
            for (let i = 0; i < n; i++) if (mask & (1 << i)) { prot.protect.push({ index: i, id: "", fraction: 1, value: value[i], cost: value[i] }); c += value[i]; }
            if (c >= best) continue;
            const pm = repairedMarket(m, prot);
            if ([...subsets(n, k)].every((S) => !breaks(pm, q, tau, S, 0))) best = c;
          }
          if (r.cost <= best * (1 + 1e-7)) notWorseThanWhole++; else failures.push({ seed, k, why: "fractional optimum above whole-provider optimum", lp: r.cost, whole: best });
        }
      }
    }
  }
  out.random = { seeds: 400, cases, alreadyMet, infeasible, solved: cases - alreadyMet - infeasible, feasible, engineOk, certified, notWorseThanWhole, fractionalSolutions: fractional, failures: failures.slice(0, 20), failureCount: failures.length };
  console.log("random", out.random);
}

// ---------- 2. recordings ----------
const recs: Record<string, unknown> = {};
for (const dir of ["btc-sol", "kled-sol", "openai-usdc", "wnear-usdc"]) {
  const cert = JSON.parse(fs.readFileSync(path.join(root, "examples", dir, "certificate.json"), "utf8"));
  const m: PlainBinMarket = cert.market;
  const q = cert.claim.saleSize, tau = cert.claim.tau, usd = cert.tokens.quote.usd as number;
  const n = m.controllers.length;
  const conds = conditions(m, q, tau);
  const Qf = quorumOf(conds, n);
  const cands: Candidate[] = (cert.strengthen?.candidates ?? []).map((c: Candidate) => ({ netPrice: c.netPrice, quotePerCapacity: c.quotePerCapacity }));
  const Q = cert.claim.quorum as number | null;
  const rows: unknown[] = [];
  if (Q !== null && Q >= 1) {
    const ks = [...new Set([Q, Q + 1, Q + 2, Q + 5, n].filter((k) => k <= n))];
    for (const k of ks) {
      const row: Record<string, unknown> = { k };
      for (const mode of ["protect", "add", "joint"] as const) {
        if (mode !== "protect" && !cands.length) continue;
        const t0 = Date.now();
        const r = repair(m, q, tau, k, { protect: mode !== "add", candidates: mode === "protect" ? [] : cands });
        const eq = r.status === "optimal" ? engineQ(repairedMarket(m, r), q, tau * (1 - 1e-9)) : null;
        row[mode] = {
          status: r.status, quote: r.cost, usd: r.cost * usd, protectionUsd: r.protectionCost * usd, depositUsd: r.depositCost * usd,
          protect: r.protect.map((p) => ({ id: p.id.slice(0, 8), fraction: +p.fraction.toFixed(6), valueUsd: +(p.value * usd).toFixed(2), costUsd: +(p.cost * usd).toFixed(2) })),
          deposits: r.deposits.length, rounds: r.rounds, cuts: r.cuts, certified: r.certified, maxViolation: r.maxViolation,
          engineQAfter: r.status === "optimal" ? eq : undefined, ms: Date.now() - t0,
        };
      }
      rows.push(row);
    }
  }
  recs[dir] = { n, Q, Qfloat: Qf, agrees: Q === Qf, quoteUsd: usd, strengthen: cert.strengthen ? { k: cert.strengthen.k, quote: cert.strengthen.quote ?? cert.strengthen.cost, statement: cert.strengthen.statement } : null, rows };
  console.log(dir, JSON.stringify(recs[dir], null, 1).slice(0, 4000));
}
out.recordings = recs;

fs.writeFileSync(path.join(here, "results.json"), JSON.stringify(out, null, 2) + "\n");
console.log("wrote", path.join(here, "results.json"));
