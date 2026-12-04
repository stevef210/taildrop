/**
 * Worker thread: solves merged multi-venue markets (token and route views), runs pool analyses
 * (TD-14), the Architect, What changed and certificates (src/offthread.ts), and writes the
 * snapshot history off the server's event loop, so health checks and other requests are not
 * blocked on a small host. A pool snapshot arrives in wire form (src/fixture.ts
 * toWire); SDK verification needs the live SDK object and stays on the main thread.
 */
import { parentPort } from "node:worker_threads";
import { solveLevels, curvesAt, type SolveArgs, type CurvesArgs } from "./token.js";
import { analyzeSnapshot, type AnalyzeParams } from "./analysis.js";
import { fromWire, type WireSnapshot } from "./fixture.js";
import { writeRecord, loadSnapshotFile, type RecordPlan } from "./history.js";
import { stateDepth, type AttributionParams } from "./attribution.js";
import { anatomyFor, architectFor, changeFor, certificateFor, type AnatomyParams, type ArchitectParams } from "./offthread.js";
import type { Analysis } from "./analysis.js";
import type { CertContext } from "./certificate.js";
import { exitAnatomy, type AnatomyInput, type AnatomyOptions } from "./anatomy.js";

export interface AnalyzeJob { kind: "analyze"; snap: WireSnapshot; params: AnalyzeParams }
export interface RecordJob { kind: "record"; snap: WireSnapshot; plan: RecordPlan }
/** R_0…R_kMax and Q of one kept snapshot file (the What changed time series) */
export interface DepthJob { kind: "depth"; file: string; params: AttributionParams & { kMax: number } }
/** the Architect's design for one sale (src/offthread.ts) */
export interface ArchitectJob { kind: "architect"; snap: WireSnapshot; params: ArchitectParams }
/** What changed: attribution between an earlier snapshot `a` and the current read `b` */
export interface ChangeJob { kind: "change"; a: WireSnapshot; b: WireSnapshot; params: AttributionParams }
/** the Exit Certificate of an analysis (the analysis itself, SDK checks included, comes from the server) */
export interface CertificateJob { kind: "certificate"; snap: WireSnapshot; analysis: Analysis; ctx: CertContext }
/** Exit Anatomy for one sale (src/anatomy.ts) */
export interface AnatomyJob { kind: "anatomy"; snap: WireSnapshot; params: AnatomyParams }
/** Exit Anatomy from a recorded certificate's market and sale */
export interface AnatomyInputJob { kind: "anatomy-input"; input: AnatomyInput; opts: AnatomyOptions }
type Job = SolveArgs | CurvesArgs | AnalyzeJob | RecordJob | DepthJob | ArchitectJob | ChangeJob | CertificateJob | AnatomyJob | AnatomyInputJob;

function run(args: Job) {
  if ("kind" in args) {
    if (args.kind === "analyze") return analyzeSnapshot(fromWire(args.snap), { ...args.params, verify: false });
    if (args.kind === "record") { writeRecord(args.plan, fromWire(args.snap)); return true; }
    if (args.kind === "curves") return curvesAt(args);
    if (args.kind === "depth") return stateDepth(loadSnapshotFile(args.file), args.params);
    if (args.kind === "architect") return architectFor(fromWire(args.snap), args.params);
    if (args.kind === "change") return changeFor(fromWire(args.a), fromWire(args.b), args.params);
    if (args.kind === "certificate") return certificateFor(fromWire(args.snap), args.analysis, args.ctx);
    if (args.kind === "anatomy") return anatomyFor(fromWire(args.snap), args.params);
    if (args.kind === "anatomy-input") return exitAnatomy(args.input, args.opts);
  }
  return solveLevels(args as SolveArgs);
}

parentPort!.on("message", ({ id, args }: { id: number; args: Job }) => {
  try {
    parentPort!.postMessage({ id, result: run(args) });
  } catch (e) {
    parentPort!.postMessage({ id, error: (e as Error).message });
  }
});
