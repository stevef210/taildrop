/**
 * Keyframe + delta storage for encoded pool snapshots (src/fixture.ts encodeSnapshot).
 *
 * A delta against the previous stored read of the same pool keeps only what changed:
 *   - positions and limit orders, keyed by account address (removed, upserted, and the order when it moved);
 *   - bins (the `$map` of the encoded snapshot), keyed by bin id;
 *   - any other top-level field (pair state, slots, fetchedAt, tokens, …) and the LbPair fee parameters, whole, when changed.
 * Both sides are compared in canonical form (sorted keys), the form the store hashes. diffSnapshots verifies its own
 * output: applyDelta(base, delta) must give canonicalJson(next) byte for byte, else it returns null and the caller
 * stores a keyframe.
 */
import { canonicalJson } from "./provenance.js";

export const DELTA_CODEC = "snapshot-delta/1";
/** a full snapshot at least this often per pool */
export const KEYFRAME_MS = 6 * 3_600_000;

type Obj = Record<string, any>;
interface KeyedDiff { removed: string[]; upsert: any[]; order: string[] | null }
export interface SnapshotDelta {
  format: typeof DELTA_CODEC;
  /** top-level snapshot fields set to a new value (whole) */
  set: Obj;
  /** top-level snapshot fields removed */
  unset: string[];
  lists: { positions?: KeyedDiff; limitOrders?: KeyedDiff; bins?: KeyedDiff };
  /** LbPair fee parameters, when changed */
  lbPair?: any;
  stats: { changedPositions: number; changedLimitOrders: number; changedBins: number };
}

const canon = (x: unknown) => canonicalJson(x);
/** canonical deep copy (sorted keys), as the store keeps payloads */
export const canonicalize = <T>(x: T): T => JSON.parse(canonicalJson(x));

const LIST_KEYS: Record<string, (item: any) => string> = {
  positions: (p) => String(p.address),
  limitOrders: (o) => String(o.address),
};
const binKey = (entry: [unknown, unknown]) => canon(entry[0]);

function keyedDiff(base: any[], next: any[], key: (x: any) => string): KeyedDiff {
  const b = new Map(base.map((x) => [key(x), canon(x)]));
  const nk = new Set(next.map(key));
  const removed = [...b.keys()].filter((k) => !nk.has(k));
  const upsert = next.filter((x) => b.get(key(x)) !== canon(x));
  const d: KeyedDiff = { removed, upsert, order: null };
  const applied = applyKeyed(base, d, key).map(key);
  const want = next.map(key);
  if (applied.length !== want.length || applied.some((k, i) => k !== want[i])) d.order = want;
  return d;
}

function applyKeyed(base: any[], d: KeyedDiff, key: (x: any) => string): any[] {
  const gone = new Set(d.removed);
  const up = new Map(d.upsert.map((x) => [key(x), x]));
  const out = base.filter((x) => !gone.has(key(x))).map((x) => (up.has(key(x)) ? up.get(key(x)) : x));
  const have = new Set(out.map(key));
  for (const x of d.upsert) if (!have.has(key(x))) out.push(x);
  if (!d.order) return out;
  const byKey = new Map(out.map((x) => [key(x), x]));
  return d.order.map((k) => { const x = byKey.get(k); if (x === undefined) throw new Error(`delta order names a missing item ${k}`); return x; });
}

/** The delta from base to next (both encoded snapshots), or null when it would not reproduce next exactly. */
export function diffSnapshots(baseIn: Obj, nextIn: Obj): SnapshotDelta | null {
  const base = canonicalize(baseIn), next = canonicalize(nextIn);
  const bs = base.snapshot ?? {}, ns = next.snapshot ?? {};
  const d: SnapshotDelta = { format: DELTA_CODEC, set: {}, unset: [], lists: {}, stats: { changedPositions: 0, changedLimitOrders: 0, changedBins: 0 } };
  for (const k of Object.keys(ns)) {
    if (LIST_KEYS[k] && Array.isArray(ns[k]) && Array.isArray(bs[k])) {
      const kd = keyedDiff(bs[k], ns[k], LIST_KEYS[k]);
      if (kd.removed.length || kd.upsert.length || kd.order) (d.lists as any)[k] = kd;
    } else if (k === "bins" && Array.isArray(ns[k]?.$map) && Array.isArray(bs[k]?.$map)) {
      const kd = keyedDiff(bs[k].$map, ns[k].$map, binKey);
      if (kd.removed.length || kd.upsert.length || kd.order) d.lists.bins = kd;
    } else if (canon(ns[k]) !== canon(bs[k])) d.set[k] = ns[k];
  }
  for (const k of Object.keys(bs)) if (!(k in ns)) d.unset.push(k);
  if (canon(next.lbPair) !== canon(base.lbPair)) d.lbPair = next.lbPair;
  const n = (kd?: KeyedDiff) => (kd ? kd.removed.length + kd.upsert.length : 0);
  d.stats = { changedPositions: n(d.lists.positions), changedLimitOrders: n(d.lists.limitOrders), changedBins: n(d.lists.bins) };
  try {
    if (canon(applyDelta(base, d)) !== canon(next)) return null;
  } catch { return null; }
  return d;
}

export function applyDelta(baseIn: Obj, d: SnapshotDelta): Obj {
  if (d.format !== DELTA_CODEC) throw new Error(`unknown snapshot codec ${d.format}`);
  const base = canonicalize(baseIn);
  const s: Obj = { ...base.snapshot };
  for (const k of d.unset) delete s[k];
  for (const [k, v] of Object.entries(d.set)) s[k] = v;
  for (const k of ["positions", "limitOrders"] as const) if (d.lists[k]) s[k] = applyKeyed(s[k] ?? [], d.lists[k]!, LIST_KEYS[k]);
  if (d.lists.bins) s.bins = { ...s.bins, $map: applyKeyed(s.bins?.$map ?? [], d.lists.bins, binKey) };
  return canonicalize({ ...base, snapshot: s, lbPair: d.lbPair !== undefined ? d.lbPair : base.lbPair });
}
