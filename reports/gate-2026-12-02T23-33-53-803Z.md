# Exit Quorum — feasibility gate

Run 2026-12-02T23:33:53.803Z · tolerance 0.0001 relative quote error · RPC requests 46 (retries 10).

| Pool | Side | Positions | LOs | Bins | Share recon. | Attributed | Quotes | Max rel. error | Unexplained | Gate |
|---|---|---|---|---|---|---|---|---|---|---|
| `FJs4LN9S…`  | sellX | 30 | 2 | 1502 | exact | 100.0000% | 25 | 8.06e-6 | 0 | PASS |
| `FJs4LN9S…`  | sellY | 30 | 2 | 1189 | exact | 100.0000% | 25 | 1.93e-6 | 0 | PASS |
| `Bxmqw98r…`  | sellX | 57 | 0 | 223 | exact | 100.0000% | 25 | 4.98e-8 | 0 | PASS |
| `Bxmqw98r…`  | sellY | 57 | 0 | 66 | exact | 100.0000% | 25 | 2.07e-7 | 0 | PASS |
| `HkPnLFyr…`  | sellX | 220 | 3 | 293 | exact | 100.0000% | 25 | 1.75e-9 | 0 | PASS |
| `HkPnLFyr…`  | sellY | 220 | 3 | 193 | exact | 100.0000% | 25 | 3.66e-9 | 0 | PASS |
| `D7DPzy1D…`  | sellX | 154 | 0 | 405 | exact | 100.0000% | 25 | 8.44e-10 | 0 | PASS |
| `D7DPzy1D…`  | sellY | 154 | 0 | 136 | exact | 100.0000% | 25 | 1.32e-8 | 0 | PASS |
| `3h9GhSUz…`  | sellX | 177 | 0 | 580 | exact | 100.0000% | 25 | 6.58e-7 | 0 | PASS |
| `3h9GhSUz…`  | sellY | 177 | 0 | 460 | exact | 99.9996% | 25 | 3.98e-6 | 0 | PASS |
| `zxTpi4Bt…`  | sellX | 473 | 7 | 1022 | exact | 100.0000% | 25 | 6.45e-11 | 0 | PASS |
| `zxTpi4Bt…`  | sellY | 473 | 7 | 1547 | exact | 100.0000% | 25 | 2.16e-10 | 0 | PASS |

Live = engine vs SDK `swapQuote` on the snapshot. worst-kN = both engine and SDK state with the exact worst N-controller coalition's unlocked liquidity removed (protocol pro-rata rounding).