/**
 * The latest complete collector cycle as a small ranked table, for the landing page
 * (served by GET /api/panel-latest, so the tiles are filled before any live scan).
 *
 *   npx tsx scripts/panel-latest.ts [--size 2000] [--eps 0.05] [--days 2]
 * Reads the newest --days daily files of data/collector/*.jsonl, writes reports/panel-latest.json.
 *
 * One row per pool: if a pool was written twice in the cycle, the newest schema wins, then the
 * latest timestamp. Only collector fields are used (reserve, depth, worst-exit depth, Q, the
 * largest-LP Q and HHI): no predictive study, no raw CoinGecko holder data.
 */
import fs from "node:fs";
import path from "node:path";

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const SIZE = Number(arg("size", "2000")), EPS = Number(arg("eps", "0.05"));
const dir = "data/collector";
const out = "reports/panel-latest.json";

type Row = { schema: number; cycle: string; ts: string; pool: string; name: string; cg?: { reserveUsd?: number | null }; chain?: { hhi: number; controllers: number }; eps?: Array<{ eps: number; Rk: number[]; RkUsd: number[] | null; naiveK?: number[]; q: Array<{ usd: number; Q: number | null }> }>; error?: string };

// Only the newest daily files: the latest complete cycle is at most a day old with a 30-minute cadence, and
// the second file covers a cycle that started before midnight UTC. Reading every day would grow without bound.
const DAYS = Math.max(2, Number(arg("days", "2")));
const rows: Row[] = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().slice(-DAYS).flatMap((f) =>
  fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as Row]; } catch { return []; } }));
if (!rows.length) throw new Error(`no collector rows in ${dir}`);

// A cycle is complete once a later cycle has started, or the collector reports itself idle after it.
let status: { state?: string; lastCycle?: string } = {};
try { status = JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8")); } catch { /* no status file */ }
const cycles = [...new Set(rows.map((r) => r.cycle))].sort();
const complete = cycles.filter((c, i) => i < cycles.length - 1 || (status.state === "idle" && !!status.lastCycle && status.lastCycle >= c));
const cycle = complete.at(-1);
if (!cycle) throw new Error("no complete collector cycle yet");

const best = new Map<string, Row>();
for (const r of rows) {
  if (r.cycle !== cycle) continue;
  const b = best.get(r.pool);
  if (!b || r.schema > b.schema || (r.schema === b.schema && r.ts > b.ts)) best.set(r.pool, r);
}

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
pools.sort((a, b) => ("error" in a ? 1 : 0) - ("error" in b ? 1 : 0) || rank("q" in a ? a.q : undefined) - rank("q" in b ? b.q : undefined) || (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0));

const result = { cycle, sizeUsd: SIZE, eps: EPS, generatedAt: new Date().toISOString(), pools };
fs.mkdirSync("reports", { recursive: true });
fs.writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
const ok = pools.filter((p) => !("error" in p));
console.log(`${out}: cycle ${cycle}, ${ok.length} pools (${pools.length - ok.length} failed)`);
