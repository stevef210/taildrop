/**
 * The pure part of scripts/panel-latest.ts: pick a complete collector cycle and turn its rows into the
 * ranked table that reports/panel-latest.json holds (GET /api/panel-latest, the landing tiles, the ticker,
 * TailFacts and the Discoveries peers).
 *
 * Reproducibility: by default the newest complete cycle is used, so a later run gives a later table. To
 * rebuild a published file, pin it: `--cycle <its cycle>` (the cycle) and `--retrieved-until <time>` (only
 * rows whose capture had completed by then, in case the cycle was collected again later). The file records
 * what it was built from in `source`.
 *
 * One row per pool: newest schema, then the latest timestamp (preferRow, the TD-05 rule every collector
 * study uses).
 */
import { preferRow, rowTimes } from "./collector-dataset.js";

export type PanelRow = {
  schema: number; cycle: string; ts: string; pool: string; name: string;
  ms?: number; captureStartedAt?: string; captureCompletedAt?: string;
  cg?: { reserveUsd?: number | null };
  chain?: { hhi: number; controllers: number };
  eps?: Array<{ eps: number; Rk: number[]; RkUsd: number[] | null; naiveK?: number[]; q: Array<{ usd: number; Q: number | null }> }>;
  error?: string;
};
export type CollectorStatus = { state?: string; lastCycle?: string };

/** daily pool files the run reads: the newest `days`, or, with a pinned cycle, its UTC day and the next (a cycle's rows can run past midnight) */
export function panelFiles(files: string[], days: number, cycle?: string | null): string[] {
  const daily = files.filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
  if (!cycle) return daily.slice(-Math.max(2, days));
  const t = Date.parse(cycle);
  if (!Number.isFinite(t)) throw new Error(`--cycle: not a time: ${cycle}`);
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const want = new Set([day(t), day(t + 86_400_000)]);
  return daily.filter((f) => want.has(f.slice(0, 10)));
}

/** completed cycles: every cycle but the newest, and the newest too once the collector reports itself idle after it */
export function completeCycles(cycles: string[], status: CollectorStatus): string[] {
  const s = [...new Set(cycles)].sort();
  return s.filter((c, i) => i < s.length - 1 || (status.state === "idle" && !!status.lastCycle && status.lastCycle >= c));
}

/**
 * The cycle a run uses: the pinned one (it must be complete: a later cycle exists in the rows read, or the
 * collector reported itself idle after it), else the newest complete cycle.
 */
export function pickCycle(cycles: string[], status: CollectorStatus, pinned?: string | null): string {
  const complete = completeCycles(cycles, status);
  if (pinned) {
    const want = new Date(Date.parse(pinned)).toISOString();
    const hit = complete.find((c) => Date.parse(c) === Date.parse(want));
    if (!hit) throw new Error(cycles.some((c) => Date.parse(c) === Date.parse(want)) ? `cycle ${want} is not complete in the rows read` : `no rows for cycle ${want}`);
    return hit;
  }
  const c = complete.at(-1);
  if (!c) throw new Error("no complete collector cycle yet");
  return c;
}

export type PanelLatestOptions = {
  sizeUsd: number; eps: number;
  /** pin the cycle (ISO time); default: the newest complete one */
  cycle?: string | null;
  /** only rows whose capture completed by this time (ISO); rows without a retrieval time are dropped then */
  retrievedUntil?: string | null;
};

export function panelLatest(rows: PanelRow[], status: CollectorStatus, opts: PanelLatestOptions, files: string[] = []) {
  const until = opts.retrievedUntil ? Date.parse(opts.retrievedUntil) : Infinity;
  if (opts.retrievedUntil && !Number.isFinite(until)) throw new Error(`--retrieved-until: not a time: ${opts.retrievedUntil}`);
  // completeness is judged on every row read (a later cycle has started); the retrieval cut-off only
  // limits which rows of the chosen cycle are used
  const cycle = pickCycle(rows.map((r) => r.cycle), status, opts.cycle);
  const usable = rows.filter((r) => until === Infinity || rowTimes(r).tRetrieved <= until);

  const best = new Map<string, PanelRow>();
  let inCycle = 0;
  for (const r of usable) {
    if (r.cycle !== cycle) continue;
    inCycle++;
    if (preferRow(r, best.get(r.pool))) best.set(r.pool, r);
  }

  const SIZE = opts.sizeUsd, EPS = opts.eps;
  const pools = [...best.values()].map((r) => {
    const e = r.eps?.find((x) => Math.abs(x.eps - EPS) < 1e-9);
    const q = e?.q.find((x) => x.usd === SIZE);
    if (r.error || !r.chain || !e || !q || !e.RkUsd) return { pool: r.pool, name: r.name, reserveUsd: r.cg?.reserveUsd ?? null, error: r.error ?? "no result at this sale and tolerance" };
    const unit = e.RkUsd[0] / Math.max(1e-300, e.Rk[0]); // USD per sold unit, as the collector priced it
    const size = SIZE / unit;
    // largest-LP stress test: remove the k LPs with the most sell-side liquidity at bin prices (schema 3 rows only)
    let largestLpQ: number | null | undefined;
    if (e.naiveK && Number.isFinite(unit) && unit > 0) {
      const k = e.naiveK.findIndex((x) => x < size);
      largestLpQ = k < 0 ? null : k;
    }
    return {
      pool: r.pool, name: r.name,
      reserveUsd: r.cg?.reserveUsd ?? null,
      depthUsd: e.RkUsd[0],
      worst1Usd: e.RkUsd[1] ?? null,
      q: q.Q,
      /** k searched by the collector; Q (or the largest-LP Q) of null means no break within this many exits */
      kMax: e.Rk.length - 1,
      ...(largestLpQ !== undefined ? { largestLpQ } : {}),
      hhi: r.chain.hhi,
      controllers: r.chain.controllers,
    };
  });

  const rank = (q: number | null | undefined) => (q === undefined ? 2e9 : q === null ? 1e9 : q);
  // stable sort: ties keep the order in which pools first appear in the rows read, as before
  pools.sort((a, b) => ("error" in a ? 1 : 0) - ("error" in b ? 1 : 0) || rank("q" in a ? a.q : undefined) - rank("q" in b ? b.q : undefined) || (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0));

  return {
    cycle, sizeUsd: SIZE, eps: EPS, pools,
    /** what the table was built from, so a later run can rebuild it (scripts/panel-latest.ts --cycle / --retrieved-until) */
    source: { files, pinnedCycle: !!opts.cycle, retrievedUntil: opts.retrievedUntil ?? null, rowsInCycle: inCycle, duplicatesDropped: inCycle - best.size },
  };
}
