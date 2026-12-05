# Independence check: are the LP wallets separate parties?

Generated 2026-12-05T18:47:22.152Z by `npx tsx scripts/independence-study.ts` on the recorded demo pools (examples/*). Q counts owner addresses; one operator who splits liquidity across wallets inflates it. This looks for on-chain links between a pool's LP wallets and recomputes Q with linked wallets merged.

| Pool | Q | Q linked | LP wallets (funder found) | Critical (funder found) | Positions (fee payer found) | Clusters (sizes) | Critical clusters |
|---|---|---|---|---|---|---|---|
| BTC / SOL | 1 | 1 | 74 (16) | 1 (1) | 91 (91) | 1 (2) | 0 |
| KLED / SOL | 8 | 8 | 60 (19) | 8 (1) | 89 (89) | 1 (2) | 0 |
| OPENAI / USDC | 1 | 1 | 18 (6) | 1 (0) | 49 (49) | 0 | 0 |
| wNEAR / USDC | 4 | 4 | 16 (6) | 4 (2) | 38 (38) | 0 | 0 |

**Method.**
- Funder: source of the first incoming system-program SOL transfer of at least 890880 lamports (the rent-exempt minimum; smaller is dust) (transfer, createAccount, createAccountWithSeed, transferWithSeed; top-level or inner) in the wallet's 3 oldest successful transactions; history paged back at most 5 × 1000 signatures, else unknown (history too long).
- Position fee payer: fee payer of the oldest successful transaction of each DLMM position / limit-order account the wallet held in the recorded read (account history at most 2 × 1000 signatures).
- Hub rule (hubs are not links): not a link: a known program/system address (11 listed), an off-curve (program-derived) address, an address whose newest 1000 signatures span ≤ 90 days, or one whose activity could not be read. A direct link between two LP wallets of the pool skips the activity test only.
- Merge: certificate bin market re-partitioned: each cluster becomes one controller with the summed capacity per bin; worst-case depth and Q recomputed with the engine (dualCurve) and cross-checked with src/verify/independent.ts exactCurve.
- Reading: Q linked is a lower bound on Q as far as these links go: it can only stay or fall. No link found means none of these kinds among the wallets traced, not proof of independence.

RPC: 0 requests this run (public profile, 0 rate-limited), 1 s; answers cached in cache/independence/rpc.json.

Critical wallets (marked *) are the worst coalition at k = Q from the certificate, plus the wallets in every failing coalition at k = Q when the Exit Anatomy resolves them.

## BTC / SOL (`2tFY…VDmL`)

> One LP wallet could stop this sale on its own, so merging linked wallets cannot lower the count (16 of 74 LP wallets' funders traced). Elsewhere in the pool, 1 group of linked wallets was found.

| | |
|---|---|
| Q (owner addresses) | 1 |
| Q with linked wallets merged | 1 |
| LP wallets / funders found | 74 / 16 |
| Critical wallets / funders found | 1 / 1 (witness at k = Q + wallets in every failing coalition) |
| Positions / creation fee payer found | 91 / 91 (3 paid by another address) |
| Clusters (≥ 2 linked LP wallets) | 1: sizes 2 |
| Would-be links dropped by the hub rule | 1 |

Funder unknown: 57 × history too long (more than N transactions); 1 × no incoming SOL transfer in its oldest N transactions.

- Cluster of 2: `AaN5…x2Jk`, `DbRP…XUYE`
  - funded by LP wallet AaN5…x2Jk (1 wallet; tx 33YgogBQ…): via `AaN5FX6SEbY3qnFNe5cssLtv9aKN2RzV8EkzYAyZx2Jk`; evidence DbRP…XUYE tx `33YgogBQRE6fWA9urAhuSKFBP4p8i8sGSV6S2A4nniMYmDajjMEQqY5iLMfG8HxgofJhfwkydbfgV3L6C45mmSmm`

Dropped by the hub rule:
- `5tzF…uAi9` (funded-by, 3 LP wallets): hub: 1000 transactions in 35.1 days (≥ 1000 within 90 days)

## KLED / SOL (`Diy8…HyKv`)

> 8 LP wallets could stop this sale; no two of the 8 share a position fee payer. Funders were traced for only 1 of the 8 critical wallets (the rest have long histories), so shared funding is not ruled out (19 of 60 LP wallets' funders traced).

| | |
|---|---|
| Q (owner addresses) | 8 |
| Q with linked wallets merged | 8 |
| LP wallets / funders found | 60 / 19 |
| Critical wallets / funders found | 8 / 1 (witness at k = Q + wallets in every failing coalition) |
| Positions / creation fee payer found | 89 / 89 (1 paid by another address) |
| Clusters (≥ 2 linked LP wallets) | 1: sizes 2 |
| Would-be links dropped by the hub rule | 1 |

Funder unknown: 40 × history too long (more than N transactions); 1 × no incoming SOL transfer in its oldest N transactions.

- Cluster of 2: `BrTt…qMFR`, `JCpY…sQSE`
  - funded by LP wallet JCpY…sQSE (1 wallet; tx 56RRt8Pb…): via `JCpYLJ67siVBtkB3qQVPUuqdWvZvoa39KchasRYnsQSE`; evidence BrTt…qMFR tx `56RRt8Pb6AeeNmSHC7HBTi8NkjgeH9JcS1exZfKxYMwzPVUfsFaknhXJpX11H8gexu12dc8bzeR4kQrLRCKJscdJ`

Dropped by the hub rule:
- `iGdF…Sdwu` (funded-by, 2 LP wallets): hub: 1000 transactions in 2.7 hours (≥ 1000 within 90 days)

## OPENAI / USDC (`4HTy…8JsH`)

> One LP wallet could stop this sale on its own, so merging linked wallets cannot lower the count (6 of 18 LP wallets' funders traced).

| | |
|---|---|
| Q (owner addresses) | 1 |
| Q with linked wallets merged | 1 |
| LP wallets / funders found | 18 / 6 |
| Critical wallets / funders found | 1 / 0 (witness at k = Q + wallets in every failing coalition) |
| Positions / creation fee payer found | 49 / 49 (0 paid by another address) |
| Clusters (≥ 2 linked LP wallets) | 0 |
| Would-be links dropped by the hub rule | 0 |

Funder unknown: 11 × history too long (more than N transactions); 1 × no incoming SOL transfer in its oldest N transactions.


## wNEAR / USDC (`FhdW…r45S`)

> 4 LP wallets could stop this sale; no two of the 4 share a funder or position fee payer among those we could trace (funders traced for 2 of the 4 critical wallets; 6 of 16 LP wallets' funders traced).

| | |
|---|---|
| Q (owner addresses) | 4 |
| Q with linked wallets merged | 4 |
| LP wallets / funders found | 16 / 6 |
| Critical wallets / funders found | 4 / 2 (witness at k = Q + wallets in every failing coalition) |
| Positions / creation fee payer found | 38 / 38 (22 paid by another address) |
| Clusters (≥ 2 linked LP wallets) | 0 |
| Would-be links dropped by the hub rule | 1 |

Funder unknown: 9 × history too long (more than N transactions); 1 × no incoming SOL transfer in its oldest N transactions.


Dropped by the hub rule:
- `HAWK…tyKE` (position-fee-payer, 3 LP wallets): hub: 1000 transactions in 0.5 hours (≥ 1000 within 90 days)
