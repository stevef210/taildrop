/**
 * Undertow observer CLI (read-only market observation; paper research only).
 *
 *   npx tsx agent/observe/cli.ts --pools <a,b,…> [--cycles 2] [--cadence 120]
 *   npx tsx agent/observe/cli.ts --discover 3 --cycles 2 --cadence 120
 *
 * Options: --db <file> (default agent/data/undertow.sqlite or UNDERTOW_DB), --max-rpc <n> (400),
 * --max-cg <n> (60), --max-minutes <n> (30), --max-pools <n> (8), --no-anatomy (skip expensive features),
 * --no-keep (do not keep snapshots), --kill-file <path>.
 * Per-UTC-day caps, shared by every run on the same store: --day-gpa <n> (10000 getProgramAccounts),
 * --day-rpc <n> (50000 other RPC requests), --day-cg <n> (5000 CoinGecko calls).
 * Stop it: Ctrl-C, or create the kill file (default agent/data/KILL), or set UNDERTOW_KILL=1.
 * RPC_URL and COINGECKO_API_KEY come from the environment / .env (never printed).
 */
import "dotenv/config";
import { openStore } from "../store/db.js";
import { runObserver, DEFAULT_CAPS, DEFAULT_DAILY_CAPS } from "./loop.js";

const args = process.argv.slice(2);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const num = (n: string, d: number) => { const v = val(n); return v === undefined ? d : Number(v); };

const pools = val("pools")?.split(",").map((s) => s.trim()).filter(Boolean);
const discover = val("discover") ? Number(val("discover")) : undefined;
if (!pools?.length && !discover) {
  console.error("pass --pools <a,b,…> or --discover <n>");
  process.exit(2);
}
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
  keepSnapshots: !args.includes("--no-keep"),
  killFile: val("kill-file"),
  signal: ac.signal,
});
console.log(JSON.stringify(summary, null, 2));
store.close();
process.exit(summary.status === "failed" ? 1 : 0);
