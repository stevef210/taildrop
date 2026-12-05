# Failure Anatomy: how a sale fails, beyond the single number Q

Status: 2026-12-04. Code: `src/engine/failure-compiler.ts`, `src/engine/stream-cert.ts`, `src/engine/union-estimator.ts`, `src/anatomy.ts`. UI: the pool page's **Exit anatomy** tab, the KLED discovery, and a hypothetical panel on **Strengthen**. Prototypes: `research/joint-repair/`, `research/failure-anatomy/`.

This note checks an outside review (summarised in `showcase/briefs/failure-anatomy-research.md`). It records what TailDrop now computes, what was re-derived independently, and what did not hold up. Every number of the review was treated as a claim. The numbers below are ours: computed by our own code, on the four recorded certificates in `examples/`.

**Evidence levels** used on every claim:
- **[M]** mathematical result, with the argument given here or a standard reference;
- **[E]** experimentally verified by us, with the test or script named;
- **[H]** hypothesis, not tested;
- **[P]** application of prior art; the result is someone else's, the setting is ours.

---

## 0. Summary

- **Every number of the review reproduces exactly** on the recorded certificates, counted with exact integer arithmetic. The numbers covered are: failing coalitions at Q and beyond, the five common KLED wallets, D = 4, the one-provider protection sweep and its ∞ row, the minimum protection set, the Karp–Luby setup (12 conditions, ΣC = 164), and the fractional repair costs (§4). **[E]**
- **Three of the review's details differ from ours**, none of them in substance:
  - branch-and-bound node counts (theirs 819 / 9,077 / 77,609, ours 825 / 9,405 / 80,593: a different branching order);
  - the number of cuts in the minimum protection set at k = 10 (theirs 3, ours 4: our oracle adds one cut per violated condition);
  - the streaming-certificate rates (on different synthetic transitions; neither set is a real stream).
- **What did not hold up, or needed a correction:**
  - The review's routing claim (§13) is right, and two of TailDrop's labels were wrong:
    - the token-level view is fully adaptive;
    - the route's "conservative" bound is not conservative against a seller who must fix the tolerance split in advance.
    Both labels are now fixed (§11).
  - Wiring streaming certificates into `#/monitor` would add nothing today: the monitor recomputes from a full snapshot on every check. The engine function is in place and tested, and the hook is documented (§10).
  - Two bibliographic details in the review were wrong:
    - the BDD-signature paper is Reed, RESS **2017**, not 2016;
    - arXiv 1010.0162 has three authors (Marichal, Mathonet, Waldhauser).
- **V1, a cohort census on 53 locally kept pool snapshots** (147 runs, output not committed): every count at Q was exact, exact Q agreed with the engine in 147 of 147, and 24 of 551 levels ran out of budget and show proven bounds (§14).
- **Nothing here is a probability.** Counts are fractions of modeled coalitions: every set of k wallets counts once. The UI says so next to every count, and adds "not a prediction".

---

## 1. Objects

The model is a sale of q sold units at average net price at least τ, against a market with:
- bin prices p_j;
- fixed (non-withdrawable) capacity f_j;
- n controllers (LP wallets), each holding capacity a_ij in bin j.

A coalition S ⊆ [n] *stops the sale* when the sale no longer fills at an average of at least τ once S withdraws.

- **N_k**: the number of k-coalitions that stop the sale.
- **Φ_k = N_k / C(n, k)**: their fraction.
- **Exit Quorum: Q = min{k : N_k > 0}.**

Φ_k is a **fraction of modeled coalitions**, not a probability. It would be one only if every k-subset were equally likely to leave, an assumption with no support. The UI uses the words "fraction of modeled coalitions" and never "probability" or "risk". Φ_k − Φ_{k−1} is the distribution of the first failing count under a uniformly random removal order; it is the system signature of reliability theory (Samaniego 1985). **[P]**

Φ_k also depends on the controller universe. Its denominator C(n, k) counts every modeled controller, including wallets that hold nothing the sale can use, so adding such wallets lowers Φ_k without changing which coalitions fail. A different controller model (address, linked) changes n as well. So Φ_k compares coalition sizes within one pool and one controller model. It does not compare pools, and it is not a risk ranking. Adding a wallet the sale cannot use leaves N_Q and the wallets common to every failing Q-coalition unchanged (no Q − 1 coalition fails), but it raises N_k for k > Q, since such a k-coalition fails whenever its other k − 1 wallets do.

## 2. Failure Compiler: exact arithmetic

With T_i(z) = Σ_j a_ij (p_j − z)₊ and T_f(z) = Σ_j f_j (p_j − z)₊, the sale fails after S withdraws iff one of these conditions holds:
- **price condition** at a bin price z < τ: Σ_{i∈S} T_i(z) > T_f(z) + Σ_i T_i(z) − q(τ − z);
- **capacity condition:** Σ_{i∈S} A_i > F + Σ_i A_i − q.

**[M]** This follows from the dual of the fill LP (`docs/METHOD.md` §2): proceeds V_S(q) = min_z [qz + T_f(z) + Σ_{i∉S} T_i(z)]. The function is piecewise linear in z with breakpoints at bin prices, so the bin prices below τ and the limit z → −∞ (the capacity condition) are enough. Failure is strict: an average of exactly τ, or exactly q of capacity, survives.

So F(S) = OR_ℓ [w_ℓ · 1_S > b_ℓ], a monotone union of weighted thresholds.

`compileFailure` builds it in **scaled BigInt** arithmetic:
- prices and τ are scaled by 10^PS, capacities and q by 10^CS;
- PS and CS are the largest decimal places of the shortest round-trip decimals of the certificate's numbers;
- so the integers are exact for the decimals the certificate publishes, with no tolerance anywhere.

Conditions that can never fire (TopSum_n(w) ≤ b) and exact duplicates are dropped unless `keepAll` is set.

**Exact Q** = min over k of: some ℓ has TopSum_k(w_ℓ) > b_ℓ. **[M]** F is monotone, and for each condition the heaviest k-set is the k largest weights.

**[E]** `tests/failure-anatomy.test.ts`:
- exact Q equals the floating-point engine's Q (`dualCurve`) on 300 random float markets and on all four recordings;
- on 400 seeded integer markets, every coalition's verdict agrees with an independent primal check. That is 24,764 coalitions over 2,196 (market, k) levels. The seeds include τ at a bin price, q at a coalition's capacity, markets that already fail, and markets that never fail.

## 3. Census by branch-and-bound

Controllers are visited in a fixed order. At a node with chosen prefix S, remaining set U and r picks left, for every live condition ℓ:
- **upper bound:** s_ℓ + TopSum_r(w_ℓ,U). If it is ≤ b_ℓ for every ℓ, no completion fails, so the node adds 0;
- **lower bound:** s_ℓ + BottomSum_r(w_ℓ,U). If it is > b_ℓ for some ℓ, every completion fails, so the node adds C(|U|, r) as one block.

Otherwise the census branches. **[M]** Participation counts are kept per block, with a suffix difference array. The common wallets are those whose participation equals N_k.

**Budget.** Nodes and wall clock are shared across levels.
- Over budget, a level is **unresolved**. It then reports a proven interval: the counted blocks as the lower bound, plus the undecided nodes' C(|U|, r) as the upper bound.
- When per-condition counts are available (§9), the interval tightens to max_ℓ C_ℓ ≤ N_k ≤ Σ_ℓ C_ℓ.
- It never reports a count it did not finish. The tests check that every unresolved interval contains the true count. **[E]**

Single-price markets embed #Knapsack, so the worst case stays exponential (the review's remark is correct). **[M]**

## 4. The review's numbers next to ours

All of "ours" are produced by `tests/failure-anatomy.test.ts`, `src/anatomy.ts` and `research/joint-repair/check.ts` on `examples/*/certificate.json`. Every census count is exact unless marked. **[E]**

| Claim | Theirs | Ours | Note |
|---|---|---|---|
| BTC/SOL: n, Q, failing at Q of C(n,Q) | 74, 1, 9 of 74 | 74, 1, 9 of 74 | ours continues: 723, 27,193, 642,276 at k = 2, 3, 4 |
| KLED/SOL | 60, 8, 29 of 2,558,620,845 | 60, 8, 29 of 2,558,620,845 | |
| OPENAI/USDC | 18, 1, 5 of 18 | 18, 1, 5 of 18 | then 81, 594, 2,638 |
| wNEAR/USDC | 16, 4, 1 of 1,820 | 16, 4, 1 of 1,820 | then 12, 67, 239 |
| KLED N_7 … N_11 | 0, 29, 1,647, 46,755, 857,601 | 0, 29, 1,647, 46,755, 857,601 | N_7 = 0 follows from exact Q = 8 |
| KLED nodes, k = 8 … 11 | 91, 819, 9,077, 77,609 | 91, 825, 9,405, 80,593 | different branching order; not comparable as speed |
| KLED common wallets at Q | 5 | 5: BBgb…DG81, 8ryc…U8sQ, 7uXE…C5do, gh7g…p82w, ACNs…w75n | |
| Brute-force census check | 300 markets, 2,332 comparisons, 0 off | 400 markets, 2,196 levels and 24,764 coalitions, 0 off | |
| KLED D(H) for the 8 largest LPs | 4, checked against all 29 | 4, checked against all 29 | drop Bdrs, 3EUa, moGg, 4BRp; add DRX2, 2R12, 4njN, 8ryc |
| D(H) synthetic | 2,332 comparisons, max D = 4 | 3,592 comparisons, 0 off, max D = 2 | our random markets are small (n ≤ 8); KLED itself has D = 4 |
| KLED one-provider sweep | 55 unchanged; Q = 9, 10, 11, 13, ∞ | 55 unchanged; Q = 9, 10, 11, 13, ∞ | the changed ones are exactly the 5 common wallets |
| KLED ∞ provider | ≈ 29.997 SOL ≈ $1,932, depth $2,942, discount 3.50 %, inventory ≈ 107.46 SOL ≈ $6,921 | the same, provider BBgb1L3c… | |
| Minimum whole-provider protection (KLED), k = 8, 9, 10 | 1, 1, 1; cuts 2, 3, 3 | 1, 1, 1; cuts 2, 3, 4 | ours adds one cut per violated condition per round |
| KL setup (KLED k = 8) | 12 conditions, ΣC = 164, union 29 | 12 conditions, ΣC = 164, union 29 | |
| KL estimate, 10k samples | 29.44 (SE 0.181) | 29.12 (SE 0.177), seed 7 | both within 2.5 SE of 29 |
| Uniform Monte Carlo for one hit at 95 % | ≈ 264 M draws | Φ_8 = 1.133·10⁻⁸ → ln 20 / Φ_8 ≈ 264 M | arithmetic only |
| Envelope counterexample | identical envelopes; 1 of 2 vs 2 of 2 single exits fail | the same | §5 |
| Streaming certificates | 81.6 % certified vs 45.1 % naive, 0 wrong | 97.8 % vs 86.6 % naive on 3,000 transitions, 0 wrong | different synthetic transitions; neither is a real stream (V7) |
| Fractional protect-only repair, KLED | $131.76 at k = 8 (13.61 % of one provider), $472.94 at k = 10, $1,902 for all | $131.76 (13.61 % of 8ryc…), $472.94, $1,902.00 at k = n | also $300.87 at k = 9 |
| Architect add-new, KLED k = 8 | $100.34 | $100.34, equal to the certificate's own Strengthen answer (1.55793 SOL) | not comparable with protection (§8) |

## 5. The envelope is not sufficient

The review's two-wallet markets have identical robust execution envelopes, so the same worst-case proceeds and depth for every q, τ and k. Yet they differ in how many single exits stop "sell 5 at an average ≥ 2.5": 1 of 2 in market A, 2 of 2 in market B. Q = 1 in both, with worst proceeds of 11.

**[E]** This is in `tests/failure-anatomy.test.ts`: the envelopes are compared to 10⁻¹² relative and the counts exactly. The census therefore needs the owner-by-bin matrix (the compiled conditions), not the envelope.

## 6. How far the largest-LP stress test is from a failure: D(H)

H is the stress test's k-coalition: the k wallets with the most sell-side value Σ_j a_ij p_j, ties by index, as in `src/discovery.ts`. **D(H) = min over failing S with |S| = k of |H \ S|**: how many of its wallets must be swapped before the coalition stops the sale.

**[M]** Fix a condition ℓ and a swap count r. Among k-sets that keep k − r members of H, the heaviest drops H's r lightest and adds the r heaviest outside H (exchange argument). So M_ℓ(r) = w_ℓ(H) − BottomSum_r(w_ℓ,H) + TopSum_r(w_ℓ,H^c), and D = min_ℓ min{r : M_ℓ(r) > b_ℓ}. The same sort gives a witness. The cost is O(m n log n).

**[E]**
- 3,592 comparisons against brute force (the largest-LP pick and a random pick on every market and k), 0 off.
- The witness always fails and has |H \ witness| = D.
- KLED: D = 4, checked against all 29 failing 8-coalitions.

**Wording.** The KLED discovery used to call its wallet list "the explanation". `audit-claims` has since narrowed that to "nothing proves them a minimal explanation". D(H) is the exact statement that replaces it: "replace at least 4 of the 8 largest LPs". It is a counterfactual explanation in the sense of Guidotti (2022), computed exactly because the failure function is a union of thresholds. **[P]**

## 7. Protecting existing liquidity (hypothetical)

Protecting a set P means its liquidity cannot be withdrawn. Then Q(P) = min over conditions of the least k with TopSum_k(w_ℓ restricted to [n] \ P) > b_ℓ.

- **One provider at a time** (`protectionSweep`). Each condition is sorted once, and one binary search per condition and provider gives the new least k. **[M]**
  **[E]** It matches brute force on 250 seeded markets. KLED: 55 unchanged, and Q = 9, 10, 11, 13 and ∞ for the five common wallets.
- **The fewest providers to protect so that Q(P) > k** (`minProtection`). This is constraint generation, a fortification game in the sense of Leitner et al. (2023) and Lozano & Smith (2017). **[P]** The steps:
  1. solve an exact minimum hitting set over the coalitions found so far, by iterative deepening with a disjoint-packing lower bound;
  2. ask the oracle, for each violated condition, for the minimal heaviest prefix that fails, and add it as a cut;
  3. repeat until no coalition fails.

  It returns optimal, infeasible or budget (it never guesses). **[E]** It matches brute force on 250 seeded markets. KLED: one provider for k = 8, 9, 10 (2 rounds; 2, 3, 4 cuts). wNEAR: one (CATosa…) for k = 4 … 6. BTC k = 2, 3: optimal after 36 and 70 rounds.

**In the product** this is a separate, hypothetical option on Strengthen, never "cheaper than" adding liquidity. It carries three caveats:
- protecting needs the provider's consent;
- it has an opportunity cost for the provider;
- whether a given Meteora position can be locked this way is not verified here.

## 8. Joint repair, fractional (prototype)

`research/joint-repair/` solves the review's §8 program:
- choose y_i ∈ [0, 1] of provider i to protect, and/or new protected capacity d_j in candidate bins, at least cost, so the sale survives any k withdrawals;
- the constraints are Σ_{i∈S} w_ℓi y_i + g_ℓ·d ≥ w_ℓ(S) − b_ℓ for every ℓ and every |S| = k (equivalently TopSum_k((1 − y) ∘ w_ℓ) ≤ b_ℓ + g_ℓ·d, the LP form of a top-k sum).

It is solved by cutting planes: the most violated cut per condition is the k largest (1 − y_i) w_ℓi. **[M]** The LP on a subset of rows is a relaxation, so no violated cut means optimal. A duality certificate is checked independently of the solver.

The solver is a small dense simplex in the prototype. The product's `src/engine/lp.ts` solves covering programs only, and the y ≤ 1 bounds are not covering rows. No dependency was added.

**[E]** On 400 random markets, 3,846 repairs (protect, add, joint, every k from Q to n). Every one is:
- feasible against brute force over every k-coalition;
- surviving k withdrawals in the product engine;
- certified by its dual.

KLED, with costs in USD at the certificate's prices:

| k | protect only | add new (Architect's bins) | joint |
|---|---|---|---|
| 8 | $131.76: 13.61 % of 8ryc… | $100.34 | $100.34 |
| 9 | $300.87 | $233.10 | $233.10 |
| 10 | $472.94: 48.86 % of 8ryc… | $378.90 | $378.90 |
| 13 | $859.43 | $715.70 | $715.70 |
| 60 (all) | $1,902.00 | $1,910.69 | $1,902.00 |

**These are not comparable prices.** Protection needs the provider's consent and costs it the option to withdraw. Adding liquidity needs new capital. The prototype is not wired into the product.

## 9. Karp–Luby–Madras union estimator (labelled fallback)

Used only for a level the census could not settle. Each condition's failing k-sets are resolved into disjoint blocks, "this prefix plus any r of the controllers after position t", by a single-condition branch-and-bound with the weights sorted. That gives C_ℓ exactly and uniform sampling in each A_ℓ.

The estimator: pick ℓ with probability C_ℓ / Σ C, draw S uniformly in A_ℓ, return Z = Σ C / d(S), with d(S) the number of conditions S trips. **[M]** E[Z] = N_k, and Var Z / N_k² ≤ m − 1 (Karp, Luby & Madras 1989). **[P]**

**[E]**
- The blocks partition each A_ℓ exactly.
- The exact expectation equals N_k.
- 40 seeded runs of 2,000 samples, for KLED at k = 8 and 9, have a mean within 4 SE of the exact count.

**In the product** an estimate appears only under an unresolved level. It is labelled "An estimate, not a count", with its standard error, seed and sample count, and alongside the proven interval.

**Caveat.** Counting every A_ℓ costs at least as much as the union census when the orders agree. KL helps only when per-condition sorting prunes much better than the census's single order (KLED at 300 nodes is such a case). With a single condition it brings nothing over the block count. **[E]** In the cohort run (V1), it was *unavailable* on all 24 unresolved levels: in pools of 72 to 576 wallets, a single condition could not be counted within its 1 M-node budget. There the proven interval is all the product shows.

## 10. Streaming certificates (engine function; monitor hook)

M_ℓ = b_ℓ − TopSum_k(w_ℓ), and the sale survives every k-coalition iff all M_ℓ ≥ 0. After a change (Δb, Δw) on the same controller universe and price grid, **[M]** by subadditivity of TopSum and evaluation on the old top-k set:

M_ℓ + Δb_ℓ − TopSum_k(Δw_ℓ) ≤ M'_ℓ ≤ M_ℓ + Δb_ℓ − BottomSum_k(Δw_ℓ).

- Every lower bound ≥ 0 certifies "survives".
- Any upper bound < 0 certifies "fails".
- Otherwise, recompute.

Unchanged controllers count as zeros, and a sparse change costs O(s log s) per condition.

`certifyTransition` aligns conditions by price and controllers by id. It returns **recompute** whenever the grid, the sale or the scales change.

**[E]** On 3,000 random transitions it never certified a wrong verdict. It decided 97.8 %, against 86.6 % for a naive absolute bound.

**Not wired into `#/monitor`, on purpose.** The monitor (`web/src/Monitor.tsx`) fetches `/api/pool` from the browser on an interval, and every fetch recomputes Q from a full snapshot. A certificate saves work only when per-account deltas arrive between full reads, from an account subscription, and TailDrop has no such feed. Showing "certified" on a value that was recomputed anyway would claim work that was not done.

**The hook.** A server-side watch on account updates would keep `streamBase(compileFailure(…, {keepAll: true}), k)` per watch and call `certifyTransition` on each update. The monitor would then show four separate states: last observed (recomputed), certified update, pending recompute, stale. The monitor already has the last and the stale.

## 11. Adaptive vs precommitted routing

max_r min_S V ≤ min_S max_r V: a seller who fixes its routing before the withdrawals can get less than one who routes after them. **[M]** `tests/routing-order.test.ts` pins down which one each multi-venue number assumes. **[E]**

- **Token level** ("Across modeled venues", `src/token.ts`) is **fully adaptive**. Depth after k withdrawals is the merged market without them. The review's example (two venues of 100, one LP who may empty either) gives 100 there, while a fixed 50/50 split guarantees 50. The panel did not say this; it now does.
- **Route to settlement** (`combineRoute`): the adversary picks how many withdrawals hit each leg, then the seller picks the tolerance split ε1, then the adversary picks the LPs.
  - Against a seller who also sees which LPs left, the bound is conservative, as the code said.
  - Against a seller who must fix ε1 in advance, it is **not** a lower bound. On 300 random inputs it is never below the precommitted value and sometimes above it. A two-point example gives 90 vs 10.
  - The comment, the API note, the panel text and `docs/METHOD.md` now say this, instead of "conservative".

## 12. Designs not built (Tier 4)

**Generating functional and co-participation hypergraph.** **[M]** for the identities, **[H]** for usefulness.
- G(z, u) = Σ_{F(S)=1} z^|S| Π_{i∈S} u_i.
- N_k = [z^k] G(z, 1), and ∂G/∂u_i at u = 1 gives participation.
- A census block "prefix P plus any r of U" contributes z^{|P|+r} Π_P u_i · e_r(u_U), with e_r the elementary symmetric polynomial. So G can be accumulated during the census, with no extra search.
- Second derivatives give co-participation counts n_ij: the number of failing k-sets containing both i and j. These define a hypergraph of wallets that fail together.

The cost is O(n²) per block, kept for the levels at Q only. Useful as "these two wallets appear together in 27 of 29 failing coalitions". Before any display it needs V9 (comprehension).

**LP probability bounds without a score.** **[P]** Hailperin 1965; Song & Der Kiureghian 2003.
- Given marginal withdrawal probabilities p_i (if a user supplies them), the probability of failure is bounded by an LP over distributions on coalitions with those marginals: [P⁻, P⁺].
- The same marginals give very different joint failure probabilities. The review's example: 10 %, 19 % or 20 %.
- The LP has 2^n variables. Column generation with the census as pricing oracle is the route for n ≈ 60.

**We will not ship a probability score.** At most an interval under user-stated assumptions, labelled as such.

**Authority-aware failure F ∘ g.** **[H]** DLMM positions have an owner, an optional operator and lock release points (`docs/research/NOVELTY.md` §8a). Controller removal becomes x_i = g_i(y, t), with y the removed authorities and t the time: a position goes when any authority over it goes and no lock holds. F ∘ g is still monotone, but no longer a union of thresholds over authorities. Its exact census needs a pseudo-Boolean or BDD encoding of g, and Reed (2017) computes exact signatures with BDDs. **[P]** The default `address` partition ignores operators. The `linked` partition merges them conservatively. None of the four recordings has an operator.

**Execution-constrained replay.** **[H]**
- Fill_t(a, S) = V_{t,S}(a), with path-dependent state: bins move as the sale executes, and the same inventory cannot be withdrawn twice.
- The current model is a static snapshot (documented in Architect's assumptions).
- A replay would need the program's swap semantics bin by bin, and withdrawals timed against the sale.
- This is a long-term project. Nothing in the anatomy depends on it.

## 13. Rejected ideas, with reasons

- **Probability or cabal scores.** No data supports a withdrawal model. Any number would read as a prediction, and the same marginals allow joint probabilities that differ by a factor of 2 (§12).
- **GNNs or RL** to predict failing coalitions. The exact census is cheap on every recording (≤ 0.2 s for KLED), and a learned model gives no guarantee.
- **Generic Monte Carlo.** Φ_8 for KLED is 1.1·10⁻⁸. Uniform sampling needs ≈ 264 M draws for a 95 % chance of one hit. KL with exact blocks is the only sampling used, and only as a labelled fallback.
- **Quantum methods.** No problem size here needs them.
- **Entropy or concentration scores** as a headline. They summarise inventory, not the sale. The Nakamoto bracket (`NOVELTY.md` §3) already shows when a concentration count gives Q.
- **Persistent homology as a headline metric.** No interpretation for a seller.
- **Saying rare coalitions are unlikely.** A fraction of modeled coalitions says nothing about likelihood. Here 29 of 2.56 billion includes coalitions that share five wallets, so they may well be correlated.

## 14. Validation register (V1–V9)

| # | What | Status | Result |
|---|---|---|---|
| V1 | Full-cohort census at Q, Q+1 … under fixed budgets, reporting timeouts | **Run locally, output not committed** (`research/failure-anatomy/cohort.ts` on the kept snapshots in `data/history/`, not the collector) | 53 pools (the latest kept snapshot of each), selling token X, sales at 10 %, 25 % and 50 % of the pool's own depth within 5 %. 4 pools have no sell-side depth at 5 %, which leaves 147 runs (n from 1 to 576 wallets, median 22; Q from 1 to 66, median 2). Default budget (2 M nodes, 4 s). **Every count at Q is exact (147 of 147).** Of 551 levels from Q to Q+3, 527 are exact and 24 unresolved, all in pools with 72 or more wallets and Q ≥ 7, and each carries its proven interval. Each run's anatomy takes 26 ms (median), 985 ms (p90), 2.3 s (max). N_Q = 1 in 88 runs. When N_Q > 1, 58 of 59 runs have common wallets (mean 7.5). D(H) > 0 in 66 of 147 runs (max 24; in 54 of the 80 runs with Q > 1). Protecting one provider makes the sale survive any Q withdrawals in 146 of 147 runs (and the minimum-protection search never hit its budget); in 113 runs some single provider makes the sale survive every other exit |
| V2 | Baselines: brute force, BDD | Brute force: done ([E], §2–§7). BDD: not built | 24,764 coalitions and 3,592 D(H) comparisons, 0 off |
| V3 | Adversarial worst cases | Partly | Seeds with τ at a bin price, q at a coalition's capacity, already failing and never failing; ties at the threshold (strict failure). Single-price #Knapsack instances: not searched for worst-case run time |
| V4 | Exact vs float near the threshold | Done | 300 random float markets and 4 recordings: exact Q = engine Q. Cohort (V1): 147 of 147 |
| V5 | Stability of the common wallets across sizes, tolerances and time | Partly (sizes and kept snapshots; not tolerances) | Across the three sale sizes (49 pools), Q is the same in only 14, and the common wallets at the smallest and largest size overlap by a mean Jaccard of 0.50. Across kept snapshots at 25 % (26 pools with 2–10 snapshots), Q is unchanged in 10, with a mean Jaccard of 0.66 between the first and last snapshot's common wallets. The common wallets are a property of one sale at one time, not of the pool, and the Exit anatomy view states its sale above the counts and its read in the snapshot stamp |
| V6 | Protection feasibility | Not done | Whether a Meteora position can be locked by consent (lock release point, operator) is not verified; the UI says so |
| V7 | Real streaming benchmark | Not done | Needs an account-update feed (§10); the 97.8 % is synthetic |
| V8 | Probability calibration | Not planned | No probability is shipped (§12) |
| V9 | User comprehension (fraction vs probability) | Not done | The UI uses "fraction of modeled coalitions", "1 in 88.2 million", and "not a prediction". Untested with users |

## 15. Prior art (links checked 2026-12-04)

We checked the arXiv pages directly. Each DOI was checked against its Crossref record (title, authors, venue, year); the publisher pages refuse automated reads.

- **System signatures.**
  - F. J. Samaniego, "On closure of the IFR class under formation of coherent systems", *IEEE Trans. Reliability* R-34(1):69–72, 1985. <https://doi.org/10.1109/TR.1985.5221935>
  - J.-L. Marichal, P. Mathonet, T. Waldhauser, "On signature-based expressions of system reliability", *J. Multivariate Analysis* 102(10):1410–1416, 2011. <https://arxiv.org/abs/1010.0162>
- **Exact signatures with BDDs.** S. Reed, "An efficient algorithm for exact computation of system and survival signatures using binary decision diagrams", *Reliability Engineering & System Safety* 165:257–267, 2017 (the review said 2016). <https://doi.org/10.1016/j.ress.2017.03.036>
- **Counting knapsack solutions.**
  - P. Gopalan, A. Klivans, R. Meka, D. Štefankovič, S. Vempala, E. Vigoda, "An FPTAS for #Knapsack and related counting problems", FOCS 2011, 817–826. <https://doi.org/10.1109/FOCS.2011.32>
  - D. Štefankovič, S. Vempala, E. Vigoda, "A deterministic polynomial-time approximation scheme for counting knapsack solutions". <https://arxiv.org/abs/1008.1687>
- **Union estimation.** R. M. Karp, M. Luby, N. Madras, "Monte-Carlo approximation algorithms for enumeration problems", *J. Algorithms* 10(3):429–448, 1989. <https://doi.org/10.1016/0196-6774(89)90038-2>
- **Fortification.**
  - M. Leitner, I. Ljubić, M. Monaci, M. Sinnl, K. Tanınmış, "An exact method for binary fortification games", *EJOR* 307(3):1026–1039, 2023. <https://doi.org/10.1016/j.ejor.2022.10.038>; preprint <https://arxiv.org/abs/2111.13400>
  - L. Lozano, J. C. Smith, "A backward sampling framework for interdiction problems with fortification", *INFORMS J. Computing* 29(1):123–139, 2017. <https://doi.org/10.1287/ijoc.2016.0721>
- **Robust optimisation.**
  - D. Bertsimas, M. Sim, "The price of robustness", *Operations Research* 52(1):35–53, 2004. <https://doi.org/10.1287/opre.1030.0065>
  - A. Ben-Tal, A. Goryashko, E. Guslitzer, A. Nemirovski, "Adjustable robust solutions of uncertain linear programs", *Math. Programming* 99(2):351–376, 2004. <https://doi.org/10.1007/s10107-003-0454-y>
- **Probability bounds by LP.**
  - T. Hailperin, "Best possible inequalities for the probability of a logical function of events", *Amer. Math. Monthly* 72(4):343–359, 1965. <https://doi.org/10.2307/2313491>
  - J. Song, A. Der Kiureghian, "Bounds on system reliability by linear programming", *J. Engineering Mechanics* 129(6):627–636, 2003. <https://doi.org/10.1061/(ASCE)0733-9399(2003)129:6(627)>
- **Counterfactual explanations.**
  - R. Guidotti, "Counterfactual explanations and how to find them: literature review and benchmarking", *Data Mining and Knowledge Discovery* 38(5):2770–2824 (online 2022). <https://doi.org/10.1007/s10618-022-00831-6>
  - S. Verma et al., "Counterfactual explanations and algorithmic recourses for machine learning: a review". <https://arxiv.org/abs/2010.10596>

## 16. What is new here, narrowly

Consistent with `docs/research/NOVELTY.md` (§0, §6, §9): none of the mathematics is new.
- The census is a system signature computed for a union of weighted thresholds, which is a knapsack-type counting problem.
- D(H) is a counterfactual explanation.
- Protection is a fortification game.
- The repair LP uses the top-k-sum LP of robust optimisation.
- The estimator is Karp–Luby–Madras.

The narrow claim, as far as we could find: TailDrop is the first tool that, for a specific sale on a specific Meteora DLMM pool, reports:
- how many sets of LP wallets of each size stop it, exactly and in integer arithmetic on the certificate's own decimals, or with proven bounds when a budget runs out;
- which wallets every failing coalition shares;
- how many wallets of the common largest-LP stress test must be swapped before it finds a failure.

It also shows that the robust envelope cannot carry this information (§5).

This rests on the searches behind NOVELTY.md and on the sources above. It is evidence of absence, not proof. Avoid "novel algorithm" and "first exact method".

## 17. Where it is in the product

- **API.** `GET /api/anatomy/:address`:
  - takes the same scenario parameters as every pool route, plus `nodes` (one of 100, 300, 1000, 10000) to lower the census budget and show the unresolved state;
  - is validated by `src/api-guard.ts` and costs 3 rate-limit units.
- **Recorded API.** `GET /api/recorded/anatomy/:pool` computes the anatomy from a committed certificate on the worker thread, with a node budget only, so the answer is the same on every host. It is cached per process and works offline.
- **UI.**
  - The pool page's **Exit anatomy** tab shows Q with the engine cross-check, counts for k = Q … Q+3 as fractions of modeled coalitions, the common wallets, D(H) with its swap, and a "How to read this" explainer.
  - The KLED discovery has the same section.
  - **Strengthen** has the hypothetical "keep existing liquidity in place" panel with its three caveats.
- **Format.** `taildrop-exit-anatomy/1`: big integers are decimal strings.
