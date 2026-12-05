# Fact-check of the external "independent reassessment"

Date: 2026-12-04. Repository state checked: `259b1af`, which is also `origin/main` on GitHub (`git rev-parse` after `git fetch`). The reassessment was written by an outside reviewer, not by this project. Its full text was not available for this check. Each claim below is taken as the main session relayed it.

What was checked:

1. whether the cited prior art and competitor tools exist and say what is claimed;
2. the Architect "two-bin" reduction, against the code and the panel reinforcement study;
3. the greedy-vs-exact agreement numbers;
4. the Exit Budget wallet-splitting counterexample;
5. the identity-free bound on the economic quorum;
6. which statements about TailDrop's code are wrong or out of date.

Collector outcome data (`data/collector*/`, `reports/collector*`) was not read. The T1 study is pre-registered. The reinforcement check used `reports/reinforcement-study.json` and the cached chain snapshots in `data/study/2026-12-03-panel/snapshots.jsonl` (field `snapshot.feeOnInputSell*` and the transfer-fee fields only). Scratch scripts are outside the repository.

Verdicts: **VERIFIED**, **PARTLY**, **NOT SUPPORTED**, **COULD NOT CHECK**.

## 1. Prior art and competitors

| Claim | Verdict | Evidence |
|---|---|---|
| Bertsimas & Sim, "The Price of Robustness" (2004): budgeted uncertainty | VERIFIED | *Operations Research* 52(1):35–53, 2004, DOI 10.1287/opre.1030.0065 (INFORMS / RePEc listings, MIT PDF found by search). In the paper, a budget Γ limits how many coefficients may deviate, and the robust counterpart stays a linear program. This is directly relevant. For fixed λ, TailDrop's step "remove the k largest owner contributions" is the Bertsimas–Sim protection function with an integer budget Γ = k. Architect is a covering LP that must hold under a cardinality-budgeted uncertainty set. |
| Gushchin & Borzykh, "Integrated quantile functions" (vmsta.org) | VERIFIED (existence and content) | A. A. Gushchin and D. A. Borzykh, "Integrated quantile functions: properties and applications", *Modern Stochastics: Theory and Applications* 4(4):285–314, 2017, DOI 10.15559/17-VMSTA88 (vmsta.org article 99; arXiv 1801.00977). It defines integrated distribution and quantile functions as Fenchel conjugates of each other. The link to TailDrop is an interpretation: cumulative proceeds as a function of quantity is an integrated quantile of the bin price distribution, and the λ-dual is a conjugate formula. The paper does not discuss AMMs or liquidity. |
| Reverse stress testing: interbank networks | VERIFIED | Grigat & Caccioli, "Reverse stress testing interbank networks", *Scientific Reports* 2017 (arXiv 1702.08744). It finds the smallest exogenous shocks that cause a given systemic loss in a network of 44 European banks. |
| Reverse stress testing: macroprudential scenario design | VERIFIED (listing only) | Baes & Schaanning, "Reverse stress testing: Scenario design for macroprudential stress tests", *Mathematical Finance* 33(2):209–256, 2023 (RePEc/IDEAS listing). It is an algorithmic worst-case scenario search including fire-sale liquidation losses, applied to EBA 2016 data. The full text was not read. |
| "Structure Over Scale" (2026, faculty.washington.edu): LP ownership, spatial positioning and buffers for structural risk; PancakeSwap V3; excludes pools < 14 days | VERIFIED | The PDF was fetched and its text extracted. It is Liu, Jiang, Huang, Fan, Ren, Cai, "Structure Over Scale: Diagnosing Liquidity Fragility in Concentrated-Liquidity AMMs", WWW '26 (ACM Web Conference 2026), DOI 10.1145/3774904.3792867. The data is 4,454 pool-day observations from PancakeSwap V3 on BNB Chain. It uses three indicators: largest-LP share of active liquidity, spatial distribution of liquidity across ticks, and "effective buffer" liquidity 5–30 % from price. §3.1(3) excludes "Pools with less than 14 days of observed activity". The method is statistical association with returns and crashes. It has no worst-case coalition, no optimization, and no Solana or Meteora. The README already cites it as Liu et al. 2026. |
| "Differential Liquidity Provision in Uniswap v3 and Implications for Contract Design", arXiv 2204.00464 | VERIFIED (existence and topic) | Fan, Marmolejo-Cossío, Altschuler, Sun, Wang, Parkes. v1 April 2022, v2 August 2022, cs.GT. One LP's optimal allocation is a convex stochastic program given price beliefs, and the paper discusses how v3 should partition price space. It covers no worst-case withdrawals or ownership concentration (abstract only). It relates to Architect's "where to place liquidity", with a different objective. |
| MITRE 2025, "Hidden Centralization in Decentralized Finance" | PARTLY | Search results show a preprint dated September 2025, "Hidden Centralization in Decentralized Finance: Network Modeling of Liquidity Dynamics in DeFi". The listing is a ResearchGate profile, which returned 403. Its co-authors include MITRE staff, and one is listed at Stanford. Press reports a MITRE presentation on hidden DeFi centralization to the SEC crypto task force (Feb 2025). The full text was not found. `docs/SUBMISSION.md` names it "Norman … (MITRE / UT Austin, 2025)". The UT Austin affiliation was not confirmed. |
| angeris/cfmm-routing-code `liquidation.py` | VERIFIED (as code; not related to withdrawals) | `master/liquidation.py` was fetched. It is a cvxpy program that sells a basket into token 4 across five CFMMs (weighted geometric mean, two Uniswap-v2-style pools, constant sum). Reserves are fixed, and it has no adversary and no LP withdrawals. The repo accompanies "Optimal Routing for Constant Function Market Makers" (Angeris et al.). This is prior art for best-execution routing, not for worst-case withdrawal. |
| moonmath.info/methods/liquidity-stress | VERIFIED: no coalition or count | It reconstructs one constant-product pool from reported liquidity, removes a chosen share proportionally, and compares proceeds of the same sale. It does not select LPs and has no worst case, no minimum count and no certificate. |
| clobr.io/docs/clobr/dlmm-detail | VERIFIED: no coalition or count | It shows descriptive DLMM pool statistics, a liquidity-by-bin chart, top LPs with position sizes, and a per-position bin view. It has no withdrawal stress. |
| metscan.io/docs | VERIFIED: no coalition or count | It covers TVL change windows, fee and volume ratios, estimated net liquidity flows, and threshold alerts, including a "withdrawals from a token's pools" alert rule. These are alerts, not a stress test. |
| docs.blocksight.dev/models/liquidity | COULD NOT CHECK | The URL redirects (308) to portal.blocksight.dev, whose page is rendered client-side. The fetch returned only the title, and search found nothing. |
| github.com/TrenchAutopsy/exit-liquidity-standard | VERIFIED: no coalition or count | It is a schema, sample data and SDK skeleton for Solana memecoin sell-side depth read from pool quote-vault reserves, with fate labels at 6 h to 7 d. `exitability(token, size)` is a roadmap item (M2), and it has no LP withdrawal model. It has 3 commits, and its figures are dated "as of 2026-08-03". |
| ilm.jup.ag/design | VERIFIED: no coalition or count | It is a launch-curve design tool that places single-sided liquidity into Meteora DLMM bins (curvature, initial and max price, supply share, bin step). It has no stress test and no optimizer is described. |
| LiteSVM | VERIFIED (what it is) | It is an in-process Solana VM test library in Rust, with an npm package (solana.com/docs/tools/litesvm; github.com/LiteSVM/litesvm). It is not an analytics tool. It could execute DLMM swaps locally, which is a possible step toward the "protocol certified" level TailDrop does not claim. |
| None of the competitors computes a worst-case coalition, minimum-withdrawal count or certificate | VERIFIED for the six docs read; blocksight unchecked | See the rows above. The closest is moonmath's proportional liquidity-removal stress. |

## 2. Architect two-bin reduction

| Claim | Verdict | Evidence |
|---|---|---|
| Candidate bins are restricted to p ≥ τ | VERIFIED (default) | `src/architect.ts:19-26`: `candidateBins` stops at the first bin with `netPrice < tau * floor * (1 − 1e-12)`, and the default is `floor = 1`. `designReinforcement` (`:29-30`) uses the default. A lower floor is possible through the function argument. |
| g_j = p_j in our code | PARTLY | `src/model/build.ts:366` sets `quotePerCapacity = (feeOnInput ? g(1−f) : g)·(1 − rIn)` and `netPrice = g(1−f)(1−rIn)(1−rOut)`. Three cases follow. (a) Fee on input and no Token-2022 fee on the quote token: g_j = p_j exactly. (b) Fee on input with a quote transfer fee: g_j = p_j/(1 − rOut), a constant multiple. (c) Fee on output (`collectFeeMode = 1`, selling X; SDK `getFeeMode`): g_j = p_j/((1 − f_j)(1 − rOut)). In case (c) the ratio varies by bin, because the variable fee f_j depends on the bin. In the cached panel snapshots (191 pools), `feeOnInputSellX` is false for 19 pools and `feeOnInputSellY` is true for all. 12 pools have a Token-2022 fee on token X and none on token Y. |
| With p ≥ τ and g_j = p_j, an optimal reinforcement uses at most two candidate prices | VERIFIED, and it holds more generally | Re-derivation follows below the table. |
| How many bins optimal answers use, and how often one bin is optimal | VERIFIED from study output | `reports/reinforcement-study.json` (189 pools × 3 sizes × 3 ε × k = 1…3): 2,685 optimal answers. 2,427 use one bin (90.4 %), 258 use two, and none uses more. At $2,000 / 5 % / k = 1, one bin is optimal in 86 of 94. The cheapest standalone single bin is within 1 % of the optimum in every one of the 2,685 cases (max +0.94 %). In the recorded BTC/SOL example (`examples/btc-sol/architect.json`), the single bin is bin −480, the active bin and the first candidate. Its "0.8 % below spot" is the pool fee, so it is the top of the band, not an interior bin. |
| Re-run on synthetic markets | VERIFIED | 3,000 random markets through the repo's own `reinforce()`: 2,734 optimal answers, at most 2 bins (2,538 one, 196 two). Replacing each answer by the top and bottom candidate bins with the same B and M gave the same cost (max relative gap 1.5 × 10⁻¹⁶) and stayed feasible when R_k was recomputed on the augmented market, in 2,734 of 2,734 cases. With g_j not proportional to p_j (random per-bin factor up to 2 %), the answers still used at most 2 bins (2,585 one, 149 two). |

**Re-derivation.** Every candidate has p_j ≥ τ, so w_j(λ) = 1 + λ(p_j − τ) > 0 for every λ, and the max(0, ·) never clips. Each constraint then reads Σ_j w_j(λ) b_j = B + λM ≥ d(λ), with B = Σ b_j and M = Σ (p_j − τ) b_j. Feasibility therefore depends on b only through the pair (B, M).

Take an optimum b* and fix its (B*, M*). The problem min g·b subject to Σ b_j = B*, Σ (p_j − τ) b_j = M*, b ≥ 0 has two equality rows. A basic optimal solution of it has at most two nonzero entries, is feasible for the original program, and costs no more than b*. So at most two bins are needed for any g ≥ 0, and g_j = p_j is not required.

What g_j = p_j adds is that the cost itself becomes τB + M. Any allocation can then be replaced, at equal cost, by one in the highest and the lowest candidate bins. The reinforcement is effectively a 2-variable LP.

The generic LP fact, that a basic optimal solution has at most as many nonzeros as active constraints (tens here), gives a weaker bound than two.

Positive λ values in Λ' are 1/(τ − p) ≥ 1/τ. Along such a constraint the cost τB + M falls as M rises, so the optimum is either all in the top bin (the frequent case on the panel) or a mix fixed by the λ = 0 row and one λ > 0 row.

## 3. Greedy vs exact

| Claim | Verdict | Evidence |
|---|---|---|
| 116/117 | VERIFIED at `259b1af`; superseded on Dec 5 (the report was regenerated: 116/116 in the 20:30 UTC Dec 4 cycle, 38 differing snapshots over 31 cycles; METHOD §5) | `docs/METHOD.md:208`, `README.md:97`, `docs/AUDIT.md:90`. This is the 18:30 UTC Dec 3 cycle at $2,000 within 5 %. The same cycle gives 950 of 952 pool × size × tolerance cases. Over the 7 cycles with full curves, greedy matches in ≥ 99.5 % of snapshots in every cell, and in the 9 snapshots that differ it overstates Q. |
| 120/120 | VERIFIED as a past number; out of date | Commit `c82cec9` ("greedy matches exact in all 972 cases") reported the 16:00 UTC cycle with 120 pools. `docs/METHOD.md:208` keeps it only as "held for that cycle, not for later ones". `docs/JUDGE_PREP.md:331-333` records the reconciliation. Quoting it next to 116/117 as current would be wrong. |
| Audit cohort | — | 462/476 (97.1 %) on the 40-pool cohort of Dec 2 (`docs/AUDIT.md:36`, X2). Greedy finds a weaker coalition than the exact one: its depth is up to 7.2 % above the exact worst case at k = 5, in 3/113 cases ("undershoots" in AUDIT means it misses part of the damage). |
| Repo's own statement "a counterexample exists, `tests/engine.test.ts`" for greedy | NOT SUPPORTED (repo defect) | `tests/engine.test.ts` has no greedy test, and `greedyCurve` is not called in any test. Its "E1" counterexample is about HHI and largest-LP, not greedy. Real-data cases where greedy differs do exist (1/117, 14/476). The citation is wrong (`docs/METHOD.md:208`, `docs/JUDGE_PREP.md:356`). |

## 4. Exit Budget wallet-splitting counterexample

The market has 100 capacity at $1.00 and 100 at $0.50. The sale is 60 at an average of at least $0.90 (τ = 0.9). Then E = c_A + min(c_B, c_A/4), and with no withdrawal E = 125.

- **Proportional withdrawal (one provider owns both bins).** E = 125(1 − θ) < 60 requires θ > 0.52, so the cost is 0.52 × $150 = **$78**.
- **Bin-selective withdrawal (bin A only).** 1.25 c_A < 60 requires c_A < 48, so more than 52 units must be withdrawn at $1, a cost of **$52**. Withdrawing from bin B never helps.
- A numeric grid search gives the same figures: θ = 0.520000 and $78.00 for proportional; $52.01 for selective (strict inequality).
- **TailDrop's own measure** (`capital`, full withdrawal per controller, METHOD §4b) gives $150 if the provider holds both bins in one wallet. With one wallet per bin it gives $100 (removing wallet A leaves E = 0; removing wallet B leaves E = 100). With a 52+ unit wallet in bin A it gives about $52.

**Verdict: VERIFIED.** The arithmetic is correct. The point stands: least liquidity removed depends on how an entity splits wallets, and on whether partial withdrawals are allowed.

Bin-selective exit does not even need extra wallets: the SDK's `removeLiquidity` takes `fromBinId`, `toBinId` and `bps` (`node_modules/@meteora-ag/dlmm/dist/index.d.ts:14046-14054`). METHOD §4b already says "partial withdrawals are not considered". It does not say that the figure changes with wallet structure.

## 5. Identity-free bound ⌈Q_a/s⌉ ≤ Q_econ ≤ Q_a

**Verdict: VERIFIED, under two stated conditions.**

Here Q_a is the address-level quorum and Q_econ the quorum when the unit is an economic entity owning at most s addresses. Removing capacity can only lower E(S).

- **Upper bound.** The entities that own a breaking address coalition of size Q_a number at most Q_a. Removing them removes a superset of those addresses, so Q_econ ≤ Q_a. This matches METHOD §3: coarsening can only lower R_k.
- **Lower bound.** A breaking entity coalition of size Q_econ is at most s·Q_econ addresses. So Q_a ≤ s·Q_econ, and Q_econ ≥ ⌈Q_a/s⌉.
- **Edge cases.** Q_a = 0 gives Q_econ = 0. Q_a = ∞ means removing every address leaves q of fixed capacity, so Q_econ = ∞.
- **Condition 1.** Entities are unions of addresses. If one address acts for many independent depositors (a vault or program PDA), entities are finer than addresses and the upper bound can fail. `docs/AUDIT.md` §3.2 already notes this.
- **Condition 2.** s must be known or assumed. Under unbounded Sybil splitting the lower bound becomes 1. So the bound is "identity-free" only in the sense that it needs s, not identities.

## 6. Statements about TailDrop's code that are wrong or out of date

| Statement | Status |
|---|---|
| The review read `quorum.ts` and `architect.ts` on GitHub `main` | `main` is `259b1af`, the latest commit. `src/engine/quorum.ts`, `src/engine/architect.ts` and `src/architect.ts` last changed in `9df8b99` (Dec 3). A review of `main` after that is current for these files. There are two `architect.ts` files: the LP is in `src/engine/architect.ts` (with `src/engine/lp.ts`), and candidate bins and the default τ floor are in `src/architect.ts`. A finding that names only one of them may miss the other. |
| g_j = p_j | Exact only for fee-on-input pools without a quote-token transfer fee. Otherwise it holds up to a constant factor, and it differs per bin on fee-on-output pools (19 of 191 panel pools when selling X). The two-bin conclusion does not depend on it (§2). |
| Candidates have p ≥ τ | Correct by default (`floor = 1`). The floor is a parameter. |
| Greedy agrees 120/120 | Out of date: an earlier cycle (`c82cec9`). The figure at `259b1af` was 116/117 (§3); since Dec 5 the report gives 116/116 for the 20:30 UTC Dec 4 cycle. |
| Anything else in the report about the code | Not checked: the full report text was not available. |

**Follow-up (Dec 4, main session).** The missing greedy test now exists (`tests/engine.test.ts`, "greedy has no guarantee"). Proposals 1, 3, 4, 5, 6, 7, 8 and 9 are applied in README.md, docs/METHOD.md, docs/SUBMISSION.md and docs/JUDGE_PREP.md; proposal 2 is applied with the Spearman range cited to `docs/AUDIT.md`. The worst-case proceeds query (the report's "Result B") is implemented in `src/engine/envelope.ts` and shown on the pool Overview.

## What this means for how TailDrop describes itself

The checks support TailDrop's computations. They do not support treating the method as new.

- **Prior art.** The core step, removing the top k contributions at fixed λ, is the Bertsimas–Sim budgeted-uncertainty protection function. "Start from the failure" is reverse stress testing, which has published network and macroprudential versions. Architect's LP has a two-dimensional structure that makes its answers (one or two bins) close to a closed form.
- **What is new.** The novelty is the application: exact on Meteora DLMM state, checked against the protocol's SDK, with offline certificates. No tool whose docs were read computes a worst-case coalition, a minimum withdrawal count or a certificate.

Proposed wording changes (not applied):

1. **README.md:161.**
   - Current: "Prior art: network interdiction (Wood 1993), optimal CFMM routing (Angeris et al. 2022), structural liquidity fragility in CLAMMs (Liu et al. 2026). No novelty claim beyond this application."
   - Proposed: "Prior art: for fixed λ, removing the k largest owner contributions is the budgeted-uncertainty protection function of robust optimization (Bertsimas & Sim 2004), and Architect is a covering LP under that cardinality budget; 'start from the failure' is reverse stress testing (Grigat & Caccioli 2017; Baes & Schaanning 2023); worst coalitions are network interdiction (Wood 1993); see also optimal CFMM routing (Angeris et al. 2022) and structural liquidity fragility in CLAMMs (Liu et al. 2026). The methods are standard; what this project adds is applying them exactly to Meteora DLMM state, checking them against the protocol's SDK, and issuing offline-verifiable certificates."

2. **README.md:13.**
   - Current: "TVL, LP concentration (HHI) and "remove the largest LPs" stress tests can't answer this: …"
   - Proposed: "TVL, LP concentration (HHI) and "remove the largest LPs" stress tests do not compute this. Across pools Q tracks HHI closely (Spearman 0.81–0.95 on the audit cohort), but two pools with identical liquidity curves, per-LP value and HHI can still have different exit quorums, because …"

3. **README.md:17.**
   - Current: "The engine computes worst-case executable depth for every withdrawal budget at once via an LP-duality reduction (no coalition enumeration)…"
   - Proposed: append ", a standard robust-optimization step (Bertsimas & Sim 2004)".

4. **README.md:158 (Limitations, controllers).** Append: "If each entity controls at most s addresses, the entity-level quorum lies between ⌈Q/s⌉ and Q; the upper end fails when one address (a vault or program PDA) acts for many independent depositors."

5. **docs/METHOD.md §4c, after the covering program (line 125).** Add: "Because every candidate bin has p_j ≥ τ, each constraint depends on the allocation only through B = Σ b_j and M = Σ (p_j − τ) b_j, so an optimal allocation never needs more than two bins, whatever the per-bin cost g_j. When g_j is proportional to p_j (fee charged on input), the highest and lowest candidate bins suffice at the same cost. On the panel study, 2,427 of 2,685 optimal answers use one bin and 258 use two (`reports/reinforcement-study.json`). The LP is kept because it also returns the dual certificate and handles fee-on-output pools, where g_j/p_j varies with the bin's variable fee."

6. **docs/METHOD.md §4c, line 114.**
   - Current: "This is reverse stress testing in the supervisory sense …, and a small instance of network fortification against an interdictor who removes k nodes."
   - Proposed: "This is reverse stress testing in the supervisory sense (Grigat & Caccioli 2017; Baes & Schaanning 2023), a robust covering LP under a cardinality-budgeted uncertainty set (Bertsimas & Sim 2004), and a small instance of network fortification against an interdictor who removes k nodes."

7. **docs/METHOD.md §5, line 208.**
   - Current: "greedy has no bound, and a counterexample exists, `tests/engine.test.ts`"
   - Proposed: "greedy has no worst-case guarantee: it differed from the exact quorum in 1 of 117 panel pools (18:30 UTC cycle) and in 14 of 476 audit cases, and it left up to 7.2 % more depth than the exact worst case at k = 5 (`docs/AUDIT.md` §3.3)". Either that, or add a greedy counterexample test to `tests/engine.test.ts`. The same fix applies to `docs/JUDGE_PREP.md:356`.

8. **docs/METHOD.md §4b (least quote liquidity removed).** Append: "C depends on how an entity splits liquidity across addresses, and a single DLMM position can withdraw from a sub-range of bins (`removeLiquidity` takes `fromBinId`/`toBinId`/`bps`). Example: 100 units at $1.00 and 100 at $0.50, sale of 60 within an average of $0.90. Under full withdrawal by one wallet holding both bins, C = $150. Proportional withdrawal stops the sale with $78, and withdrawal from the $1.00 bin alone with $52."

9. **docs/SUBMISSION.md:75 (outside README/METHOD, for consistency).**
   - Current: "Norman, … (MITRE / UT Austin, 2025)".
   - Proposed: "(preprint, Sep 2025, MITRE co-authors)", until the affiliation is confirmed. Add Bertsimas & Sim to "Where it sits". The "Tools traders already use" paragraph can name what was checked: MoonMath liquidity stress (proportional removal on a constant-product reconstruction), CLOBr DLMM detail, Metscan, the TrenchAutopsy exit-liquidity standard, and Jupiter ILM. It should say that BlockSight's model page could not be read.
