# Undertow hypotheses and detectors (Phase 5)

Phase 5 of [UNDERTOW-ARCHITECTURE.md](../../docs/agent/UNDERTOW-ARCHITECTURE.md) §13: a hypothesis registry with pre-registration, templates drawn from the quant note, a rule checker, and the first anomaly detectors. Nothing here trades, signs, or calls the network. LLM drafting is off: only its interface exists.

- Lifecycle: spec §4.3. Trials per family: §8.2 (the deflated Sharpe ratio reads them).
- Estimands: [ESTIMANDS.md](../../docs/agent/ESTIMANDS.md). F1 (seller execution) is built and evaluated by `agent/evaluator`. The two F2 signal estimands are defined in §9.1–9.2, but nothing computes them yet.
- Tables: store migration 6, described in [agent/store/SCHEMA.md](../store/SCHEMA.md).

Paper only. A detector hit is a rule firing on one read. It is not a signal, a prediction, or evidence of profit.

## Files

| File | What it does |
|---|---|
| `types.ts` | The draft format (`undertow-hypothesis-draft/1`): statement, mechanism, population, rule, features (name, version, params, role, lag), estimand, outcome (window, units, direction, minimum effect), falsifier, decision latency budget, evidence. It also defines the draft hash and the content hash (the testable content only, with no prose and no evidence). |
| `estimands.ts` | The estimand ids a draft may name, each with its family, units and whether its evaluator is built. |
| `catalog.ts` | The feature catalog a draft is checked against, read from a store's `feature_registry` and `feature_contracts` (or from code definitions). |
| `checker.ts` | The rule checker (`rule-checker@1`). It lists every rule a draft breaks. |
| `templates.ts` | Five templates taken from QUANT-ANOMALIES.md. |
| `detectors.ts` | `PitReader` (point-in-time reads) and four detectors. |
| `pipeline.ts` | `detect` (all pools at one time), `scan` (every stored read), turning hits into drafts, and proposing templates. |
| `registry.ts` | Proposing, registering (writes the prereg document and its hash), the lifecycle transitions, `preregChecks`, and trials per family. |
| `leakage.ts` | The I2 leakage test of the detectors, run on VACUUM INTO copies. |
| `llm.ts` | The LLM drafting interface and its switch, which is off. |
| `cli.ts` | The commands listed under "Run" below. |
| `hypotheses.test.ts` | 25 tests. |

## Registry (store migration 6)

- **Append-only.** Drafts, registrations, events and anomalies refuse UPDATE and DELETE, and the audit chain digests them. A status is the latest event, never a column: proposed → rejected | registered → testing → rejected | supported → retired.
- **Every draft is kept**, passed or failed, with its checker version, its verdict and the issues the checker found.
- **Registration** writes a prereg document (`undertow-prereg/1`). The document holds:
  - the draft;
  - the draft and content hashes;
  - the checker verdict;
  - the catalog hash;
  - the estimand;
  - the design: first outcome window (default the next UTC midnight), at least 14 development days, and 7 holdout days by default.

  Its sha256 is the prereg hash. The store refuses a registration that:
  - is not written before `outcome_from` (by the store's own clock);
  - comes from a failed draft;
  - repeats a draft;
  - skips a trial number.
- **Checked by query.** `hypothesis_prereg_gaps` must be empty. `cli.ts check` also recomputes every prereg hash and checks that the audit link covering each registration is dated before its window.
- **Trials per family.** The `family_trials` view counts every registered hypothesis, whatever happened to it later.

## Rule checker

A draft fails with one issue per broken rule:
- unknown features, or unknown params;
- no falsifier (under 20 characters);
- no estimand, an unknown estimand, or one from another family;
- no outcome window, or a window that does not start after the decision;
- no units or no direction;
- a predictor that looks ahead (lag > 0);
- an outcome that is not after the decision;
- a lag-0 feature whose latency exceeds the decision budget (unavailable at decision time);
- a CoinGecko-derived input (I3: such values are purged within 24 h, so they cannot be tested later);
- no predictor;
- a features-based estimand without an outcome feature;
- a duplicate of a draft that already passed.

## Templates

All have a decision latency budget of 60 s.

| Template | Family, estimand | Source (QUANT-ANOMALIES.md) | Outcome |
|---|---|---|---|
| `depth-damage-persists@1` | F2, `F2.signal.event-contrast@1` | F5, anomaly 11 | log ratio of R_1 150–210 min later, negative |
| `crunch-clustering@1` | F2, `F2.signal.event-contrast@1` | anomaly 12 | P(crunch at the next read), positive |
| `depth-momentum@1` | F2, `F2.signal.rank-ic@1` | F7, anomaly 13 | rank IC of the depth change against the next price change, positive |
| `fee-decay@1` | F1, `F1.seller-execution.advantage-bps@1` | anomaly 7, fee-wait policy §7.1 | bps against the sell-now control within 90 min, positive |
| `quorum-persistence@1` | F2, `F2.signal.event-contrast@1` | anomaly 4, F6 | P(Q changes again at the next read), positive |

## Detectors

The detectors:
- are deterministic and use no LLM;
- read chain features only;
- read only through `PitReader`, which uses `Store.featuresAsOf` and throws when a time after the detection time is asked for or returned.

Each emits at most one hit per pool and read, at tier `unusual`. A significant tier needs a registered test and an evaluator verdict, so the detectors never assign one.

| Detector | Fires when | Constants | Proposes |
|---|---|---|---|
| `depth-crunch@1` | R_1 at 5 % fell by `fall` or more since the previous read, which is at most `maxGapMin` earlier, and no LP owner exited on that observation | fall 0.25, maxGapMin 90 | `depth-damage-persists@1` |
| `depth-move@1` | R_0 at 5 % moved by `move` or more either way since the previous read, at most `maxGapMin` earlier | move 0.25, maxGapMin 45 | `depth-momentum@1` |
| `fee-spike@1` | the active fee is at least `ratio` × the median of up to 12 earlier reads (needs at least 4, all within 360 min) | ratio 1.5 | `fee-decay@1` |
| `quorum-flip@1` | `chg.quorum_delta_rel` (sale of 0.25·R_0) is not 0 | minChange 1 | `quorum-persistence@1` |

- **Changing a threshold makes a new detector version.** The detector hash covers the constants, the reads and the rule's source.
- **`depth-move` was first tried at 0.10.** On the first soak store's copy, that fired on about a third of all reads. It was raised to 0.25 before anything was written.
- **A detector whose features a store lacks is skipped and reported, not run.** The soak stores were written by pinned older code that has no `chg.quorum_delta_rel` or `eq.quorum_rel`. On those stores, `quorum-flip@1` is skipped and the `quorum-persistence@1` draft fails the checker with `unknown-feature`.

**Leakage test (I2).** The test:
1. Makes two VACUUM INTO copies of the store, opened read-only. The source file is never written.
2. Detects at each stored read time T on the full copy, and again on a copy where every feature value available after T has been deleted.
3. Requires the two sets of hits to be identical.

## LLM drafting: off

`llm.ts` holds the interface, the budget counter (`llm-tokens`) and the switch. There is no API key. The daily cap is 0 (spec §9), and the Anthropic SDK needs the user's yes before it is added (spec §10).

Any future drafter has to work like this:
- Its drafts go through the same checker.
- Each draft is written with its model and token counts. The store already refuses an `llm` draft without them.
- The day's token total is checked against the cap before each call.
- It only proposes. It never registers.

## Run

Writes go to a store copy. `cli.ts` refuses to write to any file named `undertow-soak*.sqlite`.

```powershell
npx vitest run --config agent/vitest.config.ts agent/hypotheses
```

```powershell
npx tsx agent/hypotheses/cli.ts leakage --db "$env:TEMP\soak-copy.sqlite"
```

```powershell
npx tsx agent/hypotheses/cli.ts scan --write --db "$env:TEMP\work-copy.sqlite"
```

```powershell
npx tsx agent/hypotheses/cli.ts propose-templates --write --db "$env:TEMP\work-copy.sqlite"
```

```powershell
npx tsx agent/hypotheses/cli.ts register D-17c98cfe2d5408f0 --db "$env:TEMP\work-copy.sqlite"
```

```powershell
npx tsx agent/hypotheses/cli.ts check --db "$env:TEMP\work-copy.sqlite"
```

Other commands:
- `templates`: each template's verdict against the store's registry;
- `detect [--as-of]`: one detection time;
- `advance`: moves to `testing` every hypothesis whose window has opened;
- `status`.

The GUI (`agent/ui`) shows the results read-only:
- the Hypotheses view: lifecycle, trials per family, prereg check, drafts;
- the Anomalies view: the ladder and hits;
- the API routes `/api/hypotheses` and `/api/anomalies`.

## Results on soak-store copies (2026-12-05)

The first soak store (stopped; 200 reads of 25 pools):
- `scan` found 25 hits: depth-move 17 on 9 pools, depth-crunch 7 on 5 pools, fee-spike 1. quorum-flip was skipped because the feature is missing in the pinned code.
- Drafts from those hits:
  - depth-momentum, citing 17 hits: passed;
  - depth-damage-persists, citing 7 hits: passed;
  - fee-decay, citing 1 hit: passed.
- `propose-templates` added crunch-clustering (passed) and quorum-persistence (failed: unknown features).
- Registered: H-F2-001 (depth-damage-persists) and H-F1-001 (fee-decay), with first outcome window 2026-12-06 00:00 UTC and holdout from 2026-12-20.
- `check` ok, and `verify-audit` ok with nothing uncovered.
- Leakage: 200 read times, 25 hits, 0 mismatches.

The second soak store (live, so a copy was taken):
- Leakage: 50 read times, 2 hits, 0 mismatches.
- A dry-run scan found depth-crunch 1 and depth-move 1.

No hypothesis has an outcome yet. These are pipeline checks, not findings.
