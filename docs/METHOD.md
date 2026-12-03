# Exit Quorum — method

## 1. Definitions

A seller wants to sell *q* units of token *A* into one Meteora DLMM pool. Bins on the seller's side of the active bin are indexed *j = 1…m* in order of execution (descending price for the seller).

| Symbol | Meaning |
|---|---|
| `p_j` | net quote received per unit of A sold in bin j, **after the pool fee charged in that bin** |
| `a_ij` | units of A that bin j can absorb from liquidity withdrawable by controller i |
| `f_j` | capacity that cannot be withdrawn in the scenario (locked positions; unattributed liquidity in the optimistic policy) |
| `P` | reference price (pool active bin, or CoinGecko market price) |
| `ε` | maximum acceptable average discount; threshold `τ = P(1 − ε)` |
| `S` | a set of withdrawing controllers |

Capacity after withdrawals: `c_j(S) = f_j + Σ_{i∉S} a_ij`.

**Executable depth** `E_ε(S)` is the largest q sellable with average net price ≥ τ:

```
E(S) = max Σ_j x_j   s.t.   0 ≤ x_j ≤ c_j(S),   Σ_j (p_j − τ) x_j ≥ 0
```

Because p_j is decreasing, the optimum fills bins in order (best first). A DLMM swap fills bins in *bin-id* order outward from the active bin, so the two agree only if net price never rises along that traversal order (fees could in principle break it). This is checked rather than assumed: every analysis reports `coverage.traversalViolations`, and on 60 live panel pools × both directions (56,540 bins) there were none (`scripts/traversal-check.ts`, `reports/traversal-check.json`). With zero violations the best-first optimum is the program's sequential fill, so the optimizer cannot pick a bin the swap would not reach.

**Worst-case depth** under a budget of k withdrawals: `R_k = min_{|S| ≤ k} E(S)`.

**Exit Quorum**: `Q(q, ε) = min { k : R_k < q }` — 0 if the sale already fails; ∞ (shown as "∞") if no withdrawal set can make it fail.

## 2. Exact computation for every k

Strong LP duality on E(S):

```
E(S) = min_{λ ≥ 0}  Σ_j c_j(S) · w_j(λ),        w_j(λ) = max(0, 1 + λ (p_j − τ))
```

So `R_k = min_{|S|≤k} min_λ (…) = min_λ min_{|S|≤k} (…)`. For fixed λ, with `v_i(λ) = Σ_j a_ij w_j(λ) ≥ 0`, the inner minimum removes the k largest `v_i`:

```
R_k = min_λ [ Σ_j f_j w_j(λ) + Σ_{i=k+1..n} v_(i)(λ) ]        (v sorted descending)
```

Each `v_i` is affine in λ between consecutive breakpoints `1/(τ − p_j)` (for p_j < τ), so the bracket — a minimum over subsets of affine functions — is concave on each interval and attains its minimum at an endpoint. Past the last breakpoint all surviving weights are non-decreasing. Hence it suffices to evaluate

```
Λ = {0} ∪ { 1/(τ − p_j) : p_j < τ }
```

and for each λ ∈ Λ sort the owner values once and read every budget from suffix sums. Total cost `O(|Λ| · (nnz(a) + n log n))`. The minimizing λ for each k also yields an explicit worst coalition (the top-k owners at that λ), which the test suite verifies achieves `R_k` exactly.

Tests (`tests/engine.test.ts`): 1,000 randomized markets (1–8 owners, 1–10 bins, fixed capacity, five tolerances) match exhaustive subset enumeration for every k to < 10⁻⁷; reported coalitions achieve the bound; monotonicity and homogeneity hold on a 2,000 × 100 market.

## 3. Mapping DLMM state to the model

- **Prices.** Bin price `(1 + binStep/10⁴)^binId`, decimal-adjusted. For selling X the seller receives Y; for selling Y the price is inverted.
- **Fees.** The SDK quote applies `updateReference` once (time-based decay of the volatility reference), then at each bin sets `volatilityAccumulator = min(max, volatilityReference + |indexReference − binId|·10⁴)` and charges `baseFee + variableFee(volatilityAccumulator)`. Because the accumulator depends only on the bin id, the fee in each bin is a constant of the snapshot — so the per-bin net price `p_j = price_j · (1 − fee_j)` is exact for the static model. Capacity is converted to *gross* input units according to the pool's fee mode (fee on input vs on output).
- **Attribution.** For each PositionV2 (extended positions included) and each bin it covers, the withdrawable amount is `floor(shares × reserve / liquiditySupply)` — the program's own pro-rata withdrawal rule. Resting limit orders (open + processed-remaining, on the side the seller consumes) are attributed pro rata to the LimitOrder accounts with amounts in that bin. Positions with `lockReleasePoint` beyond the current slot/timestamp contribute fixed capacity.
- **Reconciliation.** For every bin, `liquiditySupply` must equal the sum of all position shares. Snapshots are re-read (up to 3 attempts) until it does; the slot of each read is reported.
- **Partitions.** Address-level: one controller per owner address. Linked: union-find over owner ↔ operator ↔ fee-owner. Coarsening can only lower R_k (a merged group can remove a superset), so the address-level / unattributed-fixed scenario gives the high end of the bound and linked / unattributed-withdrawable the low end.

## 4. Verification against the protocol

`src/validate/sdk.ts` re-quotes sales with the official `@meteora-ag/dlmm` `swapQuote` on (a) the live bin arrays and (b) copies of the bin arrays where each worst coalition's unlocked shares are removed bin-by-bin with the program's rounding (`amount −= floor(shares·amount/supply)`, `supply −= shares`) and its open limit orders are cancelled. The engine's proceeds are compared at the same sizes. See `reports/GATE_LATEST.md`.

### Three levels, stated separately

"Exact" is never used for more than it covers. Each analysis reports (`status` in the API, "Verification" in the UI):

| Level | Meaning | How it is established |
|---|---|---|
| **Model exact** | R_k and Q are the exact optimum of the bin model above, and the model's best-first fill is the program's sequential fill | dual reduction (§2), and zero traversal-order violations |
| **SDK verified** | Meteora's own `swapQuote` reproduces the model's proceeds, live and with the worst coalitions removed | 10 live quotes + 5 per worst coalition (k = 1…3, Q−1 and Q, at the sale size and just inside and outside that state's depth), max relative error < 10⁻⁴ |
| **Decisive coalitions confirmed** | in the SDK, the sale fills within ε with the worst Q−1 removed and fails with the worst Q removed | both states rebuilt from the bin arrays with the program's rounding; the SDK quotes the sale itself, and its own executable depth is found by bisection and compared with R_{Q−1} and R_Q |
| *Numerically stable at tested precision* | Q is further from flipping than 10× the largest quote error seen | a diagnostic at the quotes taken, **not** a proof that rounding cannot change Q for some other coalition. A rounding certificate would need conservative integer bounds on every capacity and the optimization run on both |
| **Protocol certified** | an independent on-chain execution confirms it | **not claimed**: no transaction is sent |

### Exit Certificate

`GET /api/certificate/:pool?sizeUsd&eps` (the "Download Exit Certificate" button on a pool) returns one JSON file: the decoded pool snapshot with the slots it was read at and the clock used for fees, the parameters, the bin market built from it, the full curve R_0…R_n, Q, a witness coalition of size Q, the least-quote-liquidity coalition, the Meteora SDK quotes (including the decisive Q−1 and Q states), the reference-price sensitivity, and a sha256 digest of the content.

What each part establishes, kept separate:

| Claim | Established by |
|---|---|
| Content integrity: the file was not edited after generation | the sha256 digest. Anyone can recompute a digest, so it does **not** authenticate the data |
| Mathematical reproducibility: Q and R_k follow from the recorded market | the offline verifier below, with code independent of the engine |
| Chain authenticity: the snapshot is the account state at the recorded slots | not in the file; re-read the accounts at those slots (an archive RPC) and compare |
| Protocol execution | not claimed | `npx tsx scripts/verify-certificate.ts <file>` checks it offline:

1. the digest, and the snapshot's slot window;
2. the bin market rebuilt from the snapshot matches the certificate (this step uses TailDrop's bin model);
3. everything after uses only `src/verify/independent.ts`, which imports nothing from the engine: the primal best-first fill, R_0…R_n from its own enumeration of the dual's breakpoints (`R_k = min_λ [Σ_j T_j g_j(λ) − top-k w_i(λ)]`), Q, the witness (removing it leaves less than the sale), the bound R_{Q−1} ≥ q, brute force over every 1- and 2-coalition, and the recorded SDK quotes against the market.

4. the recorded SDK results at the decisive states: the SDK depth with the worst Q−1 and Q removed matches the market's own fill, and the SDK's verdict on the sale agrees (fits at Q−1, fails at Q). When removing a coalition leaves no fillable bin, the SDK's own "insufficient liquidity" answer counts as depth 0 (it cannot fill), not as a missing quote;
5. the reinforcement (§4c), for k = max(1, Q): the candidate bins and their deposit cost match the rebuilt pool and lie within the tolerance; with the added locked liquidity, the independent dual gives R_k ≥ q on the reinforced market; and the recorded dual weights prove by weak duality that no placement in those bins costs less (Σ y·(target − D_k(λ)) ≥ cost, with D_k(λ) recomputed independently, and Σ y·w_j(λ) ≤ g_j for every candidate bin).

On BTC/SOL (`2tFYCT…`; "BTC" here is the Solana token `C5xph2…pump`, not Bitcoin), Q = 4 for $2,000 within 5 % on Dec 3, and all 16 checks passed, including all 2,485 two-LP coalitions and the SDK at k = 3 and 4; with the reinforcement added later that day, 19 of 19 (≈ 3.79 SOL of locked liquidity in one bin makes it survive any 4 withdrawals, and the dual bound matches the cost to 10⁻¹⁴). An external reviewer re-derived the same certificate in Python from the exported matrix: R_0…R_71 to 1.2 × 10⁻¹⁰, every 3-LP coalition (57,155) by sequential fill, zero share–supply discrepancies over 891 bin records. What it cannot check: on-chain execution, chain authenticity, and whether the reference price is fair.

## 4b. Derived measures

**Robust position capacity.** The largest sale that stays within ε after *any* k controllers withdraw is R_k itself. The pool view shows it for k = 0…5 in USD.

**Least quote liquidity removed** (API field `capital`). `C(q, ε) = min { Σ_{i∈S} W_i : E(S) < q }`, with W_i the quote-side liquidity controller i holds on the side the sale consumes (each controller withdraws everything it can). It is inventory removed under full withdrawal: not the LPs' total position value, not their cost or loss, and partial withdrawals are not considered. Exit Quorum counts controllers; C weighs them. By the duality in §2, E(S) < q iff Σ_{i∈S} w_i(λ) > T(λ) − q for some breakpoint λ, so C is the minimum over λ of a min-cost covering knapsack. `src/engine/capital.ts` solves each exactly with a Pareto-front dynamic program over (cost, weight) pairs, pruned by dominance and the fractional bound, and visits λ in order of that bound, stopping when none can beat the incumbent. A work budget turns pathological cases into a stated bracket instead of a guess. Tests: equal to exhaustive enumeration on 1,000 random markets; exact on all four live fixtures (≤ 2.7 M states). Certificates carry the minimizing coalition, and the verifier checks that it stops the sale and costs what it says (optimality itself is not re-proved there).

**Reference-price sensitivity.** Q is defined against τ = reference × (1 − ε), so it moves with the reference even when no liquidity moves. Each analysis reports Q for the same token quantity and ε at the reference −2 %, −1 %, +1 %, +2 %, and at the other reference (CoinGecko market price when the pool's active bin is used, and vice versa). On BTC/SOL on Dec 3 it read 6 · 4 · **4** · 3 · 2, with CoinGecko's price (+0.05 %) giving 4: the reference is part of the question, not a detail.

**Redundancy premium.** In the token view, `D_k = R_k(across modeled venues) − R_k(this pool)`: the worst-case depth the other venues add after k exits. Controllers are tracked across Meteora pools by address, so an LP present in several pools cannot count as redundancy. Other AMMs are shown both ways: unable to leave, or one controller per venue. These are sensitivity scenarios, not bounds: concentrated-liquidity pools approximated as constant-product can be materially off, one controller may run several venues, proceeds in a non-stable quote token are marked at its CoinGecko price rather than liquidated, and pools outside the model are excluded (their reserve share is shown).

## 4c. Strengthen: the inverse question (TailDrop Architect)

Exit Quorum measures how many withdrawals break a sale. The inverse asks what it would take to make the sale survive them: the least **protected** liquidity (liquidity that cannot leave during the sale, e.g. a Meteora position whose lock release point is after it) to add, and in which bins, so that `R_k ≥ q`. This is reverse stress testing in the supervisory sense (start from the failure, solve for what prevents it), and a small instance of network fortification against an interdictor who removes k nodes.

**Program.** Let `b_j ≥ 0` be sold-token capacity added in candidate bin j, costing `g_j` quote units per unit of capacity (what a deposit at that bin's price and fee mode needs). Added liquidity is fixed capacity, so by §2

```
R_k(b) = min_{λ ∈ Λ'} [ D_k(λ) + Σ_j w_j(λ) b_j ],     D_k(λ) = Σ_j f_j w_j(λ) + Σ_{i=k+1..n} v_(i)(λ)
```

with Λ' the breakpoints of the existing and candidate bins plus 0. `R_k(b) ≥ q` holds iff every one of those affine constraints does, so the least-cost reinforcement is the covering linear program

```
minimize Σ_j g_j b_j   s.t.   Σ_j w_j(λ) b_j ≥ q − D_k(λ)   for every λ ∈ Λ' with q > D_k(λ),   b ≥ 0
```

This is exact, not a relaxation: D_k is computed once per λ from the existing controllers, and the added liquidity's owner does not withdraw. `src/engine/lp.ts` solves it through its dual (which starts feasible at y = 0) with a dense simplex: Dantzig pricing, Bland's rule after a run of degenerate pivots, columns and costs scaled. The optimal dual is a certificate (Wᵀy ≤ g, y ≥ 0, d·y = g·b). Sizes are tens of constraints and up to a few hundred bins; solves take 0–50 ms.

**Where liquidity may go.** Candidates run from the active bin outward on the seller's side, using the same price, fee and fee-mode logic as the market (`BuiltMarket.grid`). By default only bins with net price ≥ τ are allowed, so every added unit sells at an acceptable price. Below τ capacity is cheaper per unit and still counts, because surplus from better bins pays for it; without a floor the program prefers near-worthless bins far below spot. The floor makes that choice explicit and is reported with each answer.

**Checks.** Every optimum is verified independently of the LP: the allocation is merged into the market and `R_k` is recomputed by the §2 engine on the reinforced pool, which must be ≥ q. Each answer is shown next to two baselines: the cheapest single bin, and an even spread over the same band. Tests (`tests/architect.test.ts`): 300 random covering programs have matching primal and dual objectives and feasible certificates; on 400 random markets the reinforced worst case, recomputed by exhaustive enumeration, is ≥ q, the optimum is never above either baseline, and 0.1 % less capital in the same proportions fails; a worked example (market A of §5) gives cost $10 at a bin priced $1.00 and $13.20 at $0.99; live fixtures reinforce k = 1…3 and the cost is monotone in k.

**Across the panel.** `scripts/reinforcement-study.ts` runs Architect on every pool of the collector panel (one snapshot each, cached for reruns) for sales of $500 / $2,000 / $5,000, ε of 2 / 5 / 10 % and k = 1…3 (`reports/reinforcement-study.md`). On 189 pools on Dec 3, for $2,000 within 5 %: 95 already survive any one withdrawal, the other 94 need a median $1.2K (5.4 % of their side's quote liquidity); a single bin is optimal in 86 of 94; an even spread costs a median 7 % more (p90 25 %); 115 pairs of pools within 25 % of each other in side liquidity need ≥ 3× different capital. At ε = 2 %, 15 pools cannot be helped by in-band liquidity at all: the all-in cost of their best bin (pool fee, plus Token-2022 transfer fee) already exceeds 2 %. Every optimal answer was re-checked on the reinforced pool. The same run measures, for every owner, the share of each pool's depth it removes alone, `M = 1 − E({i}) / E(∅)` (`reports/nexus.md`): 24 owners remove ≥ 25 % of the depth in two or more pools, and 87 pools depend on such a shared owner.

**What it is not.** A static design: it assumes existing positions stay as they are unless withdrawn, no re-entry or arbitrage during the sale, and that the new liquidity is protected. It does not say who should provide it or what that costs them beyond the inventory.

**Lock expiry.** Locked positions count as fixed capacity until their release point (§3). `src/locks.ts` re-models the snapshot at each future release point, holding everything else at its current value, and reports worst-case depth and Q after each release. R_0 is unchanged by a release and R_k (k ≥ 1) can only fall. Slot-based release points are dated at 0.4 s per slot. A schedule, not a forecast.

**Market run.** R_k measures depth in tokens. Dividing by circulating supply (CoinGecko market cap over price, or FDV when market cap is missing) gives the share of supply that can leave through this pool within ε after k exits, and, for a run in which a fraction f of supply is offered, the part of it that fits: `min(1, R_k / (f · S))`. Other venues are in the token view.

## 5. Why the conventional stress test is not enough

The usual dashboard removes the LPs with the largest total value. That is one feasible coalition, so it can never report *less* depth than `R_k`, and it reports more whenever the controller who matters most for *this* sale (the one concentrated in the bins this sale needs) is not the largest by total value. The research counterexample (`tests/engine.test.ts`, "E1") has two markets with identical HHI, per-LP value, active-bin shares and aggregate execution curve, and worst single-withdrawal depth 55 vs 81.25 — Exit Quorum 1 vs 2 for a 75-unit sale.

On live data the same thing happens within one pool and one snapshot. On BTC/SOL on Dec 3, removing the 4 largest LPs leaves about $4,250 of depth within 5 %, so a $2,000 sale looks safe; the worst 4 for that sale leave about $1,620 and it fails. The pool view shows this whenever it happens ("The usual stress test gives the opposite answer").

How often, across the collector panel: `scripts/panel-study.ts` compares the largest-LP test, greedy removal and the exact worst case on the same snapshots (`reports/panel-study.md`). In the 16:00 UTC cycle on Dec 3 (first with full curves to k = 10), for a $2,000 sale within 5 %, 120 pools have an Exit Quorum between 1 and 10; the largest-LP test reports a higher quorum than the exact one for **45 of them (37.5 %)**, e.g. CTM/SOL: exact Q = 1, largest-LP Q = 2 ($5,510 vs $1,075 after one exit); ANT/SOL: 4 vs 8. Over all 13 cycles for k ≤ 2 (2,643 snapshots), of the snapshots where the worst single LP can break the sale, the largest-LP test says it survives in about 6 %. The median depth gap at k = Q is 0: when the largest LPs are the ones that matter, both agree, and the overstatement is concentrated in a minority of pools and in higher quorums.

Greedy removal matched the exact Exit Quorum in **every** pool of that cycle, at every size and tolerance (972 of 972). So on this panel the exact method rarely changes the answer compared with greedy; what it adds is a guarantee and a certificate (greedy has no bound, and a counterexample exists, `tests/engine.test.ts`) and it does so faster than enumeration. This is reported as found.

## 6. Scope

Model-exact for a static snapshot of one DLMM pool with independent fixed-price bins (Token-2022 transfer fees included), SDK-verified per analysis, not protocol-certified. Not modeled: liquidity re-entry and arbitrage during the sale; probability or intent of withdrawal. Routing across venues is only in the token-level view, where other DLMM pools are exact and other AMMs are constant-product approximations.
