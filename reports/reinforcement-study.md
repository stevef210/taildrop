# Reinforcement study: protected liquidity needed across the collector panel

189 Meteora DLMM pools from the frozen collector panel, one live snapshot each (from 2026-12-03 16:40 UTC; cached under `data/study/2026-12-03-panel/`). For every pool, sale size, tolerance ε and k, TailDrop Architect finds the least locked quote liquidity, placed in bins within the tolerance, so that the sale still fits within ε after **any** k LP withdrawals. Each optimum is re-checked by recomputing the exact worst case on the reinforced pool. Baselines: the cheapest single bin that meets the same target on its own (the strongest simple rule), and an even spread over the same band.

Reproduce: `npx tsx scripts/reinforcement-study.ts --stamp 2026-12-03-panel`

## Capital to survive any k withdrawals

| ε | sale | k | already holds | needs capital | median capital | p90 | median ÷ side liquidity | best single bin costs more (median / p90; none suffices) | uniform spread costs more (median / p90) | re-checked |
|---|---|---|---|---|---|---|---|---|---|---|
| 2% | $500 | 1 | 102 | 72 (+15 impossible in band) | $305 | $489 | 1.2% | +0% / +0% | +6% / +21% | 72/72 |
| 2% | $500 | 2 | 75 | 92 (+15 impossible in band) | $304 | $490 | 1.3% | +0% / +0% | +4% / +22% | 92/92 |
| 2% | $500 | 3 | 65 | 89 (+15 impossible in band) | $316 | $490 | 1.4% | +0% / +0% | +6% / +20% | 89/89 |
| 2% | $2.0K | 1 | 61 | 113 (+15 impossible in band) | $1.3K | $2.0K | 4.7% | +0% / +0% | +5% / +20% | 113/113 |
| 2% | $2.0K | 2 | 40 | 127 (+15 impossible in band) | $1.4K | $2.0K | 5.0% | +0% / +0% | +6% / +19% | 127/127 |
| 2% | $2.0K | 3 | 34 | 120 (+15 impossible in band) | $1.5K | $2.0K | 6.0% | +0% / +0% | +5% / +19% | 120/120 |
| 2% | $5.0K | 1 | 34 | 140 (+15 impossible in band) | $3.5K | $4.9K | 13.9% | +0% / +0% | +5% / +19% | 140/140 |
| 2% | $5.0K | 2 | 21 | 146 (+15 impossible in band) | $3.8K | $4.9K | 14.9% | +0% / +0% | +4% / +16% | 146/146 |
| 2% | $5.0K | 3 | 15 | 139 (+15 impossible in band) | $3.9K | $4.9K | 15.5% | +0% / +0% | +4% / +16% | 139/139 |
| 5% | $500 | 1 | 131 | 58 | $236 | $475 | 1.3% | +0% / +0% | +8% / +25% | 58/58 |
| 5% | $500 | 2 | 112 | 70 | $314 | $475 | 1.5% | +0% / +0% | +3% / +25% | 70/70 |
| 5% | $500 | 3 | 95 | 74 | $237 | $475 | 1.5% | +0% / +0% | +10% / +25% | 74/74 |
| 5% | $2.0K | 1 | 95 | 94 | $1.2K | $1.9K | 5.4% | +0% / +0% | +7% / +25% | 94/94 |
| 5% | $2.0K | 2 | 71 | 111 | $1.3K | $1.9K | 5.7% | +0% / +0% | +6% / +23% | 111/111 |
| 5% | $2.0K | 3 | 60 | 109 | $1.3K | $1.9K | 6.8% | +0% / +0% | +7% / +21% | 109/109 |
| 5% | $5.0K | 1 | 57 | 132 | $3.2K | $4.7K | 11.2% | +0% / +0% | +6% / +20% | 132/132 |
| 5% | $5.0K | 2 | 42 | 140 | $3.4K | $4.8K | 12.5% | +0% / +0% | +4% / +18% | 140/140 |
| 5% | $5.0K | 3 | 35 | 134 | $3.6K | $4.7K | 15.0% | +0% / +0% | +4% / +18% | 134/134 |
| 10% | $500 | 1 | 151 | 38 | $403 | $451 | 1.1% | +0% / +0% | +5% / +24% | 38/38 |
| 10% | $500 | 2 | 134 | 48 | $395 | $452 | 1.5% | +0% / +0% | +5% / +25% | 48/48 |
| 10% | $500 | 3 | 115 | 54 | $239 | $450 | 1.0% | +0% / +0% | +5% / +27% | 54/54 |
| 10% | $2.0K | 1 | 118 | 71 | $1.0K | $1.8K | 6.5% | +0% / +0% | +5% / +26% | 71/71 |
| 10% | $2.0K | 2 | 95 | 87 | $1.2K | $1.8K | 5.5% | +0% / +0% | +5% / +22% | 87/87 |
| 10% | $2.0K | 3 | 82 | 87 | $1.2K | $1.8K | 6.3% | +0% / +0% | +5% / +25% | 87/87 |
| 10% | $5.0K | 1 | 86 | 103 | $3.0K | $4.5K | 13.6% | +0% / +0% | +5% / +22% | 103/103 |
| 10% | $5.0K | 2 | 63 | 119 | $3.2K | $4.5K | 14.9% | +0% / +0% | +5% / +22% | 119/119 |
| 10% | $5.0K | 3 | 51 | 118 | $3.1K | $4.5K | 16.6% | +0% / +0% | +5% / +21% | 118/118 |

## Reading it

- For a $2,000 sale within 5 %, 95 of 189 pools already survive any single withdrawal; 94 need protected liquidity, median $1.2K (5.4% of the quote liquidity already on that side). Surviving any 3 withdrawals: 60 already hold, the rest need a median $1.3K.
- Against the strongest simple rule, the cheapest single bin that meets the target alone: it costs a median 0% more than the optimum (p90 0%), is within 1 % of it in 94 of 94 cases, and no single bin suffices in 0. The optimum itself is one bin in 86 of 94 cases. So most of Architect's value here is the guarantee and the certificate, not a large saving over a good simple rule.
- Spreading the same protection evenly across the band costs a median 7% more (p90 25%) than the optimal bins.
- At ε 2%, 15 pools cannot be helped by liquidity within the tolerance at all: the all-in cost of their best bin (pool fee, plus the transfer fee on Token-2022 tokens) already exceeds 2%. Shown as "impossible in band"; a wider tolerance or a lower-fee pool is the only fix.
- Pool size is a poor guide: 115 pairs of pools whose sell-side liquidity is within 25 % of each other need at least 3× different capital for the same guarantee.

### Pools that look alike but need very different capital (ε 5 %, $2,000, k = 1)

| pool | side liquidity | capital | pool | side liquidity | capital | ratio |
|---|---|---|---|---|---|---|
| KLED / SOL | $19.7K | $40 | FO / USDT | $17.0K | $1.9K | 48.1× |
| KLED / SOL | $19.7K | $40 | ONYC / jlUSDC | $21.9K | $1.8K | 46.0× |
| KLED / SOL | $19.7K | $40 | LIT / USDC | $18.3K | $1.5K | 38.7× |
| xSOL / USDC | $9.4K | $52 | QQQ / QQQx | $10.2K | $1.9K | 35.4× |
| KLED / SOL | $19.7K | $40 | JLP / SOL | $20.4K | $1.4K | 35.3× |
| xSOL / USDC | $9.4K | $52 | MET / JUP | $9.8K | $1.8K | 35.2× |
| KLED / SOL | $19.7K | $40 | KMNO / SOL | $23.0K | $1.4K | 34.2× |
| KLED / SOL | $19.7K | $40 | PLTRx / SOL | $22.0K | $1.3K | 33.3× |
| KLED / SOL | $19.7K | $40 | LEAN / SOL | $19.0K | $1.2K | 30.5× |
| GTA6 / SOL | $22.5K | $63 | BMT / USDC | $28.0K | $1.9K | 30.0× |

## Assumptions

- Added liquidity is locked through the sale; existing positions, prices and fees are those of the snapshot; no re-entry or arbitrage during the sale.
- Only bins whose net price is within the tolerance are used, so every added unit sells at an acceptable price.
- Withdrawals are by existing owners (address partition). The added liquidity's owner is not a withdrawing controller.
- USD conversion uses CoinGecko's quote-token price from the same run.
- Capital is the quote liquidity placed in bins. Not included: deploying it (position and bin-array rent, a few SOL-cents to a few dollars, mostly refundable), the lock itself (a locked position, or a vault the seller trusts), the opportunity cost of locking, and impermanent loss while it sits in the pool. Architect sizes the liquidity; it does not price those.
