# Undertow feasibility experiments (Phase 0)

Small, read-only checks behind the numbers in [docs/agent/UNDERTOW-ARCHITECTURE.md](../../docs/agent/UNDERTOW-ARCHITECTURE.md) §2. None of them touches the network, `.env` or `data/collector/`. Outputs are in `results/`.

| Experiment | Question | Run |
|---|---|---|
| E1 `snapshot-cost.ts` | What does one full pool observation cost to store and compute, and how much changes between consecutive snapshots? Reads `baselines/` and `data/history/` (chain state only). | `npx tsx agent/experiments/snapshot-cost.ts --json agent/experiments/results/snapshot-cost.json` |
| E2 `schema-smoke.ts` | Can `node:sqlite` hold one full-scale day of the reference schema (`docs/agent/undertow-schema.sql`), and do its append-only triggers and audit hash chain hold? Synthetic rows; the database is written to the OS temp folder (or the path given) and deleted afterwards. | `npx tsx agent/experiments/schema-smoke.ts [dbPath] --json agent/experiments/results/schema-smoke.json` |
| E3 `overfit-null.ts` | Do the Deflated Sharpe Ratio and PBO gates reject luck, and how many independent outcomes do they need? Synthetic, seeded; takes about 45 s. | `npx tsx agent/experiments/overfit-null.ts --json agent/experiments/results/overfit-null.json` |

E1 depends on which snapshots are present: `data/` is gitignored, so a fresh clone has only the 9 committed baselines. E1 and E2 timings depend on the machine; E3 is deterministic.

These files are not part of the shipped app and are outside the root `tsconfig.json` include. Type-check them with a temporary config that extends the root one and includes `agent/experiments`.
