// Types for api.mjs (kept as plain JS so `node agent/ui/serve.mjs` needs no build step).
import type { DatabaseSync } from "node:sqlite";

export interface Phase { phase: number; name: string; fills: string }
export const DEFAULT_DB: string;
export function defaultKillFile(dbFile: string): string;
export function defaultVerifyFile(dbFile: string): string;
export const VERIFY_FORMAT: string;
export type Mood = "idle" | "think" | "warn" | "fail" | "party";
export const MOODS: Record<Mood, string>;
export interface EbbMood { mood: Mood; meaning: string; reason: string; evidence: string[] }
export const ROADMAP: Record<string, Phase>;
export const BUILT: Record<string, string>;
export const RESEARCH_TABLES: string[];
export const DATA_TABLES: string[];
export const PREVIEW_CHARS: number;
export interface KeyFeature { key: string; name: string; params: string; label: string; unit: string }
export const KEY_FEATURES: KeyFeature[];

export interface Run {
  id: string; kind: string; status: string; started_at: string; ended_at: string | null; code_commit: string | null;
  cadenceSec: number | null; offsetSec: number; align: boolean; until: string | null; pools: number | null;
  dailyCaps: { gpa?: number; rpcOther?: number; cg?: number } | null;
  rpc: { host: string | null; profile: string | null; readOnlyGuard: boolean | null } | null;
  summary: Record<string, any> | null;
  /** set when status is 'stalled': a 'running' run with no cycle for two cadences and 5 min (its process probably died) */
  stalled?: { lastActivity: string; quietSec: number; missedSlots: number | null };
}
export interface Verification {
  file: string | null; recorded: boolean; matches: boolean | null; ok: boolean | null; at: string | null; throughId: number | null; throughHead: string | null;
  linksSince: number | null; problems: number | null; uncovered: Record<string, number> | null; error: string | null;
}
export interface IntegrityLabels { linkage: string; content: string; contentState: "none" | "mismatch" | "failed" | "verified"; since: string | null }
export interface AuditInfo {
  links: number; linked: number; legacy: number; breaks: number[]; ok: boolean; head: string | null; headShort: string | null; lastAt: string | null;
  level: "linkage"; checked: string;
  /** set by getHealth: the recorded verify-audit result for this store, and the labels the GUI shows */
  content?: Verification; labels?: IntegrityLabels;
}
export interface RunStats { runId: string; cycles: number; since: string; scheduled: number; captured: number; skipped: number; captureRate: number | null; rpc429: { count: number; longestStreak: number };
  /** slots missed before this run's first slot (a restart's gap): booked to the day and the campaign, not to this run */
  gapBeforeRun: number }
export interface PoolHealth { pool: string; lastRead: string | null; ageSec: number | null; tier: string | null; stale: boolean }
export interface Health {
  now: string; run: Run | null; staleAfterSec: number;
  budget: Array<{ counter: string; label: string; n: number; cap: number | null }>;
  rpc: { day: string | null; poolReads: number | null; scheduledSlots: number | null; missedReads: number; skippedReads: number; dueReads: number | null; captureRate: number | null; rpc429: number; longest429Streak: number; longest429StreakRuns: string[]; deltaChecksOk: number; deltaChecksFailed: number; readErrors24h: number };
  thisRun: RunStats | null;
  pools: PoolHealth[]; stalePools: string[]; tiers: Record<string, number>; audit: AuditInfo;
  kill: { file: string | null; present: boolean | null; note: string };
  retention: { lastPurge: Record<string, any> | null; overduePayloads: number; overdueFeatures: number; awaitingPurge: { payloads: number; features: number }; purgeGraceSec: number };
  blobs: { n: number; rawBytes: number; storedBytes: number } | null;
  store: { path: string; bytes: number | null; walBytes: number | null } | null;
}
export interface State {
  now: string; mode: "PAPER ONLY";
  store: { path?: string; bytes?: number | null; walBytes?: number | null; schemaVersion: number | null; sqlite: string; readOnly: true };
  run: Run | null; runs: Run[];
  cycle: { n: number; slot: string | null; at: string; pools: number | null; read: number | null; missedSlots: number | null; rpc429: { count: number; longestStreak: number } | null } | null;
  cyclesTotal: number; lastRead: string | null; next: string | null; audit: AuditInfo; kill: Health["kill"];
  counts: Record<string, number | null>; empty: Record<string, Phase>; roadmap: Record<string, Phase>; built: Record<string, string>; champion: string | null; health: Health; ebb: EbbMood;
}
export interface LogLine { at: string; src: "audit_log" | "observations"; id: number; tag: string; run_id: string | null; text: string; hash: string | null }
export interface FeatureRow {
  name: string; version: number; params: string; value: unknown; truncated: boolean; unit: string | null; inputs_at: string; available_at: string;
  coingecko: boolean; expires_at: string | null; flags: string[] | null; researchValid: boolean | null; sourceClass: string | null; tierRequired: string | null;
}
export interface PoolView {
  pool: string; pair: string | null; ageSec: number | null; stale: boolean; key: Record<string, unknown>; features: FeatureRow[];
  snapshot: { id: number; observed_at: string; slot: number | null; tier: string | null; flags: string[]; reasons: string[]; positions: number | null; bins: number | null; limitOrders: number | null; activeId: number | null; storage: string; run_id: string | null } | null;
}
export interface Pools { now: string; keyFeatures: KeyFeature[]; staleAfterSec: number; pools: PoolView[]; contracts: string; notBuilt: { anomalies: Phase; edges: Phase } }
export type HypothesisStatus = "proposed" | "rejected" | "registered" | "testing" | "supported" | "retired";
export const HYPOTHESIS_STATUSES: HypothesisStatus[];
export interface CheckerIssue { code: string; message: string; feature: string | null }
export interface DraftRow {
  draft: string; hypothesis: string | null; family: string; origin: string; template: string | null; statement: string;
  verdict: "pass" | "fail"; issues: CheckerIssue[]; status: HypothesisStatus | null; statusAt: string | null; statusReason: string | null;
  trialNo: number | null; preregHash: string | null; preregHashShort: string | null; preregHashOk: boolean | null;
  registeredAt: string | null; outcomeFrom: string | null; holdoutFrom: string | null; anomalies: number; proposedAt: string;
}
export interface FamilyTrialsRow { family: string; trials: number; last_trial_no: number; registered: number; testing: number; supported: number; rejected: number; retired: number; first_registered_at: string; last_registered_at: string }
export interface Hypotheses {
  available: boolean; schemaVersion: number | null; drafts: DraftRow[];
  lifecycle: (Record<HypothesisStatus, number> & { rejectedByChecker: number; rejectedByTest: number }) | null;
  families: FamilyTrialsRow[];
  prereg: { registered: number; gaps: Array<{ hypothesis: string; problem: string }>; hashMismatch: string[]; ok: boolean; checked: string } | null;
  notBuilt: { llm: string; verdicts: string };
}
export interface AnomalyRow {
  id: string; detector: string; pool: string; pair: string | null; observationId: number | null; asOf: string; inputsAt: string;
  score: number; scoreUnit: string | null; tier: "unusual" | "significant"; direction: "up" | "down" | null; summary: string; template: string | null; drafts: string[];
}
export interface Anomalies {
  available: boolean; schemaVersion: number | null; total: number; limit: number; rows: AnomalyRow[];
  byDetector: Array<{ detector: string; n: number; pools: number; last: string }>;
  notBuilt: { significant: string; ladder: string };
}
export interface Opts { now?: number; dbFile?: string | null; killFile?: string | null; verifyFile?: string | null }

export function openReadOnly(file: string): DatabaseSync;
export function withStore<T>(file: string, fn: (db: DatabaseSync) => T): T;
export function tableCounts(db: DatabaseSync): Record<string, number | null>;
export function getRuns(db: DatabaseSync): Run[];
export function slotsBetween(run: Pick<Run, "cadenceSec" | "offsetSec" | "align" | "until"> | null | undefined, fromMs: number, toMs: number): number | null;
export function nextSlot(run: Pick<Run, "status" | "cadenceSec" | "offsetSec" | "align" | "until"> | null | undefined, now: number): string | null;
export function auditInfo(db: DatabaseSync): AuditInfo;
export function readVerification(db: DatabaseSync, file: string | null | undefined): Verification;
export function integrityLabels(audit: AuditInfo, v: Verification | null | undefined): IntegrityLabels;
export function researchMood(db: DatabaseSync, health: Health, now?: number): EbbMood;
export function getHealth(db: DatabaseSync, opts?: Opts): Health;
export function getState(db: DatabaseSync, opts?: Opts): State;
export function getLogs(db: DatabaseSync, opts?: { limit?: number | string | null }): { lines: LogLine[]; limit: number };
export function getPools(db: DatabaseSync, opts?: { now?: number }): Pools;
export function getHypotheses(db: DatabaseSync): Hypotheses;
export function getAnomalies(db: DatabaseSync, opts?: { limit?: number | string | null }): Anomalies;
export function getRegistry(db: DatabaseSync): Array<{ name: string; version: number; unit: string; definition: string; inputs: unknown; module: string }>;
export function handleApi(method: string | undefined, url: string | undefined, opts: Opts & { dbFile: string }): { status: number; body: any };
