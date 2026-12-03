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

export interface HistoryEntry { at: string; source: "history" | "baseline"; file: string }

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
          out.push({ at: meta.fetchedAt, source, file: path.join(d, f) });
        } catch { /* a snapshot without its meta file is skipped */ }
      }
    }
    return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  }

  load(entry: HistoryEntry): PoolSnapshot {
    return decodeSnapshot(JSON.parse(zlib.gunzipSync(fs.readFileSync(entry.file)).toString("utf8")));
  }

  /** Keep this snapshot if the newest kept one for the pool is at least MIN_GAP older. Never throws. */
  record(snap: PoolSnapshot) {
    try {
      const d = this.poolDir(this.dir, snap.pool);
      const own = this.list(snap.pool).filter((e) => e.source === "history");
      const last = own.at(-1);
      if (last && Date.parse(snap.fetchedAt) - Date.parse(last.at) < MIN_GAP_MS) return false;
      fs.mkdirSync(d, { recursive: true });
      const name = stampOf(snap.fetchedAt);
      fs.writeFileSync(path.join(d, `${name}.json.gz`), zlib.gzipSync(JSON.stringify(encodeSnapshot(snap))));
      fs.writeFileSync(path.join(d, `${name}.meta.json`), JSON.stringify({ pool: snap.pool, fetchedAt: snap.fetchedAt, slots: snap.slots }));
      for (const old of own.slice(0, Math.max(0, own.length + 1 - KEEP))) {
        fs.rmSync(old.file, { force: true });
        fs.rmSync(old.file.replace(/\.json\.gz$/, ".meta.json"), { force: true });
      }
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
