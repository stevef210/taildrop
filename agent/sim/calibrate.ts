/**
 * Phase 3 calibration (spec §13): simulated fills vs the Meteora SDK's swapQuote on live snapshots, 25 quotes per
 * side, on every watchlist pool; pass = every quote within 1e-4 relative.
 *
 *   npx tsx agent/sim/calibrate.ts --run <undertow.sqlite> <runId>   pools from an observe run's config (read-only)
 *   npx tsx agent/sim/calibrate.ts --pools <addr,addr,...>
 *   npx tsx agent/sim/calibrate.ts --report                          rewrite CALIBRATION.md from calibration.json
 *
 * One snapshot load per pool (one getProgramAccounts plus account reads), run once, not on a loop. The connection
 * goes through the read-only guard (agent/sim/rpc-guard.ts) at background priority with few retries, and the run
 * stops after rate limiting (HTTP 429) on two pools in a row. RPC: UNDERTOW_RPC_URL if set (never printed or
 * stored), else the public mainnet endpoint. Writes agent/sim/calibration/calibration.json and CALIBRATION.md.
 *
 * Read-only and paper only: nothing here signs or sends a transaction.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildMarket } from "../../src/model/build.js";
import { totalCapacity } from "../../src/engine/quorum.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import { fromSnapshot, snapshotSec } from "./pool.js";
import { swapExactIn } from "./swap.js";
import { liveSdkQuote } from "./sdk-replay.js";
import { snapshotHash } from "./branches.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, "calibration");
const JSON_OUT = path.join(OUT, "calibration.json");
const TOL = 1e-4;
const N = 25;

interface Quote { side: "sellX" | "sellY"; amountIn: string; simOut: string; sdkOut: string; dRaw: string; rel: number | null; simFilled: boolean; sdkFilled: boolean; bins: number; ok: boolean }
interface PoolResult { pool: string; status: "ok" | "error"; error?: string; fetchedAt?: string; slot?: number; contentHash?: string; pair?: string; attempts?: number; quotes: Quote[] }

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };

/** N log-spaced sizes over 0.05 %..95 % of the side's sellable capacity (all fillable on the static model). */
function sizes(snap: PoolSnapshot, side: "sellX" | "sellY"): bigint[] {
  const b = buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec: snapshotSec(snap) });
  const total = totalCapacity(b.market).reduce((a, x) => a + x, 0);
  if (!(total > 0)) return [];
  const lo = Math.log(total * 0.0005), hi = Math.log(total * 0.95);
  const xs = Array.from({ length: N }, (_, i) => BigInt(Math.floor(Math.exp(lo + ((hi - lo) * i) / (N - 1)) * 10 ** b.soldToken.decimals)));
  return [...new Set(xs.filter((x) => x > 0n).map(String))].map(BigInt);
}

function quotes(snap: PoolSnapshot & { dlmm: any; binArrayAccounts: any }): Quote[] {
  const pool = fromSnapshot(snap);
  const nowSec = snapshotSec(snap);
  const out: Quote[] = [];
  for (const side of ["sellX", "sellY"] as const) {
    const sfy = side === "sellX";
    for (const x of sizes(snap, side)) {
      const sim = swapExactIn(pool, sfy, x, nowSec);
      const q = liveSdkQuote(snap.dlmm, snap.binArrayAccounts, sfy, x, nowSec);
      const sdkFilled = !q.noFill && q.consumedIn >= x;
      const d = sim.received - q.outAmount;
      const rel = q.outAmount > 0n ? Math.abs(Number(d)) / Number(q.outAmount) : sim.received === 0n ? 0 : null;
      out.push({ side, amountIn: x.toString(), simOut: sim.received.toString(), sdkOut: q.outAmount.toString(), dRaw: d.toString(), rel, simFilled: sim.filled, sdkFilled, bins: sim.steps.length, ok: sim.filled === sdkFilled && rel !== null && rel <= TOL });
    }
  }
  return out;
}

async function poolsToRun(): Promise<{ pools: string[]; source: string }> {
  const run = process.argv.indexOf("--run");
  if (run >= 0) {
    const db = process.argv[run + 1], id = process.argv[run + 2];
    const { DatabaseSync } = await import("node:sqlite");
    const h = new DatabaseSync(db, { readOnly: true });
    const r = h.prepare("SELECT config_json FROM runs WHERE id = ?").get(id) as any;
    h.close();
    if (!r) throw new Error(`run ${id} not found`);
    const pools = JSON.parse(r.config_json).pools as string[];
    if (!Array.isArray(pools) || !pools.length) throw new Error(`run ${id} has no pool list in its config`);
    return { pools, source: `observe run ${id}` };
  }
  const list = arg("--pools");
  if (list) return { pools: list.split(",").map((s) => s.trim()).filter(Boolean), source: "--pools" };
  throw new Error("give --run <db> <runId> or --pools <a,b,...>");
}

function report() {
  const j = JSON.parse(fs.readFileSync(JSON_OUT, "utf8"));
  const res: PoolResult[] = j.pools;
  const all = res.flatMap((p) => p.quotes);
  const worst = all.reduce((m, q) => Math.max(m, q.rel ?? Infinity), 0);
  const maxRaw = all.reduce((m, q) => { const d = BigInt(q.dRaw); return d < 0n ? (-d > m ? -d : m) : d > m ? d : m; }, 0n);
  const okPools = res.filter((p) => p.status === "ok");
  const pass = okPools.filter((p) => p.quotes.length && p.quotes.every((q) => q.ok));
  const perSide = (p: PoolResult, s: string) => p.quotes.filter((q) => q.side === s).length;
  const md = `# Undertow simulator calibration (live)

Generated by \`npx tsx agent/sim/calibrate.ts\` on ${j.at}. Pools: ${j.source} (${res.length}). RPC: ${j.rpc}.
Criterion (spec §13, Phase 3): every quote within ${TOL} relative of the Meteora SDK's \`swapQuote\` on the same
live snapshot, ${N} quotes per side, on every watchlist pool; fill/no-fill must agree.

**Result: ${pass.length} of ${res.length} pools pass${res.length - okPools.length ? `, ${res.length - okPools.length} could not be read` : ""}.** ${all.length} quotes, ${all.filter((q) => q.ok).length} within tolerance; worst relative error ${worst === 0 ? "0" : worst.toExponential(2)}, largest difference ${maxRaw} raw units.

Sizes: ${N} log-spaced points from 0.05 % to 95 % of each side's sellable capacity. A side with no capacity has no quotes.
The simulator reads the decoded bins; the SDK quotes on the pool's real BinArray accounts from the same read, at the same pinned time.

| pool | pair | read at | slot | sellX quotes | sellY quotes | max rel | max raw | pass |
|---|---|---|---|---|---|---|---|---|
${res.map((p) => {
    if (p.status !== "ok") return `| ${p.pool} | – | – | – | – | – | – | – | read failed: ${(p.error ?? "").slice(0, 80)} |`;
    const r = p.quotes.reduce((m, q) => Math.max(m, q.rel ?? Infinity), 0);
    const raw = p.quotes.reduce((m, q) => { const d = BigInt(q.dRaw); const a = d < 0n ? -d : d; return a > m ? a : m; }, 0n);
    return `| ${p.pool} | ${p.pair} | ${p.fetchedAt} | ${p.slot} | ${perSide(p, "sellX")} | ${perSide(p, "sellY")} | ${r === 0 ? "0" : r.toExponential(2)} | ${raw} | ${p.quotes.length && p.quotes.every((q) => q.ok) ? "yes" : "NO"} |`;
  }).join("\n")}
`;
  fs.writeFileSync(path.join(OUT, "CALIBRATION.md"), md);
  console.log(`pools ${res.length}, pass ${pass.length}, quotes ${all.length}, worst rel ${worst}, max raw ${maxRaw}`);
}

if (process.argv.includes("--report")) { report(); process.exit(0); }

const { pools, source } = await poolsToRun();
const { createConnection, withRpcPriority } = await import("../../src/data/rpc.js");
const { loadPoolSnapshot } = await import("../../src/data/meteora.js");
const { guardConnection } = await import("./rpc-guard.js");
const url = process.env.UNDERTOW_RPC_URL ?? "https://api.mainnet-beta.solana.com";
const rpcLabel = process.env.UNDERTOW_RPC_URL ? "UNDERTOW_RPC_URL (not recorded)" : "public mainnet-beta";
const { conn, stats } = createConnection(url, { maxRetries: 2 }) as any;
guardConnection(conn);

const results: PoolResult[] = [];
let limitedInARow = 0;
for (const addr of pools) {
  const before = stats.rateLimited;
  try {
    const snap: any = await withRpcPriority("background", () => loadPoolSnapshot(conn, addr));
    const q = quotes(snap);
    results.push({ pool: addr, status: "ok", fetchedAt: snap.fetchedAt, slot: snap.slots.pair, contentHash: snapshotHash(snap), pair: `${snap.tokenX.symbol ?? snap.tokenX.mint.slice(0, 4)}/${snap.tokenY.symbol ?? snap.tokenY.mint.slice(0, 4)}`, attempts: snap.attempts, quotes: q });
    console.error(`${addr}: ${q.length} quotes, ${q.filter((x) => !x.ok).length} outside tolerance`);
  } catch (e) {
    results.push({ pool: addr, status: "error", error: (e as Error).message.slice(0, 200), quotes: [] });
    console.error(`${addr}: ${(e as Error).message.slice(0, 200)}`);
  }
  limitedInARow = stats.rateLimited > before ? limitedInARow + 1 : 0;
  if (limitedInARow >= 2) { console.error("rate limited on two pools in a row: stopping"); break; }
}
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(JSON_OUT, JSON.stringify({ generatedBy: "agent/sim/calibrate.ts", at: new Date().toISOString(), source, rpc: rpcLabel, requested: pools, rpcRequests: stats.requests, rateLimited: stats.rateLimited, pools: results }, null, 1) + "\n");
report();
