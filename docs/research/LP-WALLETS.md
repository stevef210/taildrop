# LP wallets: what TailDrop's own data says about the people behind an exit

Research note, 2026-12-04. Scripts: `research/lp-wallets/`. Every number below comes from data committed in this repo (`baselines/`, `examples/`, `reports/nexus.json`, `reports/nexus-owners.json`, `reports/change-study.json`, `reports/panel-latest.json`). Nothing was read from `data/collector/`, and no existing report was regenerated. `reports/nexus-owners.json` is new: the full Nexus owner index, written by `scripts/nexus-index.ts` from the same cached panel read as `reports/nexus.json`, which it reproduces exactly.

Terms used throughout:

- **M** is the share of a pool's depth within 5 % that one owner address removes by withdrawing alone, M = 1 − E({i}) / E(∅). This is the Nexus definition.
- **Q** is the Exit Quorum for the stated sale. **Witness** means the engine's worst coalition at Q. **Common wallets** are the wallets that appear in every failing coalition of size Q (Exit Anatomy).
- **Share of failing coalitions** counts modeled coalitions. It is not a probability.
- Wallets are written in short form (`8ryc…U8sQ`). Full addresses are in `research/lp-wallets/out/*.json`. Addresses are public on-chain data. This note describes what addresses do and makes no attempt to identify who controls them.

## Top findings

1. **One address sits in the failure set of three recorded or baseline pools.** `8ryc…U8sQ` is one of the 5 wallets common to all 29 failing 8-wallet coalitions on KLED / SOL. It is in the engine's worst coalition on FLOAT / SOL (M 5.3 %). It also became one of 9 wallets that each break the BTC / SOL sale alone, and it arrived there between Dec 3 16:43 and 23:08. Nexus lists it in 25 pools, all paired with SOL. In KLED its M rose from 5.4 % to 13.0 % to 14.8 % over three reads. Another KLED common wallet, `gh7g…p82w`, is also the largest owner of FLOAT / SOL (M 17.9 %) and touches 8 pools. Together with `Bdrs…6HBz` (20 pools) and `WG5B…sfbT` (9 pools), these wallets appear together in 13 pools of the panel, and all four are in FLOAT / SOL, KLED / SOL and mihao / SOL. *Verified.* This is the clearest case for an "also holds up" panel.
2. **Two of the four recorded Q drops come from one wallet leaving the sale side.** On BTC / SOL, Q went from 4 to 1 after `5YRg…Uzij` (M 72 %) pulled all of its sale-side liquidity. It still holds a position, so What changed labels it "reduced". On OPENAI / USDC, Q went from 4 to 1 after `8RXA…H5hf` (M 77 %) exited. In both pools the biggest wallet at the earlier read was the top entry in What changed. *Verified.*
3. **Pool value and exit moved in opposite directions on BTC / SOL.** Pool value went from 1,607 to 3,046 SOL (×1.90). Sale-side value went from 459 to 468 SOL (+2 %), and Q fell from 4 to 1. *Verified.* This works as a TailFact.
4. **The critical wallet is usually not the one moving.** In the 29-minute panel window, 155 pools had an owner holding ≥ 25 % of the depth. 77 of those pools had some owner change, but in only 7 was the critical owner the top change. Four of the 7 left Q unchanged (three rebalances, one addition), Q rose in two (ZEC / USDC 16 → 20 after its 66 % owner exited, HYPE / SOL 3 → 4), and one pool had Q = 0 before and after. *Verified, with a limit:* change-study keeps only the top changed owner per pool.
5. **A third of LP owners do not touch the sale.** 154 of 470 owner rows in the baselines have M = 0. They hold 4.2 % of owner value. 94 of them hold only ask-side (base-token) liquidity, and 34 hold bid-side liquidity priced below the 5 % line. On KLED, 20 of 52 owners changed positions between two reads 8 hours apart, and 14 of those 20 had M < 0.5 % at both reads. In change-study, 23 of 104 "top changes" had an effect under $1 at k = 1, 17 of them "rebalanced". *Verified.*
6. **Off-curve addresses hold real exits.** 23 owner addresses in the baselines are off the ed25519 curve. Such an address has no private key, so it cannot sign as an ordinary keypair. That alone does not say which program, if any, can authorize a withdrawal for it. Most are tiny. Two are exceptions: wNEAR / USDC's largest wallet `3HX9…t31t` (M 87 %, 19 positions) and `GB6k…9VZu` are off-curve, and both are among the 4 common wallets of wNEAR's single failing coalition. On BTC / SOL, `5AUT…vAfK` (M 8.4 %, in the witness) is off-curve too. *Verified* that the addresses are off-curve. In the wNEAR recording's wallet links (`examples/wnear-usdc/wallets.json`), `3HX9…t31t`'s account is owned by the system program and `GB6k…9VZu`'s by `FqGg…Jb3P`. *Not established:* whether either is a valid PDA of a specific program (program and seeds), what that program's instructions authorize, whether a withdrawal is possible, or who the beneficial owner is.
7. **Nine pools have one controller, and three addresses each hold ≥ 99 % of two or three pools.** Of the 191 panel pools, 9 have exactly one controller and Q = 1, with reserves of $27K–$678K. Another 28 have HHI ≥ 9,000. The three addresses are `DJqf…TWee` (three ORE pools, off-curve), `79tb…iBh3` (tKalshi, tOpenAI and tSpaceX) and `8cw9…dMRp` (GT / USDC and GT / SOL). *Verified.*
8. **Several fields are always empty in this data.** Across all 726 positions, operator, fee owner and lock are default or unset: no delegated operators and no locked liquidity. 83 positions (11 %) hold nothing at all, and 38 of them belong to two owners in wNEAR / USDC. One of those two, `FtJH…c4X1`, is a Nexus owner touching 21 pools. *Verified.*

Follow-up: whether some of these wallets earn more than others, and whether it persists, is in [LP-PROFIT.md](LP-PROFIT.md).

## 1. Data and method

| Source | What it has | Limit |
|---|---|---|
| `baselines/<pool>/*.json.gz` | Full snapshots: every position (owner, range, shares per bin, operator, fee owner, lock) and every bin | 9 pools, 10 reads (KLED / SOL twice: Dec 3 16:46, Dec 4 00:52). 8 of the 9 are the 2026-12-03 panel read (16:41–16:48); ANT / USDC is a later read (18:24). |
| `examples/<dir>/certificate.json` | The recorded read's market: each controller's bins and capacities | 4 pools (BTC / SOL Dec 3 23:08; KLED, OPENAI, wNEAR Dec 4 17:39). No raw positions, so no ranges or shapes. |
| `examples/<dir>/changes.json` | What changed between an earlier read and the recorded one | Only the top 8 changed owners. |
| `reports/nexus.json` | Per owner, M in each of 189 pools (panel read) | Summary and the top 25 shared owners. |
| `reports/nexus-owners.json` | The full index: all 1,001 owners with M ≥ 1 % in some pool, every such pool, and the 189 pools read | Shares under 1 % are left out (the Nexus definition). Same read as `nexus.json`; `scripts/nexus-index.ts` checks that the summary and top 25 match. |
| `reports/change-study.json` | Two panel reads ~29 min apart, per pool | One owner per pool (`topOwner`) plus counts by kind. `soldUsd` is the base token's USD price. |
| `reports/panel-latest.json` | 191 pools: Q, controller count, HHI | Collector cycle 2026-12-03 19:30. Read here, not regenerated. |

The sale for the baselines is: sell the base token (token X in all nine pools), 5 % all-in tolerance at pool spot, owner addresses as controllers, unattributed liquidity held fixed. The size is the recorded example's size where there is one, otherwise $2,000 at change-study's base price. These Q values match the recorded "before" Q (BTC 4, KLED 00:52 5, OPENAI 4).

**Consistency checks.**

- Recomputing M from the baselines reproduces Nexus wherever the read is the same: all 68 index entries in the 8 same-read baseline pools match to within 0.005 percentage points (for example `8ryc…U8sQ` 5.36 % in KLED and 5.33 % in FLOAT, `5YRg…Uzij` 72.43 % in BTC, `3HX9…t31t` 87.31 % in wNEAR).
- ANT / USDC differs (`CSiZ…D3KX` 31 % in Nexus, 19 % in the baseline) because the baseline is a different read, 1.5 h later.
- The KLED anatomy computed by the script is identical to `/api/recorded/anatomy/Diy8…` served by `src/server.ts` on port 8792: Q = 8, 29 failing coalitions, exact, the same 5 common wallets.

Pool names are not unique. The panel has four ANT / USDC pools and three ORE / SOL pools, so join on pool address, never on name. (A name-based join here first suggested that the 99 % ANT / USDC owner `ReNT…j4aY` had left FJs4. It had not: it belongs to a different ANT / USDC pool, `Fnsd…`.)

## 2. Leads from the brief, checked

| # | Lead | Result |
|---|---|---|
| 1 | All 29 failing 8-wallet KLED coalitions share `BBgb…DG81`, `8ryc…U8sQ`, `7uXE…C5do`, `gh7g…p82w`, `ACNs…w75n`. `8ryc` touches 25 pools in Nexus. `gh7g` added liquidity between the KLED reads. | **Verified** by script and by the product endpoint. `gh7g` is "added" in What changed: capacity 1.06M → 1.19M KLED, 140 → 165 SOL. Its M still fell from 15.4 % to 7.9 % because others added more and the price rose. All five were present at the earliest read we have (Dec 3 16:46), so their arrival time is not in the data. |
| 2 | `DbRP…XUYE` opened new positions in both BTC / SOL and KLED / SOL between reads. `DeNP…qHMi` is new in KLED and also changed STONK / SOL and PUMPCADE / SOL. 13 wallets were the top change in two pools in the same window. | **Verified, with corrections.** The `DbRP` windows do not overlap: BTC Dec 3 16:43–23:08, KLED Dec 4 00:52–17:39. It is absent from every baseline. Its M is 0.0 % (BTC) and 0.2 % (KLED), so it does not matter for either sale. `DeNP` is new in KLED with exactly 50.00 SOL (M 2.3 %). Its STONK / PUMPCADE changes were on Dec 3, a day earlier. The 13 is correct: 2 wallets in 3 pools and 11 in 2. Only 4 of the 13 moved in the same direction in every pool (all adding, or all removing). |
| 3 | `5YRg…Uzij`'s sale-side capacity on BTC / SOL went from ~10.9M to 0 under the label "reduced". Most of the Q 4 → 1 fall came from it, and pool value doubled. | **Verified, with nuance.** See §3.2. The market alone takes Q from 4 to 2. `5YRg`'s change alone, on today's market, takes it from 2 to 1. No other top-8 change moves Q by itself. |
| 4 | Pools where one wallet holds everything. | **Verified.** 9 one-controller pools and 3 multi-pool ≥ 99 % owners (§3.6). |

## 3. Findings

### 3.1 Shared points of failure across pools

*Numbers.* In the baselines, 56 owners hold positions in two or more of the 9 pools. Three of them are in the witness of two pools, and two more are in one pool's witness while holding ≥ 1 % in another. All five cluster in the SOL-paired small-cap pools (the last column is from the full Nexus index):

| Wallet | FLOAT / SOL | KLED / SOL | TROLL / SOL | BTC / SOL | Nexus |
|---|---|---|---|---|---|
| `gh7g…p82w` | 17.9 % (largest owner, witness) | 15.4 % (witness, common at 17:39) | — | — | 8 pools, all /SOL; largest CLAUDIA 13.7 %, MET 8.6 % |
| `8ryc…U8sQ` | 5.3 % (witness) | 13.0 % (witness, common at 17:39) | — | arrived after 16:43; alone breaks the sale at 23:08 (M 8.4 %) | 25 pools, all /SOL |
| `WG5B…sfbT` | 4.0 % (witness) | 0.0 % → 3.0 % (in the KLED witness at 17:39) | 6.8 % (witness) | — | 9 pools, all /SOL, at most 9.9 % (Rings) |
| `Bdrs…6HBz` | 5.8 % (witness) | 4.0 % → 0.0 % | 4.7 % | — | 20 pools, all /SOL, at most 20 % (ORE / SOL); top change in NVDAx / SOL and ZEC / SOL |
| `2No5…ZUd1` | 1.0 % (witness) | — | 1.6 % | — | 6 pools, at most 4.7 % |

`8ryc…U8sQ`'s 25 pools are all memecoin / SOL pairs: MoonBoy 54 %, ALLINU 36 %, WOJAK 16 %, then 22 pools at 1–9 %. That is a broad, thin footprint, the opposite of `DJqf…TWee` (6 pools, 5 above 50 %). The owners touching the most pools are `8ryc` (25), `FtJH…c4X1` (21, median share around 7 %) and `Bdrs` (20). Of the 270 shared owners, 128 touch 2 pools, 46 touch 3, 37 touch 4, 53 touch 5–9 and 6 touch 10 or more.

The four wallets `8ryc`, `Bdrs`, `gh7g` and `WG5B` touch 41 pools between them, and appear together (two or more of them) in 13:

| Pool | Which of the four | Sum of their solo M |
|---|---|---|
| FLOAT / SOL | all four | 33.0 % |
| KLED / SOL | all four | 28.4 % |
| mihao / SOL (`8N9b…`) | all four | 22.3 % |
| ZCAT / SOL | `8ryc`, `Bdrs`, `WG5B` | 21.3 % |
| baton / SOL | `Bdrs`, `gh7g`, `WG5B` | 18.1 % |
| CLAUDIA / SOL, TROLL / SOL, USELESS / SOL, CARDS / SOL, neet / SOL, SI / SOL, a second CLAUDIA / SOL, MASK / SOL | two of them | 4.8–25.1 % |

The sum of solo shares is not their joint effect (withdrawals interact). It only shows how much of each pool these four addresses hold between them.

The USDC pools in the baselines (tOpenAI, OPENAI, BMT, ANT, wNEAR) share no witness wallet with each other or with the SOL pools.

*Confidence.* The facts are verified. Positions and witnesses are known only for the 9 baseline pools; elsewhere the index gives M, not coalitions.

*Interpretation.* A few wallets running broad, similar strategies across the small-cap /SOL pools make up much of the depth those exits rely on. One decision by such a wallet moves several exits at once. Whether one party controls an address is not established.

*Product / TailFact.* Feature: an "also holds up" line per common or witness wallet, from `reports/nexus-owners.json` (or the same index built from each panel run). TailFact: "One wallet is in the breaking set of KLED, FLOAT and BTC at once" (needs the same-day read).

### 3.2 One wallet leaving the sale side: BTC / SOL and OPENAI / USDC

**BTC / SOL** (Dec 3 16:43 → 23:08, 384 min):

- At 16:43, `5YRg…Uzij` held two positions (bins −491…−284 and −491…−422, both straddling the active bin −484). M was 72.4 % and it was in the witness. Its holdings were 51M base tokens and 131 SOL on the sale side.
- At 23:08 its sale-side capacity was 0, but it still owned at least one position, so `src/attribution.ts` (the `change` rule after `ownersB.has`) calls it "reduced" rather than "exited". The price had moved up 4 bins (−484 → −480), so the market did not consume its SOL. Its bid-side bins were withdrawn. Which position remains, and what it holds, is not in the data, because the 23:08 read has no raw positions.
- Q-only decomposition from `changes.json`: market alone 4 → 2, fees alone 4 → 4, LPs alone 4 → 1. Starting from today's market with yesterday's LPs (Q = 2), `5YRg`'s change alone gives Q = 1. None of the other 7 listed changes moves Q from 2 by itself.
- Pool value 1,607 → 3,046 SOL; sale-side value 459 → 468 SOL; Q 4 → 1.
- At 23:08, 9 different wallets each break the sale alone (M 4–12 %). 4 of the 9 were absent at 16:43: `8ryc…U8sQ`, `Hqnc…kaz4`, `ELDg…y4sP` and `9q6x…UnEd`, the last labelled "new".

**OPENAI / USDC** (Dec 3 16:47 → Dec 4 17:39): `8RXA…H5hf` (M 77.5 %) exited, and Q went from 4 to 1. At 17:39 five wallets each break the sale alone. The two largest, `CJ6n…jygK` (30 %) and `3995…irhZ` (27 %), were "rebalanced".

**wNEAR / USDC** is the opposite case. Its 87 % wallet `3HX9…t31t` did not appear in What changed, and Q went from 5 to 4. KLED moved the other way, Q 5 → 8, with new LPs adding.

*Confidence.* Verified. The cause inside `5YRg`'s account is inferred from capacity, the bins and the price direction.

*Product.* "Reduced" with capacity after = 0 is functionally an exit from the sale. **Done:** `src/attribution.ts` now has the kind `left-sale-side` (positions remain, sale-side capacity went from positive to zero), and What changed shows it as "left the sale side". Recorded results made before this change still store "reduced", so the Changes tab applies the same rule when it displays them. The BTC / SOL recording now shows `5YRg…Uzij` as "left the sale side".

TailFacts:

- "BTC / SOL doubled in value while its exit went from needing 4 wallets to 1."
- "Q 4 → 1: one wallet holding 72 % of the sale-side depth left the sale side."
- "4 of the 9 wallets that can each break this sale arrived in the last 6 hours."

### 3.3 Does the critical wallet show up in its own What changed?

- **Recorded pools.** BTC yes (`5YRg`, top change). OPENAI yes (`8RXA`, top change). KLED: 1 of the 5 common wallets (`gh7g`, "added", 4th of 8). wNEAR: 1 of the 4 common wallets (`GB6k`, "rebalanced"), and the 87 % wallet did not change.
- **Panel window** (29 min, 155 pools with an owner ≥ 25 % in the full index). 77 pools had some owner change. The critical owner was the top change in 7:

  | Pool | Critical owner | Its M | Change | Q |
  |---|---|---|---|---|
  | USDv / ORE | `DJqf…TWee` | 100 % | rebalanced, $0 effect | 1 → 1 |
  | ORE / SOL | `DJqf…TWee` | 100 % | rebalanced, $0 effect | 1 → 1 |
  | ANT / USDC (FJs4) | `CrpB…eUbv` | 60 % | added | 9 → 9 |
  | BRS / USDC | `BHnk…hMq3` | 86 % | rebalanced | 2 → 2 |
  | ZEC / USDC | `A7U7…mf65` | 66 % | exited | 16 → 20 |
  | PLTRx / SOL | `CZ21…49n4` | 53 % | rebalanced | 0 → 0 |
  | HYPE / SOL | `53Mb…GxsQ` | 40 % | reduced | 3 → 4 |

  45 owners in the index were the top change of some pool; `8ryc` "reduced" in KLED (effect $554 at k = 1). 9 of the 13 wallets that were the top change in two or more pools are in the index.
- **Limit.** change-study keeps one owner per pool, so a critical owner ranked 2nd–5th is invisible.

*Interpretation.* Over a short window, critical wallets mostly sit still and Q moves because of the market and smaller LPs. Over a day, the large drops came from the critical wallet itself. Two of the four cases are not enough to call it a pattern.

*Product.* In What changed, mark a row when the owner is a common or witness wallet. That is the join the product lacks today.

### 3.4 Activity that never matters for the sale

- **Baselines (latest read per pool).** 154 of 470 owner rows have M = 0, holding 4.2 % of owner value:
  - 94 hold only ask-side liquidity (base token, which a seller does not draw on).
  - 34 hold bid-side liquidity priced entirely below the 5 % line.
  - 20 hold only empty positions.
  - The rest are limit-order-only or mixed.
- **KLED, Dec 3 16:46 → Dec 4 00:52.**
  - Positions went from 73 to 79: 21 opened, 15 closed, 1 changed in place.
  - 20 of 52 owners did something, and 14 of those had M < 0.5 % at both reads.
  - 11 owners both closed and opened positions, consistent with re-centering. Among them are `gh7g` (M 17.7 → 15.4 %) and `WG5B` (1.3 → 0.0 %).
  - `Bdrs…6HBz` opened a third position and went from 4.0 % to 0.0 %, because its liquidity is now bid-side below the line.
- **change-study.** 23 of 104 top changes had |effect at k = 1| < $1 (17 rebalanced, 2 new, 1 each of exited, moved, added and reduced).

*Confidence.* Verified.

*Product.* What changed should sort or filter by effect on the sale and fold "changed, no effect on this sale" into one line ("14 owners changed positions outside the sale range"). That also answers the question of why so much activity did not move Q.

### 3.5 Recognisable LP strategies

From 726 positions (latest read per pool):

- **Width.**
  - 222 positions (31 %) are 69–70 bins wide, which matches a default 70-bin position size.
  - 228 are 71–200 bins and 98 are 201+.
  - 12 are single-bin and 35 are 2–10 bins.
  - The widest is 838 bins (`3HX9…t31t`, wNEAR).
- **Side against the active bin.** 308 straddle, 228 ask-only, 107 bid-only, 83 empty. The median one-sided position starts 57 bins from the active bin (p75 117), so most one-sided liquidity is far outside any 5 % sale on a 50 bp step pool.
- **Shape of deposited tokens.** Shares are converted to token amounts: above the active bin, shares are divided by the bin's price. Results: 244 flat, 267 ramp-down, 81 ramp-up, 28 heavier at both edges, 12 peaked, 11 single-bin.
  - Among one-sided ramps, 111 put more tokens farther from price and 42 put more nearer.
  - FLOAT / SOL is the outlier: 125 of 171 positions ramp down, consistent with one deposit template used by many owners.
- **Ladders.** Owners with ≥ 5 positions: 16. Examples:
  - `3HX9…t31t` wNEAR: 19 positions, mostly 69–70-bin ask ranges, M 87 %.
  - `7u2D…fh85` wNEAR: 24 positions, all empty.
  - `2Kmm…Rjak` OPENAI: 16 positions of 12–290 bins, M 1.3 % at 16:47 and 9.5 % at 17:39.
  - `79tb…iBh3` tOpenAI: 6 positions, M 100 %.
- **Fields.** Operator, fee owner and lock are default or unset on every position, so no delegated operators or locked liquidity in these pools.
- **Limit orders.** 5 owners, 5 orders. Only `91Bz…9MEh` (FLOAT, M 1.7 %) affects the sale.
- **Round deposits** among What-changed arrivals: `DeNP` 50.00 SOL, `DbRP` 30.00 SOL (BTC), `Hnda` 10.00, `BNVG` 10.00, `AaN5` 24.00. This hints at fixed-size deposits, manual or scripted.

*Confidence.*

- Width, side and the field counts are verified.
- Shape labels are my reading of the share vector, not a recorded strategy type (the deposit tool is not on chain in this data).
- "Frequent rebalancer" needs more than two reads; only KLED has two.

*Product.* Show per-wallet tags on the Holders tab: "wide", "one-sided far from price", "re-centred since last read", "N empty positions". The "one-sided, far from price" tag explains directly why a large LP has M = 0.

### 3.6 One-wallet pools (Q is always 1)

- **Panel (191 pools).** 9 have exactly one controller, and all have Q = 1:

  | Pool | Reserve | Depth |
  |---|---|---|
  | SLC / USDC | $678K | $4.8K |
  | FO / USDT | $367K | $4.4K |
  | GT / USDC | $208K | $44K |
  | GT / SOL | $187K | $37K |
  | XAUt0 / USDT | $157K | $59K |
  | BMT / USDC | $100K | $8.9K |
  | ORCA / USDC | $97K | $2.9K |
  | ORE / SOL | $38K | $6.5K |
  | USDv / ORE | $28K | $3.5K |

- **Concentration.** 28 more pools have HHI ≥ 9,000. Q across the panel: 0 → 49 pools, 1 → 52, 2 → 21, 3 → 9, 4 → 6, 5 → 3, 6+ → 51.
- **Shared sole owners.**
  - `DJqf…TWee`: USDv / ORE, ORE / SOL, ORE / GLDx. Off-curve.
  - `79tb…iBh3`: tKalshi, tOpenAI, tSpaceX. In the tOpenAI baseline its 6 positions are 5–73 bins wide, M 100 %.
  - `8cw9…dMRp`: GT / USDC and GT / SOL.
- **BMT / USDC** has 2 owners in the baseline, but only `6zvg…eNZM` holds sale-side liquidity.

*Product.* These pools need no census. The useful statement is "one address controls this exit; it also controls N other pools' exits". This could be a filter on the homepage list.

### 3.7 Off-curve owners

23 owner addresses (24 rows) are off the ed25519 curve. An off-curve address has no private key, so it cannot sign as an ordinary keypair. The evidence levels are separate, and this section establishes only the first:

1. off-curve: no private key;
2. the account at the address is owned by program X;
3. a verified PDA derivation (program and seeds);
4. what that program's instructions authorize;
5. the beneficial owner.

By pool:

- BTC: 4
- FLOAT: 9
- TROLL: 5
- KLED, ANT: 1 each
- wNEAR: 4

`E1jn…sKyv` is in both FLOAT and TROLL. All hold one position each except `3HX9…t31t` (19).

The ones that matter:

| Address | Pool | M | Role |
|---|---|---|---|
| `3HX9…t31t` | wNEAR | 87 % | common |
| `GB6k…9VZu` | wNEAR | 2.1 % (3.2 % at 17:39) | common |
| `5AUT…vAfK` | BTC | 8.4 % | witness |
| `9A5S…71zY` | FLOAT | 1.2 % | witness |

So half of wNEAR's single failing 4-wallet coalition is off-curve. The wallet links recorded for wNEAR read level 2 for its two: `3HX9…t31t`'s account is owned by the system program, `GB6k…9VZu`'s by `FqGg…Jb3P`. Neither result says which program can authorize a withdrawal. The single-position off-curve owners with tiny M across the SOL pools look like many small accounts managed by one or more strategy programs. That is inference: no PDA derivation is verified, and no program's withdrawal rules are read.

*Product.* For an off-curve common wallet, the honest label is "off-curve: no private key; who can withdraw is not established". A next step is to read each address's account owner (one `getAccountInfo` per address, done once), verify the PDA derivation where the seeds are known, and group addresses by program. That could show whether several "different" wallets in one failing coalition are the same vault.

## 4. Data we fetch or have but do not use

1. **Position accounts.** `lastUpdatedAt` is now kept: `RawPosition.lastUpdatedAt` (unix seconds, the account's own field) is set by `decodePosition` in `src/data/meteora.ts` on every new read. It is absent in snapshots stored earlier, including every baseline and recording used in this note. A live read of BMT / USDC on 2026-12-04 shows its sole sale-side holder `6zvg…eNZM` last updated its position 39.5 days earlier. Total claimed fees and unclaimed fees are still dropped.
2. **Owner joins.** Done: `reports/nexus-owners.json` (404 KB) holds all 1,001 owners and their pools, and `scripts/reinforcement-study.ts` now writes it on every run. "What else they hold" is a lookup.
3. **change-study.** It measures each changed owner alone (`attributeChange` returns up to 15), but the report keeps one per pool.
4. **Off-curve flag.** It is computed for every controller (`programOwned` in `src/model/build.ts`; despite the name it tests only that the address is off the ed25519 curve), but the UI does not show it next to wallets in the anatomy.
5. **Empty positions.** 83 of 726 positions hold nothing. They inflate the position counts the product shows.

## 5. What the feature "who this exit depends on" would need

For each common or witness wallet of the current anatomy, show:

| Field | Source today | Missing |
|---|---|---|
| Role: common in every failing coalition, share of failing coalitions it appears in, M | `src/anatomy.ts`, Nexus maths | nothing |
| Since when (first read we saw it, last read it changed, last time it touched its position) | history reads (`data/history`), recorded `changes.json`, `RawPosition.lastUpdatedAt` on reads made with this change | our own first-seen is bounded by our earliest read; older stored reads have no `lastUpdatedAt` |
| What changed for it (kind, effect on R_k) | `attributeChange` (with the `left-sale-side` kind, §3.2) | keep every changed owner, not the top 8 |
| Strategy tags (width, side, distance to price, empty positions, re-centred) | `RawPosition` | nothing (`research/lp-wallets/wallets.ts` computes them) |
| Off-curve; account owner; PDA derivation; withdrawal authority | `PublicKey.isOnCurve` (off-curve only); wallet links read the account owner | the seeds to verify a PDA derivation, and the owning program's withdrawal rules |
| What else it holds up (pools, M in each) | `reports/nexus-owners.json` | a panel read on the same day as the pool's read, so the numbers line up |

A prototype of this join for the four recorded pools is `research/lp-wallets/dossier.ts`, written to `out/dossier.json`. For KLED it prints:

| Wallet | Share of failing coalitions | M at 17:39 | M at earlier reads (Dec 3 16:46 → Dec 4 00:52) | What changed | Elsewhere |
|---|---|---|---|---|---|
| `BBgb…DG81` | 100 % | 31.6 % | 18.6 % → 30.1 % | — | no other pool ≥ 1 % |
| `8ryc…U8sQ` | 100 % | 14.8 % | 5.4 % → 13.0 % | — | Nexus 25 pools; FLOAT 5.3 %; BTC (alone breaks it) |
| `7uXE…C5do` | 100 % | 11.2 % | 9.6 % → 10.6 % | — | no other pool ≥ 1 % |
| `gh7g…p82w` | 100 % | 7.9 % | 17.7 % → 15.4 % | added | Nexus 8 pools; FLOAT 17.9 % (largest owner there), CLAUDIA 13.7 % |
| `ACNs…w75n` | 100 % | 5.0 % | 19.3 % → 14.5 % (6 positions) | — | no other pool ≥ 1 % |
| `4njN…9g6v` | 79 % | 3.9 % | 0.0 % → 3.7 % | — | — |

Ordering by M and ordering by role disagree. `ACNs` holds only 5 % alone, yet it is in every failing coalition. That disagreement is the reason to show the role and not just the size.

## 6. Limits

- Full positions exist for 9 pools. Cross-pool statements beyond those rest on the Nexus index, which records M ≥ 1 % only, from one panel read on Dec 3.
- Times: change-study's two reads are ~29 min apart per pool, and pools were read in sequence. "Same window" means the same pair of panel passes, not the same minute.
- No transaction history was read. "Opened", "closed" and "re-centred" are inferred from position accounts appearing or disappearing between reads.
- M and Q are for one sale (sell the base token, 5 %). An ask-side wallet with M = 0 matters for a buyer.
- Nothing here establishes who controls an address or whether two addresses share a controller.

## 7. Reproduce

```
npx tsx research/lp-wallets/wallets.ts      # out/wallets.json (positions and owners; not committed, ~0.6 MB)
npx tsx research/lp-wallets/crosspool.ts    # out/crosspool.json
npx tsx research/lp-wallets/strategies.ts   # out/strategies.json
npx tsx research/lp-wallets/dossier.ts      # out/dossier.json (runs the Exit Anatomy of the 4 recordings)
```

`out/summary.txt` is the printed output of the run used for this note. The whole run takes about 15 s.
