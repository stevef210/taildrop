/** Worker thread for the token view: solves merged multi-venue markets off the server's event loop. */
import { parentPort } from "node:worker_threads";
import { solveLevels, type SolveArgs } from "./token.js";

parentPort!.on("message", ({ id, args }: { id: number; args: SolveArgs }) => {
  try {
    parentPort!.postMessage({ id, result: solveLevels(args) });
  } catch (e) {
    parentPort!.postMessage({ id, error: (e as Error).message });
  }
});
