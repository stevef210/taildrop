/**
 * Simulator version (spec §8.2). Bump it on ANY change that moves a fill: an amount, fee, status, price level or
 * bin count of a FillRecord for the same inputs. Strategies are re-evaluated when it changes, and arms priced by
 * different versions are never compared. agent/sim/golden/fills.json pins the fill hashes of a fixed set of calls
 * under this version; sim.test.ts fails when a hash moves while the version stays the same.
 *
 * Changes that only add fields or reword notes still change the record hash: re-pin the golden file with
 * `npx tsx agent/sim/pin-fills.ts` and say in the commit that no amount moved.
 */
export const SIM_VERSION = "undertow-sim@1";
