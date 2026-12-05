/**
 * The Discoveries pages' state and wording rules, without the DOM (web/src/Discoveries.tsx renders them).
 * - The list is loaded once per page view. A failed request is "error", never an empty list: an empty
 *   list says the build has no discoveries, and on a permanent link it would say the recording is gone.
 * - The counterfactual table names only what the stress test computed: past its search limit it has
 *   no depth and no answer, which is not "survives".
 */
import { api, type Discovery } from "./api.js";

/** undefined while loading; "error" when the request failed (nothing is known about the build); else the items */
export type DiscoveryList = Discovery[] | "error" | undefined;

let listPromise: Promise<Discovery[] | "error"> | null = null;
/** The list, loaded once per page view (computed once on the server from committed files). A failure is not kept, so the next call retries. */
export const loadDiscoveries = (): Promise<Discovery[] | "error"> =>
  (listPromise ??= api.discoveries().then((r) => r.items).catch(() => { listPromise = null; return "error" as const; }));
/** Forget the loaded list (tests). */
export const resetDiscoveries = () => { listPromise = null; };

type Counterfactual = NonNullable<Discovery["counterfactual"]>;

/**
 * What the largest-LP stress test says about the sale after k withdrawals. "not-reached": k is beyond the
 * removals it computed (no depth), so it gives no answer there.
 */
export function conventionalVerdict(c: Counterfactual): "fails" | "survives" | "not-reached" {
  if (c.conventional.depthUsd === null) return "not-reached";
  return c.conventional.fails ? "fails" : "survives";
}
/** A method's "survives" is wrong only when the exact worst case fails for the same budget. */
export const survivesWrongly = (c: Counterfactual, says: "fails" | "survives" | "not-reached") => says === "survives" && c.exact.fails;

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const word = (n: number) => WORDS[n] ?? String(n);
/** The table's rows: the stress test, each price-aware baseline, greedy removal and the exact worst case. */
export const methodCount = (c: Counterfactual) => 3 + c.baselines.length;
/** "five ways to pick the wallets": the heading counts the rows the table has */
export const methodsHeading = (c: Counterfactual) => `Counterfactual: the same budget, ${word(methodCount(c))} ways to pick the wallets`;
/** the table's caption, naming the baselines only when there are some */
export function methodsCaption(c: Counterfactual): string {
  const n = c.baselines.length;
  const baselines = n ? `${word(n)} price-aware ranking${n === 1 ? "" : "s"}, ` : "";
  return `The largest-LP stress test, ${baselines}greedy removal and the exact worst case after ${c.k} withdrawal${c.k === 1 ? "" : "s"}`;
}
