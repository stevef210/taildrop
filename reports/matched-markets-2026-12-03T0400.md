# Matched markets: same liquidity, different exits

Collector panel (CoinGecko megafilter, Meteora DLMM), latest cycle 2026-12-03T04:00:00.000Z, 190 pools. Sale $2,000, max average discount 5%.
A pair qualifies when CoinGecko reserve and executable depth now are both within 15%, both pools can take the sale today, and the fragile pool's Exit Quorum is at most a third of the other's **in every cycle where both were read**.

**24 qualifying pairs.**

| Fragile pool | Q | Resilient pool | Q | Reserves | Depth now | After worst 1 exit | HHI | Cycles |
|---|---|---|---|---|---|---|---|---|
| tOpenAI / USDC `2ZWxT3` | **1** | ANT / SOL `XcATqT` | **43** | $531,554 / $500,060 | $57,942 / $66,425 | $0 / $57,323 | 9996 / 1942 | 9 |
| GT / SOL `EoguKw` | **1** | BP / SOL `7o3bfX` | **24** | $199,152 / $231,179 | $40,379 / $34,612 | $0 / $30,117 | 10000 / 845 | 9 |
| JLP / SOL `EMDHqv` | **1** | NVDAx / SOL `7qqxVz` | **10** | $44,186 / $40,516 | $18,101 / $17,561 | $0 / $13,719 | 7848 / 1996 | 9 |
| PUMP / USDC `88LoXa` | **2** | ORE / SOL `3Mt1bp` | **16** | $137,522 / $122,628 | $14,229 / $16,412 | $3,986 / $13,283 | 4303 / 1026 | 9 |
| ORE / JitoSOL `6WTbSh` | **1** | NVDAx / USDC `8Xx3Ve` | **8** | $60,312 / $66,064 | $11,475 / $11,791 | $168 / $9,032 | 9703 / 1298 | 9 |
| CRIME / USDC `2SLCev` | **1** | Rings / SOL `5zXu4F` | **8** | $74,003 / $71,813 | $3,299 / $3,543 | $1 / $3,012 | 9998 / 337 | 9 |
| PUMP / USDC `88LoXa` | **2** | neet / SOL `BkocTz` | **15** | $137,522 / $154,533 | $14,229 / $13,392 | $3,986 / $8,398 | 4303 / 910 | 9 |
| ORE / SOL `FMhuUk` | **2** | neet / SOL `BkocTz` | **15** | $143,058 / $154,533 | $12,488 / $13,392 | $2,427 / $8,398 | 6248 / 910 | 9 |
| ANSEM / SOL `6e7V9e` | **2** | FLOAT / SOL `5D6Yvj` | **14** | $122,225 / $112,115 | $5,313 / $5,291 | $2,123 / $4,213 | 1299 / 502 | 9 |
| Bonk / USDC `31p1hp` | **4** | BP / SOL `7o3bfX` | **24** | $199,654 / $231,179 | $31,372 / $34,612 | $5,048 / $30,117 | 3745 / 845 | 9 |
| WBNB / USDC `54T6Xd` | **1** | ZEC / SOL `ForWDA` | **6** | $52,396 / $53,820 | $14,186 / $16,114 | $982 / $7,232 | 8901 / 2638 | 9 |
| WBNB / USDC `54T6Xd` | **1** | MET / SOL `GYqytu` | **5** | $52,396 / $58,866 | $14,186 / $13,455 | $982 / $7,259 | 8901 / 2059 | 9 |
| ORE / JitoSOL `6WTbSh` | **1** | MET / SOL `GYqytu` | **5** | $60,312 / $58,866 | $11,475 / $13,455 | $168 / $7,259 | 9703 / 2059 | 9 |
| BTC / SOL `2tFYCT` | **2** | baton / SOL `bFsVzS` | **9** | $120,461 / $119,195 | $8,152 / $6,994 | $2,069 / $5,601 | 517 / 749 | 9 |
| PUMP / USDC `88LoXa` | **2** | HYPE / USDC `DXfnX2` | **8** | $137,522 / $147,735 | $14,229 / $13,768 | $3,986 / $9,101 | 4303 / 2149 | 9 |

## Concentration points the wrong way

Pairs where the fragile pool is *less* concentrated (lower HHI, lower top-LP share) than the resilient one, i.e. where a concentration screen would rank them backwards.

**1 of 24 pairs.**

| Fragile pool | Q | HHI | Top LP | Resilient pool | Q | HHI | Top LP | Reserves | Depth now |
|---|---|---|---|---|---|---|---|---|---|
| BTC / SOL `2tFYCT` | **2** | 517 | 13% | baton / SOL `bFsVzS` | **9** | 749 | 14% | $120,461 / $119,195 | $8,152 / $6,994 |

Q = ∞: no set of controllers can push depth below the sale. HHI on the 0–10,000 scale. Values from the latest cycle.
