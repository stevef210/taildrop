Audit design: 5000 zero-edge datasets, 100 observations × 24 outcomes, intra-observation correlation 0.95, nominal α = 0.05. Rates ± one Monte Carlo standard error.

| Test | Observed false-positive rate |
|---|---|
| Naive: every outcome independent (t-test on 2400) | 69.08 % (± 0.65) |
| Evaluator: per-observation means, fixed-n t-test | 5.54 % (± 0.32) |
| Evaluator: per-observation cluster bootstrap (500 datasets) | 5.20 % (± 0.99) |
| Per-observation fixed-n t-test, looked at after every observation from 20 | 23.92 % (± 0.60) |
| Evaluator go/no-go: confidence sequence, looked at after every observation from 20 | 2.84 % (± 0.23) |

Whole evaluator on ledger-shaped synthetic data (policy split-3@1, α = 0.05 per policy, 400 datasets per row; a rejection is a non-null result of either sign).

Day = the primary unit (all pools on one UTC day). Rows with a planted edge report power; the others, false positives.

| Scenario | Day units | Naive per task | CS, observation units | CS, token-group-day units | Day fixed-n t (one look) | Day cluster bootstrap (one look) | Day fixed-n t, daily looks | **Go/no-go: day CS, daily looks** |
|---|---|---|---|---|---|---|---|---|
| null | 30 | 39.00 % (± 2.44) | 62.50 % (± 2.42) | 0.75 % (± 0.43) | 6.00 % (± 1.19) | 7.75 % (± 1.34) | 10.50 % (± 1.53) | **1.75 % (± 0.66)** |
| null, no persistent pool effects | 30 | 45.25 % (± 2.49) | 70.50 % (± 2.28) | 2.25 % (± 0.74) | 6.00 % (± 1.19) | 8.50 % (± 1.39) | 10.50 % (± 1.53) | **2.25 % (± 0.74)** |
| null, fat tails (t3 noise) | 30 | 39.75 % (± 2.45) | 58.50 % (± 2.46) | 0.50 % (± 0.35) | 5.50 % (± 1.14) | 7.00 % (± 1.28) | 11.75 % (± 1.61) | **1.25 % (± 0.56)** |
| null, market-wide daily shock (sd 10 bps) | 30 | 72.00 % (± 2.24) | 99.75 % (± 0.25) | 52.00 % (± 2.50) | 4.00 % (± 0.98) | 7.00 % (± 1.28) | 9.50 % (± 1.47) | **1.00 % (± 0.50)** |
| null, 60 days (more daily looks) | 60 | 42.75 % (± 2.47) | 65.50 % (± 2.38) | 2.00 % (± 0.70) | 5.50 % (± 1.14) | 7.75 % (± 1.34) | 20.50 % (± 2.02) | **3.25 % (± 0.89)** |
| planted edge 3 bps | 30 | 99.75 % (± 0.25) | 99.75 % (± 0.25) | 46.25 % (± 2.49) | 91.25 % (± 1.41) | 93.25 % (± 1.25) | 95.00 % (± 1.09) | **73.25 % (± 2.21)** |
| planted edge 6 bps | 30 | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 99.75 % (± 0.25) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | **100.00 % (± 0.00)** |
| planted edge 10 bps | 30 | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | **100.00 % (± 0.00)** |
| planted edge 6 bps, 60 days | 60 | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | **100.00 % (± 0.00)** |
