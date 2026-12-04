# Change study: which part of the pool state changed when Exit Quorum moved

Two full reads of the collector panel, `2026-12-03-panel` and `2026-12-03-b`, 29.46 minutes apart per pool (28.35–29.64). 189 DLMM pools in both (11 skipped: missing, not DLMM, or no USD price). Sale: $2,000 of the base token at the later price, within 5% of the pool price.

For each pool the change in every worst-case depth R_k (k = 0…5) is split exactly into three components of the pool state: **market state** (active bin and each bin's token mix, share values conserved: what trades and price moves change), **fee state** (fee parameters and the decaying volatility state) and **LP allocation** (positions added, withdrawn or moved, limit orders, locks), as Shapley values over 8 mixed states. The split is an accounting identity between two observed states, not a causal attribution, and a fall in depth is not by itself an LP withdrawal: most moves here are in the market-state component. Largest residual |Σ parts − change| / R_0 over all pools and k: 4.4e-16.

## What moved

| | Pools | Market state largest | Fee state largest | LP allocation largest |
|---|---:|---:|---:|---:|
| Depth with no withdrawals moved ≥ 1% | 158 | 125 | 12 | 21 |
| Depth after the worst single exit moved ≥ 1% | 154 | 119 | 12 | 23 |

- Exit Quorum changed in **51** of 189 pools (36 up, 15 down). The new Q is reached by changing only the market state in 25, only the fee state in 0, only the LP allocation in 2; by more than one factor alone in 4. In the other 20 no single factor alone gives the new Q: each moves it partway, or they only do it together.
- The fee-state component is at least a quarter of the change in 27 pools: the variable fee decays with time, so depth can move with no trade and no change in LP allocation.
- In 28 pools the LP-allocation component offsets at least a fifth of the market-state component in the worst-exit depth (consistent with, but not proof of, LPs re-centering after the price moved).
- 104 pools had at least one LP change positions: 87 added, 76 rebalanced, 75 exited, 50 new, 35 reduced, 35 moved (top 5 per pool by capacity change).
- Patterns: tvl-flat-depth-falls 40, tvl-falls-depth-rises 0, tvl-rises-quorum-falls 1, price-rises-depth-falls 9, price-falls-depth-falls 15, more-lps-same-resilience 7.
- Depth is counted in tokens sold for a fixed sale, as Exit Quorum is, so part of every price-related move is the price itself; it is in the market-state component.

## Largest Exit Quorum moves

| Pool | Minutes | Q | R_1 before → after | Market state | Fee state | LP allocation | Alone gives new Q | Top LP change |
|---|---:|---|---|---:|---:|---:|---|---|
| STONK / SOL `zxTp` | 29 | 84 → 93 | $32.0K → $32.9K | $448 | $0 | $424 | none alone | DeNP… added ($271) |
| ZBCN / SOL `7U8D` | 29 | 11 → 4 | $8.1K → $4.5K | −$5.7K | −$0 | $2.1K | market | Gzr5… added ($69) |
| HYPE / SOL `81Gp` | 29 | 202 → 207 | $566.6K → $636.7K | $70.0K | $297 | −$167 | market | 92Ww… new ($2.7K) |
| ZEC / USDC `9ToM` | 29 | 16 → 20 | $20.8K → $19.6K | $1.8K | $59 | −$3.1K | none alone | A7U7… exited (−$4.6K) |
| SI / SOL `AG1E` | 30 | 1 → 5 | $1.9K → $2.8K | $1.3K | −$316 | $11 | none alone | RZFS… exited (−$3) |
| ANT / USDC `3p56` | 29 | 16 → 13 | $15.2K → $13.4K | −$2.3K | −$0 | $466 | none alone | 8Zjv… exited (−$287) |
| CLAUDIA / SOL `4Xta` | 29 | 62 → 65 | $16.4K → $17.2K | $745 | −$11 | $67 | none alone | zmpM… added ($87) |
| SI / SOL `8uwF` | 29 | 0 → 3 | $1.4K → $2.7K | $813 | $480 | $1 | none alone | EuPt… added ($3) |
| Rings / SOL `5zXu` | 29 | 8 → 5 | $3.8K → $2.7K | −$941 | $38 | −$175 | none alone | 2g9b… exited (−$6) |
| CARDS / SOL `JCWh` | 29 | 10 → 7 | $14.0K → $10.8K | −$3.3K | $151 | −$0 | market | HZJt… rebalanced (−$0) |

## Largest moves in depth after the worst single exit

| Pool | R_1 before → after | Market state | Fee state | LP allocation |
|---|---|---:|---:|---:|
| HYPE / SOL `81Gp` | $566.6K → $636.7K (12.4%) | $70.0K | $297 | −$167 |
| HYPE / SOL `6oQ9` | $409.2K → $392.2K (-4.2%) | −$16.8K | $721 | −$931 |
| ANT / USDC `8GTC` | $21.6K → $36.1K (67.2%) | $6.5K | $975 | $7.1K |
| HYPE / USDC `ANCx` | $210.9K → $201.1K (-4.6%) | −$10.0K | $255 | −$53 |
| JupSOL / INF `H1tk` | $31.3K → $21.7K (-30.6%) | −$9.6K | $0 | $0 |
| SPCX / USDC `7nVQ` | $88.9K → $82.2K (-7.6%) | −$6.7K | $0 | $0 |
| ZEC / SOL `ForW` | $23.0K → $28.2K (22.4%) | $1.2K | $449 | $3.5K |
| MET / USDC `5hbf` | $9.2K → $12.9K (40.3%) | $659 | $0 | $3.0K |
| ZBCN / SOL `7U8D` | $8.1K → $4.5K (-44.2%) | −$5.7K | −$0 | $2.1K |
| CARDS / SOL `JCWh` | $14.0K → $10.8K (-22.5%) | −$3.3K | $151 | −$0 |

## Collector cycles: patterns only

The collector keeps derived numbers per cycle (depth curves, Q, pool value, price, controller count), not full snapshots, so its history cannot be attributed. Classified with the same rules instead: 2809 consecutive-cycle pairs over 191 pools from 1 day file.

- Q at $2,000 / 5% moved in 695 pairs (24.7%); depth with no withdrawals moved ≥ 5% in 1316; pool value moved ≥ 5% in 239.
- Pool value within 1% while depth moved ≥ 5%: 757 pairs. Reported liquidity does not see these moves.

| Pattern | Pairs | Examples |
|---|---:|---|
| Pool value about unchanged, but executable depth fell: liquidity moved out of the sale's price range or was traded through | 544 | ANT / USDC (12-03 03:00); BRK.Bx / SOL (12-03 00:30); HYPE / SOL (12-03 00:30) |
| Pool value fell, yet executable depth rose: the liquidity that left was not where the sale executes | 36 | Warren / SOL (12-03 02:00); Jellykit / SOL (12-03 01:00); FIGHT / USDC (12-03 14:30) |
| Pool value rose, yet fewer withdrawals now break the sale: new liquidity is concentrated in fewer hands where the sale executes | 15 | ANT / USDC (12-03 17:00); HYPE / SOL (12-03 17:00); SI / SOL (12-03 00:30) |
| Price rose and executable depth fell: the sale's liquidity is now further from the price | 203 | ANT / USDC (12-03 14:30); BRK.Bx / SOL (12-03 14:30); HYPE / SOL (12-03 15:00) |
| Price fell through the bins the sale would use: trades consumed the exit | 138 | BRK.Bx / SOL (12-03 15:00); STONK / SOL (12-03 14:30); Bonk / USDC (12-03 14:30) |
| More LPs, about the same depth after the worst exit: the new positions add little where it matters | 141 | ANT / USDC (12-03 15:00); BRK.Bx / SOL (12-03 00:30); HYPE / SOL (12-03 00:30) |

Static decomposition of two observed states. It says which component of the state changed, not why anyone traded or moved liquidity, and not that a depth change was a withdrawal. Generated by `scripts/change-study.ts` in 19 s.
