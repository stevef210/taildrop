# Exit Quorum — method

## Summary

- **Question.** You want to sell *q* tokens into one Meteora DLMM pool at an average price no worse than ε below a reference. What is the fewest LP wallets whose withdrawal makes that sale impossible? That number is the Exit Quorum Q (§1).
- **Market model.** Each bin is a fixed-price venue with its pool fee (and Token-2022 transfer fee) applied; each bin's capacity is split among the wallets that can withdraw it, read from every position on Solana at reported slots (§1, §3). Static: no re-entry or arbitrage during the sale.
- **Result.** The worst-case depth after k withdrawals, for every k at once, computed exactly by LP duality, and Q from it (§2). The same dual gives worst-case proceeds, the sensitivity map over every size and tolerance from one precomputation (`src/engine/envelope.ts`), and the inverse: the least locked liquidity that makes the sale survive k withdrawals (§4c).
- **Evidence.** Meteora's SDK re-quotes the sale on the live state and with the worst coalitions removed (§4). An Exit Certificate names a witness set of Q wallets, proves no Q − 1 suffice, and re-derives offline with code that shares nothing with the engine. Heuristics are compared on the same snapshots (§5): the largest-LP test often overstates depth; price-aware rankings and greedy removal usually find the exact Q, but nothing guarantees it.
- **Limitations.** Addresses, not identities; one static snapshot; no probability that anyone withdraws; one pool exactly, other venues approximately (§6).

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

**Inputs as the pool page takes them** (`AnalyzeParams` in `src/analysis.ts`, request handling in `src/service.ts`):
- **Sale size.** Entered in USD and converted to q tokens at the sold token's CoinGecko price.
- **Reference P.** The pool's active-bin price by default. With `ref=market` it is the CoinGecko market price (sold-token USD price over quote-token USD price).
- **What ε measures.** `all-in` (default): average proceeds against P, so pool fees and Token-2022 transfer fees count toward the discount. `impact`: against P net of the active bin's fees, so ε measures price impact only.
- **Controllers.** Counted per address. Addresses are not proven independent: one entity with several wallets counts as several (§3, Partitions).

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

**Two implementations of the same minimization** (`src/engine/quorum.ts`):
- **`dualCurve`** is the computation above. It also returns the worst coalition for each k, so it produces the headline Q, the witness coalitions and the certificate. Cost `O(|Λ| · (nnz(a) + n log n))`.
- **`dualDepth`** returns R_0…R_n only, without coalitions, in `O(nnz(a) + |Λ| · n log n)`. Prices descend, so at each breakpoint the bins with non-zero weight are a prefix, and an owner's weighted capacity is `A_i + λ·B_i` over that prefix. Visiting the breakpoints by growing prefix adds each allocation entry once. It sums in a different order, so it agrees with `dualCurve` to float rounding, not bit for bit.

`dualDepth` is used where only R_k matters across many thresholds:
- the ε grid, the reference-price sensitivity and the scenario curves in `src/analysis.ts`;
- the lock schedule (`src/locks.ts`);
- the route (`src/route.ts`) and token (`src/token.ts`) views;
- the feasibility checks on Strengthen's cost-curve points (§4c).

Tests (`tests/engine.test.ts`, "dualDepth"): it matches exhaustive enumeration on 1,000 randomized markets. On 200 larger ones (up to 60 owners and 120 bins) it agrees with `dualCurve` to 10⁻¹² of R_0 and gives the same Q.

**One precomputation for every τ, and worst-case proceeds** (`src/engine/envelope.ts`). Substituting λ = 1/(τ − z) gives `w_j = (p_j − z)₊ / (τ − z)`: the denominator is common to every owner, so the owner ranking at a breakpoint does not depend on τ. With `T_i(z) = Σ_j a_ij (p_j − z)₊`, `H_k(z) = Σ_j f_j (p_j − z)₊ + (sum of the n − k smallest T_i(z))` and `C_k = Σ_j f_j + (sum of the n − k smallest Σ_j a_ij)`, all independent of τ:

```
R_k(τ) = min( C_k ,  min_{z ∈ {p_j}, z < τ}  H_k(z) / (τ − z) )
V_k(q) = min_{z ∈ {p_j}}  [ q z + H_k(z) ]        (for q ≤ C_k; otherwise some k-coalition leaves the sale unfillable)
```

V_k(q) is the least proceeds any k-coalition leaves a sale of exactly q: for one coalition, proceeds is a fractional knapsack whose dual is `min_z q z + Σ_j c_j (p_j − z)₊`, convex with kinks only at bin prices, and the two minimisations swap. `R_k(τ) ≥ q` exactly when `q ≤ C_k` and `V_k(q) ≥ q τ`, so the pool view's "worst average price after k exits" passes ε exactly at Q. Both minima are attained on the lower convex hull of the points (z, H_k(z)), which is what is stored; a query is a binary search per k. Tests (`tests/envelope.test.ts`): equal to the §2 engine on every fixture, side and ε tested (to 10⁻⁹ relative), to subset enumeration for depth and to the exact minimum of proceeds over every coalition on 300 random markets. `scripts/bench-envelope.ts` (median of 7 runs, 100 values of τ): 0.6–1.7 s of repeated §2 solves against 2–7 ms to build once and query, on the fixtures. This is the same duality and order-statistics argument as §2, reorganised; no novelty is claimed.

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
| **SDK verified** | Meteora's own `swapQuote` reproduces the model's proceeds, live and with the worst coalitions removed | 10 live quotes + 5 per worst coalition (k = 1…3, Q−1 and Q, at the sale size and just inside and outside that state's depth), each within 10⁻⁴ relative or within its integer-rounding allowance (below) |
| **Decisive coalitions confirmed** | in the SDK, the sale fills within ε with the worst Q−1 removed and fails with the worst Q removed | both states rebuilt from the bin arrays with the program's rounding; the SDK quotes the sale itself, and its own executable depth is found by bisection and compared with R_{Q−1} and R_Q |
| *Numerically stable at tested precision* | Q is further from flipping than 10× the largest quote error seen | a diagnostic at the quotes taken, **not** a proof that rounding cannot change Q for some other coalition. A rounding certificate would need conservative integer bounds on every capacity and the optimization run on both |
| **Protocol certified** | an independent on-chain execution confirms it | **not claimed**: no transaction is sent |

**Integer rounding and dust quotes.** The program moves whole raw token units in every bin: it rounds the output down, and the input needed to empty a bin and its fee up; a withdrawal leaves floor-rounded amounts behind. The model's bins hold continuous amounts. For a normal sale the difference is far below 10⁻⁴. But once the worst LPs are removed a pool can be left with bins of one or two raw units, and there the two differ by tens of percent (MET / JUP after the worst three: 99 bins under 1.5 raw units, SDK 121 raw units out, model 153). So each quote gets an allowance of 2 raw quote units plus 2 raw sold units (at that bin's price) per bin crossed, plus one raw unit for the floored input, and passes within max(10⁻⁴ relative, allowance). A quote whose allowance exceeds 10⁻⁴ of its size is *dust*: it is held to the allowance only, counted apart, and left out of the reported max error, so that number measures the model only where rounding cannot hide an error. The certificate verifier computes the allowance with its own code.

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

On BTC/SOL (`2tFYCT…`; "BTC" here is the Solana token `C5xph2…pump`, not Bitcoin), Q = 4 for $2,000 within 5 % on Dec 3, and all 16 checks passed, including all 2,485 two-LP coalitions and the SDK at k = 3 and 4; with the reinforcement checks (step 5) added later that day, 19 of 19 (the check count is the verifier's, which grew from 14 to 16 to 19; `docs/AUDIT.md` §12) (≈ 3.79 SOL of locked liquidity in one bin makes it survive any 4 withdrawals, and the dual bound matches the cost to 10⁻¹⁴). An external reviewer re-derived the same certificate in Python from the exported matrix: R_0…R_71 to 1.2 × 10⁻¹⁰, every 3-LP coalition (57,155) by sequential fill, zero share–supply discrepancies over 891 bin records. What it cannot check: on-chain execution, chain authenticity, and whether the reference price is fair.

The four recorded pools (§4g) each ship their certificate as `examples/<dir>/certificate.json`. On Dec 4, with the verifier at 20 checks, all four passed 20 of 20: BTC/SOL, KLED/SOL, OPENAI/USDC and wNEAR/USDC.

## 4b. Derived measures

**Robust position capacity.** The largest sale that stays within ε after *any* k controllers withdraw is R_k itself. The pool view shows it for k = 0…5 in USD.

**Least quote liquidity removed, and why it depends on wallet structure.** In the measure below each controller withdraws everything it can. That makes it depend on how liquidity is split across addresses, and a DLMM position can also withdraw from a sub-range of bins (`removeLiquidity` takes `fromBinId`/`toBinId`/`bps`). Example: 100 units at $1.00 and 100 at $0.50, a sale of 60 within an average of $0.90. One wallet holding both bins must withdraw everything (C = $150); withdrawing the same fraction of both bins stops the sale from just over $78; withdrawing from the $1.00 bin alone, from just over $52. C is therefore a property of the current wallet structure, not of the inventory alone.

**Least quote liquidity removed** (API field `capital`). `C(q, ε) = min { Σ_{i∈S} W_i : E(S) < q }`, with W_i the quote-side liquidity controller i holds on the side the sale consumes (each controller withdraws everything it can). It is inventory removed under full withdrawal: not the LPs' total position value, not their cost or loss, and partial withdrawals are not considered. Exit Quorum counts controllers; C weighs them. By the duality in §2, E(S) < q iff Σ_{i∈S} w_i(λ) > T(λ) − q for some breakpoint λ, so C is the minimum over λ of a min-cost covering knapsack. `src/engine/capital.ts` solves each exactly with a Pareto-front dynamic program over (cost, weight) pairs, pruned by dominance and the fractional bound, and visits λ in order of that bound, stopping when none can beat the incumbent. A work budget turns pathological cases into a stated bracket instead of a guess. Tests: equal to exhaustive enumeration on 1,000 random markets; exact on all four live fixtures (≤ 2.7 M states). Certificates carry the minimizing coalition, and the verifier checks that it stops the sale and costs what it says (optimality itself is not re-proved there).

**Reference-price sensitivity.** Q is defined against τ = reference × (1 − ε), so it moves with the reference even when no liquidity moves. Each analysis reports Q for the same token quantity and ε at the reference −2 %, −1 %, +1 %, +2 %, and at the other reference (CoinGecko market price when the pool's active bin is used, and vice versa). On BTC/SOL on Dec 3 it read 6 · 4 · **4** · 3 · 2, with CoinGecko's price (+0.05 %) giving 4: the reference is part of the question, not a detail.

**Redundancy premium.** In the token view, `D_k = R_k(across modeled venues) − R_k(this pool)`: the worst-case depth the other venues add after k exits. Controllers are tracked across Meteora pools by address, so an LP present in several pools cannot count as redundancy. Other AMMs are shown both ways: unable to leave, or one controller per venue. These are sensitivity scenarios, not bounds: a constant-product approximation can be materially off, one controller may run several venues, proceeds in a non-stable quote token are marked at its CoinGecko price rather than liquidated (§4e treats that properly for one pool), and pools outside the model are excluded (their reserve share is shown). A constant-product pool's price is its balance ratio; concentrated-liquidity venues (Raydium CLMM, Orca) report balances whose ratio is not their price, and approximating them as constant-product put levels up to 3× above the market, where they counted as depth. Since Dec 3 an approximation is kept only if its first net price is within −3 % / +0.5 % of the token's CoinGecko price (`CPMM_BAND` in `src/token.ts`); the rest are excluded and say why.

## 4c. Strengthen: the inverse question (TailDrop Architect)

Exit Quorum measures how many withdrawals break a sale. The inverse asks what it would take to make the sale survive them: the least **protected** liquidity (liquidity that cannot leave during the sale, e.g. a Meteora position whose lock release point is after it) to add, and in which bins, so that `R_k ≥ q`. This is reverse stress testing in the supervisory sense (start from the failure, solve for what prevents it; Grigat & Caccioli 2017, Baes & Schaanning 2023), a robust covering LP under a cardinality-budgeted uncertainty set (Bertsimas & Sim 2004), and a small instance of network fortification against an interdictor who removes k nodes.

**Program.** Let `b_j ≥ 0` be sold-token capacity added in candidate bin j, costing `g_j` quote units per unit of capacity (what a deposit at that bin's price and fee mode needs). Added liquidity is fixed capacity, so by §2

```
R_k(b) = min_{λ ∈ Λ'} [ D_k(λ) + Σ_j w_j(λ) b_j ],     D_k(λ) = Σ_j f_j w_j(λ) + Σ_{i=k+1..n} v_(i)(λ)
```

with Λ' the breakpoints of the existing and candidate bins plus 0. `R_k(b) ≥ q` holds iff every one of those affine constraints does, so the least-cost reinforcement is the covering linear program

```
minimize Σ_j g_j b_j   s.t.   Σ_j w_j(λ) b_j ≥ q − D_k(λ)   for every λ ∈ Λ' with q > D_k(λ),   b ≥ 0
```

This is exact, not a relaxation: D_k is computed once per λ from the existing controllers, and the added liquidity's owner does not withdraw. `src/engine/lp.ts` solves it through its dual (which starts feasible at y = 0) with a dense simplex: Dantzig pricing, Bland's rule after a run of degenerate pivots, columns and costs scaled. The optimal dual is a certificate (Wᵀy ≤ g, y ≥ 0, d·y = g·b). Sizes are tens of constraints and up to a few hundred bins; solves take 0–50 ms.

**Where liquidity may go.** Candidates run from the active bin outward on the seller's side, using the same price, fee and fee-mode logic as the market (`BuiltMarket.grid`). By default only bins with net price ≥ τ are allowed, so every added unit sells at an acceptable price. A bin that holds LP shares but none of the quote token (in practice an active bin holding only the sold token) is left out: the program mints shares by value, so quote deposited there would be partly owned, and withdrawable, by the bin's existing LPs, and no deposit in the bin's own ratio adds quote. Applying each answer to the raw pool as a new locked position (deposited in each bin's own ratio) and recomputing Q from the rebuilt market gives exactly the reported Q after on every captured fixture (`tests/architect.test.ts`). Below τ capacity is cheaper per unit and still counts, because surplus from better bins pays for it; without a floor the program prefers near-worthless bins far below spot. The floor makes that choice explicit and is reported with each answer.

**At most two bins.** Every candidate bin has p_j ≥ τ, so `w_j(λ) = 1 + λ (p_j − τ)` and each constraint depends on the allocation only through `B = Σ b_j` and `M = Σ (p_j − τ) b_j`. A basic optimum of a program in two aggregate quantities uses at most two bins, whatever the per-bin cost g_j; when g_j is proportional to p_j (fee charged on input, no quote transfer fee) the highest and lowest candidate bins suffice at the same cost. On the panel study 2,427 of 2,685 optimal answers use one bin and 258 use two (`reports/reinforcement-study.json`). The LP is kept because it also returns the dual certificate and handles fee-on-output pools, where g_j / p_j varies with each bin's variable fee.

**Checks.** Every optimum is verified independently of the LP: the allocation is merged into the market and `R_k` is recomputed by the §2 engine on the reinforced pool, which must be ≥ q. Each answer is shown next to two baselines: the cheapest single bin, and an even spread over the same band. Tests (`tests/architect.test.ts`): 300 random covering programs have matching primal and dual objectives and feasible certificates; on 400 random markets the reinforced worst case, recomputed by exhaustive enumeration, is ≥ q, the optimum is never above either baseline, and 0.1 % less capital in the same proportions fails; a worked example (market A of §5) gives cost $10 at a bin priced $1.00 and $13.20 at $0.99; live fixtures reinforce k = 1…3 and the cost is monotone in k.

**Budgets shown, the cost curve, and the two kinds of evidence.** Below Exit Quorum nothing is needed (R_k ≥ q for k < Q), so the pool page leads with k = Q, the first budget that needs reinforcement, and also solves Q − 1, Q + 1, Q + 3 and n (every modeled controller withdraws); other k are solved on request (`ks`). With `curve=1` it solves every k from Q − 1 to n, the resilience cost curve A(k), and its marginal cost MC_k = A(k+1) − A(k). D_k(λ) drops the k largest contributions, so it cannot rise with k; each constraint of budget k + 1 is at least as demanding as at k, and A is non-decreasing (tested on 150 random markets for every k = 0…n and on the live fixtures). One precompute per pool (the worst-depth curve, Λ' and the sorted controller contributions at each λ) is shared by every k. Each answer carries two separate checks. *Feasibility*: the reinforced pool's worst case is recomputed (with `dualCurve` for the headline budgets, with the coalition-free `dualDepth` for curve points) and must be ≥ q. *Optimality*: the LP's dual weights y are checked against the constraint matrix (Σ_λ y·w_j(λ) ≤ g_j for every permitted bin), and then Σ y·(target − D_k(λ)) is a lower bound on the cost of any placement in the permitted bins (weak duality); the page reports the gap to the cost, which was below 10⁻¹⁴ on every pool checked on Dec 4 (ANT/USDC, KLED/SOL and seven panel pools). The minimum is over the permitted bins only: bins below τ also count toward the average and are cheaper per unit, so a wider candidate set can lower it. It is quote inventory, not deployment cost: base-token inventory for an active-bin deposit, account rent, transaction fees, lock duration and deployability are not priced. And it holds against withdrawals in a frozen snapshot: locking stops withdrawal, not trading, and other sellers can consume the added liquidity first.

**Across the panel.** `scripts/reinforcement-study.ts` runs Architect on every pool of the collector panel (one snapshot each, cached for reruns) for sales of $500 / $2,000 / $5,000, ε of 2 / 5 / 10 % and k = 1…3 (`reports/reinforcement-study.md`). On 189 pools on Dec 3, for $2,000 within 5 %: 95 already survive any one withdrawal, the other 94 need a median $1.2K (5.4 % of their side's quote liquidity); a single bin is optimal in 86 of 94, and the cheapest single bin that meets the target on its own is within 1 % of the optimum in all 94 (so against that baseline the saving is nil; the value is the exact guarantee); an even spread costs a median 7 % more (p90 25 %); 115 pairs of pools within 25 % of each other in side liquidity need ≥ 3× different capital. At ε = 2 %, 15 pools cannot be helped by in-band liquidity at all: the all-in cost of their best bin (pool fee, plus Token-2022 transfer fee) already exceeds 2 %. Every optimal answer was re-checked on the reinforced pool. Capital is the quote liquidity placed in bins; position and bin-array rent, the lock mechanism, opportunity cost and impermanent loss are not priced. The same run measures, for every owner, the share of each pool's depth it removes alone, `M = 1 − E({i}) / E(∅)` (`reports/nexus.md`): 24 owners remove ≥ 25 % of the depth in two or more pools, and 87 pools depend on such a shared owner.

**What it is not.** A static design: it assumes existing positions stay as they are unless withdrawn, no re-entry or arbitrage during the sale, and that the new liquidity is protected. It does not say who should provide it or what that costs them beyond the inventory.

**Lock expiry** (Strengthen tab). Locked positions count as fixed capacity until their release point (§3). `src/locks.ts` re-models the snapshot at each future release point, holding everything else at its current value, and reports worst-case depth and Q after each release. R_0 is unchanged by a release and R_k (k ≥ 1) can only fall. Slot-based release points are dated at 0.4 s per slot. A schedule, not a forecast.

**Market run** (Market & venues tab). R_k measures depth in tokens. Dividing by circulating supply (CoinGecko market cap over price, or FDV when market cap is missing) gives the share of supply that can leave through this pool within ε after k exits, and, for a run in which a fraction f of supply is offered, the part of it that fits: `min(1, R_k / (f · S))`. Other venues are in the token view.

## 4d. What changed: change attribution

Exit Quorum is a state. Between two reads of the same pool it moves because trades moved the price through the bins, because the fee state changed, or because LPs added, withdrew or moved liquidity. `src/attribution.ts` splits the change exactly.

**Three factors.** A pool state is split into *market* (the active bin and each bin's reserves per liquidity share), *fees* (fee parameters and the volatility state, with the clock it decays by) and *LPs* (who holds which shares in which bins, limit orders, lock state). Mixed states, such as today's market with yesterday's LPs, rely on a DLMM invariant: swaps do not change a bin's liquidity supply, and they conserve each share's value `P·x + y` at the bin price. An LP share taken from one snapshot is therefore valued in the other snapshot's market at its own conserved value, with the token mix that market implies: quote only below its active bin, base only above it, the market snapshot's own ratio in its active bin. Where the market snapshot's bin has at least the LP snapshot's supply, its exact per-share reserves are used (bigint arithmetic).

**Shapley split.** With `f(S)` the worst-case curve R_0…R_5 when the factors in S come from the later snapshot and the rest from the earlier one, each factor's part is its Shapley value over the 8 mixed states (weights 1/3, 1/6, 1/6, 1/3). The three parts add up to the observed change exactly, for every k. The panel run below has a largest residual of 4e-16 of R_0. Mixing a snapshot with its own copy reproduces it to 1e-9 on every fixture. A synthetic withdrawal of the worst LP is attributed to LPs, with a market residue below 1e-5 (floor rounding of one raw unit per rebuilt bin). A fee change goes to fees, a trade draining a bin to the market, and two changes at once add up (`tests/attribution.test.ts`).

**Each LP alone.** For every owner whose positions changed, the effect is measured alone: today's market and fees, every other LP as before, this one as now, against today's market and fees with every LP as before. These effects need not add up to the LP part, because LP actions interact.

**Q with one factor changed.** The response also gives Q with only the market, only the fees, or only the LPs changed, which answers "would Q have moved if only the price had?".

**Snapshots.** The server keeps the full snapshots it reads (gzipped, at most one per pool every 10 minutes, the newest 48; `src/history.ts`), and the repository commits baselines for the showcase pools (`baselines/`) so a fresh deploy can compare at once. The collector keeps only derived numbers per cycle (curves, Q, reserve, price, controller count), not snapshots, so its history cannot be attributed. `scripts/change-study.ts` classifies consecutive collector cycles with the same pattern rules instead (`PATTERNS` in `src/attribution.ts`: for example pool value flat within 5 % while executable depth fell 5 % or more).

**Across the panel.** Two full reads of the 189-pool panel, 29 minutes apart (`reports/change-study.md`): depth with no withdrawals moved by 1 % or more in 158 pools and Q moved in 51. Trades were the largest part in 125 of the 158, LP actions in 21 and fees in 12. Fees carried at least a quarter of the change in 27 pools: the variable fee decays with time, so depth moves with no trade and no LP action. Over the collector's 2,809 consecutive-cycle pairs (30 minutes apart), Q at $2,000 / 5 % moved in 25 %. The pool's reported value stayed within 1 % while depth moved 5 % or more in 757 pairs, moves that reported liquidity does not see.

Static and descriptive: the split says which part of the state changed, not why anyone traded or moved liquidity. Depth is counted in tokens sold for a fixed sale (as Q is), so part of every price-related move is the price itself, and it lands in the market part.

## 4e. Quote asset dependency: the route to cash

Every pool-level number treats the quote token as cash. For a pool quoted in another token B (JitoSOL, JUP, a tokenized stock, STONK…), the seller of A receives B and still has to sell it. `src/route.ts` models the exit as two legs:

```
leg 1   A → B in this pool                    R1_k(ε1), in A, threshold ref1·(1 − ε1)
leg 2   B → SOL / USDC / USDT on B's markets  R2_k(ε2), in B, threshold ref2·(1 − ε2)
```

The whole exit stays within ε when `(1 − ε1)(1 − ε2) = 1 − ε`, and the seller picks the split. An adversary with k withdrawals splits them between the legs. The route's worst-case depth in A is bounded below by

```
D_k = min over k1 + k2 = k of  max over ε1 in a grid on [0, ε] of  min( R1_k1(ε1), R2_k2(ε2) / ref1 )
```

**Order of moves.** The adversary fixes how many withdrawals hit each leg. The seller then picks ε1, knowing that count split but not which LPs leave. Last, the adversary picks the LPs.

Against a seller who also sees which LPs left, the bound is conservative in three ways:
- The seller's best ε1 is chosen after the worst coalition at each ε1 (max-min ≤ min-max).
- Only a grid of ε1 values is tried (21 points).
- Leg 2 must absorb the full proceeds at the pool price.

Against a seller who must fix ε1 before any withdrawal, it is **not** a lower bound. The minimum over the count split of the maximum over ε1 can exceed the maximum over ε1 of the minimum over the count split. `tests/routing-order.test.ts` has a two-point example: 90 with the count split known, 10 with ε1 fixed in advance.

The token-level view (all venues merged) is fully adaptive: depth after k withdrawals is the merged market without them, so the seller routes after seeing which LPs left. A split fixed in advance can get less. For two venues of 100 and one LP who may empty either one, re-routing fills 100 while a fixed 50/50 split guarantees 50.

An address that is an LP in both legs can hit both with one withdrawal. With s such addresses, the adversary may use `k1 + k2 ≤ k + min(k, s)`, each leg still at most k, which can only lower D_k. Leg 2 is B's own venues against SOL / USDC / USDT (this pool excluded), merged as in the token view. It is reported twice: once with the Meteora DLMM pools only (exact from chain), and once with every modeled venue, where other AMMs are approximated and each one is a controller that can leave. The reference for B is its CoinGecko price. `tests/route.test.ts` checks the bound on 40 random two-leg markets, with and without shared LPs, against brute force over every coalition and the same ε1 grid: it is never above the true worst case and is exact with no withdrawals. With an unlimited second leg it equals the pool alone at the whole tolerance.

**What it leaves out.** Redemption. Liquid-staking tokens, lending receipts, wrapped or tokenized assets and some stablecoins can be redeemed or unwrapped outside any AMM. For them the route bound can understate the real exit.

**Across the panel.** 25 of the 200 panel pools are quoted outside SOL, USDC and USDT (`reports/route-study.md`). For $2,000 within 5 %, the route's quorum is lower than the pool's own in 6 of them, or 9 with Meteora DLMM pools only on the second leg. In 12 pools the second leg cuts depth with no withdrawals by more than 10 %, and 5 have LPs present in both legs. The largest drops (JupSOL/INF from Q > 5 to 1, USDe/USDG and ONYC/jlUSDC to 0) are redeemable tokens, so they show what AMM liquidity alone supports, not a complete exit.

## 4f. Liquidity Passport

A short, versioned JSON summary (`taildrop-liquidity-passport/1`) of one pool's exit liquidity for one sale. It covers:
- reported reserve against executable depth at 2 % and 5 %, and depth after the worst 1, 2, 3 withdrawals;
- Exit Quorum and its scenario range;
- controllers, HHI, and the attributed and locked shares;
- the token's venue coverage;
- SDK verification;
- the least locked liquidity to survive max(1, Q) withdrawals;
- the next lock release;
- whether the quote token is cash, and the change since an earlier snapshot.

Every number comes from an Exit Certificate, and the passport carries that certificate's digest, so it can be checked offline. Fields, sources and caveats are in [PASSPORT.md](PASSPORT.md), and the JSON Schema is in [passport.schema.json](passport.schema.json). `tests/passport.test.ts` validates passports built from every fixture against the schema.

## 4g. Reads: live, recorded, and one read per page

Every pool page carries a badge saying which kind of read it shows.

- **Live.** Every position is read from Solana when the page opens, with CoinGecko prices taken once for that snapshot (`Valuation` in `src/service.ts`).
- **Recorded.** One committed read, opened as `#/pool/<address>?recorded=1`.
  - Each `examples/<dir>/` holds the read and every pool-page response computed from it (`scripts/record-example.ts`, manifest format `taildrop-recorded-example/1`): pool, architect, changes, context, venues, token, passport and certificate.
  - The server serves them from disk (`/api/recorded/:name/:id` in `src/server.ts`) with no Solana RPC and no CoinGecko call, so a demo works when the RPC is slow or the host has just woken up.
  - The query string is ignored: the scenario is the one in the manifest, $2,000 within 5 % for all four.
  - Recorded pools: BTC/SOL ("BTC" is the Solana token `C5xph2…pump`, not Bitcoin), KLED/SOL, OPENAI/USDC and wNEAR/USDC, read on Dec 3–4.
  - A banner names the read's slot and time, and links to the same pool live.

**One read per page** (`src/pins.ts`). `/api/pool` answers with its snapshot's `fetchedAt`. The page passes it back as `at` on the other requests (architect, changes, route, context, certificate and passport downloads), and the server answers from that pinned read instead of a newer one. The server keeps:
- the newest 3 reads per pool;
- each read for 15 minutes after its last use;
- at most 16 reads in all, least recently used dropped first.

A read that is no longer kept falls back to the current one, and the response says so (`pinned: false`). Strengthen and What changed show the slot and UTC time of the read they used (`web/src/SnapshotStamp.tsx`), and flag a read that differs from the page's.

**On the homepage** the same choice applies to the ranking:
- **Recorded** is one complete collector cycle, `reports/panel-latest.json` (written by `scripts/panel-latest.ts`; the collector reads its panel of about 190 pools from Solana every 30 minutes).
- **Live scan** lets CoinGecko discover a cohort by reserve range (`/pools/megafilter`, or the Meteora pools list when megafilter is unavailable), then computes each pool from Solana, one request at a time.

## 4h. Homepage ranking and TailFacts

The ranking is computed in the browser from the rows alone (`web/src/scan-model.ts`), for one sale: the collector's $2,000 within 5 %, or the live scan's own size and ε.

**Bands.** The distribution bar splits pools by Exit Quorum into 0 · 1 · 2–3 · 4–9 · 10+, with ∞ counted in 10+. The grouped table splits 2 and 3. Clicking a segment lists its pools.

**Views.**

| View | Pools | Order |
|---|---|---|
| Most exposed | Q ≥ 1 or ∞ (the sale fits now), grouped by band; the Q = 0 pools collapse into one row at the end | fewest withdrawals first, then the deepest pool |
| Stress test is wrong | the largest-LP test's wrong decisions (rule below) | largest gap in withdrawals first |
| Reserve vs sellable | Q ≥ 1 or ∞, with a CoinGecko reserve | depth now as a share of the reserve, smallest first |

Ties go to the deeper pool, then the pool address, so no order depends on the order rows arrived.

**Counting the stress test's wrong answers strictly.** The largest-LP test (§5) "gets the decision wrong" when it says the sale survives more withdrawals than the exact worst case allows (`stressOverstates`):
- It is counted only among pools that some withdrawals can break: Q finite and ≥ 1, with a stress-test result.
- When the test found no break within the withdrawals it tried (`lpQ = null`, up to `kMax` = 10 in the collector panel), that counts as wrong only if Q ≤ kMax. Beyond its horizon both answers agree as far as it looked.

On the cycle of Dec 3, 19:30 UTC (191 pools), that is **40 of 142**. An earlier version counted every "no break within kMax" as wrong and showed 66; 26 of those have Q > kMax.

The live scan also has the stress test's depth after one exit. A pool where it overstates that depth with the same decision is a *numerical* disagreement. It is counted separately and never in the 40.

These counts differ from §5's panel study, which looks only at Q between 1 and 10 with full curves to k = 10 (38 of 117 on the 18:30 UTC cycle).

**TailFacts** (`src/tailfacts.ts`, rules and thresholds in [TAILFACTS.md](TAILFACTS.md)). A TailFact is one sentence about a pool's liquidity that stands out for the sale being looked at. Examples: reserve far above executable depth, the largest-LP test giving a different answer, the same wallet holding the exit of several pools.
- Facts come from fixed rules over numbers TailDrop already computes: no language model, no randomness, no clock.
- A pool where no rule passes its threshold gets no fact.
- Each fact carries its numbers, a confidence (SDK-verified, model, or bound) and a link to the pool-page tab with the evidence.
- They appear on a pool's Overview tab and on the homepage, the "Market intelligence" grid of a live scan and the "TailDrop Discover" feed from the collector cycle. `GET /api/discover-facts` serves the feed too.

## 4i. Where CoinGecko is used, and where Solana decides

**Solana decides every worst-case number.** Positions, bins, liquidity shares, limit orders, fee parameters, volatility state and locks are read from the Meteora DLMM program at the reported slots (§3).

**CoinGecko** (onchain endpoints; details in [COINGECKO.md](COINGECKO.md)) supplies:
- pool discovery for the live scan and the collector panel;
- USD prices, which turn the sale size into tokens and depth into USD, and the optional market reference price (§1);
- the reported reserve and 24h volume shown next to executable depth;
- the Market & venues context: holders and top holders, recent trades, OHLCV volatility, other venues with their ±2 % depth, and circulating supply for the market run;
- balances of non-DLMM venues in the token view, approximated as constant-product pools (§4b).

With the default reference (the active bin), a CoinGecko price changes only the sale's size in tokens and the USD labels, not the bin market or who can withdraw what.

## 4j. Where each part appears on the pool page

| Tab | Shows | Sections |
|---|---|---|
| Overview | Q; the depth left after the worst k exits against the largest-LP test; robust position capacity R_0…R_5; TailFacts | §1, §2, §4b, §4h, §5 |
| Sensitivity | the Exit Quorum map over sale size and ε; reference-price sensitivity; least quote liquidity removed; greedy and ownership scenarios | §3, §4b |
| Who holds the exit | the worst coalition for each budget k (each solved on its own); each wallet's own exit next to its share of the inventory | §2 |
| Strengthen | Architect: least protected liquidity, the cost curve, both checks; lock expiry | §4c |
| What changed | Shapley split among market, fees and LPs against a baseline or a kept snapshot | §4d |
| Market & venues | market run; CoinGecko context; route to cash for pools not quoted in SOL, USDC or USDT; token-level quorum and redundancy premium; other venues | §4b, §4c, §4e, §4i |
| Verification | Exit Certificate and Liquidity Passport downloads; SDK checks; attribution coverage | §4, §4f |

## 5. Why the conventional stress test is not enough

The usual stress test removes the largest LPs. TailDrop's baseline for it (`largestByValueCurve`, `src/engine/quorum.ts`) removes **the LPs with the most sell-side liquidity**: each controller's capacity on the side the sale consumes, valued at bin prices, not its total two-sided position value. Everywhere below, "largest-LP test" means that baseline. It is one feasible coalition, so it can never report *less* depth than `R_k`, and it reports more whenever the controller who matters most for *this* sale (the one concentrated in the bins this sale needs, near the price) is not the one with the most sell-side liquidity overall. The research counterexample (`tests/engine.test.ts`, "E1") has two markets with identical HHI, per-LP value, active-bin shares and aggregate execution curve, and worst single-withdrawal depth 55 vs 81.25 — Exit Quorum 1 vs 2 for a 75-unit sale.

On live data the same thing happens within one pool and one snapshot. On BTC/SOL on Dec 3, removing the 4 LPs with the most sell-side liquidity leaves about $4,250 of depth within 5 %, so a $2,000 sale looks safe; the worst 4 for that sale leave about $1,620 and it fails ($4,002 against $1,482 in the 18:32 UTC read shown in the README). The pool view shows this whenever it happens ("The usual stress test gives the opposite answer").

How often, across the collector panel: `scripts/panel-study.ts` compares the largest-LP test, greedy removal and the exact worst case on the same snapshots (`reports/panel-study.md`, generated Dec 5 02:55 UTC from the 43 cycles of Dec 3 00:00 to Dec 4 20:30 UTC, input pinned with `--until-cycle` and `--retrieved-until`). In its latest cycle with full curves, 20:30 UTC on Dec 4, for a $2,000 sale within 5 %, 116 pools have an Exit Quorum between 1 and 10; the largest-LP test reports a higher quorum than the exact one for **38 of them (32.8 %)**, e.g. ANT/SOL: exact Q = 7, largest-LP Q > 10 ($15,550 vs $1,805 left after 7 exits); ZEC/SOL: 2 vs 5. Over the 31 cycles with full curves to k = 10 (3,585 snapshots at this size and tolerance), it overstates Q in 32.4 % of snapshots, in 77 of 145 pools at least once. (Earlier runs gave 45 of 120 for the 16:00 UTC cycle of Dec 3, commit c82cec9, and 38 of 117 for its 18:30 UTC cycle, commit 8bcc0af. The committed report replaces both.) For k ≤ 2 over all 43 cycles (8,092 snapshots: one per pool and cycle; 265 duplicate rows from a collector restart dropped), the largest-LP test says the sale survives one exit in **6.0 %** of the observations where the worst single LP can break it (242 / 4,008, the conditional miss rate), 3.0 % of the 8,004 comparable observations; 33 of the 191 pools are affected at least once. After two exits it is 7.9 % (368 / 4,653) on 7,606 comparable observations (pools with at least two LPs), in 44 pools. No rate is taken over all snapshots: an observation of a pool with fewer than k LPs has no value at k. Snapshots of one pool are correlated across cycles, so the pool count is the more conservative measure. The median depth gap at k = Q is 0: when the largest LPs are the ones that matter, both agree, and the overstatement is concentrated in a minority of pools and in higher quorums.

Greedy removal (each step removes the controller whose exit lowers depth most) matched the exact Exit Quorum in **all 116** pools at $2,000 within 5 % in the 20:30 UTC cycle of Dec 4, and in 909 of 909 pool × size × tolerance cases of that cycle. Over the 31 cycles with full curves it matched in more than 99.4 % of snapshots in every size × tolerance cell (99.8 % at $2,000 within 5 %), and in the 38 snapshots where it differed it overstated Q; its depth after Q exits was up to 579 % above the exact worst case. (The 18:30 UTC cycle of Dec 3 had 116 of 117, commit 8bcc0af.) On the separate 40-pool audit cohort of Dec 2 it matched in 97.1 % of cases (462/476, `docs/AUDIT.md` §3.3). (The earlier 16:00-only run, c82cec9, had 972 of 972; that held for that cycle, not for later ones.) So on this panel the exact method rarely changes the answer compared with greedy; what it adds is a guarantee and a certificate (greedy has no guarantee: in a three-bin market its unambiguous first step leads it to a pair whose removal leaves 6 where the worst pair leaves 5, so a sale of 5.5 gets greedy Q = 3 and exact Q = 2; `tests/engine.test.ts`, "greedy has no guarantee") and it does so faster than enumeration. This is reported as found.

**Price-aware one-shot rankings.** The largest-LP test ranks wallets by aggregate inventory, wherever it sits in price. Rankings that look at price do much better. Three are in the engine (`src/engine/quorum.ts`), each ranking once and removing in that order:

- **in-band value** (`inBandValueScores`): quote value held in bins at or above τ;
- **in-band capacity** (`inBandCapacityCurve`): tokens held in bins at or above τ;
- **solo impact** (`soloImpactCurve`): the depth each wallet's exit alone removes.

On the KLED/SOL recording (Dec 4, 17:39 UTC; $2,000 within 5 %), after 8 withdrawals: largest-LP leaves $4,059.53 (its Q is 19); in-band value $1,864; in-band capacity and solo impact $1,821.93, the same as the exact worst case (Q 8). An independent audit on Dec 4 found the same numbers, and `tests/baselines.test.ts` reproduces them. On all four recordings in-band capacity and solo impact find the exact Q, and every Discovery's counterfactual shows them next to the largest-LP test, greedy and exact. In-band capacity was also run on the 40-pool audit cohort (`docs/AUDIT.md` §3.5, X8): same depth as the exact worst case at k = 1 in 55 of 59 cases, but a different Q in 45 of 236 and k = 2 depth overstated by up to 62 %. On the collector panel (`reports/panel-study.md`), among the 120 pools with Q from 1 to 10 at $2,000 within 5 %, the exact Q was found by greedy in 120, in-band capacity in 119 and solo impact in 116; the largest-LP test found it in 76.

So the claim is narrow: **the largest-LP stress test, which ranks by aggregate inventory, is often wrong; simple price-aware heuristics usually agree with the exact Q.** TailDrop does not claim that only the exact computation finds Q or the worst set.

**What only the exact engine gives is certification**, since greedy and the price-aware rankings usually find the same Q:

- **A proven minimum.** No heuristic says whether a worse set exists. Greedy can miss it (the three-bin example above); the one-shot rankings can too (the audit cohort above).
- **A witness anyone can re-check.** The certificate names Q wallets whose removal stops the sale and proves `R_{Q−1} ≥ q`. The offline verifier re-derives both.
- **Every sale size and tolerance from one precomputation.** The exact curve comes from a dual that does not depend on τ (`src/engine/envelope.ts`). Greedy's removal order changes with τ, so it is rerun per tolerance.
- **Worst-case proceeds** for the sale itself.
- **The structure of failure.** Exit Anatomy counts the failing coalitions of each size, names the wallets every failure needs, and gives the minimum number of the largest-LP test's wallets that must be swapped before it finds a failure (`docs/research/FAILURE-ANATOMY.md`). A heuristic names one set and says nothing about the others.
- **The inverse.** Strengthen (§4c) is a linear program over the same dual, and protection is optimized over the exact failure conditions. A heuristic gives nothing to build either on.

Where greedy and exact differ in the recordings: all four have the same Q, but on wNEAR/USDC greedy's depth curve runs up to 8.7 % above the exact one at some k (`examples/wnear-usdc/pool.json`, `greedyCheck`).

## 5b. Related work

The closest prior work is Liu, Jiang, Huang, Fan, Ren and Cai, *Structure Over Scale: Diagnosing Liquidity Fragility in Concentrated-Liquidity AMMs*, Proceedings of the ACM Web Conference 2026 (WWW '26), doi:10.1145/3774904.3792867. On 4,454 pool-days of PancakeSwap V3 on BNB Chain, they find that the largest LP's share of active liquidity and the presence of buffer liquidity 5–30 % from the price predict lower returns and crashes, while TVL does not. TailDrop shares the premise that structure, not scale, decides. It moves from a pool-level statistic to a trade-specific **reverse stress test**: for a given sale and tolerance, the smallest set of withdrawals that makes it fail, solved over every set of wallets (not only the largest), with a certificate. Simple trade-aware heuristics (§5: in-band capacity, solo impact, greedy) often reach the same answer; what TailDrop adds is the guarantee, a witness anyone can re-check, an envelope reusable across sizes and tolerances, worst-case proceeds and the inverse design (§4c).

The exact step uses the budgeted-uncertainty argument of Bertsimas and Sim, *The Price of Robustness*, Operations Research 52(1), 2004: for a fixed dual point, the worst budget-k adversary removes the k largest contributions. TailDrop does not claim it as new mathematics (§2).

## 5c. Discoveries

A discovery (`src/discovery.ts`, `/api/discoveries`, page `#/discoveries/<id>`) is a TailFact about a recorded pool (§4g), packaged so a reader can check it:

- **Claim.** One sentence with the sale it is about. When the largest-LP test gives the opposite answer, the claim names that test and says which price-aware rankings recover the exact answer.
- **Counterfactual.** The largest-LP test, the in-band capacity and solo-impact rankings, greedy removal and the exact worst case at k = Q.
- **Explanation ("why the methods disagree").** Facts that explain the gap, not a proof that they are minimal: the wallets only one method removes, their sell-side liquidity, the share of it in bins priced at or above τ, and the depth each removes alone. Computed with the independent verifier's code (`src/verify/independent.ts`) on the certificate's bin market. `tests/discovery.test.ts` checks that it reproduces the engine's `worstDepth[Q]` and `naiveDepth[Q]` to 1e-9.
- **Peers.** Robust z-scores `(x − median) / (1.4826 · MAD)` against pools of the latest collector cycle: same sale and tolerance, reserve within a factor of 2, and the same quote token (reserve alone when that leaves fewer than 8). The metrics are Q, the depth left after the worst single exit, and sellable depth ÷ reserve. The peers come from a different read than the recording, and the page says so. A measure without a robust z (too few peers, or peers that do not vary) is no comparison; the page says "close to the peer median on the N displayed measures" only over the measures that have one.
- **Provenance and verification.** Snapshot time and slots, recording time, engine release and git commit, and the certificate digest with the command that re-derives it. The badge reads "Underlying execution model: SDK verified" and covers only that. Separate statuses cover the optimization (exact and proven), data coverage, historical evidence, peer comparison, reinforcement feasibility and optimality, and deployment (not claimed).
- **Limitations.**

Ranking: an opposite answer from the largest-LP test first, then the verification level, then economic size (log USD) and the largest |z|.

**Links.** The permanent link is content-addressed (`src/discovery-id.ts`): `#/discoveries/<symbol>-<pool8>/<slot>/<scenario8>/<kind>/<digest8>`, carrying the pool, the snapshot slot, a hash of the scenario, the claim kind and the certificate digest. It resolves only to that exact evidence; if the recording is replaced, the page says the recording is gone and shows no other numbers. The latest link, `#/discoveries/latest/<recording>/<kind>` (the older `#/discoveries/<recording>/<kind>` reads the same way), follows whichever recording is committed, so its numbers can change.

## 6. Scope

Model-exact for a static snapshot of one DLMM pool with independent fixed-price bins (Token-2022 transfer fees included), SDK-verified per analysis, not protocol-certified. Not modeled: liquidity re-entry and arbitrage during the sale; probability or intent of withdrawal. Routing across venues is only in the token-level view, where other DLMM pools are exact and other AMMs are constant-product approximations.
Addresses are controllers, not identities (§3, Partitions). A recorded page (§4g) is one past read, not the pool today.
