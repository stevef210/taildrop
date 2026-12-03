# T3 — token-level vs pool-level Exit Quorum

Generated 2026-12-03T14:27:11.870Z. ε = 5% (all-in, vs CoinGecko USD price). 1 panel tokens with ≥ 2 modeled venues.

Token Q merges every venue the seller can route to. DLMM pools are exact from chain state, and an address providing liquidity in several pools counts once. Other AMMs are constant-product approximations from CoinGecko balances: either liquidity that cannot leave (*fixed*), or each venue as one controller that can withdraw (*withdrawable*). Launchpad bonding curves are excluded.

| Sale | Tokens | DLMM merged: higher / same / lower than pool Q | All venues, fixed | All venues, withdrawable | Median depth, all venues ÷ pool |
|---|---|---|---|---|---|
| $2,000 | 1 | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | 7.71× |
| $10,000 | 1 | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | 7.71× |

## Per token

| Token (panel pool) | Venues (DLMM) | Shared LPs | Reserve modeled | Pool depth | Pool Q@$2,000 | DLMM merged | All, fixed | All, withdrawable |
|---|---|---|---|---|---|---|---|---|
| ANT / USDC | 20 (6) | 15 | 93% | $371,664 | 13 | 111 | ∞ | 118 |

Q = ∞: no coalition can push depth below the sale. Q = 0: depth is below the sale already.
