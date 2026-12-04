/**
 * Worker thread: solves merged multi-venue markets (token and route views), runs pool analyses
 * (TD-14) and writes the snapshot history off the server's event loop, so health checks and other
 * requests are not blocked on a small host. A pool snapshot arrives in wire form (src/fixture.ts
 * toWire); SDK verification needs the live SDK object and stays on the main thread.
 */
import { parentPort } from "node:worker_threads";
import { solveLevels, curvesAt, type SolveArgs, type CurvesArgs } from "./token.js";
import { analyzeSnapshot, type AnalyzeParams } from "./analysis.js";
import { fromWire, type WireSnapshot } from "./fixture.js";
import { writeRecord, loadSnapshotFile, type RecordPlan } from "./history.js";
import { stateDepth, type AttributionParams } from "./attribution.js";

export interface AnalyzeJob { kind: "analyze"; snap: WireSnapshot; params: AnalyzeParams }
export interface RecordJob { kind: "record"; snap: WireSnapshot; plan: RecordPlan }
/** R_0…R_kMax and Q of one kept snapshot file (the What changed time series) */
export interface DepthJob { kind: "depth"; file: string; params: AttributionParams & { kMax: number } }
type Job = SolveArgs | CurvesArgs | AnalyzeJob | RecordJob | DepthJob;

function run(args: Job) {
  if ("kind" in args) {
    if (args.kind === "analyze") return analyzeSnapshot(fromWire(args.snap), { ...args.params, verify: false });
    if (args.kind === "record") { writeRecord(args.plan, fromWire(args.snap)); return true; }
    if (args.kind === "curves") return curvesAt(args);
    if (args.kind === "depth") return stateDepth(loadSnapshotFile(args.file), args.params);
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
