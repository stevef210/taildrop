/**
 * Exit Certificate: one self-contained JSON file that lets anyone re-derive a pool's Exit Quorum
 * offline. It carries the decoded pool snapshot (with the slots it was read at), the parameters,
 * the bin market the model built from it, the worst-case depth curve, Q, a witness coalition,
 * and the Meteora SDK quotes recorded at generation. scripts/verify-certificate.ts checks it:
 * it rebuilds the market from the snapshot, then recomputes the curve and Q with its own
 * from-scratch dual and brute force, without importing the engine.
 */
import { createHash } from "node:crypto";
import type { PoolSnapshot } from "./data/meteora.js";
import type { Analysis } from "./analysis.js";
import { buildMarket } from "./model/build.js";
import { dualCurve } from "./engine/quorum.js";
import { encodeSnapshot } from "./fixture.js";
import { reinforce } from "./engine/architect.js";
import { candidateBins } from "./architect.js";

export const CERT_FORMAT = "taildrop-exit-certificate/1";

export interface CertContext {
  sizeUsd: number | null;
  soldUsd: number | null;
  quoteUsd: number | null;
  referenceUsed: "pool" | "market";
  soldSymbol?: string;
  quoteSymbol?: string;
  /** pool name from CoinGecko, e.g. "SOL / USDC" */
  poolName?: string;
}

/** sha256 over the certificate body without its `digest` field (JSON key order as written). */
export function certificateDigest(body: Record<string, unknown>): string {
  const { digest: _omit, ...rest } = body;
  return createHash("sha256").update(JSON.stringify(rest)).digest("hex");
}

export function exitCertificate(snap: PoolSnapshot, a: Analysis, ctx: CertContext) {
  if (a.params.size === null) throw new Error("a certificate needs a sale size");
  const built = buildMarket(snap, { side: a.side, partition: "address", unknown: "fixed", nowSec: a.params.nowSec });
  const m = built.market;
  const dual = dualCurve(m, a.params.tau);
  const n = m.controllers.length;
  const Q = a.quorum;
  const meta = new Map(built.controllers.map((c) => [c.id, c]));
  const describe = (idx: number[]) => idx.map((i) => {
    const c = meta.get(m.controllers[i].id)!;
    return { index: i, id: c.id, addresses: c.addresses, kind: c.kind, capacity: c.capacity, quoteValue: c.quoteValue };
  });
  const witness = Q !== null && Q >= 1 ? describe(dual.coalitions[Q]) : [];
  const q = a.params.size;
  const usd = (x: number) => (ctx.soldUsd ? x * ctx.soldUsd : null);
  // Strengthen: least locked liquidity so the sale survives any max(1, Q) withdrawals, with its dual certificate
  const strengthen = (() => {
    if (Q === null) return null;
    const k = Math.max(1, Q);
    const cands = candidateBins(built, a.params.tau);
    const r = reinforce(m, built.bins.map((b) => b.binId), cands, a.params.tau, q, k);
    if (r.status !== "optimal") return { k, status: r.status };
    return {
      statement: `Adding ${Number(r.quote.toPrecision(6))} ${ctx.quoteSymbol ?? "quote"}${ctx.quoteUsd ? ` (~$${Math.round(r.quote * ctx.quoteUsd).toLocaleString("en-US")})` : ""} of locked liquidity in these bins makes the sale survive any ${k} withdrawal${k === 1 ? "" : "s"}, and no placement in the candidate bins costs less.`,
      k, status: r.status,
      floor: "candidate bins: from the active bin outward while net price ≥ tau",
      target: r.target,
      candidates: cands.map((c) => ({ binId: c.binId, netPrice: c.netPrice, quotePerCapacity: c.quotePerCapacity })),
      allocation: r.allocation,
      quote: r.quote,
      quoteUsd: ctx.quoteUsd ? r.quote * ctx.quoteUsd : null,
      after: r.after,
      quorumAfter: r.quorumAfter,
      dual: r.dual,
    };
  })();
  const qText = Q === null ? "no set of withdrawals can stop this sale" : Q === 0 ? "the pool cannot take this sale even with every LP present" : `${Q} withdrawal${Q === 1 ? "" : "s"} can stop this sale`;

  const body = {
    format: CERT_FORMAT,
    generatedAt: new Date().toISOString(),
    pool: { address: snap.pool, name: ctx.poolName ?? null, program: "Meteora DLMM", binStep: snap.binStep, activeId: snap.activeId },
    snapshotRead: { fetchedAt: snap.fetchedAt, slots: snap.slots, attempts: snap.attempts, nowSec: a.params.nowSec },
    tokens: {
      sold: { ...built.soldToken, symbol: ctx.soldSymbol ?? null, usd: ctx.soldUsd },
      quote: { ...built.quoteToken, symbol: ctx.quoteSymbol ?? null, usd: ctx.quoteUsd },
    },
    claim: {
      statement: `Selling ${Number(q.toPrecision(6)).toLocaleString("en-US")} ${ctx.soldSymbol ?? "tokens"}${ctx.sizeUsd ? ` (~$${Math.round(ctx.sizeUsd).toLocaleString("en-US")})` : ""} at an average price no worse than ${(a.params.eps * 100).toFixed(2)}% below the reference: ${qText}.`,
      side: a.side,
      saleSize: q,
      saleSizeUsd: ctx.sizeUsd,
      eps: a.params.eps,
      epsBasis: a.params.epsBasis,
      reference: ctx.referenceUsed,
      refPrice: a.params.refPrice,
      spotPrice: a.params.spotPrice,
      feeFactor: a.params.feeFactor,
      tau: a.params.tau,
      attribution: "address-level owners; unattributed and locked liquidity stays",
      quorum: Q,
      definition: "Q = min{k : R_k < q}, R_k = least executable depth (sold units, average net price ≥ tau) left after any k controllers withdraw everything they can; Q = null means R_n ≥ q.",
      tolerance: "R_k < q means R_k < q − 1e-9·q; a bin within a relative 1e-12 below τ counts as at τ",
      worstDepth: Array.from(dual.worstDepth),
      worstDepthUsd: Array.from(dual.worstDepth).slice(0, 26).map(usd),
      witness,
      minWithdrawnCapital: a.capital && {
        definition: "least total quote value (on the side the sale consumes) of controllers whose withdrawal stops the sale; each controller withdraws everything it can",
        quote: a.capital.quote,
        usd: a.capital.quote !== null && ctx.quoteUsd ? a.capital.quote * ctx.quoteUsd : null,
        exact: a.capital.exact,
        lower: a.capital.lower,
        coalition: a.capital.members.map((x) => ({ index: m.controllers.findIndex((c) => c.id === x.id), id: x.id, quoteValue: x.quoteValue })),
      },
    },
    strengthen,
    market: {
      note: "Bins in descending net price (quote per sold unit, pool and transfer fees applied). Capacity in sold UI units. fixed = capacity no controller can withdraw.",
      prices: Array.from(m.prices),
      fixed: Array.from(m.fixed),
      controllers: m.controllers.map((c) => ({ id: c.id, bins: Array.from(c.alloc.bins), caps: Array.from(c.alloc.caps) })),
    },
    evidence: {
      status: a.status,
      coverage: a.coverage,
      scenarios: a.scenarios.map((s) => ({ key: s.key, label: s.label, controllers: s.controllers, quorum: s.quorum ?? null })),
      robustness: a.robustness,
      sdkQuotes: a.verification && {
        source: "Meteora DLMM SDK swapQuote on the same bin arrays, at generation time",
        baseline: a.verification.baseline,
        counterfactual: a.verification.counterfactual.map((c) => ({ k: c.k, removed: (dual.coalitions[c.k] ?? []).map((i) => m.controllers[i].id), checks: c.checks })),
        decisive: a.verification.decisive,
      },
      referenceSensitivity: a.referenceSensitivity,
    },
    reproduce: "npx tsx scripts/verify-certificate.ts <this file>",
    integrity: "The sha256 digest shows the file was not edited after generation. It does not authenticate the snapshot: anyone can recompute a digest. Chain authenticity needs the accounts re-read at the recorded slots; protocol execution is not claimed.",
    snapshot: encodeSnapshot(snap),
    digest: "",
  };
  body.digest = certificateDigest(body);
  return body;
}

export type ExitCertificate = ReturnType<typeof exitCertificate>;
