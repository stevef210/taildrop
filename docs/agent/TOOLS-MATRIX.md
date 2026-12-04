# Undertow tools matrix

Every open-source tool considered for Undertow, with a decision: **adopt** (use as is), **adapt** (take the method or port a small part, no dependency), or **reject**. Written 2026-12-04.

**How each entry was checked.** Repository metadata (licence as GitHub detects it, last push, archived flag, stars, main language) and the latest GitHub release came from the GitHub API (`gh api repos/<owner>/<repo>` and `/releases/latest`) on 2026-12-04. Where GitHub reported the licence as `NOASSERTION` or none, the LICENSE file itself (or the npm `license` field) was read. "Source inspected" says which directories or files were listed or read through the API. npm versions come from `npm view`. Stars are a popularity signal only.

**What "fit" means here.** Undertow's market is a Meteora DLMM pool: discrete price bins, liquidity owned by identifiable positions that can be withdrawn, a variable fee with decaying volatility state, read as whole snapshots every 15–30 minutes, often thin. Tools built around order books, OHLCV bars, tick streams or exchange connectors do not model this, and TailDrop's engine already does.

## Summary of the five decisions that matter most

1. **Adopt `node:sqlite`** as the ledger: built into Node 24 (SQLite 3.53.3, no experimental warning on v24.19.0), no package to add, and E2 shows a full-scale day in 1.7 s and 57 MiB with the invariants enforced by triggers.
2. **Reject every trading framework** (NautilusTrader, LEAN, Qlib, VectorBT, Freqtrade, Hummingbot, Jesse, backtesting.py) as the engine: none models DLMM bins or LP withdrawals; NautilusTrader's on-chain adapter is EVM/Uniswap only. TailDrop's engine plus `agent/sim` is the simulator.
3. **Reject the orchestrators and the model registry** (Temporal, Prefect, Dagster, MLflow, Ray): one process with aligned timers and three ledger tables does the job; each would add a server or a Python runtime to the decision path.
4. **Adapt River and Open Bandit Pipeline** rather than depend on them: port ADWIN, Page-Hinkley, Thompson sampling and the IPS / doubly robust estimators to TypeScript (each is tens of lines), and use the Python originals only as test oracles in the optional sidecar.
5. **DuckDB later, on request**: `@duckdb/node-api` (MIT) is the right tool for read-only analytics over exports once SQLite queries get slow, but it is a new package, so it waits for the user's yes and for a measured need.

## Matrix

### Trading and backtesting frameworks

| Tool | Licence | Maintenance (last push / latest release) | Source inspected | Fit for illiquid Solana DLMM pools | Decision |
|---|---|---|---|---|---|
| [NautilusTrader](https://github.com/nautechsystems/nautilus_trader) | LGPL-3.0 | 2026-12-04 / v1.231.0 (2026-08-02); Rust + Python | Root tree; `ADAPTERS.md`; adapter list from the `develop` tree: aperiodic, architect_ax, betfair, binance, blockchain, bybit, coinapi, coinbase, databento, deribit, derive, dydx, finfeed, hyperliquid, interactive_brokers, kalshi, kraken, lighter, okx, polymarket, sandbox, tardis. `crates/adapters/blockchain` covers Uniswap v2/v3/v4 on Arbitrum, Base, BSC and Ethereum. | No Solana, no DLMM, order-book oriented. Its deterministic event replay and sandbox (paper) adapter are good design references. | **Reject** as engine; **adapt** the idea of deterministic replay (Phase 3 acceptance: bit-for-bit replay). |
| [LEAN](https://github.com/QuantConnect/Lean) | Apache-2.0 | 2026-12-04 / GitHub releases stale (v2.4.0.1, 2017; recent work is in tags); C# | Repo metadata, tags | Equities/crypto bars and ticks; .NET runtime. | **Reject**. |
| [Qlib](https://github.com/microsoft/qlib) | MIT | 2026-12-04 / v0.9.8 (2026-10-08); Python | Repo metadata | Cross-sectional factor research on regular bars; its data layer assumes calendars and OHLCV. Rolling retraining and factor workflows are relevant ideas. | **Reject** as platform; **adapt** the rolling (walk-forward) evaluation workflow. |
| [VectorBT](https://github.com/polakowo/vectorbt) | Apache-2.0 **with Commons Clause** (LICENSE read: the grant excludes the right to "Sell") | 2026-11-28 / v1.2.2 (2026-11-28); Python | LICENSE | Vectorized bar backtests; no bin-level execution. Licence restricts commercial use. | **Reject**. |
| [Freqtrade](https://github.com/freqtrade/freqtrade) | GPL-3.0 | 2026-12-04 / 2026.11; Python | Repo metadata | CEX bots via exchange APIs; includes live trading. | **Reject**. |
| [Hummingbot](https://github.com/hummingbot/hummingbot) | Apache-2.0 | 2026-12-03 / v2.18.0; Python | Repo metadata | Market-making bots with live execution. | **Reject**. |
| [Hummingbot Gateway](https://github.com/hummingbot/gateway) | Apache-2.0 | 2026-12-04; TypeScript | `src/connectors/` (0x, dflow, jupiter, meteora, okx, orca, pancakeswap(-sol), raydium, titan, uniswap); `meteora/meteora.ts` imports `@meteora-ag/dlmm` and has pool info, bin liquidity and position readers | The one open-source TypeScript DLMM connector found, but it is a live-execution gateway built around wallets and transactions. | **Reject** as dependency (it would bring signing into the codebase); reference only. TailDrop's `src/data/meteora.ts` already reads more state (every position, reconciled). |
| [Jesse](https://github.com/jesse-ai/jesse) | MIT | 2026-12-03 / no GitHub release; Python | Repo metadata | CEX candles. | **Reject**. |
| [backtesting.py](https://github.com/kernc/backtesting.py) | AGPL-3.0 | 2026-08-05 / no GitHub release; Python | Repo metadata | OHLCV bars; AGPL. | **Reject**. |

### Online learning, bandits, drift, counterfactual evaluation

| Tool | Licence | Maintenance | Source inspected | Fit | Decision |
|---|---|---|---|---|---|
| [River](https://github.com/online-ml/river) | BSD-3-Clause | 2026-12-02 / 0.27.0 (2026-11-13); Python | `river/drift/`: adwin, kswin, page_hinkley, binary, retrain; `river/bandit/`: thompson, lin_ucb, ucb, bayes_ucb, exp3, epsilon_greedy, evaluate | Exactly the detectors and bandits Undertow needs, but in Python. | **Adapt**: port ADWIN, Page-Hinkley and Thompson sampling to TypeScript; use River as the test oracle in the optional sidecar (Phase 6–7). |
| [Vowpal Wabbit](https://github.com/VowpalWabbit/vowpal_wabbit) | BSD-3-Clause (LICENSE read; GitHub shows NOASSERTION) | Last commit 2026-09-28 / 9.11.9 (2026-09-27); C++ with `python/`, `wasm/` bindings; npm `@vowpalwabbit/vowpalwabbit` 0.0.10 | Root tree, LICENSE, npm record | Strong contextual-bandit and off-policy tooling; the WASM package is at 0.0.x. Undertow's bandit problem is small (tens of arms). | **Reject** for now; reconsider in Phase 8 if the allocator needs more than Thompson sampling. |
| [Open Bandit Pipeline (zr-obp)](https://github.com/st-tech/zr-obp) | Apache-2.0 | Last push 2024-06-03 / 0.5.5 (2022-06-16); Python | Repo metadata | Reference implementations of IPS, SNIPS, doubly robust estimators. Not maintained for two years. | **Adapt**: port the estimators (Phase 8); use as an oracle only if it still installs. |
| [Evidently](https://github.com/evidentlyai/evidently) | Apache-2.0 | 2026-09-29 / v0.7.23; Python | Repo metadata | Drift reports for ML monitoring; heavy for a few distribution tests. | **Reject**; Undertow implements KS and 1-D Wasserstein tests directly. |
| [Alibi Detect](https://github.com/SeldonIO/alibi-detect) | **Business Source License** (LICENSE read: production use limited, converts to Apache-2.0 after four years per version) | 2025-12-11 / v0.13.0; Python | LICENSE | Drift detectors, but not open source for this use. | **Reject**. |
| [ReAgent](https://github.com/facebookresearch/ReAgent) | BSD-3-Clause | 2026-11-17 / no GitHub release; Python | Repo metadata | Applied RL platform; Undertow uses no RL on the decision path. | **Reject**. |
| [TorchRL](https://github.com/pytorch/rl) | MIT | 2026-12-04 / v0.15.0; Python | Repo metadata | Offline RL tooling for the Phase 9 study only. | **Reject** now; revisit only if the Phase 9 study is approved. |

### Search, symbolic regression, optimization, topology

| Tool | Licence | Maintenance | Source inspected | Fit | Decision |
|---|---|---|---|---|---|
| [PySR](https://github.com/MilesCranmer/PySR) (now `astroautomata/PySR`) | Apache-2.0 | 2026-11-24 / v2.7.3 (2026-11-23); Python + Julia | Repo metadata (redirect noted) | Symbolic regression as a hypothesis generator; needs a Julia runtime; every formula it reports is a trial. | **Adapt** in Phase 9, offline sidecar only, outputs counted as trials. |
| [pyribs](https://github.com/icaros-usc/pyribs) | MIT | 2026-11-23 / v0.12.2; Python | Repo metadata | MAP-Elites and other quality-diversity algorithms. | **Adapt** in Phase 9, offline sidecar only. |
| [pygmo2](https://github.com/esa/pygmo2) | MPL-2.0 | 2026-10-05 / v2.20.0; C++/Python | Repo metadata | General global optimization; nothing Undertow needs that pyribs or its own code does not cover. | **Reject**. |
| [Optuna](https://github.com/optuna/optuna) | MIT | 2026-11-29 / v5.1.0; Python | Repo metadata | Hyperparameter search makes many trials cheaply, which the DSR gate then has to pay for. | **Reject** for now; if used later, every trial goes into the family's trial count. |
| [CVXPY](https://github.com/cvxpy/cvxpy) | Apache-2.0 | 2026-12-03 / v1.9.4; Python/C++ | Repo metadata | Convex modelling for the Phase 9 DRO sizing study. The repo already has its own small LP solver (`src/engine/lp.ts`). | **Reject** now; possible Phase 9 sidecar. |
| [POT (Python Optimal Transport)](https://github.com/PythonOT/POT) | MIT | 2026-12-02 / 0.9.7.post1; Python | Repo metadata | Wasserstein distances for drift and DRO. Undertow's distributions are one-dimensional, where the Wasserstein distance is a sorted-quantile sum. | **Reject** as dependency; **adapt** the 1-D distance (a few lines). |
| [GUDHI](https://github.com/GUDHI/gudhi-devel) | MIT | 2026-12-04 / 3.13.0 (2026-07-02); C++/Python | Repo metadata | Topological data analysis; no hypothesis in the current plan needs it. | **Reject**. |

### Data and storage

| Tool | Licence | Maintenance | Source inspected | Fit | Decision |
|---|---|---|---|---|---|
| `node:sqlite` (Node built-in) | Node.js licence (MIT) | Ships with Node v24.19.0; SQLite 3.53.3 | Ran it: E2 (`agent/experiments/schema-smoke.ts`) | Transactional ledger, triggers for append-only, WAL; no dependency. | **Adopt**. |
| [DuckDB](https://github.com/duckdb/duckdb) + [`@duckdb/node-api`](https://github.com/duckdb/duckdb-node-neo) | MIT | duckdb 2026-12-04 / v2.0.1 (2026-11-20); node-neo 2026-11-30 / v2.0.1-r.1; npm `@duckdb/node-api` 2.0.1-r.1 (depends on `@duckdb/node-bindings`) | Repo metadata, npm record | Columnar analytics over exports (evaluations, feature panels); not a write path. | **Adopt later**, after the user agrees to a new package and once a measured query is too slow in SQLite. |
| [Polars](https://github.com/pola-rs/polars) / [nodejs-polars](https://github.com/pola-rs/nodejs-polars) | MIT | polars 2026-12-04 / py-2.2.0; nodejs-polars 2026-11-29 / 0.26.2 | Repo metadata, npm record | Data frames; Undertow's scale (thousands of rows a day) does not need them. | **Reject**. |
| [Apache Arrow JS](https://github.com/apache/arrow-js) | Apache-2.0 | 2026-12-02 / v21.2.0 | Repo metadata, npm record | Interchange format; only useful together with DuckDB or Python. | **Reject** now. |
| [simple-statistics](https://www.npmjs.com/package/simple-statistics) | ISC | npm 8.0.0 | npm record | Basic statistics; Undertow needs a handful of functions with exact tests (E3 shows the core). | **Reject** (no new package for a few functions). |

### Orchestration and experiment tracking

| Tool | Licence | Maintenance | Source inspected | Fit | Decision |
|---|---|---|---|---|---|
| [Temporal](https://github.com/temporalio/temporal) + [TypeScript SDK](https://github.com/temporalio/sdk-typescript) | MIT | server 2026-12-04 / v1.32.2; SDK 2026-12-04 / v1.27.0; npm `@temporalio/client` 1.27.0 | Repo metadata, npm record | Durable workflows need a Temporal server (Go) and a database; Undertow's workflows are one timer loop whose state is already durable in SQLite. | **Reject**. |
| [Prefect](https://github.com/PrefectHQ/prefect) | Apache-2.0 | 2026-12-04 / 3.9.6 | Repo metadata | Python orchestration with a server/UI. | **Reject**. |
| [Dagster](https://github.com/dagster-io/dagster) | Apache-2.0 | 2026-12-04 / 1.13.32 | Repo metadata | Python asset orchestration; its asset lineage idea is covered by content hashes and `t_avail`. | **Reject**; **adapt** the lineage idea (already in the schema). |
| [MLflow](https://github.com/mlflow/mlflow) | Apache-2.0 | 2026-12-04 / v3.18.0 | Repo metadata | Python tracking server and model registry with aliases. Undertow's `model_version`, `evaluation` and `promotion` tables cover run, metrics, artifact hash and alias ("champion") with append-only history. | **Reject**; **adapt** the concepts (run, params, metrics, artifact, alias). |
| [Ray](https://github.com/ray-project/ray) | Apache-2.0 | 2026-12-04 / ray-2.60.1 | Repo metadata | Distributed compute; E1 shows a day of core curves is about 70 CPU-seconds. | **Reject**. |
| [RD-Agent](https://github.com/microsoft/RD-Agent) | MIT | 2026-10-21 / v1.0.0 (2026-09-23); Python | Repo metadata; paper R43 in the registry | LLM agent that proposes factors and models and runs them on Qlib. | **Reject** as dependency; **adapt** the hypothesis → experiment → feedback loop, without letting the LLM write executable code or judge outcomes. |

### Statistics oracles for the optional Python sidecar (Phase 6)

| Tool | Licence | Maintenance | Fit | Decision |
|---|---|---|---|---|
| [statsmodels](https://github.com/statsmodels/statsmodels) | BSD-3-Clause | 2026-12-03 / v0.15.0 | Independent recomputation of bootstrap intervals, regressions, multiple-testing corrections. | **Adopt in the sidecar** (Phase 6), never on the decision path. |
| [scikit-learn](https://github.com/scikit-learn/scikit-learn) | BSD-3-Clause | 2026-12-04 / 1.9.1 | Independent AUC and rank metrics. | **Adopt in the sidecar** (Phase 6). |
| [statsforecast](https://github.com/Nixtla/statsforecast) | Apache-2.0 | 2026-11-23 / v2.1.1 | Forecasting baselines; not needed for the planned hypotheses. | **Reject**. |

### Already in the repo

| Tool | Licence | Note | Decision |
|---|---|---|---|
| [`@meteora-ag/dlmm`](https://github.com/MeteoraAg/dlmm-sdk) 1.9.14 | ISC on npm; the GitHub repository has no licence GitHub can detect | Decoders, constants and `swapQuote`. Worth asking Meteora to add a LICENSE file to the repository. | **Adopt** (existing dependency). |
| `@solana/web3.js`, `@solana/spl-token` | (existing) | Read-only use through the guarded proxy. | **Adopt** (existing); `Keypair` and send methods are banned in `agent/` by test. |
| `@anthropic-ai/sdk` | — | Only if LLM hypothesis drafting is switched on (Phase 5). A new package: ask first. | **Adopt later, on request**. |
