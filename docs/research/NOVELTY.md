# TailDrop: novelty, prior art and competitors (verified)

Written 2026-12-04 to check and extend the second outside review, a "deep novelty, competitive landscape and prior-art audit". Every claim in that review was re-checked against primary sources where they were reachable: papers (arXiv, author preprints, publisher pages), official product docs, GitHub and governance posts. Each claim below says how it was checked. Research notes with every source URL are kept with the session notes, outside the repo. The code behind §3 and §7 is in `research/` and `tests/nakamoto.test.ts`.

**Status of claims.** Proposed wording for README, Method and Discoveries is in §9 and §10. Those files belong to the audit-claims session, so nothing in them was edited here.

---

## 0. Summary

### Where the review was wrong or overstated

1. **The review names the wrong "closest mathematics".** Carvalho, Lodi & Marcotte (2018) and Fischer & Woeginger (2020) solve a different problem:
   - Their leader interdicts *fractions* of items (x_i ∈ [0,1]) under a knapsack budget.
   - Their algorithms guess the follower's critical item, and that does not transfer.
   - The closest published work, which the review did not cite, is:
     - Ketkov & Prokopyev, *INFORMS J. Computing* 2026 (arXiv 2401.12010). They give a polynomial-time result through a dual reformulation over sorted breakpoints, and show that greedy is exact when the follower has one constraint.
     - Caprara, Carvalho, Lodi & Woeginger (2016), Theorem 3. It dualizes the continuous-knapsack follower's single constraint to one scalar.
     - Bertsimas & Sim (2003), Theorem 3: n + 1 nominal problems.
   - **TailDrop's reduction (dualize the one follower constraint, then remove the top k at each breakpoint) is already published.** That includes an interdiction setting.
2. **Dune's historical liquidity is not "in development".** Dune's docs say the opposite: the Spot Liquidity feed "is real time only. It has no history table." The other Dune claims check out. One caveat is missing from the review: Meteora DLMM books carry a `fee_approximate` flag, so after-fee depth there is approximate by Dune's own label.
3. **Trench Autopsy is not an "exit-liquidity standard".** The site is a social-signal and call-verification tool with preregistered hashes. Three items could not be found at all: **Metscan**, a **TokenLab RWA simulator**, and **"Hidden Centralization in DeFi" (Norman 2025)**. Ask the reviewer for links before citing any of them.
4. **Liu et al. (WWW '26) has two problems that come from the paper itself.**
   - "4,454" is "pool-day observations" in the abstract but "16,480 positions across 4,454 liquidity pools" in the body. The body's "35 pools (0.8 %)" only works if it means pools.
   - "2.3× higher crash probability" appears only in the abstract. The body's crash rates (8.8 % without a buffer, 11.0 % over-dispersed, 4.1 % extremely concentrated) do not show where it comes from.
   - The review quotes both numbers as plain facts. TailDrop's Method §5b repeats "4,454 pool-days" and reads the buffer finding backwards (§10).
5. **"Exit Quorum reduces to the Nakamoto coefficient when every LP sits at one price" needs a condition.** It holds when that price is at or above τ. More generally it holds whenever *all* capacity is priced at or above τ, at any number of prices. When the price is below τ, Q = 0. Proof and tests are in §3.
6. **The review's continuous-envelope claim is right, but its practical conclusion is too strong.** The maths checks out: 4,538 of 4,538 brute-force matches for proceeds and the same for depth, and the 1/3 vs 0.375 counterexample is exact. But an exact continuous algorithm is not needed to support Orca or Raydium safely. Splitting each tick interval into sub-bins and pricing them conservatively gives the *existing* engine a certified lower bound with a controllable gap (§7).

### The five most important findings

1. **The algorithm is not new; the problem it is applied to appears to be.** Exit Quorum is cardinality-budgeted interdiction of a one-constraint LP, solved by a published dual-breakpoint argument. No paper, product or open-source tool turned up that, for a *specific sale*, computes the fewest LP wallets whose exit makes it fail, exactly over all wallet sets, with witnesses and a checkable certificate. This rests on about 40 product searches and the paper sweeps in §1–§2; it is evidence of absence, not proof.
2. **The closest academic work is SILS** (RajabiNekoo et al., arXiv 2507.19411, 2025), which the review missed. It removes *one* LP at a time from a Uniswap v3 pool and measures the rise in price impact. The next closest are:
   - Lorgat (Sept 2026): an aggregate bound on depth after m LPs leave, D⁺ ≥ (1 − g·m·ω_max)₊·D. It is not peer-reviewed, and the author discloses a commercial interest.
   - Liu et al. (WWW '26): a correlational top-1-share study.

   None of them finds a minimum coalition or ties the question to a trade.
3. **Exit Quorum is the minimum of a family of price-weighted Nakamoto coefficients**, and it lies between two plain ones (§3, proved and tested against the engine):
   - **Exact form.** Q = min over z of N(T(z), θ(z)), with T_i(z) = Σ_j a_ij (p_j − z)₊.
   - **Bracket.** The in-band-capacity Nakamoto coefficient ≤ Q ≤ the total-capacity Nakamoto coefficient.
   - **How often a plain coefficient suffices.** On the captured pools, one of the two plain coefficients already equals Q in 114 of 210 cases. The two bounds coincide, so a plain Nakamoto count settles Q without the dual, in 82 of 210 (39 %).
   - This is the clearest way to say what the exact engine adds over a concentration count.
4. **Among products, attribution and DLMM coverage are not differentiators.** CLOBr documents a per-pool "Top Liquidity Providers" list with per-position bins for Meteora DLMM. Dune streams provider-tagged add/remove events. MoonMath runs a "chosen share" removal stress on a constant-product model. BlockSight scores wallets' predicted exit risk. No public documentation was found anywhere for exact worst-k withdrawal, a minimum breaking coalition with witnesses, a correctness certificate, or an inverse lock design. The hackathon peers TailScout and TailBack hash their outputs on devnet. That proves *when* a result was published, not that it is *correct*.
5. **Greedy is a strong baseline, and its errors run one way.** Greedy follows one particular coalition, so its depth is never below R_k and its Q is never below the exact Q. When it is wrong it over-reassures, as in all 9 panel snapshots where it differed. What exactness adds is a proof (the dual lower bound R_{Q−1} ≥ q, which greedy cannot give), every sale size and tolerance from one envelope, worst-case proceeds, and the inverse design LP. In about 99.6 % of panel snapshots it does not change the answer (§6).

### Proposed originality statement (short; long form in §9)

> As far as we could find, TailDrop is the first tool that answers, for a specific sale on a specific Meteora DLMM pool, how many LP wallets must withdraw for that sale to fail. It computes this exactly over every set of wallets, names the witness wallets, gives worst-case proceeds after any k exits, and issues a certificate anyone can re-check offline. The mathematics is known: it is cardinality-budgeted interdiction of a one-constraint linear program, solved by the dual-breakpoint, top-k argument of robust optimisation and interdiction (Bertsimas & Sim 2003; Caprara et al. 2016; Ketkov & Prokopyev 2026). What is ours is applying it to wallet-grouped DLMM liquidity under a price floor, one envelope that answers every sale size and tolerance, the certificates, and the inverse design of protected liquidity.

### For the user to decide

- **Whether to adopt the originality statement** and the Method/README corrections in §10. The audit-claims session applies them.
- **Whether to show the Nakamoto bracket in the product before Dec 15.** It would be a one-line "concentration count says X, exact says Q" on the pool page. It is cheap, it answers "isn't this just the Nakamoto coefficient?", and it shows exactly when the exact engine matters.
- **How to treat the operator key in the default controller model (§8a).** DLMM operators can withdraw an owner's liquidity. The default `address` partition ignores them, which overstates Q if one operator manages many owners' positions. The `linked` partition already merges them and is conservative. None of the four captured pools has an operator or fee owner, but the panel has not been checked.
- **Whether CLMM support (Orca and Raydium) belongs after the hackathon.** Recommended: yes, via the conservative discretisation first (§7).

---

## 1. Prior art: mathematics

Closeness: ●●● the same argument or problem; ●● the same structure with a different model; ● a related tool or framing.

| Item | What it is | Closeness to Exit Quorum | Verified how |
|---|---|---|---|
| **Ketkov & Prokopyev**, "On a class of interdiction problems with partition matroids: complexity and polynomial-time algorithms", *INFORMS J. Computing* (published version DOI 10.1287/ijoc.2024.0599; arXiv 2401.12010, v5 Aug 2025) | The leader blocks single items (binary) under partition-matroid cardinality limits. The follower is an LP with k_f capacity constraints. It is strongly NP-hard in general, polynomial for fixed k_f via a dual reformulation over sorted breakpoints (Thm 2, Cor. 1, O(n^{k_f+1})), and greedy is exact for k_f = 1 (Thm 4). | **●●●** Same argument: dualize, swap the minimum over the leader with the minimum over breakpoints, then greedy or top-k per breakpoint. It differs in two ways. Its follower picks unit items, whereas TailDrop's has capacities and a signed price-floor constraint. And its leader blocks single items, not wallet groups. | arXiv HTML read (§§1–3.2 verbatim; §3.3 Thm 4 via the intro's verbatim statement). Volume and pages (38(3):998–1015, reported by one pass) not independently confirmed. |
| **Caprara, Carvalho, Lodi & Woeginger**, "Bilevel knapsack with interdiction constraints", *INFORMS J. Computing* 28(2):319–333, 2016, doi:10.1287/ijoc.2015.0676 | Exact algorithm for DeNegre's 0–1 knapsack interdiction. Thms 2–3 relax the follower to a *continuous* knapsack, keep a binary per-item leader with a knapsack budget, and dualize the follower's capacity constraint into one scalar z₀ (eq. 10, MIP1). | **●●●** With z₀ fixed and a cardinality budget, the leader removes the top k by (p_i − w_i z₀)₊, which is TailDrop's step. The paper does not take that step; it solves MIP1 with a solver. The Σ₂ᵖ-hardness of the 0–1 version is in Caprara et al., *SIAM J. Optim.* 24(2), 2014, not in this paper. | Postprint read (pp. 10–12, 18) |
| **Bertsimas & Sim**, "Robust discrete optimization and network flows", *Math. Programming* 98:49–71, 2003; "The Price of Robustness", *Oper. Res.* 52(1):35–53, 2004 | Under a cardinality budget Γ on cost deviations, the robust problem equals min over θ ∈ {d_i} ∪ {0} of a nominal problem. That is n + 1 subproblems (2003, Thm 3, p. 56). The 2004 Thm 1 is the dual reformulation. | **●●●** The order-statistic step "for a fixed dual price the worst budget-k adversary takes the k largest" is this. TailDrop already cites the 2004 paper; the 2003 Thm 3 is the more precise citation. Refinements: Álvarez-Miranda, Ljubić & Toth, *4OR* 11(4), 2013 (n − Γ + 2 subproblems); Lee & Kwon, *4OR* 12(4), 2014. | 2004 read; 2003 Thm 3 via Álvarez-Miranda et al.'s explicit citation (2003 PDF not reachable) |
| **Ogryczak & Tamir**, "Minimizing the sum of the k largest functions in linear time", *Inf. Proc. Letters* 85(3):117–122, 2003; Rockafellar & Uryasev, *J. Risk* 2(3), 2000 | sum of the k largest of v = min_t kt + Σ (v_i − t)₊. This is the LP form of a top-k sum, as in CVaR. | **●●** The identity behind "H_k is LP-representable". It is why the Architect (inverse) problem stays an LP even when protection acts inside controllers. | Citations confirmed (abstracts blocked) |
| **Carvalho, Lodi & Marcotte**, "A polynomial algorithm for a continuous bilevel knapsack problem", *Oper. Res. Letters* 46(2):185–188, 2018; **Fischer & Woeginger**, "A faster algorithm for the continuous bilevel knapsack problem", *ORL* 48(6):784–786, 2020 | The leader is *continuous* (partial interdiction x_i ∈ [0,1]) with a knapsack budget, and the follower is a continuous knapsack. O(n²) by guessing the follower's critical item; O(n log n) in the 2020 paper. | **●** Only "a fractional-knapsack follower is easy" carries over. The leader type, the grouping and the budget all differ, so their algorithms do not transfer. The review's "closest mathematics" label is wrong. | Metadata and abstracts; full text not reachable |
| **Fischetti, Ljubić, Monaci & Sinnl**, "Interdiction games and monotonicity, with application to knapsack problems", *IJOC* 31(2):390–410, 2019 | Branch-and-cut for interdiction games with a monotone follower. | **●** A general solver for harder versions, such as the integer follower or knapsack budget in §8b. It has no polynomial result. | Metadata |
| **Hien, Sim & Xu**, "Mitigating interdiction risk with fortification", *Oper. Res.* 68(2):348–362, 2020; **Leitner, Ljubić, Monaci, Sinnl & Tanınmış**, "An exact method for binary fortification games", *EJOR* 307(3), 2023; **Brown, Carlyle, Salmerón & Wood**, *Interfaces* 36(6), 2006 | Defender–attacker–defender (fortification) models: three levels, generally solved by cut generation. | **●●** for Architect. TailDrop's inverse design is a deterministic special case that collapses to an LP, because the attacker's best response at each breakpoint is a sort. | Metadata and abstracts |
| **Smith & Song**, "A survey of network interdiction models and algorithms", *EJOR* 283(3):797–811, 2020; **Wood**, "Deterministic network interdiction", *Math. Comput. Modelling* 17(2), 1993 | Survey; max-flow interdiction is strongly NP-hard, including "k most vital links". | **●** Context. The minimum-k form (min k with R_k < q) is a *blocker* problem (Zenklusen et al., *Discrete Math.* 309(13), 2009), trivial here because R_k is monotone in k. | Metadata |
| **Gushchin & Borzykh**, "Integrated quantile functions: properties and applications", *Modern Stochastics: Theory and Applications* 4(4):285–314, 2017, doi:10.15559/17-VMSTA88 | Integrated quantile functions and their Fenchel duality with the "stop-loss" transform ∫(p − z)₊ dμ. | **●●** for the envelope. T_i(z) is controller i's stop-loss transform; V_k(q) = min_z [qz + H_k(z)] is a conjugate of the sum of the n − k smallest stop-loss transforms. The pieces are classical. The envelope's contribution is organising them into one order-statistic table that answers every q and τ. | Paper metadata and abstract |

**What transfers and what does not.**
- **Grouping is free while the follower has one coupling constraint.** For a fixed dual price, a controller's weight T_i(z) is just a sum over its bins. That is why the problem stays polynomial (inference, consistent with every paper above).
- **Hardness appears with a second coupling constraint.** Ketkov & Prokopyev prove strong NP-hardness when the number of follower constraints is unbounded. In TailDrop's setting that is the *joint portfolio* problem (§8c).
- **Hardness also appears when the adversary has a knapsack budget instead of a count.** This is the minimum-withdrawn-capital variant, already shipped as `capital.ts` with an exact Pareto DP. It is a min-cost covering knapsack at each breakpoint, weakly NP-hard and pseudo-polynomial. It matches the knapsack-budget case of Caprara et al.'s relaxation. No paper stating this exact complexity was found (inference).
- **Authority-aware removal is harder.** Removing a position whenever *any* of its authorities is removed turns the top-k step into a coverage problem (§8a).

## 2. Prior art: DeFi, finance and analytics

| Item | What it does (from the source) | Closeness | Verified how |
|---|---|---|---|
| **SILS**: RajabiNekoo, Rasoul, Farhadi & Zamanifar, "SILS: Strategic Influence on Liquidity Stability and Whale Detection in Concentrated-Liquidity DEXs", arXiv 2507.19411 (Jul 2025) | Counterfactual removal of *one* LP at a time among the top LPs of Uniswap v3 USDC/WETH 0.05 % (Ethereum, May 2021 – Oct 2024). It measures the relative rise in mean price impact over synthetic in-tick swaps (LSIS). | **●●** Closest academic work. It has no coalitions, no worst case, no specific trade or tolerance, and no certificate. Exit Quorum's k = 1 column is a sale-specific, exact version of its question. | Abstract and HTML read (parts summarised) |
| **Lorgat**, "Central Counterparty Risk in Automated Markets" (Sept 2026, research page; author discloses a commercial interest; not peer-reviewed) | Prop. 3.23: displayed depth after a coalition of m LPs, each withdrawing at most a share g, satisfies D⁺ ≥ (1 − g·m·ω_max)₊·D. | **●●** A coalition bound, but loose (m·ω_max) and aggregate. It does not find a minimum set and is not tied to a trade. | Page read in part (~140k of ~400k characters) |
| **Liu, Jiang, Huang, Fan, Ren & Cai**, "Structure Over Scale: Diagnosing Liquidity Fragility in Concentrated-Liquidity AMMs", WWW '26, doi:10.1145/3774904.3792867 | A 4-page correlational study of PancakeSwap V3 on BNB Chain. Concentration is the top-1 LP's share of active liquidity; 16,480 positions; "4,454" is pool-days in the abstract and pools in the body. Effective buffer means liquidity 5–30 % from price that is at least 20 % of active TVL: 35 pools (0.8 %), none crashed. A crash is a drop of more than 30 % within 7 days. | **●●** Shares the premise (structure, not scale). It has no trade-specific quantity, no worst case and no certificate. | PDF text extracted and read |
| **Grigat & Caccioli**, "Reverse stress testing interbank networks", *Sci. Rep.* 7:15616, 2017; **Baes & Schaanning**, "Reverse stress testing: scenario design for macroprudential stress tests", *Math. Finance* 33(2):209–256, 2023 | Smallest or most plausible shock that produces a given loss. | **●●** The finance template for "fewest LPs that cause failure". TailDrop already cites both. | Metadata, DOIs |
| **Weber, Manziuk & Baldacci**, "Liquidity stress testing using optimal portfolio liquidation", arXiv 2102.02877 (2021) | Optimal OTC liquidation for fund stress tests. Liquidity supply is fixed, with no adversary. | **●** A different question. | Abstract |
| **Angeris, Evans, Chitra & Boyd**, "Optimal routing for constant function market makers", EC '22, pp. 115–128, doi:10.1145/3490486.3538336 (arXiv 2204.05238) | Routing as convex optimisation, with a dual certificate. | **●** The same duality culture. No LP removal. | Metadata |
| **Fan, Marmolejo-Cossío, Altschuler, Sun, Wang & Parkes**, "Differential liquidity provision in Uniswap v3 and implications for contract design", arXiv 2204.00464 | LP strategy and contract design. | **●** Context only. Venue unconfirmed. | Abstract |
| **Loesch & Richardson**, "Marginal Price Optimization", arXiv 2502.08258 (2025) | A fast AMM routing and arbitrage solver. | **●** Not a risk metric; low relevance. | Abstract |
| **SolRugDetector** (v2 title "From Hype to Collapse: Investigating Rug Pull Scams on Solana"), Chen et al., arXiv 2603.24625 | 117 confirmed rugs, three patterns including liquidity withdrawal; 100,063 tokens on Orca, Raydium and Meteora scanned, 76,469 flagged. | **●** After-the-fact classification, not a pre-trade worst case. | Abstract |
| **Slippage-at-Risk**, Sepper, arXiv 2603.09164 (Mar 2026) | Order-book slippage quantiles on Hyperliquid, with a penalty when few market makers dominate quoting. | **●** Concentration penalty only; no worst case over subsets. | Abstract |
| **Forvis Mazars** (8 Jan 2026), Uniswap v3 WETH/USDC study; **OECD** WP 49 (Nassr, Kostika & Melachrinos, 2024); **Heimbach, Schertenleib & Wattenhofer**, AFT '22 | Descriptive LP concentration: the top 3 LPs hold over 98 % of minted liquidity (Forvis Mazars); the top holder holds 90–100 % in about half of the Uniswap v2 pools studied (OECD). | **●** Motivation. | Pages and abstracts |
| **Nakamoto coefficient**: Srinivasan & Lee, "Quantifying Decentralization" (blog, 2017); Kwon et al., AFT '19 (arXiv 1905.05158) | The fewest entities that together control more than a threshold. | **●●●** conceptually. Exit Quorum *is* a Nakamoto coefficient in the in-band case and the minimum of a price-weighted family in general (§3). | Metadata |
| **QuickInsights** (Ding et al., SIGMOD '19, doi:10.1145/3299869.3314037); **DataShot** (Wang et al., IEEE TVCG 26(1), 2020, doi:10.1109/TVCG.2019.2934398) | Automatic insight mining and fact sheets. | **●●** for Discoveries and TailFacts as a *format*. What differs is that each discovery carries a certificate and a counterfactual. | Metadata |
| **"Hidden Centralization in DeFi" (Norman 2025)** | Not found after several searches. | Unknown | Ask the reviewer for a link |

## 3. The Nakamoto reduction

Let N(w, θ) be the fewest entities, taken largest first, whose weights sum to more than θ (∞ if there are none). Write A_i = Σ_j a_ij for controller i's total capacity, F = Σ_j f_j, B_i for i's capacity priced at or above τ, and F_in for the fixed capacity at or above τ.

**(a) Every bin at or above τ, including one price p ≥ τ: Q = N(A, F + ΣA − q).**
- *Proof.* No price lies below τ, so the dual breakpoint set is Λ = {0}, where every weight is 1. Then R_k = F + (sum of the n − k smallest A_i). So R_k < q exactly when the k largest A_i sum to more than F + ΣA − q.
- Equivalently, the whole book is sellable within the tolerance and the adversary simply removes the largest holders.
- In the single-price case this is the Nakamoto coefficient with threshold share (F + ΣA − q)/ΣA.

**(b) One price p < τ: Q = 0.** Nothing can be sold at an average of at least τ.

**(c) In general: N(B, F_in + ΣB − q) ≤ Q ≤ N(A, F + ΣA − q).**
- *Proof.* For any S, E(S) is at least the in-band capacity that survives, because bins priced at or above τ can always be sold, and at most the total capacity that survives. Take the minimum over |S| ≤ k on both sides.
- The lower bound is in-band concentration and the upper bound is the plain largest-holders count, so the exact quorum always sits between two concentration counts.

**(d) Exactly: Q = min over z ∈ {−∞} ∪ {p_j < τ} of N(T(z), T_f(z) + ΣT(z) − q(τ − z)).**
- Here T_i(z) = Σ_j a_ij (p_j − z)₊. At z = −∞ the weights are A_i and the threshold is F + ΣA − q.
- *Proof.* R_k < q iff C_k < q or there is a z < τ on the grid with H_k(z) < q(τ − z) (the envelope formula). H_k(z) < q(τ − z) says the k largest T_i(z) sum to more than T_f(z) + ΣT(z) − q(τ − z). Taking the smallest such k over z gives Q.
- So Exit Quorum is a Nakamoto coefficient whose weights are "value above z" rather than holdings, minimised over z.

**Tests** (`tests/nakamoto.test.ts`, against `dualCurve`):
- (a) passes on 500 single-price and 500 multi-price all-in-band random markets.
- (b) passes on 100 markets.
- (c) and (d) pass on 2,000 random markets. The in-band bound is tight in 1,134 of them and the total-capacity bound in 1,119.
- On the four captured pools, both sides, ε ∈ {1, 2, 5, 10 %} and seven sale sizes (210 cases): the bracket always holds. The in-band count equals Q in 85 cases and the total count in 111, at least one equals Q in 114, and the two bounds coincide in 82 (39 %).

**What this means for the pitch.** The answer to "isn't this just the Nakamoto coefficient?" is:
- yes, when the whole book sits inside the tolerance;
- otherwise it is pinned between two Nakamoto counts, and on the captured pools those counts disagree 61 % of the time;
- the exact engine is what decides between them, and it says which wallets.

## 4. Strong baseline: what exactness adds and what it does not

The panel study (`reports/panel-study.md`) is the evidence. At $2,000 within 5 %, over 31 cycles with full curves, greedy removal matched the exact Q in 99.8 % of 3,585 snapshots. Every difference was an overstatement, in 38 snapshots across all cells. On the Dec 2 audit cohort it matched in 97.1 % of cases. The earlier outside audit found that in-band capacity and single-wallet depth loss recover Q on all four recorded pools.

**Exactness adds:**
1. **A guarantee, and the right direction of error.** Greedy picks one feasible coalition, so its depth is ≥ R_k and its Q is ≥ the exact Q. When it is wrong, it says a sale is safer than it is.
2. **A lower bound that greedy cannot produce.** The certificate proves R_{Q−1} ≥ q: no set of Q − 1 wallets breaks the sale. Greedy can only exhibit a coalition that does break it, which is an upper bound on Q.
3. **One envelope for every sale size and tolerance.** Greedy's removal order depends on τ, so it must be rerun for each one.
4. **Worst-case proceeds V_k(q)** and their witnesses.
5. **The inverse design.** Architect is an LP over the same dual; a heuristic gives nothing to build it on.
6. **The bracket in §3**, which says when a concentration count is enough and when it is not.

**Exactness does not add:**
- A different headline number in most pools. It does not on this panel.
- Model accuracy. It is exact for a static snapshot with independent bins. Re-entry, arbitrage and refills are not modelled.
- Identity. Addresses are not entities. One holder splitting across wallets raises Q, and the engine is exact over the wrong partition when that happens (§8a).
- Probability. Q says how many exits *can* break the sale, not how likely they are.

**Suggested wording:** "On our panel greedy finds the same quorum in 99.6 % of snapshots. Exactness turns its answer into a proof: it gives the lower bound greedy cannot give, every sale size and tolerance at once, worst-case proceeds and the inverse design. Where greedy is wrong, it is wrong in the reassuring direction."

## 5. Competitors

✓ documented; ~ partial or approximate; — not found in the public sources checked, which does not prove the feature is absent. Sources are listed in §5.1, all accessed 2026-12-04.

Capabilities:
- **A** — depth within a slippage band
- **B** — liquidity attributed to LP wallets
- **C** — worst-case depth after the worst k LP wallets withdraw
- **D** — minimum breaking coalition with witness wallets
- **E** — correctness certificate
- **F** — inverse design (minimum locked liquidity)
- **G** — LP lock schedules
- **H** — history
- **I** — Meteora DLMM coverage

| Product | A | B | C | D | E | F | G | H | I | Stress model |
|---|---|---|---|---|---|---|---|---|---|---|
| **TailDrop** | ✓ | ✓ per address | ✓ exact | ✓ | ✓ offline verifier | ✓ Architect LP | ✓ | ✓ collector panel | ✓ | exact worst case |
| Dune Spot Liquidity | ✓ ±5 %, 10 bp, post-fee [1] | ~ `provider` on events "when known"; books unattributed [1] | — [1] | — | — | — | — | — "real time only… no history table" [1] | ✓ with `fee_approximate` [1] | none |
| Aave Risk Engine (independent, GitHub + forum) | ✓ routed quotes within the bonus [2][3] | — [2] | ~ generic haircut or "depth evaporation" [3] | — | ~ pinned-block snapshots (reproducible, not a proof) [2] | ~ minimum liquidation bonus (different parameter) [2] | — | — single frozen snapshot [2] | — Ethereum, Linea [2] | haircut |
| CLOBr | ~ support/resistance depth bars [4] | ~ "Top Liquidity Providers" + per-position bins [5] | — [5] | — [5] | — | — | — | ~ 24 h sparklines [5] | ✓ [5] | none |
| MoonMath | ~ constant-product depth [6][7] | — [7] | — "a chosen share of liquidity disappears" [6] | — | — | — | ~ "Liquidity Lock & LP Evidence" [6] | — | — no concentrated liquidity [7] | uniform share |
| BlockSight | — | ~ wallet scoring [8] | — | — | — | — | — | — | — (EVM-first) [8] | predictive (exit likelihood) |
| Trench Autopsy | — [9] | — | — | — | ~ preregistered hashes [9] | — | — | ✓ 24 h/7 d re-checks [9] | — | none |
| Jupiter ILM | — launch-curve design [10] | — | — | — | — | ~ designs launch distribution [10] | — | — | ✓ launch pools [10] | none |
| Metscan / TokenLab RWA simulator | not found | | | | | | | | | |
| Meteora app / LP portfolio | — | ~ own wallet only [11] | — | — | — | — | ✓ `lock_release_point` per position [12] | ✓ own positions [11] | ✓ | none |
| GeckoTerminal / RugCheck / DexScreener / Birdeye | — | ~ RugCheck `lpProviders` (shape unknown) [13] | — | — | — | — | ~ single "LP locked %" [13][14] | ✓ prices | ✓ pools listed | none |
| Bitquery | — [15] | ~ signed reserve changes; positions not covered [15] | — | — | — | — | — | ~ trades since mid-2024; pools ~12 h [15] | ✓ data [15] | none |
| Kaiko (now incl. Amberdata) | ✓ ±0.1–20 % UniV3 [16] | ~ Amberdata provider-position endpoints (snippet) [17] | — | — | — | — | — | ✓ [16] | — | none |
| Chaos Labs | ~ price-impact supply caps [18] | — | — qualitative only [18] | — | — | ~ caps ≈ 2× liquidity (heuristic) [18] | — | ~ | — | proprietary sims |
| Gauntlet / Block Analitica / Risk DAO / LlamaRisk | ~ slippage sims, aggregator quotes [19] | ~ LlamaRisk lists LP shares by hand [20] | — | — | — | — | — | — | — | none for LPs |
| Blockworks Research / Empirica | ~ dashboards and token reports [19] | — | — | — | — | — | — | ~ | ~ Solana volume | none |
| SepperLabs (Slippage-at-Risk paper) | ✓ order books [21] | ~ maker concentration [21] | ~ concentration penalty [21] | — | — | — | — | ✓ | — perps | statistical |
| TailScout / TailBack (Long Tail peers, zynthlabsio) | — (TailBack assumes a flat 50 bp) [22][23] | — | — | — | ~ devnet hash anchoring (timestamp) [22][23] | — | — | ✓ | — | none |
| SILS (paper) | ✓ in-tick price impact | ✓ per LP | ~ one LP at a time | — | — | — | — | ✓ 2021–24 | — | single-LP counterfactual |

Not researched, and therefore not marked: Solsniffer, DEXTools, Cielo, Vybe, Defined.fi, Solscan, Revert Finance.

### 5.1 Sources (accessed 2026-12-04)

[1] docs.dune.com/market-data-feeds/liquidity and /overview ·
[2] github.com/BianchiGiacomo/aave-risk-engine (README: "$256.52m largest sale versus $2.73m instantly clearable within the 6% bonus: FAIL") ·
[3] governance.aave.com/t/independent-liquidation-capacity-stress-tests-for-aave/25503 (19 Aug 2026) ·
[4] clobr.io/docs/learn/dlmm/how-to-read-liquidity-charts ·
[5] clobr.io/docs/clobr/dlmm-detail ·
[6] moonmath.info ·
[7] moonmath.info/about ·
[8] blocksight-prod.pages.dev (the datasheet is behind a login) ·
[9] trenchautopsy.xyz ·
[10] ilm.jup.ag ·
[11] bex.co/blog/2026/04/19/meteora-lp-portfolio-analytics-dlmm-defi-bloomberg-terminal ·
[12] docs.meteora.ag/core-products/dlmm/dynamic-positions ·
[13] RugCheck report fields via third-party integration docs (no official docs found) ·
[14] docs.coingecko.com (pool `locked_liquidity_percentage`) ·
[15] docs.bitquery.io/docs/blockchain/Solana/Meteora-DLMM-API ·
[16] Kaiko research and methodology pages (the estimator doc page now returns 404) ·
[17] kaiko.com/news/kaiko-acquires-amberdata… and docs.amberdata.io (snippets) ·
[18] Chaos Labs replies on governance.aave.com (USDe, stAVAX) ·
[19] Gauntlet methodology (2022), blockanalitica.com, Risk DAO Medium, blockworks.com/analytics ·
[20] governance.aave.com/t/arfc-onboard-lisusd-to-aave-v3-bnb-instance/21571/2 ·
[21] arxiv.org/abs/2603.09164 ·
[22] github.com/zynthlabsio/tailscout ·
[23] github.com/zynthlabsio/tailback

The Dune, CLOBr, MoonMath and Aave rows were fetched twice, by independent passes, and the key quotes match.

## 6. What TailDrop can and cannot claim

**Can claim** (with the evidence above):
- It is the first tool found that, for a *specific sale* and tolerance on a Meteora DLMM pool, computes the minimum number of LP wallets whose withdrawal makes the sale fail. The computation is exact over all wallet sets, the witness wallets are named, and the result comes with an offline-checkable certificate.
- It gives worst-case proceeds after any k exits, for any sale size, from one precomputation (the robust execution envelope).
- It solves the inverse problem: the minimum protected or locked inventory, and where to place it, so the sale survives k exits, as an LP. No product was found that does this, and the closest literature (fortification games) treats harder general versions.
- It shows that the common "remove the largest LPs" stress test overstates the quorum in about a third of pools at $2,000 within 5 % on its panel.
- It frames the result as a sale-specific Nakamoto coefficient: exact in the in-band case and bracketed by two concentration counts in general.

**Cannot claim:**
- New mathematics. Avoid "novel algorithm" and "first exact method". The dual-breakpoint, top-k argument is Bertsimas & Sim (2003) and is used in interdiction by Caprara et al. (2016) and Ketkov & Prokopyev (2026).
- That exactness usually changes the answer. Greedy agrees about 99.6 % of the time on the panel.
- That LP attribution or DLMM bin views are new. CLOBr documents both.
- That it is the first LP-withdrawal stress test. MoonMath (uniform share), SILS (single LP) and Lorgat (aggregate bound) exist.
- Any probability or prediction of withdrawal, or any identity of entities behind addresses.
- "Verifiable" in a blockchain sense. The certificate is a re-derivation anyone can run, not an on-chain proof. It *is* stronger than the peers' hash anchoring, which proves only time.

## 7. Continuous concentrated liquidity (Orca, Raydium)

Full write-up: `CONTINUOUS-ENVELOPE.md`. In short:
- The review's maths holds: the problem is piecewise quadratic in √z, with ranking regions and closed-form minimisers.
- An independent implementation matches brute force on every comparison: 4,538 for proceeds, 4,538 for depth and 1,923 witnesses.
- The counterexample is exact: 1/3 against 0.375. The same single position also breaks endpoints-only *depth*, by 30 % at τ = 0.7.
- The scaling is fine for long-tail pools: 200 controllers in under a second unoptimised.
- **The practical route is a conservative discretisation through the existing engine.** It brackets the exact value in every test (1,923 of 1,923 for proceeds, 4,538 of 4,538 for depth), with a gap set by the sub-bin width.

What CLMM support needs beyond the maths, verified from Orca and Raydium source:
- Fees are charged on the input, in hundredths of a basis point. Orca adaptive-fee pools and Raydium pools that charge the fee on the output need per-step handling.
- Positions are NFTs with no owner field. The controller is the NFT holder, and on Orca an SPL delegate can also act.
- Locked or burned positions (Orca `lock_position`, Raydium Burn & Earn) count as fixed liquidity.
- Large pools have about 10⁴ positions.

## 8. Scoped extensions (no implementation)

### 8a. Authority-aware quorum

What the Meteora DLMM program exposes (IDL v0.12.0 in `MeteoraAg/dlmm-sdk`; the program source is closed since March 2025, so handler details come from the last public source):

- **`PositionV2` authority fields:** `owner`, `operator`, `fee_owner`, `lock_release_point` (a slot or timestamp, depending on the pool's activation type), and `permissionless_operation_bits`, whose only defined bit lets anyone claim fees. There is no `lock_release_slot` and no PositionV3.
- **Owner or operator** can add or remove liquidity, claim rewards and close the position. According to the SDK and a trait named `validate_outflow_to_ata_of_position_owner`, an operator's withdrawals go only to the owner's token account.
- **Owner only:** changing the operator, setting the permissionless bits, resizing, and `rebalance_liquidity`, which can also withdraw.
- **Fee claims** can be made by the owner or operator, and also by `fee_owner` when it is set (launch positions).
- **Ownership cannot be transferred.** No instruction changes `owner`.
- **Lock:** removal is blocked while `current_point < lock_release_point`. Fee claims are not blocked, according to the docs.
- **Beyond the position's own keys,** the only non-owner path to principal is the program upgrade authority.

**Implication.** Two different questions matter: who can *pull* liquidity out of the pool, and who *receives* it. For Exit Quorum, pulling is what matters, and an operator can pull. TailDrop's partitions treat this as follows:

- **`address`** (the default, one controller per owner). It ignores operators. If one operator key manages positions for several owners, the quorum is **overstated**: removing that single key removes all of those positions.
- **`linked`** (union-find over owner, operator and fee_owner, `src/model/build.ts`). This is **conservative**. It merges every key in a connected component, including fee owners, who cannot pull principal, so it can understate Q but never overstates it.
- **Exact authority-aware model.** A position disappears if *any* key with withdraw rights over it is removed. At a fixed dual price the adversary then picks k keys to maximise the total T(z) of the positions they cover. That is maximum coverage, or, since a position has at most two pulling keys, partial vertex cover on a graph whose nodes are keys and whose edges are positions. This is NP-hard in general, even on bipartite graphs (from memory; to verify before citing).

So the exact authority-aware quorum loses polynomiality. It can still be bracketed:
- below by `linked`, which is exact when each component has one key that controls all of it, such as one operator over many owners;
- above by any explicit coalition;
- with a small MIP where the gap matters.

None of the four captured pools has a position with a distinct operator or fee owner. The panel has not been checked: `data/collector` was out of scope. **Recommended before Dec 15:** report the share of liquidity with a distinct operator on the pool page, and state the conservative `linked` quorum whenever that share is above zero.

### 8b. The (k, B) protection frontier

Let the adversary be limited both in count (k wallets) and in inventory: the wallets removed hold at most B of quote liquidity.
- At each dual price z the worst coalition maximises Σ T_i(z) subject to |S| ≤ k and Σ W_i ≤ B. That is a cardinality-constrained 0–1 knapsack, which is weakly NP-hard.
- Pseudo-polynomial dynamic programming over (count, weight), or a Pareto front like the one `capital.ts` already uses, solves it per breakpoint.
- The minima still exchange, so the result stays exact.

**The frontier.** For each k, B*(k) is the least inventory among breakpoint-optimal k-coalitions that break the sale. B*(n) is today's minimum withdrawn capital, and the smallest k with B*(k) < ∞ is Q. One chart, "how many wallets, holding how much, can break this sale", would unify the two shipped measures. The defender's version (protect inventory against a (k, B) adversary) stays an LP only if the adversary's response per breakpoint is LP-representable. With a knapsack constraint it is not, so it needs cut generation (Leitner et al. 2023 style).

### 8c. Joint portfolio envelopes

A seller holds several tokens or sells through several pools, and one LP wallet appears in several of them.
- Selling q_t in pool t gives the worst joint proceeds min_S Σ_t P_t(S, q_t) = min over (z_1,…,z_T) [Σ_t q_t z_t + (sum of the n − k smallest Σ_t T_{i,t}(z_t))].
- The dual grid is the product of the per-pool grids, so the exact enumeration costs m^T.
- The structure is Ketkov & Prokopyev's case with T follower constraints. Their hardness result needs an unbounded number of constraints and per-item removal, so it does not settle grouped removal. The complexity for unbounded T is open here.
- **Cheap, safe bound:** Σ_t V_{k,t}(q_t), the per-pool worst cases added up, lets the adversary choose a different coalition in each pool, so it is a valid **lower** bound on joint proceeds. Any explicit coalition gives an upper bound.
- **Recommended:** ship the lower bound with a "the same wallets in several pools" note, and the exact m^T computation only for T ≤ 2 or 3.

## 9. Proposed originality statement (for audit-claims or the parent to apply)

**README, replacing the "What this project adds" sentence at the end of the prior-art paragraph:**

> The methods are known. Worst-case depth is cardinality-budgeted interdiction of a one-constraint linear program. For each dual price the worst k wallets are the k largest contributions, the argument of Bertsimas & Sim (2003, Thm 3), used in interdiction by Caprara et al. (2016) and Ketkov & Prokopyev (2026). Architect is a deterministic fortification problem that stays an LP. What TailDrop adds:
> - the sale-specific question: for this sale, how many wallets must leave;
> - the exact answer over every set of wallets, with named witnesses;
> - one precomputation that answers every sale size and tolerance, including worst-case proceeds;
> - certificates anyone can re-check offline;
> - the inverse design of protected liquidity, all on live Meteora DLMM state.
>
> In the special case where the whole book sits within the tolerance, Exit Quorum is the Nakamoto coefficient of the wallets' liquidity. In general it lies between two Nakamoto counts, one on in-band liquidity and one on total liquidity, and the exact engine decides between them.

**Submission (one paragraph):**

> TailDrop asks a question no tool we found answers: for this sale, on this Meteora DLMM pool, how many LP wallets would have to withdraw for it to fail? The answer is exact over every set of wallets, names them, and comes with a certificate anyone can re-check. Dashboards show depth, and some list the largest LPs. The usual stress test removes the largest LPs, and on our 191-pool panel it overstates the quorum for about a third of pools at $2,000 within 5 %. A greedy search usually finds the right quorum, but it cannot prove it, and when it errs it errs toward "safe". The mathematics is a known interdiction argument. Our contribution is applying it to wallet-level DLMM liquidity, answering every sale size from one precomputation, issuing certificates, and solving the inverse: how much locked liquidity, and where, would make the sale survive.

## 10. Corrections proposed for files owned by audit-claims

1. **`docs/METHOD.md` §5b, Liu et al.**
   - "On 4,454 pool-days" → "On PancakeSwap V3 on BNB Chain (16,480 positions; the paper gives 4,454 as pool-day observations in its abstract and as pools in its data section)".
   - "the largest LP's share of active liquidity and the presence of buffer liquidity 5–30 % from the price predict lower returns and crashes" reads the buffer finding backwards. Proposed: "a largest-LP share above 75 % is associated with lower 7-day returns and, per the abstract, 2.3× the crash probability; pools with an effective buffer (liquidity 5–30 % from the price making up at least 20 % of active TVL, 35 pools) had no crashes."
2. **`docs/METHOD.md` §5b and §2, and the README prior-art paragraph.**
   - Add Bertsimas & Sim 2003 (Thm 3) next to 2004 as the precise source of the top-k-per-dual-price step.
   - Add Caprara et al. 2016 and Ketkov & Prokopyev 2026 as interdiction precedents.
   - Add SILS (arXiv 2507.19411) as the closest DeFi work: one LP at a time.
3. **`docs/METHOD.md` §5, "What exactness adds over greedy".** Add that greedy's Q is never below the exact Q, so its errors are one-directional (reassuring). Add the Nakamoto bracket (§3) and its captured-pool numbers.
4. **Discoveries and TailFacts.** Optionally cite QuickInsights and DataShot as prior art for auto-generated fact sheets. What differs is the certificate and counterfactual attached to each fact.

## 11. Research roadmap

**Before Dec 15 (cheap, high value for judges):**
1. Apply §9 and §10 through audit-claims.
2. Show the Nakamoto bracket on the pool page and in Discoveries: "the largest-holders count says ≤ U, in-band concentration says ≥ L, the exact quorum is Q". The test already exists, and the computation is two sorts.
3. Measure the share of liquidity with a distinct DLMM operator across the panel (collector-side, by the session that owns it). If it is non-zero, show the `linked` quorum alongside.
4. Add one sentence and a link to `research/` to Method: "extends to continuous CLMMs; prototype verified against brute force".

**After Dec 15:**
1. CLMM support for Orca and Raydium through the conservative sub-bin discretisation and the existing engine (§7), with SDK quote cross-checks. Then the exact region algorithm for tight witnesses, with a kinetic sweep.
2. The authority-aware quorum: a MIP for small components, the `linked` lower bound everywhere.
3. The (k, B) frontier chart, unifying Q and minimum withdrawn capital.
4. Joint portfolio envelopes: the per-pool lower bound first, exact for T ≤ 3.
5. A short write-up of §3 (Exit Quorum as a price-weighted Nakamoto family) and of the envelope as order statistics of stop-loss transforms. Both are clean, checkable statements worth a workshop note. Frame them as an application, not new theory.
6. Re-run the panel study with the §3 bracket, to report how often a plain concentration count settles Q across 191 pools.
