# Deferred: design notes for after the hackathon

These came out of an outside review (Dec 4, 2026). Each is worth doing, but none fits safely before the
Dec 15 deadline. This note records what each would take, so it can start without re-deriving the plan.

## 1. Exit Reliability A(q, ε, k)

**What.** For one pool, the share of valid collector observations in which the sale still fits after the
worst k withdrawals: A(q, ε, k) = #{cycles t : R_k(t) ≥ q} / #{valid cycles}. It is descriptive availability
over the observed window, not a probability, and it is shown per pool next to Q.

**Needs.** The collector rows hold R_k per pool and cycle (schema 3: k ≤ 10 at four sale sizes and three
tolerances). Nothing committed has per-pool history: `reports/panel-latest.json` is one cycle and
`reports/panel-study.json` holds aggregates only. A small export script would write
`reports/panel-reliability.json` (pool → counts per size × ε × k). Committing it needs the user's yes,
the same as `panel-latest.json`.

**Care.** Cycles of one pool are correlated, so report the window and the number of cycles, never a confidence
level. Count a cycle only when the read reconciled (attribution ≥ 95 %). Keep it apart from the
pre-registered T1 test (`docs/T1-AMENDMENT.md`), which it must not pre-empt.

## 2. Joint portfolio exit envelope

**What.** Selling across several markets that share LP wallets. The worst k withdrawals for the portfolio can
differ from the per-market worst sets, because one wallet's exit hurts several markets at once.

**Shape.** The LP dual extends market by market: for dual points λ_m, a wallet's weight is the sum of its
weighted contributions across markets, and the adversary still removes the k largest weights. The joint curve
needs a minimisation over the product of the markets' breakpoint sets. That is exact, but its cost grows with
the number of markets, so two or three markets are practical and more need a bound.

**Expected size.** On 1,000 synthetic two-market cases, the outside reviewer found a median difference of 1.34 %
between the joint worst case and the per-market sum. That points to a small effect on average, with the value
concentrated in markets that share their largest in-band LPs. The Nexus study (`scripts/reinforcement-study.ts`, `reports/nexus.md`) already finds
wallets present in several pools. Start from those pairs.

## 3. Validation on real withdrawal events

**What.** For about 10 real Meteora DLMM remove-liquidity transactions on panel pools: the depth change the
model predicts when that wallet's positions are removed from the pre-transaction snapshot, against the depth
measured after the transaction.

**Needs.** The pre-state at the slot before the transaction (an archive RPC, or a collector read close enough
with no other change in between), the transaction's decoded instruction (which positions, which bins, what
share), and the post-state. `src/history.ts` and the change attribution (§4d of METHOD.md) already separate
LP moves from trades and fees, so the comparison is the "LPs" component against the predicted removal.

**Output.** A table per event (pool, slot, wallet, predicted ΔR_0 and ΔR_k, observed) and the error
distribution, in `reports/withdrawal-validation.md`.

## 4. First-time user testing

Five people who have not seen TailDrop, each given three tasks: find whether a $2,000 sale of a token is safe
from one withdrawal; explain in their own words why the featured discovery's two numbers differ; find what
would fix it. Note where each stalls. The homepage's plain-language line and the discovery page's
explanation are the parts to test first.
