# Undertow observation engine

The observer reads a small cohort of Meteora DLMM pools on a cadence. It stores each read and a point-in-time feature
snapshot in the experiment store (`agent/store/`, see `SCHEMA.md`). It reads only: no wallet, no signing, no
transaction. The data is for paper research and is not investment advice.

## Run it

```sh
npx tsx agent/observe/cli.ts --pools <a,b,c> --cycles 2 --cadence 120
npx tsx agent/observe/cli.ts --discover 3 --cycles 2 --cadence 120     # CoinGecko discovery, DLMM pools only
```

- Endpoints: `RPC_URL` and `COINGECKO_API_KEY` come from `.env`. Neither is printed or stored; runs record the RPC host and limiter profile only.
- Rate limits: the observer uses TailDrop's limiter (`src/data/rpc.ts`) at background priority, with the profile for the endpoint (public, Helius Free, or generic). The public endpoint's budget is per IP and shared with the collector, so keep runs short and small.
- `--no-anatomy` skips the expensive tier.
- `--no-keep` does not store full snapshots. They are needed for What changed across runs.

### Kill switch

Any of these stops the loop before the next pool, and during sleeps:

- create `agent/data/KILL` (or the file given with `--kill-file`);
- set `UNDERTOW_KILL=1`;
- press Ctrl-C.

The run ends with status `killed`.

### Resource caps

When a cap is reached, the run ends with status `stopped` and the reason in `runs.summary_json`.

| Cap | Default | Hard ceiling |
|---|---|---|
| pools | 8 | 25 |
| cycles | 1 | 500 |
| cadence | 300 s | at least 60 s when cycles > 1 |
| wall time | 30 min | |
| RPC requests (retries included) | 400 | |
| CoinGecko calls | 60 | |
| heap | 1.5 GB | |
| feature time per pool | 20 s | |
| largest pool | `MAX_POOL_ACCOUNTS` (5,000 accounts, from `src/errors.ts`) | |

Options above a ceiling are refused, not clamped.

## One cycle

1. **CoinGecko**: one batched `poolsMulti` read for the cohort, stored as `cg-pool` observations. Its time is when the response arrived.
2. **Each pool**:
   - `loadPoolSnapshot` reads the chain. The read is stored as a `pool-snapshot` observation with its slot and a gzip blob of the full snapshot.
   - Every registered feature is computed and stored.
   - A failed read is stored as `pool-read-error`, and the cycle goes on.
3. **Cohort features** are computed once the whole cycle is read. Their inputs time is the cycle's latest read.

What changed compares a pool with its previous read: from this run, or the latest stored snapshot up to 24 h old, committed baselines included.

## Features: the no-lookahead contract

A feature is an entry in a `FEATURES` array in any module under `features/`. `registry.ts` finds it, and `registerAll`
records it in `feature_registry`. Nothing else is wired by hand.

```ts
define({
  name: "eq.quorum", version: 1, unit: "wallets", cost: "medium", latencyMs: 5_000,
  inputs: ["snapshot", "coingecko"],                  // the only inputs compute() can read
  params: [{ eps: 0.05, usd: 2000 }, …],
  definition: "Exit Quorum Q for a sale of `usd` dollars …",
  compute: (ctx, p) => …,                             // number | null | structure | undefined (not computable)
})
```

The engine (`engine.ts`) enforces:

- `compute` sees only the declared inputs. Reading another throws, and the value is recorded as an error, not stored.
- Memoized derivations remember which inputs they read. A feature cannot get an undeclared input through a memo that another feature filled.
- `inputs_at` is the latest knowable time among the declared inputs that are present. It is computed, never written by hand:

  | Input | Knowable time |
  |---|---|
  | `snapshot` | `fetchedAt` |
  | `prev-snapshot` | its `fetchedAt` |
  | `coingecko` | response time |
  | `cohort` | the cycle's latest `fetchedAt` |

- `available_at`:
  - live: when the computation finished;
  - backfill: `inputs_at` + `latencyMs`.
- The fee reference time for every model is the read time, not the wall clock. A backfill therefore computes what the live run would have.

Changing a feature's definition, inputs, params, latency or compute body without bumping `version` is refused at
registration.

## Features in v1

| Family | Inputs | Features |
|---|---|---|
| `pool.*`, `quality.*` (src/model/build.ts) | snapshot | active bin, spot, active fee, positions, limit orders, sale-side quote, controllers, HHI, top-1/top-3 share, attributed fraction, locked quote, program-owned share, −2 % depth; share mismatches, slot spread, traversal violations |
| `eq.*` (src/engine/quorum.ts) | snapshot | worst-case depth curve R_0..R_10, R_0, R_1, floor, at eps 0.02 / 0.05 / 0.10 |
| `eq.*` (USD) | snapshot, coingecko | sold-token USD price; Exit Quorum and its margin for $500 / $2k / $10k; R_0 and R_1 in USD |
| `cg.*` (src/data/coingecko.ts) | coingecko | reserve, 24 h volume, price change, transactions, base / quote USD, sell share, locked-liquidity % |
| `chg.*` (src/attribution.ts) | snapshot, prev-snapshot (+ coingecko for the $2k variant) | change in R_0..R_5 since the previous read and its exact Shapley split into market, fee and LP parts; Q before / after; ΔQ |
| `anat.*` (src/anatomy.ts) | snapshot, coingecko | only when 1 ≤ Q ≤ 4 and ≤ 300 controllers, 200k nodes / 1.5 s: fraction of Q-coalitions that fail (a fraction of modeled coalitions, not a probability), wallets in every failing coalition, census summary |
| `lp.*` (from positions; `src/wallet-links.ts` is not on main) | snapshot, prev-snapshot | owners, most positions per owner, multi-position owners, delegated positions, new / exited owners, position churn |
| `cohort.*` | snapshot, cohort | owners of this pool who also hold positions in another cohort pool |

Wallet addresses are public. The features count behaviour and do not identify anyone.

## Backfill

`npx tsx agent/store/cli.ts backfill` ingests the committed `baselines/`, `examples/` and `reports/` with provenance. It
also computes every snapshot-only feature for each baseline, in backfill mode.

The collector's history (`data/collector/*.jsonl`) is read only when its directory is passed with `--collector <dir>`.
Ask the user first. It is read-only, and derived copies stay in the uncommitted store.

## Tests

```sh
npx vitest run --config agent/vitest.config.ts
```

The tests run offline on the committed baselines with fake sources. They cover:

- input fencing and memo fencing;
- times;
- Shapley efficiency of the change split;
- the kill switch (before the run and mid-cycle);
- caps and ceilings;
- failed reads;
- idempotent backfill;
- report and collector timing.
