# Undertow: architecture, audit and roadmap (Phase 0)

Written 2026-12-04 on branch `claude/undertow-architecture-1e033d`, on top of `9382819`. Companion files: [RESEARCH-REGISTRY.md](RESEARCH-REGISTRY.md) (every paper cited here, with how it was checked), [TOOLS-MATRIX.md](TOOLS-MATRIX.md) (every tool considered, with a decision), [undertow-schema.sql](undertow-schema.sql) (the reference database schema), and three feasibility experiments in [`agent/experiments/`](../../agent/experiments/).

Undertow is a paper-trading research lab built on TailDrop's data and engine. It holds no wallet, no keypair and no signing code, moves no capital, and its results are simulated. Nothing here is investment advice, and no paper result in this project is evidence of real profitability.

---

## 0. Recommendation in brief

- **One TypeScript process, one SQLite file, one blob folder.** Undertow runs as a single Node 24 process (like `scripts/collector.ts`), stores its ledger in `node:sqlite` (built in, no new package) and keeps chain snapshots as content-addressed gzip files. No orchestrator, no message queue, no Python on the decision path.
- **Deterministic where it can be, statistical where it must be, LLM only at the edge.** Observation, features, simulation, controls, evaluation and promotion are deterministic code. Detection and signal evaluation are classical statistics. A contextual bandit allocates *research effort*, not capital. An LLM, if switched on, may only draft hypotheses as JSON that a rule checker accepts or rejects. No reinforcement learning on the decision path.
- **Chain data is the backbone; CoinGecko data is ephemeral.** CoinGecko's API Terms (version of 5 Sept 2025, read 2026-12-04) restrict storing and deriving from their data and require caches to be refreshed within 24 h. The hackathon Analyst access ends Dec 31, 2026. So every durable feature comes from Solana state, and CoinGecko fields live in one purgeable table with an expiry.
- **First experiments are about execution, not prediction.** "Given a sale that must happen, which timing, sizing or splitting rule gets better simulated proceeds than selling now?" has its control built in (sell now, on the same observation), dense outcomes, and plays to TailDrop's strength (exact worst-case depth). Directional hypotheses come later and must pass the same gates.
- **Promotion is hard by design.** Experiment E3 shows a naive test calls the luckiest of 100 zero-edge strategies significant 100 % of the time, while the Deflated Sharpe Ratio gate never does. The price is data: a strategy with a true per-outcome Sharpe of 0.2, chosen from 100 variants, needs about 630 independent outcomes before it can pass. Undertow counts every variant it ever tried.
- **Do not touch T1.** The pre-registered T1 test (`scripts/collector-eval.ts`, `docs/T1-AMENDMENT.md`, planned run Dec 9–10) must not be pre-empted. Undertow computes no outcome on collector data until the T1 report is committed, and then only with the user's yes.

---

## 1. Audit of the existing project

### 1.1 What each part of the repo gives Undertow

| Area | Files | What it does | Use in Undertow |
|---|---|---|---|
| Snapshot reader | `src/data/meteora.ts` | Reads one DLMM pool from chain: LbPair, every BinArray, every PositionV2 (owner, operator, lock, per-bin shares), limit orders, Clock. Retries until position shares reconcile with bins. | The only market-state input. Called by the observer through a read-only connection. |
| RPC limiter | `src/data/rpc.ts` | One limiter per process, per-method budgets (public profile: gPA 8 per 10 s, other methods 40 per 10 s), honours `Retry-After`, priority lanes, Helius and generic profiles. | Reused as is. Undertow runs it with the `background` lane and a daily gPA cap of its own. |
| CoinGecko client | `src/data/coingecko.ts` | Onchain and core endpoints, 130 ms spacing on pro, disk cache never served past 24 h. | Context features only, stored in the expiring table (§1.4). |
| Bin model | `src/model/build.ts` | Snapshot → market for one sale direction: net price per bin with the variable fee replicated as the SDK computes it; controllers by owner address; lock and unattributed liquidity as fixed capacity. | Feature pipeline and simulator. Model version string from the collector: `dlmm-static-bin/1 partition=address unknown=fixed`. |
| Quorum engine | `src/engine/quorum.ts` | `dualCurve` (exact worst-case depth R_k by LP duality), `quorumFromCurve`, greedy and largest-LP baselines, HHI, executable `depth` and `proceeds`. | Core features (R_k, Q, margins) and the worst-k stress branch of every paper trade. |
| Robust envelope | `src/engine/envelope.ts` | One precomputation answers R_k(τ) for any threshold and worst proceeds V_k(q) for any size. | Fast sizing under stress: the largest size that survives k exits within ε. |
| Capital and architect | `src/engine/capital.ts`, `architect.ts`, `lp.ts`, `src/architect.ts` | Minimum withdrawn capital C(q, ε); least protected liquidity to survive k exits (own simplex). | Features (capital needed to break a sale); not on the decision path. |
| Failure compiler | `src/engine/failure-compiler.ts`, `union-estimator.ts`, `src/anatomy.ts` | Exact count of failing k-coalitions, wallets common to every failing Q-coalition, substitution distance D(H), protection sweep; Karp–Luby fallback. | Structural features (census counts, common wallets). Heavier: run on the watchlist, not every tick. |
| Streaming certificates | `src/engine/stream-cert.ts` | Decides "still survives any k exits?" from a sparse state change without recomputing; falls back to recompute. | Cheap per-update check if Undertow later moves to account subscriptions (Phase 9). |
| Attribution | `src/attribution.ts` | Splits the change in each R_k between two snapshots into market, fee and LP parts (Shapley over 8 mixed states), plus per-LP change kinds. | Change features ("depth fell, and the LP part explains 70 %"). The quant session's main anomaly source. |
| Route and token quorum | `src/route.ts`, `src/token.ts` | Two-leg exit through a non-cash quote; multi-venue token-level quorum (adaptive routing). | Features for non-SOL/USDC quotes; venue-split counterfactuals. |
| TailFacts, discovery | `src/tailfacts.ts`, `src/discovery.ts` | Deterministic fact rules with surprise scores; `robustZ`, `peerContext` (median/MAD peers). | Detector building blocks; Undertow reuses `robustZ` and the peer logic instead of writing new ones. |
| History | `src/history.ts`, `src/fixture.ts` | Keeps full snapshots gzipped (≤ 48 per pool, ≥ 10 min apart); encodes LbPair `parameters` and `vParameters` (dynamic-fee state) with the snapshot. | Snapshot blob format. Undertow's blob store writes the same encoding, so TailDrop's tools can open Undertow blobs. |
| Verification | `src/verify/independent.ts`, `src/certificate.ts`, `scripts/verify-certificate.ts` | Re-derives R_k and Q without importing the engine; brute force on small cases. | Pattern for Undertow's independent evaluator (§8.4). |
| Collector and studies | `scripts/collector.ts`, `scripts/lib/collector-dataset.ts`, `collector-eval.ts`, `panel-study.ts`, `change-study.ts`, `reinforcement-study.ts`, `route-study.ts`, `token-quorum.ts`, `matched-markets.ts` | Panel of 191–200 CoinGecko-discovered DLMM pools every 30 min; quality tiers G1–G7 and three-times-per-row rules (`docs/RESEARCH-GATES.md`); pre-registered T1/T2. | Undertow adopts the quality-flag vocabulary, the tiers and the t_obs / t_retrieved / t_avail rule verbatim. Collector rows are a later, permission-gated input (§1.5). |
| Reports | `reports/*.md|json` | Gate runs (engine vs SDK quotes, max relative error 8.2e-6 on 16 pool-sides), panel and change studies, `panel-latest.json` (one cycle of summary rows). | Baselines for simulator calibration and for detector thresholds. |
| Baselines and examples | `baselines/<pool>/` (9 pools, one snapshot each), `examples/` (4 recorded pools with certificates) | Committed full snapshots and certified analyses. | Regression fixtures for features and simulator (Phase 2–3 acceptance). |
| Research prototypes | `research/` (continuous envelope, failure anatomy cohort, joint repair) | Offline prototypes with results JSON. | Pattern for Phase 9 research jobs. |

### 1.2 What the collector stores per cycle (from the code only)

`scripts/collector.ts`, schema 4, one JSON line per pool per 30-minute cycle in `data/collector/YYYY-MM-DD.jsonl`. The rows themselves were not read (rule: ask first).

- **Provenance:** `schema`, `cycle`, `ts`, `pool`, `name`, `baseToken`, `solverCommit`, `solverDirty`, `modelVersion`, `collectorRunId`, `panelId`, `captureStartedAt`, `captureCompletedAt`, `ms`, `qualityFlags[]`, `error`.
- **CoinGecko block (`cg`, one batched read per cycle, `cgFetchedAt`):** reserve, 24 h volume, base and quote USD price, 24 h price change, 24 h transactions, FDV, market cap, CoinGecko's base and quote balances, buy and sell volume, multi-window volume and price change, h1 and h24 transaction counts, locked-liquidity percentage.
- **Chain block (`chain`):** slot, side sold, mints, active bin, bin step, spot, active fee, sold-token USD, controllers, positions, limit orders, quote total, HHI, top-1 and top-3 shares, attributed fraction, locked, share-reconciliation mismatches, program-owned share, slot spread, reserves X and Y, −2 % marginal depth (tokens and USD), traversal violations, transfer-fee cap flag.
- **Curves (`eps[]`, for ε = 2, 5, 10 %):** R_0..R_10 in tokens and USD, largest-LP, greedy, in-band-capacity and solo-impact curves (k ≤ 10), the floor (depth after every controller exits), and Q with margin at $500, $2,000, $10,000 and $50,000.
- **Token rows every 6 h (`tokens-YYYY-MM-DD.jsonl`):** GeckoTerminal token risk info, top holders, CEX and DEX ticker −2 % depth.
- **Not stored:** the snapshot itself (positions, bins, fee accumulators). A collector row cannot be re-simulated against; it can only be read as features. `reports/panel-study.md` says the panel had 8,092 snapshots over 43 cycles (191 pools) by Dec 4, 20:30 UTC.

### 1.3 Datasets and features, by availability

**Available now** means the repo already reads or computes it; **derivable** means it is in data already fetched and needs only code; **needs collection** means a new read; **not reliably obtainable** means no source exists, or the source cannot be trusted or stored.

| Data or feature | Status | Source and note |
|---|---|---|
| Full pool state (bins, positions with owner and shares, limit orders, locks, fee parameters and volatility state) | Available now | `loadPoolSnapshot`; 2 gPA + 4 other calls per pool (sibling note `rpc-limits.md`, measured 2026-12-02). |
| Spot, active bin, active fee, reserves, −2 % depth | Available now | Snapshot + `buildMarket`, `marginalDepth`. |
| R_k(ε), Q at any size, margins, floor, baselines (largest-LP, greedy, capacity, solo) | Available now | `dualCurve`, `ranked-baselines.ts`. |
| Robust envelope, worst proceeds V_k(q), minimum withdrawn capital, architect buffer | Available now | `envelope.ts`, `capital.ts`, `architect.ts`. |
| Failure census N_k, common wallets, D(H), protection sweep | Available now | `anatomy.ts`; heavier, run on a budget. |
| Market / fee / LP split of a depth change between two snapshots; per-LP change kinds | Available now | `attribution.ts`; needs two kept snapshots. |
| Controller concentration, HHI, program-owned share, locks | Available now | `buildMarket`. |
| Quality flags and tiers | Available now | Collector vocabulary + `collector-dataset.ts` tiers. |
| Engine vs SDK quote agreement on a snapshot | Available now | `src/validate/sdk.ts` (needs the live SDK instance, so only at read time). |
| Per-bin fee accumulators → fee income and a lower bound on swap volume between two snapshots | Derivable | `feeAmountXPerTokenStored` is in the BinArray accounts already fetched (field present in the SDK IDL, checked in `node_modules/@meteora-ag/dlmm`), but `RawBin` drops it. Needs a decoder addition in `agent/observe`, not in `src/`. |
| Position `lastUpdatedAt`, claimed fees (`feeInfos`) → "last acted", LP fee earnings | Derivable | Same: in the PositionV2 accounts already fetched, dropped by `RawPosition` (also proposed in the sibling note `lp-wallets.md`). |
| Delta between consecutive snapshots (positions and bins changed) | Derivable | E1 below. |
| LP wallet cross-pool presence ("same wallet, several pools") | Derivable | Owners across observed pools; `token.ts` already merges controllers across venues. Describe behaviour only, never identify people. |
| Undertow's own price series for marking paper positions | Derivable | Spot from its own snapshots at observation times. Durable, unlike CoinGecko OHLCV. |
| Snapshot history for the watchlist at 15–30 min | Needs collection | Phase 1 observer. History before Undertow's first read is not recoverable without an archive provider. |
| Swap tape (every swap, size, signer) | Needs collection | `getSignaturesForAddress` + `getTransaction` per pool, parsed for DLMM swap events. Not in the repo; expensive on the public endpoint. Defer to Phase 9 or a paid provider. |
| Account-update stream (positions and bins as they change) | Needs collection | `programSubscribe` / Geyser via a provider. Would make `stream-cert.ts` useful (`exit-anatomy-handover.md`: "streaming certificates are not wired"). Phase 9. |
| CoinGecko pool and token context (reserve, volume, buy/sell split, GT score, holders, top holders, OHLCV, CEX/DEX −2 % depth) | Available now, **ephemeral** | Must expire within 24 h (API Terms 6.1.1) and be deleted if access ends (6.1.4). Analyst-only endpoints (megafilter, top_holders, holders_chart) go away after Dec 31, 2026 unless the plan is paid. |
| CoinGecko liquidity events for Meteora | Not reliably obtainable | API answer: "Liquidity events are not tracked for this network or DEX" (`docs/COINGECKO.md`). TailDrop's position reconstruction is the substitute. |
| CoinGecko trades by time range | Not reliably obtainable | `/trades/range` returned 400 with the documented parameters (`docs/COINGECKO.md`); `/trades` gives only the last 300 trades in 24 h. |
| Real fill quality: inclusion latency, priority fees, MEV / sandwich losses, competing orders in the same slot | Not reliably obtainable | Paper only: Undertow sends no transaction, so it cannot observe its own fills. Modeled as latency and adverse-move branches (§7), never measured. |
| How LPs react to a trade of a given size | Not reliably obtainable | No counterfactual exists in observational data. The worst-k branch bounds it instead of predicting it. |
| Identity of wallet owners | Not reliably obtainable, and not wanted | Wallet addresses are public; Undertow describes behaviour, never identifies people. |
| Historical pool state before the first snapshot | Not reliably obtainable cheaply | Needs an archive node or a historical-account product. |

### 1.4 Constraints the audit found

1. **CoinGecko terms and access period.** Clause 6.1 says CoinGecko does not encourage caching or storage, 6.1.1 asks for caches refreshed at least every 24 h, 6.2 bars duplicating, storing or deriving from Data unless expressly permitted, 4.1.6 bars redistribution, and 6.1.4 requires deleting stored Data if access ends (terms page, version 5 Sept 2025, read 2026-12-04; `docs/AUDIT.md` TD-09 reached the same reading). The complimentary Analyst access runs to Dec 31, 2026 (`docs/COINGECKO.md`). Design consequence: one table `cg_observation` with `expires_at`, a purge job, CoinGecko-derived features stamped with the same expiry, and no model that needs CoinGecko history to be retrained.
2. **The RPC budget is per IP and already shared.** On the public endpoint gPA is about 10 per 10 s per IP (headers, sibling note `rpc-limits.md`). The collector spends about 2 × 191 gPA per 30-minute cycle; the live server spends more. Undertow either uses its own `RPC_URL` or caps itself to a fixed share (§11).
3. **T1 is pre-registered and not yet run.** Computing T1-like outcomes (depth falls to ≤ 50 % or price falls ≥ 30 % within 24 h) on collector data before the T1 report exists would be an undeclared look at the test data. Undertow's own observations start on its own start date; collector rows come in only after the T1 report is committed and the user agrees.
4. **The collector keeps no snapshots.** Re-simulating a past state needs Undertow's own blobs (or `data/history`, which keeps ≤ 48 snapshots for pools the server opened).
5. **The bin model is static.** It replicates SDK quotes to within 1e-4 relative (gate: worst 8.2e-6 on 16 pool-sides), but it is one state: no other traders in the same slot, no LP response, no latency. The simulator's branches exist to bound what the model cannot know.
6. **Collection gaps happen.** The host slept 04:30–14:00 UTC on Dec 3 (`docs/T1-AMENDMENT.md`). Undertow labels any outcome window with a gap as censored, as A5 of the T1 amendment does.

### 1.5 Using collector data later

The collector's derived rows are a good panel for *signal* research (191 pools × 48 cycles a day). After the T1 report is committed, and only with the user's yes, an importer can copy the chain part of each row into Undertow's `observation` and `feature_value` tables with `t_avail = captureCompletedAt`, its quality tier, and `source = collector:<collectorRunId>`. The `cg` block is not copied (terms). Until then Undertow does not open `data/collector/`.

---

## 2. Feasibility experiments (run 2026-12-04, Node v24.19.0)

All three live in `agent/experiments/` with their outputs in `agent/experiments/results/`. None touches the network, `.env` or `data/collector`.

### E1 `snapshot-cost.ts`: storage and compute per observation

Input: the 18 full snapshots in the worktree (9 committed baselines, 9 kept `data/history` snapshots of one pool; chain state only).

| Quantity | Median | Max |
|---|---|---|
| Stored snapshot (gzip JSON, `src/history.ts` format) | 152 KB | 277 KB |
| Raw JSON | 532 KB | 1.0 MB |
| Positions / bins | 94 / 624 | 171 / 2,499 |
| Decode | 4.0 ms | 7.4 ms |
| `buildMarket`, both sides | 6.0 ms | 22.5 ms |
| `dualCurve`, 3 ε × 2 sides | 13.6 ms | 114.9 ms |
| Derived feature row shaped like a collector `eps` block | 2.4 KB | 2.7 KB |

Consecutive snapshots of the same pool 12–23 minutes apart changed 0–3 of 93–118 positions and 1–35 of 624 bins; 80–913 minutes apart, 16–63 positions and 146–453 bins. So most of a short-interval snapshot repeats the last one, and a keyframe-plus-delta store (§5.2) should cut storage by a large factor. The delta size itself is not measured yet; it is a Phase 1 acceptance item.

A DLMM position account is at least 8,112 bytes (`POSITION_MIN_SIZE` in the SDK; extended positions add 112 bytes per extra bin), so the positions read alone is about 11 KB of base64 per position: about 1 MB for a median 94-position pool, and the 2.9–3.7 MB measured on three pools in `rpc-limits.md`.

### E2 `schema-smoke.ts`: one full-scale day in `node:sqlite`

Loads [undertow-schema.sql](undertow-schema.sql) and writes one synthetic day at full panel scale: 200 pools × 48 cycles = 9,600 observations, 384,000 feature values (40 per observation), 48,000 decisions (5 strategies), 144,000 branches, 2,000 fills and 48,000 hash-chained audit rows.

- Written in **1.7 s**; file **57 MiB per day** after checkpoint (about 6.2 KB per observation with everything attached).
- Point-in-time feature lookup (one pool, as of a time): **0.015 ms**.
- All six UPDATE/DELETE attempts on append-only tables were **refused** by the triggers; the audit hash chain of 48,000 rows **verified** in 122 ms.
- `node:sqlite` loaded with no experimental warning on v24.19.0 (SQLite 3.53.3).

### E3 `overfit-null.ts`: do the promotion gates reject luck?

Deflated Sharpe Ratio (DSR) and Probability of Backtest Overfitting (PBO, by CSCV with 10 blocks) implemented in plain TypeScript, tested on fat-tailed synthetic returns (Student t, 3 d.o.f., seeded).

| Scenario | Best strategy looks significant by a naive one-test PSR > 0.95 | DSR > 0.95 | Mean PBO |
|---|---|---|---|
| 20 zero-edge strategies, 250 periods (100 runs) | 76 % | **0 %** | 0.49 |
| 100 zero-edge strategies, 500 periods (60 runs) | 100 % | **0 %** | 0.47 |
| 20 strategies, one with true per-period Sharpe 0.2, 250 periods | 95 % | 22 % (all on the true one) | 0.18 |
| 100 strategies, one with Sharpe 0.15, 500 periods | 100 % | 18 % (all on the true one) | 0.27 |

Independent outcomes needed before the DSR gate can pass with 80 % power (one-sided 5 %):

| True Sharpe per outcome | 1 variant tried | 10 | 100 | 1,000 |
|---|---|---|---|---|
| 0.05 | 2,475 | 6,598 | 10,070 | 13,188 |
| 0.1 | 620 | 1,651 | 2,519 | 3,298 |
| 0.2 | 156 | 414 | 631 | 826 |
| 0.3 | 70 | 185 | 281 | 368 |

Consequences for the design: (1) count every variant ever evaluated, because the hurdle grows with it; (2) prefer experiments whose outcome exists on every observation (execution proceeds, depth change) over ones that need a rare trade; (3) branches of one decision are not independent outcomes and are never counted as such; (4) expect the first promotions to take weeks of observation, not days.

---

## 3. What each component should be

| Component | Choice | Why not the alternatives |
|---|---|---|
| Observer (scheduling reads, budget, quality tiers) | **Deterministic service** | Correctness and reproducibility matter more than adaptivity; the collector already shows the pattern. |
| Snapshot store, ledger, audit log | **Deterministic** (SQLite + content-addressed blobs) | Append-only and verifiable; no learning involved. |
| Feature pipeline | **Deterministic, versioned pure functions** | Point-in-time correctness is only testable if a feature is a pure function of rows with `t_avail ≤ t`. |
| Anomaly detectors | **Statistical**: robust z against own history and peers (median/MAD, `src/discovery.ts`), change detection (ADWIN, Page-Hinkley), thresholds on attribution components | Interpretable, cheap, few parameters; a learned detector would itself need the promotion process. |
| Hypothesis generation | **Templates** from the quant research note and detector output; **optional LLM drafting** constrained to a JSON schema over existing feature ids | An LLM is useful for wording and for proposing combinations, useless for deciding what is true. Every draft is checked by rules, counted as a trial, and never auto-registered without passing the checker. |
| Experiment design and pre-registration | **Deterministic** | The registration must be frozen (hashed) before any outcome window opens. |
| Allocation of research effort (which hypotheses get watchlist slots and simulation budget) | **Contextual bandit, Thompson sampling** with logged propensities and a floor on every arm | It is a budget problem with feedback; randomization with recorded propensities keeps off-policy evaluation possible. It allocates attention, not capital. |
| Paper strategy policies | **Rule-based specs** (a small JSON DSL: universe, trigger, size rule, exit rule) with a randomized fraction of decisions | Rules are auditable and countable as trials; the random fraction makes off-policy estimates of the other rules valid, and the sell-now control is filled on every decision. |
| Execution simulator | **Deterministic model** (bin walk with replicated fees, latency and stress branches) | Owned by the `agent/sim` session. It must be the same code for every arm of a comparison. |
| Signal evaluation | **Statistical**: walk-forward, purged and embargoed cross-validation, pool- and day-clustered bootstrap, Benjamini–Hochberg across hypotheses | Standard, well-understood failure modes; matches the T1 machinery. |
| Strategy evaluation and promotion | **Statistical gates**: DSR, PBO, sealed chronological holdout, anytime-valid confidence sequences in shadow | E3 shows why each is needed. |
| Drift monitoring | **Statistical**: ADWIN / Page-Hinkley on feature distributions and model residuals; adaptive conformal intervals | Cheap, online, and each alarm has a meaning. |
| Online / offline reinforcement learning | **Not used** on the decision path; offline RL only as a Phase 9 study on logged data | Too little data (E3), no simulator of LP or trader response, and RL policies are hard to audit or to count as trials. |
| Daily report | **Deterministic text**, optional LLM summary of the deterministic text | The numbers come from the ledger; an LLM may only shorten prose that already exists. |

---

## 4. Architecture

### 4.1 Components

```mermaid
flowchart LR
  subgraph External["External, read-only"]
    RPC[(Solana RPC<br/>public or own RPC_URL)]
    CG[(CoinGecko API<br/>Analyst until Dec 31)]
  end

  subgraph TailDrop["TailDrop, reused unchanged (src/)"]
    MET[data/meteora.ts<br/>loadPoolSnapshot]
    LIM[data/rpc.ts<br/>shared limiter]
    MOD[model/build.ts]
    ENG[engine/*<br/>quorum, envelope, capital,<br/>failure compiler, stream-cert]
    ATT[attribution.ts]
    DISC[discovery.ts robustZ<br/>tailfacts.ts]
  end

  subgraph Undertow["Undertow process (agent/)"]
    SCHED[Scheduler<br/>aligned ticks]
    GUARD[Safety guard<br/>kill switch, budgets,<br/>read-only RPC proxy]
    OBS[Observer<br/>agent/observe]
    FEAT[Feature pipeline<br/>contracts, t_avail]
    DET[Detectors]
    HYP[Hypothesis registry<br/>templates + optional LLM drafts]
    ALLOC[Research allocator<br/>Thompson sampling]
    POL[Strategy runner<br/>rule specs, randomized share]
    SIM[Simulator<br/>agent/sim]
    MARK[Marker<br/>closes branches on later observations]
    EVAL[Independent evaluator]
    GATE[Promotion gate<br/>champion / challenger]
    DRIFT[Drift monitor]
    REP[Daily report]
  end

  subgraph Store["agent/store"]
    DB[(undertow.db<br/>node:sqlite, WAL)]
    BLOB[(blobs/sha256<br/>keyframes + deltas)]
  end

  SCHED --> GUARD --> OBS
  OBS --> LIM --> RPC
  OBS --> MET
  OBS -. "expiring context" .-> CG
  OBS --> BLOB
  OBS --> DB
  FEAT --> MOD --> ENG
  FEAT --> ATT
  FEAT --> DB
  DET --> DISC
  DET --> DB
  HYP --> DB
  ALLOC --> DB
  POL --> SIM --> ENG
  POL --> DB
  SIM --> DB
  MARK --> DB
  EVAL --> DB
  GATE --> DB
  DRIFT --> DB
  REP --> DB
```

The observer is the only component that talks to the network. Everything after it reads from the store, so any run can be replayed from the store alone.

### 4.2 One cycle

```mermaid
sequenceDiagram
  autonumber
  participant S as Scheduler
  participant G as Guard
  participant O as Observer
  participant F as Features
  participant D as Detectors
  participant P as Strategy runner
  participant M as Simulator
  participant K as Marker
  participant L as Ledger (SQLite)
  S->>G: tick(t)
  G->>L: kill switch off? budgets left?
  alt killed or over budget
    G->>L: audit "skipped", source_read status=skipped-budget
  else ok
    G->>O: read watchlist (background lane)
    O->>L: source_read rows, observation (t_obs, t_avail, tier), blob hash
    O->>F: new observation ids
    F->>L: feature_value rows (t_avail = max of inputs)
    F->>D: features as of t_avail
    D->>L: anomaly rows
    P->>L: features with t_avail ≤ t, active registered experiments
    P->>M: candidate (pool, side, size) per strategy
    M->>L: decision (trade / no-trade / rejected + reason, propensity)
    M->>L: branches: taken, sell-now control, counterfactuals; paper_fill rows
    K->>L: open branches whose exit condition is met on this observation → close, pnl vs control
    L->>L: audit_log row per write batch (hash chain)
  end
```

Slower loops run on their own timers: the evaluator and drift monitor hourly, the allocator and hypothesis registry daily, the promotion gate when an evaluation finishes, the CoinGecko purge job every 15 minutes, and the report once a day.

### 4.3 Hypothesis and model lifecycles

```mermaid
stateDiagram-v2
  [*] --> proposed: detector, template, LLM draft or human
  proposed --> rejected: rule checker fails (unknown feature, no falsifier, duplicate, leaks future)
  proposed --> registered: design frozen, prereg_hash written, holdout window sealed
  registered --> testing: first outcome window opens
  testing --> rejected: falsifier met, or gates fail at the planned sample size
  testing --> supported: gates pass on walk-forward AND sealed holdout
  supported --> retired: drift alarm, or superseded
  rejected --> [*]
  retired --> [*]
```

```mermaid
stateDiagram-v2
  [*] --> candidate: new model_version (detector, ranker, policy, sim)
  candidate --> challenger: offline gates pass (§8.2)
  challenger --> champion: shadow gates pass (§8.3) and, until Phase 8, a human approves
  champion --> rolled_back: confidence sequence of (champion − control) below 0, persistent drift, or sim version change
  rolled_back --> [*]
  champion --> retired: replaced by a new champion
  challenger --> retired: shadow fails
```

Status is never a mutable column: it is the latest `promotion` event for the model, so the history of every promotion and rollback is in the ledger.

---

## 5. Data model

The full DDL with comments is [undertow-schema.sql](undertow-schema.sql); E2 loads it and checks its invariants. The `agent/store` session owns the implementation.

### 5.1 Tables

| Group | Tables | Holds |
|---|---|---|
| Provenance | `run`, `source_read`, `blob` | Every process run (git commit, config hash, mode), every external read (cost, status, slot), every stored snapshot or delta. |
| Observations | `observation`, `cg_observation` | One chain observation per pool and time (t_obs, t_avail, slots, model version, quality flags, tier). CoinGecko payloads with `expires_at`. |
| Features | `feature_def`, `feature_value` | Versioned contracts and values with their own t_avail and, for CoinGecko-derived values, an expiry. |
| Research | `anomaly`, `hypothesis`, `strategy`, `experiment` | Detector hits; hypotheses with mechanism, prediction and falsifier; strategy specs by content hash; experiments with design, pre-registration hash and holdout start. Built as store migration 6 (`anomalies`, `hypothesis_drafts`, `hypothesis_registry`, `hypothesis_events`; `agent/store/SCHEMA.md`). |
| Decisions | `decision`, `rejection`, `branch`, `paper_fill`, `paper_position` | Every considered opportunity (trade, no-trade, rejected with gate and reason), its propensity and feature hash; the branches it fans into; simulated fills with the simulator version and stress applied; positions with P&L against the sell-now control. |
| Learning | `model_version`, `promotion`, `evaluation` | Versioned models of every kind, append-only promotion events, evaluations with the hash of the exact row set evaluated and the evaluator's code hash. |
| Control | `control`, `budget_ledger`, `audit_log` | Kill switch and settings, daily resource use against caps, hash-chained audit log. |

### 5.2 Invariants

- **I1 append-only.** Observations, decisions, fills, evaluations, promotions and the audit log refuse UPDATE and DELETE (triggers, tested in E2). A correction is a new row with `supersedes`.
- **I2 point in time.** A decision at time t reads only rows with `t_avail ≤ t`. The feature pipeline sets a feature's `t_avail` to the latest `t_avail` of its inputs. A leakage test recomputes every feature for a day with all later rows deleted and requires identical values.
- **I3 CoinGecko is ephemeral.** Only `cg_observation` and CoinGecko-derived `feature_value` rows carry `expires_at`; a purge job deletes them; a model that used such a feature records that it cannot be retrained after purge, and its evaluation stays valid because evaluations store metrics, not the data.
- **I4 every decision is recorded,** including "no trade" and "rejected", with the feature hash it saw.
- **I5 content-addressed versions.** Strategies, features and models are identified by name@version with a code or artifact hash; nothing is edited in place.

### 5.3 Blob store

`agent-data/blobs/<sha256>.json.gz`, the same encoding as `src/history.ts` (`encodeSnapshot`), so `loadSnapshotFile` opens them. A keyframe (full snapshot) every 6 hours per pool, deltas in between: changed positions (added, removed, share vector changed), changed bins and the LbPair parameter block. A daily check reconstructs every delta chain and compares its hash with a fresh full encoding of the same observation when one exists. The folder lives outside the repo (gitignored `agent-data/` or `UNDERTOW_DATA_DIR`).

### 5.4 Retention

Chain blobs and the ledger: kept (append-only, a few GB a year at watchlist scale, §11). CoinGecko rows: at most 24 h, and all of them deleted on the day CoinGecko access ends. Logs: 30 days.

---

## 6. Feature contracts

A feature is a pure function from observations (and, where declared, CoinGecko rows) to one number per observation. Its contract is stored as JSON in `feature_def.contract` and checked by tests.

| Field | Meaning |
|---|---|
| `name`, `version`, `code_hash` | Identity. Any change to code or meaning is a new version; old values stay. |
| `unit` | Sold-token units, quote units, USD, count, fraction, bps, seconds. USD only when the price source is named. |
| `source_class` | `chain`, `derived` (from chain features only) or `coingecko`. |
| `inputs` | The observation fields or features it reads, with the look-back (for example "this and the previous research-valid observation of the same pool, at most 60 min apart"). |
| `availability` | `t_avail = max(t_avail of inputs)`; for a CoinGecko input, also `≤ fetched_at + 24 h`. |
| `max_staleness` | Older inputs make the value missing, not stale. |
| `null_policy` | `missing = 1` with value null; never a silent 0 (T1 amendment A6). |
| `range` and invariants | For example R_k ≥ 0 and non-increasing in k (G6), 0 ≤ share ≤ 1, Q ∈ {0…n} ∪ {∞}. A violation makes the value missing and flags the observation. |
| `tier_required` | `research-valid` by default; `sensitivity-only` allowed only for sensitivity analyses. |
| `expires_at` rule | Set when any input is CoinGecko data. |
| `tests` | Golden values on the committed `baselines/` and `examples/` snapshots; agreement with TailDrop's own outputs to 1e-9 relative where TailDrop computes the same quantity. |

First feature set (all `chain` or `derived` unless marked):

- **State:** spot, active bin, bin step, active fee, reserves, −2 % depth, positions, controllers, limit orders, locked share, program-owned share, attributed fraction, slot spread.
- **Exit structure:** R_0..R_10 at ε ∈ {2, 5, 10 %}; Q and margin at $500 / $2k / $10k / $50k (USD through Undertow's own SOL/USDC reference: a chain spot of a SOL/USDC DLMM pool on the watchlist, not CoinGecko); floor; largest-LP and greedy gaps (method disagreement); worst proceeds V_k(q); minimum withdrawn capital.
- **Concentration:** HHI, top-1 and top-3 shares, census N_Q, number of common wallets, D(H) (budgeted).
- **Change (two observations):** ΔR_k split into market, fee and LP parts; per-LP change counts (new, added, reduced, exited, moved); ΔQ; time since the last LP change.
- **Derivable after the decoder addition:** fee income per bin between observations, implied minimum swap volume, positions' last-acted times.
- **CoinGecko, expiring:** 24 h volume, buy/sell ratio, GT score, holder count, top non-LP holder value against depth, hourly-candle volatility, CEX −2 % depth.

---

## 7. Experiments, branches, controls and rejections

### 7.1 First experiment family: seller execution

A **seller task** is "sell q of token T in pool P within horizon H". The control is **sell now**: sell all of q on the decision observation, at the simulated price. Policies under test choose when and how to sell instead: wait one observation, split over observations, condition either on the fee or on the depth curve, or later route part through another venue. Every pool and observation can host a seller task, so outcomes are dense. These experiments do not need anyone to predict a price, and they exercise exactly what TailDrop measures. The control is a sale, not abstention: in this family there is no no-trade arm, because the task says the sale must happen.

**Estimand.** The family estimates the **execution advantage against the sell-now control**: for one decision observation, a rule's simulated net proceeds (pool, transfer and network fees deducted) minus the sell-now control's net proceeds for the same q of the same token on the same observation, in that pool's quote units. One decision observation is one unit of this average, whatever number of branches or strategies share it, since they share its state. It is not an independent unit: consecutive observations of a pool share outcome windows and pools share a market-wide daily shock, so the independence unit (the store's `dependence_group`) is the UTC day across the watchlist (§8.0, ESTIMANDS.md §2). Every rule is compared with the control on the same decision observation, and two rules are compared with each other through their advantages on the observations both cover. The estimand is the average of this per-observation difference over the registered population of seller tasks. It is not trading profit: there is no position before or after, no price view, and a positive advantage says that a way of selling beat selling now under the simulator, not that anything earned money. Pooling across pools with different quote tokens, intervals and the decision rule belong to the evaluator (§8 and its estimand note), which uses this same definition.

**Strategies of v1** (`agent/runner/strategies.ts`). Each strategy names an exit rule from one registry (`all-at-once`, `split-3`, `wait-1`), so every branch set also holds every other rule as `cf-exit-rule` and the comparisons below are within a decision observation. Thresholds are registered constants and are never tuned on outcomes; a new threshold is a new strategy version.

| Strategy | Role | Rule | Hypothesis, and its falsifier |
|---|---|---|---|
| `sell-now@1` | sanity check | `all-at-once`: the control's own rule. | Its advantage is ≈ 0 by construction. |
| `split-3@1` | baseline | Three equal slices over three observations, always. | The unconditional split margin-split is measured against. |
| `wait-one@1` | baseline | `wait-1`: everything on the next observation, always. | Plain delay at the horizon of fee-wait and depth-drain (one observation, about 30 min), so conditional timing can be told apart from waiting. |
| `fee-wait@1` | policy | `wait-1` when the active-bin fee is ≥ 1.05 × the base fee, else `all-at-once`. | An elevated variable fee decays within one observation. Falsified if wait-1's advantage is not larger on elevated-fee observations than on the others (fee-wait does not beat wait-one and sell-now on the same observations). |
| `depth-drain@1` | policy | `all-at-once` when R_1 fell ≥ 10 % since the previous research-valid read of the pool (at most 90 min older), or when there is no such read; otherwise `wait-1`. | Falling worst-case depth persists for at least one more observation. Falsified if wait-1's advantage after such a fall is not below its advantage otherwise (depth-drain does not beat wait-one on the same observations). Uses information no gate uses: R_1 on an earlier read (`eq.worst1` on both reads; the registry's `chg.attribution` change vector). |
| `margin-split@1` | policy | `split-3` while R_1 ≥ 10·q, else `all-at-once`. | Splitting cuts impact but exposes later slices to withdrawals, which cost more when one withdrawal leaves little depth. Falsified if split-3's advantage is not larger when R_1 ≥ 10·q than when R_1 < 10·q (margin-split does not beat split-3 on the same observations). Uses the distance to the k = 1 failure boundary, R_1/q, to choose the rule, not to admit the task. |
| `quorum-guard@1` | sanity check | `all-at-once` while Q ≥ 2 at this size. | Redundant by construction, see below. It decides exactly as sell-now does, and ledger check L7 asserts it. |

**Why quorum-guard is not a policy.** The common liquidity gate (§7.3) admits a task only when q ≤ 0.25·R_1. R_0 ≥ R_1 ≥ 4q > q, so no budget k ≤ 1 makes the sale fail and Q = min{k : R_k < q} is at least 2, or infinite. Q ≥ 2 is computed on the same curve, at the same size, side and eps, and with the same tolerance, so no scenario or rounding mismatch can separate the two. An Exit Quorum floor of 2 therefore rejects nothing the gate admits. The Phase 4 replay confirms it: no decision fails the floor while passing the gate (agent/runner/README.md). Other uses of the quorum are left for later versions, each needing information the gate does not already hold: a fall in Q against a recent read, the persistence of the same necessary wallets across reads (`anat.common_wallets`), or the concentration of the failing coalitions (`anat.failing_fraction_rel`). The anatomy features are computed only where Q ≤ 4 and at their own size (f = 0.5·R_0), and decisions admitted at 1 % and 5 % of R_0 rarely meet both conditions, so they are not v1 policies.

Directional hypotheses ("pools where the LP part explains most of a depth drop underperform over the next 24 h") are evaluated first as **signals** on every observation (rank correlation with the later outcome, clustered by pool and day), and become paper **strategies** only after the signal passes §8.1.

### 7.2 Branches per decision

| Branch | What it simulates |
|---|---|
| `taken` | The policy's action, filled against the observation at `t_avail + latency` (latency default 2 s, recorded). |
| `sell-now-control` | The control: all of q sold on the decision observation, same latency. Every advantage is reported against it. It is an immediate sale, not a no-trade arm; branch sets stored under store migration 4 call it `no-trade-control`, and from migration 5 the store reads them under the new name without rewriting them. |
| `cf-size` | The same action at ½× and 2× size (impact curvature). |
| `cf-delay` | The same action filled against the *next* observation (pessimistic: the state moved before the fill). |
| `cf-exit-rule` | The same task with the other registered exit rules (`all-at-once`, `split-3`, `wait-1`). These give every rule's advantage on every decision observation that has a branch set. |
| `cf-worst-k` | The same action after the worst k-coalition at this size withdraws, k = 1 and k = Q − 1 (from `dualCurve` / the envelope). TailDrop's own stress test, applied to a paper trade. |

Branches of one decision share everything up to the fill, so they are compared pairwise and never counted as independent outcomes.

### 7.3 Rejections

Every candidate the runner considers and does not act on is a `decision` with `action = rejected` and a `rejection` row naming the gate: `data-quality` (observation not research-valid), `liquidity` (size above a share of R_1, default 0.25), `exit-quorum` (Q at the position size below a strategy's floor; only `quorum-guard@1` sets one, 2, which the liquidity gate already implies, so this gate never decides alone and check L7 asserts that), `risk-limit` (taken decisions per strategy, pool and UTC day; default 48 per size bucket, one per 30-minute slot, so it binds only when ticks come faster than the cadence: a cap reached during the day would reject every later decision of that day and leave the admitted ones clustered in the early UTC hours), `budget` (taken decisions per tick, default 500), `kill-switch`, `holdout-seal` (the experiment's holdout window is open and this strategy is not the registered one), `duplicate`. Rejections are outcomes too: the marker closes a "would-have" branch for a sample of them so the cost of each gate can be measured.

### 7.4 Randomization

A registered share (default 10 %) of a strategy's eligible decisions is decided by a seeded coin with a recorded propensity, so off-policy estimates (IPS, doubly robust) of other rules are possible. The sell-now control is filled on every branch set, so it needs no randomization of its own. Seeds and propensities are in the ledger.

---

## 8. Evaluation and promotion

### 8.0 The evaluator, estimands and units (Phase 6, built 2026-12-05)

The evaluator lives in [`agent/evaluator/`](../../agent/evaluator/). [ESTIMANDS.md](ESTIMANDS.md) defines, for each experiment family, the exact quantity estimated, the unit treated as independent, and the verdict rules. Five points apply to everything below.

- **Estimand, not profit.** For seller execution (family F1), the estimand is the execution advantage of a policy over the **sell-now control** (an immediate full sale on the decision observation). It is measured in bps of the control, per decision observation, averaged over days. Quote units are reported per quote mint.
- **Full information.** The simulator gives every registered rule's outcome on the same recorded path. The primary estimator is therefore the paired full-information value `V_full = (1/N) Σ Y_t(π(X_t))` minus the control on the same task, not inverse-propensity weighting. IPS is reported only for comparison. The logged propensities stay in the ledger for families with incomplete feedback.
- **One independent outcome = one independence unit**, never a fill, a branch or a decision. For F1 the unit is the **UTC day across the watchlist**, with a 90-minute purge at the day's end. Branches, sizes and strategies share a state; consecutive observations share outcome windows; pools share tokens; and the evaluator's simulation shows that a market-wide daily shock invalidates token-group-day units. "Independent outcomes", wherever they are counted below, means these units.
- **Anytime-valid verdicts.** A development window's go/no-go is a confidence sequence over day units, looked at after each day. Running the evaluator daily, forever, does not inflate error. Fixed-n intervals (t, cluster bootstrap) are valid only for a sealed holdout, which is read once; its verdict uses the t interval.
- **Missing outcomes are explicit.**
  - Every record carries coverage, the missing counts by reason, Manski bounds, and a sensitivity CS with missing outcomes imputed.
  - A verdict needs coverage ≥ 90 % and the same sign under the imputation.
  - Pending outcomes keep their day provisional.

The verdicts are `evidence-of-advantage`, `evidence-of-disadvantage`, `insufficient-evidence` and `invalid` (a negative control failed). A verdict is evidence about the modeled market, not a statement of profitability.

### 8.1 Signal (observation level), candidate → challenger

All of these are fixed in the pre-registration:

- At least **14 days** and **30 pools** of research-valid observations after registration. Outcome windows with a gap are censored (T1 A5 rule).
- Walk-forward with a **purge** of one horizon and an **embargo** of one horizon between training and test folds.
- The effect (rank correlation or ΔAUC against the registered baseline) needs a 95 % interval that excludes zero, resampling **day units** (ESTIMANDS.md §9). The pool × day two-way clustered bootstrap is reported as a sensitivity. The effect must also have the same sign in at least two-thirds of weekly folds.
- **Benjamini–Hochberg** at q = 0.10 across all hypotheses whose tests concluded that calendar month.
- The **sealed holdout** (the last 7 days before the evaluation date, sealed at registration in the evaluator's record store) is evaluated **once**. Failing it ends the hypothesis.

### 8.2 Strategy (paper), candidate → challenger

- The simulator version is unchanged across all arms and the whole window, and the simulator calibration (Phase 3) passes on the same days.
- The evaluator's verdict on the development window is `evidence-of-advantage`. Its negative controls must pass (the control against itself exactly 0; random relabelling null), with coverage ≥ 90 %.
- At least the number of independent units that the E3 table gives for the strategy's estimated Sharpe (per unit) and the family's trial count, and never fewer than 100. With day units, that is 100 days or more. The only way to shorten it is a pre-registered finer unit backed by a measured within-day ICC near 0 (ESTIMANDS.md §2.3).
- **DSR ≥ 0.95**, with N = every variant ever evaluated in the strategy family. The trial counter is a ledger query, not a number someone types. (DSR, PBO and the Python cross-check are not built yet; see §8.4.)
- **PBO ≤ 0.20** by CSCV over the family (S = 10 blocks of day units).
- Advantage against the sell-now control positive in the walk-forward folds and on the sealed holdout (the holdout's fixed-n t interval on day units, read once).
- The `cf-delay` and `cf-worst-k` branches must also be positive on average: the edge survives a one-observation delay and the stress test. Otherwise the strategy is labelled "fragile" and stays a challenger.

### 8.3 Challenger → champion, and rollback

- **Shadow for at least 21 days** beside the champion on the same decisions.
- An **anytime-valid confidence sequence** on (challenger − champion) per **day unit**, with its lower bound above zero at the end of the shadow. The evaluator uses the asymptotic normal-mixture CS (Waudby-Smith et al. 2024), plus a non-asymptotic empirical-Bernstein CS as a check. A confidence sequence lets the monitor look every day without inflating error. Both arms are read from the same tasks with full information, so the comparison is paired.
- No drift alarm open on the challenger's inputs.
- Until Phase 8, a human approves the promotion (`decided_by = human`).
- **Rollback** is automatic. A new `promotion` event restores the previous champion when:
  - the confidence sequence of (champion − control) falls below zero;
  - a drift alarm stays open for 24 h; or
  - the simulator version changes (then everything is re-evaluated).

### 8.4 Independence of the evaluator

The evaluator is a separate module (`agent/evaluator/`), enforced by its tests.

- **No imports from the generator.** It imports nothing from `agent/runner`, `agent/sim`, `agent/store`, `agent/observe` or `src/`. A test scans its imports. Its own copies of canonical JSON and the seeded generator mean nothing in the generator can shift its results.
- **Read-only ledger.** It opens the ledger read-only (`node:sqlite` `readOnly`) and reads plain SQL. The CLI checks that the ledger file is byte-identical afterwards. It never writes decisions, fills or anything else into the ledger.
- **Separate, append-only record store.** It writes one evaluation record per (policy, window) to its own SQLite file, where every table is append-only by trigger. Each record carries the hash of the exact ledger row set it used, the evaluator's code hash, the seed and the full configuration.
- **Holdouts.** A holdout is sealed before its window starts, excluded from development windows, and read exactly once. The `holdout_reads` table's primary key makes the database refuse a second read; the read is logged before the evaluation runs.
- **Strategies are read only through their records.** A strategy is evaluated only through the rule its decisions recorded. The control is named through one constant, so `no-trade-control` and `sell-now-control` both work.

Still to build, as specified: DSR and PBO over the family's trial count, and the optional Python check (scipy / statsmodels) that recomputes DSR, PBO and the bootstrap intervals from the records' unit series. The two must agree to 1e-6, the pattern of `src/verify/independent.ts`.

---

## 9. Safety controls

| Control | Implementation |
|---|---|
| **No signing, ever** | `agent/` may not import `Keypair`, `sendTransaction`, `sendRawTransaction`, `signTransaction`, wallet adapters or any key loader. A test scans every file under `agent/` and fails on these names. At runtime the observer gets a **read-only RPC proxy** that forwards only a whitelist (`getProgramAccounts`, `getMultipleAccounts`, `getAccountInfo`, `getSlot`, later `getSignaturesForAddress`, `getTransaction`) and throws on anything else. |
| **Kill switch** | A file `agent-data/STOP` or `control.kill = on`. Checked before every read batch and every decision batch. On kill: finish the current write, write an audit row, exit 0. Automatic kill on audit-chain break, budget overrun, disk below 2 GB free, or more than 50 % failed reads in an hour. |
| **Resource limits** | `budget_ledger` caps per day: gPA calls, other RPC calls, CoinGecko calls, LLM tokens (default 0 = off), CPU ms per cycle, disk bytes. A cycle that would exceed a cap is skipped with `status = skipped-budget`, never half-run. |
| **Audit log** | Every write batch appends `audit_log` rows hash-chained with sha256; a daily job verifies the chain and writes the head hash to the daily report. The audit log cannot be switched off from inside the agent. |
| **Rollback** | Models: promotion events (§8.3). Code: every `run` row pins the git commit and config hash; a bad release is rolled back by starting the previous commit, and the ledger shows which runs produced which rows. |
| **Holdout seal** | Rows in an experiment's holdout window are not visible to that experiment's strategies or evaluator until the registered evaluation date (query filter + `holdout-seal` rejection). |
| **CoinGecko purge** | Job every 15 min deletes expired rows; a one-command full purge for the end of access. |
| **Data boundaries** | No reads of `data/collector/*` or `.env`; RPC URL logged as host only (as `rpc.ts` already does). Wallet addresses appear in data, never with a guess at who is behind them. |
| **Language** | Reports say "simulated" or "paper" on every P&L figure and include the line "Paper results; not evidence of real profitability; not investment advice." |

---

## 10. Stack

- **Runtime:** Node 24 with `tsx`, like the rest of the repo. One process; heavy steps (census, envelope on large pools) on `worker_threads` as `src/offthread.ts` already does.
- **Store:** `node:sqlite` (WAL) for the ledger; gzip JSON blobs on disk. No new package.
- **Statistics:** small TypeScript implementations with tests (DSR, PBO, bootstrap, BH, ADWIN, Page-Hinkley, confidence sequences, Thompson sampling with Beta and Gaussian arms). E3 shows the core ones fit in ~150 lines.
- **Later, ask first:** `@duckdb/node-api` (MIT) for read-only analytics over exports when SQLite queries get slow; `@anthropic-ai/sdk` if the LLM drafting step is switched on. Both would go in a separate `agent/package.json`, and only after the user agrees.
- **Python sidecar, optional, from Phase 6:** justified only for (a) the independent evaluator check (scipy, statsmodels), and (b) offline research jobs that have no TypeScript equivalent (PySR symbolic regression, pyribs quality-diversity). Batch subprocess, JSON or CSV in and out, pinned requirements, never on the decision path. Nothing in Phases 0–5 needs it.

Why not the bigger tools: see [TOOLS-MATRIX.md](TOOLS-MATRIX.md). In short, the trading frameworks model order books and bars, not DLMM bins and LP withdrawals; the orchestrators need servers for what one timer loop does; and a model registry is three tables.

---

## 11. Cost estimates

All from measured or published numbers; estimates are marked.

**Watchlist scale (Phases 1–5):** 30 pools at a 15-minute cadence = 2,880 observations a day.

| Resource | Per day | Basis |
|---|---|---|
| gPA calls | 5,760 | 2 per observation (`rpc-limits.md`). The public endpoint allows about 69,000 per IP per day at the limiter's 8 per 10 s; the collector uses at least 18,300. Undertow's cap: 10,000 a day. |
| Other RPC calls | 11,520 | 4 per observation. |
| Download | about 3.7 GB (estimate) | About 1 MB of positions + 0.1–0.3 MB of bin arrays per median pool (E1 positions × 8,112-byte accounts; `rpc-limits.md`). |
| Helius Free instead of public | 69,000 credits | About 24 credits per observation (`rpc-limits.md`): 2.1 M a month, above the 1 M free credits. On Helius Free the watchlist must shrink to about 14 pools at 15 min or 29 pools at 30 min. |
| Blob storage, full snapshots only | 438 MB | 2,880 × 152 KB (E1 median). |
| Blob storage, keyframe every 6 h + deltas | about 60 MB (estimate) | 120 keyframes × 152 KB + 2,760 deltas at ≤ 15 KB (assumes ≤ 10 % changed per 15 min, from E1's change counts; to be measured in Phase 1). |
| SQLite ledger | about 17 MiB | E2's 6.2 KB per observation with 40 features and 5 strategies. |
| CPU for core curves | about 70 s | E1: about 24 ms per observation (decode + build + 6 curves), max about 145 ms. Census and attribution extra, budgeted per cycle. |
| CoinGecko calls | about 460 | 1 pools-multi call per 30 pools per cycle (96) + 3 token calls per token every 6 h (360). Fits the demo tier's spacing. Megafilter, top_holders and holders_chart need Analyst or above; paid prices were not verified (the pricing page could not be opened from this session). |
| LLM (only if switched on) | under $0.10 | One hypothesis-drafting call a day on Claude Sonnet 5.5 (about 20k input, 2k output tokens at $2 / $10 per million) ≈ $0.06, plus a daily summary on Claude Haiku 5.5 ($0.10 / $0.50 per million) ≈ $0.01. Prices from the Claude API model table as cached 2026-11-03 in the claude-api skill; the Batches API halves them. |

**Full panel scale (after T1, with permission):** importing collector rows costs no RPC; 200 pools × 48 cycles = 9,600 observations a day ≈ 57 MiB of ledger (E2). Reading the panel itself with full snapshots would cost about 1.5 GB a day in blobs and about 12 GB of download on top of what the collector already reads, so Undertow should not duplicate the collector's reads; the right move is for the collector (or Undertow's observer replacing it) to keep keyframes and deltas once.

**Monthly at watchlist scale:** about 2 GB of blobs and 0.5 GiB of ledger with deltas (13 GB with full snapshots only), about 110 GB of download on the public endpoint, $0 of RPC on the public endpoint, $0 of LLM with drafting off.

---

## 12. Interfaces with the other Undertow sessions

| Session | Owns | What this architecture needs from it |
|---|---|---|
| `agent/observe` | Observer, blob store | `observeOnce(pools, t) → observation ids`; quality tiers with the collector's flag names; t_obs / t_avail per G-T; keyframe + delta blobs readable by `loadSnapshotFile`; read-only RPC proxy; decoder addition for fee accumulators and position `lastUpdatedAt` (in `agent/`, not `src/`). |
| `agent/store` | `undertow.db` | The tables and invariants of `undertow-schema.sql` (names may change; invariants I1–I5 may not); a `pointInTime(pool, t)` read; the audit-chain writer and verifier; the CoinGecko purge. |
| `agent/sim` | Simulator | `fill(observationId, {direction, qty, latencyMs, stress}) → {qtyOut, avgPrice, fee, impactBps, simVersion}` using `buildMarket` and the engine; the branch kinds of §7.2; a calibration report against SDK quotes on live snapshots. |
| Quant anomaly research (`docs/research/QUANT-ANOMALIES.md`) | Anomaly catalogue and ranking | Each anomaly as a hypothesis template: statement, mechanism, features used (from §6), outcome, horizon, falsifier. They enter the registry as `origin = research-note`. |

---

## 13. Roadmap

Dates assume work starts after the Dec 15 hackathon deadline and does not touch the shipped app.

| Phase | Goal | Acceptance criteria (all measurable) |
|---|---|---|
| **0. Architecture and audit** (this commit) | Audit, research registry, tools matrix, schema, feasibility checks. | The three documents and the schema are committed; E1–E3 rerun from a clone and reproduce the numbers in §2 (E3 exactly, seeded; E1/E2 timings within 3×). |
| **1. Observation backbone** | Budgeted observer for a watchlist of ≤ 30 pools at 15–30 min; blob store with keyframes and deltas; ledger with runs, reads, observations; kill switch; budgets; read-only RPC proxy. | 7 consecutive days with ≥ 95 % of scheduled observations either captured or recorded as skipped-by-budget; no run of more than 3 consecutive 429s; daily delta-chain reconstruction byte-identical in 100 % of checks; median delta size measured and recorded; gPA use ≤ the cap every day; the no-signing scan and the proxy test pass; the CoinGecko purge test deletes every row older than 24 h. |
| **2. Features** | Feature contracts and the first feature set (§6). | ≥ 30 chain features with contracts; leakage test (recompute with later rows deleted) identical for 100 % of values on 3 sampled days; two runs on the same rows give the same value hash; on the 4 recorded examples and 9 baselines, R_k, Q and attribution match TailDrop's outputs to 1e-9 relative. |
| **3. Simulator integration and calibration** | `agent/sim` wired in; branch kinds of §7.2. | Simulated fills vs SDK `swapQuote` on live snapshots within 1e-4 relative for 25 quotes per side on every watchlist pool (the gate's standard); `cf-worst-k` depth equals `dualCurve` R_k; replaying a day from the ledger reproduces every fill bit for bit; the pessimism of `cf-delay` measured and reported. |
| **4. Experiment ledger** | Decisions, rejections, branches, controls, randomization, the marker. | Every tick writes exactly one decision per (strategy, candidate); 100 % of branch sets (every taken decision and every marked rejection) have exactly one sell-now-control branch; every rejection names a gate; propensities present on 100 % of taken decisions (randomized or not); audit chain verifies every day for 14 days. |
| **5. Hypotheses and detectors** | Registry, templates from the quant note, detectors, optional LLM drafting. | Every registered hypothesis has a prereg hash written before its first outcome window (checked by query); the rule checker rejects drafts that use unknown features or lack a falsifier (unit tests); with LLM drafting on, 100 % of drafts are logged with tokens and verdict, and daily token use stays under the cap. |
| **6. Independent evaluator and gates** | §8.1–8.2, the null suite, the optional Python check. | On 100 synthetic zero-edge families the gate promotes ≤ 5 %; on planted-edge families the measured power matches the E3 table within 10 points; TypeScript and Python metrics agree to 1e-6; each holdout is read exactly once (enforced and logged). |
| **7. Shadow, drift, rollback** | Champion/challenger in shadow, drift monitors, automatic rollback. | First challenger completes ≥ 21 days of shadow; a fault-injection test (forced negative P&L, forced drift) triggers rollback within one cycle; ADWIN and Page-Hinkley raise ≤ 1 false alarm per week on a replay of a stable week. |
| **8. Adaptive allocation and off-policy evaluation** | Thompson sampling over research effort; IPS and doubly robust estimates for rules not run. | Every arm keeps a propensity ≥ 0.05; off-policy estimates for at least 3 rules fall inside the shadow-measured confidence interval; human approval for champions can be replaced by the gate only after this criterion holds. |
| **9. Research extensions** | Symbolic regression and quality-diversity as hypothesis generators, distributionally robust sizing, account-update streaming with `stream-cert.ts`, swap tape, offline RL as a study. | Each extension enters as registered hypotheses whose variants are counted as trials; none reaches champion without passing §8; streaming, if built, agrees with full recomputes on 100 % of a day's updates where both run. |


### Phase 5 status (built 2026-12-05, `agent/hypotheses/`)

Built: the registry (store migration 6: append-only drafts, registrations, lifecycle events, anomalies; prereg hash and trial counter enforced by triggers), five templates from the quant note, the rule checker, four deterministic detectors over stored chain features (`depth-crunch@1`, `depth-move@1`, `fee-spike@1`, `quorum-flip@1`), a CLI, and the read-only GUI views (Hypotheses, Anomalies). Two signal estimands for family F2 are defined in ESTIMANDS.md §9.1–9.2; their evaluator is not built. Details and the commands: `agent/hypotheses/README.md`.

| Acceptance criterion | Status |
|---|---|
| Every registered hypothesis has a prereg hash written before its first outcome window (checked by query) | **Met.** A trigger refuses a registration whose `ingested_at` is not before `outcome_from`; the `hypothesis_prereg_gaps` view (empty when sound) and `cli.ts check` (also recomputes each prereg hash and checks that the audit link covering it is dated before the window) are the query. Unit tests, and on a VACUUM INTO copy of the first soak store: 2 hypotheses registered, check ok, verify-audit ok. |
| The rule checker rejects drafts that use unknown features or lack a falsifier (unit tests) | **Met.** `hypotheses.test.ts`; the checker also rejects a missing estimand, outcome window or units, features not available at decision time (lag, latency over the budget), and CoinGecko-derived inputs (I3). |
| With LLM drafting on, 100 % of drafts are logged with tokens and verdict, and daily token use stays under the cap | **Pending: LLM drafting is off.** No API key, the daily cap is 0 (§9), and the SDK needs the user's yes (§10). Only the interface exists (`agent/hypotheses/llm.ts`); the store already refuses an `llm` draft without its token log, and every draft row carries its checker verdict. |

Also met: the detectors are point in time (every read goes through `featuresAsOf`, and a reader refuses later times) and pass the I2 leakage test (recompute with later rows deleted) on 100 % of read times of both soak-store copies. Not built: significance tiers for anomalies and the F2 verdicts (they need the F2 evaluator, Phase 6 work).

---

## 14. Open questions and risks

- **Where Undertow reads from.** Sharing the public endpoint's per-IP gPA budget with the collector and the live server works at watchlist scale (§11) but leaves little room. A separate `RPC_URL` (the user's choice and key) removes the coupling.
- **Collector data after T1.** Importing it would multiply the panel. It needs the T1 report committed first and the user's explicit yes.
- **CoinGecko after Dec 31.** Undertow is designed to run without CoinGecko. Whether a paid plan is worth it is the user's call; the pricing page was not readable from this session.
- **Simulator realism.** No paper fill can show MEV, priority-fee competition or LP reaction. The branches bound these; they do not measure them. Any claim from Undertow is about the modeled market.
- **Statistical power.** E3 says promotions will be slow. That is the intended behaviour, not a defect.
