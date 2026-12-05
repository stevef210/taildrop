/**
 * LLM hypothesis drafting: interface and switch only. It is OFF and is not built beyond this file.
 *
 * Why off: there is no API key for it, spec §9 sets the daily LLM token cap to 0 (off) by default, and §10 says the
 * Anthropic SDK goes in a separate agent/package.json only after the user agrees. Nothing in agent/ calls an LLM.
 *
 * The contract a future implementation must keep (spec §13 Phase 5, third criterion):
 *   - it only proposes: every draft goes through checker.ts like any other, and is written with proposeDraft(…,
 *     { llm: { model, inputTokens, outputTokens } }). hypothesis_drafts refuses an origin 'llm' row without llm_json,
 *     so 100 % of LLM drafts are logged with their tokens and the checker's verdict;
 *   - before each call it adds the call's tokens to budget_ledger counter 'llm-tokens' (Store.ledgerAdd) and refuses
 *     the call when the day's total would exceed the cap;
 *   - its prompt holds feature names, the catalog, the templates and anomaly summaries, never wallet guesses; its output
 *     is drafts only, never registrations or code.
 */
import type { CatalogEntry } from "./catalog.js";
import type { Candidate } from "./detectors.js";

export interface LlmUsage { model: string; inputTokens: number; outputTokens: number }

export interface LlmDraftRequest {
  /** recent anomaly hits, as summaries */
  anomalies: Array<Pick<Candidate, "detector" | "pool" | "asOf" | "summary" | "score">>;
  /** the features a draft may name */
  catalog: CatalogEntry[];
  /** existing templates (id, title), so it does not re-propose them */
  templates: Array<{ id: string; title: string }>;
  maxDrafts: number;
}

export interface LlmDraftResponse { drafts: unknown[]; usage: LlmUsage }

export interface LlmDrafter {
  readonly model: string;
  draft(req: LlmDraftRequest): Promise<LlmDraftResponse>;
}

/** budget_ledger counter an implementation charges */
export const LLM_TOKEN_COUNTER = "llm-tokens";
/** the default daily cap (spec §9: 0 = off) */
export const LLM_DAILY_TOKEN_CAP = 0;

export const LLM_DRAFTING = {
  enabled: false,
  reason: "off: no API key, the daily LLM token cap is 0 (spec §9), and the SDK needs the user's agreement first (spec §10)",
} as const;

/** The drafter to use, or null while drafting is off (always, in this build). */
export function llmDrafter(): LlmDrafter | null {
  return null;
}
