# Exit Quorum — critical audit (2026-12-02)

Scope: everything built so far: engine, data layer, model, verification, UI, claims in README/METHOD.
Evidence files: `reports/audit-2026-12-02T23-54-56-337Z.{json,log}`, `…-part2.json`, `reports/GATE_LATEST.md`.
Experiments run in this audit: **X1–X9 on a 40-pool live CoinGecko cohort** (Meteora DLMM, reserves $22K–$1.95M, majors excluded, 3 tolerances × 4 relative sale sizes = 476 quorum cases) plus a re-run of the protocol gate.

---

## 1. Verdict

**Implemented and verified:** the *measurement* is correct. Under a static snapshot, the engine computes exact worst-case executable depth on live Meteora pools, matching the official SDK to ≤ 8.2 × 10⁻⁶ and brute force to ≤ 6 × 10⁻¹¹.

**Not validated:** *usefulness*. Nothing shows that Exit Quorum predicts anything, that traders need it, or that it adds decision value beyond a simple greedy heuristic. Across pools it largely tracks HHI (Spearman 0.81–0.95). Two features presented as research results were weaker than claimed (§3).

**Readiness:** a working, honest analytics demo. It is **not yet** a validated research result, and **not yet** a complete hackathon submission: it still needs deployment, a video, a public repo and a demo narrative.

> **Update (2026-12-03, evening).** This verdict is as of Dec 2. Since then the repository is public (https://github.com/stevef210/taildrop) and the site is deployed (https://taildrop-vlsp.onrender.com). Predictive value is still not established (§10, §16). Since 23:26 UTC Dec 3 the site reads Solana through a dedicated RPC (Helius), and `/api/status` reports the deployed commit. The remaining submission items (video, user tests, the T1 run) are tracked in [JUDGE_PREP.md](JUDGE_PREP.md) §4–§6.

---

## 2. Completed and independently verified

| Claim | Evidence | Status |
|---|---|---|
| Dual-breakpoint algorithm = exact worst-case depth for all k | 1,000 synthetic markets vs enumeration (tests); **X7: 59 live (pool, ε) cases, 559,601 brute-forced pairs, max rel. error 6.9e-14 (k=1), 6.0e-11 (k=2)** | Verified (k ≤ 2 on real data; all k on n ≤ 8 synthetic) |
| Static model reproduces Meteora execution | Gate: **8 pools × 2 directions, 400 SDK quotes, live + worst-k=1..3-removed states, max rel. error 8.2e-6** | Verified for these pools |
| Per-bin variable fee replication matters | **X3:** exact per-bin fee median error 3.4e-10 vs flat active-bin fee median 1.05e-4 (max 2.4e-2) | Verified, worth ~4 orders of magnitude |
| Position shares reconcile to bin supply | 40/40 cohort pools + 8 gate pools: 0 mismatched bins; ≥ 99.9996 % of liquidity attributed | Verified |
| Conventional "remove largest LPs" stress test is misleading (as implemented: the LPs with the most sell-side liquidity at bin prices, `largestByValueCurve`) | **X1:** its quorum exceeds the exact quorum in **244 / 476 cases (51 %)**; at k=2 it overstates remaining depth in 75/119 pool-ε cases | Verified, real data |
| Token-2022 transfer fees handled | Was **broken** (see §3); after fix, SI/SOL pools at 7.5e-10 error | Verified on 2 pools |

## 3. Defects and overstated claims found by this audit

1. **Token-2022 detection bug (fixed).** The Token-2022 program ID constant was wrong, so every Token-2022 token was reported as standard SPL and its transfer fee ignored. On two SI/SOL pools quotes were off by **1.0 %**, while the UI said "transfer fee: none". The earlier census result "0 Token-2022 pools" was false. Fixed: the ID now comes from `@solana/spl-token`, the epoch transfer fee is read, and it is modeled on input and proceeds. Gate re-run: 16/16.
2. **"Attribution bounds" are vacuous on real data.** The linked partition merges owners via `operator` / `fee_owner`, but **0 of 864 positions** in three large pools set either field. In **X4 it lowered Q in 0/476 cases**. The UI's interval [Q_low, Q_high] currently reflects only unattributed dust, so it is effectively a point estimate. It is also not a true bound: address-level Q is *not* an upper bound when one PDA represents many depositors, nor a lower bound under Sybil splitting.
3. **The dual algorithm is not the practical advantage it was framed as.** **X2:** greedy marginal removal gives the same quorum in **462/476 (97.1 %)** cases and is faster at these sizes (median 2.3 ms vs 23.9 ms for all budgets × 3 ε). The dual's real value is a **certificate** (provable worst case; greedy undershoots depth by up to 7.2 % at k=5 in 3/113 cases) and all-k curves. It is not speed or feasibility.
4. **Cross-pool ranking is mostly explained by concentration.** **X1c:** Spearman(Q, −HHI) = 0.81–0.95 and Spearman(Q, 1 − top share) = 0.77–0.91. Incremental information exists but is narrower than the pitch implies. However, **56 of 164 Q=1 cases have a largest-LP share < 50 %**, so a top-share screen misses a third of single-point-of-failure markets.
5. **A simpler overlooked baseline is close.** **X8:** "remove the LPs with the most capacity inside the sale's price range" matches exact worst depth at k=1 in 55/59 cases, but differs in quorum in **45/236 cases** and overstates k=2 depth by up to **62 %**.
6. **Short-horizon instability.** **X6:** after ~700 slots (~5 min), Q changed in **22/140** cells and by more than 1 in **7**. A single snapshot is a weak basis for a "certificate"; there is no time dimension yet.
7. **Threshold fragility.** **X9:** 34/236 quorums sit within 1 % of flipping. Only 1/236 is within model-error scale (1 bp), so the flips are real market sensitivity, not numerical noise. The UI does not show this margin.
8. **Fee/impact conflation.** ε includes the pool fee. In 2 %-fee pools every ε ≤ 2 % gives Q = 0, so the metric partly measures fee level. This is defensible as all-in cost, but it needs a fee-excluded mode for comparability.
9. **Code paths never exercised on live data:** locked positions (0/40 pools had any), limit-order attribution beyond small amounts (22/40 pools have orders; their share is tiny), Token-2022 transfer-fee *cap*, `sellY` pools where both tokens are long-tail.

## 4. Untested assumptions and claims

| # | Assumption / claim | Why it matters | Test |
|---|---|---|---|
| A1 | Low Q predicts future depth loss or price crashes (H3) | The whole value proposition | T1 |
| A2 | An address is an independent controller | Sybil splitting inflates Q; vault PDAs deflate it | T4, T5 |
| A3 | Withdrawal happens before the sale; no re-entry, no arbitrage | Q is stress, not race; unrealistic for small k? | T6 |
| A4 | A single pool is the exit | 40–90 % of a token's liquidity can sit in other venues (CoinGecko venue map) | T3 |
| A5 | Reference = active-bin price | Pool vs CoinGecko gaps up to ±2 % shift Q | T7 |
| A6 | Snapshot consistency (reads within ~2 slots) | Fast pools may change between reads | covered by reconciliation; add slot-pinned reads |
| A7 | No prior art for the dual reduction | Novelty language | T10 (lit. search) |
| A8 | Users need a quorum rather than a depth number | Product risk | T9 |

## 5. Experimental test plan

Priority = information gain × hackathon impact ÷ effort. "Done" items were executed in this audit.

| ID | Experiment | Method | Acceptance criterion | Effort | Priority |
|---|---|---|---|---|---|
| **T1** | **Predictive validity (H3)** | Snapshot collector every 15 min on a ~100-pool CoinGecko cohort for ≥ 5 days; outcome: depth decline ≥ 50 % or CoinGecko price drop ≥ 30 % within 24 h / 72 h. Nested logistic models: {depth, volume, age, volatility, HHI, top share} ± {Q, R₁/R₀}. Time-split, pool-clustered bootstrap. | Q adds ≥ 0.02 AUC (95 % CI excludes 0) over the HHI model **or** report a negative result | Collector 0.5 day; wait 5 days; analysis 0.5 day | **P0** |
| **T2** | Q time stability | Same collector; distribution of ΔQ per hour; show the margin-to-flip in the UI | Report median \|ΔQ\|/h; UI shows margin | Rides on T1 | P0 |
| **T3** | **Token-level, multi-venue quorum** | Union of all DLMM pools of a token (shared controllers), discretize CPMM/DAMM venues from CoinGecko-listed reserves as fixed capacity; compare pool-Q vs token-Q | Token-Q computed for ≥ 20 tokens; report how often pool-Q understates token resilience | 2 days | P1 |
| **T4** | Sybil-robust controller clustering | Cluster owners by funding source / shared fee payer (prior wallet-clustering research); recompute Q under clustered partitions | Non-vacuous Q interval on ≥ 30 % of pools, or documented absence of links | 2–3 days | P1 |
| **T5** | Vault/PDA controllers | Identify owning programs of off-curve owners; label (vault, strategy, launchpad) | ≥ 90 % of program-owned liquidity labeled | 0.5 day | P2 |
| T6 | Race realism | Historical: how fast do top LPs withdraw after large sells (Meteora Data API events)? | Distribution of LP reaction latency | 1–2 days | P2 |
| T7 | Reference sensitivity | Q under pool vs CoinGecko reference across cohort | Report fraction of cases where Q changes | 1 hour | P2 |
| T8 | Fee-excluded ε mode | ε on price impact only; compare cross-pool rankings | Ranking correlation reported; UI toggle | 2 hours | P2 |
| T9 | User value | 5–10 traders / LPs: given TVL+HHI vs Exit Quorum certificate, which changes a sizing decision? | ≥ 3 qualitative "would change my decision" | 1 day | P1 (pitch) |
| T10 | Prior-art search for the dual reduction | Interdiction-under-budget for parallel capacitated linear venues | Cite or claim "no prior found after X" | 0.5 day | P2 |
| T11 | Locked / limit-order heavy pools | Search the CoinGecko cohort via `getLbPairLockInfo` and limit-order-heavy pools; run the gate | Gate passes on ≥ 3 such pools | 0.5 day | P1 |
| T12 | Transfer-fee cap | Sale sizes beyond the Token-2022 max-fee threshold | Gate error ≤ 1 bp or documented conservative bias | 2 hours | P2 |
| T13 | Scale | 500-pool cohort with a dedicated RPC; runtime and failure rate | < 10 min, < 2 % failures | 0.5 day | P2 |
| done X1–X9 | Baselines, greedy, fee ablation, attribution, census, stability, brute-force k ≤ 2, in-range baseline, fragility | see §2–3 | — | — | — |

## 6. Unexplored directions most likely to produce a stronger result

1. **Token-level multi-venue Exit Quorum (T3).** This is the most CoinGecko-native and most differentiated direction. "How many controllers stand between you and an exit *anywhere*" needs CoinGecko's venue map and cannot be done from one pool's state. The dual reduction extends to parallel venues with shared controllers unchanged.
2. **Quorum dynamics (T1/T2).** A time series of R_k makes the claim testable, and shows liquidity flight before price moves if it exists. A negative result is still a publishable finding.
3. **Clustered controllers (T4).** This is where the user's prior wallet-clustering research becomes useful. Report Q under defensible ownership hypotheses, not identities.
4. **Margin-aware certificates.** Report the size/ε region where Q is stable, not a single integer.

## 7. Competing approaches and baselines (status)

| Baseline | Tested | Result |
|---|---|---|
| Largest sell-side liquidity removal (dashboard-style "largest LPs"; ranks by capacity on the sale's side at bin prices, not total position value) | X1 | Overstates resilience in 51 % of cases (this cohort); panel: 38 of 116 pools at $2,000 / 5 %, 20:30 UTC Dec 4 (`reports/panel-study.md`; 38 of 117 in the 18:30 UTC Dec 3 cycle) |
| Greedy marginal removal | X2 | Matches 97 % (this cohort); panel: 116 of 116 pools, same cycle, and > 99.4 % of snapshots in every cell over 31 cycles. No guarantee; cheap. **Ship as cross-check, keep dual as certificate** |
| In-range capacity ranking | X8 | Differs in 19 % of quorums on this cohort; on the panel (`reports/panel-study.md`, 120 pools with Q 1–10 at $2,000 within 5 %) it matched the exact Q in 119 |
| HHI / top-LP share screens | X1c | Strong rank correlation; misses 34 % of Q=1 cases |
| Shapley / Banzhaf LP contribution | not run | Answers a different question (attribution, not failure sets) |
| Kaiko / Birdeye depth-at-x% | not run | Equivalent to R₀; no withdrawal dimension |

## 8. Hackathon readiness

| Requirement | Status |
|---|---|
| Meaningful CoinGecko use | ✓ discovery (Pro megafilter), USD valuation, market reference, venue map. Should become stronger with T3 |
| Meaningful Solana use | ✓ direct program-state reads, SDK verification |
| Built after Dec 1 | ✓ all commits dated 2026-12-02 |
| Working app | ✓ local only |
| Public repo | ✗ no remote |
| Deployed URL | ✗ needs host + RPC with `getProgramAccounts` (Helius/Triton) |
| 3-minute video | ✗ |
| Demo narrative | ◐ strongest live pair found: **SPCX/ANT vs SPCX/SOL**, same token, CoinGecko reserves $450.8K vs $453.4K, Exit Quorum **1 vs 61** for a $2K sale at 5 % |
| README / .env.example / attribution | ✓ |
| Tests beyond engine | ◐ no tests for attribution, fee model or transfer fees (the Token-2022 bug would have been caught) |

> **Update (2026-12-03, evening).** This table is as of Dec 2. Public repo: ✓ https://github.com/stevef210/taildrop. Deployed URL: ✓ https://taildrop-vlsp.onrender.com (free Render instance; dedicated RPC since 23:26 UTC Dec 3). Tests beyond the engine: ✓ model, fee, transfer-fee, attribution and route suites (308 tests on Dec 3; 393 on Dec 4 at 07ba5f5). The demo narrative now leads with the BTC/SOL same-pool contradiction ([SUBMISSION.md](SUBMISSION.md) Demo script); SPCX/ANT vs SPCX/SOL is no longer used. Video and the other remaining items are tracked in [JUDGE_PREP.md](JUDGE_PREP.md) §4.

## 9. Prioritized roadmap

| Order | Task | Acceptance criterion | Depends on |
|---|---|---|---|
| 1 | ~~Start the snapshot collector now (T1/T2)~~ **Running since 2026-12-03 00:11 UTC** — see §10 | Running on ≥ 100 pools, data persisted | Dedicated RPC recommended |
| 2 | Regression tests for model layer (fees, transfer fee, attribution, partitions) from saved snapshots | Tests fail on the old Token-2022 constant | — |
| 3 | UI honesty fixes: margin-to-flip, greedy cross-check, rename "bounds" to "attribution scenarios" until T4, fee-excluded toggle | Each visible in the pool view | — |
| 4 | Token-level multi-venue quorum (T3) | ≥ 20 tokens, comparison table | 2 |
| 5 | Deploy + public repo + video around SPCX/ANT vs SPCX/SOL | Public URL loads a pool in < 10 s | 3 |
| 6 | T1 analysis (after ≥ 5 days of data): `npx tsx scripts/collector-eval.ts` | AUC delta with CI, or negative result written up | 1 |
| 7 | Clustering (T4), lock/LO-heavy gate (T11), prior-art note (T10) | as in §5 | — |

---

### Short audit prompt (for re-running this review)

> Audit Exit Quorum. Separate (a) verified, (b) implemented but unvalidated, (c) claimed but untested. For each claim, cite the test that verifies it or run one now. Compare against greedy removal, largest-LP removal, in-range ranking and HHI/top-share screens on a live CoinGecko cohort. Check protocol fidelity against the Meteora SDK, time stability of Q, and threshold fragility. Report defects found, then a prioritized test plan (method, acceptance criterion, effort) and a hackathon-readiness table.

## 10. Collector (T1/T2) — status and pre-registered analysis

**Running** (`scripts/collector.ts`, detached process; state in `data/collector/status.json`, log in `data/collector/collector.log`). Started 2026-12-03 00:11 UTC.

- **Panel:** 200 Meteora DLMM pools from the CoinGecko megafilter (reserve $10K–$2M, majors excluded, sorted by 24h volume). It was frozen at start in `data/collector/panel.json`, so the outcome cannot influence which pools are observed.
- **Cadence:** 30 min. Each row records:
  - the pool's chain state, HHI and top-1/top-3 shares;
  - R_k for k = 0…10, in token units and USD, at ε ∈ {2, 5, 10}%;
  - Q and margin-to-flip at $500, $2K, $10K and $50K, plus the naive k = 1, 2 baseline;
  - CoinGecko price, volume, reserve, 24h change, FDV and market cap.

  Output is append-only JSONL, one file per UTC day. A restart resumes the same panel.
- **Pilot cycle** (100 pools, `data/collector/pilot/`): 100/100 pools read in 417 s, 0 errors, 237 public-RPC retries. Q at $2K and 5% was 0 for 16 pools, 1 for 16, 2 for 10 and ≥ 20 for 18, so there is enough spread to test.
- **Why 200 pools at 30 min instead of 100 at 15 min — a power check.** `scripts/collector-eval.ts` was run on synthetic panels with a planted effect: low Q raises the hazard of a depth collapse 10×.
  - With 100 pools over 5 days, the test-set ΔAUC was +0.054. The 95% pool-clustered CI was −0.08…+0.17, wide enough that the effect would be reported "not shown".
  - The binding constraint is the number of independent pools, not sampling frequency. The panel was doubled, and the cadence relaxed to keep each cycle (≈ 14 min on the public RPC) inside its slot.
  - Even at 200 pools, a modest real effect may come out inconclusive. That result will be reported as such, not as evidence of no effect.
- **Pre-registered analysis** (fixed in `scripts/collector-eval.ts` before any outcome data):
  - **T2:** the share of consecutive cycles in which Q changes, median and p90 |ΔQ|/h, and the share of observations with margin < 1%.
  - **T1 samples:** one per pool per hour. The outcome is that R₀ (USD, ε = 5%) halves, or the CoinGecko price falls ≥ 30%, within 24 h or 72 h.
  - **T1 models:** a ridge logistic base model {log depth, log volume, log reserve, HHI, top-1 share, |24h change|} against the same plus {log Q@$2K, R₁/R₀}. The first 60% of time trains and the last 40% tests. The CI comes from 1,000 pool-clustered bootstrap replicates.
  - **Pass:** ΔAUC ≥ 0.02 with a CI that excludes 0.
- **Operational risks:**
  - The machine sleeping or rebooting stops collection. Check `status.json` → `at`, and restart with the command below.
  - The public RPC throttles: a cycle that overruns is logged and the next starts immediately.
  - Gaps simply drop samples. Each horizon only uses fully observed windows.

**Schema 2 (from 2026-12-03 00:4x UTC).**
- Pool rows add CoinGecko composition, buy/sell volume, multi-window activity, chain reserves and −2% marginal depth.
- Token rows (`tokens-*.jsonl`, every 6 h) add GT score, holders, top holders and CEX/DEX ticker ±2% depth.
- Non-DLMM pools are skipped: CoinGecko's `meteora` id also covers Dynamic AMM pools, 9 of 200 in this panel.
- The T1 base model now includes CoinGecko's own signals: GT score, holder count, top-10 holder %, holder value / depth, realized volatility from hourly OHLCV, and sell/buy ratio. GT score alone is reported as a reference model.
- These additions were made before any outcome window had elapsed.

```
npx tsx scripts/collector.ts --panel 200 --cadence 30      # (re)start; resumes frozen panel
npx tsx scripts/collector-eval.ts                           # T1/T2 report → reports/collector-eval-*.md
```

## 11. Follow-up results (2026-12-03)

### T11 — locked and limit-order-heavy pools

- **Locks are unused on this panel.** None of the 191 DLMM panel pools has any locked liquidity, and none of the 320 positions in the four captured fixtures has `lockReleasePoint` set at all, expired or not. So the zero is real, not a detection failure. The lock path (locked → fixed capacity) stays unexercised on live data, and on this panel it has no effect on any result.
- **Limit orders are common:** 66 of 191 panel pools have resting limit orders. The gate was run on the three with the most (ANSEM/SOL 25, xSOL/USDC 20, HYPE/USDC 17): **6/6 pass**, shares reconcile exactly, 100% attributed, 150 SDK quotes, max relative error **5.2 × 10⁻⁸** (`reports/gate-2026-12-03T02-40-38-199Z.md`). Together with the ZEC/USDC regression fixture, limit-order attribution is now checked against the protocol on four pools.

### T3 — token-level vs pool-level quorum

`scripts/token-quorum.ts` on 25 distinct panel tokens that trade on at least two modeled venues (ε = 5% all-in, CoinGecko USD reference; `reports/token-quorum.md`). Token Q merges every venue a seller can route to. Up to six DLMM pools are read exactly from chain, and an address providing liquidity in several pools counts once. Other AMMs are constant-product approximations from CoinGecko balances, either unable to leave or one withdrawable controller per venue. Launchpad curves and proprietary AMMs are excluded.

- **Rerun on Dec 3, 17:48 UTC, after a defect fix (§14).** The first run approximated every non-DLMM venue as a constant-product pool from CoinGecko balances. For concentrated-liquidity venues (Raydium CLMM, Orca) the balance ratio is not the price, and some approximations sat up to 3× above the market, where they counted as depth. Approximations more than −3 % / +0.5 % from the token's CoinGecko price are now excluded. The numbers below are from the rerun, which is also 15 hours later, so markets moved too; the first run's figures (23/25 raised, median 4.15×) overstated the redundancy.
- **The single pool understates resilience for most tokens.** At $2K, merging DLMM pools alone raises Q in **21/25** tokens; adding other venues also raises it in **21/25**. At $10K: 18/25 and 21/25. The median all-venue depth is **2.06×** the panel pool's depth at both sizes. Q cannot fall by construction (more venues only add depth), so the zero "lower" cases are a consistency check, not a finding.
- **Pool counts are not independent.** In **17/25** tokens at least one address provides liquidity in several of the token's DLMM pools (up to 41 for HYPE). Counting pools, or adding pool-level quorums, would double-count them.
- **Where the pool is fragile, the token is too.** All four tokens whose panel pool has Q ≤ 1 at $2K (Warren, Jellykit, FIGHT, CLOUD) keep the same Q across every venue in every scenario: Warren and Jellykit 0, FIGHT and CLOUD 1. One controller breaks the exit wherever the sale is routed.
- **Coarsening (added after deploy).** A merged token market can hold ~30,000 price levels, and solving it blocked a 0.1-CPU host long enough to fail its health check. Levels priced more than 10% below the discount threshold are now rounded *down* onto a 0.1% grid. That can only lower depth for every coalition, so token-level Q is conservative. On the four captured pools at ε = 2/5/10% and k ≤ 7, the worst depth error is 0.03% (`tests/token.test.ts`). The first run was computed before this change, without coarsening; the rerun uses it.
- **Caveats.** The token view assumes optimal routing across pools in a static snapshot. Constant-product approximations ignore the shape of concentrated-liquidity venues and use CoinGecko balances, which lag the chain by a few percent (§11, composition). Non-DLMM LP ownership is unknown, so the two all-venue scenarios bracket it rather than measure it. Coverage depends on CoinGecko's top-20 venue list. For STONK only 3% of reserves are modeled, because its main venue is a launchpad curve.

### Composition check (CoinGecko vs chain)

The −18% SI composition gap was hypothesized to be withheld Token-2022 transfer fees. `scripts/composition-check.ts` found **0 withheld fees** in both Token-2022 reserves (SI, ANT), and the gap did not reproduce (CoinGecko +4.1% vs the reserve). Bins hold 1–2% less than the reserve accounts, most likely unclaimed fees. Details in [COINGECKO.md](COINGECKO.md).

### Robustness and ε basis (from §3 items 3, 7, 8)

Each pool analysis now reports the sale-size interval over which Q holds, Q at ε ± 1 pt, a greedy cross-check (greedy can only overstate depth; the exact curve is a lower bound on it at every k), and the min–max of Q across the four attribution scenarios. The UI no longer presents those scenarios as "bounds". ε can be measured on price impact only (fees excluded), which removes the "every ε ≤ fee gives Q = 0" artifact. All of this is covered by `tests/model.test.ts`, which pins the model to SDK quotes captured from four live pools (including a Token-2022 transfer-fee pool and a limit-order pool).

## 12. Response to the judge review (2026-12-03)

An external-style judge review asked for a real matched-market comparison with a reproducible "why", narrower exactness claims, a check that the optimizer cannot pick bins the swap would not reach, downloadable certificates, and a landing page that shows a result at once. Status of each item:

| Review item | Done | Evidence |
|---|---|---|
| Two real markets, same liquidity, different verified Q, with the reason | Yes (dated) | `scripts/matched-markets.ts` → [matched-markets.md](../reports/matched-markets.md): 24 pairs in 190 panel pools with CoinGecko reserve and depth within 15 %, both able to take $2,000, fragile Q ≤ ⅓ of the other in **every** shared collector cycle (9 cycles). Top: tOpenAI/USDC Q = 1 vs ANT/SOL Q = 43. `scripts/explain-pair.ts` gives the mechanism; on BTC/SOL vs baton/SOL (HHI 517 vs 749, Q 2 vs 9) one BTC/SOL LP holds 14 % of all liquidity but 81 % of the in-band capacity. |
| Separate "model exact", "SDK verified", "protocol certified" | Yes | `status` in every analysis; UI Verification panel; README, METHOD, SUBMISSION and the Method page now scope "exact" to the model. Protocol certification is stated as not claimed. |
| Can the optimizer pick bins the swap can't reach? | Checked: no | `coverage.traversalViolations` counts bins whose net price rises along the swap's bin-id order. 0 on all four fixtures (test) and on 60 live panel pools × both directions, 56,540 bins (`scripts/traversal-check.ts`, [traversal-check.json](../reports/traversal-check.json)). If it were ever non-zero, "model exact" is reported false and depth is an optimistic bound. |
| Exit Certificates | Yes | `/api/certificate/:pool`, "Download Exit Certificate" in the pool view; `scripts/verify-certificate.ts` re-derives the curve, Q, witness, bound and k ≤ 2 brute force with `src/verify/independent.ts` (no engine imports) and checks the recorded SDK quotes. Live BTC/SOL certificate: 14/14 checks, 2,628 two-LP coalitions brute-forced. Tests: the independent dual equals the engine on every fixture, side and three ε; edited certificates fail. |
| Landing page shows a result first, splits Q = 0 from Q = 1 | Yes | Real pair from `/api/featured` above the scan; tiles count Q = 1 and Q = 0 separately; "largest-LP stress test misses the worst case" tile renamed. |
| Snapshot slot integrity | Partly | Each read records its slots; the certificate checks that they span ≤ 150 slots (the reads checked so far span 1–4). Reads are not pinned to one slot (RPC `getProgramAccounts` cannot be), so the reconciliation check (§3) remains the consistency guarantee. |
| Limit orders as cancellable | Already | Limit orders are attributed to their owner and removed in counterfactual SDK states (§11 T11). |
| Uncertainty bounds | Already | Sale-size interval for Q, Q at ε ± 1 pt, scenario spread, greedy cross-check (§11). |
| Lock-expiry curve | Yes (later, §13) | Built after this review as a schedule per pool (`src/locks.ts`). Still no panel pool has locked liquidity on the sale's side, so it is exercised only on synthetic locks in tests. |
| Robust position capacity | Yes | R_k in USD for k = 0…5 in the pool view. |
| Minimum withdrawn capital | Yes | `src/engine/capital.ts`, exact (knapsack per dual breakpoint, Pareto-front DP); equals exhaustive enumeration on 1,000 random markets (`tests/capital.test.ts`), exact on all four fixtures. A first depth-first branch-and-bound version could not close the gap on ZEC/USDC in 200 M nodes (strongly correlated costs and weights) and its best answers were 0.02–0.45 % too high; the DP solves it with 2.7 M states. In certificates; the verifier checks feasibility and cost, not optimality. |
| Redundancy premium | Yes | Token view: worst-case depth after the worst 1, 2, 3 exits per scope and the difference to the pool alone; LPs tracked across DLMM pools. |
| Quorum surface | Already | The quorum map (10 tolerances × 16 sizes). |
| Cohort study | Partly (later, §13) | Panel method study (`reports/panel-study.md`) and the panel reinforcement and Nexus study (`reports/reinforcement-study.md`, `reports/nexus.md`). |

**Certificate check counts grew with the verifier.** The 14/14 above is the first verifier. It became 16 checks when the SDK results at the decisive Q−1 and Q states were added (METHOD §4, step 4), and 19 when the Strengthen reinforcement checks were added (step 5, §13). A newer count reflects added checks, not a different result.

**Matched pairs move with the market.** The pairs above are as of the 04:00 UTC cycle ([snapshot](../reports/matched-markets-2026-12-03T0400.md)). Re-run at 14:30 UTC, ANT/SOL had lost a third of its depth and BTC/SOL and baton/SOL had drifted apart, so neither pair qualified any more; 18 other pairs did, over 10 cycles (top BMT/USDC Q = 1 vs FLOAT/SOL Q = 23). The landing page shows the current report and states its cycle. Findings are therefore quoted with their cycle, never as standing facts about a pool.

**Collector gap.** The collector stopped after the 04:00 UTC cycle on Dec 3 (the host slept, then rebooted) and was restarted at 14:54 UTC; cycles 04:30–14:00 UTC are missing. T1 uses whatever cycles exist and will report the gap.

## 13. Strengthen, lock expiry, market run, Nexus (2026-12-03, later)

Added after §12: TailDrop Architect (least locked liquidity so a sale survives any k withdrawals, METHOD §4c), a lock-expiry schedule, market run (share of supply that can leave), a panel reinforcement study and Nexus (owners shared across pools). This section records what each establishes and what it does not, in the same terms as §2–§4.

### Verified

| Claim | Evidence | Status |
|---|---|---|
| The reinforcement program is exact for the model, not a relaxation | Added liquidity is fixed capacity, so R_k after reinforcement is a minimum of affine functions over the same breakpoints (candidate bins have net price ≥ τ and add none); R_k ≥ q iff every constraint holds. METHOD §4c | Derivation; checked below |
| The LP solver returns optimal, certified answers | 300 random covering programs: primal and dual objectives match and the dual is feasible (`tests/architect.test.ts`); infeasible and degenerate cases handled | Verified |
| Each answer actually works | Every optimum is re-checked by recomputing R_k on the reinforced market; on 400 random markets also by exhaustive enumeration; 0.1 % less capital in the same proportions fails | Verified (tests) |
| Each answer works on live pools | Panel study: all **2,685** answers that needed capital (189 pools × 3 sizes × 3 ε × k = 1…3) re-checked on the reinforced pool; live API on BTC/SOL, tOpenAI, BMT at several ε, sizes, references and ε bases | Verified |
| Least cost, independently | Exit Certificates carry the LP's dual weights; `scripts/verify-certificate.ts` recomputes D_k(λ) without the engine and checks weak duality (no placement in the candidate bins costs less). Live BTC/SOL and tOpenAI certificates: 19/19 checks. Tests: an inflated cost, a smaller allocation and a candidate below τ each fail | Verified |
| Lock schedule behaves as it must | Synthetic locks on the 4 largest positions of each fixture: releases ordered, R_0 unchanged, R_k (k ≥ 1) non-increasing, nothing locked after the last release (`tests/locks.test.ts`) | Verified on synthetic locks only |

### Assumptions, not tested

1. **The added liquidity stays.** Architect assumes the new position cannot be withdrawn before the sale (for example a Meteora position with a lock release point after it). Whether a provider would lock it, and for how long, is outside the model.
2. **Deposit feasibility.** Cost is the quote inventory one unit of sale capacity needs at each bin's price and fee mode. A deposit into the active bin may also need the sold token in the bin's current ratio; a position spans at most 70 bins (`positionsNeeded` is reported). Neither is costed.
3. **The provider's cost is not the inventory.** Price risk, impermanent loss and the opportunity cost of locked capital are not modeled. "$1.2K" is inventory placed, not what it costs anyone.
4. **Band restriction is a design choice.** Only bins within the tolerance are candidates (floor = 1). Bins below τ would make some answers cheaper (surplus from better bins pays for them), and without a floor the program prefers near-worthless bins; the choice is stated with each answer.
5. **Static world.** As for Exit Quorum: no re-entry, arbitrage or new orders during the sale; existing LPs stay unless they are among the k who withdraw.
6. **Lock dates are approximate** for slot-based pools (0.4 s per slot), and everything except the lock state is held at the snapshot.
7. **Market run** uses CoinGecko market cap (or FDV) to estimate circulating supply, and covers this pool only; it is a ratio, not a forecast of a run.
8. **Nexus** uses address-level owners and each owner's *solo* withdrawal (M = 1 − E({i})/E(∅)); owners acting together, or one entity behind several addresses, would make it worse. Off-curve addresses are flagged: they have no private key and may be program vaults acting for many depositors; which program, if any, can withdraw for them is not checked.

### Not established

- That anyone wants, or would pay for, protected liquidity. The study shows what it would take, not that it is worth doing.
- That a reinforced pool would behave as modeled in a real exit (no on-chain test was run, as for everything else here).
- Whether the cheapest placement is also the most robust when prices move (the optimum is usually one bin, 86 of 94 cases at $2,000 / 5 %, which is the least diversified choice).

### Defects found while building this, and fixed

| Defect | Fix |
|---|---|
| With a candidate floor at 0.5 τ the program put liquidity in the farthest allowed bin: cheaper per unit, but it sells far below the reference | Candidates restricted to the tolerance band by default; the floor is reported and the assumption stated |
| The Meteora SDK's "insufficient liquidity" answer was recorded as a missing quote, so a decisive state with depth 0 was "not confirmed" and the tOpenAI certificate failed one check | That SDK answer now counts as "cannot fill" (depth 0); any other SDK error still leaves the state unconfirmed |
| The scan tab showed "Exit Quorum 0" before any scan, readable as Q = 0 | Shows "not scanned" until the scan runs, then progress |
| Per-bin cost chart started its y-axis at 0, hiding differences between bins; Strengthen table clipped in the panel; "below spot" did not say it is net of fees | Fitted axis (labelled as not from zero), compact table, net-of-fees wording |

### Dependency audit (`npm audit`, 2026-12-03)

Every advisory is in the Solana / Meteora SDK dependency tree; none is in TailDrop's own code. `npm audit fix --force` would downgrade `@solana/spl-token` to 0.1.8 and break the SDK, so it was not used. After the changes below: **9 reported (3 moderate, 6 high)**, from three root causes:

| Package (path) | Advisory | Reachable from TailDrop? | Action |
|---|---|---|---|
| `uuid` < 11.1.1 (`@solana/web3.js` → `jayson`) | missing bounds check in v3/v5/v6 with a caller buffer | No: jayson only calls `v4()` | **Fixed**: `overrides` pins jayson's `uuid` to ^11.1.1 (same CommonJS `v4` export); live RPC calls checked |
| `stream-json` ≤ 3.5.0 (`@solana/web3.js` → `jayson`) | DoS on crafted nested JSON, prototype pollution in its Assembler | No: web3.js loads only `jayson/lib/client/browser`, which requires `uuid` and `generateRequest`; stream-json is used only by jayson's server-side stream parser | Not overridden: the fixed 3.x is ESM-only with different module paths, so forcing it would break jayson's `utils.js` if anything ever loaded it |
| `toml` ≤ 5.0.0 (`@meteora-ag/dlmm` → `@coral-xyz/anchor`) | prototype pollution and DoS in `toml.parse` | No: only Anchor's workspace loader (`Anchor.toml`) parses TOML; TailDrop never touches it, and no outside input reaches it | No upstream fix. TailDrop's own unused direct dependency on `@coral-xyz/anchor` was removed |
| `bigint-buffer` (`@solana/spl-token` → `@solana/buffer-layout-utils`) | buffer overflow in the native `toBigIntLE` | Only if the native addon builds; locally it does not and the pure-JS fallback runs. Its inputs are fixed-size slices of on-chain account data decoded by `buffer-layout` | No upstream fix. Low exposure; the server is read-only and holds no keys |

The remaining moderates and highs are the dependents of these packages (`jayson`, `web3.js`, `spl-token`, `anchor`, `dlmm`, …), counted again by `npm audit`. The server takes only pool or mint addresses and a few numeric and enum parameters from users, parses addresses as Solana public keys, signs nothing, and holds no secrets other than the CoinGecko key (and the RPC URL, if it carries a provider key) in its environment.

## 14. Change attribution, quote asset dependency, Liquidity Passport (2026-12-03, evening)

Three additions after §13 (METHOD §4d–§4f), none needed for the core claim. Recorded in the same terms.

### Verified

| Claim | Evidence | Status |
|---|---|---|
| The change split is exact | Shapley parts over 8 mixed states add up to the observed change in every R_k by construction; on 189 live pools the largest residual is 4 × 10⁻¹⁶ of R_0 (`reports/change-study.md`) | Verified |
| Mixed states are faithful | A snapshot mixed with its own copy reproduces every R_k to 1e-9 on all fixtures, in all 8 combinations (`tests/attribution.test.ts`) | Verified |
| Each synthetic change goes to the factor that made it | Worst LP withdrawn (with pro-rata bin payout) → LPs, and that LP's own effect equals the change, both to 1e-5 (floor rounding of one raw unit per rebuilt bin); variable-fee change → fees only; half a bin traded away → market only; two changes at once add up (21 tests) | Verified on fixtures |
| Snapshot history keeps what it should | Round trip identical; a second read within 10 minutes is skipped; only the newest 48 kept; baselines listed and never pruned; non-pool addresses refused without touching the file system (`tests/history.test.ts`) | Verified |
| The route bound is conservative | On 40 random two-leg markets, with and without LPs present in both legs, the bound is never above the brute-force worst case over every coalition on the same tolerance grid, and is exact with no withdrawals; with an unlimited second leg it equals the pool alone (`tests/route.test.ts`, 43 tests) | Verified on synthetic markets |
| Passports conform to their schema and repeat the certificate | Passports from every fixture, with and without USD prices and live context, validate against `docs/passport.schema.json`; quorum, worst-case depth, slots and certificate digest match the certificate; the digest changes when a number is edited. Live BTC/SOL and MET/JUP passports validate (`tests/passport.test.ts`) | Verified |

### Assumptions, not tested

1. **Swaps conserve each share's value.** Mixed states value an LP share at its conserved `P·x + y` with the token mix of the market snapshot. Protocol fees taken from swaps, and composition fees on deposits, change share value slightly; they land in the market part.
2. **Factor boundaries are a choice.** Limit orders and lock state go with the LPs; the clock goes with the fees. A different split would move amounts between parts, not change their sum.
3. **The route's second leg** uses the quote token's DLMM pools (up to four largest, exact) and other AMMs approximated as constant product, each one controller. Pools beyond the four largest, proprietary AMMs and launchpads are left out (understates depth). Redemption, unwrapping and bridges are not modeled.
4. **Leg 2 reference** is the quote token's CoinGecko price.
5. **Passport context** (reported reserve, venue coverage) is CoinGecko's at generation time; the change section depends on which earlier snapshot the server kept.

### Not established

- Why anyone traded or moved liquidity. Attribution describes two states.
- That the collector's patterns are caused by what their names suggest. They are thresholds on derived numbers (§4d), not attributions, because the collector keeps no snapshots.
- That the route bound is tight. It is a lower bound on depth; how far below the true worst case it sits was not measured on live pools.
- That anyone will consume the passport format. It is versioned and schema-checked, not adopted.

### Defects found while building this, and fixed

| Defect | Fix |
|---|---|
| **Token view: phantom depth from concentrated-liquidity venues.** Constant-product approximations from CoinGecko balances put Raydium CLMM / Orca levels up to 3.3× above the market (MU) or 25 % above (JUP), where they counted as depth. The token-level study's median all-venue depth fell from 4.15× to 2.06× the pool after the fix (with 15 hours of market change in between) | Approximations whose first net price is outside −3 % / +0.5 % of the token's CoinGecko price are excluded, with the reason shown (`CPMM_BAND`, `src/token.ts`); `reports/token-quorum.md` rerun and §11 T3 and SUBMISSION updated |
| A first attribution design valued mixed-state bins per share from the market snapshot alone, which amplified rounding when a bin's remaining supply was tiny; a pure value-per-share rule broke the identity on real bins | Hybrid: exact per-share reserves where the market snapshot's bin holds at least the LP supply, conserved value per share otherwise |
| Each LP's own effect first left its bins un-rebuilt, so withdrawn liquidity became unattributed fixed capacity | The LP is swapped in from the other snapshot and its bins rebuilt (`swapOwner`) |
| **Cohort scan row: "Unexpected token '<', "<!DOCTYPE "… is not valid JSON".** Seen on the live site (STONK / SOL, the 15th pool of a scan over the public RPC). An upstream answered a request with an HTML page and HTTP 2xx; web3.js and the CoinGecko client parsed it as JSON and failed with no retry. The same pool analyzed fine minutes later | The RPC wrapper and the CoinGecko client treat an HTML body as transient: retried with backoff like a 5xx; if it persists, the error names the service in plain words ("Solana RPC returned a web page instead of JSON … set RPC_URL"). The browser client gives a readable message if the host itself returns a page (cold start, restart). Tests: `tests/upstream.test.ts` |
| **"SDK verified" failed on dust.** On MET / JUP (`EoFt…`, JUP sold) the worst three LPs hold almost everything: what is left is 99 bins of 0.7–1.5 raw units each (R₃ ≈ 0.0001 JUP). There the SDK pays 121 raw units where the continuous model says 153, a 27 % "error" that is the program moving whole units (output rounded down, input and fee rounded up). Four such quotes made the whole pool "not SDK verified", although all 23 others matched to 3 × 10⁻⁷ and the decisive checks agreed | Each quote now carries an integer-rounding allowance: per bin crossed, 2 raw quote units plus 2 raw sold units at that bin's price, plus one raw unit for the floored input (`roundingAllowance`, `src/validate/sdk.ts`). A quote passes within max(10⁻⁴ relative, allowance). Quotes whose allowance exceeds 10⁻⁴ are *dust*: counted apart (`status.dustQuotes`), shown as such in the panel, and kept out of the max error, which now measures the model where integer rounding cannot hide an error. The certificate verifier re-derives the allowance with its own code (`quoteRoundingAllowance`, `src/verify/independent.ts`). Normal-size quotes are held to 10⁻⁴ as before. Live MET / JUP certificate: 19 / 19 (27 quotes, 4 dust). Tests: `tests/sdk-tolerance.test.ts` (15) |

## 15. External source-code audit: issue register TD-01 … TD-17 (2026-12-03, night)

An outside reviewer audited the source and filed seventeen issues. Each P0 issue below has a regression test that fails on the old code and passes on the new.

| ID | Finding | Resolution | Test |
|---|---|---|---|
| TD-01 (P0) | **Price-scale dependence.** A bin within an *absolute* 1e-12 below τ counted as at τ, and quantity tolerances had an absolute 1e-12 floor. A pool quoted around 1e-11 had its whole ladder treated as "at τ": rescaling a synthetic market by 1e-11 moved R₁ from 55 to 100 and Q from 1 to 2 | Tolerances are relative everywhere: `p ≥ τ(1 − 1e-12)`, `tol = 1e-9·q` in the engine, minimum-capital solver, Architect and independent verifier. The dual's bin weight `1 + λ(p − τ)` is dimensionless, and values below 1e-12 are read as 0: at its own breakpoint a bin's weight is exactly 0 but evaluated to ~1e-16, which the old absolute floor had hidden as a phantom depth of ~1e-14 units. A zero sale size now gives Q = ∞ and infinite capital | `tests/scale-invariance.test.ts`: engine depth, dual curve, Q and the verifier at price scales 1e-18 … 1e12 on 60 random markets, plus the audit's case |
| TD-02 (P0) | **SDK disagreements excluded by notes.** "SDK partial fill, engine full fill" and "engine insufficient, SDK full fill" carried a note and `relError = null`, so they dropped out of `sdkVerified`; the certificate verifier skipped any quote with a note | Every quote has an explicit verdict: agree, boundary (fill and no-fill differ only within integer rounding of the capacity edge: 2 raw sold units per bin plus the input floor), disagree, or error. `sdkVerified` requires every verdict to be agree or boundary, and the status counts `quoteDisagreements`, `quoteErrors` and `boundaryQuotes`. The verifier judges every recorded quote, noted or not; a missing SDK quote is unverified. The gate counts verdicts | `tests/sdk-tolerance.test.ts`: partial fill, engine-insufficient, SDK error, capacity edge, both-insufficient |
| TD-03 (P0) | **Locked liquidity became withdrawable in the token view.** Locked DLMM capacity was a level with `owner: null`, and the "every venue withdrawable" scenario turned every owner-null level into a `venue:` controller | Each level carries its provenance (`kind`: position, locked, venue). Locked capacity stays fixed in every scenario; only approximated venues become controllers | `tests/token.test.ts` |
| TD-04 (P0) | **Inconsistent snapshot used after retries.** When no read reconciled, `loadPoolSnapshot` returned the last one, and a bin whose position shares exceeded its supply over-attributed its reserve (sum of withdrawable amounts > the bin) | The loader keeps the least inconsistent read (fewest over-attributed bins, then fewest mismatched). The model divides by max(supply, Σ shares), so attribution never exceeds a bin's reserve. `status.snapshotConsistent` and the coverage panel say when a read did not reconcile | `tests/model.test.ts`: a duplicated position (a torn read) leaves every bin's capacity at or below the consistent read's |
| TD-05 (P0) | **Panel observation count 2,643 > 191 × 13 = 2,483.** Two early cycles (00:30 and 01:30 UTC) were collected twice during a collector restart: 162 duplicate pool × cycle rows | The study keeps one row per pool and cycle (newest schema, then latest timestamp), pads method curves with their last value, uses the latest *complete* cycle for the per-cycle table, and reports conditional and unconditional miss rates with pool counts. METHOD §5 restated: 3,544 snapshots (≤ 191 × 19); the largest-LP test misses 6.4 % of breakable snapshots (108 / 1,691), 3.0 % of all, in 41 of 191 pools (Dec 3 run; the Dec 5 regeneration over 8,092 snapshots gives 6.0 %, 242 / 4,008, and takes rates over comparable observations only, not over all snapshots) | `reports/panel-study.md` |
| TD-06/07 (P1) | **Route bound presentation; "Q = 0" when no settlement venue exists** | No modeled venue gives `noSettlementRoute` with a null quorum and the message "not a quorum of 0". A computed route quorum is labeled a conservative bound (shown "≤ Q"), in the page and the passport | `tests/route.test.ts` |
| TD-08 (P1) | **Impact basis not passed to change attribution** | `attributeChange` takes `epsBasis` and uses the same τ rule as the pool page (`thresholdFor`) | `tests/attribution.test.ts` |
| TD-09 (P1) | Research inputs | The reinforcement and change studies already rerun offline from cached snapshots (`data/study/<stamp>/`); the panel study reads the collector JSONL. **Publication decision (Dec 4), after reading CoinGecko's API Terms (version of 5 Sept 2025):** §6.2 does not allow duplicating, reproducing, storing or deriving from CoinGecko Data unless expressly permitted, §4.1.6 bars redistribution, and §6.1.1 asks for cached data to be refreshed at least every 24 h. So neither the collector JSONL (it carries CoinGecko prices, reserves, volumes, holders and tickers) nor `data/study/*/coingecko.json` will be published. The chain snapshots (`data/study/*/snapshots.jsonl`, decoded Solana program state, no CoinGecko fields) can be published as a release asset. With them, the study parts that work in token units can be rerun from a clone; USD conversions need the reader's own CoinGecko key. Not published yet | — |
| TD-10 (P1) | **Architect capital scope** | Stated: capital is the quote liquidity placed in bins; rent, the lock mechanism, opportunity cost and impermanent loss are not priced (reinforcement study, METHOD, SUBMISSION) | — |
| TD-11 (P1) | **Best single bin as a baseline** | Added. For $2,000 within 5 % and k = 1, the cheapest single bin that meets the target alone is within 1 % of the optimum in **94 of 94** cases. Against that rule Architect saves nothing on this panel; its value is the exact guarantee and its certificate. METHOD and SUBMISSION now say so | `reports/reinforcement-study.md` |
| TD-12 (P1) | **Certificate verifier: witness uniqueness, finite checks** | Witness indices must be distinct, integral and in range (a repeated index used to count one withdrawal twice). A domain check runs first: sale, τ, ε, prices, capacities, bin indices and the depth curve must be finite and in range, or verification stops | `tests/certificate.test.ts` |
| TD-13 (P1) | **Token-2022 fee cap** | The flat-rate fee stays (conservative: it can only understate depth). `status.transferFeeCapBinds` flags a sale whose fee would exceed the token's cap, and the page then calls depth and Q conservative bounds instead of exact | `tests/model.test.ts` |
| TD-14 (P1) | **Heavy computation on the main thread** | Unverified pool analyses run on the worker thread from the encoded snapshot (the history's format), with a fallback to the main thread. Locally, health checks answered in ~1 ms during a 1.9 s STONK / SOL analysis. SDK-verified analyses still run on the main thread (they need the live SDK object) | `tests/worker-analysis.test.ts`: the worker path gives the same result on every fixture and side |
| TD-15 (P2) | Quadratic coalition storage (`coalitions[k]` for every k) | Not changed. Memory is n²/2 indices: the largest panel pool has 369 controllers, about 68,000 indices (≈ 0.5 MB). Revisit if pools with tens of thousands of controllers appear | — |
| TD-16 (P2) | Passport supplementary state consistency | Passport and certificate already share one read (`withCertificate=1`). Context, route and change sections are fetched separately and carry their own times; not unified | — |
| TD-17 (P2) | UI scope | Product decision, left for the final refresh | — |

Wording changed with it: Exit Quorum counts controllers **per address** (addresses are not proven independent: one entity's wallets count separately), and change attribution is **state-change attribution**: descriptive, not causal.

**Found after deploying the above (live, 2026-12-03).** A verified STONK / SOL analysis on the live site (Render, 0.1 CPU) failed SDK verification: 36 of 37 quotes off by up to 1.6 × 10⁻³, against 0 off (max 2.4 × 10⁻⁹) locally. Cause: the SDK decays the pool's variable fee to `Date.now()` at each quote, while the engine decays it to the analysis time. On a slow host the quotes ran tens of seconds after that time, so the two used different fees. Reproduced locally by delaying the SDK's clock: 19 of 25 quotes off by 1.8 × 10⁻³ at a 45 s lag, 0 with the fix. Fix: each `swapQuote` runs with the clock pinned to the market's `nowSec` (`atTime`, `src/validate/sdk.ts`), so both sides price the same state. Test: `tests/sdk-tolerance.test.ts`.

**Then: the live instance restarted during verified analyses.** Render's events showed "HTTP health check failed (timed out after 5 seconds)" at each verified request: SDK verification still ran on the main thread (TD-14 had moved only unverified analyses to the worker) and, on 0.1 CPU, held the event loop for well over 5 s, so the platform restarted the instance and the request returned 502. Now the engine part of a verified analysis also runs on the worker, which returns the coalitions to check (`planVerify` → `verifyPlan`); the main thread runs only the SDK checks, as generators that pause before every quote and hand the event loop back every ~40 ms (`drive`, `src/validate/sdk.ts`; `verifyAnalysis`, `src/analysis.ts`). Locally, during a 2.4 s verified STONK / SOL analysis, the slowest of 11 health checks took 0.11 s (before: blocked for the whole run). Tests: `tests/worker-analysis.test.ts` (the split path equals the one-shot analysis on every fixture and side, with a stand-in SDK; timers fire while verification runs).

**Then: the server still stopped answering for ~15 s per fresh pool read.** After that deploy, a live probe of `/healthz` during a verified STONK / SOL request found two stalls. The first was ~15 s, from about 5.6 s to 21 s into the request; the second was 2–8 s, at about 58–70 s. There was no restart this time, but the first stall was well over the 5 s health-check limit. A local CPU profile put the cause on the main thread, in stretches with no pause:
- **When a snapshot arrives (~0.45 s on a desktop):** web3.js validating the `getProgramAccounts` responses (~0.12 s), decoding 499 positions with the SDK (~0.18 s), and writing the history file (encode, JSON, gzip; ~0.1 s).
- **When verification starts (~0.2 s):** rebuilding the market and copying every bin array for each removed coalition.

On the 0.1-CPU host each stretch took about 30× longer.

Now:
- `getProgramAccounts` is a raw JSON-RPC call whose accounts are decoded with pauses (`gpaWithContext`, `src/data/meteora.ts`), and the decode loops pause every ~15 ms (`src/pause.ts`).
- The history file is written on the worker, from the snapshot sent by structured clone (`toWire`, `src/fixture.ts`; `writeRecord`, `src/history.ts`).
- The worker returns the market it built along with the verification plan, so the main thread does not rebuild it.
- The bin-array copies run in steps, and `drive` hands the event loop back every 15 ms.

Locally, the longest remaining block during a verified STONK / SOL analysis is 40 ms (before: 330 ms and 200 ms). Tests:
- `tests/main-thread-pauses.test.ts`: raw `getProgramAccounts` decoding and errors, pauses, and the stepped bin-array copy equal to the one-shot copy.
- `tests/history.test.ts`: a record written from the worker's copy is byte-identical.
- `tests/worker-analysis.test.ts`: the split path equals the one-shot analysis, with and without the worker's market.

**Then: a live MET / JUP certificate failed one check (Dec 4 rehearsal).** On the live site at `f3de2af`, a downloaded MET / JUP certificate ($2,000, 5 %) gave 19 passed, 1 failed. The failing check was the recorded SDK quotes: 5 of 27 had no SDK quote. The BTC / SOL certificate from the same run passed 20 / 20.

All five came from one state: the worst three coalitions removed. That coalition owns every share in the bins that remain:
- **The SDK:** withdraws the coalition's positions one after another, as the program would. The last withdrawal in a bin takes the whole reserve, so the bins end exactly empty. Asked to quote, it fills nothing, and in partial-fill mode it reports that by throwing `SWAP_QUOTE_INSUFFICIENT_LIQUIDITY`.
- **The engine:** gives each position `floor(shares × reserve / supply)` against the snapshot. The few raw units these floors leave per bin are counted as fixed liquidity: 171 raw units of MET (about 0.0002 MET) across 105 bins.

The thrown error was recorded as "no SDK quote" and failed verification (TD-02).

Now the SDK's no-fill error is recorded as what it is, a quote that fills 0 (`sdkQuote`, `src/validate/sdk.ts`). The existing fill/no-fill rule then judges it in both the live check and the offline verifier: a zero fill against at most the capacity-edge rounding allowance, (2·bins + 1) raw units, is a boundary quote; beyond that it is a disagreement. Any other SDK failure is still an error.

What this leaves in the model: the engine overstates depth by at most the floor residue, about one raw unit per position per bin, in bins a coalition fully owns. That is below every quote tolerance and is now named here. Tests: `tests/sdk-tolerance.test.ts` (a no-fill quote is a boundary quote within the allowance, a disagreement beyond it, and other SDK errors stay errors; the verifier accepts a recorded zero fill at the capacity edge).

**The same residue in the decisive check.** With the no-fill fix in place, a fresh local MET / JUP certificate then failed a different check: "Meteora SDK at the decisive coalitions". With the worst controller removed, only about 20 MET of depth was left. The SDK's bisected depth came out 146 raw units (0.000146 MET) below the model's, 7·10⁻⁶ relative. The verifier allowed 10⁻⁶ relative and nothing for rounding. This is the same floor residue as above, seen as depth instead of as a quote.

Now the depth check passes within 10⁻⁶ relative, or within the bins' integer rounding: (2·bins + 1) raw units over the bins left in that state. That is the allowance the quote check already used at the capacity edge. The check's detail says which of the two was needed ("within 96-bin rounding"). With 96 bins the allowance is 193 raw units, so a 146-unit gap passes. Fresh certificates, Dec 4 00:05 UTC: MET / JUP verified 20 / 20, BTC / SOL verified 18 / 18. Test: `tests/certificate.test.ts` (a depth gap inside the rounding allowance passes and one beyond it fails, on a state where the allowance, not the relative tolerance, decides).

**API: addresses are checked at the door.** `/api/*/:address` and `:mint` answer 400 with a plain message unless the value is a base58 Solana address (32 to 44 characters). Before, a mistyped value reached web3.js and logged a stack trace. **CoinGecko cache:** a cached response older than 24 h is never served, not even as a stale fallback, and is deleted from disk (API Terms §6.1.1; `MAX_CACHE_AGE_MS`, `tests/upstream.test.ts`).

**Collector restarted on schema 4.** The schema-3 process stopped after completing the 2026-12-03 23:30 UTC cycle. The schema-4 collector starts with the 2026-12-04 00:00 UTC cycle (no cycle collected twice). Rows from that cycle on carry `solverCommit`, `modelVersion`, `collectorRunId`, `panelId` and `qualityFlags` (`docs/T1-AMENDMENT.md`).

## 16. T1 evaluator amendment, before any result is viewed (2026-12-03, night)

A review of the pre-registered T1 evaluator (`scripts/collector-eval.ts`, §10) found that it can leak future data: the 60/40 time split does not purge training samples whose outcome window reaches into the test period, token rows are joined up to 1 h after the prediction time, hourly candles that are still open at the prediction time can be used, unobserved windows count as non-events, and collector rows are not deduplicated per pool and cycle. The evaluator is being amended **before any T1 result has been viewed**. The original pre-registration stays in git history (commit 916e5cc), and the amendment states what changed and why. Details, the amended rules and the primary horizon: [T1-AMENDMENT.md](T1-AMENDMENT.md). Until then, no T1 figure is quoted anywhere in these docs.
