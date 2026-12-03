# Exit Quorum — feasibility gate

Run 2026-12-02T23:58:15.597Z · tolerance 0.0001 relative quote error · RPC requests 56 (retries 4).

| Pool | Side | Positions | LOs | Bins | Share recon. | Attributed | Quotes | Max rel. error | Unexplained | Gate |
|---|---|---|---|---|---|---|---|---|---|---|
| `FJs4LN9S…`  | sellX | 30 | 1 | 1499 | exact | 100.0000% | 25 | 8.16e-6 | 0 | PASS |
| `FJs4LN9S…`  | sellY | 30 | 1 | 1192 | exact | 100.0000% | 25 | 1.73e-6 | 0 | PASS |
| `Bxmqw98r…`  | sellX | 58 | 0 | 223 | exact | 100.0000% | 25 | 5.60e-8 | 0 | PASS |
| `Bxmqw98r…`  | sellY | 58 | 0 | 67 | exact | 100.0000% | 25 | 2.58e-7 | 0 | PASS |
| `HkPnLFyr…`  | sellX | 217 | 3 | 294 | exact | 100.0000% | 25 | 1.01e-9 | 0 | PASS |
| `HkPnLFyr…`  | sellY | 217 | 3 | 192 | exact | 100.0000% | 25 | 2.97e-9 | 0 | PASS |
| `D7DPzy1D…`  | sellX | 167 | 0 | 380 | exact | 100.0000% | 25 | 1.11e-9 | 0 | PASS |
| `D7DPzy1D…`  | sellY | 167 | 0 | 161 | exact | 100.0000% | 25 | 9.06e-9 | 0 | PASS |
| `3h9GhSUz…`  | sellX | 176 | 0 | 582 | exact | 100.0000% | 25 | 4.42e-7 | 0 | PASS |
| `3h9GhSUz…`  | sellY | 176 | 0 | 458 | exact | 99.9996% | 25 | 4.07e-6 | 0 | PASS |
| `zxTpi4Bt…`  | sellX | 474 | 7 | 1025 | exact | 100.0000% | 25 | 8.67e-11 | 0 | PASS |
| `zxTpi4Bt…`  | sellY | 474 | 7 | 1544 | exact | 100.0000% | 25 | 2.25e-10 | 0 | PASS |
| `8uwFMFCU…`  | sellX | 135 | 1 | 954 | exact | 100.0000% | 25 | 5.94e-10 | 0 | PASS |
| `8uwFMFCU…`  | sellY | 135 | 1 | 264 | exact | 100.0000% | 25 | 1.79e-8 | 0 | PASS |
| `AG1EhPjs…`  | sellX | 367 | 1 | 396 | exact | 100.0000% | 25 | 8.42e-11 | 0 | PASS |
| `AG1EhPjs…`  | sellY | 367 | 1 | 147 | exact | 100.0000% | 25 | 9.98e-9 | 0 | PASS |

Live = engine vs SDK `swapQuote` on the snapshot. worst-kN = both engine and SDK state with the exact worst N-controller coalition's unlocked liquidity removed (protocol pro-rata rounding).