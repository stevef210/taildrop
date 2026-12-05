/**
 * The pure part of scripts/matched-markets.ts: pairs of collector-panel pools with near-identical CoinGecko
 * reserve and executable depth in the as-of cycle whose Exit Quorum differs by at least 3× in every cycle
 * where both were read.
 *
 * Rows are deduplicated to one per pool × cycle with the rule every collector study uses (preferRow: newest
 * schema, then latest timestamp); before this, the last row read won, so a cycle collected twice during a
 * collector restart could contribute its older-schema row. `asOf` drops later cycles and `retrievedUntil`
 * drops rows whose capture completed later, so a published file can be rebuilt.
 */
import { preferRow, rowTimes } from "./collector-dataset.js";

export type MatchedRow = {
  schema: number; cycle: string; ts: string; pool: string; name?: string;
  ms?: number; captureStartedAt?: string; captureCompletedAt?: string;
  cg?: { reserveUsd?: number | null } | null;
  chain?: { hhi: number; top1: number; controllers: number } | null;
  eps?: Array<{ eps: number; Rk: number[]; RkUsd: number[]; naive1?: number; q: Array<{ usd: number; Q: number | null; margin?: number }> }>;
  error?: string;
};
export type Obs = { cycle: string; reserve: number; depth: number; q: number | null; margin: number; hhi: number; top1: number; controllers: number; worst1: number; naive1: number };
export type MatchedOptions = { sizeUsd: number; eps: number; tol: number; asOf?: string | null; retrievedUntil?: string | null };
export type Pair = { fragile: { pool: string; name: string } & Obs; resilient: { pool: string; name: string } & Obs; cycles: number; ratio: number; hhiGap: number };

const rank = (q: number | null) => (q === null ? 1e9 : q);

export function matchedMarkets(all: MatchedRow[], o: MatchedOptions) {
  const asOfT = o.asOf ? Date.parse(o.asOf) : Infinity;
  if (o.asOf && !Number.isFinite(asOfT)) throw new Error(`--cycle: not a time: ${o.asOf}`);
  const untilT = o.retrievedUntil ? Date.parse(o.retrievedUntil) : Infinity;
  if (o.retrievedUntil && !Number.isFinite(untilT)) throw new Error(`--retrieved-until: not a time: ${o.retrievedUntil}`);

  let rawRows = 0;
  const byKey = new Map<string, MatchedRow>();
  for (const r of all) {
    if (!r.chain || !r.eps || Date.parse(r.cycle) > asOfT) continue;
    if (untilT !== Infinity && !(rowTimes(r).tRetrieved <= untilT)) continue;
    rawRows++;
    const k = `${r.pool}|${r.cycle}`;
    if (preferRow(r, byKey.get(k))) byKey.set(k, r);
  }
  const rows = [...byKey.values()];

  const byPool = new Map<string, { name: string; obs: Map<string, Obs> }>();
  for (const r of rows) {
    const e = r.eps!.find((x) => Math.abs(x.eps - o.eps) < 1e-9);
    const q = e?.q.find((x) => x.usd === o.sizeUsd);
    if (!e || !q || !r.cg?.reserveUsd) continue;
    const p = byPool.get(r.pool) ?? byPool.set(r.pool, { name: r.name ?? r.pool, obs: new Map() }).get(r.pool)!;
    const unit = e.RkUsd[0] / Math.max(1e-12, e.Rk[0]);
    p.obs.set(r.cycle, {
      cycle: r.cycle, reserve: r.cg.reserveUsd, depth: e.RkUsd[0], q: q.Q, margin: q.margin as number, hhi: r.chain!.hhi, top1: r.chain!.top1,
      controllers: r.chain!.controllers, worst1: e.RkUsd[1] ?? 0, naive1: (e.naive1 ?? NaN) * unit,
    });
  }
  const cycles = [...new Set(rows.map((r) => r.cycle))].sort();
  // the as-of cycle as the rows name it (an --cycle spelled differently still matches by time)
  const latest = o.asOf ? cycles.find((c) => Date.parse(c) === asOfT) ?? new Date(asOfT).toISOString() : cycles.at(-1)!;
  const close = (a: number, b: number) => Math.abs(a - b) / Math.max(a, b) <= o.tol;
  // in order of first appearance in the rows read, as before (ties in the pair ranking keep this order)
  const pools = [...byPool.entries()].filter(([, p]) => p.obs.has(latest));
  const pairs: Pair[] = [];
  for (let i = 0; i < pools.length; i++) for (let j = i + 1; j < pools.length; j++) {
    const [a, A] = pools[i], [b, B] = pools[j];
    const la = A.obs.get(latest)!, lb = B.obs.get(latest)!;
    if (!close(la.reserve, lb.reserve) || !close(la.depth, lb.depth)) continue;
    if (la.depth < o.sizeUsd || lb.depth < o.sizeUsd) continue; // both can take the sale today
    const shared = [...A.obs.keys()].filter((c) => B.obs.has(c));
    const [lo, hi] = rank(la.q) <= rank(lb.q) ? [a, b] : [b, a];
    const L = byPool.get(lo)!, H = byPool.get(hi)!;
    // must hold in every shared cycle: the fragile pool stays strictly lower, by a factor of at least 3
    const holds = shared.every((c) => { const x = L.obs.get(c)!, y = H.obs.get(c)!; return rank(x.q) < rank(y.q) && rank(y.q) >= 3 * Math.max(1, rank(x.q)); });
    if (!holds || shared.length < 2) continue;
    const x = L.obs.get(latest)!, y = H.obs.get(latest)!;
    pairs.push({
      fragile: { pool: lo, name: L.name, ...x }, resilient: { pool: hi, name: H.name, ...y }, cycles: shared.length,
      ratio: rank(y.q) / Math.max(1, rank(x.q)), hhiGap: Math.abs(x.hhi - y.hhi),
    });
  }
  // most persuasive first: smallest HHI gap among large quorum gaps (not "just concentration"), then biggest gap
  pairs.sort((p, q) => q.ratio - p.ratio || p.hhiGap - q.hhiGap);
  const inverted = pairs.filter((p) => p.fragile.hhi <= p.resilient.hhi && p.fragile.top1 <= p.resilient.top1);
  return { latest, pools: pools.length, pairs, inverted, rawRows, duplicatesDropped: rawRows - rows.length };
}
