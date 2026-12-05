# Undertow checks

Read-only checks that feature code must agree with. They don't touch the network, `.env` or `data/collector/`.

| Check | What it does | Run |
|---|---|---|
| `golden-features.ts` | For the 4 example certificates and the 9 committed baselines, computes state values and R_0..R_10 at ε = 2/5/10 % with the same rules as `agent/observe` features. It checks the engine curve against the independent verifier (1e-9 for k ≤ 10, 1e-8 beyond), against brute force for k = 1, 2 (1e-9), and against each certificate's market, worstDepth and Q. Writes `golden/features-golden.json`; exits 1 on any failure. | `npx tsx agent/checks/golden-features.ts` |

Last run (2026-12-04): 14 snapshots, no failures.
- Engine vs independent: worst 2.6e-13 for k ≤ 10, worst 2.7e-9 beyond k = 10.
- Brute force: 75 cases, worst 1.4e-14.
- Certificates: market and curve match exactly; Q is 8, 1, 1 and 4.

Feature values are stored rounded to 8 significant digits, so a feature test compares stored values against these golden values at 5e-8 relative.

The two LP solvers differ by up to about 3e-9 deep in the floor region (k ≥ 25). That is why the curve beyond k = 10 has a looser bound. Features use k ≤ 10 only.

The output has no timestamp, so it is byte-identical across runs.
