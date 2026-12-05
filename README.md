# TailDrop — Exit Quorum analytics

**How many liquidity providers stand between you and an executable exit?**

*Measure it. Prove it. Strengthen it.* TailDrop measures the exit (Exit Quorum), proves it (an Exit Certificate anyone can re-derive offline), and solves the inverse: the least locked liquidity, and where, that keeps a sale executable after any k withdrawals.

**Live:** https://taildrop-vlsp.onrender.com — free Render instance, so the first request after a quiet spell can take ~50 s while it wakes up.

Exit Quorum is an executable-market-intelligence engine for Solana's long-tail tokens. For a sale of size *q* and a maximum average discount *ε*, it computes, from a live onchain snapshot, the **minimum number of liquidity controllers (counted per address) whose withdrawal would make that sale impossible**. Addresses are not proven independent: one entity with several wallets counts several times, so Q is an address-level count.

What "exact" covers is stated in three levels, never merged: **model exact** (the worst case is the exact optimum of a bin model of the pool, and the swap fills bins in the same order the model does), **SDK verified** (Meteora's own quote engine reproduces the model's proceeds, live and with the worst coalitions removed), and **protocol certified** (not claimed: nothing is executed on chain). Every pool result can be downloaded as an **Exit Certificate** and re-derived offline by an independent checker: see [docs/METHOD.md](docs/METHOD.md#exit-certificate).

TVL, LP concentration (HHI) and "remove the largest LPs" stress tests do not compute this. Across pools Q tracks HHI closely (Spearman 0.81–0.95 on the audit cohort, `docs/AUDIT.md`), but two pools with identical liquidity curves, identical per-LP value and identical HHI can have different exit quorums, because resilience lives in the *joint* distribution of who controls which price bins.

- **CoinGecko API** discovers the long-tail market cohort, supplies USD valuation, a market reference price and every other venue a token trades on, plus token risk info (GT score, holders), top holders, trades, OHLCV and CEX ±2 % depth. Endpoint-by-endpoint coverage: [docs/COINGECKO.md](docs/COINGECKO.md).
- **Solana / Meteora DLMM** supplies the executable state: every bin, every position, every limit order, every lock.
- **The engine** computes worst-case executable depth for *every* withdrawal budget at once via an LP-duality reduction (no coalition enumeration; a standard robust-optimization step, Bertsimas & Sim 2004), answers worst-case *proceeds* for the sale itself from the same precomputation (`src/engine/envelope.ts`), and certifies its quotes against the official Meteora SDK.

Built for the Long Tail hackathon (Analytics, Data & Media track). All code in this repository was written from 2026-12-02 onward.

TailDrop measures what the current market can withstand; it does not predict who withdraws. Its first users are market researchers and listing reviewers comparing long-tail pools.

**Recorded examples.** The landing page also links to four committed reads: BTC/SOL ("BTC" is a Solana token, not Bitcoin), KLED/SOL, OPENAI/USDC and wNEAR/USDC (`#/pool/<pool>?recorded=1`, files in [examples/](examples)). They open instantly and make no Solana or CoinGecko call, so they work when the public RPC is slow or the free host is waking up. Once a recording is more than 24 h old, its CoinGecko figures (reserve, volume, holders, tickers) are withheld under CoinGecko's API terms; "Analyze live" shows current ones. Each Exit Certificate verifies offline, for example `npx tsx scripts/verify-certificate.ts examples/kled-sol/certificate.json`. Re-record with `npx tsx scripts/record-example.ts`.

## How Coingecko API is used

CoinGecko decides **which markets TailDrop looks at, what they are worth in dollars, and what they look like from outside the pool**. Solana supplies who can leave (next section). Every page that shows CoinGecko data carries the "Powered by CoinGecko API" attribution. Client: [`src/data/coingecko.ts`](src/data/coingecko.ts). The full endpoint list, including the endpoints that were probed and not used, is in [docs/COINGECKO.md](docs/COINGECKO.md).

| What TailDrop needs | CoinGecko endpoint | Where it shows |
|---|---|---|
| **The long-tail cohort**: Solana Meteora pools in a reserve band, majors excluded, sorted by 24 h volume | `/pools/megafilter` (fallback `/networks/solana/dexes/meteora/pools`) | Market scan, the collector panel, discoveries |
| **Dollar valuation and the headline number** that Exit Quorum is compared against: reserve, price, 24 h volume, buy/sell split | `/networks/solana/pools/multi/{addresses}` with `include_composition` and `include_volume_breakdown`, `/simple/networks/solana/token_price` | "CoinGecko reserve vs sellable now" in every live pool header and in the homepage panel while its cycle is under 24 h old (withheld after that); the sale size in USD |
| **A market reference price** that is independent of the pool | pool price from CoinGecko | The pool page's Reference toggle (pool active bin or CoinGecko market price) and the reference-price sensitivity |
| **Every other exit**: other pools and CEX/DEX tickers with ±2 % depth | `/networks/solana/tokens/{mint}/pools`, `/coins/{id}/tickers?depth=true` | Market & venues, and the token-level Exit Quorum across venues |
| **Exit pressure and risk context** | `/tokens/{mint}/info` (GT score, holders), `/top_holders`, `/holders_chart`, `/pools/{pool}/trades`, `/pools/{pool}/ohlcv` | Holders whose position alone exceeds executable depth, recent sell sizes, volatility |
| **Asset tags** (tokenized stock, from another chain) | `/coins/solana/contract/{mint}` categories and platform | Tags in the market-scan table |
| Trending alternative cohort | `/networks/solana/trending_pools` | `GET /api/trending` |

The insight is the **gap between CoinGecko's numbers and the exit**. Two pools with the same CoinGecko reserve and depth can need 1 or 23 LP withdrawals to break the same $2,000 sale. CoinGecko's `liquidity_events` endpoint reports that LP adds and removals are not tracked for Meteora. TailDrop rebuilds them from chain positions, so it fills a gap in the API rather than duplicating it.

Without a key the client falls back to the public GeckoTerminal API. Megafilter discovery, `top_holders` and `holders_chart` need an Analyst key (see Configuration).

## How Solana is used

All executable state is read from **Solana mainnet**, from the Meteora DLMM program (`LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`). Loader: [`src/data/meteora.ts`](src/data/meteora.ts), with a throttled, retrying RPC client in [`src/data/rpc.ts`](src/data/rpc.ts).

- **One slot-stamped snapshot per pool.** It holds the `LbPair`, every `BinArray`, every `PositionV2` (one per LP wallet), every limit order and the `Clock`, read with `getProgramAccounts` and decoded with Meteora's SDK (`@meteora-ag/dlmm`) into bigint amounts. A snapshot is accepted only when each bin's `liquiditySupply` equals the sum of the position shares in it. If not, it is read again.
- **Who controls which price bins.** Positions are grouped by owner address, which gives the "LP wallets" that Exit Quorum counts. Locked positions count as fixed liquidity (they can't be withdrawn), and limit orders are attributed to their owners.
- **Token program details.** Token-2022 transfer fees are read from the mint (`@solana/spl-token`) and applied to proceeds. Pools owned by Meteora's other program are detected on chain and excluded.
- **Checked against the protocol's own quote engine.** The Meteora SDK's `swapQuote` re-quotes each sale on the live bin arrays and on counterfactual bin arrays with the worst coalitions removed. Across 400 quotes the largest relative error was 8.2 × 10⁻⁶ (see Validation status).
- **Reproducible.** Every result names its slot. Exit Certificates and the recorded examples carry that state, so `scripts/verify-certificate.ts` re-derives the answer offline without any RPC call.

TailDrop only reads from Solana. It signs nothing, holds no keys and sends no transactions.

## Screenshots

Captured from the app on Dec 4, 2026, 00:53 UTC (live chain and CoinGecko data; the numbers move with the market) with `node scripts/capture-screens.mjs --readme`. Sale: $2,000 within 5 %.

**Same pool, opposite answers.** KLED/SOL, committed recording of Dec 4, 17:39 UTC (slot 477,460,877; [examples/kled-sol](examples/kled-sol), the featured discovery): Exit Quorum 8. The largest-LP stress test, removing the 8 LPs with the most sell-side liquidity, leaves $4,060 of depth, so the sale looks safe (its own quorum is 19); the exact worst 8 for this sale leave $1,822 (2.23× less), and it fails. The largest-LP test ranks by aggregate inventory and misses the positions the sale executes against. Simple price-aware heuristics usually agree with the exact answer: here, ranking wallets once by tokens held inside the 5 % band, or by the depth each wallet's exit alone removes, also leaves $1,822 after 8 (an independent audit reproduced these figures; `tests/baselines.test.ts`). On the panel's 120 pools with Q from 1 to 10 at $2,000 within 5 %, greedy finds the exact Q in 120, in-band capacity in 119 and solo impact in 116, the largest-LP test in 76 ([reports/panel-study.md](reports/panel-study.md)). So finding Q is not what only TailDrop does. What the exact engine adds is certification: the proven minimum (a witness set anyone can re-check and a certificate proving no 7 wallets suffice), the count of failing coalitions (29 of the 2.56 billion sets of 8), the 5 wallets every failure needs, the fewest swaps that turn the largest-LP pick into a failure (4), worst-case proceeds and every sale size from one precomputation, and protection and the inverse below. The screenshot is an earlier live read of the same pool (Dec 4, 00:53 UTC), when Q was 5 ($5,779 vs $1,591); live numbers move with the market.

![KLED/SOL pool Overview: Exit Quorum 5, the box "The usual stress test gives the opposite answer", the depth curve of the exact worst case against the largest-LP test, the largest sale surviving k exits, and the sale's worst average price after k exits (Dec 4, 2026)](docs/screens/pool-overview-opposite-answer.png)

**Same reserve, same depth, different exits.** Two real panel pools, BMT/USDC and FLOAT/SOL (Dec 3, 14:30 UTC cycle): about $101K–$105K reserve and $7.9K–$8.8K depth each, Exit Quorum 1 vs 23. BMT/USDC has a single LP (HHI 10,000), so concentration explains this pair; the KLED/SOL case above is the one it doesn't.

![Landing page: the headline and the matched pair BMT/USDC (Exit Quorum 1) vs FLOAT/SOL (Exit Quorum 23) with near-identical CoinGecko reserve and executable depth (Dec 3 cycle, captured Dec 4, 2026)](docs/screens/landing-matched-pair.png)

**Strengthen.** The least locked liquidity that makes the same KLED/SOL sale survive any k withdrawals. In the committed recording it already survives any 7; surviving any 8 takes $100 in one bin, the active bin (Q 8 → 9), proven least-cost in the permitted bins by the LP's dual bound and re-checked on the reinforced pool. The screenshot is the earlier live read (Dec 4, 00:53 UTC), when surviving any 5 took $191.

![Strengthen tab on KLED/SOL: table of the least locked liquidity to survive 1 to 5 exits, and the cost of placing it in one bin by distance below spot (Dec 4, 2026)](docs/screens/strengthen.png)

## Quick start

```bash
npm install
cp .env.example .env          # add COINGECKO_API_KEY (optional) and RPC_URL
npm run build:web
npm start                     # http://localhost:8787
```

| Command | What it does |
|---|---|
| `npm start` | API + web app on `PORT` (default 8787) |
| `npm run dev:web` | Vite dev server for the UI on :5173 (proxies `/api`) |
| `npm test` | Test suite: dual algorithm vs exhaustive enumeration, model vs Meteora SDK quotes on captured live pools, token-level merge |
| `npx tsx scripts/gate.ts [pool …]` | Real-world feasibility gate: reconciliation + SDK quote checks, writes `reports/` |
| `npx tsx scripts/try-pool.ts <pool> [sellX\|sellY]` | One-pool console analysis |
| `npx tsx scripts/collector.ts --panel 200 --cadence 30` | Time-series collector for the predictive test (frozen CoinGecko panel → `data/collector/*.jsonl`) |
| `npx tsx scripts/collector-eval.ts` | Pre-registered T1/T2 analysis of collector data → `reports/` |
| `npx tsx scripts/token-quorum.ts --n 25` | T3: pool-level vs token-level quorum on panel tokens → `reports/token-quorum.md` |
| `npx tsx scripts/change-study.ts [--a <stamp>] [--b <stamp>]` | Change attribution over two cached panel reads, plus collector-cycle patterns → `reports/change-study.md` |
| `npx tsx scripts/route-study.ts [--stamp <stamp>]` | Route to cash for panel pools quoted in a non-cash token → `reports/route-study.md` |
| `npx tsx scripts/snapshot-cache.ts --stamp <name>` | Read and cache one snapshot per panel pool (`data/study/<name>/`) |
| `npx tsx scripts/make-baselines.ts --stamp <name>` | Write committed baseline snapshots for the showcase pools (`baselines/`) |
| `npx tsx scripts/verify-certificate.ts <file>` | Re-derive a downloaded Exit Certificate offline: rebuild, independent dual, witness, brute force, SDK quotes |
| `npx tsx scripts/panel-study.ts` | Method study over the collector panel: how often the largest-LP test and greedy removal give a different answer than the exact worst case → `reports/panel-study.md` |
| `npx tsx scripts/matched-markets.ts [--cycle <time>]` | Real pairs with matched reserve and depth but different Q, stable across every collector cycle → `reports/matched-markets.md` |
| `npx tsx scripts/explain-pair.ts <poolA> <poolB>` | Why two matched pools differ: each LP's share of the in-band capacity vs of all liquidity |
| `npx tsx scripts/traversal-check.ts` | Swap traversal order = price order on live panel pools → `reports/traversal-check.json` |
| `npx tsx scripts/capture-fixture.ts name=<pool>` | Capture a live pool as an offline regression fixture (`tests/fixtures/`) |

### Deploy (Render)

`render.yaml` is a Render Blueprint:
1. Open dashboard.render.com → **New → Blueprint**.
2. Select this repository.
3. Enter `COINGECKO_API_KEY` and `RPC_URL` when prompted.

Render builds with `npm ci && npm run build:web`, runs `npm start` and health-checks `/healthz`. The live instance was created from the public repository URL, so it does not auto-deploy on push: use **Manual Deploy → Deploy latest commit** (or connect GitHub in Render to enable auto-deploy).

A public deployment throttles `/api` per IP (`API_RATE_PER_MIN`, default 60 units a minute; cohort scan and discovery cost 10), so visitors can't exhaust the CoinGecko or RPC quota. A dedicated RPC is strongly recommended: the public Solana endpoint limits `getProgramAccounts` per IP, and cloud IPs share that budget.

### Configuration (`.env`)

| Variable | Default | Notes |
|---|---|---|
| `COINGECKO_API_KEY` | — | Analyst/Pro or Demo key. Tier is auto-detected. Without a key the public GeckoTerminal API is used (≈30 calls/min, responses cached in `cache/`). |
| `COINGECKO_API_TIER` | auto | Force `pro` or `demo`. |
| `RPC_URL` | public mainnet | Must allow `getProgramAccounts` on the DLMM program. The public endpoint works but is throttled; requests are queued and retried. A dedicated RPC is recommended for cohort scans. |
| `PORT` | 8787 | |
| `API_RATE_PER_MIN` | 60 | Per-IP API budget for public deployments (0 disables). |
| `RPC_RPS`, `RPC_GPA_RPS` | profile | Override the RPC limiter's request rates (see `src/data/rpc.ts`). |

## What you see

**Market scan** (the homepage) — opens on the featured discovery (KLED/SOL: the usual stress test says the sale survives, the exact worst case says it fails), the demo pools, and how the 191-pool panel splits by Exit Quorum, with the full ranking one click away ("Explore all pools"). Discoveries, one shareable fact per pool, and a matched pair (two pools with near-identical CoinGecko reserve and depth whose Exit Quorums differ, for example 1 vs 23) follow. "Ask in plain words" opens the panel query on the Monitor page. For a live scan, CoinGecko discovers Meteora DLMM pools in a reserve band (majors excluded). One click computes, for the same USD sale and tolerance, each pool's executable depth now, after the exact worst single exit, the conventional "largest LP" estimate, and the Exit Quorum.

Throughout, the "largest LP" (or "usual stress test") baseline removes **the LPs with the most sell-side liquidity**: each LP's capacity on the side the sale consumes, valued at bin prices (`largestByValueCurve`, `src/engine/quorum.ts`), not its total two-sided position value. On the collector panel's 20:30 UTC cycle (Dec 4), for $2,000 within 5 %, it overstates the Exit Quorum in 38 of 116 pools, while greedy removal matches the exact quorum in all 116 ([reports/panel-study.md](reports/panel-study.md); METHOD §5). Price-aware one-shot rankings (`inBandCapacityCurve`, `soloImpactCurve`) do better: on all four recordings they find the exact Q, and on one read of the panel (120 pools with Q from 1 to 10) in-band capacity finds it in 119 and solo impact in 116. On the 40-pool audit cohort the in-band ranking still gave a different Q in 45 of 236 cases (AUDIT §3.5, X8). No heuristic says whether a worse set exists; that guarantee, its witness and certificate, the reusable envelope, worst-case proceeds and the inverse are what the exact method adds (METHOD §5).

**Pool page** — opens on the answer: sellable now, still sellable if the worst LP wallet leaves, and how many LP wallets could stop the sale, with one sentence. On a live read it also compares the exit with the reserve CoinGecko reports for the pool. Next come the cheapest fix (Strengthen) and the proof (Verification); the tabs under **Deeper analysis** hold the rest. In detail, for a chosen sale size, tolerance, direction and reference (pool active bin or CoinGecko market price):

- Robust position capacity: the largest sale that survives any 0…5 withdrawals
- Least quote liquidity removed to stop the sale: the cheapest set of LPs by the quote-side liquidity they hold on the sale's side (full withdrawals), solved exactly
- When the usual "remove the largest LPs" test says the sale survives Q exits but the exact worst Q break it, the pool view says so with both numbers
- Reference-price sensitivity: Q at the reference −2 %…+2 % and at the other reference (CoinGecko vs pool)
- Exit Quorum with its robustness: the sale-size interval over which it holds, Q at ε ± 1 pt, a greedy cross-check, and the spread across attribution scenarios (address-level vs operator/fee-owner-linked owners; unattributed liquidity fixed vs withdrawable)
- ε measured all-in (price impact + fees) or on price impact only
- Executable depth as controllers withdraw: exact worst case vs conventional stress test
- Exit Quorum map: every sale size × tolerance
- Who holds the exit: bin liquidity by price, colored by the worst coalitions
- The worst coalitions themselves (off-curve addresses flagged), largest controllers
- Data coverage: share reconciliation, attribution, locks, snapshot slot spread, Token-2022 flags, pool-vs-market price
- Verification status (model exact / SDK verified / decisive coalitions confirmed / numerically stable at tested precision / protocol certified: not claimed), and engine vs Meteora SDK `swapQuote`, live, with the worst coalitions removed, and at the two states where the answer changes (worst Q−1 and worst Q removed)
- **Download Exit Certificate**: one JSON file that `scripts/verify-certificate.ts` re-derives offline
- **Download Liquidity Passport**: the same numbers in a short versioned summary for a listing or a risk memo (`taildrop-liquidity-passport/1`, [docs/PASSPORT.md](docs/PASSPORT.md)), carrying the certificate's digest
- **What changed** (state-change attribution): which part of the pool's state moved worst-case depth and Exit Quorum since an earlier snapshot, split exactly into trades, fees and LP actions (Shapley values; descriptive, not causal), with each changed LP's own effect and Q if only one of the three had changed
- **Strengthen** (TailDrop Architect in the code): for the withdrawal budgets around the Exit Quorum (any k can be picked), the least protected (locked) quote liquidity that makes the sale survive *any* k withdrawals, the bins it goes in, what spreading it evenly would cost instead, and the Exit Quorum afterwards. A linear program over the same dual breakpoints; every answer is re-checked by recomputing the worst case on the reinforced pool
- **When locks expire**: worst-case depth and Exit Quorum after each future lock release, everything else held still
- **Market run**: the share of circulating supply that can leave through this pool within ε, now and after the worst k exits, and how much of a run of a chosen size fits
- **Exit route to cash** (on demand, for pools quoted in a token that is not SOL, USDC or USDT): the exit through this pool and then the quote token's own markets, with the tolerance split between the legs and withdrawals allowed on either; a conservative bound
- Across modeled venues (on demand): the same sale routed across the token's modeled pools: other Meteora DLMM pools exactly, with an LP present in several pools counted once, and other AMMs approximated from CoinGecko balances; the redundancy premium (depth the other venues add after the worst 1, 2, 3 exits)
- Every other venue CoinGecko lists for the token, with the share this engine models

## How it works

```
CoinGecko onchain API ──► cohort discovery, USD prices, market reference, venue map
                                   │
Solana RPC ──► LbPair + all BinArrays + all PositionV2 + all LimitOrders + Clock
                                   │   (SDK decoders, bigint amounts, slot-stamped, retried until shares reconcile)
                                   ▼
        model/build.ts — per-bin net price (base + exact per-bin variable fee),
                         per-controller withdrawable capacity (protocol pro-rata, round-down),
                         locked → fixed, limit orders attributed to their owners
                                   ▼
        engine/quorum.ts — dual-breakpoint worst-case depth R_k for all k, coalitions, Q(q, ε)
                                   ▼
        validate/sdk.ts — re-quote with the official SDK on live + counterfactual bin arrays
                                   ▼
        engine/architect.ts + lp.ts — inverse: least locked liquidity so R_k ≥ q (covering LP, re-verified)
```

The math is in [docs/METHOD.md](docs/METHOD.md). Short version: executable depth after withdrawals *S* is a small LP whose dual is
`E(S) = min_{λ≥0} Σ_j c_j(S)·max(0, 1 + λ(p_j − τ))`. The two minimizations commute; for fixed λ the worst *k*-coalition removes the *k* largest weighted owner contributions; the objective only needs evaluating at λ ∈ {0} ∪ {1/(τ − p_j)}. All budgets *k = 0…n* cost `O(L·(nnz + n log n))`.

## Validation status

`reports/GATE_LATEST.md` — the research bundle's real-world feasibility gate, run on eight live Meteora DLMM pools (two with Token-2022 transfer-fee tokens), both sale directions:

- **16 / 16 pass.** Bin `liquiditySupply` equals the sum of position shares in every bin of every pool.
- **400 SDK quotes** (10 live sizes + 5 sizes after removing each of the worst k = 1, 2, 3 coalitions, per pool and side). Max relative error **8.2 × 10⁻⁶** — under the 1 bp tolerance.
- On live pools, the dual algorithm matches brute force for k = 1, 2 (559,601 pairs, max error 6 × 10⁻¹¹).

**Is Q stable?** Yes, over days ([reports/persistence.md](reports/persistence.md)). Across the 191 panel pools read every 30 minutes from Dec 3 to Dec 5, 2026, 95 % of pools at Q ≤ 1 were still at Q ≤ 1 a day later (95 % pool-clustered CI 92–97 %, 119 pools). The cross-pool rank correlation of Q from one day to the next had a median Spearman of 0.87. Q reads a pool's structure, not noise between reads.

**Does Q predict anything?** Not tested yet ([reports/t1-status.md](reports/t1-status.md)). The pre-registered test T1 (`docs/T1-AMENDMENT.md`) cannot be evaluated: every 24 h outcome window so far crosses a collection gap, so 0 samples are labelled. No outcome statistic has been computed. Until it runs, we make no claim that Exit Quorum predicts liquidity or price collapses.

**Are the wallets that can stop a sale separate owners?** Partly checked ([reports/independence.md](reports/independence.md)). Q counts owner addresses, so one operator who splits liquidity across wallets would inflate it. For each demo pool we looked for on-chain links between its LP wallets: a shared first funder of SOL, or a shared fee payer that created their positions (busy addresses such as exchanges and programs never count as a link). Then we recomputed Q with linked wallets merged. No links were found among the critical wallets of the 4 demo pools, so Q with linked wallets merged equals Q. This is weak evidence where few funders could be traced: for KLED/SOL, 1 of its 8 critical wallets. The pool page shows the check under "Who controls the exit".

**Is the pool the exit?** For some tokens ([reports/routed-exit.md](reports/routed-exit.md)). Exit Quorum counts one pool's LP wallets, but a seller can also route through other venues. Using Jupiter's quote API, we measured the largest sale of each token within 5 % of its small-size price across every venue Jupiter routes, then through Meteora DLMM pools only. Across the 115 tokens behind the 191 panel pools (quotes of Dec 5, 18:22–19:03 UTC), **Meteora DLMM carries at least 80 % of the routed exit for 21 tokens, and 18 of those have a pool at Q ≤ 1 (23 pools)**. For those pools, one wallet's withdrawal removes the token's exit, not one venue among several. For most tokens the DLMM share is smaller (median 26 %), so a seller can route around part of a withdrawal. All 4 demo pools are in that group: other venues alone take a $2,000 sale within 5 %, and each demo pool is 10–46 % of its routed exit. The pool page shows this under "Market & venues". Only venues Jupiter indexes count, and routes change by the minute.

**Read [docs/AUDIT.md](docs/AUDIT.md) before quoting results.** It records what is verified, what is not (predictive value, time stability, controller independence), the defects it found, and the test plan. Limit-order-heavy pools now pass the gate (AUDIT §11, T11). Still not exercised on live data: locked positions (none of the 191 panel pools has any) and the Token-2022 transfer-fee cap. Attribution "bounds" are currently near point estimates: Meteora positions in the pools sampled never set an operator or fee owner, so the linked scenario merges nothing.

## Limitations — what Exit Quorum does not claim

- **No probability of withdrawal.** Q is a structural property of the current state, not a forecast or a rug-pull score.
- **Controllers are addresses, not identities.** The linked scenario merges owners sharing an operator or fee owner; true common ownership may be broader, which can only lower Q. If each entity controls at most s addresses, the entity-level quorum lies between ⌈Q/s⌉ and Q; the upper end fails when one address (a vault or program PDA) acts for many independent depositors.
- **One venue type modeled exactly.** Pool views model one Meteora DLMM pool. The token-level view adds the token's other DLMM pools exactly, but other AMMs only as constant-product approximations from CoinGecko balances: their LPs are not read (reported as either unable to leave or one controller per venue), concentrated-liquidity shape is ignored, and launchpad curves and proprietary AMMs are excluded.
- **Static snapshot.** No liquidity re-entry, arbitrage or new orders during the sale.
- The dual reduction is exact for independent fixed-price bins; it does not generalize to arbitrary multi-hop AMM networks. Prior art: for fixed λ, removing the k largest owner contributions is the budgeted-uncertainty protection function of robust optimization (Bertsimas & Sim 2004), and Architect is a covering LP under that cardinality budget; "start from the failure" is reverse stress testing (Grigat & Caccioli 2017; Baes & Schaanning 2023); worst coalitions are network interdiction (Wood 1993); see also optimal CFMM routing (Angeris et al. 2022) and structural liquidity fragility in CLAMMs (Liu et al. 2026). The methods are standard. What this project adds is applying them exactly to Meteora DLMM state, checking them against the protocol's SDK, and issuing offline-verifiable certificates.

## Repository layout

```
src/engine/quorum.ts     core math (dual curve, quorum, enumeration, baselines)
src/model/build.ts       snapshot → market: fees, attribution, partitions, coverage
src/data/meteora.ts      Solana snapshot loader + share reconciliation
src/data/coingecko.ts    CoinGecko onchain client (pro/demo/public, throttle, cache)
src/data/rpc.ts          throttled, retrying Solana connection
src/data/jupiter.ts      Jupiter quote client (lite-api, throttled) and routed depth by bisection
src/independence.ts      LP wallet links (shared funder, shared position fee payer) and Q with linked wallets merged
src/research-ui.ts       per-pool view of reports/routed-exit.json for /api/research
src/validate/sdk.ts      SDK quote checks, counterfactual bin arrays
src/analysis.ts          scenarios, robustness, coalitions, maps
src/token.ts             token-level multi-venue quorum (T3)
src/engine/capital.ts    minimum withdrawn capital (exact, knapsack per dual breakpoint)
src/engine/architect.ts  inverse Exit Quorum: least protected liquidity so R_k ≥ q (src/architect.ts: per-pool frontier)
src/engine/lp.ts         small dense simplex for covering programs, with dual certificate
src/locks.ts             lock-expiry schedule
src/certificate.ts       Exit Certificate builder
src/passport.ts          Liquidity Passport (docs/PASSPORT.md, docs/passport.schema.json)
src/attribution.ts       change attribution between two snapshots (Shapley over trades / fees / LPs)
src/history.ts           kept snapshots per pool (data/history) and committed baselines (baselines/)
src/route.ts             quote asset dependency: two-leg route bound to SOL / USDC / USDT
src/verify/independent.ts  engine-free re-derivation (own dual + brute force) for the verifier
src/service.ts, server.ts  HTTP API
web/                     React UI
tests/                   vitest suite (engine; model regression on captured live pools; token merge)
scripts/gate.ts          feasibility gate → reports/
scripts/collector.ts     snapshot collector (T1/T2), collector-eval.ts analysis
scripts/panel-study.ts   largest-LP vs greedy vs exact across the panel → reports/panel-study.md
scripts/reinforcement-study.ts  Architect + Nexus across the panel → reports/reinforcement-study.md, reports/nexus.md
scripts/change-study.ts  change attribution across two panel reads + collector patterns → reports/change-study.md
scripts/route-study.ts   route to cash for every panel pool quoted outside SOL / USDC / USDT → reports/route-study.md
scripts/persistence-study.ts  is Q stable across collector cycles → reports/persistence.md
scripts/independence-study.ts  LP wallet links on the demo pools → reports/independence.md
scripts/routed-exit.ts   Jupiter routed exit vs this pool alone, demo pools and panel tokens → reports/routed-exit.md
scripts/snapshot-cache.ts  panel snapshots cached under data/study/<stamp> for the studies
```

## API

| Endpoint | |
|---|---|
| `GET /api/status` | CoinGecko tier, RPC host, slot |
| `GET /api/discover?min&max&limit` | CoinGecko long-tail DLMM cohort |
| `GET /api/pool/:address?sizeUsd&size&eps&sell&ref=pool\|market&basis=impact&verify=1` | Full analysis (robustness interval, greedy cross-check, attribution scenarios) |
| `GET /api/certificate/:address?sizeUsd&eps&sell&ref&basis` | Exit Certificate (JSON download): snapshot, bin market, R_0…R_n, Q, witness coalition, SDK quotes, sha256 digest. Check offline with `scripts/verify-certificate.ts` |
| `GET /api/architect/:address?sizeUsd&eps&sell&ref&basis&kMax` | Strengthen: least locked liquidity for k = 1…kMax, allocation by bin, single-bin and uniform baselines, Q after, verification |
| `GET /api/changes/:address?sizeUsd&eps&sell&ref&from&owners` | Change attribution against the earliest kept snapshot within 24 h (or `from`): R_k before/after, Shapley parts (market, fees, LPs), Q with one factor changed, changed LPs, patterns |
| `GET /api/route/:address?sizeUsd&eps&sell` | Route to cash for a pool quoted in a non-cash token: direct vs route worst-case depth and Q, worst split of withdrawals, best split of the tolerance, second-leg venues |
| `GET /api/passport/:address?sizeUsd&eps&sell&ref&basis&route=1&download=1` | Liquidity Passport (`taildrop-liquidity-passport/1`), anchored to an Exit Certificate digest |
| `GET /api/research/:address` | Research results for a pool: `independence` (LP wallet links, reports/independence.json) and `routedExit` (Jupiter routed exit vs this pool or vs all DLMM pools of its token, reports/routed-exit.json); `null` when the pool was not studied |
| `GET /api/featured` | The strongest real matched-market pair from `reports/matched-markets.json` |
| `GET /api/venues/:mint` | All CoinGecko venues for a token |
| `GET /api/token/:mint?sizeUsd&eps&pool` | Token-level Exit Quorum across venues: DLMM pools merged exactly (an LP in several pools counted once), other AMMs as constant-product approximations from CoinGecko balances, fixed or withdrawable |
| `GET /api/context/:address` | CoinGecko context: GT score and holders, top holders vs executable depth, composition cross-check vs chain, recent sell sizes, OHLCV volatility, holder trend, CEX/DEX ±2 % depth from tickers |
| `GET /api/trending` | CoinGecko trending Meteora pools |
| `GET /api/compare?pools=a,b&sizeUsd&eps` | Cohort comparison rows |

Market data: [CoinGecko API](https://www.coingecko.com/en/api). Analytics only — not financial advice.
