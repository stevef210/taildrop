/**
 * Worker thread: solves merged multi-venue markets (token and route views) and runs pool analyses
 * (TD-14) off the server's event loop, so health checks and other requests are not blocked on a
 * small host. A pool analysis arrives as an encoded snapshot (src/fixture.ts), the same form the
 * snapshot history keeps; SDK verification needs the live SDK object and stays on the main thread.
 */
import { parentPort } from "node:worker_threads";
import { solveLevels, curvesAt, type SolveArgs, type CurvesArgs } from "./token.js";
import { analyzeSnapshot, type AnalyzeParams } from "./analysis.js";
import { decodeSnapshot } from "./fixture.js";

export interface AnalyzeJob { kind: "analyze"; snap: { snapshot: any; lbPair: any }; params: AnalyzeParams }

parentPort!.on("message", ({ id, args }: { id: number; args: SolveArgs | CurvesArgs | AnalyzeJob }) => {
  try {
    const result = "kind" in args && args.kind === "analyze" ? analyzeSnapshot(decodeSnapshot(args.snap), { ...args.params, verify: false })
      : "kind" in args && args.kind === "curves" ? curvesAt(args) : solveLevels(args as SolveArgs);
    parentPort!.postMessage({ id, result });
  } catch (e) {
    parentPort!.postMessage({ id, error: (e as Error).message });
  }
});
