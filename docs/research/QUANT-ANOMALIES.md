# Quant anomalies and an opportunity ranking: what TailDrop's data supports

Research note, 2026-12-04. Code: `research/quant/`. Outputs: `research/quant/out/*.json`. This is analytics, not investment advice. No result here is a claim of profitability. The one profitability test that was run (§6.4) finds none.

**Scope.** The questions were:

- Which anomalies exist in TailDrop's data?
- Which unconventional detectors find anything real?
- Do LP-structure numbers (Exit Quorum, worst-exit depth, concentration) carry information beyond price, volume, momentum and plain liquidity?
- What would an honest opportunity ("Trading") ranking look like?

TailDrop has no Trading tab. Nothing in `src/` or `web/` was changed. LP wallet behaviour is covered by the separate note `docs/research/LP-WALLETS.md` (branch `claude/lp-wallet-research-d407f5`). This note cites it and does not repeat it.

**Wording.** "Significant" means the stated test, corrected for multiple testing where stated. Effects that only hold in-sample are called descriptive. A coalition fraction counts modeled coalitions; it is not a probability. Wallet addresses are public. This note describes behaviour and makes no attempt to identify anyone.

---

## 0. Summary

### Top findings

| # | Finding | Evidence | Status |
|---|---|---|---|
| F1 | **Reported liquidity does not see executable liquidity move.** The change in CoinGecko reserve explains 2.2% of the variance of 30-minute changes in executable depth. Adding the on-chain return, fee state and LP count raises that to 9.8%. In 27% of 30-minute pairs the reserve stays within 1% while depth moves by 5% or more. | E1, 8,131 pool-pairs | Descriptive, large and consistent. It is the core reason TailDrop exists. |
| F2 | **Bin-priced liquidity M_b = p_b·x_b + y_b does not change under swaps**, so two bin-array reads give the exact net LP flow per bin with no position reads. On 87 pools with no share change (56 of them traded through bins), M changed by a median relative 3·10⁻¹¹ (max 2·10⁻⁶). On 104 pools with share changes it changed by a median 0.8%. | E4b | **Exact to float precision on this data.** The identity is Meteora's documented bin liquidity L = P·x + y. Using it as a positions-free LP-flow detector is the new part. |
| F3 | **One cheap optimal-transport distance tracks the exact Shapley LP component.** W1 between two bin-liquidity profiles has Spearman 0.86 with \|LP-allocation part of ΔR₁\| / R₀ from `reports/change-study.json` (189 pools). It separates "LP allocation was the largest part" pools with AUC 0.85, against 0.755 for counting changed owners. | E4 | Significant (p < 10⁻¹⁵). One 29-minute pair only, so not yet a time series. |
| F4 | **Depth failures and large price moves are linked only in the tail.** The rank correlation between \|30-min return\| and the depth fall is 0.04. Yet χ(0.95) = 0.29 (CI 0.19–0.39), against 0.056 for a Gaussian copula with the same ρ and 0.05 under independence. Up-moves and down-moves do not differ significantly (Fisher p = 0.11). | E5b/c | Significant tail dependence. Part of it is mechanical: a jump moves the sale band away from where LPs sit. |
| F5 | **Depth damage persists.** After a fall of 25% or more in depth with no withdrawals (299 events), pool-demeaned log depth is −0.76 at once and still −0.55 three hours later (CI −0.72 to −0.39). The placebo stays near 0. 49% recover half of the loss within 3 h. | E6d | Significant. This is the decay curve a monitor needs. |
| F6 | **LP structure predicts its own future, not price.** In walk-forward tests, adding the LP-structure set to price, volume, momentum, liquidity and fee state does not raise out-of-sample AUC for large 30-minute moves (Δ −0.003, CI −0.011 to +0.005), depth crunches or exit failure (one of four model×fold tests is positive). It does raise AUC for "Q falls next cycle" (+0.04 to +0.08). That gain disappears once Q's own level is in the baseline (Δ CI −0.010 to +0.010). | E2, E2b | Negative result, robust across two models and two folds. |
| F7 | **One directional effect: rising depth precedes rising price.** The cross-sectional rank IC of the past 30-minute depth change with the next 30-minute return is 0.061 (CI 0.033–0.090, BH-adjusted p = 0.013). It survives controls for the past return, bin bounce, reserve and fee (0.047), and excluding thin pools. It holds in blocks A and B and fails in block C (0.022, CI −0.046 to +0.084). The gross top-minus-bottom quintile spread is 0.42% per 30 min. | E2b, E9 | Significant in-sample, **unstable out-of-sample**. The sequential e-process switched it off in block C. **Not executable after costs** (§6.4). |
| F8 | **The most anomalous pool is the worst opportunity.** Ranked by isolation-forest anomaly, the top 5 per cycle lose 4.8–5.7% per $2,000 round trip after costs. Even perfect foresight of the biggest 30-minute movers loses 1.2%, because 63% of those picks cannot sell $2,000 within 5% half an hour later. Cost-aware rankings lose the least, −0.1% to −0.2% (CIs touch 0). No ranking is positive. | rank_eval | Robust across both folds and at $500. |
| F9 | **Price-history tails and multifractality say nothing about LP fragility.** Hill index (median 2.8) and MF-DFA width (0.21, against 0.17 shuffled) have no association with Q, single-exit fragility, top-LP share or controller count once log reserve is controlled (all BH-adjusted p ≥ 0.69, 142 pools). | E5a | Negative result. Exit fragility cannot be read from price charts; it needs the on-chain read. |
| F10 | **Shared LPs do not transmit depth shocks within 30 minutes.** Pools linked by a common owner co-move more in depth, but the effect vanishes once the pair has the same quote token (0.036 vs 0.040, p = 0.50). Same-token pools co-move in returns (ρ 0.27) but barely in depth (0.06), and 40% of same-token pairs move in opposite directions. | E3a/b | Significant null. "Shared lifeline" is about common exposure, not contagion at this time scale. |

### Recommended ranking architecture

Use **A2 inside A1's gates, with A4 as a signal on/off switch** (§6):

1. Rows pass four separate layers: **unusual → significant → actionable → executable**.
2. Inside the executable layer, rank by expected net edge with an explicit exit-failure penalty, using P(exit feasible next cycle) from the Exit Quorum and depth.
3. Each signal stays on only while its anytime-valid e-process supports it.

On this data the executable layer was **empty in every test cycle**, and that is the correct output. A Trading tab built today would honestly show "no executable opportunity at $2,000 / 30 min". The one ranking with real, tested value is the one TailDrop already ships: which exits are fragile (§2, F5, F6).

---

## 1. Data and controls

| Dataset | Content | Size | Use |
|---|---|---|---|
| Collector rows `data/collector/2026-12-0{3,4}.jsonl` (read-only copy, user approved) | Per pool per 30-min cycle: CoinGecko reserve, volume, price changes, transactions; on-chain active bin, fee, controllers, HHI and top share; worst-case depth R₀…R₁₀ at 2/5/10%; Q at $500, $2K, $10K and $50K | 8,932 rows, 200 pools, 48 cycles. Three contiguous blocks: A (Dec 3 00:00–04:00, 7 usable cycles), B (Dec 3 14:30–Dec 4 02:00, 22), C (Dec 4 15:30–23:00, 12) | Time series, walk-forward |
| 15-min OHLCV (`research/quant/fetch-ohlcv.ts`, fetched once 2026-12-04 23:36 UTC through the project's CoinGecko client, 200 calls) | USD candles across the collector gaps | 200 pools | 2 h / 6 h horizons, volatility change points |
| Hourly OHLCV `data/collector/ohlcv/` | Oct 7–Dec 3 | 101 pools with 1,000 h | Per-pool σ before the window (no look-ahead), tails, MF-DFA |
| Panel reads `data/study/2026-12-03-{panel,b}` | Every position and bin of 189 pools, 29 min apart | 2 × 93 MB | OT, PH, invariance, shared-LP graph |
| History `data/history/` + `baselines/` | Repeated full snapshots | 156 reads, 55 pools; 108 consecutive pairs in 29 pools | OT over hours |
| `reports/change-study.json` | Exact market/fee/LP Shapley split per pool | 189 pools | Ground truth for E4 |
| Token rows `tokens-*.jsonl` | GeckoTerminal risk and holder data | Loaded only; not used (no time variation) | — |

Raw rows are not committed (`data/` is gitignored). Outputs hold aggregates and 4-character pool prefixes only.

**What the data cannot support.**

- About 24 h of usable 30-minute history, with two gaps of 10.5 h and 13.5 h. That is 41 usable cycles for a cross-sectional test. Any claim about days or weeks is out of reach, and so is the pre-registered 24 h T1 test (see `docs/RESEARCH-GATES.md`).
- No buy-side depth, so entry costs use sell-side depth (labelled).
- No trade-level data in the collector, so Hawkes kernels shorter than 30 min are not identified.
- Full positions exist for one 29-minute pair across the panel and for hour-scale pairs in 29 pools.
- Causal discovery (PC/PCMCI) was not run. With 41 cycles and gaps, conditional-independence tests have almost no power. Directional claims are limited to predictive lead–lag (Granger-style) tests.

**Controls.**

- *Look-ahead.* Features use only fields captured at or before t. Each pool's volatility scale comes from hourly OHLCV that ends before Dec 3 00:00. Signal selection for the ranking runs inside each training fold. The A4 e-value at cycle t uses outcomes up to t−1 only.
- *Survivorship.* The panel is fixed by `panelId` (CoinGecko discovery on Dec 2–3, $10K–$2M reserve, majors excluded), and pools that later die stay in.
- *Multiple testing.* Benjamini–Hochberg per family (stated with each result). Incremental tests use both a cycle-block bootstrap and a within-cycle permutation of the tested features.
- *Leakage.* Per-pool constants act as pool identifiers in kNN mutual information and in tree models. In E8b this turned 9 true rejections into 55 under a plain shuffle, so all MI nulls permute within pool. Q-drop targets are checked with Q's own level in the baseline.
- *Dependence.* Every confidence interval resamples whole cycles, never rows.

---

## 2. The existing rankings, evaluated

| Ranking | What it orders | Verdict |
|---|---|---|
| **Homepage: Most withdrawal-dependent** (`web/src/App.tsx`) | Q ≥ 1 ascending, then depth | **Keep.** It ranks the quantity that the data shows reserves do not reveal (F1). It is stable: 87% of the top 20 stay in the next 30-min cycle and 80% after 3 h (E10). Weakness: the sort key ignores how close the pool is to failing. Its "margin" field, or depth ÷ sale (E6c: depth < 1.5× sale has 3× the precision of Q ≤ 1 as an early warning), should break ties within a Q. |
| **Stress test is wrong** | Exact Q vs largest-LP test | **Keep, and add a column.** It is a method claim, not a market signal, and it is right that way. Add how often each disagreement persists across cycles: largest-LP disagreement is common (the panel study puts largest-LP exact-Q recovery at 60–89%), but whether a given pool's disagreement lasts is untested. |
| **Reserve vs sellable** | depth ÷ reserve ascending | **Keep as a view, not a score.** F1 shows the ratio is real and moves independently (R² 2%). Top-20 stability is 85% / 73%. It is driven by the reserve definition (CoinGecko reserve counts both sides at spot), so pegged and lopsided pools sit at the top for structural reasons. |
| **Exit Quorum distribution bar** | Q histogram | Fine. Note in the UI that 24% of panel pools have Q = 0 in a typical cycle, and 5% of pools with a reserve ≥ $100K. |
| **Live scan cohort** | Same keys on a live CoinGecko scan | Same verdicts. One cycle only, so no stability information. |
| **TailFacts** (`src/tailfacts.ts`) | base = ((surprise + magnitude) / 2) × confidence × relevance, then a novelty discount | **Redesign the score, keep the facts.** It is a weighted score with fixed weights; surprise is a within-cohort percentile with no uncertainty. With 189 pools × 17 rule types, the top fact of a feed is the maximum of many percentiles, so a high percentile is expected by chance. Proposed fix: replace the average with the gate sequence of §6 (unusual → significant → relevant), using per-type empirical nulls from the collector history; keep magnitude as the tie-break. The historical facts (types 7–10) stay off, correctly: E6 shows 52% of pools have one Q regime in their longest block, so "persistent quorum" would fire on half the panel. |
| **Discoveries** (`src/discovery.ts`) | rank = 1000·[opposite-answer] + 100·verification + magnitude term + 5·max robust z | **Keep.** It is a lexicographic sort in disguise (the 1000 and 100 terms dominate), which is the right shape. The peer z uses one cycle's cross-section; replace it with the pool's own deviation from its history (the A1 "unusual" gate) once the collector has days. |
| **Exit Monitor / Ask the panel** (`web/src/Monitor.tsx`, `web/src/scenario-parse.ts`) | Filters, no score | Fine as filters. The data argues for one addition: show a "damage persists" flag (F5) after a ≥ 25% depth fall, since half of these do not recover within 3 h. |

The rankings TailDrop ships are about fragility, and on the evidence here fragility is the thing this data can rank. None of them is an opportunity ranking, and §6 shows that adding one is not supported yet.

---

## 3. Anomaly inventory

Each anomaly is classified as **U** (unusual activity), **S** (statistically significant against a stated null), **A** (actionable: predicts something out-of-sample) or **E** (executable at $2,000 after costs).

| # | Anomaly | Numbers | Class |
|---|---|---|---|
| 1 | Flat reserve, executable depth moves | 27.1% of pairs: reserve within 1%, depth moves ≥ 5%. Of these, 18.7% had no bin move at all, and 9.1% had the fee move more than 10%. | S (descriptive frequency) |
| 2 | Reserve up 5%, Q down | P(Q falls \| reserve +5%) = 8.6%, against an unconditional 12.6%. It happens (19 of 221), but less often than chance. | U |
| 3 | BTC / SOL: value up, exit gone | Reserve went $119K → $216K (Dec 3 00:00 → 21:00) while depth with no withdrawals fell $8.4K → $2.4K. Q went 2 → 4 → 0, and **Q has been 0 since Dec 4 00:00**, through the end of the copy (Dec 4 22:30). The recorded demo (`examples/btc-sol`, Q = 1) is no longer the live state. LP-WALLETS F2 and F3 name the wallet that left. | S (single pool) |
| 4 | Q flicker | Rings / SOL changes Q in 89% of cycles and SI / SOL `AG1E` in 98%. KLED / SOL `Diy8` runs 9 → 4 → 12 → 9 (flip rate 48%, rank 44 of 191). Overall Q is persistent (within-pool AC1 0.90; diagonal of the 5-bucket transition matrix 0.80–0.95). | U (flicker is a property, not a signal: E2 shows it does not predict price) |
| 5 | Q moves with no price move | 12.9% of Q changes have no active-bin change; 5.4% have no bin change and no controller-count change. These are fee-state and within-LP moves. | S |
| 6 | Pegged pairs | 4 pools (USDe/USDG, JupSOL/JitoSOL, JupSOL/INF, hSOL/JupSOL). Depth volatility over return volatility is 316, against 12 for the rest. \|Δlog depth\| is 4.2% when the active bin moves and 0.23% when it does not. The bin moves in 40% of pairs. The −31% JupSOL/INF move in the change study is the band edge crossing a bin; it is not an LP event. | S (mechanical) |
| 7 | "Fixed-fee" pools | Only 6 of 191 pools (3%) never change fee across 48 cycles. The change study's "fee part exactly 0 in 38 of 189" is a 29-minute window in which the volatility accumulator was at rest, not a structural property. | Corrects a lead |
| 8 | Single-LP and two-LP pools | 12 pools have a median of ≤ 1 controller and 23 have ≤ 2, which is 12.5% of rows. With one controller Q ∈ {0, 1} by construction (392 rows at 1, 167 at 0). Results in E2, E9 and E3 were re-run without them and do not change. | Control |
| 9 | Same-token pools moving apart | 193 same-token pairs. Returns co-move (ρ 0.27, against 0.004 for random pairs). Depth changes co-move weakly (0.062 vs 0.016, p = 0.001), and 40% of pairs have opposite-sign depth correlation (ZBCN-like). | S |
| 10 | Tail-only coupling of depth and price | χ(0.95) = 0.29 against a Gaussian 0.056 (F4) | S |
| 11 | Damage persistence after crunches | F5 | S |
| 12 | Clustering of crunches | Discrete self-excitation: P(crunch10 \| own crunch10 last cycle) 21.9% vs 16.3%; own coefficient 0.29 (CI 0.11–0.47); same-token sibling 0.19 (0.03–0.35). Continuous Hawkes on market-level times: branching ratio 0.08 / 0.27 / 0.71 in blocks A / B / C, with likelihood ratio vs Poisson 1.6 / 4.3 / 54.7. | S, **regime-dependent** |
| 13 | Rising depth precedes rising price | F7 | S in-sample, A unstable, not E |
| 14 | Hub pools are deeper | Pools linked to more pools through shared owners have higher median Q (Spearman 0.40, p 10⁻⁸). | Descriptive |
| 15 | Linked pools co-move less in price than same-quote peers | 0.073 vs 0.102 (p = 0.0015) | S, unexplained |
| 16 | Liquidity islands | Median 3 persistent islands (≥ 5% of peak) per pool, max 22. More islands go with lower single-exit fragility (ρ −0.40) and with larger \|ΔQ\| over 29 min (ρ 0.20, p = 0.005). | S (cross-section only) |
| 17 | No large move without past motion | The past \|return\| z-score is the strongest single predictor of the next large move (rank IC 0.23). The top 5% by past \|return\| have a next-cycle large-move rate of 36%, against a 15% base. | S; ordinary volatility clustering, not new |

---

## 4. Detectors: what was run and what it found

| Technique | Run as | Result | Verdict |
|---|---|---|---|
| Optimal transport (W1 on bin-liquidity profiles; unbalanced mass; owner-level W1; band-restricted W1) | E4 | Whole-profile W1 tracks the exact LP Shapley part (ρ 0.86; AUC 0.85). Band-restricted W1 does not (AUC 0.54): moves just outside the band change worst-exit depth through the dual, which the band cut misses. | **Keep** (whole profile). Drop band-only. |
| Swap invariance of M_b | E4b | Exact to 2·10⁻⁶ | **Keep**. It makes OT a positions-free LP detector. |
| Persistent homology (0-dim superlevel persistence of the bin profile) | E4 | Islands relate to fragility (ρ −0.40) and to Q volatility (0.20). The gap below the active bin is always 0 here (degenerate). | Keep as a descriptive feature. Not predictive of price (not tested further). |
| Spectral graph (shared-owner graph, normalised Laplacian) | E3b | 2 components among 180 linked pools; λ₃ = 0.38, so no sharp cluster split. Linked ≠ contagion. | Drop as a signal; keep the graph for "Also holds up" (LP-WALLETS). |
| Temporal hypergraphs | — | Not run. Owner-level time series exist for one 29-min pair only. | Needs repeated full panel reads. |
| Multivariate EVT (χ tail dependence) | E5b | Strong tail coupling (F4) | **Keep** for stress scenarios (condition on jumps). |
| Copula asymmetry | E5c | Down vs up tails not different (p = 0.11) | Inconclusive |
| Hawkes (discrete self/cross excitation; continuous exponential kernel) | E3c/d | Own-excitation significant; branching unstable across blocks (0.08–0.71) | **Keep as a regime variable**, not as a per-pool forecast |
| Bayesian online change points (Adams–MacKay) | E6a | 82 depth change points in 382 pool-block series. Depth CPs are not followed by volatility CPs more than placebo (12.5% vs 10.8%, q95 20.8%) | Drop as a lead indicator. Fine for segmentation. |
| MDL segmentation of Q | E6b | 52% one regime, 15% two, 32% three or more | Use for "persistent quorum" thresholds |
| Sequential tests (CUSUM; e-process) | E6c, rank_eval A4 | CUSUM early warning is poor (test precision 0.10, recall 0.14). The plain rule depth < 1.5 × sale is far better (0.29 / 0.60; base 4.3%). The signal e-process detected decay (§6.3). | Drop CUSUM; **keep e-processes** for turning signals on and off |
| Isolation forest | E8a | Top 5% out-of-sample: large-move rate 0.20 (CI 0.12–0.29, base 0.15); Q-drop 0.28 (0.18–0.36, base 0.165); crunch and failure not elevated. A plain past-\|return\| z-score does better for moves (0.36). | Drop as an opportunity score; at most a "something changed" flag |
| Mutual information (KSG kNN, 4,000 sampled rows, 200 permutations, BH over 78 tests) | E8b | A plain shuffle null rejected 55 of 78: near-constant per-pool features (σ, reserve, depth level) "predict" through pool identity. With the target permuted **within pool**, which is the right null, 9 of 78 survive. They are mostly what rank IC already finds (Q level and ΔQ → Q drop; volume → large move), plus three non-monotone pairs. The clearest is signed past return → crunch, which is V-shaped: big moves in either direction precede crunches, the same thing F4 shows in the tails. | Keep within-pool nulls as a rule. MI adds one shape (V) that IC misses. |
| Tensor decomposition (CP-ALS, pool × cycle × change variable) | E7 | Rank-1 fit 5.7%, rank-4 fit 16%. Components are fee-decay and concentration–return mixes. | Drop: changes are mostly idiosyncratic |
| Multifractal (MF-DFA) and Hill | E5a | Heavy tails (α ≈ 2.8), mild multifractality; unrelated to LP structure | Drop for this purpose |
| Causal discovery | Not run | 41 cycles with gaps | Not supported |
| DRO | Design only (§6.1). TailDrop's Exit Quorum is already a worst case over LP withdrawals, a discrete adversarial ambiguity set. | — | Reuse Q rather than adding a Wasserstein ball |
| Gradient boosting / logistic ablations | E2 | Nested feature sets, two models, two folds | Main validation tool |

---

## 5. Mechanism registry

The four ratings are separate: **N** novelty, **Sg** statistical significance here, **U** usefulness to TailDrop, **F** feasibility to ship. Scale 1–5. Novelty is judged against the references in §9 and `docs/research/NOVELTY.md`; it is not an originality claim.

| Rank | Mechanism | N | Sg | U | F | Note |
|---|---|---|---|---|---|---|
| 1 | **Positions-free LP flow**: ΔM_b from two bin-array reads (M_b = p_b x_b + y_b is swap-invariant), and **W1 of the M-profile** as a cheap proxy for the exact LP Shapley component | 3 | 5 | 5 | 5 | The identity is Meteora's documented bin liquidity. Its use as a detector that needs no getProgramAccounts call, plus the 0.86 agreement with the exact split, is new as far as checked. It makes "What changed" possible every cycle for every pool. |
| 2 | **Tail-conditional exit risk**: report depth conditional on a > 3σ move (χ(0.95) = 0.29) next to unconditional depth | 3 | 4 | 4 | 4 | Standard EVT measure; new application. Fits the Exit Monitor. |
| 3 | **Damage persistence** (impulse response of depth and Q after crunches) | 2 | 5 | 4 | 5 | An event study; it gives the decay clock for alerts. |
| 4 | **Exit-feasibility-penalised edge** (A2): expected net = μ − cost − (1 − P(exit ok)) · ε | 3 | 3 | 4 | 4 | It removes illiquid "anomalies" in every test. Unprofitable, but least bad. |
| 5 | **Signal e-process gate** (A4) | 2 | 3 | 4 | 4 | SAVI is well established. Applying it to switch liquidity signals on and off, with decay shown on real data, is the use. |
| 6 | **Depth-momentum** (Δdepth → next return) | 2 | 3 | 2 | 3 | Close to order-flow imbalance (Cont, Kukanov & Stoikov). Unstable across blocks; not executable. |
| 7 | **Islands** (0-dim persistence of the bin profile) | 3 | 3 | 2 | 5 | A cross-sectional fragility correlate only |
| 8 | **Crunch self-excitation as a regime variable** | 2 | 3 | 3 | 4 | Use it to set the regime in which thresholds apply |
| 9 | **Distance to failure** (depth ÷ sale) as the early-warning rule | 1 | 4 | 4 | 5 | Trivial and best: beats CUSUM and Q ≤ 1 |
| — | Dropped: isolation forest as a score, CP tensor factors, MF-DFA and Hill for fragility, BOCPD lead–lag, shared-owner contagion | | | | | Each is a tested null (§4) |

---

## 6. Competing ranking architectures

### 6.1 Common objects

For pool i at cycle t, with sale size S and tolerance ε:

- **Cost known at t:** ĉ_it = 2·[ fee_it + (ε/2)·min(1, S/D_it) + ε·(1 − min(1, D_it/S)) ], where D is depth with no withdrawals. This assumes the exit state equals the entry state, buy-side depth equals sell-side depth, and liquidity is even across the band.
- **Realised cost:** entry at t, exit at t+1 with D_{i,t+1}. When the sale does not fit in the band, the remainder is charged exactly ε, a lower bound that favours the strategies.
- **Edge model:** μ̂_it = β̂ᵀ z_it (ridge over the signals selected on the training fold). Uncertainty comes from B = 200 cycle-bootstrap refits; LCB_it is the 10th percentile of the bootstrap predictions.
- **Exit model:** P̂(exit ok)_it = P(Q_{i,t+1} ≥ 1 | x_it), a logit on Q, depth, fee, fragility, controllers, recent return and reserve. Out-of-sample Brier score is 0.030–0.034, with base rates 0.78 and 0.74.
- **Regime:** r_t = the market-wide crunch fraction and the Hawkes branching estimate. Prototype thresholds are fixed per fold; the regime-conditional version is in the spec below.

### 6.2 The architectures

**W, weighted z-sum (the baseline).** score = Σ_j sign_j z_ij. This is what the brief warns against, and it loses 4.4–5.1% per trade.

**A1, gated funnel.** The four layers are kept apart and ranking happens only in the last:

```
U  unusual      : max_j |x_ij − med_i(x_j)| / MAD_i(x_j) ≥ 2           (pool's own training history)
S  significant  : BH over pools within the cycle at q = 0.10 on p_i = min(1, J · 2Φ̄(z_max))
A  actionable   : S ∧ LCB_it > 0 ∧ ridge sign agrees with the rank-composite sign   (two model families)
E  executable   : A ∧ Q_it ≥ 2 ∧ LCB_it − ĉ_it > 0 ∧ no quality flags ∧ capture age ≤ one cycle
rank E by LCB_it − ĉ_it
```

**A2, decision-theoretic.** Expected net with an exit-failure penalty:

  V_it = μ̂_it − ĉ_it − (1 − P̂(exit ok)_it)·ε, with P(net > 0) = Φ((μ̂ − ĉ)/σ̂_pred)

Rank by V. Act only if V > 0 (variant "A2 only if V > 0").

**A3, Pareto with uncertainty.** Objectives: (μ̂^(b) − ĉ, −ĉ, P̂(exit ok), Q) for each bootstrap draw b. Rank by the Pareto layer averaged over 40 draws. There are no weights; the uncertainty is in the layer average.

**A4, e-process gate, then A2.** For each selected signal j, a betting martingale over test cycles:

  E_j,t = Π_{s<t} (1 + λ·sign(r̄_top,j,s − r̄_bottom,j,s)), λ = 0.5

where top and bottom are the signal's quintiles. Signal j is active while E_j,t ≥ ½. Rank by A2 using active signals only. Under the null that the spread's sign is a fair coin, E is a nonnegative martingale. Ville's inequality makes "E ever exceeds 1/α" an anytime-valid test, so the signal can be monitored every cycle without a multiple-looks penalty.

**Spec for a production version** (not built):

```
inputs per cycle t: collector row (schema 4, qualityFlags = []), ΔM profile (E4b), OHLCV σ (pre-window)
state per pool: robust median and MAD of every feature over the trailing 7 days (adaptive per-pool thresholds)
state per signal: e-value E_j,t, IC history, regime-conditional coefficients β_j^(r) with partial pooling
    β_j^(r) = (n_r β̂_j^(r) + κ β̂_j) / (n_r + κ)     κ = 20 cycles
regime r_t ∈ {calm, clustered} by Hawkes branching on the last 12 cycles (threshold 0.5)
layers U, S, A, E as in A1, with E using A2's V_it > 0 and P̂(exit ok) ≥ 0.9
output per pool: layer reached, V_it with its 80% interval, active signals, freshness, and why it stopped
    at a lower layer. Never a single blended score.
confirmation: A requires agreement of two model families; disagreement is reported as information
    (row flagged "models disagree"), not averaged away
evaluation: walk-forward by contiguous block, costed counterfactual exit at t+1, deflated Sharpe over all
    variants tried (Bailey & López de Prado)
```

### 6.3 Signal synthesis

- **Weak signals combined.** In both folds the training-fold BH selection kept 3–4 weak signals (|IC| 0.05–0.11). A ridge fit over them did not beat dldepth alone. Combining raised the variance of the picks, not their edge.
- **Persistence and decay.** In block B, dldepth's e-value grew from 1 to 185. In block C it fell to 0.36. dlfee and dtop1, selected on block A, fell to 0.08 within block B. Two of three training-selected signals failed at once, and the third failed in the next block. The e-process saw both without peeking.
- **Disagreement as information.** The ridge and rank-composite families agreed on 714 of 3,695 rows in fold 0 and 56 of 1,959 in fold 1. Where they disagreed, realised net was not worse (the actionable layer lost money either way), so on this data disagreement flags noise rather than risk.
- **Counterfactual execution.** Every evaluation exits at the realised t+1 state, so a pick that becomes unsellable is charged.
- **Adaptive per-pool thresholds.** The A1 "unusual" gate and the large-move target use per-pool robust scales from the pool's own past.
- **Early detection.** For exit failure, distance to failure beats CUSUM (E6c). For price, nothing beats the previous return.

### 6.4 Results: walk-forward, costed, top 5 per cycle

$2,000 sale, 5% band, 30-min hold. Mean net per trade in %, with a cycle-bootstrap 95% CI. Fold 0 trains on A and tests on B (22 cycles, 110 picks); fold 1 trains on A+B and tests on C (12 cycles, 60 picks). From `out/rank_eval_2000.json`.

| Ranking | Fold 0 net | Fold 1 net | Exit failed (f0 / f1) | Median Q |
|---|---|---|---|---|
| Random | −3.97 [−4.61, −3.35] | −3.82 [−5.02, −2.60] | 25% / 30% | 1 |
| Top 24h volume | −0.42 [−0.66, −0.16] | −0.37 [−0.87, +0.15] | 0 / 0 | 70–79 |
| Top 1h momentum | −10.5 | −11.6 | 66% / 60% | 0 |
| Top \|past return\| | −3.41 | −3.64 | 15% / 22% | 1 |
| Top isolation-forest anomaly | −4.78 | −5.73 | 30% / 23% | 2–6 |
| W weighted z | −4.38 | −4.70 | 33% / 23% | 1–4 |
| A1 executable layer | **no rows** | **no rows** | — | — |
| A1 actionable (no execution gate) | −0.32 | −5.28 | 0 / 40% | 14 / 1 |
| **A2 expected net** | **−0.105 [−0.213, +0.008]** | **−0.206 [−0.454, +0.032]** | 0 / 0 | 10 |
| A3 Pareto | −0.21 [−0.34, −0.09] | −0.17 [−0.38, +0.06] | 0 / 0 | 20–21 |
| A4 e-gate then A2 | −0.105 [−0.214, +0.016] | −0.198 [−0.469, +0.053] | 0 / 0 | 9–10 |
| Oracle: true top-5 gross movers | −1.23 (gross +7.8) | −1.19 (gross +7.6) | 63% / 65% | 0 |
| Oracle: true top-5 net (upper bound) | +2.48 | +2.89 | 9% / 7% | 9–11 |

At $500 the order is the same. A2 is at −0.18 in both folds, A3 at −0.20 and −0.07, and the gross-mover oracle turns positive (+1.4 / +0.9) because smaller sales fit thin pools (`out/rank_eval_500.json`).

**Reading.**

- The median round-trip cost is 2.1–2.4%, against a median |30-min return| of 0.5–0.75%. Only 7–10% of rows have a gross move larger than their cost.
- Cost-aware architectures avoid the losses but find no edge.
- The anomaly-driven rankings lose because they select pools that cannot be exited. Within cycles, isolation-forest score and realised net are negatively rank-correlated (−0.13 and −0.09), and the top-10 overlap of isolation forest and A2 is 8%.
- The upper-bound oracle shows edge exists in hindsight. None of the tested signals reaches it.

---

## 7. Validation summary

| Check | Where | Outcome |
|---|---|---|
| Baselines | E2 (price/volume/momentum, plus liquidity, plus fee state), rank_eval (random, volume, momentum, \|return\|, isolation forest, weighted z) | LP structure adds nothing for price, crunch or failure. Cost-aware rankings beat every baseline on loss, not on profit. |
| Ablations | E2 nested sets and TD-only; E2b Q-level baseline | The Q-drop gain is Q's own mean reversion |
| Walk-forward / out-of-sample | Two folds by contiguous block; 15-min OHLCV for 2 h / 6 h | Signals selected in A decay in B; dldepth decays in C |
| Event studies | E6d (crunch and large-move impulse responses with placebos), E6a (change-point lead–lag) | Crunch persistence significant; no depth → volatility lead |
| False positives | BH everywhere; within-cycle permutation nulls; e-process | One directional rejection (dldepth) in-sample, which fails out-of-sample in block C |
| Cost-aware execution | rank_eval, realised t+1 exit | All net negative |
| Look-ahead / leakage | §1 | Checked |
| Survivorship | Fixed panel | Checked; panel selection on Dec 2–3 volume rank is itself a bias toward active pools |
| Multiple testing on the ranking variants | 13 variants × 2 folds × 2 sizes | With no positive result, a deflated Sharpe ratio is moot. It must be applied once any variant turns positive. |

Not done, and why: causal discovery (power), hypergraph dynamics (one full pair), regime-conditional fits (folds of 7–22 cycles cannot support a regime split), and true buy-side costs (not collected).

---

## 8. Keep, combine, redesign, drop

- **Keep**
  - Exit Quorum as the fragility rank (F1, F6, E10 stability).
  - ΔM / W1 as the LP-change detector (F2, F3).
  - Damage persistence (F5).
  - Tail coupling (F4).
  - Distance to failure as the alert rule (E6c).
  - e-processes for any signal that is ever shown.
- **Combine**
  - Q with depth ÷ sale for ordering inside a Q band.
  - ΔM with the change study's Shapley split: ΔM every cycle, Shapley on demand.
  - The Hawkes branching estimate as the regime for alert thresholds.
- **Redesign**
  - TailFacts scoring: gates and empirical nulls instead of averaging percentiles.
  - The Discoveries peer z: own history instead of one cycle's peers.
  - The change study's fee-zero claim: a rest state, not a fixed fee.
- **Drop**
  - Any "Trading" score built on anomaly magnitude.
  - Isolation forest, tensor factors, MF-DFA and Hill as fragility predictors.
  - BOCPD as a lead indicator.
  - CUSUM alerts.
  - Shared-owner contagion as a 30-min mechanism.

---

## 9. Roadmap

1. **Now (no UI change needed):** add ΔM per bin to the collector row (bin arrays are already read). It gives LP-flow history for every pool at 30-min resolution. This is the dataset every open question here needs.
   - **Implemented in code, not yet running.** `scripts/lib/lp-flow.ts` writes an additive `lpFlow` field on each pool row (schema stays 4): sparse ΔM_b against the pool's previous capture in the same run, in/out/net totals, W1, net flow inside the 2/5/10% sale bands, and a full M profile ("anchor") on the pool's first capture of a run and at 00/06/12/18 UTC. Tests: `tests/lp-flow.test.ts`.
   - **Checked on the 2026-12-03 panel pair** (`research/quant/check-lp-flow.ts`, `out/check-lp-flow.json`): 0 of 87 pools with no share change write any flow at FLOW_TOL = 10⁻⁶ of the pool's M; 99 of 104 pools with share changes do; Spearman(W1, |LP part|/R0) = 0.86 over 189 pools, matching E4.
   - **Smoke run** (3 pools, 4 one-minute cycles, public RPC, scratch folder): BTC / SOL and JupSOL / INF wrote no flow; KLED / SOL wrote removals of 7.1 and 9.0 SOL in two cycles.
   - **Cost:** about 1.2 KB per pool row on flow cycles (≈227 KB per panel cycle) and 8.8 KB with an anchor (≈1.6 MB per anchor cycle), about 16 MB a day more than today (44 flow cycles and 4 anchor cycles). It needs no extra RPC calls.
   - The running collector picks it up only after this is merged and the collector is restarted. Rows before that have no `lpFlow`.
2. **Once 7 days of uninterrupted schema-4 cycles exist:**
   - re-run E2, E2b, E6 and rank_eval with seven-plus folds;
   - fit regime-conditional coefficients;
   - test whether dldepth's decay is a regime effect (Hawkes branching high in block C) or noise.
3. **Repeated full panel reads (e.g. every 6 h):** owner-level temporal hypergraphs and contagion over hours, not 30 minutes.
4. **Buy-side depth** in the collector (same envelope, other side). It is needed before any entry-cost claim.
5. **Trading tab: only if** some variant is positive net in a held-out block after deflation. On today's evidence, ship nothing called "Trading". If a tab is wanted for the demo, make it an **Executability screen**: the A1 layers with "why it stopped" and A2's exit-failure penalty, framed as "what you could actually trade at this size", not "what to trade".

---

## 10. Recommendations for the hackathon submission

- **Lead with F1.** Reported reserve explains 2% of executable-depth changes. With 9.8% explained even after adding price, fee and LP count, about 90% of 30-minute executable-liquidity moves are invisible to standard market data. Cite `research/quant/out/e1.json`.
- **Add F2/F3 as the method highlight.** "Two cheap reads give exact LP flow; one OT distance matches the exact Shapley LP split at ρ = 0.86." It is verifiable from committed code and the user-approved local data, and it explains how a monitor could scale.
- **Use F8 as the anti-hype line:** "the most anomalous pool is the worst trade." Even perfect foresight of the next 30-minute top movers loses money at $2,000 because the exits are not there. That supports the Analytics-track framing without investment claims.
- **Say plainly that there is no Trading tab, and why**: none of 13 ranking variants is net-positive after costs.
- **Flag the BTC / SOL demo.** The live state (Q = 0 since Dec 4 00:00 in the collector) differs from the recorded example (Q = 1). A judge clicking through may see the difference; label the example as a recording with its time.
- Do not cite dldepth as a finding without "unstable out of sample".

---

## 11. References (each checked in this session; URL where read)

1. Adams, R. P. & MacKay, D. J. C. (2007). Bayesian Online Changepoint Detection. arXiv:0710.3742. https://arxiv.org/abs/0710.3742
2. Bailey, D. H. & López de Prado, M. (2014). The Deflated Sharpe Ratio. *J. Portfolio Management* 40(5), 94–107. https://papers.ssrn.com/abstract=2460551
3. Benjamini, Y. & Hochberg, Y. (1995). Controlling the False Discovery Rate. *JRSS B* 57(1), 289–300. https://www.dcscience.net/Benjamini-Hochberg-1995-FDR.pdf
4. Coles, S., Heffernan, J. & Tawn, J. (1999). Dependence Measures for Extreme Value Analyses. *Extremes* 2, 339–365. https://doi.org/10.1023/A:1009963131610
5. Cont, R., Kukanov, A. & Stoikov, S. (2014). The Price Impact of Order Book Events. *J. Financial Econometrics* 12(1), 47–88. arXiv:1011.6402. https://arxiv.org/abs/1011.6402
6. Edelsbrunner, H., Letscher, D. & Zomorodian, A. (2002). Topological Persistence and Simplification. *Discrete Comput. Geom.* 28, 511–533. https://link.springer.com/doi/10.1007/s00454-002-2885-2
7. Harvey, C. R., Liu, Y. & Zhu, H. (2016). … and the Cross-Section of Expected Returns. *RFS* 29(1), 5–68. https://nber.org/papers/w20592
8. Hawkes, A. G. (1971). Spectra of Some Self-Exciting and Mutually Exciting Point Processes. *Biometrika* 58(1), 83–90. https://www.dcscience.net/Hawkes-Biometrika-1971.pdf
9. Heimbach, L., Schertenleib, E. & Wattenhofer, R. (2022). Risks and Returns of Uniswap V3 Liquidity Providers. arXiv:2205.08904. https://arxiv.org/abs/2205.08904
10. Hill, B. M. (1975). A Simple General Approach to Inference About the Tail of a Distribution. *Ann. Statist.* 3(5), 1163–1174. https://projecteuclid.org/euclid.aos/1176343247
11. Kantelhardt, J. W. et al. (2002). Multifractal Detrended Fluctuation Analysis of Nonstationary Time Series. *Physica A* 316, 87–114. arXiv:physics/0202070. https://arxiv.org/abs/physics/0202070
12. Kolda, T. G. & Bader, B. W. (2009). Tensor Decompositions and Applications. *SIAM Review* 51(3), 455–500. https://www.kolda.net/publication/koba09
13. Kraskov, A., Stögbauer, H. & Grassberger, P. (2004). Estimating Mutual Information. *Phys. Rev. E* 69, 066138. https://arxiv.org/abs/cond-mat/0305641
14. Liu, F. T., Ting, K. M. & Zhou, Z.-H. (2008). Isolation Forest. *ICDM 2008*, 413–422. https://researchr.org/publication/LiuTZ08
15. Meteora. DLMM formulas: bin liquidity L = P·x + y, P_i = (1 + binStep/10⁴)^i. https://docs.meteora.ag/overview/products/dlmm/dlmm-formulas (seen through search snippets; the page body was not fetched).
16. Mohajerin Esfahani, P. & Kuhn, D. (2018). Data-driven Distributionally Robust Optimization Using the Wasserstein Metric. *Math. Programming* 171, 115–166. https://arxiv.org/abs/1505.05116
17. Page, E. S. (1954). Continuous Inspection Schemes. *Biometrika* 41(1–2), 100–115. DOI 10.1093/biomet/41.1-2.100
18. Ramdas, A., Grünwald, P., Vovk, V. & Shafer, G. (2023). Game-Theoretic Statistics and Safe Anytime-Valid Inference. *Statistical Science* 38(4), 576–601. https://arxiv.org/abs/2210.01948
19. Rissanen, J. (1978). Modeling by Shortest Data Description. *Automatica* 14(5), 465–471. DOI 10.1016/0005-1098(78)90005-5
20. Vovk, V. & Wang, R. (2021). E-values: Calibration, Combination and Applications. *Ann. Statist.* 49(3), 1736–1754. https://arxiv.org/abs/1912.06116

Further prior art on LP-withdrawal stress (SILS, Bertsimas & Sim, Caprara et al., Ketkov & Prokopyev) is checked in `docs/research/NOVELTY.md` and is not repeated here. Software used: numpy, scipy, pandas and scikit-learn (IsolationForest, mutual_info_classif, LogisticRegression, HistGradientBoosting). OT, persistence, BOCPD, MF-DFA, CP-ALS and the Hawkes MLE are implemented in `research/quant/` (no new dependencies).

---

## 12. Reproduce

```
# read-only copies of the collector and history (main checkout's data/, user approved), gitignored
cp -r "<main>/data/collector" data/src/collector ; cp -r "<main>/data/history" data/src/history
npx tsx research/quant/fetch-ohlcv.ts "<main>/.env"        # 200 CoinGecko calls, key never printed
python research/quant/e1_gap_dynamics.py                    # writes data/src/panel.pkl first via lib.load_panel()
python research/quant/e2_predict.py ; python research/quant/e2b_robust.py
python research/quant/e3_crosspool.py ; python research/quant/e4_snapshots.py ; python research/quant/e4b_invariance.py
python research/quant/e5_tails.py ; python research/quant/e6_regimes.py ; python research/quant/e7_e8_factors_anomaly.py
python research/quant/e9_leads.py ; python research/quant/e10_shipped_rankings.py
SALE_USD=2000 python research/quant/rank_eval.py ; SALE_USD=500 python research/quant/rank_eval.py
```

`research/quant/README.md` lists the scripts and outputs. Seeds are fixed in each script. Panel reads are read from `TAILDROP_STUDY_DIR` (default: the main checkout's `data/study`).
