# Nexus: owners whose liquidity holds up several pools

Same 189 pools and snapshots as the reinforcement study. For each owner address with attributed liquidity, the share of a pool's 5% depth it removes by withdrawing alone: M = 1 − E({i}) / E(∅). An owner address with a large M in many pools is a potential common point of failure: if one party can withdraw that address's liquidity, one decision moves many exits at once. Whether it can is not established here: a shared address may be a program vault or strategy account acting for many depositors, and its withdrawal rules are not read.

- 1001 owners remove at least 1 % of some pool's depth; 270 do so in two or more pools.
- 24 owners each remove ≥ 25 % of the depth in two or more pools; 87 pools depend on such a shared owner for ≥ 25 % of their depth.
- 3 owners hold essentially all of the in-tolerance depth (≥ 99 %) in two or more pools at once, e.g. `DJqf…TWee`: USDv / ORE, ORE / SOL, ORE / GLDx. For those pools one address holds the whole exit, and it is the same address (who can withdraw from it is not established).

| owner | program-owned | pools touched | pools ≥ 25 % | pools ≥ 50 % | depth removed (sum) | largest shares |
|---|---|---|---|---|---|---|
| `45AD…aPa9` | no | 9 | 7 | 5 | $72.3K | Jimothy / SOL 73%, JTO / USDC 66%, MET / JUP 58% |
| `DJqf…TWee` | yes | 6 | 6 | 5 | $58.2K | USDv / ORE 100%, ORE / SOL 100%, ORE / GLDx 100% |
| `BD43…GFY5` | no | 8 | 6 | 2 | $32.4K | ORCA / USDC 99%, WBNB / USDC 96%, Bonk / SOL 40% |
| `5cUF…b8Cy` | no | 5 | 4 | 1 | $35.6K | BRK.Bx / SOL 80%, DJT / SOL 47%, BRK.Bx / SOL 39% |
| `FtJH…c4X1` | no | 21 | 4 | 1 | $21.4K | DFDVx / SOL 58%, SPYx / SOL 38%, VVV / SOL 30% |
| `eG18…VscE` | no | 3 | 3 | 2 | $218.7K | NVDA / USDC 95%, SKHY / MU 73%, SPCX / USDC 42% |
| `79tb…iBh3` | no | 3 | 3 | 3 | $90.5K | tKalshi / USDC 100%, tOpenAI / USDC 100%, tSpaceX / USDC 100% |
| `ReNT…j4aY` | no | 2 | 2 | 1 | $128.5K | ANT / USDC 99%, HYPE / USDC 32% |
| `79ci…EdKR` | no | 2 | 2 | 2 | $122.5K | MU / USDC 83%, SPCX / USDC 54% |
| `DdGV…aRkf` | no | 3 | 2 | 1 | $84.0K | SPCX / SOL 57%, SPCX / USDC 43%, ANT / SOL 2% |
| `8cw9…dMRp` | no | 2 | 2 | 2 | $82.5K | GT / USDC 100%, GT / SOL 100% |
| `CSiZ…D3KX` | no | 2 | 2 | 0 | $71.5K | STONK / USDC 39%, ANT / USDC 31% |
| `7qxE…NDGw` | no | 2 | 2 | 0 | $41.1K | MET / SOL 34%, CARDS / SOL 31% |
| `4BoP…qzpA` | no | 3 | 2 | 2 | $33.3K | QQQ / QQQx 100%, SPY / SPYx 67%, NVDA / NVDAx 9% |
| `8dZi…mgBP` | no | 4 | 2 | 1 | $15.0K | HYPE / USDC 79%, BP / SOL 33%, Rings / SOL 14% |
| `CL1k…FPvb` | no | 4 | 2 | 0 | $14.1K | PUMP / SOL 28%, neet / SOL 26%, CLAUDIA / SOL 9% |
| `BUd5…fc3q` | no | 2 | 2 | 0 | $11.0K | SPY / SPYx 33%, ANT / ANTx 29% |
| `Fk5j…moLJ` | no | 8 | 2 | 0 | $9.0K | mihao / SOL 37%, NVDAx / SOL 29%, DJT / SOL 16% |
| `8ryc…U8sQ` | no | 25 | 2 | 1 | $8.4K | MoonBoy / SOL 54%, ALLINU / SOL 36%, WOJAK / SOL 16% |
| `C7gT…s6U4` | no | 2 | 2 | 0 | $7.7K | ANT / ANTx 35%, SPCX / SPCXx 26% |

Full addresses are in reports/nexus.json. Program-owned addresses are likely vaults or strategies acting for many depositors. Whether one decision can withdraw all of their liquidity depends on the program's rules, which this study does not read; withdrawal authority is not established for any address here, program-owned or not.
