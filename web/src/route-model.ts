/**
 * What the Market & venues tab's route section says about each route result (audit Dec 4, P0).
 * Only the DLMM-only route is a conditional bound: its second leg is exact from chain and every other
 * venue is left out, so its depth is a lower bound and its quorum at most the true one, under the
 * model. The all-venue route approximates other AMMs as constant product, which can err either way:
 * an approximate scenario, never a bound. A route with no supported venue is not evaluated, and a
 * curve that never fails within the withdrawals tried says only that. No React, so tests run it.
 */

/** api.ts QuorumResultLite / RouteResult, the fields read here (kept local so tests import this file directly) */
type QuorumResultLite =
  | { kind: "finite"; value: number }
  | { kind: "infinite"; controllers: number }
  | { kind: "beyond-budget"; evaluatedThrough: number }
  | { kind: "not-evaluated"; reason: string };
interface RouteScenarioLite { quorum: number | null; quorumResult?: QuorumResultLite }
interface RouteResult {
  kMax: number; noSettlementRoute?: boolean;
  direct: { quorum: number | null; quorumResult?: QuorumResultLite };
  scenarios?: { dlmm: RouteScenarioLite; allVenues: RouteScenarioLite };
}

export interface RouteVerdict { key: "direct" | "dlmm" | "all" | "none"; label: string; value: string; sub: string }

function quorumValue(q: QuorumResultLite | undefined, quorum: number | null, kMax: number, finitePrefix: string): { value: string; beyond: boolean } {
  const kind = q?.kind ?? (quorum === null ? "beyond-budget" : "finite");
  if (kind === "finite") return { value: `${finitePrefix}${q && q.kind === "finite" ? q.value : quorum}`, beyond: false };
  if (kind === "infinite") return { value: "∞", beyond: false };
  if (kind === "not-evaluated") return { value: "not evaluated", beyond: false };
  return { value: `> ${q && q.kind === "beyond-budget" ? q.evaluatedThrough : kMax}`, beyond: true };
}

export function routeVerdicts(r: RouteResult, qsym: string): RouteVerdict[] {
  const out: RouteVerdict[] = [];
  const d = quorumValue(r.direct.quorumResult, r.direct.quorum, r.kMax, "");
  out.push({ key: "direct", label: `Exit Quorum, ${qsym} treated as settled`, value: d.value, sub: "this pool alone, as on every other tab" });
  if (r.noSettlementRoute || !r.scenarios) {
    out.push({ key: "none", label: "Route to settlement", value: "not evaluated", sub: `no supported venue turns ${qsym} into SOL, USDC or USDT; not a quorum of 0` });
    return out;
  }
  const n = r.kMax;
  const beyond = `no failure found within the ${n} withdrawal${n === 1 ? "" : "s"} tried`;
  const dl = quorumValue(r.scenarios.dlmm.quorumResult, r.scenarios.dlmm.quorum, n, "≤ ");
  out.push({
    key: "dlmm", label: "Route to settlement, DLMM only: bound", value: dl.value,
    sub: dl.beyond ? `${beyond}; second leg on Meteora DLMM pools only, exact from chain`
      : `conditional lower bound on route depth (second leg on Meteora DLMM pools, exact from chain; other venues left out), so at most the true quorum under this model`,
  });
  const al = quorumValue(r.scenarios.allVenues.quorumResult, r.scenarios.allVenues.quorum, n, "≈ ");
  out.push({
    key: "all", label: "Route to settlement, all venues: approximate", value: al.value,
    sub: `${al.beyond ? `${beyond}; ` : ""}other AMMs approximated as constant product, which can over- or underestimate depth: not a bound`,
  });
  return out;
}
