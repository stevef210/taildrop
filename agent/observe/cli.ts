/**
 * Undertow observer CLI (read-only market observation; paper research only).
 *
 *   npx tsx agent/observe/cli.ts --pools <a,b,…> [--cycles 2] [--cadence 120]
 *   npx tsx agent/observe/cli.ts --discover 3 --cycles 2 --cadence 120
 *   npx tsx agent/observe/cli.ts --discover-to <file.json> --n 25    choose a watchlist once and freeze it to a file
 *   npx tsx agent/observe/cli.ts --pools-file <file.json> --align --cadence 1800 --until <iso> --on-day-cap skip …
 *
 * Options: --db <file> (default agent/data/undertow.sqlite or UNDERTOW_DB), --max-rpc <n> (400),
 * --max-cg <n> (60), --max-minutes <n> (30), --max-pools <n> (8), --no-anatomy (skip expensive features),
 * --no-keep (do not keep snapshots), --kill-file <path>.
 * Per-UTC-day caps, shared by every run on the same store: --day-gpa <n> (10000 getProgramAccounts),
 * --day-rpc <n> (50000 other RPC requests), --day-cg <n> (5000 CoinGecko calls); --on-day-cap stop|skip (stop).
 * Long runs: --align (cycles on multiples of the cadence, UTC; missed slots recorded), --offset <sec> (aligned slots
 * start this long after each multiple, e.g. 900 for :15/:45 with --cadence 1800), --until <iso> (end time).
 * Stop it: Ctrl-C, or create the kill file (default agent/data/KILL), or set UNDERTOW_KILL=1.
 * RPC_URL and COINGECKO_API_KEY come from the environment / .env (never printed).
 *
 * A frozen watchlist file holds pool addresses only (no CoinGecko figures): { frozenAt, codeCommit, criteria, pools }.
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { openStore } from "../store/db.js";
import { codeCommit } from "../store/provenance.js";
import { runObserver, liveSources, DEFAULT_CAPS, DEFAULT_DAILY_CAPS } from "./loop.js";

const args = process.argv.slice(2);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const num = (n: string, d: number) => { const v = val(n); return v === undefined ? d : Number(v); };

if (val("discover-to")) {
  const file = path.resolve(val("discover-to")!);
  const n = num("n", 25);
  if (fs.existsSync(file)) { console.error(`${file} exists: a frozen watchlist is never overwritten`); process.exit(2); }
  const found = await liveSources().discover!(n);
  const out = {
    frozenAt: new Date().toISOString(), codeCommit: codeCommit(),
    criteria: `CoinGecko discoverCohort (Meteora pools, reserve $10k-$2M, up to 2 pages), owner checked on chain (DLMM program only), first ${n} in CoinGecko's order`,
    pools: found.map((p) => p.address),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
  console.log(`froze ${out.pools.length} pools to ${file}`);
  process.exit(0);
}

let pools = val("pools")?.split(",").map((s) => s.trim()).filter(Boolean);
if (val("pools-file")) {
  const j = JSON.parse(fs.readFileSync(val("pools-file")!, "utf8"));
  pools = Array.isArray(j) ? j : j.pools;
}
const discover = val("discover") ? Number(val("discover")) : undefined;
if (!pools?.length && !discover) {
  console.error("pass --pools <a,b,…>, --pools-file <file> or --discover <n>");
  process.exit(2);
}
const onDay = val("on-day-cap") ?? "stop";
if (onDay !== "stop" && onDay !== "skip") { console.error("--on-day-cap stop|skip"); process.exit(2); }
const until = val("until") ? Date.parse(val("until")!) : undefined;
if (until !== undefined && !Number.isFinite(until)) { console.error("--until <iso time>"); process.exit(2); }

const store = openStore(val("db"));
const ac = new AbortController();
process.on("SIGINT", () => { console.log("SIGINT: stopping before the next pool"); ac.abort(); });
process.on("SIGTERM", () => ac.abort());

const summary = await runObserver({
  store, pools, discover,
  cadenceSec: num("cadence", 300),
  caps: {
    maxCycles: num("cycles", 1), maxPools: num("max-pools", DEFAULT_CAPS.maxPools), maxRpcRequests: num("max-rpc", DEFAULT_CAPS.maxRpcRequests),
    maxCgCalls: num("max-cg", DEFAULT_CAPS.maxCgCalls), maxRunMs: num("max-minutes", 30) * 60_000, maxCost: args.includes("--no-anatomy") ? "medium" : "expensive",
  },
  dailyCaps: { gpa: num("day-gpa", DEFAULT_DAILY_CAPS.gpa), rpcOther: num("day-rpc", DEFAULT_DAILY_CAPS.rpcOther), cg: num("day-cg", DEFAULT_DAILY_CAPS.cg) },
  onDailyCap: onDay,
  align: args.includes("--align"),
  offsetSec: num("offset", 0),
  until,
  keepSnapshots: !args.includes("--no-keep"),
  killFile: val("kill-file"),
  signal: ac.signal,
});
console.log(JSON.stringify(summary, null, 2));
store.close();
process.exit(summary.status === "failed" ? 1 : 0);
