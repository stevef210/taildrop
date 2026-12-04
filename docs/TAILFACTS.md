# TailFacts

A TailFact is one sentence about a pool's liquidity structure that is unusual, surprising or economically meaningful for the sale being looked at. It carries its supporting numbers, its confidence and a link to the pool-page tab that shows the evidence.

TailFacts are computed by fixed rules from numbers TailDrop already computes:
- no language model;
- no randomness;
- no clock: the time comes in with the input.

When no rule's threshold holds, a pool has no TailFact. Nothing is made up to fill the slot.

- Engine: [`src/tailfacts.ts`](../src/tailfacts.ts). It is pure and has no imports, so the server and the web app run the same code.
- Tests: [`tests/tailfacts.test.ts`](../tests/tailfacts.test.ts), all on synthetic fixtures, plus one invariant check on the committed `reports/panel-latest.json`.
- UI: [`web/src/TailFacts.tsx`](../web/src/TailFacts.tsx).
- API: `GET /api/discover-facts`.

## Where TailFacts appear and what they cost

| Surface | Input | Extra server work |
|---|---|---|
| Pool page, Overview tab (top fact, then "N more") | The pool's analysis (`/api/pool`) plus the Strengthen result (`/api/architect`), both already loaded by the page. Surprise percentiles come from the collector panel when its sale size and tolerance match. | None. The panel file is fetched once per page view. |
| Market scan, "Market insights · this live scan" | Live-scan rows (`/api/compare`, `summarize()` in `src/service.ts`), refreshed as each row completes. | None: two fields were added to the existing row (`worst1Member`, `fetchedAt`). |
| Market scan, "Market insights" (latest collector cycle) | `reports/panel-latest.json`, already loaded by the scan page. | None. Computed in the browser in about 30 ms for 191 pools. |
| `GET /api/discover-facts?limit=` | `reports/panel-latest.json` | Computed once per version of the file (cached by mtime). No Solana RPC, no CoinGecko call, API cost 1. |

The pool page does not request anything new for TailFacts. A free Render instance takes 8–39 s per live pool analysis, so per-pool work stays where it already was.

## Inputs (`PoolFactInput`)

All amounts are USD, for one scenario: sale size `S` (`sizeUsd`) and maximum average discount `ε` (`eps`).

| Field | Live analysis (`src/analysis.ts` `analyzeSnapshot` + `src/service.ts`) | Scan row (`summarize()`) | Panel row (`scripts/panel-latest.ts`) |
|---|---|---|---|
| `depthUsd` `D` = R₀ | `baselineDepth × market.soldUsd` | `baselineDepthUsd` | `depthUsd` |
| `worstUsd[k]` = Rₖ | `worstDepth[k] × soldUsd` (k ≤ 25) | k ≤ 2 (`worst1DepthUsd`, `worst2DepthUsd`) | k ≤ 1 (`worst1Usd`) |
| `naiveUsd[k]` (largest-LP removal) | `naiveDepth[k] × soldUsd` | k ≤ 1 (`naive1DepthUsd`) | none |
| `quorum` Q | `quorum` (full curve; null = no coalition stops the sale) | `quorum` | `q` (full curve) |
| `quorumRange` | `scenarioSpread` / `bounds` (∞ and null both mean unbounded) | `bounds` | none |
| `largestLpQ`, `largestLpKMax` | derived from `naiveDepth` | `largestLpQuorum`, `largestLpKMax` (homepage branch) | `largestLpQ`, `kMax` |
| `reserveUsd` | `market.coingecko.reserveUsd` | `reserveUsd` | `reserveUsd` |
| `worst1Member` | `coalitions[0].members[0].id` | `worst1Member` (new) | none |
| `robustness` | `robustness` (`holdsFrom`, `holdsTo` × soldUsd, `margin`, `qEpsDown/Up`) + `status.numericallyStable` | none | none |
| `locks` | `lockSchedule` (`now`, `events[].atSec/quorum/worstDepth[1]`) | none | none |
| `strengthen` | `/api/architect` `targets[k = Q]`: the first budget that needs reinforcement (`status`, `quote × quoteUsd`, `quorumBefore/After`, `allocation.length`, `optimality.proven`), plus `candidates` (the number of permitted bins). Older responses without `targets` fall back to `frontier[k = max(1, min(5, Q))]`; for Q > 5 that step only says "already holds", so no fact. | none | none |
| `change` (type 21) | `/api/changes/:address` (What-changed tab): `dDepth` = R_k after / before − 1 in sold-token units; `dValue` = `reportedNow.reserveUsd / from.reported.reserveUsd − 1`, or `observed.poolValueQuoteAfter / Before − 1` when the earlier snapshot has no stored reserve; `observed.minutes`, `spotAfter / spotBefore − 1`, Q before and after, for the budget k selected in the tab. Shown in the What-changed tab. | none | none |
| `quality` | `analysisConfidence()` (below) | `model`, or `reduced` if `reconciled === false` or `attributedFraction < 0.95` | `model` |

## The 20 proposed types

**Verdicts:**
- Built: 12 types (1, 2, 3, 5, 6, 11, 13, 14, 15, 16, 18, 20), plus type 21 (added later; shown in the What-changed tab).
- Coded but off until T1 is done: 4 historical types (7, 8, 9, 10).
- Deferred: 3 types (12, 17, 19).
- Rejected at pool level: 1 type (4).

**Notation:** D = R₀, Wₖ = Rₖ, Nₖ = depth with the k largest LPs removed, R = CoinGecko reserve, S = sale, ε = tolerance. Each kicker is the short neutral label shown on the card.

### 1 · Reserve vs executable depth (proposal: "Liquidity illusion") — **built**
- **Rule:** ρ = D / R ≤ b(ε)/2 and R ≥ 20·S, where b(ε) = ε / (1 − ε) / 2.
- **What b(ε) is:** the share of its reserve that a full-range constant-product pool, split 50/50, can sell within an average discount ε before fees. For x·y = k, selling dx gives an average price x/(x+dx) of spot, so dx = x·ε/(1−ε), worth R/2 · ε/(1−ε).
- **Why this threshold:** at ε = 5%, b = 2.63% and the gate is 1.32%. That is about the bottom decile of the Dec 3 panel, whose median D/R is 9.9%: concentrated DLMM liquidity usually beats the full-range benchmark. R ≥ 20·S keeps the fact to reserves that look able to absorb the sale many times over.
- **Inputs:** per-pool analysis, scan row or panel row.
- **Cost:** free.
- **Magnitude:** USD = D; % = ρ.

### 2 · Largest LP is not the worst exit (proposal: "Hidden dependency") — **built**
- **Rule:** N₁ > 1.1·W₁ and N₁ − W₁ ≥ 0.05·D.
- **Why it means a different wallet:** N₁ > W₁ already implies that the worst single withdrawal is not the largest LP. Otherwise the two would be equal.
- **Suppressed when:** Q = 1 and N₁ ≥ S. The two methods then disagree about the sale itself, and type 16 states that instead.
- **Why this threshold:** a 10% overstatement that is also at least 5% of depth keeps rounding-level gaps out.
- **Inputs:** per-pool analysis or scan row (`naive1DepthUsd`). The panel has no N₁.
- **Cost:** free.
- **Magnitude:** USD = N₁ − W₁; % = N₁/W₁ − 1.

### 3 · Concentrated, still deeper (proposal: "Concentration paradox") — **built, cohort only**
- **Rule:** for pool A with kept share f_A = W₁/D ≤ 0.5 and W₁ ≥ S, find a peer B in the same scan or cycle, at the same S and ε, with:
  - f_B ≥ f_A + 0.30;
  - W₁(B) ≥ S/2;
  - W₁(A) ≥ 2·W₁(B).
- **Which peer:** the B with the largest f_B − f_A. Ties go to the smaller W₁(B), then the lower pool address.
- **Why this threshold:** the two rankings, share kept and dollars kept, must disagree by a wide margin. B must keep at least half the sale, so a pool holding $50 is not the comparison. A must still take the sale after its worst exit.
- **Tuning note:** without the W₁(B) and W₁(A) conditions the rule fired on 34 of 191 panel pools, often against near-empty peers. With them it fires on 20.
- **Inputs:** cohort (scan or panel).
- **Cost:** free; O(n²) over at most a few hundred rows.
- **Magnitude:** USD = W₁(A) − W₁(B); % = 1 − f_A.

### 4 · Paper giant: market cap vs exit capacity — **rejected at pool level, later at token level**
Market cap is a token-wide number, while depth here is one pool. A token can have deep CEX or other-venue liquidity, so putting the two side by side on a pool page would mislead. A version that compares market cap with the token's depth across venues (`src/token.ts`, `/api/token`) would be meaningful. It costs RPC and CoinGecko calls per token, so it belongs on the token view and not in every page load.

### 5 · One withdrawal stops the sale (proposal: "Single point of failure") — **built**
- **Rule:** Q = 1.
- **Why this threshold:** Q = 1 is the decision itself. Surprise comes from the metric log₁₀(D/S): a pool that takes 30× the sale yet loses it to one wallet is more unusual than one that barely takes it.
- **Confidence:** reduced, with the range stated, if the attribution scenarios disagree.
- **Inputs:** any source.
- **Cost:** free.
- **Magnitude:** USD = D − W₁; % = 1 − W₁/D.

### 6 · Withdrawal tolerance (proposal: "Liquidity fortress") — **built, three variants in priority order**
1. **Locked floor:** Q unbounded in all four attribution scenarios, including the one where unattributed liquidity can leave. Locked positions alone carry the sale.
2. **Wide:** Q − 1 ≥ 10. The sale survives any 10 or more withdrawals; the Dec 3 panel has 30 pools at Q ≥ 10.
3. **Distributed:** W₁/D ≥ 0.8 and W₁ ≥ S. That is about the top decile of the panel, whose 90th percentile is 0.806.

- **Inputs:** any source. The floor variant needs `quorumRange`, so it does not come from the panel.
- **Cost:** free.
- **Wording:** never "safe"; the floor variant points to lock expiry.
- **Magnitude:** floor: USD = D. Wide and distributed: USD = W₁, % = W₁/D.

### 7 · Depth fell, reserve flat (proposal: "Silent collapse") — **coded, off (T1)**
- **Rule:** at least 3 reads spanning at least 6 h, reserve within ±10% first to last, and depth last ≤ 0.6 × depth first.
- **Status:** `historicalFacts()` returns nothing unless called with `enabled: true`. The app never does while `HISTORICAL_FACTS_ENABLED = false`.

### 8 · Depth rose, reserve flat (proposal: "Invisible improvement") — **coded, off (T1)**
- **Rule:** the same window and reserve band as type 7, with depth up ≥ 60%, or Q up by at least 2 from a finite start.

### 9 · Depth moves, reserve steady (proposal: "Fleeting market") — **coded, off (T1)**
- **Rule:** at least 6 reads, coefficient of variation of depth ≥ 0.5, and of reserve ≤ 0.1.

### 10 · Held across every read (proposal: "Survivor") — **coded, off (T1)**
- **Rule:** at least 12 reads spanning at least 72 h, with Q ≥ 2 (or unbounded) in every one.
- **Wording:** "in each of N recorded reads", plus "says nothing about later ones". It describes the past and never predicts.

### 11 · Same wallet, several pools (proposal: "Shared lifeline") — **built, live scan only**
- **Rule:** the same controller is the worst single withdrawal in this pool and in at least one other pool of the same scan, and here it removes at least 20% of depth (W₁ ≤ 0.8·D). `UNATTRIBUTED` is ignored.
- **Wording:** "a shared address, not a claim about who controls it". Controllers are addresses that can withdraw, already shown with Solscan links on the pool page.
- **Inputs:** cohort scan rows with `worst1Member`. The panel does not record controller ids.
- **Cost:** free.
- **Magnitude:** USD = D − W₁.

### 12 · Liquidity migrant — **deferred**
This needs per-controller positions across pools over time. The only such series is the collector panel, which is blocked by T1, and it does not record per-controller holdings. It would also need a collector schema change.

### 13 · Small reinforcement (proposal: "Cheap fix") — **built, pool page**
- **Rule:** the Strengthen step for k = Q is `optimal`, Q_after > Q_before, and cost ≤ 0.5·S. At k = Q the sale goes from breaking at Q withdrawals to surviving any Q. When Q = 0 (the sale does not fit even with every LP present), k = 0 reads as "fit the sale at all".
- **Wording:** "protected quote inventory across the N permitted bins", never "capital". Say "a minimum of" only when `optimality.proven` is true (the LP's weak-duality bound matches the cost), and then only within the permitted bins. Without a proof, or with an older response that has no certificate, the detail says so. The detail also lists the scope: bins outside the band could lower the figure; rent, fees and sold-token inventory are excluded; the inventory is assumed to stay locked through the sale.
- **Why this threshold:** locking less than half the sale's notional buys one more withdrawal of tolerance for that sale.
- **Inputs:** Architect (`/api/architect`), already fetched by the pool page for its Overview line.
- **Cost:** free on the pool page. Not offered on scan or panel rows, because Architect is an LP solve per pool.
- **Magnitude:** USD = cost; % = cost/S.

### 14 · Costly reinforcement (proposal: "Expensive fix") — **built, pool page**
- **Rule:** the same step with cost ≥ 10·S, or `infeasible`: no protected quote inventory across the permitted bins reaches the target.
- **Wording:** as type 13.
- **Why this threshold:** an order of magnitude above the sale.
- **Inputs and cost:** as type 13.

### 15 · Lock expiry (proposal: "Expiry cliff") — **built, pool page**
- **Rule:** the first `lockSchedule` event 0 < t − now ≤ 7 days whose recomputed Q is lower than today's, or whose W₁ is ≤ 75% of today's.
- **Wording:** "holding prices and amounts at this read", and "Not a forecast". Slot-based release points are marked approximate.
- **Inputs:** per-pool analysis (`lockSchedule`).
- **Cost:** free.
- **Magnitude:** USD = W₁ now − W₁ after; % = the fraction lost.

### 16 · Largest-LP test, different answer (proposal: "Misleading benchmark") — **built**
- **Rule:** Q finite and ≥ 1, and the largest-LP test's quorum is either:
  - greater than Q; or
  - "no break within kMax" with kMax ≥ Q.

  This is the decision-level disagreement. Type 2 is the numerical one.
- **Pool page:** skipped on the Overview whenever the page's own "usual stress test gives the opposite answer" box is showing, to avoid saying it twice.
- **Inputs:** per-pool analysis (`naiveDepth`), scan row (`largestLpQuorum`, else `naive1DepthUsd` for k = 1) or panel (`largestLpQ`, `kMax`).
- **Cost:** free.
- **Magnitude:** USD = N_Q − W_Q, when both are known.

### 17 · Settlement bottleneck — **deferred**
`/api/route` costs RPC and CoinGecko calls per pool (leg-2 venues), and the pool page loads it only when the Market tab is opened. Its depth is also a stated *conservative* bound (`bound: "conservative"`), so "the second leg lowers Q" could overstate. To build it:
- lift the route result into the pool page;
- state it as "at most" (or "as low as"), never as an exact Q.

### 18 · Near a threshold (proposal: "Fragile threshold") — **built, pool page**
- **Rule:** `robustness.margin` < 0.05. This is the same 5% the Sensitivity tab already marks with ⚠.
- **Text:** names the nearer side. A larger sale means Q drops to at most Q − 1, or the sale does not fit at Q = 1. A smaller sale means at least Q + 1, or it fits at Q = 0. It also gives the ε ± 1 pt quorums when they differ.
- **Confidence:** reduced if `status.numericallyStable === false`.
- **Inputs:** per-pool analysis.
- **Cost:** free.
- **Magnitude:** USD = the gap to the nearer bound; % = margin.

### 19 · Asymmetric market (buy vs sell side) — **deferred**
This needs a second full analysis of the other side, which costs another 8–39 s on the free host. A cheap baseline-only depth of both sides would need a server change; it should be built with that change.

### 20 · Outlier among similar reserves (proposal: "Outlier vs comparable markets") — **built, cohort only**
- **Rule:** at least 4 peers in the same scan or cycle with reserve within ×/÷ 1.5 and the same S and ε. This pool's W₁ must also:
  - be ≤ ⅓ or ≥ 3× the peers' median W₁;
  - differ from it by at least S/2;
  - for the high side only, be ≥ S.
- **Why this threshold:** a 3× gap among pools that report a similar reserve is the matched-market contrast (`reports/matched-markets.md`), applied to one pool against a band of peers instead of a fixed pair.
- **Inputs:** cohort.
- **Cost:** free.
- **Magnitude:** USD = W₁ − median; % = W₁/median − 1.

### 21 · Value and depth diverge (proposed by the What-changed tab) — **built; shown in the What-changed tab**
- **Data:** two snapshots of one pool from the server's own history, as the What-changed tab reads them (`/api/changes`). Never the collector panel, so T1 does not gate it.
  - a = dDepth: R_k after / before − 1, counted in the sold token, so price alone does not move it.
  - v = dValue: CoinGecko's reported reserve (USD at each time). Older snapshots store no reserve, so they fall back to the on-chain pool value in quote units, and the wording names which one.
  - k: the page's selected budget; a feed would use k = 1 or Q − 1.
- **Rule:** |a − v| ≥ 10 points, and either:
  - **opposite:** opposite signs with |a| and |v| both ≥ 2%; or
  - **one-sided:** one moves at least 2× the other.
- **Why this threshold:** the What-changed tab flags 5 points, which suits a page that is already showing the change. A fact stands on its own, so it needs a gap twice that. The 2× condition keeps out pools where both move the same way by similar amounts; those are just the market moving.
- **Wording:** "Over 16 h, executable depth after the worst 11 withdrawals moved +1,295% while the reported reserve moved +25%." The one that moved more is named first. The detail gives the price change and any change in Q, and ends "this states what moved, not why".
- **Relation to the attribution patterns:** this subsumes the value-versus-depth patterns in `src/attribution.ts` (`tvl-flat-depth-falls`, `tvl-falls-depth-rises`) and the historical types 7 and 8 for the two-snapshot case. The price and LP-count patterns stay in the What-changed tab.
- **Where it shows:** in the What-changed tab, under "Reported value vs executable depth", once the tab's data is loaded (no extra request), for the budget k selected there. When it fires, its card replaces the tab's own 5-point observation. It is not on the Overview: that would add the `/api/changes` call to every pool page.
- **Magnitude:** *g* = ramp((|a − v| − 0.1)/0.9), so it reaches 1 at a 100-point gap; % = a − v; there is no USD figure.

## Ranking

Every eligible fact gets a score from five parts. All are in [0, 1].

**1. Surprise *s*.** Each rule has a metric m: how extreme the fact is, with gate failure = −∞. The reference population is the cohort or the panel, keeping only pools with the same S and ε.

  s = (#reference values < m + ½ · #reference values = m) / #reference values

  Pools where the rule's gate fails count as less extreme. So *s* reflects both how rare the fact is and how extreme it is when it holds. With fewer than 8 reference values, *s* is the type's prior: 0.4–0.7, listed in `FACT_TYPES`. The cohort-native types (3, 11, 20) use their prior, because their gate is already relative to the cohort. On the pool page the reference is the latest collector cycle when its sale and tolerance match the page's.

**2. Magnitude *g*.** A per-type ramp that is 0.25 at the threshold and 1 at saturation. Saturation points:

| Type | *g* reaches 1 at |
|---|---|
| 1 | ρ at b/200 |
| 2 | a gap of 50% of D |
| 5 | D = 100·S and W₁ = 0 |
| 6 | Q = 51 (wide), or 100% kept (distributed); the floor variant is always 1 |
| 13 | cost 0 |
| 14 | 1000·S |
| 15 | a 100% loss, or Q dropping to ≤ 1 |
| 16 | the largest-LP test's quorum ≥ 3·Q, or no break within 2·Q |
| 18 | margin 0 |
| 20 | a 95× ratio |
| 21 | a 100-point gap between depth and value change |

Each fact also reports its magnitude in USD and in %.

**3. Confidence *c*:** verified 1.0, model 0.85, reduced 0.6. `analysisConfidence()` sets the live levels:
- **Verified:** model exact and the SDK re-checked the quotes.
- **Reduced:** any of the following:
  - attribution below 95%;
  - share mismatches;
  - traversal violations;
  - a binding transfer-fee cap;
  - an SDK disagreement;
  - unconfirmed decisive coalitions;
  - a non-exact model.
- **Model:** otherwise.

A single fact can also be reduced, for example a Q-based fact when the attribution scenarios disagree on Q. Reduced facts state "Bound, not exact: …" and are left out of feeds.

**4. Relevance *r*:** 1 when the fact concerns the decision for this sale, and 0.7–0.8 when it is structural:
- 1: Q-based types, near-threshold, reinforcement, and types 1, 3 or 20 when they change who takes the sale;
- 0.7: lock expiry without a change in Q;
- 0.8: everything else.

**5. Novelty *n*** (feeds only): n = 1 / (1 + 0.5 · c), where c is the number of facts of the same type already in the feed.

**Base and total:** base = (s + g)/2 · c · r, and total = 100 · base · n.
- **Pool page:** shows every eligible fact, best first.
- **Feeds:** `cohortFacts()` builds them greedily. It repeatedly takes the candidate with the highest base × n, then removes that pool's other candidates. Ties go to the lower type number, then the lower pool address.
- **Determinism:** the result is independent of input order, which is tested.

## Wording rules

1. **Structural and neutral.** A fact describes liquidity, withdrawals and depth. It never uses safety, risk, fraud, intent or quality language: *safe, risky, rug, scam, whale, attack, dump, exploit, manipulation, guarantee*, and similar. A test checks every generated fact against that list.
2. **Controllers are addresses**, written as "LP wallet" or by their short address. A shared controller is "a shared address, not a claim about who controls it".
3. **Numbers in the sentence.** Every headline has at least one number. Every fact states the tolerance, and the sale when it matters, in the headline or the detail.
4. **Same formatting as the page:** `fmtUsd` and `fmtPct` mirror `web/src/format.ts`, so the fact and the table print the same figure.
5. **Snapshot time:** every card shows its source (live read, live scan, collector cycle, or recorded read), its UTC time and the scenario. Shared text includes the same.
6. **No forecasts.** Lock expiry and the historical types say what a recomputation or past reads show, and say "not a forecast" or "says nothing about later ones".
7. **No novelty claims** about the method, and no comparison with other products.
8. **Bounds are labeled.** A reduced-confidence fact ends with "Bound, not exact: …" and the reason.
9. **Length:** headlines stay under 240 characters. `shareText()` fits X's 280, counting a link as 23: it drops the scenario note first, then cuts the headline at a word.

## Evidence and sharing

- **Evidence link:** each fact links to `#/pool/<address>?tab=<tab>&sizeUsd=<S>&eps=<ε>`, the same format as `poolHash` in `web/src/App.tsx`. Pool-page facts also carry `sell`/`ref`/`basis`/`recorded`. Each type has a tab:
  - Overview: types 1, 2, 3, 6, 16 and 20;
  - Who holds the exit: types 5 and 11;
  - Strengthen: types 13, 14 and 15;
  - Sensitivity: type 18.

  A scan or panel fact's link opens the pool live, so its numbers may have moved since the snapshot. The card says so on hover.
- **Copy link** copies that URL. **Copy for X** copies `shareText()`: the pair, the headline, the scenario and snapshot time, and the link.
- **Certificates:** the Exit Certificate (Verification tab) re-derives the depth curve, Q and the witness coalition offline. That covers types 5, 6, 16 and 18 on a live read.

## Historical TailFacts and T1

The collector's panel (`data/collector/*.jsonl`) feeds the pre-registered forecast test T1, which has not run. Until the user says T1 is done:
- no rule reads, aggregates or displays historical outcomes from it;
- types 7–10 are coded and tested on synthetic series only, and stay behind `HISTORICAL_FACTS_ENABLED = false`.

To turn them on after T1:
1. Write a small derived series per pool (time, reserve, depth, W₁, Q at the panel's S and ε) from the collector into a report file. This is a derived output, not the raw JSONL or CoinGecko responses, which must not be published.
2. Serve it like `panel-latest.json`.
3. Call `historicalFacts(pool, series, { enabled: true })`.
4. Merge its candidates into `cohortFacts`.

`src/history.ts` (the server's own kept snapshots, used by "What changed") is separate from the collector. It could feed types 7–9 for a single pool sooner, but that is the user's call.
