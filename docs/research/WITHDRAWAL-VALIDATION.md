# Withdrawal validation: does the model match real LP withdrawals?

Research note, 2026-12-04. This answers the R2 audit's open P1, "validate real LP withdrawal events". Script: `research/withdrawal-validation/replay.ts`. Output: `research/withdrawal-validation/out/summary.txt` (full run) and `out/committed/summary.txt` (committed data only). Read-only: no change to `src/` or `web/`, no RPC calls, and nothing read from `data/collector/`.

## Question

TailDrop models a withdrawal as removing the owner's whole controller from the market built from one read, with everything else held fixed. When an LP really withdrew between two reads of a pool, the question is whether the second read agrees with that prediction on three things:

- depth within the tolerance,
- the proceeds of the scenario sale,
- Exit Quorum Q.

If it does not, what explains the gap?

## Short answer

1. **The withdrawal arithmetic is right.** In bins where only the withdrawing owner changed shares and no swap could reach, the bin's supply fell by exactly that owner's shares in 7,317 of 7,317 bins. The reserves left equal the program's rounding formula exactly in 73 % of them, within 3 raw units in 93 %, and never below it. The engine's removal and a protocol-level rebuild agree to 6·10⁻⁹ of depth, with Q identical in 599 of 599 cases. *Verified.*
2. **The model is not a forecast of the next read, and it does not claim to be.** The real read B is 20 % away from the prediction at the median (5 % depth). Q matches in 91 of 547 single-owner cases. Almost all of the gap comes from other owners acting in the same interval and from swaps, not from the withdrawal itself. *Verified, with one ordering of the decomposition.*
3. **What the model leaves out:**
   - other owners' moves (by design),
   - price movement,
   - the dynamic fee state, which moves 5 % depth by a median 2 % and up to 38 % between reads,
   - partial withdrawals (15 % of withdrawing owners kept part),
   - a small, always-upward drift in value per share in about 2 % of bins, whose mechanism is *not established*.

No model bug was found.

## Data

| Source | Reads | Pools with ≥ 2 reads | Pairs |
|---|---|---|---|
| `baselines/*/*.json.gz` (committed) | 10 | 1 | |
| `examples/*/certificate.json` embedded snapshots (committed) | 4 | | |
| Committed only, after merging duplicate reads | 14 | 4 | 5 |
| Plus the server's kept history `C:\exit quorum\data\history` (183 reads, not committed) | 192 distinct | 31 | 135 |

- **Gaps.** The gap between consecutive reads has a median of 37 min and ranges from 0.3 min to 29 h. Committed-only pairs are 6 to 25 h apart.
- **Reads per pool.** 7 pools have 2 reads, 12 have 3–5, and 12 have 6–13.
- **Owner changes.** Across all pairs there were:
  - 586 withdrawal-only owners (shares down in some bins, up in none), 547 of them on the sale side,
  - 159 deposit-only owners,
  - 996 rebalancing owners,
  - 415 new owners.
- **Scenario size.** For 4 pools it is the recorded example's size. For 21 it is $2,000 at the CoinGecko price kept with the read. For 6 it is synthetic (half the first read's 5 % depth), because no USD price is on disk.

Sample caveats. Cases in one pair share the same B, so the independent unit is the pair (72 pairs with sale-side withdrawals in 24 pools), not the case. One pool, STONK / SOL, supplies 144 of the 547 single cases. The top four pools supply 314. Only 2 of 135 pairs had a quiet market (same active bin, active bin unchanged), and neither had any LP change.

## Method

**Withdrawing owners.** These are the owners whose position shares went down in at least one bin and up in none between reads A and B. An *exit* has no position left in B. A *partial* withdrawal leaves some. For comparison, the script also records how `attributeChange` labels each of them:

| Label | Count |
|---|---|
| exited | 465 |
| reduced | 52 |
| rebalanced | 19 |
| left-sale-side | 10 |
| moved | 1 |

Every raw exit is labelled "exited". Only owners with sale-side capacity in A are tested.

**Model-free protocol check, per bin.** For every bin A holds, B's reserves are compared with A's reserves scaled by the change in liquidity supply. Each bin falls into one of four classes:

| Class | Test | What it means |
|---|---|---|
| proportional | within one raw unit per owner that changed shares there | what LP operations alone produce |
| lp-rounding | value per share conserved, token mix unchanged, more rounding than that | LP operations with extra rounding |
| swap-like | value per share (P·x + y)/S conserved, token mix changed | a swap passed through the bin |
| unexplained | none of the above | |

For bins where exactly one owner changed shares and that owner withdrew s, the program's own formula is tested exactly: x_B = x_A − ⌊s·x_A/S_A⌋.

**Counterfactual chain, per case.** All states come from the shipped engine (`buildMarket`, `depth`, `proceeds`, `dualCurve`, `quorumFromCurve`) and from `composeSnapshot` in `src/attribution.ts`:

```
A ─ S1 model: A's market minus the owner's controller          (what TailDrop computes)
    S1r protocol: A's per-share reserves, owner's positions gone (what the program would leave)
    S2 own replay: owner's positions as in B (partial withdrawals keep their remainder)
    S3 LP replay: every owner as in B, A's market and fee state
    S4 + fee state: B's fee parameters / volatility / read time
    B  real read: + B's market (active bin, per-share reserves moved by swaps)
```

The model error B − S1 equals the sum of five steps exactly:

- protocol: S1r − S1
- partial: S2 − S1r
- others: S3 − S2
- fees: S4 − S3
- market: B − S4

This is one sequential order of the steps, not a Shapley split. τ follows each state's own active bin, as on the pool page. Each pair also gets a *joint* case, which removes all of the pair's withdrawing owners at once.

## Results

Full run: 135 pairs, 547 single-owner cases (465 exits, 82 partial), and 52 joint cases. Committed-only figures are in brackets where they differ: 5 pairs, 18 cases (17 exits, 1 partial), 5 joint.

### 1. The program's own arithmetic

| Check | Result | Label |
|---|---|---|
| Single-owner withdrawal bins: supply fell by exactly the owner's shares | 7,317 / 7,317 [96 / 96] | Verified |
| Same bins: reserves = x_A − ⌊s·x_A/S_A⌋ exactly | 5,316 (72.7 %) [96 / 96] | Verified |
| Same bins: within 1 raw unit, within 3 | 6,210 (84.9 %); 6,823 (93.2 %) | Verified |
| Misfits (> 1 raw unit): bin keeps more than the formula / less | 1,107 / 0. Median size < 10⁻⁶ of the bin, max 0.78 % | Verified |
| Bins emptied (supply → 0) with reserves exactly 0 | 1,012 / 1,012 | Verified |
| Bins outside both active bins, no LP change: proportional or rounding | 97,398 / 97,400 (2 unexplained) | Verified |
| Bins outside both active bins, LP shares changed: proportional or LP rounding | 35,927 / 37,661 (95.4 %); the other 1,734 are finding 6 | Verified |
| Bins between the two active bins: swap-like (value per share conserved, mix changed) | 1,382 / 2,322; 925 are finding 6 | Verified |

The misfits always go in the pool's favour. That fits an owner who sent several withdrawals, each rounding down once, but the reads cannot show transaction counts. Their direction means the model never removes *less* than the program pays out. Where the two differ, the model slightly understates what remains, which is the conservative side.

The swap-like bins are also direct evidence for the invariant that `composeSnapshot` relies on: swaps change a bin's token mix and conserve its value per share.

### 2. Engine removal = protocol removal

| Comparison | Max relative difference | Q equal | Label |
|---|---|---|---|
| S1 (engine: controller removed) vs S1r (bins rebuilt without the owner), 5 % depth | 6.3·10⁻⁹ (2 % and 10 %: 1.5·10⁻⁷) | 599 / 599 (single and joint) | Verified |
| Proceeds, same comparison | 5.6·10⁻¹¹ | | Verified |
| Exits: predicted own effect (S1 vs A) vs realized own effect alone (S2 vs A rebuilt) | 3.0·10⁻⁹ | 465 / 465 | Verified |
| A rebuilt from its own positions vs A (the rebuild's own artefact) | 0 in 135 / 135 pairs | | Verified |

So, as far as these reads show, "remove the owner's controller" is exactly what a full withdrawal does to the pool, with everything else fixed. This verifies the step from the audit's question that can be verified.

### 3. Model vs the real next read

| Single-owner cases (n = 547) | Depth 2 % | Depth 5 % | Depth 10 % | Proceeds |
|---|---|---|---|---|
| Median \|B − S1\| / B | 33 % | 20 % | 22 % | 5.3 % |
| p90 | 230 % | 279 % | 136 % | 14.8 % |
| Max | 835 % | 806 % | 925 % | 20.7 % |

| Agreement | Single | Joint (n = 52) |
|---|---|---|
| 5 % depth within 1 % / 5 % | 20 / 85 | 3 / 8 |
| Q model = Q real | 91 / 547 | 10 / 52 |
| Q changed A → B / model got it | 473 / 20 | 43 / 2 |
| Removing the owner moves 5 % depth closer to B than A was | 319 / 547 | 25 / 52 |
| Q closer / further / same | 192 / 30 / 325 | 19 / 16 / 17 |

Committed only: median 5 % depth error 18 %, Q equal in 2 of 18, and the 5 % depth closer to B in 11 of 18.

*Verified* (these are the numbers). The interpretation is that the next read is not a test of one withdrawal. The typical withdrawing owner holds 0.06 % of the sale-side capacity (91 hold more than 1 %, 10 more than 10 %). Meanwhile other owners and swaps move depth by a median of 17 to 18 % each, at every gap length:

| Gap | Cases | Pairs | Median error | Q equal |
|---|---|---|---|---|
| < 30 min | 65 | 25 | 17.6 % | 9 / 65 |
| 30 min – 2 h | 51 | 9 | 18.3 % | 13 / 51 |
| 2 – 10 h | 180 | 22 | 18.8 % | 30 / 180 |
| > 10 h | 251 | 16 | 20.2 % | 39 / 251 |

| Reads per pool | Pools | Pairs | Cases | Median error | Within 5 % | Q equal |
|---|---|---|---|---|---|---|
| 2 | 7 | 7 | 18 | 18.7 % | 4 / 18 | 3 / 18 |
| 3–5 | 12 | 43 | 205 | 18.8 % | 23 / 205 | 9 / 205 |
| 6+ | 12 | 85 | 324 | 20.2 % | 58 / 324 | 79 / 324 |

The error does not fall with shorter gaps or more reads in this sample. Even the shortest gaps (< 30 min) contain swaps across several bins and other owners' changes.

### 4. What the gap is made of

|step| as a fraction of B's 5 % depth, single cases:

| Step | Median | p90 | Max | Largest step in |
|---|---|---|---|---|
| protocol (engine vs program arithmetic) | 0 | 0 | 6·10⁻⁹ | 0 cases |
| partial (owner kept part) | 0 | 0.02 % | 102 % | 3 |
| others (every other owner's change) | 17.5 % | 256 % | 705 % | 210 |
| fees (dynamic fee state, read time) | 2.1 % | 15.7 % | 38 % | 39 |
| market (swaps, active bin) | 17.6 % | 110 % | 466 % | 293 |

*Verified* as a decomposition. The ordering is one choice, and a different order would split the shared parts differently.

Worst cases, one per pair:

| Pair | Gap | Active bin | Model error | Main step | Q (A / model / real) |
|---|---|---|---|---|---|
| SPCX / SOL 3 | 280 min | 7654 → 7735 | +806 % | market −466 %, others −323 % | 37 / 37 / 6 |
| OPENAI / USDC 1 | 1491 min | 60 → 53 | +745 % | others −705 %. The 54 % owner `8RXA…H5hf` exited in the same interval and is its own case. | 4 / 4 / 1 |
| HYPE / SOL 4 | 270 min | 12 → −201 | +397 % | others −305 %, market −91 % | 56 / 56 / 15 |
| DOGE / SOL 2 | 279 min | −1903 → −1923 | +313 % | market −435 % | 12 / 12 / 5 |
| HsRp…SCoz / USDC 1 | 1301 min | −1017 → −1035 | +285 % | others −305 % | 16 / 16 / 6 |
| BTC / SOL 6 | 186 min | −475 → −480 | +263 % | market −273 % | 4 / 4 / 1 |
| MUSK / USDC 3 | 279 min | 45 → 45 | −99 % | partial +102 % | 1 / 0 / 1 |

MUSK / USDC is the one case where the model's own assumption is the whole gap. The owner holds 99.2 % of the sale side and withdrew a little (attribution label "rebalanced"). The model removes all of it, so its depth collapses and Q drops to 0. The real Q stayed 1.

At pair level, Q changed in 76 of 135 pairs. LP replay alone (S3) reproduces B's Q in 17 of those, and adding the fee state (S4) in 19. The rest needs B's market.

### 5. Partial withdrawals

- 82 of 547 withdrawing owners (15 %) kept part of their position. They withdrew a median 36 % of their sale-side capacity (p90 100 %).
- For these owners, the whole-position assumption changes Q relative to what they actually did in 34 of 82 cases.

*Verified.* This is a definition, not an error. Q asks what *can* be withdrawn, so the model is an upper bound on any one owner's real move.

### 6. Value per share rises in some bins (mechanism not established)

- 2,661 of 138,395 compared bins (1.9 %), in 86 of 135 pairs, gained value per share that neither LP operations nor swaps explain.
- The direction is always up (2,661 up, 0 down). Size: median 0.0019 %, p90 0.043 %, max 1.24 %.
- They sit where many owners changed shares and near or inside the traded range: 925 of the 2,322 bins between the two active bins, and 1,734 of the 37,661 LP-changed bins outside. Only 2 of 97,400 bins without LP changes are among them.
- Neighbouring bins that a swap would also have crossed stay proportional (for example KLED / SOL bins −1760 and −1755 against −1759 and −1758), so swap rounding alone does not fit.
- Every pool in the data supports limit orders, so limit-order support cannot be ruled in or out from this data.

Candidates:

- a fee retained in bin reserves on deposits into the then-active bin (the composition fee),
- limit-order fills,
- something else in the program.

Deciding between them needs the transactions. A handful of RPC reads would not settle it, since the bins see hundreds of swaps per interval. *Not established.* Effect on the model: it leaves slightly more in the pool than the model's arithmetic, which is the conservative side. It is part of the "market" and "others" steps above.

### 7. Full replay reproduces B?

- **At bin level: yes, wherever swaps cannot reach.** Outside both active bins, 98.7 % of bins are proportional or LP rounding. All of the rest are finding 6. *Verified.*
- **At metric level: not established.** The test needs a pair with a quiet market and some withdrawal. The only 2 quiet pairs (JUP…DvCN / USDC) had no LP change at all, so S4 = B there is trivially true. On the other 133 pairs, LP replay plus fee state leaves a median 7.2 % gap to B in 5 % depth, which belongs to the market step.

## What the model does not capture

1. **Other owners acting in the same interval**: deposits, rebalances, other exits. These are held fixed by design. They are the largest gap in 210 of 547 cases.
2. **Swaps and price movement.** The active bin moves, τ moves with it, and bins change side. This is the largest gap in 293 cases.
3. **The dynamic fee state.** The volatility accumulator decays between reads and changes net prices. It moves 5 % depth by a median 2.1 % and up to 38 %. A static read freezes it at read time.
4. **Partial withdrawals** (15 % of withdrawing owners). The model's whole-position removal is a worst-case capability, not a forecast.
5. **Value-per-share drift** in about 2 % of bins (finding 6). It is always upward and small, so the model errs on the conservative side.
6. **Order and timing within an interval.** Reads 37 min apart collapse many transactions into one diff, so the order of withdrawals and swaps cannot be seen.

## Limits

- **Small, concentrated sample.** There are 72 pairs with sale-side withdrawals in 24 pools, and STONK / SOL supplies 26 % of the single cases. Only 7 pools have exactly two reads, 4 pools in committed data. Treat medians as descriptive, not as estimates for the whole market.
- **History is not committed.** The full run depends on the server's kept history in the main checkout (183 reads, 2026-12-03 to 05). From a clean checkout the script reproduces the committed-only run (5 pairs, 18 cases), whose findings 1 and 2 are the same: 96 of 96 single-owner bins exact, engine = protocol, Q equal 23 of 23.
- **Not atomic.** Reads are not atomic: positions, bins and pair are read at slots up to 52 apart (about 20 s) in the reads used here. The supply check in single-owner bins (7,317 of 7,317) shows no torn read in those bins. It was not tested everywhere.
- **Scenario size.** It is synthetic for 6 pools. Q comparisons there depend on that choice.
- **Limit orders.** These go with the owner in S1 and S2, but the resting order amounts in A's bins stay as A had them. Only 2 of the 547 withdrawing owners hold limit orders, and they are flagged in `results.json` (`hasLimitOrders`).
- **Coverage.** Only withdrawal-only owners are tested. The 996 rebalancing owners are not, since a rebalance is not a withdrawal event.

## Reproduce

```
npx tsx research/withdrawal-validation/replay.ts --committed-only --out research/withdrawal-validation/out/committed
npx tsx research/withdrawal-validation/replay.ts --history "C:/exit quorum/data/history"
```

See [`research/withdrawal-validation/README.md`](../../research/withdrawal-validation/README.md) for the state definitions.
