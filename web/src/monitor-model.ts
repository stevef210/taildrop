/**
 * Exit Monitor (#/monitor): the pure part. A watch is an execution requirement, not a price:
 * "sell $S of this pool's token within ε average discount, and still be able to after any k LP
 * withdrawals". It is met exactly when the Exit Quorum for that sale is larger than k (Q = ∞ counts).
 *
 * Everything here is deterministic and free of the DOM, so the alert rules, their dedupe and the
 * staleness handling are unit-tested (tests/monitor-model.test.ts). Monitor.tsx does the fetching,
 * the localStorage I/O and the browser notifications.
 */
import type { Analysis } from "./api.js";

export interface WatchSpec {
  pool: string;
  /** display name at the time the watch was made (refreshed from each read) */
  name?: string | null;
  /** mint of the token sold; undefined = the server's default side */
  sell?: string;
  sizeUsd: number;
  /** max average discount, a fraction (0.05 = 5 %) */
  eps: number;
  /** the sale must survive any k withdrawals: met ⇔ Q > k */
  k: number;
  ref: "pool" | "market";
  basis: "all-in" | "impact";
}
export interface Watch extends WatchSpec { id: string; createdAt: string }

/** The few numbers of one /api/pool answer a watch needs, small enough to keep in localStorage. */
export interface WatchRead {
  /** when the server read Solana (the analysis's fetchedAt) */
  fetchedAt: string;
  /** when this browser received it */
  checkedAt: string;
  slot: number | null;
  name: string | null;
  soldSymbol: string | null;
  quoteSymbol: string | null;
  /** Exit Quorum for the watched sale; null = ∞ (no set of withdrawals breaks it) */
  quorum: number | null;
  controllers: number;
  /** executable depth after the worst k withdrawals and with nobody leaving, in USD at the read's price; null when not served */
  stressedDepthUsd: number | null;
  baselineDepthUsd: number | null;
  /** stressed depth / sale size − 1: how far the sale is from the edge (negative = breached) */
  margin: number | null;
  /** the wallet whose withdrawal alone hurts this sale most (the worst single exit) */
  criticalWallet: string | null;
  /** lock releases after the read, earliest first (at most 5) */
  locks: Array<{ atSec: number; approximate: boolean; positionsReleased: number; quorum: number | null }>;
  /** average discount of the sale (fraction): with everyone present, and after the worst k withdrawals */
  discountNow: number | null;
  discountK: number | null;
  /** false = after the worst k withdrawals the sale does not fill at all; null = not computed for this k */
  fillsK: boolean | null;
  /** the active bin's fee (fraction), shown next to the cost comparison */
  activeFee: number | null;
  basis: "all-in" | "impact";
}

export type Verdict = "met" | "breached" | "unknown";

export interface AlertSettings {
  /** alert when the stressed depth falls by at least this fraction since the last reference */
  depthDropPct: number;
  /** alert when a lock that lowers Q releases within this many hours */
  lockHorizonHours: number;
  /** the same alert key is not notified twice within this time */
  cooldownMs: number;
  /** a read older than this is stale: its verdict is not trusted and it raises no alert */
  staleAfterMs: number;
}
export const DEFAULT_SETTINGS: AlertSettings = {
  depthDropPct: 0.25,
  lockHorizonHours: 24,
  cooldownMs: 6 * 3600_000,
  /** two missed checks at the default 5-minute interval (staleAfterFor(5)) */
  staleAfterMs: 15 * 60_000,
};

export type AlertKind = "breach" | "recovered" | "q-fall" | "depth-fall" | "critical-change" | "lock-release";
export interface Alert {
  key: string; watchId: string; kind: AlertKind; severity: "critical" | "warning" | "info";
  title: string; body: string; at: string;
  /** the read the alert was raised on */
  fetchedAt: string;
}

/** What the alert rules remember about a watch between reads. */
export interface AlertState {
  /** the last fresh read evaluated; the same read is never evaluated twice */
  lastFetchedAt: string | null;
  lastVerdict: "met" | "breached" | null;
  /** Q reference: the highest Q since the last Q alert (Infinity = ∞); null = no read yet */
  qRef: number | null;
  /** stressed-depth reference (USD): the highest since the last depth alert */
  depthRef: number | null;
  critical: string | null;
  /** lock releases already alerted or already visible at the first read */
  seenLocks: string[];
  /** dedupe: alert key → last time notified (ms) */
  sent: Record<string, number>;
}
export const emptyAlertState = (): AlertState => ({ lastFetchedAt: null, lastVerdict: null, qRef: null, depthRef: null, critical: null, seenLocks: [], sent: {} });

/* ---------------- watches ---------------- */

export function watchId(w: WatchSpec): string {
  return [w.pool, w.sell ?? "", w.sizeUsd, w.eps, w.k, w.ref, w.basis].join("|");
}

/** Validate and normalise a watch request (from the form, a link or localStorage). Returns an error message instead when it is not usable. */
export function normaliseSpec(x: Partial<WatchSpec> | null | undefined): WatchSpec | string {
  if (!x || typeof x !== "object") return "No watch given.";
  const pool = String(x.pool ?? "").trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pool)) return "That is not a Solana address (base58, 32 to 44 characters).";
  const sizeUsd = Number(x.sizeUsd);
  if (!(sizeUsd > 0) || sizeUsd > 1e9) return "The sale size must be a positive amount in USD.";
  const eps = Number(x.eps);
  if (!(eps > 0 && eps < 1)) return "The max average discount must be between 0 % and 100 %.";
  const k = Number(x.k);
  if (!Number.isInteger(k) || k < 0 || k > 25) return "The number of withdrawals to survive must be a whole number from 0 to 25.";
  const sell = x.sell && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(x.sell)) ? String(x.sell) : undefined;
  return {
    pool, name: x.name ? String(x.name).slice(0, 80) : null, sell, sizeUsd, eps, k,
    ref: x.ref === "market" ? "market" : "pool", basis: x.basis === "impact" ? "impact" : "all-in",
  };
}

export function makeWatch(spec: WatchSpec, now: Date): Watch {
  return { ...spec, id: watchId(spec), createdAt: now.toISOString() };
}

/** The pool page link for a watch's scenario. */
export function watchHref(w: WatchSpec): string {
  const qs = new URLSearchParams({ sizeUsd: String(w.sizeUsd), eps: String(w.eps) });
  if (w.sell) qs.set("sell", w.sell);
  if (w.ref === "market") qs.set("ref", "market");
  if (w.basis === "impact") qs.set("basis", "impact");
  return `#/pool/${w.pool}?${qs}`;
}

/** The monitor link that offers to watch a pool page's sale ("Watch this sale"); k defaults to 1. */
export function addWatchHref(x: { pool: string; name?: string | null; sell?: string; sizeUsd: number; eps: number; ref?: string; basis?: string; k?: number }): string {
  const qs = new URLSearchParams({ add: x.pool, sizeUsd: String(x.sizeUsd), eps: String(x.eps), k: String(x.k ?? 1) });
  if (x.sell) qs.set("sell", x.sell);
  if (x.ref === "market") qs.set("ref", "market");
  if (x.basis === "impact") qs.set("basis", "impact");
  if (x.name) qs.set("name", x.name.slice(0, 80));
  return `#/monitor?${qs}`;
}

/** The /api/pool query for a watch (no SDK verification: a watch only needs the model's answer, and it is several times cheaper). */
export function watchQuery(w: WatchSpec): Record<string, string | number | undefined> {
  return { sizeUsd: w.sizeUsd, eps: w.eps, sell: w.sell, ref: w.ref === "market" ? "market" : undefined, basis: w.basis === "impact" ? "impact" : undefined };
}

/* ---------------- reads ---------------- */

export function readFromAnalysis(a: Analysis, w: WatchSpec, checkedAt: Date): WatchRead {
  const size = a.params.size;
  const soldUsd = a.market.soldUsd;
  const toUsd = (sold: number | null | undefined) => (sold == null || !Number.isFinite(sold) ? null : size && size > 0 ? (sold / size) * w.sizeUsd : soldUsd ? sold * soldUsd : null);
  // R_k is served for k ≤ min(controllers, 25); past every controller the depth is what nobody can take away
  const ctrl = a.controllers?.count ?? 0;
  let depthK: number | null = a.worstDepth[w.k] ?? null;
  if (depthK === null && w.k >= ctrl) {
    const floor = a.scenarios?.[0]?.floorDepth;
    depthK = floor ?? (a.worstDepth.length > ctrl ? a.worstDepth[ctrl] : null);
  }
  const stressedDepthUsd = toUsd(depthK);
  const margin = depthK != null && size && size > 0 ? depthK / size - 1 : null;
  const critical = a.coalitionIds?.[1]?.[0] ?? a.coalitions?.find((c) => c.k === 1)?.members?.[0]?.id ?? null;
  const fetchedSec = Date.parse(a.fetchedAt) / 1000;
  const locks = (a.lockSchedule?.events ?? [])
    .filter((e) => e.atSec > fetchedSec)
    .sort((x, y) => x.atSec - y.atSec)
    .slice(0, 5)
    .map((e) => ({ atSec: e.atSec, approximate: e.approximate, positionsReleased: e.positionsReleased, quorum: e.quorum }));
  const we = a.worstExecution ?? null;
  const rowK = we?.find((r) => r.k === w.k) ?? null;
  const slots = Object.values(a.slots ?? {}).filter((s) => Number.isFinite(s));
  return {
    fetchedAt: a.fetchedAt,
    checkedAt: checkedAt.toISOString(),
    slot: a.snapshot?.slot ?? (slots.length ? Math.max(...slots) : null),
    name: a.market.coingecko?.name ?? (a.tokens.sold.symbol && a.tokens.quote.symbol ? `${a.tokens.sold.symbol} / ${a.tokens.quote.symbol}` : null),
    soldSymbol: a.tokens.sold.symbol ?? null,
    quoteSymbol: a.tokens.quote.symbol ?? null,
    quorum: a.quorum ?? null,
    controllers: ctrl,
    stressedDepthUsd,
    baselineDepthUsd: toUsd(a.baselineDepth),
    margin,
    criticalWallet: critical,
    locks,
    discountNow: we?.find((r) => r.k === 0)?.discount ?? null,
    discountK: rowK?.discount ?? null,
    fillsK: rowK ? rowK.proceeds !== null : null,
    activeFee: Number.isFinite(a.params.activeFee) ? a.params.activeFee : null,
    basis: a.params.epsBasis === "impact" ? "impact" : "all-in",
  };
}

/** Met exactly when no k withdrawals break the sale: Q > k, with Q = ∞ (null) always met. */
export function requirementMet(quorum: number | null, k: number): boolean {
  return quorum === null || quorum > k;
}

export const readAgeMs = (r: WatchRead, now: Date) => now.getTime() - Date.parse(r.fetchedAt);
export const isStale = (r: WatchRead, now: Date, s: AlertSettings) => !(readAgeMs(r, now) <= s.staleAfterMs);

export interface Status {
  verdict: Verdict;
  /** the verdict of the last read, even when it is too old to be trusted */
  lastKnown: "met" | "breached" | null;
  stale: boolean;
  ageMs: number | null;
  reason: string;
}

/** The verdict shown on a watch: unknown when there is no read or the read is stale, whatever it said. */
export function statusOf(w: WatchSpec, r: WatchRead | null | undefined, now: Date, s: AlertSettings, lastError?: string | null): Status {
  if (!r) return { verdict: "unknown", lastKnown: null, stale: false, ageMs: null, reason: lastError ? `No read yet: ${lastError}` : "Not checked yet." };
  const lastKnown = requirementMet(r.quorum, w.k) ? "met" : "breached";
  const ageMs = readAgeMs(r, now);
  if (isStale(r, now, s)) {
    return { verdict: "unknown", lastKnown, stale: true, ageMs, reason: `The last read is ${minutes(ageMs)} old (stale after ${minutes(s.staleAfterMs)})${lastError ? `, and the latest check failed: ${lastError}` : ""}. It said ${lastKnown}; that is not trusted until a fresh read arrives.` };
  }
  return { verdict: lastKnown, lastKnown, stale: false, ageMs, reason: lastError ? `The latest check failed (${lastError}); this read is still fresh.` : "" };
}

export function minutes(ms: number): string {
  if (!Number.isFinite(ms)) return "an unknown time";
  const m = Math.round(ms / 60_000);
  if (m < 1) return "under a minute";
  if (m < 90) return `${m} min`;
  const h = ms / 3600_000;
  return h < 48 ? `${h.toFixed(h < 10 ? 1 : 0)} h` : `${Math.round(h / 24)} days`;
}

/* ---------------- alert rules ---------------- */

const qNum = (q: number | null) => (q === null ? Infinity : q);
const qText = (q: number) => (q === Infinity ? "∞" : String(q));
const usdShort = (x: number) => (Math.abs(x) >= 1e6 ? `$${(x / 1e6).toFixed(1)}M` : Math.abs(x) >= 1e4 ? `$${(x / 1e3).toFixed(1)}K` : `$${Math.round(x).toLocaleString("en-US")}`);
const shortId = (s: string) => (s.length > 9 ? `${s.slice(0, 4)}…${s.slice(-4)}` : s);

/** "Sell $2,000 of BMT within 5 %, surviving any 1 withdrawal" */
export function requirementText(w: WatchSpec, sym?: string | null): string {
  const pctTxt = `${+(w.eps * 100).toFixed(2)} %`;
  const surv = w.k === 0 ? "with every LP present" : `surviving any ${w.k} withdrawal${w.k === 1 ? "" : "s"}`;
  return `Sell ${usdShort(w.sizeUsd)}${sym ? ` of ${sym}` : ""} within ${pctTxt} average discount, ${surv}`;
}

/**
 * Evaluate one read against what the watch remembers. Returns the alerts to raise (already deduped)
 * and the new state. Rules:
 * - a stale read, or a read already evaluated, raises nothing and changes nothing;
 * - the first fresh read sets the references silently (the card shows the state);
 * - breach: the requirement was met on the last read and is not now (and "recovered" the other way);
 * - q-fall: Q is below the highest Q since the last Q alert (e.g. 8 → 2);
 * - depth-fall: the stressed depth fell by ≥ depthDropPct since the highest value since the last depth alert;
 * - critical-change: the worst single exit is now a different wallet;
 * - lock-release: a lock releases within lockHorizonHours and the release lowers Q.
 * An alert whose key was notified within cooldownMs is dropped (both for flapping and for two open tabs).
 */
export function evaluateAlerts(w: Watch, prev: AlertState, r: WatchRead, s: AlertSettings, now: Date): { alerts: Alert[]; state: AlertState } {
  if (isStale(r, now, s) || prev.lastFetchedAt === r.fetchedAt) return { alerts: [], state: prev };
  // an older read than one already evaluated (another tab, a cache) is ignored too
  if (prev.lastFetchedAt && Date.parse(r.fetchedAt) < Date.parse(prev.lastFetchedAt)) return { alerts: [], state: prev };
  const nowMs = now.getTime();
  const verdict: "met" | "breached" = requirementMet(r.quorum, w.k) ? "met" : "breached";
  const q = qNum(r.quorum);
  const name = r.name ?? w.name ?? shortId(w.pool);
  const horizonSec = nowMs / 1000 + s.lockHorizonHours * 3600;
  const lockKey = (l: WatchRead["locks"][number]) => `${l.atSec}:${l.quorum ?? "inf"}`;
  const lowering = r.locks.filter((l) => qNum(l.quorum) < q && l.atSec <= horizonSec);

  const first = prev.lastFetchedAt === null;
  const state: AlertState = {
    lastFetchedAt: r.fetchedAt,
    lastVerdict: verdict,
    qRef: prev.qRef,
    depthRef: prev.depthRef,
    critical: r.criticalWallet ?? prev.critical,
    seenLocks: [...prev.seenLocks],
    sent: pruneSent(prev.sent, nowMs),
  };
  if (first) {
    state.qRef = q;
    state.depthRef = r.stressedDepthUsd;
    state.seenLocks = lowering.map(lockKey).slice(-50);
    return { alerts: [], state };
  }

  const out: Alert[] = [];
  const add = (kind: AlertKind, key: string, severity: Alert["severity"], title: string, body: string) =>
    out.push({ key: `${w.id}#${key}`, watchId: w.id, kind, severity, title, body, at: now.toISOString(), fetchedAt: r.fetchedAt });

  if (prev.lastVerdict === "met" && verdict === "breached") {
    add("breach", "breach", "critical", `${name}: requirement breached`,
      `${requirementText(w, r.soldSymbol)} no longer holds: Exit Quorum is ${qText(q)}, so ${q === 0 ? "the sale already fails with every LP present" : `${qText(q)} withdrawal${q === 1 ? "" : "s"} can break it`}.`);
  } else if (prev.lastVerdict === "breached" && verdict === "met") {
    add("recovered", "recovered", "info", `${name}: requirement met again`, `${requirementText(w, r.soldSymbol)} holds again: Exit Quorum is ${qText(q)}.`);
  }

  const qRef = prev.qRef ?? q;
  if (q < qRef) {
    add("q-fall", `q:${qText(qRef)}->${qText(q)}`, q <= w.k ? "critical" : "warning", `${name}: Exit Quorum fell from ${qText(qRef)} to ${qText(q)}`,
      `${q === 0 ? "No withdrawal is needed now: the sale already fails." : `${qText(q)} wallet${q === 1 ? "" : "s"} withdrawing now break${q === 1 ? "s" : ""} the sale.`}`);
    state.qRef = q;
  } else state.qRef = Math.max(qRef, q);

  const d = r.stressedDepthUsd, dRef = prev.depthRef;
  if (d != null && dRef != null && dRef > 0) {
    const drop = (dRef - d) / dRef;
    if (drop >= s.depthDropPct) {
      add("depth-fall", `depth:${Math.round(dRef)}->${Math.round(d)}`, "warning", `${name}: stressed depth fell ${Math.round(drop * 100)} %`,
        `After the worst ${w.k} withdrawal${w.k === 1 ? "" : "s"}, the sale's executable depth fell from ${usdShort(dRef)} to ${usdShort(d)} (sale: ${usdShort(w.sizeUsd)}).`);
      state.depthRef = d;
    } else state.depthRef = Math.max(dRef, d);
  } else if (d != null) state.depthRef = d;

  if (prev.critical && r.criticalWallet && prev.critical !== r.criticalWallet) {
    add("critical-change", `crit:${prev.critical}->${r.criticalWallet}`, "info", `${name}: the critical wallet changed`,
      `The wallet whose withdrawal alone hurts this sale most is now ${shortId(r.criticalWallet)} (was ${shortId(prev.critical)}).`);
  }

  for (const l of lowering) {
    const k = lockKey(l);
    if (state.seenLocks.includes(k)) continue;
    state.seenLocks.push(k);
    const hours = (l.atSec - nowMs / 1000) / 3600;
    const lq = qNum(l.quorum);
    add("lock-release", `lock:${k}`, lq <= w.k ? "critical" : "warning", `${name}: a lock releases in ${hours < 1 ? "under an hour" : `${hours.toFixed(hours < 10 ? 1 : 0)} h`}`,
      `${l.positionsReleased} locked position${l.positionsReleased === 1 ? "" : "s"} unlock${l.approximate ? " (time estimated from slots)" : ""}; once they can be withdrawn, Exit Quorum would be ${qText(lq)} (now ${qText(q)})${lq <= w.k ? ", which breaches the requirement" : ""}.`);
  }
  state.seenLocks = state.seenLocks.slice(-50);

  const alerts = out.filter((a) => !(nowMs - (state.sent[a.key] ?? -Infinity) < s.cooldownMs));
  for (const a of alerts) state.sent[a.key] = nowMs;
  return { alerts, state };
}

function pruneSent(sent: Record<string, number>, nowMs: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, t] of Object.entries(sent ?? {})) if (typeof t === "number" && nowMs - t < 7 * 86400_000) out[k] = t;
  return out;
}

/* ---------------- storage ---------------- */

export interface MonitorStore {
  v: 1;
  watches: Watch[];
  reads: Record<string, WatchRead>;
  errors: Record<string, { at: string; message: string }>;
  alertState: Record<string, AlertState>;
  log: Alert[];
  settings: AlertSettings & { intervalMin: number };
  /** the last time any open tab ran a full check (tabs share the work) */
  lastCycleAt: string | null;
}
export const STORE_KEY = "taildrop-monitor-v1";
export const MAX_WATCHES = 12;
export const emptyStore = (): MonitorStore => ({ v: 1, watches: [], reads: {}, errors: {}, alertState: {}, log: [], settings: { ...DEFAULT_SETTINGS, intervalMin: 5 }, lastCycleAt: null });

/** Parse what localStorage holds; anything malformed is dropped rather than trusted. */
export function parseStore(raw: string | null): MonitorStore {
  const base = emptyStore();
  if (!raw) return base;
  let j: any;
  try { j = JSON.parse(raw); } catch { return base; }
  if (!j || typeof j !== "object" || j.v !== 1) return base;
  const watches: Watch[] = [];
  for (const x of Array.isArray(j.watches) ? j.watches : []) {
    const s = normaliseSpec(x);
    if (typeof s === "string") continue;
    const w = makeWatch(s, new Date(Date.parse(x.createdAt) || 0));
    if (!watches.some((y) => y.id === w.id)) watches.push(w);
  }
  const ids = new Set(watches.map((w) => w.id));
  const pick = <T>(o: unknown, ok: (v: any) => boolean): Record<string, T> => {
    const r: Record<string, T> = {};
    if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) if (ids.has(k) && ok(v)) r[k] = v as T;
    return r;
  };
  const st = j.settings ?? {};
  const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && v >= lo && v <= hi ? v : d);
  return {
    v: 1,
    watches: watches.slice(0, MAX_WATCHES),
    reads: pick<WatchRead>(j.reads, (v) => v && typeof v.fetchedAt === "string" && Number.isFinite(Date.parse(v.fetchedAt)) && Array.isArray(v.locks)),
    errors: pick(j.errors, (v) => v && typeof v.message === "string"),
    alertState: pick<AlertState>(j.alertState, (v) => v && typeof v === "object" && Array.isArray(v.seenLocks) && v.sent && typeof v.sent === "object"),
    log: (Array.isArray(j.log) ? j.log : []).filter((a: any) => a && typeof a.key === "string" && typeof a.title === "string").slice(0, 50),
    settings: {
      depthDropPct: num(st.depthDropPct, DEFAULT_SETTINGS.depthDropPct, 0.05, 0.9),
      lockHorizonHours: num(st.lockHorizonHours, DEFAULT_SETTINGS.lockHorizonHours, 1, 24 * 14),
      cooldownMs: num(st.cooldownMs, DEFAULT_SETTINGS.cooldownMs, 60_000, 7 * 86400_000),
      // always derived from the interval, so the two cannot disagree
      staleAfterMs: staleAfterFor(num(st.intervalMin, 5, 1, 60)),
      intervalMin: num(st.intervalMin, 5, 1, 60),
    },
    lastCycleAt: typeof j.lastCycleAt === "string" ? j.lastCycleAt : null,
  };
}

/** The stale threshold that goes with a check interval: two missed checks, and never under 15 minutes. */
export const staleAfterFor = (intervalMin: number) => Math.max(15, 2 * intervalMin + 2) * 60_000;
