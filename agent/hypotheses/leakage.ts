/**
 * Leakage test for the detectors (invariant I2, the Phase 2 recipe applied to Phase 5): detect at time T on the whole
 * store, then again on a copy from which every feature value that became available after T was deleted; the
 * candidates must be identical. Runs on a VACUUM INTO copy made from a read-only connection to the source, never on
 * the source: the copy's append-only trigger on features is dropped so later rows can be deleted.
 *
 * Times are processed latest first, so the deletions only ever grow and one copy serves every time.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../store/db.js";
import { canonicalJson } from "../store/provenance.js";
import { catalogFromStore } from "./catalog.js";
import { detect, readTimes } from "./pipeline.js";
import type { Detector } from "./detectors.js";

export interface LeakageResult { times: number; candidates: number; mismatches: Array<{ pool: string; asOf: string; full: number; truncated: number }>; deletedRows: number; ok: boolean }

/** A VACUUM INTO copy of `src` (opened read-only), in its own temp folder. */
export function snapshotCopy(src: string, dir = fs.mkdtempSync(path.join(os.tmpdir(), "undertow-copy-"))): string {
  const dst = path.join(dir, path.basename(src).replace(/\.sqlite$/, "") + "-copy.sqlite");
  const db = new DatabaseSync(src, { readOnly: true });
  try { db.exec(`VACUUM INTO '${dst.replace(/'/g, "''")}'`); } finally { db.close(); }
  return dst;
}

/**
 * src: a store file (left untouched). sample: check every n-th read time (default all). Returns the mismatches, which
 * must be none.
 */
export function leakageCheck(src: string, opts: { sample?: number; detectors?: Detector[]; commit?: string } = {}): LeakageResult {
  const full = new Store(snapshotCopy(src), { commit: opts.commit ?? "leakage-check" });
  const cut = new Store(snapshotCopy(src), { commit: opts.commit ?? "leakage-check" });
  try {
    const catalog = catalogFromStore(full.db);
    const step = Math.max(1, opts.sample ?? 1);
    const times = readTimes(full).filter((_, i) => i % step === 0).reverse();
    cut.db.exec("DROP TRIGGER IF EXISTS features_no_delete");
    const del = cut.db.prepare("DELETE FROM features WHERE available_at > ?");
    let deletedRows = 0, candidates = 0;
    const mismatches: LeakageResult["mismatches"] = [];
    for (const t of times) {
      deletedRows += Number(del.run(t.asOf).changes);
      const a = detect(full, { asOf: t.asOf, catalog, pools: [t.pool], detectors: opts.detectors }).candidates;
      const b = detect(cut, { asOf: t.asOf, catalog, pools: [t.pool], detectors: opts.detectors }).candidates;
      candidates += a.length;
      if (canonicalJson(a) !== canonicalJson(b)) mismatches.push({ pool: t.pool, asOf: t.asOf, full: a.length, truncated: b.length });
    }
    return { times: times.length, candidates, mismatches, deletedRows, ok: mismatches.length === 0 };
  } finally {
    for (const s of [full, cut]) { const f = s.file; s.close(); fs.rmSync(path.dirname(f), { recursive: true, force: true }); }
  }
}
