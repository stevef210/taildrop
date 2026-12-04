# The robust execution envelope for continuous concentrated liquidity

Status: research note and prototype (`research/continuous-envelope/`). The product does not use it. Written 2026-12-04 to check the second outside review's claim that the envelope extends exactly to Uniswap-v3-style pools such as Orca Whirlpools and Raydium CLMM.

**Summary.**
- The review is right about the shape of the problem. In the variable s = √z, each controller's value function is a quadratic on every interval between position endpoints, so the price axis splits into regions where the ranking of controllers is fixed.
- On each region, both the worst-case proceeds V_k(q) and the worst-case depth R_k(τ) have closed-form minimisers.
- An independent implementation matches brute force on **4,538 of 4,538** (market, k) comparisons for proceeds, and on 4,538 of 4,538 for depth. The test used 1,000 random markets: maximum relative error 4.0·10⁻¹⁴ for proceeds, and 2·10⁻¹¹ of capacity for depth, which is the precision of the bisection used as ground truth.
- The review's counterexample is confirmed exactly: V = 1/3, against 0.375 if z is evaluated only at tick prices.
- **The more useful finding for the product is the discretisation sandwich.** Split each tick interval into sub-bins and price each sub-bin at its lowest (or highest) price. The *existing* bin engine then returns a certified lower (or upper) bound on V_k and R_k, and the gap is controlled by the sub-bin width. A CLMM can therefore be supported with a guaranteed-conservative answer, without new exact machinery.

## 1. Model

Sell the base token from the current price P₀ downward. A position with liquidity L on [a, b] (b capped at P₀) absorbs base at marginal price p with density

  dμ = L / (2 p^{3/2}) dp  on [a, b]:

selling from √b down to √a absorbs L(1/√a − 1/√b) base and pays L(√b − √a) quote. This is the Uniswap v3 swap step within one tick range.

**Fees.** With a constant fee f charged on the input, only x(1 − f) of a sale of x moves the curve. In net-price terms p′ = (1 − f)p, the capacity density becomes L(1 − f)^{−1/2} / (2 p′^{3/2}) dp′. A fee-paying pool is therefore the same model with L′ = L/√(1 − f) and every endpoint scaled by (1 − f).

This holds only for a fee that is constant during the swap. A fee that changes *within* a swap, such as Meteora DLMM's volatility-accumulator variable fee or adaptive-fee pools elsewhere, is not a fixed rescaling. DLMM handles it by pricing each bin net of the fee charged there. A CLMM with adaptive fees would need the same treatment per fee step (see §6).

## 2. Duality holds for measures

Let μ_S be the capacity measure left after the controllers in S withdraw. For any feasible fill x (0 ≤ x ≤ μ_S, x(ℝ) = q) and any z,

  ∫ p dx = qz + ∫ (p − z) dx ≤ qz + ∫ (p − z)₊ dμ_S.

Filling best-price-first down to the price z* at which cumulative capacity reaches q attains equality. So the proceeds of selling q are P(S, q) = min_z [qz + T_S(z)] with T_S(z) = ∫ (p − z)₊ dμ_S, and the two minimisations exchange:

  **V_k(q) = min_z [ qz + H_k(z) ]**, with H_k(z) = T_f(z) + (sum of the n − k smallest T_i(z)).

**Depth.** Take any feasible x with ∫ (p − τ) dx ≥ 0. For any z < τ, x(ℝ)(τ − z) ≤ ∫ (p − z) dx ≤ T_S(z). The best-first fill that stops where the average price reaches τ, at marginal price z*, attains this bound. Hence E(S) = min(μ_S(ℝ), inf_{z<τ} T_S(z)/(τ − z)), and

  **R_k(τ) = min( C_k , inf_{z<τ} H_k(z)/(τ − z) )**.

**Range of z.**
- For proceeds, z ∈ [p_min, P₀]. Above P₀ the objective has slope q ≥ 0. Below p_min it has slope q − capacity(S) ≤ 0 whenever the sale can be filled.
- For depth, z ∈ {−∞} ∪ [p_min, τ). Below p_min every weight is positive, so the dual is linear in λ = 1/(τ − z) and is minimised at an end.

These are the bin engine's formulas (`src/engine/envelope.ts`, `docs/METHOD.md` §2) with sums replaced by integrals. The difference is that the minimiser in z is no longer at a bin price: it can sit anywhere inside a tick interval.

## 3. Quadratic in s = √z

For one position [a, b], with s = √z:

| where z is | T(z) |
|---|---|
| z ≤ a (position entirely above z) | L(√b − √a) − s² L(1/√a − 1/√b) |
| a ≤ z ≤ b | L(√b − s)²/√b = L√b − 2Ls + (L/√b)s² |
| z ≥ b | 0 |

On each interval between consecutive endpoints (in practice, initialised ticks), every controller's T_i is a quadratic c₀ + c₁s + c₂s². Two quadratics cross at most twice per interval. Between crossings the ranking is fixed, so H_k is a single quadratic α + βs + γs² for every k. On each such region:

- **Proceeds:** minimise (q + γ)s² + βs + α. The candidates are the two ends and the vertex −β / (2(q + γ)) when q + γ > 0.
- **Depth:** minimise (α + βs + γs²)/(τ − s²). Setting the derivative to zero gives (β + 2γs)(τ − s²) + 2s(α + βs + γs²) = 0, which simplifies to the quadratic **βs² + 2(γτ + α)s + βτ = 0**. The candidates are its roots and the ends. As s → √τ the ratio diverges unless H_k(τ) = 0, in which case the limit is 0.

**The worst coalition (witness)** is the k controllers with the largest T_i at the minimising s. All 1,923 witnesses checked attain V_k exactly when re-run through the swap maths.

## 4. Results (`research/continuous-envelope/check.ts`, `results.json`)

**The review's counterexample.** L = 1 on [0.25, 1], P₀ = 1, sale q = 0.5.
- The swap maths gives proceeds 1 − 2/3 = **1/3**, at end price z = 4/9 = 0.444…. That price is the vertex of the quadratic and lies inside the interval.
- Evaluating qz + H(z) only at the endpoints gives min(0.5, 0.125 + 0.25) = **0.375**, an overstatement of **12.5 %**. Confirmed to 10⁻¹⁶.

The same single position also breaks endpoints-only *depth*. At τ = 0.7 the average price of a sale ending at √P is √P, so the exact depth is 1/0.7 − 1 = 0.4286. The endpoint z = 0.25 gives 0.25/0.45 = 0.5556, which is 30 % too high.

**Random markets** (seed 20261204): 1,000 markets with 1–6 controllers, 1–3 positions each, 4–12 price levels between 0.15 and 1.2 around P₀ = 1, and optional non-withdrawable liquidity. Ground truth enumerates every coalition and recomputes proceeds with the swap maths, and depth by bisection on the concave proceeds(q) − τq.

| Check | Result |
|---|---|
| V_k(q) region algorithm vs brute force, every k | 4,538 / 4,538 within 10⁻⁹ relative (max 4.0·10⁻¹⁴). 2,615 are cases where both say the sale cannot be filled. |
| R_k(τ) vs brute force, every k | 4,538 / 4,538 within 10⁻⁹ of capacity (max 2.0·10⁻¹¹, the bisection's precision); 3,277 have positive depth |
| Witness (top-k at the minimiser) attains V_k | 1,923 / 1,923 |
| Endpoints-only V_k overstates | 1,923 / 1,923, by up to **32 %** |
| Existing bin engine on a 16-sub-bin discretisation: low-priced ≤ exact ≤ high-priced | proceeds 1,923 / 1,923 (largest relative gap 9.7 %; the price levels in this test are far apart); depth 4,538 / 4,538 |

The reviewer reported 600 of 600 matches on 200 markets with a maximum error of 1.1·10⁻¹³. That is consistent with this independent result, but I did not see the reviewer's code.

**Scaling** of the prototype as written: it re-sorts controllers once per region. One run, Node, Windows laptop:

| Controllers | Positions | Regions | Crossings | Time |
|---|---|---|---|---|
| 20 | 59 | 126 | 94 | 1–2 ms |
| 50 | 149 | 888 | 841 | 14–21 ms |
| 100 | 299 | 2,650 | 2,745 | ~0.14 s |
| 200 | 398 | 9,778 | 10,888 | ~0.9 s |

## 5. Complexity

Notation: m is the number of intervals (distinct endpoints below P₀, at most the number of initialised ticks in range), n is the number of controllers, P is the number of positions, and X is the number of pairwise crossings.

- **Worst case for X:** each pair crosses at most twice per interval, so X ≤ n(n − 1)m. In the random tests X is far smaller, roughly n²/4 in total. Most pairs of controllers are not close in value at any price.
- **As prototyped:** O(m·P + m·n² + (m + X)·n log n).
- **Kinetic version:** keep the sorted order and process crossings in s order. Each crossing swaps two adjacent ranks and changes H_k for exactly one k, so k's piece count is m + X_k, and summed over k that is n·m + X. That gives O(P + m·n log n + X log n) to build every V_k and R_k. Storing per-k lower envelopes turns later queries into binary searches, as in the bin engine.
- **For comparison,** the bin engine is O(m·n log n + nnz).

For long-tail pools (tens to a few hundred controllers, a few hundred initialised ticks in range) this is milliseconds to about a second even without the kinetic version.

## 6. Is it feasible for Orca Whirlpools and Raydium CLMM?

**Yes for the model; most of the work is in reading the chain, not in the maths.**

1. **Liquidity is uniform in L between initialised ticks.** That is exactly the model above, with price 1.0001^tick and √P stored as Q64.64.
2. **Fees.** Both programs store the fee rate in hundredths of a basis point (denominator 10⁶). On exact-input swaps the fee comes off the input before the price maths, so a constant fee tier is a rescaling (§1). Two cases need per-step treatment, as DLMM bins already get: Orca's adaptive-fee pools (`AdaptiveFeeTier`), whose live fee can exceed the base fee, and Raydium pools configured to charge the fee on the output. The program details and their sources are in `docs/research/NOVELTY.md` §7–§8.
3. **Rounding.** On-chain swaps use integer √P and round in the pool's favour at every step. The continuous model is therefore an idealisation, and each answer must be checked against an SDK quote, as TailDrop already does for DLMM (`docs/METHOD.md` §4).
4. **Controllers.** Neither program stores an owner on the position. The controller is the owner of the token account holding the position NFT; on Orca, an SPL delegate with `delegated_amount == 1` can also act. Orca bundles (up to 256 positions) belong to the bundle NFT holder. Liquidity that cannot be withdrawn counts as fixed: Orca `lock_position` (a permanent freeze; fees still collectable) and Raydium Burn & Earn (the NFT is escrowed and a Fee Key collects fees). Attribution has the same caveat as DLMM: one entity can hold many NFTs. For scale, on 2026-12-04 one large Orca SOL/USDC pool had about 21,000 position accounts and one large Raydium SOL/USDC pool about 12,000; long-tail pools are far smaller.
5. **Traversal order.** A CLMM swap moves continuously down the price, so the best-first fill is the swap path. The DLMM fee traversal check is not needed in this form.

**Recommended path.** Do not ship the continuous algorithm first. Discretise each tick interval into sub-bins whose price ratio is at most 1 + δ, price each sub-bin at its lowest price, and run the existing engine. The result is a certified lower bound on V_k and R_k for every k: every coalition's capacity is priced no higher than it really is. The matching high-priced run bounds it from above. With δ = 1 bp the bracket is within 1 bp of price. A ±50 % range needs about ln(3)/10⁻⁴ ≈ 11,000 sub-bins, which is within the engine's existing envelope limits for moderate n. Use the exact region algorithm where a tight witness or a closed-form certificate is wanted.

## 7. What this does and does not establish

- The extension is mathematically sound, and both the counterexample and the region algorithm check out independently.
- It has not been run on real Orca or Raydium state. No chain reader exists, and there is no SDK cross-check.
- It is a research prototype. It does not handle the 0/0 limit at z = τ with tolerance-free arithmetic, and it does not implement the kinetic sweep.
- Nothing here changes the product's DLMM results.
