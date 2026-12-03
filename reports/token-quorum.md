# T3 — token-level vs pool-level Exit Quorum

Generated 2026-12-03T02:46:33.484Z. ε = 5% (all-in, vs CoinGecko USD price). 25 panel tokens with ≥ 2 modeled venues.

Token Q merges every venue the seller can route to. DLMM pools are exact from chain state, and an address providing liquidity in several pools counts once. Other AMMs are constant-product approximations from CoinGecko balances: either liquidity that cannot leave (*fixed*), or each venue as one controller that can withdraw (*withdrawable*). Launchpad bonding curves are excluded.

| Sale | Tokens | DLMM merged: higher / same / lower than pool Q | All venues, fixed | All venues, withdrawable | Median depth, all venues ÷ pool |
|---|---|---|---|---|---|
| $2,000 | 25 | 22 / 3 / 0 | 23 / 2 / 0 | 23 / 2 / 0 | 4.15× |
| $10,000 | 25 | 20 / 5 / 0 | 21 / 4 / 0 | 21 / 4 / 0 | 3.95× |

## Per token

| Token (panel pool) | Venues (DLMM) | Shared LPs | Reserve modeled | Pool depth | Pool Q@$2,000 | DLMM merged | All, fixed | All, withdrawable |
|---|---|---|---|---|---|---|---|---|
| ANT / USDC | 20 (6) | 14 | 94% | $322,246 | 9 | 126 | ∞ | 134 |
| BRK.Bx / SOL | 20 (2) | 3 | 92% | $26,252 | 7 | 16 | ∞ | 26 |
| HYPE / SOL | 20 (6) | 27 | 98% | $311,209 | 60 | 396 | ∞ | 402 |
| STONK / SOL | 20 (4) | 10 | 3% | $56,805 | 55 | 64 | ∞ | 76 |
| Bonk / USDC | 20 (3) | 3 | 86% | $27,870 | 3 | 8 | 9 | 9 |
| Warren / SOL | 20 (5) | 7 | 94% | $2,322 | 2 | 3 | ∞ | 8 |
| SPCX / SOL | 20 (4) | 3 | 89% | $268,980 | 54 | 83 | ∞ | 91 |
| Jellykit / SOL | 20 (3) | 2 | 65% | $571 | 0 | 0 | 7 | 1 |
| CLAUDIA / SOL | 20 (6) | 21 | 96% | $26,391 | 92 | 155 | ∞ | 158 |
| FIGHT / USDC | 20 (4) | 0 | 100% | $6,646 | 1 | 1 | 1 | 1 |
| NVDAx / USDC | 20 (6) | 11 | 100% | $9,982 | 7 | 112 | ∞ | 119 |
| SI / SOL | 20 (4) | 14 | 97% | $7,614 | 14 | 72 | ∞ | 81 |
| TTWO / SOL | 20 (3) | 6 | 80% | $41,346 | 16 | 22 | ∞ | 35 |
| CTM / SOL | 6 (5) | 0 | 100% | $4,754 | 1 | 1 | 1 | 1 |
| USELESS / SOL | 20 (4) | 0 | 100% | $19,815 | 10 | 14 | ∞ | 20 |
| ZEC / USDC | 20 (4) | 5 | 94% | $69,236 | 18 | 65 | ∞ | 72 |
| wNEAR / USDC | 20 (4) | 1 | 100% | $78,039 | 7 | 36 | ∞ | 45 |
| CLOUD / USDC | 20 (6) | 1 | 100% | $11,100 | 1 | 2 | 3 | 3 |
| wXMR / SOL | 20 (4) | 0 | 100% | $9,983 | 6 | 10 | ∞ | 23 |
| DOGE / SOL | 20 (3) | 0 | 90% | $75,599 | 13 | 24 | ∞ | 28 |
| PUMP / SOL | 20 (5) | 6 | 100% | $35,467 | 7 | 83 | ∞ | 90 |
| ORE / SOL | 20 (6) | 6 | 85% | $16,740 | 17 | 26 | ∞ | 30 |
| CARDS / SOL | 20 (5) | 6 | 100% | $39,050 | 26 | 60 | ∞ | 67 |
| MET / USDC | 20 (6) | 10 | 93% | $27,485 | 10 | 141 | 176 | 143 |
| mihao / SOL | 20 (5) | 7 | 55% | $20,189 | 47 | 63 | ∞ | 67 |

Q = ∞: no coalition can push depth below the sale. Q = 0: depth is below the sale already.
