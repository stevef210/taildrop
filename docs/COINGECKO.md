# CoinGecko API coverage

Every CoinGecko endpoint relevant to a Solana long-tail exit analysis, and what Exit Quorum does with it.

- **Source:** docs.coingecko.com (endpoint overview and reference pages), read 2026-12-03.
- **Probe:** `npx tsx scripts/cg-probe.ts` checks each endpoint with the configured key and writes `reports/coingecko-probe.json`. The key is read from `.env` and never logged.
- **Plan:** our key resolves to the **pro** tier (`pro-api.coingecko.com`). 27 of 30 onchain probes succeed; the exceptions are listed in the last section.

Client: `src/data/coingecko.ts`. Context assembly: `src/context.ts`.

Consumers:
- `GET /api/context/:pool` returns token risk, holder pressure, composition check, flow, volatility, holder trend and other exits.
- `scripts/collector.ts` records pool-level data every 30 min and token-level data every 6 h.
- `scripts/collector-eval.ts` uses CoinGecko signals as the baselines Exit Quorum must beat.

## Onchain (GeckoTerminal) endpoints

| Endpoint | Plan | Used | Where / why |
|---|---|---|---|
| `/pools/megafilter` | Analyst+ | **yes** | Cohort discovery: Solana, `meteora`, reserve band, sorted by 24h volume. Frozen collector panel. |
| `/networks/solana/dexes/meteora/pools` | all | **yes** | Discovery fallback without megafilter. |
| `/networks/solana/pools/{address}` | all | **yes** | Pool summary for one-off analyses. |
| `/networks/solana/pools/multi/{addresses}` (≤ 50) | all | **yes** | Each collector cycle: price, reserve, multi-window volume, tx and price change. Called with `include_composition` and `include_volume_breakdown`. |
| ↳ `include_composition` | all | **yes** | CoinGecko's pool token balances, compared against the balances we read from chain (`composition` section). |
| ↳ `include_volume_breakdown` | all | **yes** | 24h buy and sell volume. The sell/buy ratio is a T1 baseline feature. |
| ↳ `locked_liquidity_percentage` | all | **yes** | Recorded, but null for all DLMM pools probed. Our onchain lock reading is used instead. |
| `/networks/solana/tokens/{mint}/pools` | all | **yes** | Venue map: every pool for the token, across all DEXs. |
| `/simple/networks/solana/token_price/{addresses}` | all | **yes** | USD fallback when a pool summary lacks a price. |
| `/networks/solana/tokens/{mint}/info` | all | **yes** | **GT score** (+ details, verified), **holder count and distribution**, mint/freeze authority, honeypot flag, developer holding, categories. GT score is CoinGecko's own token-quality score; T1 reports it as a reference model. |
| `/networks/solana/tokens/{mint}/top_holders` | Analyst+ | **yes** | **Exit pressure.** Non-LP top holders whose position alone exceeds executable depth, and how many times their combined value oversubscribes the exit. |
| `/networks/solana/tokens/{mint}/holders_chart` | Analyst+ | **yes** | Holder-count trend (24h / 7d). |
| `/networks/solana/pools/{pool}/ohlcv/{timeframe}` | all | **yes** | Hourly OHLCV, used for 24h realized volatility and 7d drawdown (context) and the T1 volatility baseline. |
| `/networks/solana/pools/{pool}/trades` | all | **yes** | Recent sell sizes (p50, p90, max) against worst-case depth (`flow`). |
| `/networks/solana/trending_pools` | all | **yes** | `GET /api/trending`: trending Meteora pools as an alternative discovery list. |
| `/networks/solana/new_pools` | all | client | `newPools()`. Not yet surfaced in the UI. |
| `/search/pools` | all | client | `searchPools()`, for UI search by symbol. |
| `/networks/solana/tokens/{mint}` | all | client | Token market data (`tokenInfo()`). Mostly superseded by `/info` + pools multi. |
| `/networks/solana/tokens/multi/{mints}` (≤ 50) | all | probed | Not needed: token price comes through pools multi. |
| `/networks/solana/tokens/{mint}/ohlcv/{tf}` | Analyst+ | probed | Pool OHLCV is preferred: it measures the pool we model, not the most liquid one. |
| `/networks/solana/tokens/{mint}/trades` | Analyst+ | probed | Cross-pool trades. Candidate for token-level quorum (T3). |
| `/networks/solana/pools/{pool}/info` | all | probed | Duplicates token info. |
| `/networks`, `/networks/solana/dexes` | all | probed | Dex ids (`meteora` = Meteora; see caveat below). |
| `/tokens/info_recently_updated` | all | probed | Not network-filterable, so not useful here. |
| `/pools/trending_search` | Analyst+ | probed | Attention signal. Candidate T1 feature. |
| `/categories`, `/categories/{id}/pools` | Analyst+ | probed | Token categories already come through token info. |
| `/networks/solana/pools/{pool}/liquidity_events` | Analyst+ | **unavailable** | API answer: *"Liquidity events are not tracked for this network or DEX."* No CoinGecko source exists for Meteora LP adds and removals. **Exit Quorum's onchain position reconstruction fills exactly this gap.** |
| `/networks/solana/pools/{pool}/trades/range` | Analyst+ | **failed** | 400 "Invalid range" with the documented unix and ISO parameters. Plain `/trades` (last 300 trades / 24 h) is used instead. |
| `/networks/solana/tokens/{mint}/top_traders` | Analyst+ | **failed** | 408 "Request timed out" twice on the probe token. Retry later; not required. |
| Wallet endpoints (`/wallets/...`) | Analyst+ | no | Candidate for controller clustering (T4): LP owner funding and balances. |

## Core endpoints

| Endpoint | Plan | Used | Where / why |
|---|---|---|---|
| `/coins/solana/contract/{mint}` | all | **yes** | Resolves a mint to a CoinGecko coin id. 404 means the token is not listed on CoinGecko; most long-tail panel tokens are not. The same answer's `categories` and `asset_platform_id` tag each pool's token on the homepage (`GET /api/asset-tags`, `src/asset-kind.ts`): *Tokenized stock*, *Tokenized asset* or *From another chain*, whose holders have exits outside Solana pools. |
| `/coins/{id}/tickers?depth=true` | all | **yes** | **Other exits.** Every CEX and DEX ticker, with CoinGecko's **±2% depth** (`cost_to_move_down_usd`) and spread. The context compares CEX and DEX −2% depth with this pool's own −2% depth from chain. |
| `/coins/{id}/contract/{mint}/market_chart` | all | no | Pool OHLCV covers price history. |
| `/coins/markets`, `/global`, `/search/trending`, `/exchanges/*` | all | no | Not pool-level. |

## Data-quality findings from CoinGecko ↔ chain comparisons

- **`meteora` covers two programs.** 9 of 200 megafilter pools (4.5%) are owned by the Meteora Dynamic AMM program (`Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB`), not DLMM (`LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`). Discovery and the collector now check the owner program on chain (`poolPrograms`).
- **Composition agrees within a few %** on active pools. ANT/USDC: chain vs CoinGecko +2.7% base, −3.7% quote. That is consistent with CoinGecko's indexing lag on a pool trading $20M a day.
- **SI/SOL showed −18% base once; the transfer-fee hypothesis is refuted.** SI is a Token-2022 transfer-fee token, so withheld fees in the reserve account were the suspect. `scripts/composition-check.ts` (2026-12-03) reads each reserve token account, its withheld transfer fees and the amounts in bins. Both Token-2022 reserves (SI, ANT) hold **0 withheld fees**. CoinGecko's SI balance was then +4.1% vs the reserve and SOL −0.4%; ANT/USDC +4.2% / −1.9%. Bins hold 1–2% less than the reserve accounts, most likely unclaimed LP and protocol fees. The −18% did not reproduce, so the gap is consistent with indexing lag on fast-moving pools, not a structural difference. The token-level view therefore uses CoinGecko balances only for non-DLMM venues, and chain state wherever it can.
- **Holder labels.** `top_holders` labels known pool vaults "LP" (ANT: 4 of 10). Some holders are vaults of other venues without a label, so the exit-pressure counts are upper bounds on *independent* holder pressure.

## Access period and data terms

- **Analyst access.** The pro tier above is the complimentary CoinGecko Analyst access offered to hackathon entrants. Per the competition rules, **Dec 12, 2026, 23:59 UTC is the deadline to claim it**, and the access itself **runs to Dec 31, 2026**. Confirm both dates on the competition listing. Without the key the client falls back to the public GeckoTerminal API (README, Configuration); megafilter discovery, `top_holders` and `holders_chart` need Analyst+, so those panels would degrade. Which ones go empty on a Demo key has not been tested.
- **Retention (API Terms 6.1.1: refresh cached Data "at least every 24 hours").** Live CoinGecko responses are kept at most 24 h (`src/data/coingecko.ts`, the ticker, asset tags). Committed files are served under the same rule (`src/cg-retention.ts`): once a recording's or a collector table's CoinGecko read is 24 h old, CoinGecko's own figures are withheld from what the site serves, with the reason shown. These are reserve, volume, price change, FDV, market cap, trade counts, GT score, holder counts and distribution, top holders with USD values, CEX/DEX tickers, the indexed pool balances, and the venue list's market fields. TailDrop's results stay: depth, Q, curves, certificates, venue shares, trade-size percentiles and volatility computed from trades and OHLCV, and the USD prices a result was computed at, which the certificate binds. `COINGECKO_RETENTION=off` serves the files as committed.
- **Redistribution (API Terms 4.1.6, 6.2).** The collector output (`data/`) and the API response cache (`cache/`) are gitignored. As of Dec 5 the committed recordings (`examples/*/{pool,context,venues,token,changes,passport}.json`) still hold CoinGecko figures as read, and `reports/panel-latest.json` and `reports/matched-markets*.json` hold pool reserves. `scripts/strip-coingecko.ts --out <dir>` writes the recordings without them, for review, before any committed file is replaced. `reports/coingecko-probe.json` keeps one truncated sample per endpoint as evidence of the integration. Any later release of collector data will be checked against CoinGecko's API terms first, and raw CoinGecko fields stripped or cleared with the organizers.

## Rate budget (pro key)

- **Collector, per 30-min cycle:** 4 pools-multi calls. Token refresh: about 3–4 calls per token every 6 h, roughly 600 per refresh.
- **Total:** about 2,600 calls a day, or 80K a month. Well inside paid-plan quotas.
- **Spacing:** the client throttles to 130 ms between calls, serves stale cache on 429, and caches on disk in `cache/coingecko`.
