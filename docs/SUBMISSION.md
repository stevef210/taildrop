# TailDrop — Exit Quorum analytics · submission

**Track:** Long Tail hackathon, Analytics, Data & Media (CoinGecko API + Solana)
**Repo:** https://github.com/stevef210/taildrop · **Live demo:** https://taildrop-vlsp.onrender.com (free instance: the first request after idle can take ~50 s)

## One line

For a sale you're about to make in a long-tail Solana token, TailDrop tells you **how many liquidity providers would have to pull out before that sale can no longer be executed** within your price tolerance — solved exactly for a bin model of live Meteora DLMM state, checked against Meteora's own quote engine, discovered and valued through the CoinGecko API.

## The problem

Long-tail tokens look liquid until they aren't. The numbers people check — TVL, 24h volume, LP concentration (HHI), "what if the biggest LP leaves" — describe how much liquidity exists, not whether *your* sale survives the departure of the few addresses that actually hold the price range you need. Two pools with the same TVL, the same price curve and the same HHI can differ in how many withdrawals it takes to break an exit, because what matters is *who owns which price bins*.

## What TailDrop does

- **Exit Quorum Q(q, ε):** the smallest number of independent liquidity controllers whose withdrawal makes a sale of size q at average discount ≤ ε infeasible. Q = 0: the sale already doesn't fit. Q = ∞: no coalition can stop it.
- **Exact for the model, for every withdrawal budget at once.** An LP-duality reduction gives worst-case executable depth R_k for all k = 0…n without enumerating coalitions, and names the worst coalition at each k.
- **The usual stress test can give the opposite answer, and the pool view shows when.** On BTC/SOL (a Solana token with the ticker BTC, mint `C5xph2…pump`, not Bitcoin) on Dec 3, removing the 4 largest LPs leaves about $4,250 of depth within 5 %, so a $2,000 sale looks safe. The worst 4 for that sale leave about $1,620, and it fails.
- **Verification levels, stated separately.** *Model exact*: the worst case is the exact optimum of the bin model, and the swap's bin traversal order equals price order (checked per analysis; 0 violations on 60 live pools × both directions, 56,540 bins). *SDK verified*: every pool view re-quotes sales with the official Meteora SDK, live and with the worst coalitions removed. *Decisive coalitions confirmed*: the SDK fills the sale with the worst Q−1 removed and fails it with the worst Q removed, and its own depth in both states matches the model (≈ 10⁻⁹). *Numerically stable at tested precision*: Q is further from flipping than 10× the largest quote error seen, a diagnostic, not a rounding proof. *Protocol certified*: not claimed, nothing is executed on chain.
- **What a trader can act on.** *Robust position capacity*: the largest sale that still fits after any 1, 2, 3… LPs leave (R_k in USD). *Least quote liquidity removed*: the least quote-side liquidity whose full withdrawal stops the sale, solved exactly over every coalition (a knapsack per dual breakpoint, Pareto-front DP, checked against exhaustive enumeration on 1,000 markets). It is inventory removed, not the LPs' position value or loss. It separates pools Exit Quorum alone can't: on BTC/SOL four LPs can break a $2K sale, but the least liquidity that does it is $9–11K across 4–6 LPs (it moves with the market); on tOpenAI/USDC it takes one LP, holding $258K. *Reference sensitivity*: Q at the reference ±1–2 % and at CoinGecko's price; on BTC/SOL it reads 6 · 4 · 4 · 3 · 2, because Q is judged against a price. *Redundancy premium*: in the token view, the worst-case depth other venues add after k exits, with LPs tracked across pools.
- **Exit Certificate.** Any pool result downloads as one JSON file (snapshot with slots, bin market, R_0…R_n, Q, a witness coalition, SDK quotes including the decisive Q−1 and Q states, sha256 digest). `scripts/verify-certificate.ts` re-derives it offline with its own dual and brute force, without the engine's code (16 checks). The digest shows the file is unedited; it does not authenticate the chain data, which needs the accounts re-read at the recorded slots. An outside reviewer independently reproduced the BTC/SOL certificate in Python, including every 3-LP coalition (57,155).
- **Honest about its own fragility.** Each Q comes with the sale-size interval over which it holds, Q at ε ± 1 pt, a greedy cross-check, and the spread across attribution scenarios. ε can be measured all-in or on price impact only.
- **Token-level view.** The same sale routed across the token's modeled venues: other Meteora DLMM pools exactly (an LP present in several pools counts once), other AMMs approximated as constant-product from CoinGecko balances, with the excluded reserve share shown. The all-venue rows are sensitivity scenarios, not bounds.
- **Market context from CoinGecko:** whether the top holders' positions exceed the exit depth, recent sell sizes, volatility, holder trend, GT score, and CEX/DEX ±2% depth for comparison.

## How CoinGecko drives it (not decoration)

| CoinGecko API | Used for |
|---|---|
| Onchain megafilter / pools / trending / new / search | Discovering the long-tail Meteora cohort (majors excluded), the frozen 200-pool research panel |
| Token pools (venue map) + multi-pool with `include_composition` | Every venue a token trades on, and the balances that the token-level view approximates |
| Token / pool USD prices | Sale sizes in USD, the market reference price, cross-pool valuation |
| Token info (GT score, holders), top holders, holders chart | Exit-pressure context: holders whose position exceeds executable depth |
| Trades, OHLCV, volume breakdown | Recent sell-size distribution, realized volatility, sell/buy pressure |
| Core coin tickers with `depth=true` | CEX/DEX ±2% depth next to the pool's own −2% depth |

Endpoint-by-endpoint coverage and data-quality findings: [COINGECKO.md](COINGECKO.md). One finding fed straight back into the product: CoinGecko's `meteora` dex id also covers Dynamic AMM pools (4.5% of the megafilter), so discovery now checks the owning program on chain.

## How Solana drives it

Every number that decides an exit comes from chain state, read slot-stamped through the Meteora DLMM program: LbPair, every BinArray, every PositionV2, every limit order, locks, the Clock, and Token-2022 mint extensions (transfer fees are applied on input and on proceeds). Position shares are reconciled against each bin's liquidity supply before anything is computed.

## Evidence

- **Same liquidity, different exits, on real pools.** In the CoinGecko-discovered panel (~190 Meteora DLMM pools), pairs whose CoinGecko reserve and executable depth are within 15% of each other, that can both take a $2,000 sale, yet where the fragile pool's Exit Quorum is at most a third of the other's in **every** collector cycle both were read. As of the 04:00 UTC cycle (Dec 3): **24 pairs** over 9 cycles, top tOpenAI/USDC ($532K reserve, $58K depth) Q = **1** vs ANT/SOL ($500K, $66K) Q = **43** ([snapshot](../reports/matched-markets-2026-12-03T0400.md)). Markets move, so the pairs do too: as of 14:30 UTC, ANT/SOL had lost a third of its depth and dropped out, and **18 pairs** qualify over 10 cycles, top BMT/USDC ($101K, $8.8K) Q = **1** vs FLOAT/SOL ($105K, $7.9K) Q = **23** ([current](../reports/matched-markets.md)). `scripts/matched-markets.ts --cycle <time>` reproduces either.
- **Why, reproducibly, where concentration points the wrong way.** Through the 04:00 UTC cycle (9 cycles), BTC/SOL (HHI 517, largest LP 13%) had Q = 2 while baton/SOL (HHI 749, largest LP 14%), same $120K reserve, had Q = 9; by 14:30 the two had drifted apart. `scripts/explain-pair.ts` shows the mechanism: on BTC/SOL one LP holds 14% of all liquidity but **81% of the capacity inside the sale's price band**; on baton the in-band capacity is spread across LPs. A concentration screen ranks this pair backwards; Exit Quorum doesn't, because it reads who owns the bins the sale needs.
- **Protocol gate:** 8 live pools × 2 directions, 400 SDK quotes on live and worst-coalition-removed states, max relative error **8.2 × 10⁻⁶**; bin shares reconcile exactly in every bin ([GATE_LATEST.md](../reports/GATE_LATEST.md)).
- **Exactness:** matches brute force on live pools for k = 1, 2 (559,601 coalition pairs, max error 6 × 10⁻¹¹) and on 1,000 synthetic markets for all k.
- **How often the conventional stress test gives the wrong answer, across the panel.** In the Dec 3 16:00 UTC cycle, for $2,000 within 5 %, the "remove the largest LPs" test overstates the Exit Quorum in **45 of 120** pools whose quorum is 1–10 (37.5 %); for example CTM/SOL, exact Q = 1 vs 2, and ANT/SOL, 4 vs 8. Greedy removal matched the exact quorum in every pool (972/972 across sizes and tolerances): on this panel the exact method's value is the guarantee and the certificate, not a different answer ([panel-study.md](../reports/panel-study.md)). On an earlier 40-pool cohort over all sizes and tolerances, "remove the largest LPs" reports a higher quorum than the exact one in 51% of cases (244/476).
- **Concentration screens miss single points of failure:** 56 of 164 Q = 1 cases have a largest-LP share below 50%.
- **Regression tests on captured live pools** (including a Token-2022 transfer-fee pool and a limit-order pool) pin the model to the SDK's own quotes offline; 134 tests.
- **Token-level (T3), 25 tokens:** routing across every venue raises the quorum for 23/25 tokens at $2K (median depth 4.15× the single pool), and 20/25 tokens have LPs present in several of their pools, so pool counts can't simply be added. But every token whose pool had Q ≤ 1 stays at Q ≤ 3 token-wide when other venues can leave, and two stay at Q = 1 in every scenario ([token-quorum.md](../reports/token-quorum.md)).
- **Limit-order-heavy pools:** the protocol gate also passes on the three panel pools with the most limit orders (6/6, max error 5.2 × 10⁻⁸).

What is **not** established, stated up front ([AUDIT.md](AUDIT.md)): Q is not a forecast; across pools it tracks HHI closely (Spearman 0.81–0.95); a greedy heuristic gets the same Q in 97% of cases (the exact method's value is the certificate, not speed); Q is unstable over minutes on busy pools. A pre-registered predictive test (T1) is collecting data on 200 pools every 30 minutes; its result will be reported whichever way it goes.

## Demo script (≈ 3 minutes)

1. **Hook (0:00–0:20).** The landing page's real pair: same reserve, same depth, Exit Quorum 1 vs 23 (or whichever pair the latest cycle shows), held in every cycle. "The question a seller actually has: if a few LPs pull out, can I still get out? TVL can't tell these two apart." Then the pair where HHI points the wrong way.
2. **Cohort (0:20–0:50).** Scan cohort. Point to a pool with a large reserve and Q = 1 next to a smaller pool with a high Q. "Discovery and pricing are CoinGecko; the exit is decided by chain state."
3. **One pool (0:50–1:40).** Open the Q = 1 pool. Sale size and tolerance sliders; the quorum and its validity interval. "Who holds the exit": bins colored by the worst coalition. The depth curve: exact worst case vs "remove the biggest LP", and on BTC/SOL the callout where the usual test says the sale survives 4 exits and the exact worst 4 break it. Nudge the reference price strip: Q is judged against a price.
4. **Trust (1:40–2:10).** Verification: model exact / SDK verified / protocol certified (not claimed). Download the Exit Certificate and run the verifier: 16 checks pass, including brute force over every pair of LPs and the SDK at the decisive Q−1 and Q coalitions. Robustness: same Q for which sizes, at ε ± 1 pt, greedy agrees or not.
5. **Context (2:10–2:35).** Market context: top holders whose position alone exceeds the exit depth (CoinGecko top holders), recent sell sizes, CEX/DEX depth.
6. **Across venues (2:35–2:55).** "Across modeled venues": the pool's Q vs the token's Q once every pool is counted, and how many LPs sit in several pools.
7. **Close (2:55–3:00).** "Exit Quorum: how many LPs stand between you and your exit. Exact for the model, checked against the protocol, re-derivable by anyone, and honest about what it doesn't claim."

## Limits (short)

No probability of withdrawal; addresses are not identities; other AMMs in the token view are approximations with unknown LPs; static snapshot with no re-entry or arbitrage during the sale. Prior art: network interdiction (Wood 1993), CFMM routing (Angeris et al. 2022), structural fragility in CLAMMs (Liu et al. 2026). No novelty claim for the duality beyond this application.
