# Undertow execution simulator (`agent/sim`)

Paper fills for Undertow, TailDrop's paper-trading research agent. The simulator fills an order against a recorded Meteora DLMM pool snapshot, bin by bin and in integer token units, and only credits what the pool's liquidity could have paid.

This is paper trading and research only. Nothing here holds a key, signs, or sends a transaction. A paper fill models one swap against recorded state. It is not evidence that a strategy would make money, and it is not investment advice.

## API

```ts
import { simulateEntry, positionFromEntry, simulateExit, exitUnderWithdrawals, realizableCurve, toJSONSafe } from "./agent/sim/index.js";

// decide on snapshot A, land on the later snapshot B
const entry = simulateEntry(snapA, { side: "buy", baseToken: "X", amountIn: 2_000_000_000n, slippageBps: 50 },
  { fillSnapshot: snapB, network: { priorityMicroLamportsPerCu: 10_000 }, indicativePrice: cgPrice });
if (entry.status === "filled") {
  const pos = positionFromEntry(entry);
  const exit = simulateExit(pos, snapC, { slippageBps: 100 });  // exit.pnl.realizedQuoteUi
  const stressed = exitUnderWithdrawals(pos, snapC, 3);        // after the 3 most damaging LP exits
}
```

| Function | What it does |
|---|---|
| `simulateEntry(snapshot, order, cfg)` | Quotes the order on `snapshot` (the decision state) and sets the minimum output from that quote. Then fills it on `cfg.fillSnapshot` (a later state), or on the same state. |
| `simulateExit(position, laterSnapshot, cfg)` | Sells the whole position the same way. `pnl` is the realized exit; the mark is reported separately. |
| `exitUnderWithdrawals(position, snapshot, k, cfg?)` | Values the exit after the `k` LP controllers whose withdrawal leaves this sale the least proceeds have withdrawn. Takes a `PoolSnapshot`, which carries the positions. |
| `realizableCurve(position, snapshot, maxK, cfg?)` | The same for k = 0..maxK, sharing one model build. |
| `positionFromEntry(fill)` | Turns a filled buy into a `Position`. |
| `toJSONSafe(record)` | Converts bigint to string, for storage. |
| `swapExactIn`, `applySwap`, `withdrawOwners`, `networkCost`, `replaySdkQuote`, `liveSdkQuote` | Lower-level building blocks. |

`snapshot` is a `PoolSnapshot`: live from `loadPoolSnapshot` (`src/data/meteora.ts`), or decoded with `decodeSnapshot` (`src/fixture.ts`) from a baseline, fixture or certificate. A `SimPool` also works for entries and exits, which lets fills be chained inside one state.

Order amounts are raw integer units (`bigint`) of the input token: the quote token for a buy, the base token for a sell. `baseToken` says which pool token is traded (default `"X"`).

### The fill record

Every call returns a `FillRecord`:

- `status` (`filled` | `failed`), `failure` (`insufficient-liquidity` | `slippage` | `zero-output` | `invalid-order`), and `reasons`: failure details first, then notes such as an unconverted network fee or an SDK quote that could not be replayed.
- `amounts`, raw:
  - `inRaw` / `outRaw`: what actually moved, 0 when the transaction failed.
  - `baseDeltaRaw` / `quoteDeltaRaw`.
  - `quotedOutRaw`: the SDK on the decision state. `simQuotedOutRaw`: the simulator on the decision state.
  - `minOutRaw`.
  - `attemptedOutRaw`: what the fill would have paid, also when it failed.
  - `unfilledInRaw`.
- `ui`: the same amounts in UI units.
- `fees`: pool fee (LP and protocol parts, and which token it was charged in), Token-2022 transfer fees in and out, and the network fee (lamports, plus quote UI when it can be converted).
- `prices`, `priceImpact`, `slippageVsQuote`: see below.
- `bins`: bins crossed, first and last bin, and per-bin steps (fee rate and volatility accumulator per bin) when `keepSteps` is set.
- `timing`: decision and fill read times, slots, delay, slot delta, and how far the active bin moved.
- `withdrawal` (exit under withdrawals only): k requested and applied, the controllers removed, the quote they held on this side, TailDrop's model bound, the no-withdrawal proceeds, and the unsold base.
- `pnl` (exits only): cost, proceeds, network fees, realized PnL, and the mark.

### Price levels, kept apart

All prices are quote UI per base UI.

| Level | Source |
|---|---|
| `indicative` | Off-pool price (CoinGecko), passed in by the caller. Never used for fills. |
| `poolSpot` / `poolSpotAtFill` | Active-bin price of the decision state and of the fill state, without fee. |
| `quoted` | The Meteora SDK's `swapQuote` average on the decision state. Pool and transfer fees are included. |
| `fill` | The simulated average on the fill state. Pool and transfer fees are included; the network fee is not. |
| `realizable` | Proceeds per base unit after the worst k withdrawals (exit-under-withdrawals only). |

`priceImpact` is the fill measured against the fill state's spot, and `slippageVsQuote` is the fill measured against the decision quote. Both are positive when the trader is worse off.

PnL uses received proceeds. `markQuoteUi` (position × pool spot − cost) is reported for comparison only and is not realizable.

## The model

**Bin traversal.** `swapExactIn` walks the snapshot's bins from the active bin toward the side being bought, skipping empty bins. In each bin it applies the SDK's exported `swapExactInQuoteAtBin`, which covers:
- fee on the input or on the output (the pool's collect-fee mode);
- market-making liquidity, then limit orders;
- the protocol fee split.

The bin's price is the SDK's Q64.64 `getQPriceFromId`. The walk stops when the input is used up or the bins run out.

**Dynamic fee.** This follows the SDK:
- at the start of the swap, `DLMM.updateReference` at the swap time: the index reference and volatility reference update, or decay, according to the filter and decay periods;
- at every bin with liquidity the swap reaches, `DLMM.updateVolatilityAccumulator` (reference + |index reference − bin| × 10 000, capped);
- in each bin, `getTotalFee` = base + variable (`ceil(vfc·(va·binStep)²/1e11)`), capped at 10 %.

The swap time defaults to the snapshot's read time. `cfg.delaySec` moves it later.

**Token-2022.** Transfer fees are withheld on the input transfer and on the output transfer, using spl-token's `calculateFee`: the epoch's basis points with the per-transfer maximum. The SDK's `outAmount` is also net of the output transfer fee, so `received` is the number compared with it.

**Costs.**
- Base fee: lamports per signature, default 5000.
- Priority fee: micro-lamports per CU × the requested compute-unit limit, rounded up. The default limit is 200 000 CU and the default price is 0.
- A failed transaction still pays both.
- The fee is converted to quote when the quote token is wSOL, or when `network.solPriceInQuote` is given. Otherwise it is reported in lamports only, with a note.

**Delay and staleness.** The order is quoted on the decision snapshot, and the minimum output is set there: the SDK quote × (1 − slippage), or an explicit `minOut`, checked against the amount received. The fill happens on `cfg.fillSnapshot`, at that snapshot's time plus `cfg.delaySec`. The record keeps both states' times, slots and active bins.

**Failures.**
- `insufficient-liquidity`: the pool cannot take the whole input. An exact-in swap reverts.
- `slippage`: received < minimum.
- `zero-output`: the input is too small for one raw unit of output.
- `invalid-order`.

A failed record moves no tokens and still carries the network fee and `attemptedOutRaw`.

**Exit under withdrawals.** TailDrop's bin model (`buildMarket`, side = selling the base) is built with controllers = owner wallets (or `partition: "linked"`). Locked positions and unattributed liquidity stay fixed. The exact worst k-coalition for selling this position is taken from TailDrop's Robust Execution Envelope (`worstCoalitionForProceeds`, `worstProceeds`, in `src/engine/envelope.ts`).

Those owners' unlocked positions are withdrawn from the snapshot's bins. Each position takes the floor of share × reserve / supply, position by position, as the program does, and the owners' limit orders are cancelled too. The sale is then filled in integer units on what is left.

If the remaining pool cannot take the whole position:
- the record is `failed`;
- `realizable` prices the part that would sell;
- `unsoldBaseRaw` is reported;
- the PnL counts the unsold rest at zero.

k is a stress scenario, not a forecast: the coalitions are modelled withdrawals, not predicted ones.

**Determinism.** No wall clock, network or randomness is read. The same snapshot, order and config give the same record. This is tested by setting the system clock to 2020 and to 2031.

## Validation against the Meteora SDK

`npx tsx agent/sim/validate.ts`, with `--live` to also read live pools. The full table is in [VALIDATION.md](VALIDATION.md) and the rows are in `validation/`. The compared amount is what reaches the user, in raw integer units.

| Set | What is compared | Quotes | Exact to the raw unit |
|---|---|---|---|
| live | Simulator on the decoded bins vs `swapQuote` on the pool's real BinArray accounts, LbPair and mints, read in the same snapshot, clock pinned. 9 pools; 12 sizes per side from 0.1 % to 300 % of capacity, plus sizes either side of any reachable transfer-fee cap. | 214 | 214 (100 %) |
| recorded | SDK quotes TailDrop recorded at capture time on the real accounts (`tests/fixtures`, `examples/*/certificate.json`), including quotes after the worst coalitions withdrew. | 203 | 203 (100 %) |
| replay | `swapQuote` replayed offline on every committed snapshot (10 baselines, 4 fixtures, 4 certificates), both directions, past capacity, and after the worst 1–3 withdrawals. | 741 | 741 (100 %) |

Fill error versus the SDK on these 1,158 quotes:
- 0 raw units in every case: median, p95 and maximum relative error are all 0;
- full fill / partial fill status agrees everywhere;
- `consumedInAmount` agrees everywhere.

The sample covers:
- the active bin only, and swaps crossing up to about 650 bins;
- 0.2 % and 1 % Token-2022 transfer fees;
- the per-transfer fee cap, applied in 39 live quotes, all exact. The pools are LAUNCHCOIN/SOL `DzTF9Zro…` (2 % capped at 0.02 tokens) and SHADOW/SOL `8ZhY8wxx…` (0.5 % capped at 0.000003 tokens, fee mode OnlyY). The cap applies on the input transfer 15 times and on the output 24 times, including partial fills. A scan of all ~138k DLMM pools on 2026-12-04 found only 13 pool sides, of 2,887 with a transfer fee, whose cap applies below the pool's reserve; the other caps are far too high to matter. LAUNCHCOIN/SOL held no SOL at the time, so it was quoted in the buy direction only;
- both collect-fee modes;
- pools with resting limit orders that the swaps fill: ZEC/USDC bids, OPENAI/USDC asks, and the orders in the `5D6Y…` and KLED/SOL pools.

The replay set rebuilds the SDK's inputs from the same decoded bins, so it checks the traversal, fees and transfer fees, not the decoding. The live and recorded sets use the real accounts.

## What is not modelled (known limits)

1. **The SDK is the reference, not the chain.** Agreement is with `swapQuote`, which is itself a model of the program. Some on-chain failures are not checked:
   - running out of compute units when a swap crosses many bins: the actual CU use is not estimated, only the fee on the requested limit;
   - the account and bin-array limits a real transaction must fit;
   - paused or not-yet-activated pools.
2. **Our trades do not persist.** Later snapshots are recorded states that never saw the paper trade. An entry's price impact, the liquidity it added, and the fee volatility it caused are absent when the exit is priced on a later snapshot. Within one state, `applySwap` chains fills with our own impact, approximately: the input net of the fee goes to the bin's reserve, and limit-order fills are not credited to the order. Keep paper sizes small relative to depth, and record size relative to depth.
3. **No landing model.** Delay is whatever the caller gives (`fillSnapshot`, `delaySec`). Several things are not modelled:
   - the probability of landing as a function of the priority fee;
   - MEV and sandwiching;
   - Jito tips;
   - competition for the same liquidity in the same slot.
4. **Limit orders.** The snapshot keeps one total per bin (open + processed-remaining). The SDK fills them in two parts at the same price, so the split could only move integer rounding; none appeared in the 417 live and recorded quotes. Withdrawing an owner's limit orders takes their amount from that total.
5. **Token-2022 beyond transfer fees.** Transfer hooks, pausable mints and other extensions are not modelled. The fee terms are those of the snapshot's epoch.
6. **Account costs.** ATA creation rent, wSOL wrap and unwrap, and position or account rent are not counted.
7. **Worst-k.**
   - The coalition is exact on TailDrop's continuous bin model and then filled in integers, so the integer worst case can differ by rounding. Brute force over every single controller (k = 1) on four pools and every pair (k = 2) on one pool found none worse. The tests allow 2–4 raw units of slack.
   - Controllers are owner wallets by default; one person with many wallets counts as many controllers.
   - When some k-coalition leaves less than the position, the k largest holders are removed, as in TailDrop's model.
8. **Exact-in only.** There are no exact-out swaps.
9. **SDK replay range.** Bin arrays outside the internal bitmap (index beyond ±512, which needs the bitmap extension) are not replayed: the `quoted` level is then null, with a note. The simulator itself does not need the bitmap.

## Tests

```powershell
npx vitest run --config agent/sim/vitest.config.ts
```

```powershell
npx tsc -p agent/sim/tsconfig.json
```

There are 31 tests, offline, on committed snapshots. They cover:
- raw-unit equality with the recorded and replayed SDK quotes, and the 1e-6 agreement with TailDrop's continuous model;
- the variable fee, restated independently, bin by bin, and its decay;
- transfer fees and their per-transfer cap (input, output, partial-fill gross-up, SDK replay with a capped mint);
- network fees;
- slippage failure across two real snapshots 8 hours apart;
- insufficient liquidity, zero-output and invalid-order failures;
- PnL against the mark, and the round-trip loss;
- worst-k monotonicity and the model bound, and brute-force worst-k (k = 1, k = 2);
- partial exits and locked positions;
- determinism, and that no snapshot is mutated.

The root `npm test` does not include these tests, so the hackathon suite is unchanged.
