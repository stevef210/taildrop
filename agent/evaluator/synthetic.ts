/**
 * Synthetic data with a known answer, for the evaluator's calibration and power tests.
 *
 *   auditDataset   the audit's design: N observations × m correlated outcomes (one shared effect per observation).
 *   ledgerTasks    Tasks shaped like the seller-execution ledger: pools × days × observations × sizes, with token
 *                  groups, persistent pool effects (centered over pools, so the primary estimand is exactly the
 *                  planted edge), group-day shocks, AR(1) serial dependence within a pool-day (overlapping horizons),
 *                  optional fat tails, optional market-wide daily shocks (an assumption violation), missing outcomes,
 *                  and the runner's logging policy (10 % randomized, recorded propensities).
 *
 * Nothing here is market data; it only exercises the statistics.
 */
import { CONTROL_RULE } from "./control.js";
import { Rng } from "./stats.js";
import type { PolicyDecision, RuleOutcome, Task } from "./tasks.js";

// ---------- the audit's design ----------

/** N observations × m outcomes; outcome = √icc·a_i + √(1−icc)·e_ij + effect. Unit variance per outcome. */
export function auditDataset(rng: Rng, o: { nObs: number; m: number; icc: number; effect?: number }): Float64Array[] {
  const out: Float64Array[] = [];
  const sa = Math.sqrt(o.icc), se = Math.sqrt(1 - o.icc), eff = o.effect ?? 0;
  for (let i = 0; i < o.nObs; i++) {
    const a = rng.normal();
    const row = new Float64Array(o.m);
    for (let j = 0; j < o.m; j++) row[j] = eff + sa * a + se * rng.normal();
    out.push(row);
  }
  return out;
}

// ---------- ledger-shaped tasks ----------

export const SYN_RULES = [CONTROL_RULE, "split-3", "wait-1"] as const;
export const SYN_STRATEGIES = ["sell-now@1", "split-3@1", "fee-wait@1", "quorum-guard@1"] as const;

export interface LedgerSynOptions {
  pools: number;
  days: number;
  obsPerDay: number;
  sizes: number;
  /** pools sharing a long-tail token, as index pairs (they form one token group) */
  sharedTokens: Array<[number, number]>;
  /** planted true edge per rule, bps (the watchlist estimand of a policy using that rule) */
  edgeBps: Record<string, number>;
  /** sd of persistent pool effects (centered over pools), bps */
  poolSd: number;
  /** sd of a shock shared by a token group on a day, bps */
  groupDaySd: number;
  /** sd and AR(1) coefficient of observation noise within a pool-day, bps */
  noiseSd: number;
  rho: number;
  /** sd of a shock shared by every pool on a day, bps (violates the primary unit's assumption when > 0) */
  marketDaySd: number;
  /** Student-t degrees of freedom for the noise (0: normal) */
  tailDf: number;
  /** share of tasks whose outcome is unavailable / whose split-3 branch is unavailable */
  missingOutcome: number;
  missingRule: number;
  /** quorum-guard's abstention rate */
  abstainRate: number;
  randomShare: number;
  experimentId: string;
  start: string;
}

export const DEFAULT_SYN: LedgerSynOptions = {
  pools: 25, days: 7, obsPerDay: 48, sizes: 2, sharedTokens: [[0, 1], [2, 3]],
  edgeBps: { [CONTROL_RULE]: 0, "split-3": 0, "wait-1": 0 }, poolSd: 15, groupDaySd: 10, noiseSd: 30, rho: 0.8,
  marketDaySd: 0, tailDf: 0, missingOutcome: 0.02, missingRule: 0.02, abstainRate: 0.1, randomShare: 0.1,
  experimentId: "exp-synthetic", start: "2027-01-04T00:00:00.000Z",
};

export function ledgerTasks(rng: Rng, opt: Partial<LedgerSynOptions> = {}): Task[] {
  const o: LedgerSynOptions = { ...DEFAULT_SYN, ...opt, edgeBps: { ...DEFAULT_SYN.edgeBps, ...(opt.edgeBps ?? {}) } };
  const rules = SYN_RULES.filter((r) => r !== CONTROL_RULE);
  const noise = () => (o.tailDf > 0 ? rng.studentT(o.tailDf) : rng.normal());
  const group = (p: number) => { for (const [a, b] of o.sharedTokens) if (p === a || p === b) return Math.min(a, b); return p; };
  // persistent pool effects per rule, centered over pools so the primary estimand (the average over days of the
  // day's average over decision observations) is exactly the planted edge
  const poolEff: Record<string, number[]> = {};
  for (const r of rules) {
    const e = Array.from({ length: o.pools }, () => o.poolSd * rng.normal());
    const m = e.reduce((x, y) => x + y, 0) / o.pools;
    poolEff[r] = e.map((x) => x - m);
  }
  const mint = (p: number) => `MINT${String(group(p)).padStart(3, "0")}`;
  const poolId = (p: number) => `POOL${String(p).padStart(3, "0")}`;
  const t0 = Date.parse(o.start);
  const step = 86400_000 / o.obsPerDay;
  const tasks: Task[] = [];
  let obsId = 1;
  for (let d = 0; d < o.days; d++) {
    const market: Record<string, number> = Object.fromEntries(rules.map((r) => [r, o.marketDaySd * rng.normal()]));
    const gd = new Map<string, number>();
    for (let p = 0; p < o.pools; p++) {
      const g = group(p);
      for (const r of rules) if (!gd.has(`${g}|${r}`)) gd.set(`${g}|${r}`, o.groupDaySd * rng.normal());
      const ar: Record<string, number> = Object.fromEntries(rules.map((r) => [r, noise() * o.noiseSd]));
      for (let k = 0; k < o.obsPerDay; k++) {
        if (k > 0) for (const r of rules) ar[r] = o.rho * ar[r] + Math.sqrt(1 - o.rho * o.rho) * o.noiseSd * noise();
        const at = new Date(t0 + d * 86400_000 + k * step).toISOString();
        const id = obsId++;
        const feeHigh = rng.next() < 0.3;
        for (let s = 0; s < o.sizes; s++) {
          const ck = `${poolId(p)}|size${s}`;
          const C = 1000;
          const ruleOut: Record<string, RuleOutcome> = { [CONTROL_RULE]: { status: "filled", proceeds: C, branchId: `${id}|${ck}|${CONTROL_RULE}` } };
          for (const r of rules) {
            const a = o.edgeBps[r] + poolEff[r][p] + gd.get(`${group(p)}|${r}`)! + market[r] + ar[r] + 2 * rng.normal();
            const miss = r === "split-3" && rng.next() < o.missingRule;
            ruleOut[r] = miss ? { status: "unavailable", proceeds: null, branchId: null } : { status: "filled", proceeds: C * (1 + a / 1e4), branchId: `${id}|${ck}|${r}` };
          }
          const outcomeMissing = rng.next() < o.missingOutcome;
          const decisions: Record<string, PolicyDecision> = {};
          for (const st of SYN_STRATEGIES) {
            const abstain = st === "quorum-guard@1" && rng.next() < o.abstainRate;
            const policyRule = st === "split-3@1" ? "split-3" : st === "fee-wait@1" ? (feeHigh ? "wait-1" : CONTROL_RULE) : CONTROL_RULE;
            const randomized = !abstain && rng.next() < o.randomShare;
            const logged = randomized ? SYN_RULES[rng.int(SYN_RULES.length)] : policyRule;
            const propensity = (1 - o.randomShare) * (logged === policyRule ? 1 : 0) + o.randomShare / SYN_RULES.length;
            decisions[st] = {
              decisionId: `dec|${id}|${ck}|${st}`, strategy: st, action: abstain ? "rejected" : "taken", policyRule,
              loggedRule: abstain ? null : logged, propensity: abstain ? null : propensity, randomized, failing: abstain ? ["exit-quorum"] : [],
            };
          }
          tasks.push({
            experimentId: o.experimentId, taskId: `${id}|${ck}`, pool: poolId(p), candidateKey: ck, sizeBucket: `size${s}`, observationId: id, decidedAt: at,
            soldMint: mint(p), quoteMint: "So11111111111111111111111111111111111111112", ineligibleGate: null,
            outcomeState: outcomeMissing ? "unavailable" : "complete", outcomeReason: outcomeMissing ? "synthetic" : null,
            control: outcomeMissing ? null : { status: "filled", proceeds: C, branchId: `${id}|${ck}|control` },
            rules: outcomeMissing ? {} : ruleOut, decisions, followingObs: 3, inconsistentSets: 0, networkFeesIncluded: true,
            rowIds: [`${id}|${ck}`],
          });
        }
      }
    }
  }
  return tasks;
}

/** as-of time after the last synthetic day, plus the marker's wait */
export const synAsOf = (opt: Partial<LedgerSynOptions> = {}) => {
  const o = { ...DEFAULT_SYN, ...opt };
  return new Date(Date.parse(o.start) + o.days * 86400_000 + 5 * 3600_000).toISOString();
};
