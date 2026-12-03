/** Worker thread for the token and route views: solves merged multi-venue markets off the server's event loop. */
import { parentPort } from "node:worker_threads";
import { solveLevels, curvesAt, type SolveArgs, type CurvesArgs } from "./token.js";

parentPort!.on("message", ({ id, args }: { id: number; args: SolveArgs | CurvesArgs }) => {
  try {
    parentPort!.postMessage({ id, result: "kind" in args && args.kind === "curves" ? curvesAt(args) : solveLevels(args as SolveArgs) });
  } catch (e) {
    parentPort!.postMessage({ id, error: (e as Error).message });
  }
});
