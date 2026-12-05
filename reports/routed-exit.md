# Routed exit: how much of a token's exit is the DLMM pool?

Generated 2026-12-05T19:03:18.058Z. ε = 5% average discount; sale size $2000.

## Method

- Routed depth: the largest sale of the token whose Jupiter quote has an average price (outAmount / inAmount) ≥ reference × (1 − ε). Reference: Jupiter's quote for ~$10 of the token through the same route set (all venues, or Meteora DLMM only via dexes="Meteora DLMM"), fees included. Search: bracket by ×8 from the $2000 size (DLMM-only and no-DLMM runs start from the all-venue answer), then geometric bisection until the bracket is within 3% or 14 quotes are spent. The reported depth is the largest size actually quoted within ε (a verified lower bound).
- "Without DLMM": excludeDexes="Meteora DLMM" (removes every DLMM pool, not just the demo pool).
- Pool-only depth: TailDrop's engine (analyzeSnapshot → baselineDepth) on a live read of the pool, now. "Same floor" uses the all-venue Jupiter reference price as the engine's reference, so share = pool-only / all-venue routed compares the same price floor.
- Cohort: each panel pool's token X/Y mints read from its LbPair account (RPC); the sold token is the one whose Jupiter symbol matches the panel name's base symbol (else the non-SOL/USDC/USDT side). The exit asset is the pool's SOL or USDC side (USDT → USDC; otherwise SOL). All-venue and DLMM-only runs for a token are back to back (same minute or two).
- USD figures: depth × Jupiter's USD value of the reference quote (swapUsdValue / reference size), falling back to Jupiter's token price. No CoinGecko figures are used or written.

## Demo pools (live, 2026-12-05T18:20:13.533Z)

| Pool | Pool-only now (same floor) | Pool-only now (TailDrop headline) | All-venue routed | DLMM-only routed | Without DLMM | Share = pool-only / routed | $2000 sale needs this pool? |
|---|---|---|---|---|---|---|---|
| BTC / SOL | $1.4k | $1.2k | $3.1k (ok) | $1.4k | $3.2k | 46% | no: venues other than Meteora DLMM take $3.2k within ε |
| KLED / SOL | $7.3k | $6.6k | $16.6k (ok) | $9.4k | $10.0k | 44% | no: venues other than Meteora DLMM take $10.0k within ε |
| OPENAI / USDC | $5.5k | $4.9k | $40.8k (ok) | $6.2k | $38.7k | 13% | no: venues other than Meteora DLMM take $38.7k within ε |
| wNEAR / USDC | $43.9k | $44.1k | $444.4k (ok) | $87.2k | $437.4k | 10% | no: venues other than Meteora DLMM take $437.4k within ε |

USD values use Jupiter's own USD value of the reference quote (swapUsdValue). "Same floor": TailDrop's engine on a live read of the pool, with the reference set to the all-venue Jupiter reference price, so pool-only and routed depth answer the same question (largest sale with average price ≥ reference × (1 − ε)). Headline: the engine's default reference (pool spot).

Venues Jupiter used at the all-venue depth:

- BTC / SOL: Meteora DLMM, Pump.fun Amm, Whirlpool (reference quote via Meteora DLMM); DLMM pools used other than this one: 0
- KLED / SOL: Meteora DLMM, Meteora (reference quote via Meteora DLMM); DLMM pools used other than this one: 2
- OPENAI / USDC: Raydium CLMM, Meteora DLMM (reference quote via Meteora DLMM, BisonFi, Deriverse); DLMM pools used other than this one: 3
- wNEAR / USDC: Whirlpool, BisonFi, GoonFi V2, Scorch (reference quote via GoonFi V2); DLMM pools used other than this one: 3

## Cohort: panel pools (cycle 2026-12-03T19:30:00.000Z)

191 panel pools → 115 distinct sold tokens; 115 measured between 2026-12-05T18:22:38.406Z and 2026-12-05T19:03:18.057Z.

- **In 21 of 115 tokens the Meteora DLMM pool(s) are ≥ 80% of the routed exit; 18 of those tokens have a panel pool with Q ≤ 1** (23 pools).
- At ≥ 95%: 15 of 115 tokens; 13 with a Q ≤ 1 panel pool (14 pools).
- ≥ 80% and the DLMM-only reference price within 1% of the all-venue reference: 21 tokens (18 with Q ≤ 1).
- Tokens with a Q ≤ 1 panel pool, measured or not: 83.
- Share (DLMM-only / all-venue routed depth) quantiles: p10 1%, p25 8%, p50 26%, p75 63%, p90 100%.
- No Meteora DLMM route found by Jupiter: 4; all-venue depth at the $100M-equivalent cap: 0; quote budget spent before the bracket narrowed: 0; non-monotone router answers seen: 0.

| Share | Tokens |
|---|---|
| 0%–20% | 53 |
| 20%–40% | 22 |
| 40%–60% | 10 |
| 60%–80% | 9 |
| 80%–95% | 6 |
| 95%– | 15 |

Tokens at ≥ 80%: ARX, XMR, NIO, WLFI, CTM, tKalshi, SLC, tSpaceX, tOpenAI, SANC, FO, , GOOGL, ORE, FIGHT, MUSK, BP, zBTC, MU, BRS, DCTY

### Per token

| Token | Panel pools (Q) | All-venue routed | DLMM-only routed | Share | DLMM ref vs all ref |
|---|---|---|---|---|---|
| FIGHT | FIGHT / USDC (1) | $7.0k | $7.2k | 103% | -0.08% |
| ARX | ARX / USDC (0) | $50.4k | $50.4k | 100% | 0.00% |
| XMR | wXMR / USDC (0); wXMR / SOL (5) | $15.7k | $15.7k | 100% | 0.00% |
| WLFI | WLFI / SOL (0) | $937 | $936 | 100% | 0.00% |
| CTM | CTM / SOL (1) | $4.7k | $4.7k | 100% | 0.00% |
| tKalshi | tKalshi / USDC (1) | $16.1k | $16.1k | 100% | 0.00% |
| SLC | SLC / USDC (1) | $8.5k | $8.5k | 100% | 0.00% |
| tSpaceX | tSpaceX / USDC (1) | $12.6k | $12.6k | 100% | 0.00% |
| tOpenAI | tOpenAI / USDC (1) | $59.6k | $59.6k | 100% | 0.00% |
| FO | FO / USDT (1) | $5.5k | $5.5k | 100% | -0.01% |
| MUSK | MUSK / USDC (1) | $9.4k | $9.4k | 100% | 0.00% |
| zBTC | zBTC / cbBTC (1) | $14.4k | $14.4k | 100% | -0.03% |
| BRS | BRS / USDC (2) | $31.1k | $31.1k | 100% | 0.00% |
| DCTY | DCTY / SOL (6) | $1.1k | $1.1k | 100% | 0.00% |
|  | GT / USDC (1); GT / SOL (1) | $58.9k | $57.9k | 98% | -0.01% |
| ORE | ORE / GLDx (1); ORE / SOL (1); ORE / JitoSOL (1); ORE / SOL (1); ORE / USDC (2); ORE / SOL (15) | $85.9k | $80.3k | 94% | -0.36% |
| BP | BP / SOL (1); BP / SOL (3); BP / SOL (25) | $63.6k | $59.6k | 94% | -0.00% |
| NIO | NIO / SOL (0); NIO / SOL (0) | $9.9k | $9.0k | 92% | -0.71% |
| GOOGL | GOOGL / USDC (1) | $98.4k | $87.7k | 89% | -0.19% |
| MU | MU / USDC (2) | $25.5k | $22.0k | 86% | -0.06% |
| SANC | CLOUD / USDC (1) | $26.9k | $22.9k | 85% | -0.01% |
| 1WIN | 1WIN / USDC (1) | $69.3k | $53.4k | 77% | 0.00% |
| mihao | mihao / SOL (0); mihao / SOL (29) | $16.8k | $12.7k | 76% | 0.00% |
| PUMPCADE | PUMPCADE / SOL (2) | $18.0k | $12.6k | 71% | -1.27% |
| QQQ | QQQ / QQQx (1) | $171.0k | $121.4k | 71% | -0.22% |
| baton | baton / SOL (10) | $6.3k | $4.3k | 69% | 0.00% |
| MSFT | MSFT / USDC (1) | $55.0k | $37.1k | 68% | -0.29% |
| MET | MET / USDC (1); MET / SOL (1); MET / USDC (1); MET / JUP (1); MET / JUP (2); MET / SOL (3); MET / SOL (7); MET / USDC (8); MET / SOL (54) | $160.8k | $103.6k | 64% | -0.04% |
| SI | SI / USDC (0); SI / SOL (9); SI / SOL (21) | $13.1k | $8.3k | 63% | 0.00% |
| BOT | BOT / SOL (1) | $8.9k | $5.5k | 62% | -0.41% |
| HYPE | HYPE / SOL (0); HYPE / USDC (1); HYPE / cbBTC (1); HYPE / SOL (3); HYPE / USDC (6); HYPE / USDC (7); HYPE / SOL (74); HYPE / USDC (75); HYPE / SOL (199) | $1.21M | $719.9k | 59% | -0.06% |
| CLAUDIA | CLAUDIA / SOL (0); CLAUDIA / USDC (0); CLAUDIA / SOL (6); CLAUDIA / SOL (54) | $23.2k | $13.5k | 59% | -0.31% |
| KLED | KLED / SOL (1); KLED / SOL (6) | $14.2k | $7.9k | 56% | -0.01% |
| FIONA | FIONA / SOL (0) | $3.0k | $1.5k | 52% | -1.08% |
| FLOAT | FLOAT / SOL (27) | $7.6k | $3.9k | 51% | 0.00% |
| DOGE | DOGE / SOL (9) | $121.5k | $53.8k | 44% | 0.00% |
| AAVE | AAVE / USDC (2) | $14.6k | $6.2k | 42% | -0.22% |
| ZBCN | ZBCN / USDC (1); ZBCN / SOL (13) | $24.0k | $10.0k | 42% | 0.13% |
| CRIME | CRIME / USDC (1) | $8.7k | $3.6k | 42% | -0.47% |
| SKHY | SKHY / MU (2) | $27.4k | $11.2k | 41% | -0.12% |
| Rings | Rings / SOL (0); Rings / SOL (14) | $3.9k | $1.6k | 40% | -0.19% |
| KNOTS | KNOTS / STONK (0) | $4.5k | $1.7k | 39% | 0.01% |
| LEAN | LEAN / SOL (0) | $2.7k | $1.0k | 37% | -0.01% |
| STANK | STANK / SOL (0) | $2.5k | $919 | 37% | -0.52% |
| BTC | BTC / SOL (3) | $3.9k | $1.4k | 37% | 0.53% |
| neet | neet / SOL (13) | $35.3k | $12.5k | 35% | -0.16% |
| JEANPHIL | JEANPHIL / SOL (1) | $3.8k | $1.2k | 31% | 0.00% |
| MASK | MASK / SOL (0) | $9.6k | $2.9k | 31% | -0.04% |
| DJT | DJT / SOL (4) | $24.7k | $7.6k | 31% | -0.05% |
| GTA6 | GTA6 / SOL (4) | $4.5k | $1.3k | 30% | 0.00% |
| Jimothy | Jimothy / SOL (0) | $6.5k | $1.8k | 28% | 0.00% |
| DFDVx | DFDVx / SOL (0) | $3.3k | $913 | 28% | -1.30% |
| Pois | Pois / SOL (0) | $5.4k | $1.5k | 28% | -0.32% |
| ANSEM | ANSEM / SOL (7) | $21.4k | $5.9k | 28% | 0.00% |
| CARDS | CARDS / USDC (2); CARDS / SOL (10); CARDS / SOL (30) | $244.6k | $66.5k | 27% | -0.23% |
| ALLINU | ALLINU / SOL (0) | $2.3k | $602 | 26% | 0.00% |
| BNB | WBNB / USDC (1) | $18.5k | $4.9k | 26% | -0.13% |
| ZCAT | ZCAT / SOL (0) | $10.9k | $2.8k | 26% | -2.46% |
| XAUt0 | XAUt0 / USDT (1) | $95.4k | $23.2k | 24% | -0.02% |
| CATE | CATE / SOL (1); CATE / SOL (10) | $36.5k | $7.8k | 21% | 0.02% |
| SKR | SKR / SOL (0); SKR / SOL (0) | $20.1k | $4.1k | 21% | 0.00% |
| Huss | Huss / SOL (0) | $676 | $128 | 20% | -6.64% |
| STONK | STONK / SOL (0); STONK / USDC (3); STONK / SOL (88) | $127.7k | $25.1k | 20% | -0.22% |
| SPCX | SPCX / USDC (0); SPCX / ANT (1); SPCX / SPCXx (2); SPCX / USDC (13); SPCX / SOL (31) | $762.3k | $150.2k | 20% | -0.14% |
| NVDA | NVDA / USDC (2); NVDA / NVDAx (10) | $260.2k | $51.2k | 20% | 0.03% |
| wNEAR | wNEAR / USDC (5); wNEAR / SOL (22) | $442.9k | $85.6k | 19% | -0.27% |
| PEPE | PEPE / SOL (8) | $84.9k | $15.9k | 19% | -0.27% |
| SPY | SPY / SPYx (2) | $112.5k | $20.0k | 18% | -0.30% |
| KMNO | KMNO / SOL (1) | $55.9k | $9.8k | 18% | 0.00% |
| VVV | VVV / SOL (1) | $38.2k | $6.7k | 18% | -0.01% |
| GLDx | GLDx / SOL (1) | $108.6k | $18.4k | 17% | -0.31% |
| ANT | ANT / SOL (0); ANT / USDC (1); ANT / SOL (2); ANT / ANTx (2); ANT / USDC (9); ANT / USDC (11); ANT / USDC (12); ANT / SOL (27) | $802.0k | $134.3k | 17% | -0.03% |
| BURNIE | BURNIE / SOL (0) | $3.1k | $454 | 15% | -0.52% |
| Bonk | Bonk / SOL (2); Bonk / USDC (3) | $50.2k | $6.4k | 13% | -0.19% |
| TROLL | TROLL / SOL (6) | $45.4k | $5.2k | 12% | -0.13% |
| BITGOIN | BITGOIN / SOL (0) | $435 | $48 | 11% | -1.21% |
| PUMP | PUMP / USDC (1); PUMP / USDC (1); PUMP / SOL (2); PUMP / SOL (7); PUMP / SOL (36) | $854.0k | $90.7k | 11% | -0.14% |
| OPENAI | OPENAI / USDC (4) | $42.6k | $4.4k | 10% | -0.12% |
| NVDAx | NVDAx / USDC (0); NVDAx / SOL (3); NVDAx / SOL (5); NVDAx / USDC (8); NVDAx / SOL (41) | $440.3k | $45.3k | 10% | -0.14% |
| USELESS | USELESS / SOL (9) | $140.9k | $14.2k | 10% | -0.16% |
| ONyc | ONYC / SOL (1); ONYC / jlUSDC (1) | $728.0k | $71.3k | 10% | -0.03% |
| MoonBoy | MoonBoy / SOL (0) | $2.6k | $245 | 9% | 0.00% |
| INJ | INJ / USDC (1) | $34.9k | $3.2k | 9% | -0.62% |
| JIMMY | JIMMY / SOL (0) | $1.2k | $98 | 9% | -3.98% |
| SIDOOR | SIDOOR / SOL (0) | $493 | $41 | 9% | -3.77% |
| TAO | TAO / SOL (3) | $71.6k | $6.0k | 8% | -0.28% |
| WOJAK | WOJAK / SOL (0) | $4.8k | $355 | 7% | -0.05% |
| TTWO | TTWO / SOL (2); TTWO / SOL (12) | $152.8k | $10.3k | 7% | 0.03% |
| ZEC | ZEC / USDC (0); ZEC / SOL (8); ZEC / SOL (8); ZEC / SOL (8); ZEC / USDC (20) | $1.55M | $101.0k | 7% | 0.00% |
| SPYx | SPYx / SOL (3) | $451.2k | $20.2k | 4% | -0.44% |
| TSLA | TSLA / TSLAx (4) | $176.6k | $6.9k | 4% | -0.33% |
| Jellykit | Jellykit / SOL (0) | $586 | $21 | 4% | -8.02% |
| GOLD | GOLD / XAUt0 (2) | $334.9k | $8.0k | 2% | -0.14% |
| TSLAx | TSLAx / SOL (4) | $431.9k | $8.2k | 2% | -0.26% |
| BRK.Bx | BRK.Bx / SOL (1); BRK.Bx / SOL (8) | $85.2k | $1.5k | 2% | 0.00% |
| ORCA | ORCA / USDC (1) | $91.4k | $1.5k | 2% | -0.05% |
| ANTHROPIC | ANTHRP / USDC (0); ANTHRP / SOL (0) | $79.0k | $1.3k | 2% | 0.04% |
| PLTRx | PLTRx / SOL (0) | $31.1k | $466 | 2% | -0.99% |
| Warren | Warren / SOL (0) | $1.5k | $17 | 1% | -2.99% |
| USDv | USDv / ORE (1) | $356.2k | $3.8k | 1% | -1.17% |
| SPCXx | SPCXx / USDC (0) | $355.2k | $3.8k | 1% | -0.03% |
| AMZNx | AMZNx / SOL (1) | $142.9k | $1.3k | 1% | -0.45% |
| LIT | LIT / USDC (0) | $61.0k | $442 | 1% | -0.47% |
| GOOGLx | GOOGLx / SOL (2) | $174.2k | $1.2k | 1% | -4.65% |
| PYTH | PYTH / USDC (0) | $64.8k | $428 | 1% | -0.14% |
| JupSOL | JupSOL / INF (6); JupSOL / JitoSOL (21) | $22.54M | $135.0k | 1% | -0.00% |
| JLP | JLP / USDC (0); JLP / SOL (1); JLP / SOL (2); JLP / JitoSOL (2); JLP / SOL (4) | $38.15M | $95.0k | 0% | -0.03% |
| xBTC | xBTC / USDC (0) | $256.7k | $409 | 0% | -0.79% |
| xSOL | xSOL / USDC (0) | $1.31M | $1.4k | 0% | -0.64% |
| KOx | KOx / SOL (0) | $44.3k | $22 | 0% | -2.68% |
| hSOL | hSOL / JupSOL (1) | $22.88M | $4.8k | 0% | -0.01% |
| JTO | JTO / USDC (0) | $24.7k | — | 0% (Jupiter found no Meteora DLMM route) | — |
| SORRY | SORRY / SOL (0) | $0 | — | 0% (Jupiter found no Meteora DLMM route) | — |
| BMT | BMT / USDC (1) | $4.7k | — | 0% (Jupiter found no Meteora DLMM route) | — |
| USDe | USDe / USDG (2) | $739.9k | — | 0% (Jupiter found no Meteora DLMM route) | — |

## Caveats

- Jupiter's route set is what its router indexes and will quote; it can split across venues and hop through intermediate tokens. Venues it doesn't index (or RFQ quotes that change per request) are not counted; "Meteora DLMM Pro" is a separate label and is not part of DLMM-only.
- The reference is a ~$10 quote through the same route set, fees included, so ε measures price impact beyond the small-size price; TailDrop's headline depth is all-in vs the pool spot (fees count toward ε), which is stricter. The DLMM-only reference can be worse than the all-venue one; refGap records it.
- Router answers are not guaranteed monotone in size or optimal (a restricted route set occasionally quotes better than all venues); samples and nonMonotonic are recorded.
- Timing: quotes are ~1 s apart; a run is ~10–14 quotes, so all-venue and DLMM-only runs of a token are about 20–30 s apart, and the cohort spans the whole run. The pool read and the Jupiter runs for a demo pool are a few minutes apart.
- The cohort uses the panel's Q from its cycle (reports/panel-latest.json), not recomputed now.
