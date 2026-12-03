# TailDrop — Exit Quorum analytics · submission

**Track:** Long Tail hackathon, Analytics, Data & Media (CoinGecko API + Solana)
**Repo:** https://github.com/stevef210/taildrop · **Live demo:** https://taildrop-vlsp.onrender.com (free instance: the first request after idle can take ~50 s)

## One line

For a sale you're about to make in a long-tail Solana token, TailDrop tells you **how many liquidity providers would have to pull out before that sale can no longer be executed** within your price tolerance — computed exactly from live Meteora DLMM state, discovered and valued through the CoinGecko API.

## The problem

Long-tail tokens look liquid until they aren't. The numbers people check — TVL, 24h volume, LP concentration (HHI), "what if the biggest LP leaves" — describe how much liquidity exists, not whether *your* sale survives the departure of the few addresses that actually hold the price range you need. Two pools with the same TVL, the same price curve and the same HHI can differ in how many withdrawals it takes to break an exit, because what matters is *who owns which price bins*.

## What TailDrop does

- **Exit Quorum Q(q, ε):** the smallest number of independent liquidity controllers whose withdrawal makes a sale of size q at average discount ≤ ε infeasible. Q = 0: the sale already doesn't fit. Q = ∞: no coalition can stop it.
- **Exact, for every withdrawal budget at once.** An LP-duality reduction gives worst-case executable depth R_k for all k = 0…n without enumerating coalitions, and names the worst coalition at each k.
- **Certified against the protocol.** Every pool view re-quotes sales with the official Meteora SDK, on the live state and on counterfactual states with the worst coalitions removed.
- **Honest about its own fragility.** Each Q comes with the sale-size interval over which it holds, Q at ε ± 1 pt, a greedy cross-check, and the spread across attribution scenarios. ε can be measured all-in or on price impact only.
- **Token-level view.** The same sale routed across every venue the token trades on: other Meteora DLMM pools exactly (an LP present in several pools counts once), other AMMs approximated from CoinGecko balances.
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

- **Protocol gate:** 8 live pools × 2 directions, 400 SDK quotes on live and worst-coalition-removed states, max relative error **8.2 × 10⁻⁶**; bin shares reconcile exactly in every bin ([GATE_LATEST.md](../reports/GATE_LATEST.md)).
- **Exactness:** matches brute force on live pools for k = 1, 2 (559,601 coalition pairs, max error 6 × 10⁻¹¹) and on 1,000 synthetic markets for all k.
- **The conventional stress test is misleading:** on a 40-pool CoinGecko cohort, "remove the largest LPs" reports a higher quorum than the exact one in **51%** of cases (244/476).
- **Concentration screens miss single points of failure:** 56 of 164 Q = 1 cases have a largest-LP share below 50%.
- **Regression tests on captured live pools** (including a Token-2022 transfer-fee pool and a limit-order pool) pin the model to the SDK's own quotes offline; 82 tests.
- **Token-level (T3), 25 tokens:** routing across every venue raises the quorum for 23/25 tokens at $2K (median depth 4.15× the single pool), and 20/25 tokens have LPs present in several of their pools, so pool counts can't simply be added. But every token whose pool had Q ≤ 1 stays at Q ≤ 3 token-wide when other venues can leave, and two stay at Q = 1 in every scenario ([token-quorum.md](../reports/token-quorum.md)).
- **Limit-order-heavy pools:** the protocol gate also passes on the three panel pools with the most limit orders (6/6, max error 5.2 × 10⁻⁸).

What is **not** established, stated up front ([AUDIT.md](AUDIT.md)): Q is not a forecast; across pools it tracks HHI closely (Spearman 0.81–0.95); a greedy heuristic gets the same Q in 97% of cases (the exact method's value is the certificate, not speed); Q is unstable over minutes on busy pools. A pre-registered predictive test (T1) is collecting data on 200 pools every 30 minutes; its result will be reported whichever way it goes.

## Demo script (≈ 3 minutes)

1. **Hook (0:00–0:20).** Market scan. "These pools all look fine on TVL. The question a seller actually has: if a few LPs pull out, can I still get out?" Point at the headline tiles: median Exit Quorum, pools where one withdrawal breaks a $2K exit, and how often the usual stress test overstates.
2. **Cohort (0:20–0:50).** Scan cohort. Point to a pool with a large reserve and Q = 1 next to a smaller pool with a high Q. "Discovery and pricing are CoinGecko; the exit is decided by chain state."
3. **One pool (0:50–1:40).** Open the Q = 1 pool. Sale size and tolerance sliders; the quorum and its validity interval. "Who holds the exit": bins colored by the worst coalition. The depth curve: exact worst case vs "remove the biggest LP".
4. **Trust (1:40–2:10).** Coverage & verification tab: shares reconcile, SDK quotes match to 10⁻⁶, also with the coalition removed. Robustness: same Q for which sizes, at ε ± 1 pt, greedy agrees or not.
5. **Context (2:10–2:35).** Market context: top holders whose position alone exceeds the exit depth (CoinGecko top holders), recent sell sizes, CEX/DEX depth.
6. **Across venues (2:35–2:55).** "Across every venue": the pool's Q vs the token's Q once every pool is counted, and how many LPs sit in several pools.
7. **Close (2:55–3:00).** "Exit Quorum: how many LPs stand between you and your exit. Exact, verified, and honest about what it doesn't claim."

## Limits (short)

No probability of withdrawal; addresses are not identities; other AMMs in the token view are approximations with unknown LPs; static snapshot with no re-entry or arbitrage during the sale. Prior art: network interdiction (Wood 1993), CFMM routing (Angeris et al. 2022), structural fragility in CLAMMs (Liu et al. 2026). No novelty claim for the duality beyond this application.
