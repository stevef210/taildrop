# Undertow research registry

Every paper cited by [UNDERTOW-ARCHITECTURE.md](UNDERTOW-ARCHITECTURE.md), with what Undertow takes from it. Written 2026-12-04.

**How each entry was checked.** On 2026-12-04 every arXiv entry was fetched from the arXiv API (`export.arxiv.org/api/query?id_list=…`), which returned its title, first-version date, and the DOI and journal reference where arXiv has them. Every DOI-only entry was fetched from the Crossref API (`api.crossref.org/works/<doi>`), which returned its title, date, authors and venue. The titles and dates below are those responses. "Opened" here means that record was retrieved; for a few entries the full text was not read, and the "Use" column says only what the record and the well-known content of the paper support. Nothing below is a benchmark result quoted from a paper; Undertow's own numbers come from its experiments.

Entries the session thought of but did **not** verify are listed at the end and are not cited.

## 1. Online and continual learning

| ID | Paper | Date | Link | Use in Undertow |
|---|---|---|---|---|
| R1 | Hazan, *Introduction to Online Convex Optimization* | arXiv 2019-09-07 | [arXiv:1909.05207](https://arxiv.org/abs/1909.05207) | Regret framing for any online update (detector thresholds, allocator); a reminder that online learners need a stated comparator. |
| R2 | Kirkpatrick et al., *Overcoming catastrophic forgetting in neural networks* | arXiv 2016-12-02 | [arXiv:1612.00796](https://arxiv.org/abs/1612.00796), doi:[10.1073/pnas.1611835114](https://doi.org/10.1073/pnas.1611835114) | Why Undertow does not fine-tune one model in place: versioned models with champion/challenger replace continual updates. |
| R3 | Lopez-Paz & Ranzato, *Gradient Episodic Memory for Continual Learning* | arXiv 2017-06-26 | [arXiv:1706.08840](https://arxiv.org/abs/1706.08840) | Same point; also the idea of evaluating on all past regimes, which Undertow does by keeping every evaluation's row set. |

## 2. Concept drift

| ID | Paper | Date | Link | Use |
|---|---|---|---|---|
| R4 | Gama, Žliobaitė, Bifet, Pechenizkiy & Bouchachia, *A survey on concept drift adaptation*, ACM Computing Surveys | 2014-04 | doi:[10.1145/2523813](https://doi.org/10.1145/2523813) | Taxonomy (sudden, gradual, recurring drift) used to label drift alarms. |
| R5 | Bifet & Gavaldà, *Learning from Time-Changing Data with Adaptive Windowing*, SIAM SDM 2007 | 2007-04-26 | doi:[10.1137/1.9781611972771.42](https://doi.org/10.1137/1.9781611972771.42) | ADWIN, the drift detector of §8.3 / Phase 7. |
| R6 | Lu, Liu, Dong, Gu, Gama & Zhang, *Learning under Concept Drift: A Review*, IEEE TKDE 31(12) | arXiv 2020-04-13 (journal 2018) | [arXiv:2004.05785](https://arxiv.org/abs/2004.05785), doi:[10.1109/TKDE.2018.2876857](https://doi.org/10.1109/TKDE.2018.2876857) | Drift detection vs adaptation; supports "detect, then re-evaluate through the gate" rather than silent adaptation. |
| R7 | Gibbs & Candès, *Adaptive Conformal Inference Under Distribution Shift* | arXiv 2021-06-01 | [arXiv:2106.00170](https://arxiv.org/abs/2106.00170) | Prediction intervals that stay calibrated under shift; for signal outputs in Phase 7. |

## 3. Contextual bandits and Thompson sampling

| ID | Paper | Date | Link | Use |
|---|---|---|---|---|
| R8 | Li, Chu, Langford & Schapire, *A Contextual-Bandit Approach to Personalized News Article Recommendation*, WWW 2010 | arXiv 2010-02-28 | [arXiv:1003.0146](https://arxiv.org/abs/1003.0146), doi:[10.1145/1772690.1772758](https://doi.org/10.1145/1772690.1772758) | LinUCB as a baseline for the research allocator. |
| R9 | Agrawal & Goyal, *Thompson Sampling for Contextual Bandits with Linear Payoffs* | arXiv 2012-09-15 | [arXiv:1209.3352](https://arxiv.org/abs/1209.3352) | The allocator's algorithm (§3). |
| R10 | Russo, Van Roy, Kazerouni, Osband & Wen, *A Tutorial on Thompson Sampling*, Foundations and Trends in ML 11(1) | arXiv 2017-07-07 | [arXiv:1707.02038](https://arxiv.org/abs/1707.02038) | Practical choices (priors, non-stationarity) for the allocator. |

## 4. Offline RL and counterfactual evaluation

| ID | Paper | Date | Link | Use |
|---|---|---|---|---|
| R11 | Levine, Kumar, Tucker & Fu, *Offline Reinforcement Learning: Tutorial, Review, and Perspectives on Open Problems* | arXiv 2020-05-04 | [arXiv:2005.01643](https://arxiv.org/abs/2005.01643) | Why offline RL is a Phase 9 study only: distribution shift on small logged data. |
| R12 | Kumar, Zhou, Tucker & Levine, *Conservative Q-Learning for Offline Reinforcement Learning* | arXiv 2020-06-08 | [arXiv:2006.04779](https://arxiv.org/abs/2006.04779) | The candidate method if the Phase 9 study runs. |
| R13 | Li, Chu, Langford & Wang, *Unbiased Offline Evaluation of Contextual-bandit-based News Article Recommendation Algorithms*, WSDM 2011 | arXiv 2010-03-31 | [arXiv:1003.5956](https://arxiv.org/abs/1003.5956), doi:[10.1145/1935826.1935878](https://doi.org/10.1145/1935826.1935878) | Replay evaluation; requires logged randomization, hence §7.4. |
| R14 | Dudík, Langford & Li, *Doubly Robust Policy Evaluation and Learning* | arXiv 2011-03-23 | [arXiv:1103.4601](https://arxiv.org/abs/1103.4601) | The doubly robust estimator of Phase 8. |
| R15 | Swaminathan & Joachims, *Counterfactual Risk Minimization: Learning from Logged Bandit Feedback* | arXiv 2015-02-09 | [arXiv:1502.02362](https://arxiv.org/abs/1502.02362) | Variance-aware off-policy learning; a reason to keep a propensity floor. |
| R16 | Bottou et al., *Counterfactual Reasoning and Learning Systems* | arXiv 2012-09-11 | [arXiv:1209.2355](https://arxiv.org/abs/1209.2355) | Design pattern: log the randomization, then answer "what if" questions from the log. |
| R17 | Thomas, Theocharous & Ghavamzadeh, *High-Confidence Off-Policy Evaluation*, AAAI 2015 | 2015-02-21 | doi:[10.1609/aaai.v29i1.9541](https://doi.org/10.1609/aaai.v29i1.9541) | Lower confidence bounds before any policy replaces another (Phase 8). |

## 5. Sequential testing for champion/challenger

| ID | Paper | Date | Link | Use |
|---|---|---|---|---|
| R18 | Johari, Pekelis & Walsh, *Always Valid Inference: Bringing Sequential Analysis to A/B Testing* | arXiv 2015-12-15 | [arXiv:1512.04922](https://arxiv.org/abs/1512.04922) | Why daily looks at a shadow test need always-valid inference. |
| R19 | Howard, Ramdas, McAuliffe & Sekhon, *Time-uniform, nonparametric, nonasymptotic confidence sequences*, Ann. Statist. 49(2) | arXiv 2018-10-18 (journal 2021) | [arXiv:1810.08240](https://arxiv.org/abs/1810.08240), doi:[10.1214/20-AOS1991](https://doi.org/10.1214/20-AOS1991) | The confidence sequences of §8.3 (shadow and rollback). |

## 6. Bayesian experimental design

| ID | Paper | Date | Link | Use |
|---|---|---|---|---|
| R20 | Chaloner & Verdinelli, *Bayesian Experimental Design: A Review*, Statistical Science | 1995-08-01 | doi:[10.1214/ss/1177009939](https://doi.org/10.1214/ss/1177009939) | Choosing which pools and sizes to observe to learn most about a registered hypothesis. |
| R21 | Rainforth, Foster, Ivanova & Bickford Smith, *Modern Bayesian Experimental Design* | arXiv 2023-02-28 | [arXiv:2302.14545](https://arxiv.org/abs/2302.14545) | Expected information gain as a later objective for the allocator (Phase 8–9). |

## 7. Quality-diversity and symbolic regression

| ID | Paper | Date | Link | Use |
|---|---|---|---|---|
| R22 | Mouret & Clune, *Illuminating search spaces by mapping elites* | arXiv 2015-04-20 | [arXiv:1504.04909](https://arxiv.org/abs/1504.04909) | MAP-Elites as a Phase 9 generator of diverse strategy variants, each counted as a trial. |
| R23 | Pugh, Soros & Stanley, *Quality Diversity: A New Frontier for Evolutionary Computation*, Frontiers in Robotics and AI | 2016-07-12 | doi:[10.3389/frobt.2016.00040](https://doi.org/10.3389/frobt.2016.00040) | Same. |
| R24 | Cranmer, *Interpretable Machine Learning for Science with PySR and SymbolicRegression.jl* | arXiv 2023-05-02 | [arXiv:2305.01582](https://arxiv.org/abs/2305.01582) | Symbolic regression as a hypothesis generator (Phase 9, Python sidecar). |
| R25 | Udrescu & Tegmark, *AI Feynman: a Physics-Inspired Method for Symbolic Regression*, Science Advances 6 | arXiv 2019-05-27 | [arXiv:1905.11481](https://arxiv.org/abs/1905.11481) | Background for the same. |
| R26 | La Cava et al., *Contemporary Symbolic Regression Methods and their Relative Performance* | arXiv 2021-07-29 | [arXiv:2107.14351](https://arxiv.org/abs/2107.14351) | Caution: symbolic regression finds many fitting formulas; each is a trial. |

## 8. Execution, market impact and AMMs

| ID | Paper | Date | Link | Use |
|---|---|---|---|---|
| R27 | Almgren & Chriss, *Optimal execution of portfolio transactions*, Journal of Risk | 2001-01 | doi:[10.21314/JOR.2001.041](https://doi.org/10.21314/JOR.2001.041) | The seller-task framing of §7.1 (sell now vs split over time, impact vs timing risk). In a DLMM the impact is read off the bins instead of a parametric model. |
| R28 | Kyle, *Continuous Auctions and Insider Trading*, Econometrica | 1985-11 | doi:[10.2307/1913210](https://doi.org/10.2307/1913210) | Background on price impact; Undertow does not assume a Kyle lambda. |
| R29 | Gatheral, *No-dynamic-arbitrage and market impact*, Quantitative Finance | 2010-08 | doi:[10.1080/14697680903373692](https://doi.org/10.1080/14697680903373692) | Constraint on any impact-decay model the simulator might add for splitting. |
| R30 | Bouchaud, Farmer & Lillo, *How markets slowly digest changes in supply and demand* | arXiv 2008-09-04 | [arXiv:0809.0822](https://arxiv.org/abs/0809.0822) | Impact decay and order-flow persistence: why `cf-delay` is a separate branch. |
| R31 | Milionis, Moallemi, Roughgarden & Zhang, *Automated Market Making and Loss-Versus-Rebalancing* | arXiv 2022-08-11 | [arXiv:2208.06046](https://arxiv.org/abs/2208.06046) | For any paper-LP strategy (after the fee-accumulator decoder exists): LP P&L must be measured against rebalancing, not against holding. |
| R32 | Angeris & Chitra, *Improved Price Oracles: Constant Function Market Makers* | arXiv 2020-03-22 | [arXiv:2003.10001](https://arxiv.org/abs/2003.10001), doi:[10.1145/3419614.3423251](https://doi.org/10.1145/3419614.3423251) | Why the pool's own spot is a usable mark for paper positions between observations. |
| R33 | Heimbach, Schertenleib & Wattenhofer, *Risks and Returns of Uniswap V3 Liquidity Providers* | arXiv 2022-05-18 | [arXiv:2205.08904](https://arxiv.org/abs/2205.08904), doi:[10.1145/3558535.3559772](https://doi.org/10.1145/3558535.3559772) | Concentrated-liquidity LP behaviour; context for LP-churn features. |
| R34 | Bertsimas & Sim, *The Price of Robustness*, Operations Research | 2004-02 | doi:[10.1287/opre.1030.0065](https://doi.org/10.1287/opre.1030.0065) | Already the basis of `src/engine/envelope.ts`; Undertow's `cf-worst-k` branch is the same budgeted-adversary idea. |

## 9. Distributionally robust optimization

| ID | Paper | Date | Link | Use |
|---|---|---|---|---|
| R35 | Mohajerin Esfahani & Kuhn, *Data-driven distributionally robust optimization using the Wasserstein metric*, Mathematical Programming | arXiv 2015-05-19 (journal 2018-09) | [arXiv:1505.05116](https://arxiv.org/abs/1505.05116), doi:[10.1007/s10107-017-1172-1](https://doi.org/10.1007/s10107-017-1172-1) | Phase 9: sizing a paper position against a Wasserstein ball around the empirical outcome distribution instead of its point estimate. |

## 10. Backtest overfitting and multiple testing

| ID | Paper | Date | Link | Use |
|---|---|---|---|---|
| R36 | Bailey & López de Prado, *The Deflated Sharpe Ratio: Correcting for Selection Bias, Backtest Overfitting and Non-Normality*, J. Portfolio Management 40(5) | 2014-09-30 | doi:[10.3905/jpm.2014.40.5.094](https://doi.org/10.3905/jpm.2014.40.5.094) | DSR gate (§8.2); implemented in `agent/experiments/overfit-null.ts` (E3). |
| R37 | Bailey, Borwein, López de Prado & Zhu, *The probability of backtest overfitting*, J. Computational Finance | 2016-09 | doi:[10.21314/JCF.2016.322](https://doi.org/10.21314/JCF.2016.322) | PBO by CSCV (§8.2); implemented in E3. |
| R38 | Harvey, Liu & Zhu, *…and the Cross-Section of Expected Returns*, Review of Financial Studies | 2016-01 | doi:[10.1093/rfs/hhv059](https://doi.org/10.1093/rfs/hhv059) | Raising significance thresholds when many factors are tried; supports counting every trial. |
| R39 | White, *A Reality Check for Data Snooping*, Econometrica | 2000-09 | doi:[10.1111/1468-0262.00152](https://doi.org/10.1111/1468-0262.00152) | Testing the best of many strategies against a benchmark. |
| R40 | Hansen, *A Test for Superior Predictive Ability*, J. Business & Economic Statistics | 2005-10 | doi:[10.1198/073500105000000063](https://doi.org/10.1198/073500105000000063) | The SPA refinement of R39; candidate Phase 6 addition. |
| R41 | Romano & Wolf, *Stepwise Multiple Testing as Formalized Data Snooping*, Econometrica | 2005-07 | doi:[10.1111/j.1468-0262.2005.00615.x](https://doi.org/10.1111/j.1468-0262.2005.00615.x) | Which of several strategies beat the benchmark, with family-wise control. |
| R42 | Benjamini & Hochberg, *Controlling the False Discovery Rate*, JRSS B | 1995-01-01 | doi:[10.1111/j.2517-6161.1995.tb02031.x](https://doi.org/10.1111/j.2517-6161.1995.tb02031.x) | FDR control across hypotheses each month (§8.1). |

## 11. LLM agents for quantitative research

| ID | Paper | Date | Link | Use |
|---|---|---|---|---|
| R43 | Li et al., *R&D-Agent-Quant: A Multi-Agent Framework for Data-Centric Factors and Model Joint Optimization* | arXiv 2025-05-21 | [arXiv:2505.15155](https://arxiv.org/abs/2505.15155) | The nearest published design: an LLM loop that proposes factors and models and gets feedback from backtests. Undertow takes the hypothesis → experiment → feedback loop and rejects letting the LLM write executable strategy code or judge results. |

## 12. Tools cited as papers

| ID | Paper | Date | Link | Use |
|---|---|---|---|---|
| R44 | Akiba, Sano, Yanase, Ohta & Koyama, *Optuna: A Next-generation Hyperparameter Optimization Framework*, KDD 2019 | 2019-07-25 | doi:[10.1145/3292500.3330701](https://doi.org/10.1145/3292500.3330701) | Referenced in TOOLS-MATRIX (rejected for now: every trial would have to enter the DSR count). |

## 13. Non-paper sources used

| Source | Read | What it supports |
|---|---|---|
| CoinGecko API Terms of Service, "Latest Version: 5 Sept 2025", coingecko.com/en/api_terms | 2026-12-04 (fetched by a helper; clauses 4.1.6, 6.1, 6.1.1–6.1.4, 6.2, 10.4–10.5 summarized) | §1.4 and invariant I3: CoinGecko data is ephemeral and purgeable. |
| Meteora DLMM SDK `@meteora-ag/dlmm` 1.9.14 (npm licence ISC), `node_modules/@meteora-ag/dlmm/dist/index.js` | 2026-12-04 | `POSITION_MIN_SIZE = 8112`, `POSITION_BIN_DATA_SIZE = 112`; IDL fields `fee_amount_x_per_token_stored`, `fee_infos`, `last_updated_at`. |
| Sibling note `rpc-limits.md` (2026-12-02, measured against the public endpoint) | 2026-12-04 | gPA limits, calls and bytes per pool, Helius Free credits. |
| Repo: `docs/COINGECKO.md`, `docs/RESEARCH-GATES.md`, `docs/T1-AMENDMENT.md`, `docs/AUDIT.md` TD-09, `docs/DEFERRED.md`, `reports/GATE_LATEST.md`, `reports/panel-study.md`, `reports/change-study.md` | 2026-12-04 | Audit (§1). |
| Claude API model table in the claude-api skill, cached 2026-11-03 | 2026-12-04 | LLM prices in §11. Not fetched live. |

## 14. Considered but not verified, so not cited

- Chapelle & Li, "An Empirical Evaluation of Thompson Sampling" (NeurIPS 2011): no DOI or arXiv record was retrieved.
- López de Prado, *Advances in Financial Machine Learning* (book, purged and combinatorial cross-validation): the book was not opened. §8.1 describes purging and embargo directly instead of citing it.
- Sculley et al., "Hidden Technical Debt in Machine Learning Systems" (NeurIPS 2015): not retrieved.
- One DOI guessed during the search (`10.1007/s10994-009-5162-2`) resolved to an unrelated paper and was dropped.
