# TailDrop — judge preparation

Prepared 2026-12-03, about 19:40 UTC, for submission by **Dec 15, 2026** (Long Tail hackathon, Analytics, Data & Media track). Read-only review: no code was changed for this document.

**How to read it.** Every answer cites a file or report in this repository. An answer marked **OPEN** is one the repository cannot give yet; it says what would answer it. Numbers come from dated reports and move with the market, so quote them with their date (as `docs/AUDIT.md` §12 already requires).

State checked while writing (Dec 3–4; the current state is in the Revision 3 block below):
- `npx vitest run`: **393 / 393 tests pass**, 22 files, on commit 07ba5f5 (Dec 4, 00:30 UTC). (On Dec 3 it was 308 / 308 on a working tree with uncommitted edits.)
- Live site `/api/status`: CoinGecko tier **pro**, RPC **api.mainnet-beta.solana.com** (the public endpoint, so `RPC_URL` is not set). `/api/passport`, `/api/changes`, `/api/route` and `/api/architect` exist on the live site.
- Collector: alive (pid 15328). Last cycle 2026-12-03 19:00 UTC, 191 pools ok, 0 failed, about 9 minutes per cycle on the public RPC (`data/collector/status.json`, `collector.log`).

**Revision 3 (Dec 5, about 22:30 UTC): what changed since revision 2.** Answers below were written Dec 3–4; where they disagree with this block, this block governs. Answers that changed are updated in place and marked *(Dec 5)*.

- **State.** 1,140 / 1,140 tests pass on 75fd3cd, the deployed commit (`/api/status` → `gitCommit`, added in 9df8b99; RPC `mainnet.helius-rpc.com`, CoinGecko tier `pro`). `main` and `feat/exit-quorum-mvp` point at it. The collector runs schema 4 with the solver commit per row (run `20261205T220549Z-30e571cb`), restarted by the watchdog after each sleep.
- **The site was redesigned for a 5-second read** (`docs/UX-AUDIT.md`, `docs/UX-HOME.md`, `docs/UX-POOL.md`). Homepage: one sentence, a search box (pool, token address or token name), four recorded examples, and the latest scan's answer ("52 of 191 long-tail pools lose a $2,000 sale to one wallet's withdrawal"). Pool page: a plain verdict, then 6 real tabs with the tab in the URL (Overview, Strengthen, Verification, then under "Deeper analysis": Who controls the exit, What changed, Market & venues). Discoveries live on their pools. Recorded examples (`examples/`) open with no RPC or CoinGecko call. §3 below is the Dec 3 review that led to it; most of its items are done.
- **Three new studies answer open judge questions:**
  - *Is Q stable?* Yes, over days: 95 % of pool-reads at Q ≤ 1 are still Q ≤ 1 24 h later (CI 92–97 %); median day-to-day Spearman 0.87 (`reports/persistence.md`).
  - *Is the pool the exit?* For 21 of 115 tokens Meteora DLMM carries ≥ 80 % of the Jupiter-routed exit, and 18 of those have a pool at Q ≤ 1; median DLMM share 26 %; the four demo pools are 10–46 % of their routed exit (`reports/routed-exit.md`).
  - *Are the critical wallets separate owners?* No shared funder or position fee payer links them on the four demo pools; coverage is low (`reports/independence.md`).
- **T1 has not run** (`reports/t1-status.md`): 0 labelled samples at 24 h, because three host-sleep gaps (Dec 3 04:30–14:00, Dec 4 02:30–15:00, Dec 5 07:30–14:00 UTC) censor every finished window. The purged 24 h split needs about 64 h without a gap: about Dec 8 at the earliest. The first evaluable run must use the bare command (no `--no-ohlcv`).
- **CoinGecko retention.** CoinGecko figures in committed files are served for 24 h after they were fetched, then shown as withheld with a link to a live read (`src/cg-retention.ts`; off with `COINGECKO_RETENTION=off`). The recorded demo pools are older than that, so their CoinGecko cells say "withheld"; the live path shows CoinGecko's reserve next to the exit.
- **Lead example changed** from BTC/SOL (live, moves; and "BTC" is a pump.fun token, not Bitcoin) to the KLED/SOL recording of Dec 4, 17:39 UTC: Q 8; the largest-LP test leaves $4,060, the exact worst 8 leave $1,822. The demo script in `docs/SUBMISSION.md` follows it.
- **Data refresh before judging** (still to do): record the demo pools and the panel again together, so the homepage, share cards and recorded pages agree (KLED shows Q 8 recorded Dec 4, 6 on the Dec 3 panel share card, 5 live Dec 5). Consider swapping BTC/SOL for a CoinGecko-listed token where DLMM is the exit (WLFI, zBTC or tOpenAI from `reports/routed-exit.md`).

**Revision 2 (Dec 3, about 21:00 UTC), after an external audit of revision 1.** Each audit point was checked against the code before it was accepted here. The ones that hold:

- **The pre-registered predictive test (T1) can leak future data**, in three ways, all confirmed in `scripts/collector-eval.ts`:
  - the 60/40 time split (lines 238–239) does not purge training samples whose 24 h or 72 h outcome window reaches into the test period;
  - `tokenAt` (line 54) accepts a token row up to 1 h *after* the prediction time;
  - the volatility feature (line 129) keeps hourly candles by their start time, so it can use the close of a candle still open at the prediction time. The audit reports that CoinGecko timestamps pool OHLCV at the interval start.

  Two more gaps:
  - a sample is called a non-event without checking that its whole window was observed (line 216 only checks the pool's last row);
  - the evaluator reads collector rows without the one-row-per-pool-and-cycle deduplication that `scripts/panel-study.ts` now applies.

  With a purge, **72 h cannot be evaluated at the planned Dec 9–10 run**: a 72 h training sample needs more than 8/3 × 72 h = 192 h of data after the Dec 3 04:30–14:00 gap, so the first one appears about Dec 11 14:30 UTC if collection is uninterrupted (a Dec 15 run would have about two days of start times; `docs/T1-AMENDMENT.md`). 24 h can (§2.3 Q2). Fix it before looking at any result (§5.1 item 1).
- **A route quorum of `null` means two different things.** In `src/route.ts:124`, `quorumFromCurve` runs on a curve cut off at kMax = 5, so `null` there means "no failure within 5". The pool page shows that correctly as "> 5". But the Passport schema gives every quorum field the description "null: no set of withdrawals stops the sale" (`docs/passport.schema.json`, `$defs/quorum`). A consumer reading `routeDependency.quorum` would take "> 5" for ∞.
- **The "largest LPs" baseline is narrower than its name.** It ranks controllers by liquidity on the sale's side at bin prices (`src/engine/quorum.ts:286`), not by full two-sided position value. Call it "largest sell-side liquidity".
- **The rules say something different about access.** Dec 12, 23:59 UTC is the deadline to *claim* Analyst access. The access itself runs to Dec 31, and winners are announced Dec 22. Confirm this on the competition listing; it comes from the audit, not from this repo. The rules also ask for 2–4 screenshots or GIFs in the README, which has none today.
- **Wording in revision 1** that claimed too much was corrected:
  - the Jupiter answer and "split the sale" (§2.5);
  - "one risk, not three" and "conservative" for the all-venue route (§1);
  - signing as proof of chain state (§2.4).
- **Publishing the collector data needs a licence check first**: it contains CoinGecko API data (§4.5).

Two audit points that do **not** hold:
- "86 vs 94" is not a discrepancy. Both figures come from the same report: the optimum is one bin in 86 of 94 cases, and the cheapest single bin is within 1 % of the optimum in 94 of 94 (`reports/reinforcement-study.md`).
- The "in-band liquidity" baseline was already run, on the 40-pool audit cohort (X8: same depth at k = 1 in 55/59, different Q in 45/236, k = 2 depth overstated by up to 62 %, `docs/AUDIT.md` §3.5). It was not rerun in the panel study.

Contents: 1. Practical uses · 2. Questions from judges · 3. Usability review · 4. Checklist · 5. Roadmap · 6. OPEN items by priority

---

## 1. Practical uses

Each scenario names the user, the decision, the feature, and a real example from the docs or reports. Figures are as dated in their source.

| # | Who | Decision it informs | TailDrop feature | Example from the repo |
|---|---|---|---|---|
| 1 | **A holder sizing an exit** | How much to sell in one pool, or whether to look at other venues first | Exit Quorum, *robust position capacity* (R_k in USD for k = 0…5), the depth curve against the usual stress test, reference-price strip | BTC/SOL, Dec 3: removing the 4 largest LPs leaves about $4,250 of depth within 5 %, so a $2,000 sale looks safe. The worst 4 for that sale leave about $1,620, and it fails (`docs/SUBMISSION.md` "What TailDrop does"; `docs/METHOD.md` §5). A holder who must still exit after any 3 withdrawals can sell about $2,000 (R_3), not $15.5K (R_0). |
| 2 | **A token team or treasury deciding where to lock liquidity** | How much liquidity to lock, in which bins, to keep a target exit open after k withdrawals; when existing locks expire | Strengthen (TailDrop Architect), lock-expiry schedule, Exit Certificate proving least cost | tOpenAI/USDC (Q = 1): about $1,850 in the right bins makes a $2,000 sale within 5 % survive any single exit. BTC/SOL: about $260–280 in one bin 0.8 % below spot takes Q from 4 to 5 (`docs/SUBMISSION.md`; `showcase/README.md` Update 2). Across the panel, 94 of 189 pools need a median $1.2K to survive any single exit (`reports/reinforcement-study.md`). |
| 3 | **An LP or market maker** | Where added liquidity buys the most resilience; which pools depend on one address (possibly theirs); what moved since the last check | Who holds the exit, worst coalitions, Nexus, What changed, Strengthen's bin choice | KLED/SOL and FO/USDT have similar sell-side liquidity ($19.7K vs $17.0K), yet surviving one exit costs $40 vs $1.9K, a 48× gap (`reports/reinforcement-study.md`). On BTC/SOL one LP holds 14 % of all liquidity but 81 % of the capacity inside the sale's price band (`scripts/explain-pair.ts`, `docs/SUBMISSION.md` Evidence). |
| 4 | **A launchpad or listing reviewer** | Whether a pool's reported liquidity is real enough to list or feature; what to ask the team to lock | Liquidity Passport (`taildrop-liquidity-passport/1`, JSON Schema), anchored to an Exit Certificate; matched-market comparison | BMT/USDC and FLOAT/SOL: reserves $101K vs $105K and depth $8.8K vs $7.9K, but Exit Quorum 1 vs 23, in all 10 shared collector cycles; BMT/USDC has $0 left after the worst single exit (`reports/matched-markets.md`). A Passport carries reported reserve against executable depth and Q in one file (`docs/PASSPORT.md`). |
| 5 | **A risk desk or lender taking the token as collateral** | Liquidation haircut and position limit: how much collateral can be sold within tolerance if the largest liquidity providers leave first | R_k (robust capacity), market run (share of supply that can leave), route to cash, token view, Nexus | JupSOL/INF: Q above 5 treating INF as cash, but 1 on the route to SOL/USDC/USDT; depth $104K → $4.2K (`reports/route-study.md`). This is a bound within the modeled venues only. Redemption is left out, which here understates the exit. Approximated venues could err either way, so only the DLMM-only route is a defensible lower bound. One address is the entire in-tolerance exit of tKalshi/USDC, tOpenAI/USDC and tSpaceX/USDC at once: the three share one observable liquidity dependency (`reports/nexus.md`). That is structural input to a haircut, not a calibrated one. |
| 6 | **A DAO** | Whether to fund a protocol-owned liquidity lock, and how to prove to voters that the amount is the minimum; monitoring after a vote | Strengthen with its certificate (`scripts/verify-certificate.ts` re-checks least cost by weak duality), lock-expiry schedule, What changed against a committed baseline | MET/JUP (`EoFt…`): Q = 1 for $2,000 within 5 %. A fresh certificate passes all 20 offline checks (Dec 4, after the no-fill and decisive-depth fixes in `docs/AUDIT.md` §15); 4 of its SDK quotes sit at the capacity edge within rounding. A proposal can attach the certificate so any member re-derives the number without trusting TailDrop. |
| 7 | **A researcher or journalist** | Whether reported liquidity (TVL) describes real exits across a market; who the shared points of failure are | Panel studies, reproducible scripts, change attribution, Nexus | In 2,809 consecutive half-hour pairs, the pool's reported value stayed within 1 % while executable depth moved 5 % or more in 757 (`reports/change-study.md`). 24 owners each remove ≥ 25 % of the depth in two or more pools; 87 of 189 pools depend on such an owner (`reports/nexus.md`). |
| 8 | **A data provider or aggregator (for example CoinGecko itself)** | Whether to show a resilience figure next to a pool's liquidity | `/api/pool`, `/api/passport`, the cohort scan | tOpenAI/USDC ($532K reserve, $58K depth) Q = 1 vs ANT/SOL ($500K, $66K) Q = 43 in the 04:00 UTC cycle (`reports/matched-markets-2026-12-03T0400.md`): a reserve column alone ranks them as equals. |

What none of these uses gets: a probability that anyone withdraws (`README.md` Limitations). Every use above is a stress statement ("if these addresses leave"), not a forecast.

**Lead with one user, not eight.** For the pitch, the first user is **a market researcher or listing reviewer comparing long-tail pools** (rows 4 and 7). That matches the Analytics track and the research already done. Token teams (row 2, Strengthen) are the second workflow. Rows 5 and 8 are later opportunities: a lender needs calibrated evidence that does not exist yet (§2.3 Q2).

---

## 2. Questions from judges

Ten personas, each with 6–8 questions. Answers are short and cite their source.

### 2.1 CoinGecko API / product judge

1. **Is CoinGecko load-bearing, or decoration?**
   Load-bearing for discovery, valuation and context. The exit itself is decided by chain state.
   - CoinGecko provides cohort discovery (megafilter), USD prices, the market reference price, the venue map, top holders, trades, OHLCV and CEX ±2 % depth.
   - Endpoint by endpoint: `docs/COINGECKO.md`; summary table in `docs/SUBMISSION.md` "How CoinGecko drives it".
2. **Which endpoints need a paid plan, and what breaks without one?**
   - The Analyst+ endpoints TailDrop uses are megafilter (discovery), `top_holders` (exit pressure) and `holders_chart` (holder trend). Pool trades, pool OHLCV, the venue map and prices work on every plan (`docs/COINGECKO.md`).
   - Without a key the client falls back to the public GeckoTerminal API, about 30 calls/min (`README.md` Configuration). Discovery falls back to `/dexes/meteora/pools`.
   - **OPEN:** which live panels go empty on a Demo key has not been tested. To answer, run the app with a Demo key and record which sections degrade. This is lower priority: complimentary Analyst access runs to Dec 31, and Dec 12 is only the deadline to claim it (per the rules as quoted by the external audit).
3. **Did you find problems in our data?**
   - The `meteora` dex id also covers Dynamic AMM pools (9 of 200, 4.5 %). Discovery now checks the owning program on chain.
   - `locked_liquidity_percentage` is null for DLMM pools.
   - `liquidity_events` is unavailable for Meteora; TailDrop's on-chain position reading fills that gap.
   - `trades/range` returns 400, and `top_traders` timed out.
   - A −18 % composition gap on SI did not reproduce.
   - Source: `docs/COINGECKO.md` "Data-quality findings".
4. **How fresh are the numbers?**
   - CoinGecko responses are cached 60 s, and stale data is served on a 429 (`src/data/coingecko.ts:126`, `:194`).
   - Chain snapshots are reused for 30 s, counted from when the load finished (`src/service.ts:60–70`).
   - Every certificate records its slots. CoinGecko balances lag the chain by a few percent on busy pools (`docs/AUDIT.md` §11, Composition).
5. **How many calls does it spend?**
   - The collector makes about 2,600 calls a day, about 80K a month, with 130 ms spacing and a disk cache (`docs/COINGECKO.md` Rate budget).
   - The public site caps each IP at 60 units a minute; a scan costs 10 (`README.md` Deploy; `src/server.ts:21`).
6. **Why not just use CoinGecko's reserve?**
   - Pools with the same reserve and the same depth have Q 1 vs 23 (`reports/matched-markets.md`).
   - Reported value stayed flat while depth moved 5 % or more in 757 half-hour pairs (`reports/change-study.md`).
7. **Could this ship as a CoinGecko feature?**
   - The API exists (`README.md` API table), and the Passport is a versioned JSON with a schema (`docs/PASSPORT.md`).
   - **OPEN:** adoption is not established (`docs/AUDIT.md` §14, "Not established"). To answer, show a mock "Exit Quorum" column on a pool listing to a few users, or get a partner's written interest.
8. **Does the branding imply our endorsement?**
   No. TailDrop does not use CoinGecko's name in its own name or logo, and the footer carries a non-affiliation line (`docs/BRAND.md` Independence).

### 2.2 Solana / Meteora protocol engineer

1. **The variable fee changes as the swap crosses bins. How do you model it?**
   - The SDK updates the volatility reference once, then the accumulator depends only on the bin id. So each bin's fee is a constant of the snapshot (`docs/METHOD.md` §3 Fees).
   - Per-bin fees reduced median error from 1.05e-4 (flat active-bin fee) to 3.4e-10 (`docs/AUDIT.md` §2, X3).
2. **The swap fills bins in id order, but your optimizer fills best-first. Can it pick bins the swap would not reach?**
   Checked in every analysis: there were 0 violations on 60 live pools × both directions, 56,540 bins (`docs/METHOD.md` §1; `reports/traversal-check.json`).
3. **`getProgramAccounts` is not slot-pinned. What about torn reads?**
   - Shares must reconcile with each bin's `liquiditySupply`, with up to 3 re-reads (`docs/METHOD.md` §3).
   - Otherwise the least inconsistent read is kept, and attribution is capped at the bin's reserve. `status.snapshotConsistent` reports which case applied (`docs/AUDIT.md` §15 TD-04).
   - Certificates check that the reads span ≤ 150 slots (`docs/AUDIT.md` §12).
4. **How do you simulate a withdrawal?**
   - Copies of the bin arrays have the coalition's shares removed with the program's rounding, and their limit orders cancelled.
   - Then `swapQuote` runs on them (`docs/METHOD.md` §4; `src/validate/sdk.ts`).
   - Result: 400 quotes, max relative error 8.2e-6 (`reports/GATE_LATEST.md`).
5. **Limit orders, locks, Token-2022?**
   - Limit orders are attributed to their owners. The gate passes 6/6 on the three limit-order-heaviest panel pools (`docs/AUDIT.md` §11 T11).
   - Transfer fees are modeled. When the fee cap binds, the result is flagged as a conservative bound (TD-13).
   - Locks count as fixed capacity, but **no panel pool has any locked liquidity**, so that path is tested only on synthetic locks (`docs/AUDIT.md` §11). **OPEN:** find a live pool with locked positions (via `getLbPairLockInfo`) and run the gate on it.
6. **Integer rounding on dust bins?**
   - Each quote gets an allowance of 2 raw units per bin crossed plus the floored input. Dust quotes are counted apart from the reported error.
   - Example: on MET/JUP after the worst 3 exits, the SDK pays 121 raw units where the model says 153 (`docs/METHOD.md` §4; `docs/AUDIT.md` §14).
7. **Could Architect's answer actually be deployed?**
   - Not costed: the 70-bin position span, the active-bin token ratio, rent, and the lock mechanism (`docs/AUDIT.md` §13, Assumptions 2–3).
   - **OPEN:** nothing has been deposited on chain. To answer, build the deposit transactions for one answer and simulate them with `simulateTransaction`.
8. **Why only DLMM? What about DAMM v2, Raydium CLMM, Orca?**
   - DLMM bins are independent fixed-price levels, which makes the dual exact (`docs/METHOD.md` §6).
   - Other AMMs appear only as approximations in the token view, and concentrated-liquidity venues off the market price are excluded (`docs/METHOD.md` §4b).
   - **OPEN:** exact models for other venues.

### 2.3 Quant / market-microstructure researcher

1. **This is a static snapshot. LPs re-enter and arbitrageurs refill during a sale. Isn't Q unrealistic?**
   - Stated as a limit: Q measures stress, not a race (`README.md` Limitations; `docs/AUDIT.md` §4 A3).
   - **OPEN (T6):** how fast LPs actually withdraw after large sells. To answer, measure LP reaction latency from on-chain remove-liquidity events around large sells (`docs/AUDIT.md` §5).
2. **Does Q predict anything?**
   - Not established (`docs/AUDIT.md` §1). A pre-registered test (T1) has collected 200 pools every 30 min since Dec 3, 00:11 UTC.
   - Pass rule: ΔAUC ≥ 0.02 over an HHI + CoinGecko baseline, with a CI that excludes 0 (`docs/AUDIT.md` §10).
   - ~~**OPEN.** The evaluator, as written, can leak future data~~ *(fixed Dec 3 by Amendment 1, f625ac8, `docs/T1-AMENDMENT.md`, before any result was seen).*
   - *(Dec 5)* **Not evaluable yet:** 0 labelled samples, because every finished 24 h window crosses a host-sleep gap (`reports/t1-status.md`). About Dec 8 at the earliest if collection runs without a gap. Say exactly this; don't speculate about the result.
   - With a 72 h purge, no training sample exists at the planned Dec 9–10 run (the first appears about Dec 11 14:30 UTC). **24 h is the only horizon that can be evaluated at that run.**
   - The answer for judges: Q is a conditional stress measurement and is useful without predicting anything. A negative or inconclusive T1 gets reported as such.
   - Secondary analyses to label as such:
     - price and depth outcomes separately;
     - depth in token units as well as USD (a price fall alone halves USD depth);
     - a greedy-quorum model next to the exact one.
3. **Isn't Q just HHI?**
   - Across pools they mostly agree: Spearman 0.81–0.95 (`docs/AUDIT.md` §3.4).
   - Where they differ:
     - 56 of 164 Q = 1 cases have a largest-LP share below 50 % (AUDIT §3.4).
     - BTC/SOL vs baton/SOL ranked backwards by HHI through 04:00 UTC (`reports/matched-markets-2026-12-03T0400.md`, 1 of 24 pairs).
   - The 14:30 cycle has **0** such pairs (`reports/matched-markets.md`). Say so if asked.
4. **Why not just remove the largest LPs, or remove greedily?**
   - *(Dec 5)* Largest-LP removal overstates Q in 38 of 116 pools (32.8 %) for $2,000 within 5 % in the Dec 4 20:30 UTC cycle (`reports/panel-study.md`).
   - Greedy matches the exact Q in 116 of 116 there, and in 97 % of the earlier audit cases (`docs/AUDIT.md` §3.3).
   - So the exact method's value is the guarantee and the certificate, not a different answer (`docs/METHOD.md` §5).
   - Precisely: the "largest LP" baseline ranks controllers by liquidity on the sale's side at bin prices (`src/engine/quorum.ts:286`), not by full two-sided TVL. Call it "largest sell-side liquidity".
   - A stronger intuitive baseline removes the LPs with the most capacity inside the sale's price band. On the 40-pool audit cohort it matched exact depth at k = 1 in 55 of 59 cases, but differed in Q in 45 of 236 and overstated k = 2 depth by up to 62 % (`docs/AUDIT.md` §3.5, X8).
   - *(Dec 5)* Now run on the panel (cached 189-pool snapshot of Dec 3, `reports/panel-study.md` "Stronger price-aware baselines"): in-band capacity finds the exact Q in 119 of 120 pools, solo impact in 116, largest-LP in 76. On the four recordings both recover the exact Q.
5. **How stable is Q?**
   - Over about 5 minutes, Q changed in 22 of 140 cells (`docs/AUDIT.md` §3.6).
   - Q moved in 24.7 % of 30-minute pairs (`reports/change-study.md`).
   - 34 of 236 quorums were within 1 % of flipping (`docs/AUDIT.md` §3.7).
   - The pool view shows the size interval for Q, Q at ε ± 1 pt, and the margin to flip (`docs/AUDIT.md` §11).
   - *(Dec 5)* Over days it is stable: 95 % of pool-reads at Q ≤ 1 are still Q ≤ 1 24 h later (CI 92–97 %), pools keep their Q band 72 % of the time (21 % by chance), median day-to-day Spearman 0.87 (`reports/persistence.md`). Minutes-scale moves are real on busy pools; the structure persists.
6. **Q depends on the reference price.**
   Yes, and the pool view shows it: BTC/SOL reads 6 · 4 · 4 · 3 · 2 across reference −2 %…+2 % (`docs/METHOD.md` §4b). The fee-excluded ε basis removes the "ε below the fee gives Q = 0" artifact (`docs/AUDIT.md` §3.8, §11).
7. **Is the panel biased?**
   - It holds the top 200 by 24h volume (reserve $10K–$2M, majors excluded), frozen at start (`docs/AUDIT.md` §10).
   - Results describe that panel only. Snapshots of one pool are correlated, so pool counts are reported (`reports/panel-study.md` Scope).
8. **What's new mathematically?**
   No novelty claim beyond the application. Prior art: network interdiction (Wood 1993), CFMM routing (Angeris et al. 2022), CLAMM fragility (Liu et al. 2026) (`README.md` Limitations; `docs/SUBMISSION.md` "Where it sits").

### 2.4 Skeptical security auditor

1. **Sybil: I split one LP into 50 wallets and Q jumps. Isn't Q gameable?**
   - Yes. Q is address-level, stated in `README.md` and `docs/SUBMISSION.md`.
   - The "linked" scenario merges owners sharing an operator or fee owner, but 0 of 864 positions set either field (`docs/AUDIT.md` §3.2).
   - Partial mitigation, derived from the definition but **not stated in the repo**: least quote liquidity removed (`docs/METHOD.md` §4b) weighs coalitions by liquidity. Splitting an address only adds finer coalitions, so splitting can never raise it.
   - **OPEN (T4):** clustering by funding source or shared fee payer. To answer, recompute Q under clustered partitions on the panel (`docs/AUDIT.md` §5).
   - *(Dec 5)* Done for the four demo pools (`src/independence.ts`, `reports/independence.md`): wallets linked by a shared first SOL funder or a shared position fee payer (busy hubs never link) are merged and Q recomputed. No links among the critical wallets, so Q linked = Q. Coverage is low (funders traced for KLED/SOL: 1 of 8 critical wallets), so "no link found" is weak evidence; the pool page says so. The panel-wide run is still open.
2. **The reverse: a vault PDA stands for thousands of depositors, so Q looks too low?**
   - Program-owned owners are flagged in the coalition tables and in Nexus (`README.md` What you see; `reports/nexus.md`).
   - **OPEN (T5):** labeling which program each one is (`docs/AUDIT.md` §5).
3. **Can I forge an Exit Certificate?**
   - The sha256 digest shows integrity only; anyone can recompute it (`docs/METHOD.md` Exit Certificate table).
   - Yes: anyone can build an internally consistent fake. The digest proves the file was not edited, and the verifier proves the math follows from the recorded market. Neither proves the market is the chain's.
   - Chain authenticity needs two things: the accounts as of the recorded slots, and proof that the account set is complete (a missing position changes the ownership matrix).
   - Standard RPC cannot fetch arbitrary historical state; that needs archive infrastructure.
   - A signature would only prove who signed, not that the state is real.
   - **OPEN,** and deliberately not a pre-submission task. For the hackathon, state the four claims separately (integrity, mathematical reproducibility, state authenticity and completeness, protocol execution) and claim only the first two (`docs/METHOD.md` Exit Certificate table already does).
4. **Is the verifier really independent?**
   - `src/verify/independent.ts` has no imports. Step 2 (rebuilding the bin market) uses TailDrop's model, as stated in `docs/METHOD.md`.
   - It checks witnesses and domains (TD-12).
   - An external reviewer re-derived the BTC/SOL certificate in Python, including all 57,155 three-LP coalitions (`docs/METHOD.md` §4).
5. **Secrets and attack surface?**
   - `/api/status` exposes only the RPC host (`src/service.ts:85`).
   - The server parses inputs as public keys, signs nothing, and holds only the CoinGecko key and RPC URL.
   - `npm audit` reports 9 advisories, all in the Solana/Meteora SDK tree and assessed as unreachable (`docs/AUDIT.md` §13, Dependency audit).
6. **DoS on a 0.1-CPU host?**
   - Each IP gets 60 units a minute (`src/server.ts:21`).
   - The token view is coarsened conservatively after a health-check failure (`docs/AUDIT.md` §11).
   - Unverified analyses run on a worker thread (TD-14), but **SDK-verified analyses still run on the main thread** (TD-14 resolution).
7. **The tests were written by the same author.**
   - An outside source audit filed TD-01…TD-17, and each P0 has a regression test (`docs/AUDIT.md` §15).
   - The engine is also checked against brute force (559,601 live pairs) and against Meteora's SDK (`reports/GATE_LATEST.md`).
8. **Could a manipulator time a dump against a high Q?**
   - Q says nothing about intent or timing (`README.md` Limitations).
   - **OPEN:** an adversarial study of LPs who add liquidity just before a sale.

### 2.5 DeFi trader

1. **Jupiter already shows my price impact. What's new?**
   - Jupiter quotes the trade you ask for, routed, with expected output and price impact. TailDrop does not claim better execution quotes.
   - TailDrop answers a different question: how that execution capacity depends on liquidity that can be withdrawn.
     - R_0 is the largest sale that fits within ε now, a depth threshold, not a quote.
     - R_k is what remains after the worst k exits (`docs/AUDIT.md` §7).
   - On BTC/SOL, depth was $15.5K now and $1,482 after the worst 4 (`showcase/screens/04-pool-btc-sol.png`, Dec 3, 18:24 UTC).
   - *(Dec 5)* TailDrop now asks Jupiter itself: each pool page's "Is this pool the exit?" block compares the pool alone with Jupiter's routed depth (all venues, DLMM only, everything but DLMM). Where DLMM is the exit (21 of 115 tokens at ≥ 80 %), Q is the seller's real constraint; where it isn't, Q describes one venue (`reports/routed-exit.md`).
2. **My aggregator routes across venues.**
   - The token view merges the token's DLMM pools exactly and approximates other AMMs.
   - Median all-venue depth is 2.06× the single pool. Tokens whose pool has Q ≤ 1 keep that Q across all venues (`reports/token-quorum.md`).
   - *(Dec 5)* Measured with Jupiter's router too: the median DLMM share of the routed exit is 26 %, and the four demo pools can each be routed around for a $2,000 sale (`reports/routed-exit.md`). Say it plainly; it is why the routed check is on the pool page.
3. **What do I do with Q = 1?**
   - Size to R_1 (shown as "Largest sale within ε that survives any 1 exit"), or check the token view for other venues (`README.md` What you see).
   - Splitting the sale over time does not help in a static model: each piece consumes the same bins, so a later piece needs a fresh read of the pool.
4. **How fast is it?**
   - A cold start takes about 50 s on the free instance (`README.md` Live).
   - **OPEN:** pool-page latency on the live site with a dedicated RPC has not been measured. Measure it after `RPC_URL` is set (checklist item).
5. **Will an LP really pull before I sell?**
   Not modeled (`README.md` Limitations). **OPEN (T6).**
6. **The price moved since the snapshot.**
   Snapshots are reused for 30 s (`src/service.ts:60`). The reference strip shows how Q moves with the price (`docs/METHOD.md` §4b). Re-open the page for a fresh read.

### 2.6 VC / business judge

1. **Who pays, and how does this make money?**
   **OPEN.** The repo has no pricing or business model. Candidate buyers come from §1:
   - launchpads and listing desks: Passport per listing;
   - lenders and risk desks: API and monitoring;
   - token teams: Strengthen reports.
   To answer: 5–10 interviews (T9 in `docs/AUDIT.md` §5) and one stated pricing hypothesis.
2. **What's the moat? The data is public and the math is published.**
   - Honest answer: no novelty claim on the duality (`README.md` Limitations).
   - What is harder to copy:
     - verification against the protocol (`src/validate/sdk.ts`);
     - offline certificates (`scripts/verify-certificate.ts`);
     - a growing panel history (`data/collector/`).
   - The moat is thin and should be called execution, not IP.
3. **Is there demand?**
   **OPEN** (`docs/AUDIT.md` §4 A8, T9). To answer, ask traders, LPs and listing reviewers whether a certificate changes a sizing or listing decision; the target is ≥ 3 who say it would.
4. **Architect's answer equals "cheapest single bin" in 94 of 94 cases. Why build it?**
   - On this panel it saves nothing over that rule. Its value is the guarantee and the certificate.
   - An even spread costs a median 7 % more, up to 25 % (`reports/reinforcement-study.md`; `docs/AUDIT.md` §15 TD-11).
5. **What does it cost to run?**
   - Hosting is a free Render instance (`render.yaml`). CoinGecko use is about 80K calls a month (`docs/COINGECKO.md`).
   - A dedicated RPC is recommended (`README.md` Deploy).
   - **OPEN (T13):** cost and runtime at 500 pools.
6. **Traction?**
   - Built from Dec 2 (`README.md`). 27 commits; a public repo and a live site.
   - **OPEN:** there are no users yet.
7. **Market size?**
   **OPEN.** The panel alone holds 191 DLMM pools with $10K–$2M reserves (`docs/AUDIT.md` §10). Sizing the paying segment needs the interviews above.

### 2.7 UX / design judge

1. **Can a first-time visitor tell what Exit Quorum is in 10 seconds?**
   - *(Dec 5)* The homepage was rebuilt for that test: one sentence ("Headline liquidity isn't your exit. A few wallets can take it away."), a search box, four instant examples, and the latest scan's answer (52 of 191 pools lose a $2,000 sale to one wallet's withdrawal). A judge-audit of every page, with before/after screenshots, is in `docs/UX-AUDIT.md`.
   - **OPEN:** no usability test with a first-time visitor has been run (see §3).
2. **The pool page is very long.**
   - *(Dec 5)* Fixed: a plain verdict first, then 6 real tabs with the tab in the URL; the last three sit behind a "Deeper analysis" divider (`docs/UX-POOL.md`).
3. **Jargon: controllers, coalitions, attribution scenarios, least quote liquidity?**
   Defined on the Method page and in `docs/METHOD.md`, but not inline on the pool page. See §3.
4. **Before a scan, the landing tiles show "—".**
   - *(Dec 5)* Fixed: the homepage fills from the latest collector cycle on load; a live scan is optional.
5. **Color and accessibility?**
   - The chart palette is validated.
   - Status colors always carry an icon and a label.
   - Contrast is a WARN for orange, teal and amber (`docs/BRAND.md`).
   - **OPEN:** no screen-reader or keyboard pass has been done.
6. **Mobile?**
   *(Dec 5)* Checked at 375 px in light and dark (`docs/UX-AUDIT.md`, phone screenshots `audit-*-375-*` under `docs/screens/ux/`). **OPEN:** no screen-reader pass.
7. **∞, "≤ Q", Q = 0: are they clear?**
   - ∞ means no coalition breaks the sale (`docs/METHOD.md` §1).
   - A route quorum shows "≤ Q", and "no settlement venue" is not shown as Q = 0 (TD-06/07).

### 2.8 Non-crypto generalist

1. **In one sentence?**
   How many liquidity providers would have to pull out before your sale can no longer go through at an acceptable price (`docs/SUBMISSION.md` One line).
2. **Why does it matter?**
   - Small tokens look liquid until they aren't (`docs/SUBMISSION.md` The problem).
   - tOpenAI/USDC showed $532K of reserve, yet one address could break a $2,000 sale (`reports/matched-markets-2026-12-03T0400.md`).
3. **Is it a scam detector?**
   No. It gives no probability or intent, only how fragile the current state is (`README.md` Limitations).
4. **Is there an analogy outside crypto?**
   Bank reverse stress testing: start from the failure and find the smallest set of events that causes it (`docs/SUBMISSION.md` "Where it sits").
5. **How do I know the numbers are right?**
   - Three stated levels (`docs/METHOD.md` §4):
     - model exact;
     - checked against Meteora's own quote engine;
     - not certified by a real transaction.
   - A downloadable certificate anyone can re-check.
6. **What is a liquidity provider?**
   Someone who deposits tokens into a pool so others can trade. TailDrop counts them by wallet address (`README.md`).

### 2.9 Risk desk or lending protocol

1. **Can I set a collateral haircut from R_k?**
   - R_k is the most that can be sold within ε after any k exits, now (`docs/METHOD.md` §4b).
   - Market run turns it into a share of supply.
   - **OPEN:** calibration against outcomes depends on T1 (§2.3 Q2).
2. **The collateral is quoted in a non-cash token.**
   - The route to a settlement asset (SOL, USDC, USDT; SOL is not cash) bounds the two-leg exit within the modeled venues. 6 of 25 non-cash pools have a lower route Q (`reports/route-study.md`).
   - The bound is conservative only for the DLMM-only second leg. The all-venue figure rests on constant-product approximations and is a scenario, not a bound on reality.
   - Redemption is not modeled, so redeemable tokens are understated.
   - A route result of "> 5" means no failure within 5 withdrawals were evaluated, not "never". The Passport encodes it as `null`, the same as ∞ (Revision 2 note); fix pending.
3. **Correlated exposure across pools?**
   Nexus: 87 of 189 pools depend on an owner who also holds ≥ 25 % of another pool's depth (`reports/nexus.md`).
4. **Can I monitor it and get alerts?**
   - `GET /api/changes` attributes changes against kept snapshots (48 per pool) (`docs/METHOD.md` §4d; `src/history.ts`).
   - **OPEN:** no alerts or webhooks exist.
5. **Is there an API, an SLA, and a stable format?**
   - The API is listed in `README.md`. The Passport format is versioned, and `/1` fields never change meaning (`docs/PASSPORT.md` Versioning).
   - **OPEN:** there is no SLA, and it runs on a free host.
6. **Do lock releases matter?**
   - The lock schedule is computed per pool (`src/locks.ts`).
   - No panel pool has locks today (`docs/AUDIT.md` §11).

### 2.10 Reproducibility / data-science reviewer

1. **Can I reproduce the headline numbers from the public repo?**
   - Scripts for each report are listed in `README.md`.
   - But `/data/` (collector JSONL and cached study snapshots) is **gitignored**, so the panel, reinforcement and change studies cannot be rerun from a clone (`.gitignore`; `docs/AUDIT.md` §15 TD-09).
   - **OPEN:** publish the inputs. Release the Solana-derived snapshots and TailDrop's own derived metrics freely. Raw CoinGecko fields (prices, reserves, holders) are under CoinGecko's API terms, which restrict redistribution: strip them or ask the organizers before publishing, and ship acquisition scripts instead.
2. **Why do docs disagree: 45/120 vs 38/117, greedy 972/972 vs 116/117?**
   - They were different cycles. *(Dec 5)* Reconciled: SUBMISSION, README and `reports/panel-study.md` now quote the Dec 4 20:30 UTC cycle (38 of 116; greedy 116 of 116), and the baseline comparison quotes the cached Dec 3 snapshot (120 pools). Each figure names its cycle.
3. **How many tests pass?**
   *(Dec 5)* 1,140 / 1,140 on 75fd3cd, the deployed commit. `showcase/README.md` (gitignored) is out of date.
4. **Was T1 really pre-registered?**
   - The analysis was fixed in `scripts/collector-eval.ts` before outcome data existed. It is committed on Dec 2 (`git log scripts/collector-eval.ts`: 916e5cc).
   - Schema 2 additions came before any outcome window (`docs/AUDIT.md` §10).
5. **Are there gaps in the data?**
   Cycles 04:30–14:00 UTC on Dec 3 are missing because the host slept (`docs/AUDIT.md` §12). T1 will report the gap.
6. **Is the code really from the hackathon window?**
   All commits date from 2026-12-02 onward (`README.md`; `git log`).
7. **Do the live app, the public repo and the tested code match?**
   - Not provably today. The 308-test run was on a working tree whose edits were committed afterwards as 6865f93, before the newer 39bf9a0. `/api/status` reports no commit (`src/service.ts:85`).
   - **OPEN:** add release, commit and model version to `/api/status`, and run the tests from a clean checkout of that commit.
   - *(Dec 5)* `/api/status` reports `gitCommit` (9df8b99) and a release manifest with the test result for that commit; live = 75fd3cd = `main`, where 1,140 tests pass. A clean-checkout run is still worth doing on the final commit.
8. **Which collector rows came from which code?**
   - Rows carry `schema` (1–3) but no solver commit or model version (`data/collector/2026-12-03.jsonl`). The running collector process started at 16:09 UTC (pid 15328). The TD-01…TD-14 fixes were committed at 19:13 UTC (8865e9e), so they are not in the rows collected since.
   - **OPEN:** record the commit per row from now on, and treat earlier rows as one model version.
   - *(Dec 5)* Done: schema 4 rows carry `solverCommit`, `solverDirty`, `modelVersion`, `collectorRunId`, `panelId` and quality flags (`docs/T1-AMENDMENT.md`); T1 uses schema-4 rows only.

### 2.11 Hard questions to rehearse (from the external audit)

Questions that call for a demonstration more than an answer. Each answer cites its source, or is marked OPEN.

1. **"Show me where your algorithm adds nothing."**
   - Greedy matches the exact Q in 116 of 116 pools (`reports/panel-study.md`, Dec 4 20:30 cycle), and in-band capacity in 119 of 120 (Dec 3 snapshot).
   - The guarantee still matters: greedy has no guarantee. In a three-bin market its unambiguous first step ends at depth 6 where the worst pair leaves 5, so a sale of 5.5 gets greedy Q = 3 and exact Q = 2 (`tests/engine.test.ts`, "greedy has no guarantee"; added Dec 4, before which this citation pointed at a test that did not exist).
2. **"If one LP splits into 50 wallets, what did the market gain?"**
   - Nothing. Q rises, but the least liquidity removed to stop the sale cannot rise, because splitting only adds finer coalitions (§2.4 Q1).
   - Show Q next to that liquidity figure and attribution coverage, never Q alone.
3. **"What's the difference between no data, ∞ and > 5?"**
   - The pool view and route panel show them differently (`web/src/App.tsx:846`; TD-06/07).
   - **OPEN** in the API and Passport: one `null` covers both ∞ and "> 5". Fix with an explicit result kind: finite / infinite / beyond the budget evaluated / unsupported.
4. **"Could your study count a price fall as liquidity loss?"**
   - Yes. The T1 outcome is USD depth (`scripts/collector-eval.ts:224`), and USD depth halves when the price halves with the same tokens executable.
   - Add a token-unit depth outcome as a secondary analysis.
5. **"Does your live app run the code you tested?"**
   §2.10 Q7 (OPEN).
6. **"What is the simplest decision this changes?"**
   *(Dec 5)* KLED/SOL, recorded Dec 4: the largest-LP test says a $2,000 sale survives 8 exits ($4,060 left); the exact worst 8 leave $1,822 and break it (`docs/SUBMISSION.md`; `examples/kled-sol`). The recording opens instantly and never moves.
7. **"How much of the token's market do you model?"**
   Venue coverage is shown per token; for STONK only 3 % of reserves are modeled (`docs/AUDIT.md` §11 T3; `reports/token-quorum.md` "Reserve modeled").
8. **"Can you build the Architect deposit transaction?"**
   **OPEN** (§2.2 Q7). Say clearly that the figure is the least protected quote inventory, not the deployable capital.
9. **"When would you drop the exact algorithm?"**
   Where greedy agrees and no certificate or constraint is needed. The exact method stays for certificates, guarantees and constrained reinforcement (`docs/METHOD.md` §5).
10. **"What finding surprised you?"**
    Use dated results:
    - greedy agreed almost everywhere (`reports/panel-study.md`);
    - one address is the whole exit of three tokenized-stock pools (`reports/nexus.md`);
    - depth moved ≥ 5 % while reported value stayed within 1 % in 757 half-hour pairs (`reports/change-study.md`).

---

## 3. Usability review: too much data? simple vs advanced?

*(Dec 5)* This is the Dec 3 review. Items 1–8 below were built Dec 4–5 (real tabs with the tab in the URL, a short Overview, plain words, a pre-filled homepage, recorded examples); the current state and the remaining issues are in `docs/UX-AUDIT.md`. Still open: the first-time user tests and the hosting decision (item 9).

Asked directly: is the app overwhelming judges, is the scroll too long, should there be a simple and an advanced view, and what is the best data to lead with. Based on `showcase/screens/` (captured Dec 3, 18:24 UTC), `showcase/screens/manifest.json` and `web/src/App.tsx`.

### What the screens show

| Page | Height | Sections | Notes |
|---|---|---|---|
| Landing | 2,316 px | 5 | Strong headline and a real 1-vs-23 pair. Three of four tiles show "—" until a scan runs. |
| Pool view (BTC/SOL) | **8,333 px** | **19** | About 9 laptop screens. The tab bar (`POOL_TABS`, `App.tsx:405`) only scrolls to anchors (`scrollToId`, `App.tsx:21`), so every section is rendered on one page. |
| Route-to-cash pool | 8,834 px | 20 | Longest page. |
| Method | 3,063 px | 8 | Fine for a reference page. |

### Verdict

**Yes, the pool page is too much for a judge, but the fix is presentation, not cutting features.** A judge will spend 2–5 minutes, mostly watching the video. They will read the first screen of each page and maybe click one tab. Right now the first screen of the pool page is very good:
- the big "4";
- "Survives any 3 withdrawals";
- the orange "The usual stress test gives the opposite answer" box;
- the depth curve.

Everything below it competes for attention: the left column alone holds about 12 blocks of numbers before the Info card. The depth and rigor are an asset for the protocol and quant judges, but they should be one click away, not in the scroll.

**Recommended approach: one page, a summary first, real tabs for the rest.** That beats a global "simple / advanced" switch, which people miss and which doubles what has to be tested.

1. **Make the tabs switch content instead of scrolling.** Render only the active tab's section. This one change takes the page from about 9 screens to about 1–2 per tab, and the existing seven tab labels already form a sensible structure.
2. **Make "Overview" a summary that fits in 1.5 screens.** Keep:
   - Q with its one-sentence verdict ("4 controllers withdrawing are enough…");
   - the "usual stress test gives the opposite answer" box (the single most persuasive item);
   - the depth curve (exact vs largest-LP);
   - the six R_k tiles ("Largest sale that survives any k exits"), the most actionable number for a seller;
   - a one-line Strengthen result ("$281 locked in one bin makes it survive any 4"), linking to its tab;
   - a verification badge row ("Model exact · SDK verified · Certificate ↓");
   - the two download buttons.
3. **Move to tabs, unchanged:**
   - Exit Quorum map, reference-price strip, scenario/robustness table → a "Sensitivity" tab;
   - coalitions and largest controllers → "Who holds the exit";
   - data coverage, protocol verification, attribution scenarios → "Verification";
   - market run, market context, venues, route → "Market & venues".
4. **Plain words where the summary uses jargon.**
   - "Controllers" → "liquidity providers (by wallet)".
   - "Least quote liquidity removed to stop it" → "Smallest amount of liquidity that, if pulled, stops your sale".
   - Keep the precise term in a tooltip.
   - "Attribution scenarios" and "Greedy cross-check" belong in Verification, not in the summary.
5. **Landing: no empty tiles.** Fill the four tiles and a Q column from the latest panel cycle on load, the same way the featured pair already comes from `reports/matched-markets.json`, labelled with its cycle time. "Scan cohort" then refreshes live. A judge should see a ranked table of real Q values without waiting for a scan on the public RPC.
6. **Order of the landing page:** headline → the pair → "Open BTC/SOL: the usual stress test gives the opposite answer" (one button straight to the best pool page) → the table.

**Best data to lead with**, in order (revised after the audit):
1. **"The usual stress test says safe, the exact worst case says it fails"** on one pool (BTC/SOL, recorded). This is the only one of the four that needs TailDrop's math to see.
2. The matched pair (same reserve and depth, Q 1 vs 23) as the memorable picture. Be ready for the objection that concentration explains it: the current top pair is BMT/USDC with HHI 10,000 (one LP) against FLOAT/SOL with HHI 413 (`reports/matched-markets.md`), and the current cycle has no pair where HHI points the wrong way.
3. "It takes $X locked in one bin to fix it."
4. "Anyone can re-check this offline."

That is the product's whole story: measure, prove, strengthen. Everything else is supporting evidence.

7. **Tabs in the URL.** Use `#/pool/<address>?tab=strengthen&sizeUsd=2000&eps=0.05`, so a shared link opens the same view with the same sale. The tab ids already exist (`POOL_TABS`, `App.tsx:405`).
8. **A recorded example next to the live one.** A judge may open the site days after submission, when the BTC/SOL contradiction or the Strengthen figure may have moved.
   - Add an "Explore a verified example" path: a committed snapshot, its certificate and its numbers, labelled with the date. It loads instantly with no RPC call.
   - Keep "Analyze live" beside it as proof the integration works.
   - A clearly labelled recording is not a fake demo; for reproducible research it is the stronger example. The committed baselines in `baselines/` are a starting point.
9. **The free host.** Render's free instance sleeps after about 15 minutes idle and takes about a minute to wake (`README.md` says ~50 s); its disk is ephemeral. You cannot wake it for an asynchronous judge. A paid always-on instance for Dec 15–22 is worth the cost. If not, item 8 at least keeps the first page fast once the server is up.

**If there is no time to change the UI**, the video and the demo path (§4.1) should stay above the fold and use the tab bar to jump. Don't scroll through 19 sections on camera.

**OPEN: first-time user tests.** None of this is tested with real first-time users. Give five people the site with no explanation, one task at a time:

| Task | Success |
|---|---|
| Say what TailDrop does in one sentence | Mentions exiting a trade when LPs withdraw |
| Say what "Q = 4" means | Four withdrawals can break this sale |
| Does a $2,000 sale survive 3 withdrawals? | Finds the answer unaided |
| Is this data live or recorded? | Can tell |
| Does Q predict a rug pull? | Says no |
| Where is the evidence? | Opens Verification or downloads the certificate within a minute |

Targets: 4 of 5 understand Q and find the stressed depth, and nobody reads Q as a probability.

---

## 4. Checklist before submission (Dec 15, 2026)

### 4.0 Research integrity (do first, Dec 3–4, before any T1 result is seen)
- [x] Back up `data/collector/` as it is now (it is gitignored and exists only on this machine). *(done: data/collector-backup-2026-12-03)*
- [x] Amend `scripts/collector-eval.ts` and commit the amendment **before running it**, keeping the original text and stating why. The amendment: *(done: f625ac8, docs/T1-AMENDMENT.md)*
  - purges training samples whose outcome window reaches past the test cut;
  - joins token rows only at or before the prediction time (`tokenAt`, line 54);
  - uses only hourly candles that closed by the prediction time (line 129);
  - marks samples whose window has a collection gap as censored, not 0;
  - deduplicates rows by pool and cycle, as `scripts/panel-study.ts` does, ideally in one shared loader;
  - keeps missing features apart from real zeros, and missing Q apart from ∞;
  - adds secondary analyses: price and depth separately, token-unit depth, greedy Q.
- [x] Declare 24 h the primary horizon for the hackathon; 72 h stays longer-term research. *(done: T1-AMENDMENT.md)*
- [x] Add the solver commit and model version to each new collector row, and a quality flag (snapshot consistent, attribution complete, traversal ok, fee cap) without dropping any row. *(done: schema 4, f625ac8)*
- [x] Decide whether to restart the collector on the fixed code, and if so mark the cut-over cycle. *(done: restarted on schema 4 at the 2026-12-04 00:00 UTC cycle; see AUDIT §10)*

### 4.1 Demo path (rehearse it end to end on the live site)
- [ ] Landing loads within 60 s from cold. Wake the site 2 minutes before recording or judging.
- [ ] The featured pair shows a current cycle. `reports/matched-markets.md` was last generated at 14:30 UTC Dec 3; rerun `scripts/matched-markets.ts`, commit it, redeploy.
- [ ] The "HHI points the wrong way" pair exists in the current cycle: it is **0 of 18** at 14:30. If still 0, drop that line from the demo script (`docs/SUBMISSION.md` Demo step 1) or cite the dated 04:00 snapshot.
- [x] Scan cohort completes with no row errors on the RPC you will use. *(Dec 4 rehearsal on Helius, f3de2af: 165 s, 0 row errors; repeat after the final deploy)*
- [x] *(Dec 5: resolved by leading with the KLED/SOL recording, which never moves; live BTC/SOL stays an example)* **At risk (Dec 4, 00:45 UTC):** live BTC/SOL gave Q = 0 at $2,000 within 5 % (the sale's worst average price was already 5.75 % below the reference with no exit), and Q = 11 at $500. Re-pick the demo pool and size at the final refresh. BTC/SOL (`2tFYCT…`) still shows "the usual stress test gives the opposite answer". If the market moved, pick the current best from `reports/panel-study.md` "Largest disagreements" (ANT/SOL `9AbygmHo…` was Q 1 vs 3 at 18:30).
- [x] Download Exit Certificate, then run `npx tsx scripts/verify-certificate.ts <file>` and confirm every check passes (18 to 20 checks, depending on the pool: BTC/SOL 18, MET/JUP 20). *(Dec 4, live 259b1af: both verified)*
- [ ] Strengthen tab on tOpenAI/USDC or BTC/SOL gives a re-checked answer. *(A recorded pool now says the sale is fixed in the recording; use a live read for this step.)*
- [ ] The four recorded examples open with no RPC call, and "Is this pool the exit?" shows on each (rehearse after the final re-record).
- [x] Download Liquidity Passport; it validates and carries the certificate digest. *(Dec 4 rehearsal: digest present)*
- [ ] What changed against the committed baseline works on a fresh deploy (`baselines/`).
- [x] Token view and route to cash (MET/JUP) load without timing out on the free host. *(Dec 4 rehearsal: token 41 s, route 106 s; slow but no timeout)*

### 4.2 Video (about 3 minutes)
- [ ] Follow `docs/SUBMISSION.md` Demo script; update the numbers on the day of recording.
- [ ] Use the tab bar to jump; don't scroll the full pool page.
- [ ] Show the verifier passing in a terminal.
- [ ] Say the honest limits in one sentence: address-level, static, not a forecast.
- [ ] No CoinGecko branding implied (`docs/BRAND.md`). Make sure no `.env`, API key or RPC URL with a key is visible on screen.
- [ ] Upload, set it public or unlisted, and test the link logged out.

### 4.3 Live-site checks
- [x] `/api/status` shows the dedicated RPC host, not `api.mainnet-beta.solana.com` (today it is public). *(done: Helius since 23:26 UTC Dec 3)*
- [ ] `/api/status` shows CoinGecko tier `pro` after Dec 12. If Analyst access ends, re-test discovery, top holders and holder trend.
- [ ] The deployed commit is the final one: `/api/status` → `gitCommit` (added in 9df8b99) equals `main`. *(Dec 5: 75fd3cd = `main`; recheck after the last commit)*
- [x] Health check `/healthz` returns `{"ok":true}` during a pool analysis (TD-14). *(done: f3de2af; slowest `/healthz` 1.2 s during two fresh verified STONK/SOL runs, AUDIT §15)*
- [x] Rate limiting does not block a judge's normal use *(Dec 4 rehearsal: scan, then pool, architect, changes, certificate, passport, route and token pages, no refusal)*: try one scan (10 units) followed by a few pool pages within one minute and confirm none is refused (60 units a minute, `src/server.ts:21`). What a pool page costs in units has not been measured.
- [x] Light and dark themes; a phone-width check of the landing and pool pages. *(Dec 5: `docs/UX-AUDIT.md`, 375 px light and dark)*
- [ ] Decide on hosting for Dec 15–22: a paid always-on instance, or accept ~1 minute cold starts (§3 item 9).
- [ ] Measure and record cold-start time, pool-page time and scan time once `RPC_URL` is set.

### 4.4 Docs consistency (found while writing this)
- [x] **Panel numbers.** *(done: 896067b)*
  - `docs/SUBMISSION.md` Evidence cites the 16:00 cycle: 45/120, and greedy 972/972 "in every pool".
  - `reports/panel-study.md` now shows 18:30: 38/117, and greedy 116/117 at $2K/5 %, not 100 % in every cell.
  - `docs/METHOD.md` §5 mixes both. Regenerate once, then quote one cycle everywhere and soften "every pool" for greedy.
- [x] **Two different greedy statistics.** "97 % of cases" (audit, 40 pools, `docs/AUDIT.md` §3.3) and "972/972" (panel). Say which study each comes from. *(done: 896067b)*
- [ ] **`showcase/README.md`** *(Dec 5: 1,140 tests now; still out of date)*. It says the live demo runs 01d66ba and that 282 tests pass. The live site already has the Update 3 routes, and 308 tests pass. It is gitignored, but it is the review bundle: update it before handing it to anyone.
- [x] **`docs/AUDIT.md` §1 and §8 are stale.** "Not yet a complete hackathon submission", "public repo ✗", "deployed URL ✗". Add a dated note or update the readiness table. *(done: dated updates in both)*
- [x] **TD-05** refers to "METHOD §8"; METHOD has no §8 (the text is in §5). *(done: now METHOD §5)*
- [x] **Baseline name.** `docs/METHOD.md` §5 says the usual test removes "the LPs with the largest total value"; the code ranks by sell-side liquidity at bin prices (`src/engine/quorum.ts:286`). Rename it in METHOD, SUBMISSION and the UI. *(done: 896067b)*
- [x] **Passport schema.** `routeDependency.quorum` reuses `$defs/quorum` ("null: no set of withdrawals stops the sale"), but for the route `null` means "> kMax" (`src/route.ts:124`). Fix the encoding or the description. *(done: 9df8b99: routeQuorum + quorumResult)*
- [x] **Certificate check counts** differ by version: 14/14 (AUDIT §12), 16/16 then 19/19 (METHOD §4). Add one line saying the verifier grew. *(done: AUDIT §12 note)*
- [ ] **`README.md` Validation status** says locks and the transfer-fee cap are unexercised; still true. Keep it.
- [ ] Numbers are quoted with dates and cycles everywhere (`docs/AUDIT.md` §12 rule).

### 4.5 Claims and their reproducible sources
| Claim (as in SUBMISSION) | Reproduce with | Output |
|---|---|---|
| 400 SDK quotes, max error 8.2e-6, 16/16 pass | `npx tsx scripts/gate.ts` | `reports/GATE_LATEST.md` |
| Brute force k = 1, 2: 559,601 pairs, max error 6e-11 | `scripts/audit-experiments.ts` (X7) | `reports/audit-2026-12-02T23-54-56-337Z.json` |
| 0 traversal violations, 56,540 bins | `npx tsx scripts/traversal-check.ts` | `reports/traversal-check.json` |
| Matched pairs (1 vs 23; 1 vs 43 at 04:00) | `npx tsx scripts/matched-markets.ts [--cycle]` | `reports/matched-markets*.md` |
| BTC/SOL 81 % in-band capacity | `npx tsx scripts/explain-pair.ts <A> <B>` | [reports/explain-pair-2026-12-04.txt](../reports/explain-pair-2026-12-04.txt) (Dec 4: KLED/SOL; BTC/SOL's 81 % was Dec 3) |
| Largest-LP overstates Q in 32.5–37.5 % | `npx tsx scripts/panel-study.ts` | `reports/panel-study.md` (needs `/data/`, gitignored) |
| Architect: median $1.2K, 94/94 single bin | `npx tsx scripts/reinforcement-study.ts --stamp 2026-12-03-panel` | `reports/reinforcement-study.md`, `reports/nexus.md` (needs `data/study/`) |
| Change study: 125/21/12; 757 pairs | `npx tsx scripts/change-study.ts` | `reports/change-study.md` (needs `data/study/`) |
| Route: 6 of 25 lower | `npx tsx scripts/route-study.ts` | `reports/route-study.md` |
| Token view: 21/25 raised, 2.06× | `npx tsx scripts/token-quorum.ts --n 25` | `reports/token-quorum.md` |
| 56 of 164 Q = 1 below 50 % top share | `scripts/audit-experiments.ts` (X1c) | `reports/audit-…json` |
| Certificate, all checks pass | `npx tsx scripts/verify-certificate.ts <file>` | console; `showcase/examples/verify-certificate-output.txt` (gitignored) |
| Persistence: 94.8 % of Q ≤ 1 still Q ≤ 1 at 24 h | `npx tsx scripts/persistence-study.ts` | `reports/persistence.md` (needs `data/collector/`) |
| Routed exit: 21 of 115 tokens ≥ 80 % DLMM | `npx tsx scripts/routed-exit.ts` | `reports/routed-exit.{md,json}` (Jupiter quotes, timed) |
| Independence: no links on the 4 demo pools | `npx tsx scripts/independence-study.ts` | `reports/independence.md` |
| T1 status: 0 labelled samples | `npx tsx scripts/collector-eval.ts` | `reports/t1-status.md` |
| 1,140 tests (Dec 5, 75fd3cd) | `npx vitest run --exclude "agent/**"` | console |

- [ ] **Decided Dec 4 (AUDIT §15 TD-09):** publish only the chain snapshots (`data/study/*/snapshots.jsonl`); the collector JSONL and `coingecko.json` stay private under CoinGecko's API Terms §6.2 / §4.1.6. Needs the owner's yes before any release. Original item: publish `/data/study/<stamp>/` and the collector JSONL as a GitHub release asset (TD-09), so the three studies that need them can be rerun from a clone. **First check CoinGecko's API terms** (redistribution restricted; hackathon terms forbid reselling data): publish chain-derived snapshots and TailDrop's own metrics, and strip or ask about raw CoinGecko fields.
- [x] Commit one `explain-pair` output and one verifier output under `reports/`. *(Dec 4: `reports/explain-pair-2026-12-04.txt`, `reports/verify-certificate-example-btc-sol.txt`)*

### 4.6 Submission requirements and form fields (confirm against the actual listing)
Requirements as quoted by the external audit from the rules:
- [ ] Working live app and public GitHub repo.
- [ ] Public video of **no more than 3 minutes**.
- [ ] README with setup instructions (present), `.env.example` (present), an explanation of the CoinGecko API and Solana integrations (present), and **2–4 screenshots or GIFs** *(done: three in `README.md`, 896067b; recaptured Dec 4, 00:53 UTC on the tabbed layout with `node scripts/capture-screens.mjs --readme`, KLED/SOL as the same-pool example; recapture at the final refresh)*. `showcase/screens/` is gitignored, so commit 2–4 chosen PNGs under `docs/` and link them.
- [ ] CoinGecko attribution wherever its data is displayed (footer and top strip do this; check the pool page's CoinGecko figures).

Expected form fields; confirm each against the live form:
- [ ] Project name: TailDrop — Exit Quorum analytics
- [ ] Track: Analytics, Data & Media
- [ ] One-liner and description: `docs/SUBMISSION.md` One line / What TailDrop does
- [ ] Repo URL: https://github.com/stevef210/taildrop (public, `main` up to date)
- [ ] Live demo URL: https://taildrop-vlsp.onrender.com, with a note on the ~50 s cold start
- [ ] Video URL
- [ ] How CoinGecko API is used: `docs/COINGECKO.md`, SUBMISSION table
- [ ] How Solana is used: SUBMISSION "How Solana drives it"
- [ ] Built during the hackathon: first commit Dec 2
- [ ] Team and contact details

### 4.7 Repository hygiene
- [x] *(Dec 4: 393 / 393 on 07ba5f5)* The edits that were uncommitted in `src/model/build.ts` and `src/validate/sdk.ts` were committed by another session as 6865f93 and 39bf9a0 (Dec 3, 19:28–19:42 UTC). The 308-test run predates 39bf9a0: rerun `npm test` on the final commit.
- [ ] `main` and `feat/exit-quorum-mvp` point at the same final commit. *(true on Dec 5 at each push; recheck at the end)*
- [ ] No secrets in git: `.env` is ignored. Run a search for API keys before the last push.
- [ ] Keep the collector running (machine awake) until at least the T1 window closes; check `data/collector/status.json` → `at` daily.
  - **Dec 4:** the collector stopped at 02:03 UTC mid-cycle (last complete cycle 01:30); the PC restarted at 03:43 UTC and slept 06:41–15:50 UTC. Restarted at 15:53 UTC (cycle 15:30, run `20261204T155351Z-c305761b`, solver ed592f5): a second gap of about 14 h after Dec 3's 04:30–14:00. The 72 h horizon's first training sample moves later than the Dec 11 estimate above; recompute with the evaluator's coverage report before quoting a date.
  - **Dec 5:** a third sleep gap, 07:30–14:00 UTC; the watchdog restarted the collector on wake (run `20261205T220549Z-30e571cb` after a later restart). With three gaps, every finished 24 h window is censored (`reports/t1-status.md`); the purged split needs about 64 h without a gap.
  - **Watchdog since Dec 4, 15:56 UTC:** scheduled task "TailDrop collector watchdog" runs `scripts/collector-watchdog.ps1` at logon and every 15 min (for 30 days) and starts the collector only if no collector process is running; starts are logged to `data/collector/watchdog.log`. It cannot help while the PC sleeps: set Windows to not sleep when plugged in. Remove it with `Unregister-ScheduledTask -TaskName 'TailDrop collector watchdog'`.

### 4.8 The user's own tasks
- [x] **Set `RPC_URL` on Render** (a dedicated RPC, for example Helius Free, `render.yaml` comment), then Manual Deploy and check `/api/status`. *(done: Helius, live on f3de2af)*
- [ ] **Confirm CoinGecko Analyst access by Dec 12, 23:59 UTC.** That is the claim deadline; access then runs to Dec 31 (§2.1 Q2).
- [ ] **Record the video** (§4.2).
- [ ] **Submit** (§4.6).

---

## 5. Roadmap

### 5.1 Before submission (Dec 3–15)
Re-prioritized after the external audit: research integrity and release integrity first, then the product, then evidence. Each item: what, why, and the judge question it answers.

*(Dec 5 status.)* Done: 1 (f625ac8), 2 (schema 4), 3 (9df8b99), 4 except the clean-checkout run, 5 (`examples/`, four pools), 6, 8, 9, 12 (`reports/panel-study.md`), 13 (screenshots to be recaptured on the new layout). Not possible yet: 11 (T1 needs about 64 h without a gap; about Dec 8). Open: 7 (needs the owner's yes), 10, 14, 15. Added since: the persistence, routed-exit and independence studies (Revision 3).

**P0: before anything else**
| # | Item | When | Rationale | Answers |
|---|---|---|---|---|
| 1 | **Amend the T1 evaluator before seeing results** (§4.0): purged split, at-or-before joins, closed candles, censored gaps, deduplication, missing ≠ zero; 24 h primary | Dec 3–4 | A leaky positive result would discredit everything else; amending after looking would break the pre-registration | Quant Q2, hard Q4 |
| 2 | **Version the collector**: commit and model id per row, quality flags, back up `data/collector/` | Dec 3–4 | Rows from different code must not be mixed silently; the data exists only on this machine | Reproducibility Q8 |
| 3 | **Explicit quorum result kinds** in the API and Passport: finite / infinite / beyond the budget evaluated / unsupported | Dec 4–5 | A route "> 5" now reads as ∞ in the Passport schema | Risk Q2, hard Q3 |
| 4 | **Align repo, tested code and deploy**: run tests from a clean checkout, add release and commit to `/api/status`, set `RPC_URL`, redeploy | Dec 5–6 | 308 passing tests only count for the commit they ran on | Reproducibility Q7, hard Q5 |
| 5 | **Recorded example mode**: a committed snapshot and certificate that load without RPC, next to "Analyze live" | Dec 5–6 | Judges open the site at unknown times; markets move | UX Q1, hard Q6 |
| 6 | **Reconcile research claims** (§4.4): one cycle per headline, baseline renamed | Dec 6 | Careful judges compare numbers across files | Reproducibility Q2 |
| 7 | **Check data-publication terms** before releasing collector data | before any release | CoinGecko API data has redistribution limits | Reproducibility Q1 |

**P1: product and evidence**
| # | Item | When | Rationale | Answers |
|---|---|---|---|---|
| 8 | **Real tabs with URL state, short Overview, plain words** (§3) | Dec 7–8 | Fixes "too much data" without removing features | UX Q1–Q4 |
| 9 | **Pre-filled landing table** from the latest cycle | Dec 7–8 | No empty "—" tiles, no wait for a scan | UX Q4 |
| 10 | **Five first-time user tests** (§3 table) | Dec 8 | Cheapest evidence of usability | UX Q1, generalist Q1 |
| 11 | **Run the amended 24 h T1**; publish whatever it shows | Dec 9–10 | Pre-registered, so a negative result is still credible | Quant Q2 |
| 12 | **In-band baseline in the panel study**; name the baselines precisely | Dec 9–10 | The strongest objection to "the usual test is wrong" | Quant Q4 |
| 13 | **README screenshots (2–4)**, demo script led by the same-pool contradiction | Dec 11–13 | Required by the rules; strongest story first | §4.6 |
| 14 | **3–5 user conversations** with listing reviewers or researchers and a one-paragraph business hypothesis | by Dec 13 | Judges ask who pays | VC Q1, Q3 |
| 15 | **Latency benchmarks on the deployed site**, hosting decision | Dec 11–13 | Functionality is judged live | Trader Q4 |

Deferred past the hackathon unless trivially done: clustering (T4), vault labeling (T5), archive authentication, dynamic re-entry, the Demo-key test (access runs to Dec 31).

### 5.2 Right after the hackathon
| Item | Rationale | Answers |
|---|---|---|
| Race realism (T6): LP reaction latency around large sells from on-chain events | Turns "static snapshot" from a caveat into a measured assumption | Quant Q1, trader Q5 |
| Archive-RPC re-read in the verifier, plus signed certificates | Chain authenticity, not only integrity | Auditor Q3 |
| Live locked-liquidity pool through the gate; Token-2022 fee-cap sizes (T12) | The two code paths never exercised on live data | Protocol Q5 |
| Simulate an Architect deposit (`simulateTransaction`) and cost rent, the 70-bin span and the lock | Shows the remedy is deployable, not only optimal | Protocol Q7, VC Q4 |
| Alerts/webhooks on Q or R_k changes for a watch list | What a risk desk or DAO would use day to day | Risk Q4 |
| SDK-verified analyses off the main thread; 500-pool scale test (T13) | Reliability and cost at scale | Auditor Q6, VC Q5 |
| Accessibility and mobile pass | Basic quality bar | UX Q5–Q6 |

### 5.3 Longer term
| Item | Rationale | Answers |
|---|---|---|
| Exact models for DAMM v2, Raydium CLMM, Orca Whirlpools | The token view would no longer rely on approximations | Protocol Q8, trader Q2 |
| Route bound tightness on live pools; redemption for LSTs and stablecoins | Today the route is a conservative bound of unknown slack | Risk Q2 |
| Rounding certificate (conservative integer bounds on both sides) | Upgrades "numerically stable at tested precision" to a proof | Protocol Q6 |
| Passport adoption: a launchpad or lender integration | The format exists; consumers don't yet | CoinGecko Q7, Risk Q5 |
| Dynamic model (re-entry, arbitrage during the sale) | The biggest modeling gap | Quant Q1 |
| Entity-level Q from wallet clustering with stated confidence | Moves Q from addresses toward owners | Auditor Q1 |

---

## 6. OPEN items, in priority order

*(Dec 5)* Done: 1, 2, 3, 7, and most of 4 and 5 (deployed = tested = public commit; Helius RPC; recorded examples). Partly done: 11 (independence check on the four demo pools), 18 (phone checked; no screen-reader pass). Still open: 6, 8, 9 (waiting for gap-free data), 10, 12–17, 19, 20.

Revised after the external audit. Prediction is not the first question for an Analytics entry: the product is a conditional stress measurement, and it stands whatever T1 shows. The first items protect the credibility of what is already claimed.

1. **Leak-free T1 evaluator, amended before any result is seen** (24 h primary; 72 h not feasible by Dec 15).
2. **Collector provenance**: commit and model version per row, quality flags, one shared deduplicating loader, a backup.
3. **Quorum result semantics**: ∞ vs "> kMax" vs unsupported, in the API and Passport (the route fields today).
4. **Release identity**: the deployed commit = the tested commit = the public commit; clean-checkout tests.
5. **Live-site reliability**: `RPC_URL`, a hosting decision for the judging window, measured latency, a recorded example that needs no RPC.
6. **First-time usability**: five task-based tests.
7. **Research claims reconciled** to one cycle each; the baseline named precisely; the in-band baseline run on the panel.
8. **Reproducibility from a clone** within CoinGecko's data terms.
9. **Predictive value (T1)** itself: run once item 1 is done; report it whichever way it goes.
10. **Demand and who pays**: a few conversations with listing reviewers or researchers.
11. **Sybil / entity clustering (T4)**; until then, show the least liquidity removed next to Q.
12. **Vault/PDA labeling (T5)**.
13. **Locked liquidity and the Token-2022 fee cap on live pools**.
14. **Architect deployability**: rent, span, lock, simulated deposit; constrained reinforcement (bin caps, several reference prices) as the case where the optimizer beats the single-bin rule.
15. **Race realism (T6)**: re-entry, arbitrage, LP reaction speed.
16. **Certificate state authenticity and completeness** (archive infrastructure; a signature alone is not enough).
17. **Scale and cost at 500 pools (T13)**; alerts and an SLA.
18. **Mobile and accessibility**.
19. **Route-bound tightness, redemption, exact non-DLMM venues**.
20. **Rounding certificate; Passport adoption; adversarial timing; behavior on a Demo key** (access runs to Dec 31).
