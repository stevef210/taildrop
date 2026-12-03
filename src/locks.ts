/**
 * Lock-expiry schedule: locked positions count as fixed capacity until their release point. At
 * each future release point the snapshot is re-modeled with that point as "now", holding prices,
 * fees and every position's amounts at their current values, to show how worst-case depth and
 * Exit Quorum change as locks expire. Not a forecast: nothing else is allowed to move.
 */
import type { PoolSnapshot } from "./data/meteora.js";
import { buildMarket, type Side } from "./model/build.js";
import { dualCurve, quorumFromCurve } from "./engine/quorum.js";

/** Solana slot time used to turn slot-based release points into an approximate date. */
const SLOT_SECONDS = 0.4;

export interface LockEvent {
  /** release point (slot or unix seconds, per the pool's activation type) */
  point: string;
  /** approximate unix seconds of the release */
  atSec: number;
  approximate: boolean;
  positionsReleased: number;
  /** locked capacity (sold units) still fixed after this release */
  lockedCapacityAfter: number;
  worstDepth: number[];
  quorum: number | null;
}

export function lockSchedule(snap: PoolSnapshot, p: { side: Side; tau: number; size?: number; nowSec: number; kMax?: number; maxEvents?: number }) {
  const kMax = p.kMax ?? 5;
  const future = [...new Set(snap.positions.filter((x) => x.lockReleasePoint > snap.currentPoint).map((x) => x.lockReleasePoint))].sort((a, b) => (a < b ? -1 : 1));
  const bySlot = snap.activationType === 0;
  const toSec = (pt: bigint) => (bySlot ? p.nowSec + Number(pt - snap.currentPoint) * SLOT_SECONDS : Number(pt));
  const row = (s: PoolSnapshot) => {
    const b = buildMarket(s, { side: p.side, partition: "address", unknown: "fixed", nowSec: p.nowSec });
    const curve = dualCurve(b.market, p.tau).worstDepth;
    return {
      lockedCapacityAfter: b.bins.reduce((a, x) => a + x.lockedCapacity, 0),
      worstDepth: Array.from(curve.slice(0, kMax + 1)),
      quorum: p.size === undefined ? null : quorumFromCurve(curve, p.size),
    };
  };
  const now = row(snap);
  const events: LockEvent[] = [];
  const pick = future.length > (p.maxEvents ?? 12) ? future.filter((_, i) => i % Math.ceil(future.length / (p.maxEvents ?? 12)) === 0 || i === future.length - 1) : future;
  for (const pt of pick) {
    const r = row({ ...snap, currentPoint: pt });
    events.push({
      point: pt.toString(), atSec: toSec(pt), approximate: bySlot,
      positionsReleased: snap.positions.filter((x) => x.lockReleasePoint > snap.currentPoint && x.lockReleasePoint <= pt).length,
      ...r,
    });
  }
  return { activation: bySlot ? "slot" : "timestamp", lockedPositions: snap.positions.filter((x) => x.lockReleasePoint > snap.currentPoint).length, distinctReleases: future.length, now, events };
}
