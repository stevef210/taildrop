# Undertow checks

Read-only checks that feature code must agree with. They don't touch the network, `.env` or `data/collector/`.

| Check | What it does | Run |
|---|---|---|
| `golden-features.ts` | For the 4 example certificates and the 10 committed baselines (9 pools), computes state values and R_0..R_10 at ε = 2/5/10 % with the same rules as `agent/observe` features. It checks the engine curve against the independent verifier (1e-9 for k ≤ 10, 1e-8 beyond), against brute force for k = 1, 2 (1e-9), and against each certificate's market, worstDepth and Q. Writes `golden/features-golden.json`; exits 1 on any failure. | `npx tsx agent/checks/golden-features.ts` |
| `golden-worst-k.ts` | Golden values for the `cf-worst-k` branch. **Depth:** removing a worst k-coalition (both dualCurve's and the envelope's witness) leaves exactly R_k, recomputed with the independent verifier. **Proceeds:** for sales of 5 %, 25 % and 50 % of sellable capacity, the envelope's worst proceeds V_k(q) equals the independent fill on the market without its witness coalition; brute force over every coalition of 1 and 2 LPs gives the same minimum. Writes `golden/worst-k-golden.json`. `agent/sim`'s continuous-model bound for `exitUnderWithdrawals` should equal these V_k. | `npx tsx agent/checks/golden-worst-k.ts` |

`golden-features.ts`, last run (2026-12-04): 14 snapshots, no failures.
- Engine vs independent: worst 2.6e-13 for k ≤ 10, worst 2.7e-9 beyond k = 10.
- Brute force: 75 cases, worst 1.4e-14.
- Certificates: market and curve match exactly; Q is 8, 1, 1 and 4.

`golden-worst-k.ts`, last run (2026-12-04): 369 depth checks per witness source, 411 proceeds checks, 78 brute-force checks, no failures. The worst difference is 1.6e-14. 242 of the 411 V_k values are fillable; the others are sales the pool can't fill after k withdrawals, and both methods agree on which.

`snapshots.ts` holds the shared snapshot list and the feature rules.

Feature values are stored rounded to 8 significant digits, so a feature test compares stored values against these golden values at 5e-8 relative.

The two LP solvers differ by up to about 3e-9 deep in the floor region (k ≥ 25). That is why the curve beyond k = 10 has a looser bound. Features use k ≤ 10 only.

The output has no timestamp, so it is byte-identical across runs.
