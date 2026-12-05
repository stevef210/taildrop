/**
 * Where the runner reads observations. Point-in-time: every query takes the time t the caller is at and returns only
 * rows with available_at ≤ t, so a decision or a mark can never see the future.
 */
import { decodeSnapshot } from "../../src/fixture.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import type { Store } from "../store/db.js";

export interface ObsMeta { id: number; pool: string; observedAt: string; availableAt: string; qualityTier: string | null }

export interface ObservationSource {
  /** the latest pool snapshot of this pool with available_at ≤ t */
  latest(pool: string, t: string): ObsMeta | null;
  /** research-valid snapshots of this pool with after < available_at ≤ t, oldest first, at most n */
  following(pool: string, after: string, t: string, n: number): ObsMeta[];
  /** the latest research-valid snapshot of this pool with available_at < before (and ≤ t), or null */
  previous(pool: string, before: string, t: string): ObsMeta | null;
  load(id: number): PoolSnapshot;
}

/** Reads observe's store (agent/store). Open it on a copy when another process writes the original. */
export class StoreSource implements ObservationSource {
  private cache = new Map<number, PoolSnapshot>();
  constructor(readonly store: Store, private cacheSize = 256) {}
  private row = (r: any): ObsMeta => ({ id: Number(r.id), pool: r.pool, observedAt: r.observed_at, availableAt: r.available_at, qualityTier: r.quality_tier ?? null });
  latest(pool: string, t: string) {
    const r = this.store.db.prepare("SELECT id, pool, observed_at, available_at, quality_tier FROM observations WHERE kind = 'pool-snapshot' AND pool = ? AND available_at <= ? ORDER BY available_at DESC, id DESC LIMIT 1").get(pool, t);
    return r ? this.row(r) : null;
  }
  following(pool: string, after: string, t: string, n: number) {
    return (this.store.db.prepare("SELECT id, pool, observed_at, available_at, quality_tier FROM observations WHERE kind = 'pool-snapshot' AND pool = ? AND quality_tier = 'research-valid' AND available_at > ? AND available_at <= ? ORDER BY available_at, id LIMIT ?").all(pool, after, t, n) as any[]).map(this.row);
  }
  previous(pool: string, before: string, t: string) {
    const r = this.store.db.prepare("SELECT id, pool, observed_at, available_at, quality_tier FROM observations WHERE kind = 'pool-snapshot' AND pool = ? AND quality_tier = 'research-valid' AND available_at < ? AND available_at <= ? ORDER BY available_at DESC, id DESC LIMIT 1").get(pool, before, t);
    return r ? this.row(r) : null;
  }
  load(id: number) {
    let s = this.cache.get(id);
    if (!s) {
      const p = this.store.observationPayload(id);
      if (!p) throw new Error(`observation ${id} has no payload`);
      s = decodeSnapshot(p);
      this.cache.set(id, s);
      if (this.cache.size > this.cacheSize) this.cache.delete(this.cache.keys().next().value!);
    }
    return s;
  }
}

/** In-memory source for tests: snapshots with their own metadata. */
export class MemorySource implements ObservationSource {
  private rows: Array<{ meta: ObsMeta; snap: PoolSnapshot }> = [];
  add(meta: ObsMeta, snap: PoolSnapshot) { this.rows.push({ meta, snap }); this.rows.sort((a, b) => (a.meta.availableAt < b.meta.availableAt ? -1 : a.meta.availableAt > b.meta.availableAt ? 1 : a.meta.id - b.meta.id)); }
  latest(pool: string, t: string) {
    let best: ObsMeta | null = null;
    for (const r of this.rows) if (r.meta.pool === pool && r.meta.availableAt <= t) best = r.meta;
    return best;
  }
  following(pool: string, after: string, t: string, n: number) {
    return this.rows.filter((r) => r.meta.pool === pool && r.meta.qualityTier === "research-valid" && r.meta.availableAt > after && r.meta.availableAt <= t).slice(0, n).map((r) => r.meta);
  }
  previous(pool: string, before: string, t: string) {
    let best: ObsMeta | null = null;
    for (const r of this.rows) if (r.meta.pool === pool && r.meta.qualityTier === "research-valid" && r.meta.availableAt < before && r.meta.availableAt <= t) best = r.meta;
    return best;
  }
  load(id: number) {
    const r = this.rows.find((x) => x.meta.id === id);
    if (!r) throw new Error(`observation ${id} not in the memory source`);
    return r.snap;
  }
}
