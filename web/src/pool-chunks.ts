/**
 * Pool-page modules, loaded on demand: the homepage never downloads or parses the Overview parts,
 * Who controls the exit, What changed, Strengthen, the Sensitivity map or Exit anatomy. PoolView calls
 * preloadPoolChunks() when it mounts, so the chunks arrive while the pool is still being read from
 * Solana, and each tab renders without a visible wait.
 *
 * Every component keeps its name and props; render them inside a <Suspense> boundary.
 */
import { lazy } from "react";

const overview = () => import("./OverviewParts");
const holders = () => import("./HoldersTab");
const changes = () => import("./ChangesTab");
const strengthen = () => import("./Strengthen");
const sensitivity = () => import("./SensitivityMap");
const anatomy = () => import("./Anatomy");

/** start loading every pool-page chunk; safe to call more than once (the browser caches each import) */
export function preloadPoolChunks() {
  for (const load of [overview, holders, changes, strengthen, sensitivity, anatomy]) load().catch(() => { /* retried when the tab renders */ });
}

export const Verdict = lazy(() => overview().then((m) => ({ default: m.Verdict })));
export const SnapshotMeta = lazy(() => overview().then((m) => ({ default: m.SnapshotMeta })));
export const WhyChart = lazy(() => overview().then((m) => ({ default: m.WhyChart })));
export const NumbersBehind = lazy(() => overview().then((m) => ({ default: m.NumbersBehind })));
export const WorstExecution = lazy(() => overview().then((m) => ({ default: m.WorstExecution })));
export const HoldersTab = lazy(() => holders().then((m) => ({ default: m.HoldersTab })));
export const ChangesPanel = lazy(() => changes().then((m) => ({ default: m.ChangesPanel })));
export const StrengthenPanel = lazy(() => strengthen().then((m) => ({ default: m.StrengthenPanel })));
export const StrengthenLine = lazy(() => strengthen().then((m) => ({ default: m.StrengthenLine })));
export const QuorumMapPanel = lazy(() => sensitivity().then((m) => ({ default: m.QuorumMapPanel })));
export const AnatomyTab = lazy(() => anatomy().then((m) => ({ default: m.AnatomyTab })));
export const ProtectionPanel = lazy(() => anatomy().then((m) => ({ default: m.ProtectionPanel })));
export const RecordedAnatomy = lazy(() => anatomy().then((m) => ({ default: m.RecordedAnatomy })));
