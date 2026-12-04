# Matched markets: same liquidity, different exits

Collector panel (CoinGecko megafilter, Meteora DLMM), latest cycle 2026-12-03T14:30:00.000Z, 191 pools. Sale $2,000, max average discount 5%.
A pair qualifies when CoinGecko reserve and executable depth now are both within 15%, both pools can take the sale today, and the fragile pool's Exit Quorum is at most a third of the other's **in every cycle where both were read**.

**18 qualifying pairs.**

| Fragile pool | Q | Resilient pool | Q | Reserves | Depth now | After worst 1 exit | HHI | Cycles |
|---|---|---|---|---|---|---|---|---|
| BMT / USDC `CcXK5i` | **1** | FLOAT / SOL `5D6Yvj` | **23** | $101,388 / $104,927 | $8,796 / $7,908 | $0 / $6,492 | 10000 / 413 | 10 |
| JLP / JitoSOL `3eDLxh` | **2** | NVDAx / SOL `FCn5zw` | **34** | $119,123 / $139,072 | $48,859 / $44,090 | $2,011 / $36,463 | 8847 / 650 | 10 |
| MET / USDC `HuPRxa` | **1** | neet / SOL `BkocTz` | **12** | $146,633 / $138,217 | $12,546 / $10,687 | $401 / $7,637 | 9813 / 852 | 10 |
| MET / JUP `3xNGdc` | **2** | FLOAT / SOL `5D6Yvj` | **23** | $108,089 / $104,927 | $7,369 / $7,908 | $3,100 / $6,492 | 4150 / 413 | 10 |
| ORE / USDC `C7hF6M` | **2** | ANT / SOL `XcATqT` | **21** | $433,842 / $417,847 | $29,285 / $32,062 | $12,891 / $22,972 | 6530 / 2431 | 10 |
| ANT / USDC `FnsdnW` | **1** | NVDA / NVDAx `Aq7nhS` | **10** | $75,589 / $75,481 | $42,300 / $40,364 | $528 / $18,134 | 9652 / 3329 | 10 |
| ORE / GLDx `6iMKsF` | **1** | CARDS / SOL `JCWhn7` | **9** | $116,541 / $136,516 | $18,993 / $18,561 | $0 / $12,957 | 10000 / 646 | 10 |
| JLP / SOL `EMDHqv` | **1** | BRK.Bx / SOL `9heAJ3` | **7** | $41,727 / $37,340 | $21,394 / $21,903 | $0 / $7,744 | 8384 / 5409 | 10 |
| ONYC / jlUSDC `HjmV2k` | **1** | BRK.Bx / SOL `9heAJ3` | **7** | $32,093 / $37,340 | $21,904 / $21,903 | $86 / $7,744 | 9922 / 5409 | 10 |
| MET / USDC `HuPRxa` | **1** | HYPE / USDC `DXfnX2` | **7** | $146,633 / $145,713 | $12,546 / $11,739 | $401 / $7,825 | 9813 / 2134 | 10 |
| SPCX / USDC `7nVQtY` | **13** | HYPE / USDC `ANCx14` | **73** | $1,136,678 / $1,153,574 | $200,650 / $226,800 | $97,553 / $144,980 | 6198 / 871 | 10 |
| HYPE / USDC `4vQaxc` | **1** | ZBCN / SOL `7U8DUK` | **5** | $26,235 / $24,753 | $6,735 / $7,165 | $1,475 / $5,357 | 6901 / 1867 | 10 |
| JLP / SOL `EMDHqv` | **1** | BRK.Bx / SOL `Bxmqw9` | **5** | $41,727 / $43,000 | $21,394 / $19,324 | $0 / $6,787 | 8384 / 3335 | 10 |
| PUMP / SOL `2QDGj5` | **6** | BP / SOL `7o3bfX` | **25** | $242,457 / $209,543 | $33,107 / $31,591 | $17,915 / $27,242 | 4783 / 897 | 10 |
| SPY / SPYx `9sRL56` | **2** | BRK.Bx / SOL `9heAJ3` | **7** | $32,157 / $37,340 | $22,550 / $21,903 | $7,712 / $7,744 | 5500 / 5409 | 10 |

## Concentration points the wrong way

Pairs where the fragile pool is *less* concentrated (lower HHI, lower top-LP share) than the resilient one, i.e. where a concentration screen would rank them backwards.

**0 of 18 pairs.**

No pair shows a concentration reversal: in every pair the fragile pool is also the more concentrated one, so HHI and the top-LP share already order these pairs correctly. What the study shows is narrower: similar reserve and similar depth now do not imply similar resilience to withdrawals. It does not show that concentration fails to tell the pools apart.

| Fragile pool | Q | HHI | Top LP | Resilient pool | Q | HHI | Top LP | Reserves | Depth now |
|---|---|---|---|---|---|---|---|---|---|

Q = ∞: no set of controllers can push depth below the sale. HHI on the 0–10,000 scale. Values from the latest cycle.
