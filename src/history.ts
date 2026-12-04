/**
 * Snapshot history for change attribution. The server keeps the full snapshots it reads, at most
 * one per pool every MIN_GAP, the newest KEEP per pool, gzipped under HISTORY_DIR (default
 * data/history). Committed baselines (baselines/<pool>/*.json.gz) are read-only and always listed,
 * so a fresh deploy can already compare the showcase pools with an earlier state.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { PoolSnapshot } from "./data/meteora.js";
import { encodeSnapshot, decodeSnapshot } from "./fixture.js";

const MIN_GAP_MS = 10 * 60_000;
const KEEP = 48;
const isPool = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
const stampOf = (iso: string) => iso.replace(/[:.]/g, "-");

/** CoinGecko's reported pool figures when a snapshot was kept (recorded since Dec 2026; absent on older files). */
export interface ReportedAtCapture { at: string; reserveUsd: number | null; baseToken: string; baseTokenPriceUsd: number | null; quoteToken: string; quoteTokenPriceUsd: number | null }
export interface HistoryEntry { at: string; source: "history" | "baseline"; file: string; slot?: number; reported?: ReportedAtCapture | null }
/** Where SnapshotHistory.record keeps one snapshot, and the older files it then removes. */
export interface RecordPlan { dir: string; name: string; prune: string[]; reported?: ReportedAtCapture | null }

/**
 * Write a planned record: encode, JSON, gzip (the CPU-heavy part; the server runs it on its worker
 * thread, where a large pool's snapshot does not hold up health checks), then drop the oldest files.
 */
export function writeRecord(plan: RecordPlan, snap: PoolSnapshot) {
  fs.mkdirSync(plan.dir, { recursive: true });
  fs.writeFileSync(path.join(plan.dir, `${plan.name}.json.gz`), zlib.gzipSync(JSON.stringify(encodeSnapshot(snap))));
  fs.writeFileSync(path.join(plan.dir, `${plan.name}.meta.json`), JSON.stringify({ pool: snap.pool, fetchedAt: snap.fetchedAt, slots: snap.slots, ...(plan.reported ? { reported: plan.reported } : {}) }));
  for (const old of plan.prune) {
    fs.rmSync(old, { force: true });
    fs.rmSync(old.replace(/\.json\.gz$/, ".meta.json"), { force: true });
  }
}

/** Decode one kept snapshot file (gzip JSON). */
export function loadSnapshotFile(file: string): PoolSnapshot {
  return decodeSnapshot(JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8")));
}

export class SnapshotHistory {
  constructor(private dir = process.env.HISTORY_DIR ?? "data/history", private baselineDir = "baselines") {}

  private poolDir(base: string, pool: string) {
    if (!isPool(pool)) throw new Error("not a pool address");
    return path.join(base, pool);
  }

  list(pool: string): HistoryEntry[] {
    const out: HistoryEntry[] = [];
    for (const [base, source] of [[this.dir, "history"], [this.baselineDir, "baseline"]] as const) {
      const d = this.poolDir(base, pool);
      if (!fs.existsSync(d)) continue;
      for (const f of fs.readdirSync(d).filter((x) => x.endsWith(".json.gz"))) {
        try {
          const meta = JSON.parse(fs.readFileSync(path.join(d, f.replace(/\.json\.gz$/, ".meta.json")), "utf8"));
          out.push({ at: meta.fetchedAt, source, file: path.join(d, f), slot: meta.slots?.pair, reported: meta.reported ?? null });
        } catch { /* a snapshot without its meta file is skipped */ }
      }
    }
    return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  }

  load(entry: HistoryEntry): PoolSnapshot {
    return loadSnapshotFile(entry.file);
  }

  /**
   * Whether to keep this snapshot (the newest kept one for the pool is at least MIN_GAP older), and
   * where. Cheap: a directory listing. Null when it is not kept or the pool address is invalid.
   */
  planRecord(snap: Pick<PoolSnapshot, "pool" | "fetchedAt">): RecordPlan | null {
    try {
      const own = this.list(snap.pool).filter((e) => e.source === "history");
      const last = own.at(-1);
      if (last && Date.parse(snap.fetchedAt) - Date.parse(last.at) < MIN_GAP_MS) return null;
      return { dir: this.poolDir(this.dir, snap.pool), name: stampOf(snap.fetchedAt), prune: own.slice(0, Math.max(0, own.length + 1 - KEEP)).map((e) => e.file) };
    } catch (e) {
      console.warn(`[history] not recorded: ${(e as Error).message}`);
      return null;
    }
  }

  /** Keep this snapshot if the newest kept one for the pool is at least MIN_GAP older. Never throws. */
  record(snap: PoolSnapshot, reported?: ReportedAtCapture | null) {
    const plan = this.planRecord(snap);
    if (!plan) return false;
    if (reported) plan.reported = reported;
    try {
      writeRecord(plan, snap);
      return true;
    } catch (e) {
      console.warn(`[history] not recorded: ${(e as Error).message}`);
      return false;
    }
  }

  /** Write a baseline (used by scripts to commit a reference state for showcase pools). */
  writeBaseline(snap: PoolSnapshot) {
    const d = this.poolDir(this.baselineDir, snap.pool);
    fs.mkdirSync(d, { recursive: true });
    const name = stampOf(snap.fetchedAt);
    fs.writeFileSync(path.join(d, `${name}.json.gz`), zlib.gzipSync(JSON.stringify(encodeSnapshot(snap)), { level: 9 }));
    fs.writeFileSync(path.join(d, `${name}.meta.json`), JSON.stringify({ pool: snap.pool, fetchedAt: snap.fetchedAt, slots: snap.slots }));
  }
}
