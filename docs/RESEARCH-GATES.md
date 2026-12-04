# Research gates for the collector studies (2026-12-04)

**Status:** these definitions were written and committed **before any T1 outcome was computed or viewed** under them. While the gates were being built, the evaluator ran on synthetic panels only (`tests/collector-synth.ts`, `tests/collector-eval.test.ts`, `tests/collector-dataset.test.ts`). The commit that adds this file is their timestamp; `git log -- docs/RESEARCH-GATES.md` shows it. Any later change to a threshold, flag list or tier rule gets a dated entry under "Changes" below, with its reason, and is made before the results it affects are looked at.

This file adds to the T1 pre-registration (`scripts/collector-eval.ts`) and Amendment 1 (`docs/T1-AMENDMENT.md`). It does not change their features, model, split, outcomes or acceptance rule. It changes **which rows** enter the primary analysis and **at what time** each row counts as known.

Why: the Dec 4 outside audit found that (1) the loader timed every row by `ts`, which the collector stamps *before* the chain read (pool rows) or *before* the holder, security and exchange requests (token rows), so a feature could count as known before it was; and (2) the analysis used every captured row (`isOkRow = !r.error && Array.isArray(r.eps)`), ignoring the quality and provenance flags the collector records.

Code: `scripts/lib/collector-dataset.ts` (`rowTimes`, `tokenTimes`, `classifyRow`, `tierRows`, `analysisSets`); `scripts/collector-eval.ts` (origins, joins, tiered reports). Tests: `tests/collector-dataset.test.ts`, `tests/collector-eval.test.ts`.

## G-T: three times per row

| Time | Pool row | Token row |
|---|---|---|
| **tObs**, economic observation | `captureStartedAt` (= `ts`): when the chain read started. The row's CoinGecko block was read once per cycle *before* that (`cgFetchedAt` on rows from 2026-12-04 on). | `ts` |
| **tRetrieved**, retrieval completion | `captureCompletedAt`; on legacy rows `ts + ms` (the collector has set `ms = now − ts` just before writing every row since its first version) | `captureCompletedAt` (rows from 2026-12-04 on) |
| **tAvail**, prediction availability | `captureCompletedAt` | `captureCompletedAt` |

Rules:

1. A T1 sample's **prediction origin** is its pool row's `tAvail`. The one-sample-per-pool-per-hour grid is laid out on origins.
2. **As-of joins use availability.** A token row joins only if its `tAvail` ≤ origin (and its `tObs` is no more than 12 h before the origin, as A3). Hourly candles must have closed by the origin (as A4).
3. **Outcomes** are read at later rows' `tObs`, strictly after the origin; the window is (origin, origin + H]. Gap and end-of-window censoring (A5) are measured from the origin.
4. **No feature with availability after the origin.** Tested on synthetic panels: for every candidate, the joined token row's `tAvail` ≤ origin.

**Legacy rows** (no `captureCompletedAt`) get a conservative availability, *and* are excluded from the primary analysis by tier (G2):

| Row | Legacy availability |
|---|---|
| pool row with `ms` | `ts + ms + 60 s` (the margin covers the file append and clock rounding) |
| pool row without `ms` | `ts + 30 min` (one cadence) |
| token row | `ts + 30 min` (its three requests ran after `ts`; their completion was not recorded) |

The field `t` stays `Date.parse(ts)` (= tObs) for the descriptive studies, which only order and space rows.

## G1–G7: tiers

Every pool row, after deduplication (one per pool × cycle, Amendment 1, A1), gets exactly one tier. The checks read only the row's own capture metadata and curve shape, never an outcome.

| Gate | Check | Fails → tier |
|---|---|---|
| G1 captured | no `error`, `eps` is an array | **capture-error** |
| G2 schema | `schema ≥ 4` (provenance and quality flags exist) | **legacy** |
| G3 provenance and timing | `solverCommit` present and not `"unknown"`; `modelVersion`, `collectorRunId`, `panelId` present; `qualityFlags` is an array; `captureCompletedAt` parses and is not before `captureStartedAt` | **rejected** |
| G4 frozen panel | `panelId` equals the reference panel: the `panelId` of the earliest schema ≥ 4 row | **rejected** |
| G5 blocking flags | none of `capture-error`, `share-mismatch` (position shares do not reconcile with the bins: the attribution is wrong), `missing-usd-price` (USD quantities undefined); no flag outside the documented list | **rejected** |
| G6 depth curves | at least one ε entry; every `Rk` finite, ≥ 0 and non-increasing in k (relative tolerance 1e-5, the collector rounds to 6 significant digits) | **rejected** |
| G7 approximations | none of `attribution-below-99pct` (partially attributed), `traversal-violation` (best-first fill ≠ program fill), `transfer-fee-cap-binds`, `slot-spread-over-150` (accounts read > 150 slots apart); `solverDirty === false` | **sensitivity-only** |
| — | all of the above pass | **research-valid** |

Cumulative counts are reported as well: **all attempts** (every row after deduplication, errors included) and **captured** (passes G1).

## Analysis sets

| Set | Rows | Use |
|---|---|---|
| **Primary** | research-valid | T1 primary analysis and its acceptance rule. Features *and* outcome observations come from this set only: a rejected or approximate row is not read as an outcome either (it counts as unobserved, so A5's gap censoring applies). |
| Sensitivity | research-valid + sensitivity-only | Reported separately, labelled secondary, no acceptance rule. |
| Legacy-inclusive | research-valid + sensitivity-only + legacy | Reported separately, labelled secondary, no acceptance rule; comparable with the pre-gate evaluator. |
| — | rejected, capture-error | Counted (with reasons), never analysed. |

T2 (quorum stability, descriptive) is reported on the primary set and, separately, on every captured row.

## What this does not do

- It does not run the T1 evaluation. The gates were wired and tested on synthetic data; the first real T1 run under them is a separate step.
- It does not change the collector's row format except by adding fields (`cgFetchedAt`, `eps[].capacityK`, `eps[].soloK` on pool rows; `captureStartedAt`, `captureCompletedAt` on token rows). The running collector picks them up only after a restart; rows written before that are read exactly as before.

## Changes

None yet.
