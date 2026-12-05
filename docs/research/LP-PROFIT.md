# Do some LP wallets earn more than others, and does it last?

Research note, 2026-12-04. Scripts: `research/lp-wallets/profit-fetch.ts` and `research/lp-wallets/profit.ts`. Output: `research/lp-wallets/out/profit.json` and `out/profit-summary.txt`. This follows [LP-WALLETS.md](LP-WALLETS.md).

**Short answer: yes, a little.** How well a wallet did as an LP in its earlier pools predicts how well it does in its later pools.

- On the cleanest measure the effect is small. The wallets in the top fifth by their earlier pools beat holding by a median of 0.8 % per pool afterwards. The bottom three fifths beat it by 0.2 %.
- On the full measure the gap is wider: 3.1 % against 0.3 %. Part of that measure is an estimate that cannot be checked exactly.
- This ranks past behaviour. It does not say what any wallet will do next. Addresses are public on-chain data, and this note makes no attempt to identify who controls them.

## 1. Data

- **Wallets:** 1,169 LP owner addresses. These are every non-program owner in the full Nexus owner index (`reports/nexus-owners.json`, 948 owners) plus every non-program owner in the baseline reads (375 owners); the two lists overlap. Program-owned addresses are left out, because a program's vault mixes many depositors.
- **Source:** Meteora's public data API, `https://dlmm.datapi.meteora.ag` (read-only GET requests, 4,473 calls, about 14 minutes within its rate limit). Two endpoints:
  - `GET /portfolio?user=` lists, for each pool where the wallet has closed DLMM positions in the last 365 days, the all-time deposits, withdrawals and claimed fees, in USD, in SOL and per token.
  - `GET /portfolio/open?user=` gives the open positions. They are fetched, but this note does not use them yet.
- **Unit:** one (wallet, pool) record of closed positions with deposits ≥ $100. That gives 114,389 records from 1,094 wallets; 879 of those wallets have at least 5 records.
- **Check:** on all 114,389 records, the API's PnL equals withdrawals + claimed fees − deposits exactly.
- **Truncation:** 179 very active wallets have more than 400 pools. For them only the 400 most recently closed are fetched.
- **Storage:** the raw responses (211 MB) are kept out of git (`out/profit-raw/`). Only aggregates and the top and bottom 25 wallets are committed.

## 2. The measure: edge over holding

Raw PnL mostly measures what the two tokens did. Most of these pools are quoted in SOL, so a wallet can lose 36 % in USD and gain 16 % in SOL on the same position. The measure here is what the LP got back compared with simply holding what it put in:

> **edge = (withdrawals + claimed fees − value of the deposited tokens at exit) / deposits**

- Each token is valued at its average USD price over the wallet's withdrawals of that token. When none was withdrawn, its fee claims are used instead.
- Edge combines three things: fee income, the loss to price moves inside the range (impermanent loss), and timing.
- It ignores how long the money was deployed. A wallet that stays longer collects more fees.

**Exact edge.** On 70,600 records (62 %) the wallet deposited only the quote token. There, holding means holding the quote, so the edge is exact:

- for a stablecoin quote, it is the USD PnL %;
- for SOL, it is the API's own SOL-denominated PnL %.

On those records the estimated edge matches the exact one closely: median difference 0.015 percentage points, Spearman 0.97.

| | median | 10th – 90th percentile | share > 0 |
|---|---|---|---|
| Edge over holding | +0.3 % | −2.5 % to +4.8 % | 71.7 % |
| Raw PnL % (USD) | +0.2 % | | 59.8 % |
| Fee yield (claimed fees / deposits) | 1.4 % | | |

## 3. Does it persist?

**The test.** Each wallet's records are split at its median close time. Then the deposit-weighted edge of the earlier half is compared with that of the later half, across wallets, using Spearman ρ.

- Only wallets with at least 4 records are included.
- The p-value comes from 5,000 random re-pairings of wallets. A p of "< 0.001" means none of those re-pairings did as well. Every test below reached that floor.
- The "random split" row splits each wallet's records at random instead of by time. It tests whether a wallet effect exists at all, not whether it predicts.

| Measure | ρ, earlier → later | wallets |
|---|---|---|
| **Exact edge** (quote-only deposits, no estimate) | **0.21** | 558 |
| Exact edge, random split | 0.25 | 558 |
| Estimated edge, all records | 0.41 | 914 |
| Estimated edge, wallets with ≥ 8 records | 0.47 | 798 |
| Edge relative to the pool's median wallet (pool choice removed) | 0.44 | 903 |
| Estimated edge on the exact-edge records only | 0.20 | 558 |
| Estimated edge on the other records (two-sided or base-token deposits) | 0.44 | 792 |
| Fee yield | 0.75 | 914 |
| Price part (edge − fee yield), exact records | 0.64 | 558 |
| Raw PnL % (USD) | 0.23 | 914 |
| Larger half of wallets by deposits / smaller half | 0.45 / 0.39 | 457 / 457 |

What this shows:

1. **A wallet effect exists, and it predicts later results.**
   - It survives the exact measure: ρ 0.21.
   - It survives comparing each wallet only with others in the same pool: ρ 0.44. So it is not only a matter of which pools a wallet picks.
   - It holds for small and large wallets alike.
2. **The estimate does not create the signal.** On the same records, the estimated edge persists just as the exact one does: 0.20 against 0.21.
   - The stronger persistence (0.44) comes from the other kind of record, where wallets deposit both tokens or only the base token.
   - Those records cannot be checked exactly from pool-level totals. Multi-step deposits and withdrawals make the "value at exit" of the deposited tokens an average.
   - So 0.21 is the figure to trust, and 0.41 is an upper bound.
3. **Style persists most.**
   - Fee yield persists at ρ 0.75, and the price part at ρ 0.64. Wallets that keep picking volatile, high-fee pools keep earning large fees and keep losing more to price moves.
   - The net edge persists less, because those two partly cancel.
4. **Raw PnL ranks worse than edge** (ρ 0.23), because it mixes in what SOL and each token did.

**What a ranking would have delivered.** Each wallet's later-half results, grouped by its earlier-half fifth (quintile):

| Earlier-half fifth | exact edge: later median | later > 0 | all records: later median | later > 0 |
|---|---|---|---|---|
| Q1 (worst) | 0.2 % | 70 % | 0.3 % | 70 % |
| Q2 | 0.2 % | 83 % | 0.2 % | 89 % |
| Q3 | 0.2 % | 91 % | 0.4 % | 91 % |
| Q4 | 0.4 % | 86 % | 1.1 % | 89 % |
| Q5 (best) | 0.8 % | 85 % | 3.1 % | 87 % |

The top fifth regresses toward the middle (exact: 1.6 % → 0.8 %; all records: 4.6 % → 3.1 %), but it stays ahead. The worst fifth improves to the level of the middle, so the signal is mostly about who is *good*, not who is bad.

## 4. A ranking

Each wallet's score is its median edge per pool, shrunk toward the population median (0.4 %). A wallet with n pools keeps the fraction n / (n + 7.3) of its distance from that median. The 7.3 comes from the ratio of within-wallet to between-wallet spread.

`out/profit.json` lists the top and bottom 25 wallets with at least 5 pools, with:

- pools, deposits, win rate, fee yield and raw PnL;
- "exact share", the fraction of the wallet's records where the edge is exact.

The top of the ranking needs care:

- **It rests on the unverifiable kind of record.** The median exact share of the top 25 is 0 %: they deposit both tokens.
- **It is dominated by small, high-fee wallets.** The median of the top 25 is $27K in deposits, with fee yields of 15–29 % in volatile SOL pairs.
  - `BZrG…VL9V`: 79 pools, median edge 14.0 %, wins 73 %.
  - `6QRb…BQZU`: 178 pools, 9.9 %, wins 76 %, about half of its records exact.
- **Large wallets with a positive price part are suspect.** `7Nh7…7oRw` ($1.7M deposited, 143 pools) has a median edge of 7.3 % but a fee yield of only 0.9 %, so the rest of its edge is the estimated "price part". A static position cannot beat holding on price alone. That would need timing, or it is an artefact of the averaged exit value. This should be checked against the API's per-position event history (`/positions/{address}/historical`) before anyone relies on it.

## 5. Link to TailDrop's exits

**The wallets exits depend on are ordinary LPs.** There are 103 wallets with Nexus M ≥ 25 % in some pool and at least 3 records. Their median edge is 0.41 %, the same as the other 859 wallets (0.41 %). Their win rate is the same too, 73 % against 72 %.

**Leaving the sale side does not follow from a bad record, at least here.** In the change study, the top-changed owners that left a pool (exited or reduced, 23 wallets) had a median edge of 0.26 %. Those that added (18 wallets) had 0.20 %. Both groups are small and the difference is not meaningful.

What it could add to the product (not built):

- **A track record next to each critical wallet.** For example: "beat holding in 87 % of its last 143 pools; median edge +7 %; mostly two-sided." This describes the wallet's behaviour, not who it is, and needs the same caveats as above.
- **Pool selection by good LPs as a feature for Undertow (paper trading only).** One feature would be the share of a pool's depth held by wallets in the top fifth. It must be pre-registered and tested out of sample, as the Undertow spec requires. It has not been tested here.

## 6. Limits

- **Survivors only.** The wallets are those holding liquidity in the panel pools now. Wallets that lost and stopped providing liquidity are not here, which is why the median edge is positive.
  - Selecting on overall success tends to make a wallet's halves *negatively* related.
  - So survivorship biases the persistence test down, not up.
- **Time is ignored.** Edge is per pool, not per day.
  - A wallet that holds longer collects more fees.
  - Part of the persisting fee yield may simply be persisting holding times.
- **Window.** The API covers closes in the last 365 days, and the most recent 400 pools for the 179 most active wallets. A record aggregates all closed positions of a wallet in a pool, so the two halves can overlap in time.
- **Exit value.** For two-sided and base-token deposits, the exit value of the deposited tokens uses average withdrawal prices (§2). This is the main reason to trust the exact figures over the full ones.
- **Third-party data.** All profit numbers come from Meteora's data API, not from TailDrop's own reads, and were not re-derived on-chain. A wallet's DLMM positions in other venues or through other programs are not included.
- **Open positions** (`/portfolio/open`) were fetched but not used. Unrealised PnL would add the most recent behaviour.

## 7. Reproduce

```
npx tsx research/lp-wallets/wallets.ts
npx tsx research/lp-wallets/profit-fetch.ts     # ~14 min, Meteora data API, resumable; out/profit-raw/ (gitignored)
npx tsx research/lp-wallets/profit.ts           # out/profit.json; the printed output is out/profit-summary.txt
```

The permutation tests use a fixed seed. A new fetch will differ, because the API returns the last 365 days as of the fetch and open positions keep closing.
