# Market-reset bias in multi-observation paper execution

Undertow research note. Paper only: no keys, no signing, no real money. Simulated proceeds are not evidence that a strategy makes money.

Code: [`agent/sim/impact.ts`](../../agent/sim/impact.ts) (model and runner API), [`agent/sim/impact.test.ts`](../../agent/sim/impact.test.ts), [`agent/sim/impact-study.ts`](../../agent/sim/impact-study.ts) (study). Results: [`agent/sim/impact/summary.md`](../../agent/sim/impact/summary.md), `results.json` (aggregates), `rows.json.gz` (every case).

## 1. Question

Undertow's multi-observation branches (split-3, cf-delay, a wait-then-sell) fill each later slice on the next *recorded* pool state. The recorded state never contains our own earlier slices, because they were never traded. So every later slice sees a book that has fully recovered from our own selling. This is an exogenous-state counterfactual, and it favors splitting and waiting.

Constant-product toy (1,000 × 1,000, no fee, two sales of 100). With a reset, each slice gets 90.91, so 181.82 in all. If the first slice's impact persists, the second gets 75.76, so 166.67 in all. The reset overstates proceeds by 9.09%. The test suite reproduces both numbers through the same carry code the DLMM path uses.

Questions:

1. How large is this bias on real DLMM pools at sizes Undertow trades?
2. How does it scale with size relative to depth?
3. Does a split or wait policy's advantage over selling now survive once the bias is allowed for?

## 2. Model: carried impact with persistence ρ

Persistence ρ ∈ [0, 1] is set per observation interval (30 min in the soak). A flow of ours that landed `s` observations before the slice being filled is carried with weight ρ^s:

| ρ | meaning |
|---|---|
| 0 | reset: the recorded state as is, which is today's behavior (bit for bit, see §4) |
| 1 | our impact fully persists into the next observation |
| 0 < ρ < 1 | partial replenishment: a share 1 − ρ of our flow per interval was offset by counter-flow (arbitrage buying back) |

Two slices on the same observation always chain in full (ρ⁰ = 1). No registered rule does this, so it does not affect the ρ = 0 equality.

### Mapping a depletion onto a later state whose bins differ

The mapping works by **flow, not by bin**. Our earlier slice is re-expressed as the order flow that caused it: `amountIn` of the input token, scaled by ρ^s. That flow is then swapped again through the later recorded state's own bins, starting from that state's own active bin. The replay uses the simulator's integer swap (`swapExactIn`) and is applied to the reserves with `applySwap`.

- **Bins shifted** (the price moved between observations): the replay starts at the new active bin. The depletion lands where the market now is, not on the old bin ids.
- **LPs moved**: if LPs pulled the bins our slice hit, the replay walks deeper and the carried impact is larger. If they added liquidity, the price moves less. The recorded LP book is respected as it is.
- **Why flow and not bin-anchored depletion.** Subtracting our per-bin depletion from the same bin ids in the later state breaks the protocol once the active bin has moved. Bins we emptied of the quote token may now sit above the active bin, where they hold only base token. The result would be quote token above the price, or a hole below it with the active bin above. Re-walking the flow cannot produce such a state.
- **Why this is the natural composition.** On a fixed liquidity profile, a constant-product pool or a DLMM book of constant-sum bins is path-additive in net flow. The state after our flow and everyone else's flow does not depend on their order (fees and rounding aside). For the constant-product toy it is exact: ρ = 1 equals one 200-token sale to within rounding (tested).

### State validity (checked in tests)

Every carried state is the result of a real swap on a recorded state:

- no negative reserve or limit-order amount;
- the active bin moves with the sale (down for a sell of X) to the last bin the replay filled, and never against the sale;
- base token only at or above the active bin, quote token only at or below it, wherever the recorded state was already so;
- token totals change by exactly the replay's pool input (net of the pool fee when the fee is charged on input) and its pool output (plus the fee when it is charged on output);
- a flow larger than the side's liquidity drains that side and stops. Reserves are never pushed negative.

Whole states are never interpolated.

### Variable fee

The recorded variable-fee state (`vParameters`) is kept: the replay does not raise the volatility accumulator. DLMM decay periods on these pools are 120–1,200 s and the cadence is about 1,800 s, so a volatility bump from a swap one interval earlier has decayed when the next slice lands. The minimum observed gap was 751 s, which is shorter than the longest decay period, so for a few pairs this is an approximation.

The variable fee also explains the only cases where carrying impact *raised* proceeds (38 of 1,425 cases, at most 0.004%). In the reset state the next slice starts one bin above the price our earlier slice left. Crossing that bin raises the volatility accumulator and the fee. In the carried state the swap starts at the already-moved bin, so its reference index is that bin and the fee is lower. The mechanism was checked bin by bin on pool 7VwJch…. **Verified.**

### Schedules and the adverse case

`simulateSchedule` fills the slices in order of fill observation:

- A slice's **fill state** carries every earlier flow of ours that landed on or before its fill observation.
- Its **decision state** carries every flow that landed strictly before its decision observation. A slice decided at an observation's read time has not seen a slice that lands on the same observation two seconds later.
- When decision and fill are the same observation, the slice is decided and filled on one state, exactly as `branches.ts` does.

**Adverse case** = ρ = 1 plus LP flight. Before every slice that follows one of ours, one LP owner withdraws: of the 5 owners holding the most liquidity on the sale side, the one whose exit leaves that slice the least proceeds. Withdrawal uses `withdrawOwners`: locked positions stay and the share arithmetic is the program's, so the state is protocol-valid.

This is a heuristic stress: the worst of 5 candidates, not the exact worst single owner. It models "LPs see a seller and leave", which is not observed behavior. The sell-now control has no earlier slice, so LP flight never applies to it. That makes the adverse case deliberately pessimistic for split and wait policies.

## 3. Assumptions

1. Other traders' and LPs' activity is what was recorded. Our trade changes it only through ρ (aggregate counter-flow) and, in the adverse case, through LP flight.
2. ρ is the same for every interval and every pool in one evaluation. Decay is geometric (ρ^s).
3. Limit orders: `applySwap` takes fills from the market-making reserve first, then from limit orders, at the bin's price. The program credits limit orders separately, so this is approximate where orders fill (see `agent/sim/README.md`).
4. Value is quote received, with pool and Token-2022 transfer fees in and network fees out. Network fees do not depend on ρ, but a three-slice plan pays three of them and the control pays one. The envelope leaves network fees out so the comparison isolates ρ.
5. Sizes are 1%, 5% and 25% of the long-tail side's sellable capacity on the continuous model (`pins.ts` `sizeAt`, the same sizing as the delay study). As a depth-relative measure, the median sell-now price impact of the whole size is 0.40%, 1.0–1.1% and 4.5% respectively.
6. The study replays the simulator's own decision quote, not the SDK's (`sdkQuote: false`). The two are equal to the raw unit on the validated states (1,250 of 1,250), and fills do not depend on it except through the slippage minimum.

## 4. Results

**Data.** A `VACUUM INTO` copy of the soak store: 25 pools, 175 research-valid snapshots, 2026-12-05 00:30Z to 03:16Z. That is 7 observations per pool, with gaps of median 1,799 s (min 751, max 1,822). For each pool, every start observation with enough following observations is a case: split-3 has 5 starts, wait-one 6, cf-delay 4. Each case is run at 3 sizes, 5 values of ρ and the adverse case: 1,425 schedule × size × start cases. Windows overlap and come from one 3-hour stretch, so cases are not independent. The effective sample is closer to 25 pools than to hundreds of cases.

**Schedules.**

- **split-3**: three equal slices on t, t+1, t+2, as `branches.ts` `split-3`.
- **wait-one**: half on t, wait one observation, the rest on t+1.
- **cf-delay split-3**: as `branches.ts` cf-delay, with each slice decided on one observation and filled on the next, 50 bps slippage.
- **cf-delay split-3, no limit**: the same as a valuation with no slippage limit.

### 4.1 Overstatement of reset proceeds

Overstatement = proceeds at ρ = 0 divided by proceeds at ρ = 1, minus 1. Only cases where both sold the whole plan are counted.

| schedule | size | n | median | p90 | max |
|---|---|---|---|---|---|
| split-3 | 1% | 125 | 0.10% | 0.71% | 3.32% |
| split-3 | 5% | 125 | 0.53% | 2.96% | 9.30% |
| split-3 | 25% | 125 | 3.00% | 9.30% | 16.68% |
| wait-one | 1% | 150 | 0.07% | 0.52% | 2.43% |
| wait-one | 5% | 150 | 0.38% | 2.18% | 6.14% |
| wait-one | 25% | 150 | 2.11% | 6.75% | 11.02% |
| cf-delay split-3, no limit | 1% | 100 | 0.10% | 0.71% | 3.36% |
| cf-delay split-3, no limit | 5% | 100 | 0.56% | 2.94% | 9.29% |
| cf-delay split-3, no limit | 25% | 100 | 3.06% | 9.36% | 16.67% |
| cf-delay split-3 (50 bps) | 1% / 5% / 25% | 25 / 17 / 9 | 0.00% / 0.20% / 0.14% | 0.43% / 0.40% / 0.48% | 0.69% / 0.85% / 0.59% |

The minimum is −0.004% (the variable-fee effect, §2).

With a 50 bps slippage limit, cf-delay fails on most decisions *already at ρ = 0*: 75, 83 and 91 of 100. The delayed fill misses the decision quote's minimum, which is the pessimism the delay study measured. Its survivors are the cases where the book barely moved, so its row is not a measure of the bias. The no-limit row is.

Per pool, the split-3 median overstatement at 25% ranges from 0.03% to 16.3%. At 1% it ranges from 0.00% to 3.0%. Pools AG1EhP…, XcATqT… and zxTpi4… are the worst. The full per-pool table is in `summary.md`.

### 4.2 Scaling with size relative to depth

Bucketed by the sell-now price impact of the whole size:

| sell-now price impact | split-3 median (p90) | wait-one median (p90) |
|---|---|---|
| < 0.5% | 0.06% (0.22%) | 0.05% (0.16%) |
| 0.5% – 2% | 0.48% (1.03%) | 0.35% (0.77%) |
| 2% – 10% | 2.80% (4.90%) | 1.96% (3.67%) |
| ≥ 10% | 8.66% (15.70%) | 5.87% (10.26%) |

The overstatement grows faster than linearly in size and tracks price impact. The ratio of the overstatement to the first slice's own price impact has median 0.82 and p90 2.04 (n = 1,176). Rule of thumb on this data: **the reset bias is about the price impact of one slice**, and it is larger in pools whose book thins quickly below the active bin.

### 4.3 Envelope against the sell-now control

Advantage = (policy proceeds − sell-now proceeds) / sell-now proceeds. U = {0, 0.25, 0.5, 0.75, 1}, plus the adverse case.

- V⁻ = the minimum over the envelope, V⁺ = the maximum (over the grid and the adverse case).
- **Off-grid slack.** Proceeds are not exactly monotone in ρ (the variable-fee effect in §2), so a ρ between grid points can sit slightly outside [V⁻, V⁺]. On 25 soak pools, 100 windows and ρ in steps of 0.1–0.15, it sat outside by at most 3.4e-5 relative (audit 2026-12-05). The envelope is therefore widened by slack = max(1e-4, the largest rise of advantage between adjacent grid ρ). The result, [V⁻ − slack, V⁺ + slack], bounds every ρ in [0, 1] to that empirical tolerance (`envelopeBounds`, `OFF_GRID_SLACK`).
- A decision is **not robust** if its advantage can change sign inside [V⁻ − slack, V⁺ + slack].
- **Aggregate**: the same rule on the mean advantage at each case.

Only complete cases are counted: every point and the control filled.

The "not robust" shares use the slack rule. They were recomputed from the study's stored rows (`rows.json.gz`, no re-simulation) when the rule was added. Before that, the rule was a straddle of [V⁻, V⁺]: under the slack, 25 of the 1,045 complete per-decision envelopes changed to "not robust", and no aggregate verdict changed. On these rows the slack never exceeded its 1e-4 minimum.

| schedule | size | n | mean adv. ρ=0 | ρ=0.5 | ρ=1 | adverse | aggregate | decisions not robust: grid / +adverse |
|---|---|---|---|---|---|---|---|---|
| split-3 | 1% | 120 | +0.08% | −0.05% | −0.24% | −0.62% | not robust | 11% / 18% |
| split-3 | 5% | 115 | +1.13% | +0.48% | −0.26% | −0.98% | not robust | 23% / 42% |
| split-3 | 25% | 105 | +4.28% | +1.96% | −0.27% | −1.20% | not robust | 42% / 71% |
| wait-one | 1% | 144 | +0.16% | +0.05% | −0.07% | −0.42% | not robust | 11% / 18% |
| wait-one | 5% | 132 | +0.94% | +0.39% | −0.08% | −0.43% | not robust | 20% / 39% |
| wait-one | 25% | 123 | +3.19% | +1.35% | −0.02% | −1.03% | not robust | 41% / 75% |
| cf-delay split-3, no limit | 1% | 96 | −0.05% | −0.18% | −0.38% | −0.79% | disadvantage | 6% / 14% |
| cf-delay split-3, no limit | 5% | 92 | +0.92% | +0.25% | −0.50% | −1.23% | not robust | 16% / 29% |
| cf-delay split-3, no limit | 25% | 84 | +3.98% | +1.64% | −0.60% | −1.50% | not robust | 38% / 64% |

At ρ = 0, today's paper result, splitting and waiting beat selling now, and by more the larger the size. At 25% the median ρ = 0 advantage of split-3 is 2.84% and its median overstatement is 3.00%. The advantage is about the size of the reset bias. At ρ = 1 the median split-3 advantage at 25% is +0.04% and the mean is −0.27%.

On this window, **every split and wait policy is "not robust" at every size**: its mean advantage changes sign between ρ = 0 and ρ = 1. The ρ = 1 means also contain this window's price drift between observations, and that drift is a property of these 3 hours, not of the policies.

## 5. Findings

| # | finding | label |
|---|---|---|
| 1 | The carry transition keeps valid protocol states and accounts for every token. Tests cover no negative reserves, side consistency, exact totals, an active bin that moves with the sale, a flow larger than the side, and every ρ on the grid. | **verified** (tests) |
| 2 | ρ = 0 reproduces today's fills exactly: `simulateSchedule` fill hashes equal `branches()` split-3 taken, cf-delay and control hashes on the committed KLED snapshots, at 1% and 25%. | **verified** (tests) |
| 3 | The constant-product toy gives 181.82 (reset) and 166.67 (carried), a 9.09% overstatement, and ρ = 1 equals one 200-token sale. | **verified** (tests) |
| 4 | On 25 soak pools, the reset overstates split-3 proceeds by median 0.10% / 0.53% / 3.0% at 1% / 5% / 25% of capacity (p90 0.71% / 2.96% / 9.30%, max 16.7%). wait-one is about ⅔ of that. | **verified** for this window (3 h, 7 observations per pool). **Not established** for other periods or pools. |
| 5 | The bias is about one slice's own price impact (median ratio 0.82) and grows faster than linearly with size. | **verified** on this window, as a regularity. **Not established** as a general law. |
| 6 | Today's paper advantage of split-3 and wait-one over selling now is of the same size as the reset bias. Over ρ ∈ [0, 1] every such policy is "not robust" at 1%, 5% and 25%. | **verified** on this window. That splitting *loses* at ρ = 1 is **not established**: it includes this window's drift. |
| 7 | Paper results for split, wait and delay branches cannot be read as an execution edge until ρ is bounded. A reset-only advantage below about one slice's price impact is within the bias. | follows from 4–6 |
| 8 | The true ρ for these pools. | **not established**: not identifiable from this data (§6) |
| 9 | LP flight after a visible seller (the adverse case). | **not established**: a stress, not observed behavior |
| 10 | The few cases where carrying raised proceeds (≤ 0.004%) come from DLMM's variable fee: index reference and volatility reset. | **verified** (traced bin by bin on one case) |

## 6. What the 30-minute cadence can and cannot show

**Can:**

- what the book looks like one interval later, as recorded;
- how much proceeds would differ *if* our impact persisted, which bounds the bias;
- how that bound scales with size and depth;
- whether a policy's sign survives the bound.

**Cannot:**

- **Same-block impact.** Searchers, sandwiches or arbitrage reacting to our swap in the same slot or seconds later are not in the data. The model has no within-interval path.
- **Fast refills.** Arbitrage against other venues typically settles within seconds. LP rebalancing bots act within minutes. A 30-min snapshot sees only the end result, mixed with every other trade in the interval. Our hypothetical trade never happened, so the data contain no response to it at all.
- **ρ itself.** Estimating persistence needs the market's response to real flow of our size: trade-level data and price paths at second resolution, or real trades. The study therefore reports an envelope over ρ instead of a point estimate. A plausible but **unverified** expectation: ρ is near 0 for pairs that other venues arbitrage quickly, and nearer 1 for long-tail pools whose only liquidity is this DLMM book.
- **Reaction of other traders' flow to ours** beyond aggregate counter-flow, such as momentum sellers following a visible seller.

## 7. Limits

- One 3-hour window: 7 observations per pool, overlapping start windows, one market regime. Sign and size of drift are window-specific.
- Persistence is one number per evaluation, the same for every pool, with geometric decay. It is not a microstructure model.
- The fee state is the recorded one. The limit-order fill split is approximate (`applySwap`).
- Values exclude network fees. A split plan pays them per slice, which makes splitting look slightly better here than net of costs.
- The adverse case is the worst of 5 candidate owners, not an exact worst case, and is applied only to the policy, not to the control.
- cf-delay with its 50 bps slippage limit fails on most decisions even with no carry. That is a separate issue (see the delay study). Its bias is measured by the no-limit valuation.

## 8. Runner API (integration comes later)

```ts
import { simulateSchedule, executionEnvelope, splitSlices, DEFAULT_RHO_GRID } from "./agent/sim/impact.js";

// one schedule at one persistence; rho = 0 is today's fill, bit for bit
const r = simulateSchedule({ snapshots: [decision, ...following], baseToken, slices: splitSlices(q, 3), rho: 1, cfg: { network } });
// r.fills: FillRecord per slice; r.trace: what was carried into each fill state; r.receivedRaw, r.status

// V⁻ / V⁺ of the schedule's advantage over sell-now, across U and the adverse case
const env = executionEnvelope({ snapshots, baseToken, slices: splitSlices(q, 3), cfg: { network } }, { U: DEFAULT_RHO_GRID, adverse: true });
// env.vMinus, env.vPlus (grid), env.slack, env.bounds = [V⁻ − slack, V⁺ + slack] (every ρ in [0, 1])
// env.verdict, taken on env.bounds: "advantage" | "disadvantage" | "not robust"
```

Also exported:

- `carryFlows` (the generic carry);
- `dlmmFlowModel`;
- `persistence`, `scaleRaw`;
- `poolStateIssues`, `poolTotals` (validity checks);
- `cpFlowModel` and `cpOut` (the toy).

Integration notes for the runner and `branches.ts` owners:

- ρ = 0 leaves every existing fill and hash unchanged, so adding this needs no simulator version bump for existing branches.
- A carried branch, for example `cf-impact:rho=1` or an envelope on the split rule, needs its own call descriptor for replay: snapshots plus slices plus ρ plus the LP-flight setting. Its fills come from carried states, which `runCall` cannot rebuild today.
- Report V⁻ and V⁺ (and the slack) next to any split, wait or delay branch result, and mark a branch "not robust" when `bounds` straddles zero.
