/**
 * Phase 1 acceptance (docs/agent/UNDERTOW-ARCHITECTURE.md §13), judged per observation campaign, never pooled.
 *
 *   npx tsx agent/observe/acceptance.ts --db <store> [--as-of <iso>] [--run-tests] [--json <file>] [--md <file>]
 *       [--corrections <dir>] [--skip-delta-recheck]
 *
 * The store given is never written: it is opened read-only and copied with VACUUM INTO to a temporary folder, and
 * every query runs on the copy (also safe on a store a running observer is writing). No network, no .env.
 *
 * A campaign is a sequence of observer runs (runs.kind = 'observe') with the same schedule: the same pools, cadence,
 * offset and alignment. A run that restarts the same schedule (the soak watchdog, or a later --until) continues its
 * campaign, and is listed as a restart with the cause the run before it recorded. A run with another schedule starts a
 * new campaign. Each campaign gets its own verdict; a failed campaign is never averaged into a later one.
 *
 * Criteria (§13, Phase 1), each pass / fail / pending / not-checked with its numbers:
 *   duration     the scheduled slots span ≥ 7 days (168 h of slots)
 *   capture      ≥ 95 % of scheduled pool reads captured or recorded as skipped-by-budget, on every UTC day
 *   rpc429       no run of more than 3 consecutive HTTP 429s (retries included), per observer run
 *   delta        every stored delta of the campaign rebuilds byte-identically (this script rebuilds each one from the
 *                store, through its chain back to the keyframe), and a check exists on every day
 *   deltaSize    the median delta size is measured and recorded
 *   gpa          getProgramAccounts within the daily cap on every UTC day (the ledger is per store, all runs)
 *   signing      the no-signing static scan passes        } from safety.test.ts and retention.test.ts as they were
 *   proxy        the read-only RPC proxy test passes      } at each run's own commit: --run-tests extracts that
 *   purge        the CoinGecko purge test passes, and the  } commit with `git archive` into a temporary folder under
 *                store holds nothing CoinGecko-derived       } agent/data (gitignored), runs vitest there, deletes it.
 *                past 24 h + one cycle                     } A run with uncommitted code ("-dirty") stays pending.
 * Context, not criteria: compression (blob bytes / raw bytes), gaps, restarts and causes, the values listed in
 * agent/corrections/ for the campaign's runs.
 *
 * Exit code: 0 when every campaign's criteria ran (whatever the verdicts), 2 on bad arguments.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { applyDelta, DELTA_CODEC, type SnapshotDelta } from "../store/snapshot-codec.js";
import { canonicalJson, REPO_ROOT, sha256 } from "../store/provenance.js";

export const TARGETS = { captureMin: 0.95, max429Streak: 3, days: 7 } as const;
const DAY_MS = 86_400_000;
const CG_GRACE_MS = 15 * 60_000;
/** a run with no end recorded counts as dead once it has written nothing for two cadences and this grace */
const STALL_GRACE_MS = 15 * 60_000;

export type Status = "pass" | "fail" | "pending" | "not-checked";
export interface Criterion { id: string; label: string; status: Status; value: string; detail?: unknown }

export interface ObserverRun {
  id: string; status: string; startedAt: string; endedAt: string | null; commit: string | null;
  config: any; summary: any;
  /** the run's own reason for ending (summary_json.reason), or what is known when it has none */
  reason: string | null;
  /** the latest time the run is known to have been alive: its start or its latest observation (data time, not wall clock) */
  lastActivity: string;
  cycles: number;
  rpc429: { count: number; longestStreak: number; source: string };
}
export interface Campaign { id: string; key: string; runs: ObserverRun[]; cadenceSec: number; offsetSec: number; align: boolean; pools: string[]; until: string | null }

/** The three test criteria, as run at one commit (the code a run used). */
export interface TestEvidence {
  commit: string; ranAt: string | null;
  signing: Status; proxy: Status; purge: Status;
  counts: Record<string, { passed: number; failed: number }>;
  error?: string;
}

export interface CampaignReport {
  id: string; runs: string[]; schedule: string; pools: number; firstSlot: string | null; lastDueSlot: string | null; dueSlots: number;
  /** stalled: the last run has no end recorded and has written nothing for two cadences and a grace (its process died) */
  status: "running" | "stalled" | "ended"; verdict: "PASS" | "FAIL" | "IN PROGRESS" | "STALLED" | "INCOMPLETE";
  criteria: Criterion[];
  /** for a running campaign: criteria it cannot meet as configured (a projection, not a result) */
  atRisk: string[];
  perRun: Array<{ id: string; status: string; startedAt: string; endedAt: string | null; commit: string | null; cycles: number; rpc429: ObserverRun["rpc429"]; reason: string | null }>;
  perDay: Array<{ day: string; due: number; captured: number; skipped: number; errors: number; rate: number | null; gpa: number; gpaCap: number | null; deltaChecks: number; deltaFailed: number; ledgerDeltaOk: number; ledgerDeltaFailed: number; ledger429Streak: number }>;
  gaps: { missing: Array<{ from: string; to: string; slots: number; missingReads: number; errors: number }>; scheduleGapObservations: Array<{ from: string; to: string; missedSlots: number; run: string | null }> };
  restarts: Array<{ run: string; at: string; after: string; cause: string }>;
  precededBy: { run: string; status: string; reason: string | null; schedule: string } | null;
  compression: { blobs: number; rawBytes: number; storedBytes: number; ratio: number | null; medianFullBytesGz: number | null; medianDeltaBytesGz: number | null; keyframes: number; deltas: number };
  exclusions: { files: string[]; values: number; byFeature: Record<string, number>; siblings: number; generatedAt: string[] };
}

export interface AcceptanceReport {
  format: "undertow-phase1-acceptance/1"; asOf: string; store: string; generatedAt: string;
  targets: typeof TARGETS;
  storeWide: { compression: { blobs: number; rawBytes: number; storedBytes: number; ratio: number | null }; cgOverdue: { payloads: number; features: number; cutoff: string }; lastPurge: string | null };
  tests: TestEvidence[];
  campaigns: CampaignReport[];
  /** a one-line overall reading: which campaign, if any, meets Phase 1 */
  summary: string;
}

/* ---------------- reading ---------------- */

const parse = (s: unknown) => { if (s == null) return null; try { return JSON.parse(String(s)); } catch { return null; } };
const all = (db: DatabaseSync, sql: string, ...a: any[]) => db.prepare(sql).all(...a) as any[];
const one = (db: DatabaseSync, sql: string, ...a: any[]) => db.prepare(sql).get(...a) as any;
const has = (db: DatabaseSync, t: string) => !!one(db, "SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?", t);
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const iso = (t: number) => new Date(t).toISOString();
const utcDay = (t: number | string) => (typeof t === "number" ? iso(t) : t).slice(0, 10);

/** Every observer run, oldest first, with its 429 record (per process: the longest streak can only be seen per run). */
export function observerRuns(db: DatabaseSync): ObserverRun[] {
  const runs = all(db, "SELECT id, status, started_at, ended_at, code_commit, config_json, summary_json FROM runs WHERE kind = 'observe' ORDER BY started_at, id");
  const batches = all(db, "SELECT run_id, digest_json FROM audit_log WHERE action = 'batch' AND row_key = 'observe-cycle' ORDER BY id");
  const lastObs = new Map(all(db, "SELECT run_id, max(available_at) AS t FROM observations WHERE run_id IN (SELECT id FROM runs WHERE kind = 'observe') GROUP BY run_id").map((x) => [x.run_id, x.t as string]));
  return runs.map((r) => {
    const summary = parse(r.summary_json);
    let count = 0, streak = 0, cycles = 0, source = "no cycle recorded";
    for (const b of batches) {
      if (b.run_id !== r.id) continue;
      const s = parse(b.digest_json)?.summary;
      cycles = Math.max(cycles, Number(s?.cycle ?? 0));
      if (s?.rpc429) { count = Math.max(count, Number(s.rpc429.count ?? 0)); streak = Math.max(streak, Number(s.rpc429.longestStreak ?? 0)); source = "cycle audit batches"; }
    }
    if (summary?.rpc429) {
      count = Math.max(count, Number(summary.rpc429.count ?? 0)); streak = Math.max(streak, Number(summary.rpc429.longestStreak ?? 0));
      source = source === "no cycle recorded" ? "run summary" : "cycle audit batches and run summary";
    }
    if (summary?.cycles != null) cycles = Math.max(cycles, Number(summary.cycles));
    return {
      id: r.id, status: r.status, startedAt: r.started_at, endedAt: r.ended_at, commit: r.code_commit, config: parse(r.config_json) ?? {}, summary,
      reason: summary?.reason ?? null, cycles, rpc429: { count, longestStreak: streak, source },
      lastActivity: [r.started_at, lastObs.get(r.id)].filter(Boolean).reduce((a: string, b: string) => (Date.parse(b) > Date.parse(a) ? b : a)),
    };
  });
}

/** The schedule a run follows: pools (as a set), cadence, offset, alignment. --until and caps are not part of it. */
export function scheduleKey(config: any): string {
  const pools = Array.isArray(config?.pools) ? [...config.pools].sort() : [];
  return canonicalJson({ pools, cadenceSec: config?.cadenceSec ?? null, offsetSec: config?.offsetSec ?? 0, align: !!config?.align });
}
export function describeSchedule(c: { cadenceSec: number; offsetSec: number; align: boolean; pools: string[] }): string {
  const mins = Math.round(c.cadenceSec / 60);
  if (!c.align) return `${c.pools.length} pools every ${mins} min, not aligned`;
  const slots: string[] = [];
  for (let t = c.offsetSec; t < 3600 && slots.length < 4; t += c.cadenceSec) slots.push(`:${String(Math.floor(t / 60) % 60).padStart(2, "0")}`);
  return `${c.pools.length} pools every ${mins} min at ${slots.join("/")}`;
}

/** Consecutive runs with the same schedule form one campaign; a different schedule starts a new one. */
export function campaigns(runs: ObserverRun[]): Campaign[] {
  const out: Campaign[] = [];
  for (const r of runs) {
    const key = scheduleKey(r.config);
    const last = out.at(-1);
    if (last && last.key === key) { last.runs.push(r); if (r.config?.until) last.until = r.config.until; continue; }
    out.push({
      id: r.id, key, runs: [r], cadenceSec: Number(r.config?.cadenceSec ?? 0), offsetSec: Number(r.config?.offsetSec ?? 0), align: !!r.config?.align,
      pools: Array.isArray(r.config?.pools) ? r.config.pools : [], until: r.config?.until ?? null,
    });
  }
  return out;
}

/* ---------------- delta reconstruction ---------------- */

function rawPayload(db: DatabaseSync, id: number): { p: any; codec: string | null; hash: string; pool: string | null } | null {
  const r = one(db, "SELECT o.pool, o.payload_json, o.payload_codec, o.content_hash, b.bytes FROM observations o LEFT JOIN blobs b ON b.sha256 = o.blob_sha256 WHERE o.id = ?", id);
  if (!r) return null;
  const p = r.payload_json != null ? JSON.parse(r.payload_json) : r.bytes != null ? JSON.parse(zlib.gunzipSync(r.bytes).toString("utf8")) : null;
  return { p, codec: r.payload_codec, hash: r.content_hash, pool: r.pool };
}

/**
 * Rebuild each delta observation from the store (the chain back to its keyframe) and compare the canonical JSON's
 * sha256 with the stored content hash. Ids in ascending order, so the previous read of the pool is usually cached.
 */
export function recheckDeltas(db: DatabaseSync, ids: number[]): Map<number, { ok: boolean; error?: string }> {
  const cache = new Map<string, { id: number; full: any }>();
  const out = new Map<number, { ok: boolean; error?: string }>();
  const build = (id: number, depth = 0): any => {
    if (depth > 10_000) throw new Error("delta chain too long");
    const r = rawPayload(db, id);
    if (!r || r.p == null) throw new Error(`observation ${id} has no payload`);
    if (r.codec !== DELTA_CODEC) return r.p;
    const c = r.pool ? cache.get(r.pool) : undefined;
    const base = c && c.id === r.p.base ? c.full : build(r.p.base, depth + 1);
    return applyDelta(base, r.p.delta as SnapshotDelta);
  };
  for (const id of [...ids].sort((a, b) => a - b)) {
    try {
      const r = rawPayload(db, id);
      if (!r) { out.set(id, { ok: false, error: "missing" }); continue; }
      const full = build(id);
      const ok = sha256(canonicalJson(full)) === r.hash;
      out.set(id, ok ? { ok } : { ok, error: "rebuilt snapshot does not match its content hash" });
      if (r.pool) cache.set(r.pool, { id, full });
    } catch (e) {
      out.set(id, { ok: false, error: (e as Error).message.slice(0, 200) });
    }
  }
  return out;
}

/* ---------------- exclusions (agent/corrections) ---------------- */

export interface ExclusionFile { file: string; generatedAt: string | null; exclusions: Array<{ featureId: number; name: string; runId: string | null }>; siblings: Array<{ runId?: string | null }> }
export function readCorrections(dir: string): ExclusionFile[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort().flatMap((f) => {
    const j = parse(fs.readFileSync(path.join(dir, f), "utf8"));
    if (!j || j.format !== "undertow-exclusions/1") return [];
    return [{ file: f, generatedAt: j.generatedAt ?? null, exclusions: j.exclusions ?? [], siblings: j.siblings ?? [] }];
  });
}

/* ---------------- tests ---------------- */

/** Map a vitest JSON report onto the three test criteria. */
export function testsFromVitest(json: any, commit: string, ranAt: string | null): TestEvidence {
  const groups: Record<"signing" | "proxy" | "purge", { passed: number; failed: number }> = { signing: { passed: 0, failed: 0 }, proxy: { passed: 0, failed: 0 }, purge: { passed: 0, failed: 0 } };
  for (const f of json?.testResults ?? []) {
    // a file that failed to load (import or syntax error) has no assertions: its criteria fail rather than go unchecked
    if (f.status === "failed" && !(f.assertionResults ?? []).length) {
      const name = String(f.name ?? "");
      for (const g of /safety\.test/.test(name) ? (["signing", "proxy"] as const) : /retention\.test/.test(name) ? (["purge"] as const) : []) groups[g].failed++;
    }
  }
  for (const f of json?.testResults ?? []) for (const a of f.assertionResults ?? []) {
    const top = String(a.ancestorTitles?.[0] ?? "");
    const g = top.startsWith("static scan: no signing code") ? "signing" : top === "read-only RPC guard" ? "proxy"
      : top === "CoinGecko retention" || /purged by a later cycle/.test(String(a.title)) ? "purge" : null;
    if (!g) continue;
    if (a.status === "passed") groups[g].passed++; else if (a.status === "failed") groups[g].failed++;
  }
  const st = (x: { passed: number; failed: number }): Status => (x.failed ? "fail" : x.passed ? "pass" : "not-checked");
  return { commit, ranAt, signing: st(groups.signing), proxy: st(groups.proxy), purge: st(groups.purge), counts: groups };
}

/* ---------------- the report ---------------- */

export interface Options { asOf?: string; storeName?: string; corrections?: ExclusionFile[]; tests?: TestEvidence[]; deltaRecheck?: boolean }

export function acceptance(db: DatabaseSync, opts: Options = {}): AcceptanceReport {
  const asOfMs = Date.parse(opts.asOf ?? new Date().toISOString());
  const asOf = iso(asOfMs);
  const corrections = opts.corrections ?? [];
  const runs = observerRuns(db);
  const camps = campaigns(runs);
  const ledger: Record<string, Record<string, number>> = {};
  for (const r of all(db, "SELECT day, counter, n FROM budget_ledger")) (ledger[r.day] ??= {})[r.counter] = Number(r.n);

  const blobAll = one(db, "SELECT count(*) AS n, ifnull(sum(size), 0) AS raw, ifnull(sum(length(bytes)), 0) AS gz FROM blobs");
  const maxCad = Math.max(1800, ...camps.map((c) => c.cadenceSec || 0)) * 1000;
  const cgCutoff = iso(asOfMs - maxCad - CG_GRACE_MS);
  const cgOverdue = {
    payloads: has(db, "ephemeral_payloads") ? Number(one(db, "SELECT count(*) AS n FROM ephemeral_payloads WHERE expires_at < ?", cgCutoff).n) : 0,
    features: Number(one(db, "SELECT count(*) AS n FROM features WHERE expires_at IS NOT NULL AND expires_at < ?", cgCutoff).n),
    cutoff: cgCutoff,
  };
  const lastPurge = has(db, "purges") ? one(db, "SELECT max(at) AS t FROM purges")?.t ?? null : null;
  const tests = opts.tests ?? [];

  const reports = camps.map((c, ci): CampaignReport => {
    const runIds = c.runs.map((r) => r.id);
    const inRuns = `run_id IN (${runIds.map(() => "?").join(", ")})`;
    const C = c.cadenceSec * 1000, off = (c.offsetSec * 1000) % (C || 1);
    const slotOf = (t: number) => (C ? Math.floor((t - off) / C) * C + off : t);
    const last = c.runs.at(-1)!;
    // a run with no end recorded is alive only while it keeps writing. One followed by another campaign died before that
    // started (it ends there); one that wrote nothing for two cadences and a grace died without closing (reboot, sleep,
    // crash): its campaign is "stalled", and the slots since keep coming due until --until, as missed ones.
    const superseded = last.status === "running" && ci + 1 < camps.length;
    const running = last.status === "running" && !superseded;
    const stalled = running && asOfMs - Date.parse(last.lastActivity) > 2 * (C || 1_800_000) + STALL_GRACE_MS;
    const deadRun = (r: ObserverRun) => r.status === "running" && (r !== last || !running || stalled);
    const obs = all(db, `SELECT id, kind, pool, observed_at, key, payload_json, payload_codec, summary_json FROM observations WHERE ${inRuns} AND kind IN ('pool-snapshot', 'pool-skipped', 'pool-read-error', 'schedule-gap') ORDER BY id`, ...runIds);

    // the slots due: from the campaign's first slot to the last one that has fully elapsed (running) or started
    // before the campaign ended (ended), never past --until
    const firstObs = obs.find((o) => o.kind !== "schedule-gap");
    const ceilSlot = (t: number) => { const s = slotOf(t); return s < t ? s + C : s; };
    const startMs = Date.parse(c.runs[0].startedAt);
    let first = C ? ceilSlot(startMs) : null;
    if (first !== null && firstObs) first = Math.min(first, slotOf(Date.parse(firstObs.observed_at)));
    const untilMs = c.until ? Date.parse(c.until) : Infinity;
    // an ended campaign ends at its last run's end, and never after the next campaign started
    const nextStart = ci + 1 < camps.length ? Date.parse(camps[ci + 1].runs[0].startedAt) : Infinity;
    const endMs = running ? Math.min(asOfMs, untilMs) : Math.min(Date.parse(last.endedAt ?? asOf), untilMs, nextStart);
    const due: number[] = [];
    if (c.align && first !== null && C) {
      for (let s = first; ; s += C) {
        if (running ? s + C > endMs : s >= endMs) break;
        due.push(s);
        if (due.length > 100_000) break;
      }
    }
    const pools = new Set(c.pools);
    const cap = new Map<number, Set<string>>(), skp = new Map<number, Set<string>>(), err = new Map<number, Set<string>>();
    const add = (m: Map<number, Set<string>>, s: number, p: string) => { let x = m.get(s); if (!x) m.set(s, (x = new Set())); x.add(p); };
    const gapObs: CampaignReport["gaps"]["scheduleGapObservations"] = [];
    const deltaIds: number[] = [], fullSizes: number[] = [], deltaSizes: number[] = [];
    let keyframes = 0;
    for (const o of obs) {
      const t = Date.parse(o.observed_at);
      if (o.kind === "schedule-gap") { const p = parse(o.payload_json) ?? {}; gapObs.push({ from: p.from ?? o.observed_at, to: p.to ?? o.observed_at, missedSlots: Number(p.missedSlots ?? 0), run: null }); continue; }
      if (!o.pool || !pools.has(o.pool)) continue;
      if (o.kind === "pool-snapshot") {
        add(cap, slotOf(t), o.pool);
        const s = parse(o.summary_json) ?? {};
        if (typeof s.fullBytesGz === "number") fullSizes.push(s.fullBytesGz);
        if (o.payload_codec === DELTA_CODEC) { deltaIds.push(Number(o.id)); if (typeof s.deltaBytesGz === "number") deltaSizes.push(s.deltaBytesGz); } else keyframes++;
      } else if (o.kind === "pool-skipped" && (o.key === "budget" || o.key == null)) {
        const ps = parse(o.payload_json)?.slot;
        add(skp, ps ? slotOf(Date.parse(ps)) : slotOf(t), o.pool);
      } else if (o.kind === "pool-read-error") add(err, slotOf(t), o.pool);
    }

    // per UTC day
    const days = new Map<string, CampaignReport["perDay"][number]>();
    const dayRow = (d: string) => {
      let r = days.get(d);
      if (!r) {
        const L = ledger[d] ?? {};
        days.set(d, (r = { day: d, due: 0, captured: 0, skipped: 0, errors: 0, rate: null, gpa: L.gpa ?? 0, gpaCap: c.runs.find((x) => x.config?.dailyCaps?.gpa)?.config.dailyCaps.gpa ?? null,
          deltaChecks: 0, deltaFailed: 0, ledgerDeltaOk: L["delta-checks-ok"] ?? 0, ledgerDeltaFailed: L["delta-checks-failed"] ?? 0, ledger429Streak: L["rpc-429-longest-streak"] ?? 0 }));
      }
      return r;
    };
    const missingSlots: Array<{ s: number; missing: number; errors: number }> = [];
    for (const s of due) {
      const r = dayRow(utcDay(s));
      const got = new Set([...(cap.get(s) ?? [])]);
      const skipped = [...(skp.get(s) ?? [])].filter((p) => !got.has(p));
      const errors = [...(err.get(s) ?? [])].filter((p) => !got.has(p)).length;
      r.due += pools.size; r.captured += got.size; r.skipped += skipped.length; r.errors += errors;
      const miss = pools.size - got.size - skipped.length;
      if (miss > 0) missingSlots.push({ s, missing: miss, errors });
    }
    // delta checks of this campaign, by the day of the read
    const recheck = opts.deltaRecheck === false ? null : recheckDeltas(db, deltaIds);
    const deltaDay = new Map(obs.filter((o) => o.payload_codec === DELTA_CODEC).map((o) => [Number(o.id), utcDay(o.observed_at)]));
    if (recheck) for (const [id, r] of recheck) { const d = dayRow(deltaDay.get(id)!); d.deltaChecks++; if (!r.ok) d.deltaFailed++; }
    const perDay = [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
    for (const d of perDay) d.rate = d.due ? (d.captured + d.skipped) / d.due : null;

    // gaps: consecutive due slots with missing reads, merged
    const missing: CampaignReport["gaps"]["missing"] = [];
    for (const m of missingSlots) {
      const prev = missing.at(-1);
      if (prev && Date.parse(prev.to) + C === m.s) { prev.to = iso(m.s); prev.slots++; prev.missingReads += m.missing; prev.errors += m.errors; }
      else missing.push({ from: iso(m.s), to: iso(m.s), slots: 1, missingReads: m.missing, errors: m.errors });
    }

    // criteria
    const crit: Criterion[] = [];
    const spanH = (due.length * C) / 3_600_000;
    const plannedSlots = c.align && first !== null && Number.isFinite(untilMs) ? Math.max(0, Math.ceil((untilMs - first) / C)) : null;
    const plannedH = plannedSlots !== null ? (plannedSlots * C) / 3_600_000 : null;
    const needH = TARGETS.days * 24;
    const fmtH = (h: number) => `${Math.floor(h / 24)} d ${(h % 24).toFixed(1).replace(/\.0$/, "")} h`;
    crit.push({
      id: "duration", label: "7 consecutive days of scheduled slots",
      status: spanH >= needH ? "pass" : running ? "pending" : "fail",
      value: `${fmtH(spanH)} of ${TARGETS.days} d${running ? " so far" : ""}` + (plannedH !== null ? `; planned ${fmtH(plannedH)} (first slot ${first !== null ? iso(first) : "—"}, --until ${c.until})` : "") +
        (running && plannedH !== null && plannedH < needH ? `, short of ${TARGETS.days} d (see at risk)` : ""),
      detail: { dueSlots: due.length, spanHours: spanH, plannedSlots, plannedHours: plannedH },
    });
    const tot = perDay.reduce((a, d) => ({ due: a.due + d.due, ok: a.ok + d.captured + d.skipped }), { due: 0, ok: 0 });
    const worst = perDay.filter((d) => d.due).reduce<CampaignReport["perDay"][number] | null>((w, d) => (!w || (d.rate ?? 1) < (w.rate ?? 1) ? d : w), null);
    const pctS = (x: number | null) => (x == null ? "—" : `${(x * 100).toFixed(1)} %`);
    crit.push({
      id: "capture", label: "≥ 95 % of scheduled reads captured or skipped-by-budget, every UTC day",
      status: !c.align ? "not-checked" : !tot.due ? "pending" : perDay.every((d) => !d.due || (d.rate ?? 0) >= TARGETS.captureMin) ? (running ? "pending" : "pass") : "fail",
      value: !c.align ? "not an aligned schedule: no slots to count" : `${tot.ok} of ${tot.due} (${pctS(tot.due ? tot.ok / tot.due : null)}); lowest day ${worst ? `${worst.day} ${pctS(worst.rate)}` : "—"}`,
    });
    const worstRun = c.runs.reduce((w, r) => (r.rpc429.longestStreak > w.rpc429.longestStreak ? r : w), c.runs[0]);
    const r429Fail = c.runs.some((r) => r.rpc429.longestStreak > TARGETS.max429Streak);
    crit.push({
      id: "rpc429", label: "no run of more than 3 consecutive 429s",
      status: r429Fail ? "fail" : !c.runs.some((r) => r.cycles) ? (running ? "pending" : "fail") : running ? "pending" : "pass",
      value: c.runs.map((r) => `${r.id.slice(-8)}: longest ${r.rpc429.longestStreak}, ${r.rpc429.count} in all`).join("; ") + (r429Fail ? ` (fails: ${worstRun.id.slice(-8)} reached ${worstRun.rpc429.longestStreak})` : ""),
    });
    const checked = recheck ? recheck.size : 0, failedIds = recheck ? [...recheck].filter(([, r]) => !r.ok).map(([id, r]) => ({ id, error: r.error })) : [];
    const daysNoCheck = perDay.filter((d) => d.due && !d.deltaChecks).map((d) => d.day);
    crit.push({
      id: "delta", label: "delta-chain reconstruction byte-identical in 100 % of daily checks",
      status: !recheck ? "not-checked" : failedIds.length || perDay.some((d) => d.ledgerDeltaFailed) ? "fail" : running ? "pending" : !checked || daysNoCheck.length ? "fail" : "pass",
      value: !recheck ? "skipped (--skip-delta-recheck)" : `${checked - failedIds.length} of ${checked} deltas rebuilt identically by this script` +
        `; observer's own checks (store-wide, per day): ${perDay.map((d) => `${d.day} ${d.ledgerDeltaOk} ok / ${d.ledgerDeltaFailed} failed`).join(", ") || "—"}` +
        (daysNoCheck.length ? `; days with no delta: ${daysNoCheck.join(", ")}` : ""),
      detail: failedIds.slice(0, 20),
    });
    const mD = median(deltaSizes), mF = median(fullSizes);
    crit.push({
      id: "deltaSize", label: "median delta size measured and recorded",
      status: mD != null ? "pass" : running ? "pending" : "fail",
      value: mD != null ? `median delta ${(mD / 1024).toFixed(1)} KB gzip vs full ${mF != null ? (mF / 1024).toFixed(1) : "—"} KB (${mF && mD ? (mF / mD).toFixed(1) : "—"}× smaller), ${deltaSizes.length} deltas, ${keyframes} keyframes` : "no delta recorded yet",
    });
    const gpaCap = perDay[0]?.gpaCap ?? null;
    const gpaOver = perDay.filter((d) => gpaCap != null && d.gpa > gpaCap);
    crit.push({
      id: "gpa", label: "getProgramAccounts ≤ the daily cap every day",
      status: gpaCap == null ? "not-checked" : gpaOver.length ? "fail" : running ? "pending" : "pass",
      value: gpaCap == null ? "no daily cap in the run config" : `${perDay.map((d) => `${d.day} ${d.gpa}`).join(", ")} of cap ${gpaCap} (store-wide, all runs that day)`,
    });
    // the tests as they were at each run's commit; a run with uncommitted code cannot be matched to a commit
    const commits = [...new Set(c.runs.map((r) => r.commit ?? "unknown"))];
    const testCrit = (id: "signing" | "proxy" | "purge", label: string, extra = "") => {
      const per = commits.map((cm) => {
        const ev = tests.find((t) => t.commit === cm.replace(/-dirty$/, ""));
        const st: Status = !ev ? "not-checked" : ev[id] === "pass" && cm.endsWith("-dirty") ? "pending" : ev[id];
        return { cm, st, text: !ev ? `${cm.slice(0, 7)}: not run (pass --run-tests)` : `${cm.slice(0, 7)}: ${ev.counts[id].passed} passed, ${ev.counts[id].failed} failed${ev.error ? ` (${ev.error})` : ""}${cm.endsWith("-dirty") ? ", but the run had uncommitted changes" : ""}` };
      });
      const st: Status = per.some((x) => x.st === "fail") ? "fail" : per.every((x) => x.st === "pass") ? "pass" : per.some((x) => x.st === "pending") ? "pending" : "not-checked";
      crit.push({ id, label, status: st, value: "at each run's commit: " + per.map((x) => x.text).join("; ") + extra });
    };
    testCrit("signing", "the no-signing static scan passes");
    testCrit("proxy", "the read-only RPC proxy test passes");
    testCrit("purge", "the CoinGecko purge deletes everything older than 24 h", `; store: ${cgOverdue.payloads} payloads and ${cgOverdue.features} values expired before ${cgOverdue.cutoff} (cycle + 15 min grace)`);
    const purge = crit.at(-1)!;
    if (cgOverdue.payloads || cgOverdue.features) purge.status = "fail";
    // history: payloads this campaign's runs purged later than expiry + one cycle + grace (e.g. after the PC slept)
    const lateMs = (C || 1_800_000) + CG_GRACE_MS;
    const late = has(db, "purged_payloads") ? one(db, `SELECT count(*) AS n, max((julianday(p.purged_at) - julianday(o.expires_at)) * 86400000) AS ms
      FROM purged_payloads p JOIN purges g ON g.id = p.purge_id JOIN observations o ON o.id = p.observation_id
      WHERE g.${inRuns} AND (julianday(p.purged_at) - julianday(o.expires_at)) * 86400000 > ?`, ...runIds, lateMs) : { n: 0, ms: null };
    if (Number(late.n)) {
      purge.status = "fail";
      purge.value += `; ${late.n} payloads purged late by this campaign's runs (up to ${(Number(late.ms) / 3_600_000).toFixed(1)} h after their expiry)`;
    }

    const atRisk: string[] = [];
    if (stalled) atRisk.push(`stalled: run ${last.id.slice(-8)} has no end recorded and has written nothing since ${last.lastActivity} (${((asOfMs - Date.parse(last.lastActivity)) / 3_600_000).toFixed(1)} h before ${asOf}); its process likely died (reboot, sleep or crash), and every slot since counts as missed until a restart`);
    if (running && plannedH !== null && plannedH < needH && spanH < needH) atRisk.push(`duration: the slots up to --until ${c.until} span ${fmtH(plannedH)}, ${((needH - plannedH) * 60).toFixed(0)} min short of ${TARGETS.days} d; the campaign fails this criterion unless its end moves to ≥ ${iso(first! + needH * 3_600_000)}`);

    // runs, restarts
    const perRun = c.runs.map((r) => ({ id: r.id, status: deadRun(r) ? "stalled" : r.status, startedAt: r.startedAt, endedAt: r.endedAt, commit: r.commit?.slice(0, 12) ?? null, cycles: r.cycles, rpc429: r.rpc429,
      reason: r.reason ?? (deadRun(r) ? `no end recorded; last written ${r.lastActivity}` : null) }));
    const restarts = c.runs.slice(1).map((r, i) => {
      const p = c.runs[i];
      const cause = p.status === "running" ? "the run before it has no end recorded (the process died without closing it)" : `${p.status}${p.reason ? `: ${p.reason}` : ""}`;
      return { run: r.id, at: r.startedAt, after: p.id, cause };
    });
    const prevCamp = ci > 0 ? camps[ci - 1] : null;
    const pl = prevCamp?.runs.at(-1);
    const precededBy = prevCamp && pl ? { run: pl.id, status: pl.status, reason: pl.reason, schedule: describeSchedule(prevCamp) } : null;

    // compression: blobs this campaign's observations point to
    const cb = one(db, `SELECT count(*) AS n, ifnull(sum(b.size), 0) AS raw, ifnull(sum(length(b.bytes)), 0) AS gz FROM blobs b WHERE b.sha256 IN (SELECT DISTINCT blob_sha256 FROM observations WHERE ${inRuns} AND blob_sha256 IS NOT NULL)`, ...runIds);
    const ex = corrections.map((f) => ({ f, ex: f.exclusions.filter((e) => e.runId && runIds.includes(e.runId)), sib: f.siblings.filter((e) => e.runId && runIds.includes(e.runId)) })).filter((x) => x.ex.length || x.sib.length);
    const byFeature: Record<string, number> = {};
    for (const x of ex) for (const e of x.ex) byFeature[e.name] = (byFeature[e.name] ?? 0) + 1;

    const verdict: CampaignReport["verdict"] = crit.some((x) => x.status === "fail") ? "FAIL" : crit.every((x) => x.status === "pass") ? "PASS" : stalled ? "STALLED" : running ? "IN PROGRESS" : "INCOMPLETE";
    return {
      id: c.id, runs: runIds, schedule: describeSchedule(c), pools: pools.size, firstSlot: first !== null ? iso(first) : null, lastDueSlot: due.length ? iso(due.at(-1)!) : null, dueSlots: due.length,
      status: stalled ? "stalled" : running ? "running" : "ended", verdict, criteria: crit, atRisk, perRun, perDay,
      gaps: { missing, scheduleGapObservations: gapObs }, restarts, precededBy,
      compression: { blobs: Number(cb.n), rawBytes: Number(cb.raw), storedBytes: Number(cb.gz), ratio: Number(cb.gz) ? Number(cb.raw) / Number(cb.gz) : null, medianFullBytesGz: mF, medianDeltaBytesGz: mD, keyframes, deltas: deltaIds.length },
      exclusions: { files: ex.map((x) => x.f.file), values: ex.reduce((a, x) => a + x.ex.length, 0), byFeature, siblings: ex.reduce((a, x) => a + x.sib.length, 0), generatedAt: ex.map((x) => x.f.generatedAt ?? "?") },
    };
  });

  const passed = reports.filter((r) => r.verdict === "PASS");
  const summary = passed.length
    ? `Phase 1 met by ${passed.map((r) => r.id).join(", ")}.`
    : `No campaign meets Phase 1 yet: ${reports.map((r) => `${r.id.slice(-8)} ${r.verdict}${r.verdict === "FAIL" ? ` (${r.criteria.filter((x) => x.status === "fail").map((x) => x.id).join(", ")})` : ""}`).join("; ") || "no observer runs"}.` +
      reports.flatMap((r) => r.atRisk.map((x) => ` At risk, ${r.id.slice(-8)}: ${x}.`)).join("");
  return {
    format: "undertow-phase1-acceptance/1", asOf, store: opts.storeName ?? "", generatedAt: new Date().toISOString(), targets: TARGETS,
    storeWide: { compression: { blobs: Number(blobAll.n), rawBytes: Number(blobAll.raw), storedBytes: Number(blobAll.gz), ratio: Number(blobAll.gz) ? Number(blobAll.raw) / Number(blobAll.gz) : null }, cgOverdue, lastPurge },
    tests, campaigns: reports, summary,
  };
}

/* ---------------- text ---------------- */

const MARK: Record<Status, string> = { pass: "PASS", fail: "FAIL", pending: "pending", "not-checked": "not checked" };
const cell = (s: string) => s.replace(/\|/g, "\\|");
export function toMarkdown(r: AcceptanceReport): string {
  const L: string[] = [];
  L.push(`# Undertow Phase 1 acceptance, as of ${r.asOf}`, "");
  L.push(`Store: \`${r.store}\` (read through a VACUUM INTO copy). Targets: docs/agent/UNDERTOW-ARCHITECTURE.md §13, Phase 1. Each campaign is judged on its own.`, "");
  L.push(`**${r.summary}**`, "");
  for (const c of r.campaigns) {
    L.push(`## Campaign ${c.id}: ${c.verdict}`, "");
    L.push(`${c.schedule}; runs: ${c.runs.join(", ")}; ${c.status}; slots due ${c.dueSlots} (${c.firstSlot ?? "—"} to ${c.lastDueSlot ?? "—"}).`, "");
    if (c.precededBy) L.push(`Preceded by ${c.precededBy.run} (${c.precededBy.status}${c.precededBy.reason ? `: ${c.precededBy.reason}` : ""}; ${c.precededBy.schedule}), a separate campaign judged separately.`, "");
    for (const x of c.atRisk) L.push(`**At risk:** ${x}.`, "");
    L.push("| Criterion | Result | Numbers |", "|---|---|---|");
    for (const x of c.criteria) L.push(`| ${cell(x.label)} | ${MARK[x.status]} | ${cell(x.value)} |`);
    L.push("");
    L.push(`- Observer runs: ${c.perRun.map((p) => `${p.id} ${p.status}${p.reason ? ` (${p.reason})` : ""}, ${p.cycles} cycles, commit ${p.commit ?? "?"}, 429s ${p.rpc429.count} (longest streak ${p.rpc429.longestStreak})`).join("; ")}`);
    L.push(`- Restarts: ${c.restarts.length ? c.restarts.map((x) => `${x.run} at ${x.at} after ${x.after}: ${x.cause}`).join("; ") : "none"}`);
    L.push(`- Gaps: ${c.gaps.missing.length ? c.gaps.missing.map((g) => `${g.from}${g.slots > 1 ? ` to ${g.to}` : ""}: ${g.missingReads} reads missing over ${g.slots} slot(s)${g.errors ? ` (${g.errors} read errors)` : ""}`).join("; ") : "none in the due slots"}` +
      `${c.gaps.scheduleGapObservations.length ? `; schedule-gap observations: ${c.gaps.scheduleGapObservations.map((g) => `${g.from} to ${g.to} (${g.missedSlots} slots)`).join("; ")}` : ""}`);
    L.push(`- Compression: ${c.compression.ratio ? c.compression.ratio.toFixed(2) + "×" : "—"} (blob raw ${(c.compression.rawBytes / 1048576).toFixed(1)} MB / stored ${(c.compression.storedBytes / 1048576).toFixed(1)} MB, ${c.compression.blobs} blobs); ${c.compression.keyframes} keyframes, ${c.compression.deltas} deltas`);
    L.push(`- Excluded values (agent/corrections/): ${c.exclusions.values ? `${c.exclusions.values} (${Object.entries(c.exclusions.byFeature).map(([k, v]) => `${k} ${v}`).join(", ")}), ${c.exclusions.siblings} siblings; from ${c.exclusions.files.join(", ")} generated ${c.exclusions.generatedAt.join(", ")}` : "none listed"}`);
    L.push("", "| UTC day | due | captured | skipped (budget) | errors | rate | gPA / cap | deltas rebuilt (failed) | 429 streak (day, all runs) |", "|---|---|---|---|---|---|---|---|---|");
    for (const d of c.perDay) L.push(`| ${d.day} | ${d.due} | ${d.captured} | ${d.skipped} | ${d.errors} | ${d.rate == null ? "—" : (d.rate * 100).toFixed(1) + " %"} | ${d.gpa} / ${d.gpaCap ?? "—"} | ${d.deltaChecks} (${d.deltaFailed}) | ${d.ledger429Streak} |`);
    L.push("");
  }
  const sw = r.storeWide;
  L.push(`Store-wide: blobs ${sw.compression.ratio ? sw.compression.ratio.toFixed(2) + "×" : "—"} (${(sw.compression.rawBytes / 1048576).toFixed(1)} MB raw / ${(sw.compression.storedBytes / 1048576).toFixed(1)} MB stored); last purge ${sw.lastPurge ?? "never"}; CoinGecko overdue ${sw.cgOverdue.payloads} payloads, ${sw.cgOverdue.features} values.`);
  L.push(`Tests (safety.test.ts, retention.test.ts at each run's commit): ${r.tests.length ? r.tests.map((t) => `${t.commit.slice(0, 7)} (${t.ranAt}): signing ${MARK[t.signing]}, proxy ${MARK[t.proxy]}, purge ${MARK[t.purge]}${t.error ? `, ${t.error}` : ""}`).join("; ") : "not run"}.`);
  return L.join("\n") + "\n";
}

/* ---------------- CLI ---------------- */

function git(args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 1 << 26 });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
}

/**
 * Run the safety and retention tests as they were at `commit`: `git archive` of agent/, src/, baselines/ and the root
 * configs into a temporary folder under agent/data (gitignored, and inside this checkout so node_modules resolves),
 * vitest there with a JSON reporter, then the folder is deleted. Nothing else in the repository changes.
 */
function runTestsAt(commit: string): TestEvidence {
  const ranAt = new Date().toISOString();
  if (!git(["cat-file", "-e", `${commit}^{commit}`]).ok) return { ...testsFromVitest(null, commit, ranAt), error: "commit not in this clone" };
  const base = path.join(REPO_ROOT, "agent", "data", "acceptance");
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, `tests-${commit.slice(0, 7)}-`));
  try {
    const tar = path.join(dir, "src.tar");
    const want = ["agent", "src", "baselines", "package.json", "tsconfig.json", "vitest.config.ts"].filter((p) => git(["cat-file", "-e", `${commit}:${p}`]).ok);
    if (!git(["archive", "--format=tar", "-o", tar, commit, ...want]).ok) return { ...testsFromVitest(null, commit, ranAt), error: "git archive failed" };
    const x = spawnSync("tar", ["-xf", "src.tar"], { cwd: dir });
    if (x.status !== 0) return { ...testsFromVitest(null, commit, ranAt), error: "tar failed" };
    const out = path.join(dir, "vitest.json");
    const vitest = path.join(path.dirname(createRequire(import.meta.url).resolve("vitest/package.json")), "vitest.mjs");
    spawnSync(process.execPath, [vitest, "run", "--config", "agent/vitest.config.ts", "agent/observe/safety.test.ts", "agent/store/retention.test.ts", "--reporter=json", `--outputFile=${out}`],
      { cwd: dir, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, UNDERTOW_DB: path.join(dir, "unused.sqlite") } });
    const json = fs.existsSync(out) ? parse(fs.readFileSync(out, "utf8")) : null;
    return json ? testsFromVitest(json, commit, ranAt) : { ...testsFromVitest(null, commit, ranAt), error: "vitest wrote no report" };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
  const src = val("db");
  if (!src) { console.error("usage: acceptance.ts --db <store> [--as-of <iso>] [--run-tests] [--json <file>] [--md <file>] [--corrections <dir>] [--skip-delta-recheck]"); process.exit(2); }
  if (!fs.existsSync(src)) { console.error(`${src}: no such store`); process.exit(2); }
  const asOf = val("as-of") ?? new Date().toISOString();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "undertow-accept-"));
  const copy = path.join(tmp, "copy.sqlite");
  const ro = new DatabaseSync(src, { readOnly: true });
  try { ro.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`); } finally { ro.close(); }
  const db = new DatabaseSync(copy, { readOnly: true });
  try {
    const commits = [...new Set(observerRuns(db).map((r) => r.commit?.replace(/-dirty$/, "")).filter((x): x is string => !!x))];
    const tests = args.includes("--run-tests") ? commits.map((c) => { console.error(`running safety and retention tests at ${c.slice(0, 7)} …`); return runTestsAt(c); }) : [];
    const report = acceptance(db, {
      asOf, storeName: path.resolve(src), tests, deltaRecheck: !args.includes("--skip-delta-recheck"),
      corrections: readCorrections(val("corrections") ?? path.join(REPO_ROOT, "agent", "corrections")),
    });
    const md = toMarkdown(report);
    process.stdout.write(md);
    const write = (f: string | undefined, text: string) => { if (!f) return; fs.mkdirSync(path.dirname(path.resolve(f)), { recursive: true }); fs.writeFileSync(f, text); };
    write(val("json"), JSON.stringify(report, null, 1) + "\n");
    write(val("md"), md);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
