/**
 * The live runner: ticks and marks on the observer's store at fixed slots (Phase 4, the 14-day audit-chain run).
 *
 *   npx tsx agent/runner/live.ts --store <undertow.sqlite> --pools-file <watchlist.json> --until <ISO>
 *        [--offset-min 20] [--seed undertow-live-1] [--grace-min 20] [--once] [--at <slot ISO>]
 *
 * It runs next to the observer (agent/observe/soak.ps1 with the same --store), as its own process; agent/runner/live.ps1
 * keeps it running. Each slot (:offset and :offset+30, UTC) it ticks at the slot time and then marks at the same time.
 * Both read only observations with available_at ≤ the slot time, so the slot's decisions are the ones a replay of the
 * store gives (agent/runner/replay.ts), whenever the process actually ran them. Each tick and each mark is one
 * transaction with its audit link (StoreLedger.commit), so a crash leaves no partial tick and no unaudited rows.
 *
 * After a restart it skips every slot at or before the store's last tick (no slot is decided twice) and catches up the
 * current slot only if it began at most --grace-min ago; older missed slots stay missed (the observer missed them too).
 * agent/data/KILL stops it: the slot that sees the file is written as a kill-switch tick (every decision rejected by
 * the kill-switch gate), then the process ends; a KILL file that appears between slots ends it without a tick.
 * --once runs one slot and exits; --at <ISO> runs that one slot now (smoke tests on a store copy).
 *
 * Paper only: no key, no signing, no transaction; RPC is not used at all (the observer reads the chain).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openStore } from "../store/db.js";
import { EXPERIMENT_ID, Runner } from "./runner.js";
import { StoreSource } from "./source.js";
import { STRATEGIES } from "./strategies.js";
import { StoreLedger } from "./store-ledger.js";

const SLOT_MS = 30 * 60_000;

/**
 * The next slot to run, in ms: the current slot if it began at most `graceMs` ago and is after the last stored tick,
 * else the first slot after both now and the last stored tick. Slots are at `offsetMin` and `offsetMin + 30` past
 * each UTC hour.
 */
export function nextSlot(nowMs: number, lastTickAt: string | null, offsetMin: number, graceMs: number): number {
  const off = (offsetMin % 30) * 60_000;
  const last = lastTickAt ? Date.parse(lastTickAt) : -Infinity;
  const current = Math.floor((nowMs - off) / SLOT_MS) * SLOT_MS + off; // the latest slot ≤ now
  if (current > last && nowMs - current <= graceMs) return current;
  let s = current + SLOT_MS;
  while (s <= last) s += SLOT_MS;
  return s;
}

/** Pool addresses from a watchlist file: a list of addresses, or { pools: [address | { address | pool }] }. */
export function watchlistPools(file: string): string[] {
  const wl = JSON.parse(fs.readFileSync(file, "utf8"));
  return (wl.pools ?? wl).map((p: any) => (typeof p === "string" ? p : p.address ?? p.pool));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const arg = (k: string, d?: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
  const storePath = arg("--store"), poolsFile = arg("--pools-file"), untilIso = arg("--until");
  if (!storePath || !poolsFile || !untilIso) throw new Error("--store, --pools-file and --until are required");
  const until = Date.parse(untilIso);
  if (!Number.isFinite(until)) throw new Error(`--until ${untilIso} is not a time`);
  const offsetMin = Number(arg("--offset-min", "20")), graceMs = Number(arg("--grace-min", "20")) * 60_000;
  const seed = arg("--seed", "undertow-live-1")!;
  const atIso = arg("--at");
  const once = process.argv.includes("--once") || atIso !== undefined;
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const killFile = path.join(repo, "agent", "data", "KILL");

  const store = openStore(storePath, { commit: process.env.UNDERTOW_COMMIT ?? "live" });
  const pools = watchlistPools(poolsFile);
  const runId = store.beginRun("runner", { live: true, store: path.basename(storePath), poolsFile: path.basename(poolsFile), until: untilIso, offsetMin, seed, experimentId: EXPERIMENT_ID });
  const prov = { source: "runner", run_id: runId };
  const runner = new Runner({ runId, experimentId: EXPERIMENT_ID, seed, pools, strategies: STRATEGIES, killSwitch: () => fs.existsSync(killFile) }, new StoreSource(store), new StoreLedger(store, prov));
  // refuses (throws) when this id is registered with another design: a design change needs a new experiment id
  store.registerExperiment({ id: EXPERIMENT_ID, design: runner.design() }, prov);
  const log = (x: unknown) => console.log(JSON.stringify({ at: new Date().toISOString(), ...(x as object) }));
  log({ event: "start", runId, experiment: EXPERIMENT_ID, pools: pools.length, until: untilIso, offsetMin });

  let status: "ok" | "killed" | "failed" = "ok";
  try {
    for (;;) {
      const last = (store.db.prepare("SELECT max(tick_at) AS t FROM ticks").get() as any)?.t ?? null;
      const slot = atIso !== undefined ? Date.parse(atIso) : nextSlot(Date.now(), last, offsetMin, graceMs);
      if (!Number.isFinite(slot)) throw new Error(`--at ${atIso} is not a time`);
      if (last !== null && slot <= Date.parse(last)) throw new Error(`slot ${new Date(slot).toISOString()} is not after the store's last tick ${last}`);
      if (slot >= until) { log({ event: "until reached" }); break; }
      while (Date.now() < slot && !fs.existsSync(killFile)) await sleep(Math.min(60_000, slot - Date.now()));
      if (Date.now() < slot) { status = "killed"; log({ event: "kill file present: stopping before the slot" }); break; }
      const t = new Date(slot).toISOString();
      const t0 = Date.now();
      const tk = runner.tick(t);
      const marked = runner.mark(t);
      log({ event: "slot", t, ...tk, marked, ms: Date.now() - t0 });
      if (fs.existsSync(killFile)) { status = "killed"; log({ event: "kill file present: stopping" }); break; }
      if (once) break;
    }
  } catch (e) {
    status = "failed";
    throw e;
  } finally {
    store.endRun(runId, status, store.ledgerChecks());
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e?.stack ?? e); process.exit(1); });
}
