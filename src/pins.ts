/**
 * Recent snapshot reads per pool, kept in memory for a few minutes so that every tab of one page
 * view reads the same state. /api/pool answers with its snapshot's `fetchedAt`; the page passes it
 * back as `at` on the other tab requests (architect, changes, route, context, downloads), and the
 * server answers from the pinned read instead of a newer one. A read that is no longer pinned
 * (evicted, server restarted) falls back to the current read, and the response says so.
 *
 * Bounded: the newest `perPool` reads of each pool, each kept `ttlMs` after its last use, and at
 * most `maxTotal` in all (least recently used dropped first).
 */
export interface PinnedRead { pool: string; fetchedAt: string }

/**
 * Evidence (Exit Certificate, Liquidity Passport, Strengthen, What changed) must be about the state
 * the page showed. When the page's read is no longer pinned, a newer read would silently certify a
 * different market state, so those requests fail with this (HTTP 409) instead; supplementary live
 * context (market context, route) still falls back to the current read with `pinned: false`.
 */
export const SNAPSHOT_EXPIRED = "Snapshot expired: refresh the analysis before generating evidence for a new market state";
export class SnapshotExpiredError extends Error {
  readonly status = 409;
  readonly code = "snapshot-expired";
  constructor(readonly pool: string, readonly requested: string) { super(SNAPSHOT_EXPIRED); this.name = "SnapshotExpiredError"; }
}

/** The pinned read a request asked for: evidence requires it, other requests may fall back to `current`. */
export async function pinnedOr<T extends PinnedRead>(pins: SnapshotPins<T>, pool: string, at: string | undefined, evidence: boolean, current: () => Promise<T>): Promise<T> {
  const hit = at ? pins.get(pool, at) : null;
  if (hit) return hit;
  if (at && evidence) throw new SnapshotExpiredError(pool, at);
  return current();
}

export class SnapshotPins<T extends PinnedRead> {
  private byPool = new Map<string, Array<{ snap: T; used: number }>>();

  constructor(private perPool = 3, private ttlMs = 15 * 60_000, private maxTotal = 16, private now: () => number = Date.now) {}

  add(snap: T) {
    const list = this.byPool.get(snap.pool) ?? [];
    if (!list.some((e) => e.snap.fetchedAt === snap.fetchedAt)) list.push({ snap, used: this.now() });
    list.sort((a, b) => Date.parse(a.snap.fetchedAt) - Date.parse(b.snap.fetchedAt));
    while (list.length > this.perPool) list.shift();
    this.byPool.set(snap.pool, list);
    this.prune();
  }

  /** The read of `pool` taken at `fetchedAt`, if still kept; a hit extends its lifetime. */
  get(pool: string, fetchedAt: string): T | null {
    this.prune();
    const e = this.byPool.get(pool)?.find((x) => x.snap.fetchedAt === fetchedAt);
    if (!e) return null;
    e.used = this.now();
    return e.snap;
  }

  size() { let n = 0; for (const l of this.byPool.values()) n += l.length; return n; }

  private prune() {
    const t = this.now();
    for (const [pool, list] of this.byPool) {
      const keep = list.filter((e) => t - e.used < this.ttlMs);
      if (keep.length) this.byPool.set(pool, keep); else this.byPool.delete(pool);
    }
    let over = this.size() - this.maxTotal;
    while (over-- > 0) {
      let oldest: { pool: string; i: number; used: number } | null = null;
      for (const [pool, list] of this.byPool) list.forEach((e, i) => { if (!oldest || e.used < oldest.used) oldest = { pool, i, used: e.used }; });
      if (!oldest) break;
      const { pool, i } = oldest as { pool: string; i: number };
      const list = this.byPool.get(pool)!;
      list.splice(i, 1);
      if (!list.length) this.byPool.delete(pool);
    }
  }
}

/** The instant a snapshot is evaluated at (fee decay, lock release): its read time, in whole seconds. */
export const evalSec = (s: { fetchedAt: string }) => Math.floor(Date.parse(s.fetchedAt) / 1000);
