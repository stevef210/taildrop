# T3 — token-level vs pool-level Exit Quorum

**Exploratory.** Only the DLMM venues are exact; every other venue is a constant-product approximation from CoinGecko balances, at most 20 venues per token are read (so part of each token's reserve is not modelled; see "Reserve modeled"), and redemption or unwrapping is not modelled. The comparison is indicative, not a measured token-level exit.

Generated 2026-12-03T17:48:07.215Z. ε = 5% (all-in, vs CoinGecko USD price). 25 panel tokens with ≥ 2 modeled venues.

Token Q merges every venue the seller can route to. DLMM pools are exact from chain state, and an address providing liquidity in several pools counts once. Other AMMs are constant-product approximations from CoinGecko balances: either liquidity that cannot leave (*fixed*), or each venue as one controller that can withdraw (*withdrawable*). Launchpad bonding curves are excluded.

| Sale | Tokens | DLMM merged: higher / same / lower than pool Q | All venues, fixed | All venues, withdrawable | Median depth, all venues ÷ pool |
|---|---|---|---|---|---|
| $2,000 | 25 | 21 / 4 / 0 | 21 / 4 / 0 | 21 / 4 / 0 | 2.06× |
| $10,000 | 25 | 18 / 7 / 0 | 21 / 4 / 0 | 21 / 4 / 0 | 2.06× |

## Per token

| Token (panel pool) | Venues (DLMM) | Shared LPs | Reserve modeled | Pool depth | Pool Q@$2,000 | DLMM merged | All, fixed | All, withdrawable |
|---|---|---|---|---|---|---|---|---|
| ANT / USDC | 20 (6) | 10 | 34% | $254,776 | 9 | 107 | 120 | 110 |
| BRK.Bx / SOL | 20 (2) | 2 | 21% | $26,270 | 6 | 11 | 12 | 12 |
| HYPE / SOL | 20 (6) | 41 | 50% | $577,004 | 76 | 435 | 435 | 435 |
| STONK / SOL | 20 (4) | 9 | 35% | $38,081 | 94 | 115 | ∞ | 121 |
| Bonk / USDC | 20 (4) | 8 | 36% | $19,204 | 3 | 8 | 14 | 10 |
| Warren / SOL | 20 (3) | 0 | 18% | $101 | 0 | 0 | 0 | 0 |
| SPCX / SOL | 20 (5) | 3 | 71% | $180,042 | 31 | 61 | ∞ | 62 |
| Jellykit / SOL | 20 (2) | 0 | 9% | $99 | 0 | 0 | 0 | 0 |
| CLAUDIA / SOL | 20 (6) | 22 | 92% | $18,363 | 64 | 118 | ∞ | 119 |
| FIGHT / USDC | 20 (2) | 0 | 74% | $7,426 | 1 | 1 | 1 | 1 |
| NVDAx / USDC | 20 (6) | 7 | 7% | $10,627 | 7 | 98 | 98 | 98 |
| SI / SOL | 20 (4) | 10 | 92% | $6,662 | 9 | 39 | ∞ | 41 |
| TTWO / SOL | 20 (3) | 4 | 6% | $20,076 | 11 | 15 | 15 | 15 |
| USELESS / SOL | 20 (5) | 0 | 84% | $17,563 | 11 | 14 | ∞ | 17 |
| ZEC / USDC | 20 (4) | 11 | 11% | $34,971 | 20 | 79 | ∞ | 82 |
| wNEAR / USDC | 20 (2) | 0 | 35% | $57,377 | 6 | 38 | 55 | 40 |
| CLOUD / USDC | 20 (4) | 0 | 75% | $9,295 | 1 | 1 | 1 | 1 |
| wXMR / SOL | 20 (4) | 0 | 80% | $5,822 | 4 | 10 | ∞ | 20 |
| DOGE / SOL | 20 (3) | 0 | 48% | $14,528 | 7 | 11 | 11 | 11 |
| PUMP / SOL | 20 (5) | 5 | 86% | $23,907 | 4 | 67 | ∞ | 69 |
| ORE / SOL | 20 (6) | 6 | 63% | $7,681 | 10 | 16 | 24 | 18 |
| CARDS / SOL | 20 (5) | 7 | 19% | $54,542 | 33 | 68 | 68 | 68 |
| MET / USDC | 20 (6) | 7 | 38% | $16,014 | 9 | 115 | ∞ | 116 |
| mihao / SOL | 20 (5) | 6 | 44% | $6,065 | 16 | 25 | 25 | 25 |
| PEPE / SOL | 20 (2) | 2 | 63% | $20,495 | 12 | 16 | ∞ | 18 |

Q = ∞: no coalition can push depth below the sale. Q = 0: depth is below the sale already.
