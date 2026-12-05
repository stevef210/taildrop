/**
 * Hypothesis templates drawn from the quant note (docs/research/QUANT-ANOMALIES.md). Each names its features from the
 * registry (agent/observe/features), an estimand of docs/agent/ESTIMANDS.md, a falsifier, and an outcome window with
 * units. Thresholds are registered constants: a different threshold is a new template version, and every registered
 * instance is one trial of its family (§8.2).
 *
 * A template is a population-level claim about the watchlist. A detector hit does not create a new claim about one
 * pool: it proposes the template it belongs to, citing the hit as evidence (pipeline.ts), and only the first proposal
 * of the same testable content is written.
 */
import { DRAFT_SCHEMA, type FeatureRef, type HypothesisDraft, type Origin } from "./types.js";

const MIN = 60_000;
/** decisions are taken 60 s after the decision read is available (every chain feature's latency is ≤ 20 s) */
const DECISION = { latencyBudgetMs: 60_000 };
const POPULATION = "research-valid reads of the watchlist pools (agent/watchlists), one decision observation per pool and read";

const ref = (name: string, params: string, role: FeatureRef["role"], lag: number, history?: number): FeatureRef =>
  history === undefined ? { name, version: 1, params, role, lag } : { name, version: 1, params, role, lag, history };

/** the F2 falsifier shape of §8.1, stated per template */
const f2Falsifier = (effect: string, sign: "below" | "above") =>
  `Rejected if, at the planned sample size (≥ 20 complete UTC-day units, ≥ 14 days and ≥ 30 pools of research-valid reads after registration), ` +
  `the 95 % confidence sequence on day units for ${effect} includes 0 or lies ${sign === "below" ? "above" : "below"} 0, ` +
  `or the day-unit estimate has the predicted sign in fewer than two-thirds of weekly folds, or the sealed 7-day holdout, read once, does not show the predicted sign.`;

export interface Template {
  id: string;
  version: number;
  title: string;
  /** where in the quant note it comes from */
  source: string;
  make(origin: Origin, anomalies?: string[]): HypothesisDraft;
}

function template(id: string, version: number, title: string, source: string, body: Omit<HypothesisDraft, "schema" | "origin" | "template" | "evidence">): Template {
  return {
    id, version, title, source,
    make: (origin, anomalies = []) => ({ schema: DRAFT_SCHEMA, ...body, origin, template: `${id}@${version}`, evidence: { anomalies: [...anomalies].sort(), source } }),
  };
}

export const TEMPLATES: Template[] = [
  template("depth-damage-persists", 1, "Depth damage persists",
    "QUANT-ANOMALIES.md F5 and anomaly 11 (E6d): after a fall of 25 % or more in depth with no withdrawals, pool-demeaned log depth is −0.55 three hours later", {
      family: "F2.signals",
      statement: "After R_1 falls by 25 % or more between consecutive reads with no LP exiting, R_1 three hours later is still below its level before the fall.",
      mechanism: "A fall without withdrawals comes from the price moving the sale band away from where LPs sit; LPs re-center slowly, so the damage outlasts the move.",
      population: POPULATION,
      rule: "event: eq.worst1[eps=0.05] at lag 0 ≤ 0.75 × its value at lag −1 (reads ≤ 90 min apart) and lp.exited_owners = 0 at lag 0; non-event: every other decision observation with both reads",
      features: [ref("eq.worst1", "eps=0.05", "condition", 0), ref("eq.worst1", "eps=0.05", "condition", -1), ref("lp.exited_owners", "", "condition", 0), ref("eq.worst1", "eps=0.05", "outcome", 6)],
      estimand: "F2.signal.event-contrast@1",
      outcome: {
        variable: "ln(R_1 at the first research-valid read 150–210 min after the decision / R_1 at lag −1), event mean minus non-event mean, per day",
        windowStartMs: 150 * MIN, windowEndMs: 210 * MIN, units: "natural-log ratio of R_1 (dimensionless)", direction: "negative", minEffect: -0.1,
      },
      falsifier: f2Falsifier("the event − non-event difference in the 3-hour log ratio of R_1", "below"),
      decision: DECISION,
    }),
  template("crunch-clustering", 1, "Depth crunches cluster",
    "QUANT-ANOMALIES.md anomaly 12 (E3c/d): P(crunch | own crunch last cycle) 21.9 % against 16.3 %; regime-dependent", {
      family: "F2.signals",
      statement: "A pool whose R_1 just fell by 10 % or more is more likely than other pools to see R_1 fall by 10 % or more again at its next read.",
      mechanism: "Crunches self-excite: the same LPs re-balance in steps, and a price move that pushed the band off liquidity often continues.",
      population: POPULATION,
      rule: "event: eq.worst1[eps=0.05] at lag 0 ≤ 0.90 × lag −1; outcome indicator: eq.worst1 at lag +1 ≤ 0.90 × lag 0 (reads ≤ 45 min apart)",
      features: [ref("eq.worst1", "eps=0.05", "condition", 0), ref("eq.worst1", "eps=0.05", "condition", -1), ref("eq.worst1", "eps=0.05", "outcome", 1)],
      estimand: "F2.signal.event-contrast@1",
      outcome: {
        variable: "1 if R_1 falls ≥ 10 % from the decision read to the next read, else 0; event share minus non-event share, per day",
        windowStartMs: 1, windowEndMs: 45 * MIN, units: "probability (share of decision observations)", direction: "positive", minEffect: 0.03,
      },
      falsifier: f2Falsifier("P(crunch next read | crunch now) − P(crunch next read | no crunch now)", "above"),
      decision: DECISION,
    }),
  template("depth-momentum", 1, "Rising depth precedes rising price",
    "QUANT-ANOMALIES.md F7 and anomaly 13 (E2b, E9): rank IC 0.061 in blocks A and B, 0.022 (CI across 0) in block C; not executable after costs", {
      family: "F2.signals",
      statement: "Across the watchlist, pools whose sellable depth rose most since the previous read see the long-tail token's price rise most by the next read.",
      mechanism: "LPs add depth ahead of demand they expect; a deeper book also absorbs sells, so the price drifts up. The quant note found it unstable out of sample.",
      population: POPULATION,
      rule: "predictor: ln(eq.depth0[eps=0.05] at lag 0 / lag −1), reads ≤ 45 min apart; ranked across the pools of one read cycle",
      features: [ref("eq.depth0", "eps=0.05", "predictor", 0), ref("eq.depth0", "eps=0.05", "predictor", -1), ref("pool.spot", "", "condition", 0), ref("pool.spot", "", "outcome", 1)],
      estimand: "F2.signal.rank-ic@1",
      outcome: {
        variable: "ln(pool.spot at the next read / pool.spot at the decision read): the sold token's price change in quote units",
        windowStartMs: 1, windowEndMs: 45 * MIN, units: "Spearman rank correlation per read cycle, averaged per day", direction: "positive", minEffect: 0.03,
      },
      falsifier: f2Falsifier("the cross-sectional rank correlation of the depth change with the next-read log return", "above"),
      decision: DECISION,
    }),
  template("fee-decay", 1, "An unusually high fee decays within one read",
    "QUANT-ANOMALIES.md anomaly 7 (fee state moves in 97 % of pools) and the fee-wait policy of spec §7.1", {
      family: "F1.seller-execution",
      statement: "When the active fee is at least 1.5 times the pool's recent median, waiting one read before selling beats selling now.",
      mechanism: "The variable fee rises with recent volatility and decays as the volatility accumulator relaxes, so a seller who waits one read pays a lower fee.",
      population: "seller tasks of exp-seller-execution-1 (ESTIMANDS.md §1.1): watchlist pools, 1 % and 5 % of R_0, at each decision observation",
      rule: "policy: wait-1 when pool.active_fee at lag 0 ≥ 1.5 × the median of pool.active_fee over the 12 reads before it (at least 4 of them, the oldest ≤ 6 h old); otherwise all-at-once",
      features: [ref("pool.active_fee", "", "predictor", 0), ref("pool.active_fee", "", "condition", -1, 12)],
      estimand: "F1.seller-execution.advantage-bps@1",
      outcome: {
        variable: "the policy's simulated net proceeds minus the sell-now control's, in bps of the control, per task; aggregated task → observation → day",
        windowStartMs: 1, windowEndMs: 90 * MIN, units: "bps of the sell-now control", direction: "positive", minEffect: 1,
      },
      falsifier: "Rejected if, after ≥ 20 complete UTC-day units with coverage ≥ 90 %, the anytime-valid confidence sequence for θ of this policy (ESTIMANDS.md §3) " +
        "includes 0 or lies below 0, or the sensitivity CS with missing outcomes imputed has the other sign, or θ of this policy minus θ of wait-one@1 on the same decision observations is ≤ 0.",
      decision: DECISION,
    }),
  template("quorum-persistence", 1, "Exit Quorum changes cluster",
    "QUANT-ANOMALIES.md anomaly 4 (Q flicker) and F6 (LP structure predicts its own future once Q's own level is controlled)", {
      family: "F2.signals",
      statement: "A pool whose Exit Quorum just changed is more likely than a pool at the same Q level to see it change again at its next read.",
      mechanism: "Q flicker comes from LPs that rebalance repeatedly and from fee-state oscillation near a coalition boundary; both persist over a few reads.",
      population: POPULATION,
      rule: "event: chg.quorum_delta_rel[eps=0.05;rel=0.25] ≠ 0 at lag 0; outcome indicator: chg.quorum_delta_rel ≠ 0 at lag +1; contrast computed within strata of eq.quorum_rel[eps=0.05;f=0.25] at lag 0 (0, 1, 2, 3, ≥ 4, none)",
      features: [ref("chg.quorum_delta_rel", "eps=0.05;rel=0.25", "condition", 0), ref("eq.quorum_rel", "eps=0.05;f=0.25", "condition", 0), ref("chg.quorum_delta_rel", "eps=0.05;rel=0.25", "outcome", 1)],
      estimand: "F2.signal.event-contrast@1",
      outcome: {
        variable: "1 if Q (rel = 0.25) changes between the decision read and the next read, else 0; event share minus non-event share within Q strata, per day",
        windowStartMs: 1, windowEndMs: 45 * MIN, units: "probability (share of decision observations)", direction: "positive", minEffect: 0.03,
      },
      falsifier: f2Falsifier("P(Q changes at the next read | Q changed now) − P(Q changes at the next read | Q did not change), within Q strata", "above"),
      decision: DECISION,
    }),
];

export const templateById = (id: string) => TEMPLATES.find((t) => `${t.id}@${t.version}` === id || t.id === id);
