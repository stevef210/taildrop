# Which market to demo: strategy review and measured shortlist

Measured on 2026-12-04, 16:36–16:50 UTC (rounds 1–2) and re-checked at about 17:50 UTC (round 3, §4). Scenario everywhere: sell **$2,000 within a 5 % all-in average discount**, pool reference, unless a row says otherwise.

## TL;DR

- **Strategy: (b), one hero plus one supporting pool,** with a 15-second panel opener taken from (d) and a 10-second token-level beat from (c). No single pool is strong on all seven tabs. The hero fails on What changed, because it barely trades. A second pool costs about 20 seconds and buys that tab.
- **Hero: OPENAI / USDC** (`4HTy7aTjPm5PTSEws2yWRDPX6gjWM6sC2dV5mv9u8JsH`).
  - Q = 4 in the panel cycle of Dec 3 19:30 UTC and in every re-check today.
  - **Decision disagreement:** the largest-LP test leaves **$2,293** after 4 exits (the sale survives); the exact worst 4 leave **$1,705** (it fails). That test is wrong at k = 4 and k = 5.
  - The most damaging single wallet is **#3 by size** (8 % of the side); the largest wallet (31 %) enters the worst coalition only at k = 3.
  - Strengthen: **$199** of locked liquidity in one bin makes the sale survive any 4 exits (Q 4 → 5).
  - Quote is USDC.
  - The result holds at the token level: across all 20 CoinGecko venues the token's Q is 7, so "sell somewhere else" does not dissolve it.
  - The certificate verifies offline (20/20).
- **Backup hero: TROLL / SOL** (`Cgnuirsk5dQ9Ka1Grnru7J8YW1sYncYUjiXvYxT7G4iZ`).
  - Q = 5; largest-LP Q = 8, so that test is wrong for three exit counts. It leaves $2,684 after 5 exits vs the exact $1,699.
  - It gives the opposite answer at all 5 sale sizes from $250 to $5K.
  - The worst single wallet is #3; Strengthen costs $139 at k = 5; certificate 20/20.
  - Weaker name (meme coin), SOL quote, and the token view is 95 % approximation.
- **Supporting pool for What changed: KLED / SOL** (`Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv`). Q went 5 → 9 over 16 h, driven by LP actions (8 wallets changed). It is too unstable for the hero: Q read 7, 8 and 9 within ten minutes today.
- **Do not use BTC/SOL**, the current demo and recorded example. Live it is **Q 0** today: the sale already breaches 5 % with no exit. The recorded copy (Dec 3 23:08) is Q 1 with the largest-LP test agreeing, so it no longer shows the contrast the demo script promises.
- **HYPE pools look great on the pool tabs, but avoid them as the hero.** At the token level HYPE has $1.5M of DLMM depth and Q 449. A judge's obvious question ("why sell in the $33K pool?") ends the story.

## 1. Demo strategies

Judged against a 3-minute video, the Analytics track, CoinGecko visibility, first-time judges, and two risks: the live site is slow, and the market moves before recording day.

### (a) One hero market across all tabs
- **Pros**
  - One number (Q) and one sale for 3 minutes, which first-time judges can follow.
  - No context switches, and the least to re-check on recording day.
- **Cons**
  - Measured: no pool scores on every criterion; the best get 11/13 or 10/13 (§3).
  - The hero's weak tab is always one of these:
    - What changed: quiet pools don't change in hours; OPENAI read 4 → 4 with $0 attributed over 4 min, on $3.8K of daily volume.
    - Strengthen: pools with Q > 5 show only "Already holds" rows in the deployed UI, which calls the architect with kMax 5. That is why ANT/USDC looked empty. This is fixed on `claude/tab-strengthen-43118c` (`fdc790d`, not merged or deployed): the tab then leads with k = Q, so every pool with a finite Q shows a positive minimum. The scores below assume the deployed UI.
  - A Q = 1 "liquidity illusion" and a telling Q of 3–6 cannot be the same pool.
- **Verdict: right spine, not enough on its own.** About 2 minutes of the video should stay on one pool.

### (b) One hero plus 1–2 supporting pools, each on its strongest tab
- **Pros**
  - Every tab shows its best real case.
  - Each supporting pool answers a specific objection or tab:
    - KLED for What changed, and for "the critical LP is 6th by size";
    - SPCX/ANT for "a $439K reserve, and one wallet is the whole exit".
- **Cons**
  - Each switch costs about 5 s of re-orientation plus a wait for the page.
  - More numbers to re-check on recording day.
  - With 2 supporting pools a first-time judge starts to lose the thread.
- **Verdict: recommended, with one supporting pool (KLED)** and an optional 5-second mention of a second one. The Q = 1 illusion is better told by the landing page's matched pair, which is already built and loads without RPC.

### (c) Token-level story (one token across its venues, `/api/token`)
- **Pros**
  - The most CoinGecko-visible view: 20 venues per token, with reserves and DEX names from CoinGecko.
  - It pre-empts "the seller would just route elsewhere".
- **Cons**
  - Measured: it makes or breaks the pool story depending on the token.
    - HYPE: pool Q 4, token Q 449. The pool story collapses.
    - OPENAI: pool Q 4, token Q 5 on DLMM and 7 across all venues. The pool story holds.
    - TROLL: pool Q 5, token Q 9–10, but only 5 % of its reserve is modeled exactly; the rest is constant-product approximation.
  - It is slow: 13.7 s locally for HYPE, more on the free host.
  - Most non-DLMM venues are approximations, which a quant judge will spot.
- **Verdict: not the spine. Use it as one 10-second beat on the hero** ("all 20 venues: still Q 7").

### (d) Market-scan-first story (start from the 191-pool panel)
- **Pros**
  - Best fit for the Analytics track: it is data at scale.
  - Shows the CoinGecko integration (discovery, reserves, volume) and loads instantly from `reports/panel-latest.json` with no RPC.
  - Panel facts (Dec 3 19:30 cycle):
    - 49 of 191 pools have Q 0 and 52 have Q 1;
    - 22 pools with Q 1 still report over $100K of reserve;
    - in 40 of the 116 pools with Q 1–10, the largest-LP test overstates Q.
- **Cons**
  - Abstract: a first-time judge sees a table before seeing why Q matters.
  - It eats time before the "aha".
- **Verdict: use it as a 10–15-second opener** that ends by clicking the hero's row, not as the story itself.

## 2. Method

- **Candidates.** 26 pools from `reports/panel-latest.json` with Q at $2K/5 % roughly in 2–15 and a recognizable token. Added for contrast: SPCX/ANT (Q 1), STONK/SOL (Q 88) and BTC/SOL (the current recorded example).
- **Server.** A local server on port 8816 at commit `4ccdd55`. Its RPC is the public mainnet endpoint, because this machine's `.env` sets that; Helius is only on Render. CoinGecko ran on the paid tier.
- **Calls per pool, 6 s apart:**
  - `/api/pool?sizeUsd=2000&eps=0.05&verify=1`
  - `/api/architect?…&kMax=8`
  - `/api/changes` (the default interval, plus the shortest available)
- **Server latency (median / max):** `/api/pool` with SDK verification took 0.75 s / 54 s. Cold reads of large pools took 11–54 s (ANT/USDC 54 s, ZEC/SOL 22 s) on the public RPC.
- **Definitions:**
  - **Decision gap:** at k = Q the largest-LP test still leaves at least the sale (it says the sale survives) while the exact worst k leave less.
  - **Sizes with a decision gap:** the same check at $250, $500, $1K, $2K and $5K.
  - **Worst single LP's rank:** where the wallet in the exact worst 1-coalition ranks by in-band quote value among the controllers.
  - **Strengthen:** the first k with a positive reinforcement (`status: optimal`) and its USD cost. Rows at k ≤ 5 are what the current UI shows (it requests kMax 5).
  - **Heatmap:** the 10 ε × 16 size `quorumMap` cells with 1 ≤ Q ≤ 20, and the number of distinct values.
  - **Margin:** `robustness.margin`, how far the sale sits from the depth boundary at Q. Below 0.05 means a small price move can change Q.
- **Score (out of 13):**

  | Criterion | Points |
  |---|---|
  | Q in 2–15 | 1 |
  | Decision gap (1; 2 if at ≥ 3 of the 5 sizes) | 2 |
  | Strengthen positive (2 if at k ≤ 5; 1 if at k ≤ 8) | 2 |
  | Hidden dependency or non-nested coalitions | 1 |
  | Heatmap structure (≥ 90 cells in range, ≥ 12 distinct values) | 1 |
  | Q changed in the What-changed interval | 1 |
  | Quote is USDC, USDT or SOL | 1 |
  | CoinGecko reserve and 24 h volume both ≥ $50K | 1 |
  | Stable Q across re-checks (and within 1 of the panel) | 1 |
  | SDK quotes all agree and shares reconcile | 1 |

  Token-level consistency is not in the score; it is reported separately below.
- **Raw data:** outside the repo, in the session scratchpad (`runs/summary.jsonl`, per-pool JSON). Certificates are in `certs/`.

## 3. Scoring table

<!-- table:start -->
| Pool | Quote | Reserve / 24 h vol (CoinGecko) | Q: panel 12-03 19:30 → r1 → r2 → r3 | Largest-LP Q | Decision gap at k = Q (largest-LP vs exact depth) | Sizes with a decision gap ($250–$5K) | Strengthen: first positive row | Worst single LP's rank by size | Heatmap: cells with Q 1–20, distinct values | What changed (Q) | Margin at Q | SDK quotes / disagreements | Score /13 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| TROLL / SOL `Cgnuir` | SOL | $73.7K / $78.2K | 6 → 5 → 5 → · | 8 | **yes**: $2.7K vs $1.7K | 5/5 | k5 $139 | #3 | 95/160, 34 | 5→5 in 1 min | 0.151 | 37/0 | **11** |
| HYPE / SOL `AWzk69` | SOL | $33.4K / $108K | 3 → 4 → 4 → · | 5 | **yes**: $3.4K vs $1.9K | 4/5 | k4 $35 | #2 | 140/160, 17 | 4→4 in 5 min | 0.044 | 32/0 | **10** |
| HYPE / USDC `6F4rVn` | USDC | $69.6K / $339K | 6 → 5 → 5 → · | 6 | **yes**: $2.1K vs $1.5K | 4/5 | k5 $294 | #1 | 142/160, 17 | 5→5 in 5 min | 0.019 | 37/0 | **10** |
| OPENAI / USDC `4HTy7a` | USDC | $79.0K / $3.8K | 4 → 4 → 4 → · | 6 | **yes**: $2.3K vs $1.7K | 4/5 | k4 $199 | #3 | 121/160, 22 | 4→4 in 4 min | 0.148 | 32/0 | **10** |
| KLED / SOL `Diy8bJ` | SOL | $120K / $308K | 6 → 8 → 9 → · | none in curve | **yes**: $3.8K vs $1.8K | 4/5 | k8 $63 (kMax 8) | #6 | 47/160, 53 | 5→9 in 16 h | 0.052 | 37/0 | **9** |
| HYPE / USDC `DXfnX2` | USDC | $146K / $260K | 7 → 7 → 7 → · | 8 | **yes**: $2.1K vs $1.7K | 4/5 | k7 $177 (kMax 8) | #2 | 78/160, 30 | 7→7 in 5 min | 0.062 | 37/0 | **9** |
| wNEAR / USDC `FhdW3Y` | USDC | $892K / $1000K | 5 → 4 → · → · | 4 | no | 1/5 | k4 $269 | #1 | 136/160, 14 | 5→4 in 22 h | 0.203 | 32/0 | **8** |
| JLP / SOL `8e8Eia` | SOL | $296K / $550K | 4 → 3 → · → · | 3 | no | 3/5 | k3 $104 | #1 | 131/160, 14 | 4→3 in 16 h | 0.112 | 27/0 | **8** |
| SPYx / SOL `Ad36eQ` | SOL | $64.1K / $277K | 3 → 7 → 7 → · | 12 | **yes**: $3.9K vs $1.8K | 5/5 | k7 $64 (kMax 8) | #1 | 113/160, 33 | 7→7 in 4 min | 0.085 | 37/0 | **8** |
| ANT / USDC `FJs4LN` | USDC | $625K / $31.73M | 9 → 10 → 10 → · | 11 | **yes**: $2.5K vs $1.9K | 1/5 | already holds / Q>8 | #1 | 156/160, 18 | 11→10 in 22 h | 0.042 | 37/0 | **8** |
| TAO / SOL `5Hm18b` | SOL | $17.7K / $6.1K | 3 → 3 → 3 → · | 4 | **yes**: $2.2K vs $1.8K | 2/5 | k3 $144 | #1 | 150/160, 15 | 3→3 in 2 min | 0.123 | 27/0 | **8** |
| MET / USDC `5hbf9J` | USDC | $231K / $187K | 8 → 6 → 6 → · | 7 | **yes**: $2.1K vs $1.6K | 4/5 | k6 $279 (kMax 8) | #1 | 122/160, 25 | 6→6 in 2 min | 0.043 | 37/0 | **8** |
| ZEC / SOL `BrxKsM` | SOL | $347K / $1.02M | 8 → 9 → · → · | 12 | **yes**: $3.9K vs $1.8K | 5/5 | already holds / Q>8 | #1 | 114/160, 27 | 9→9 in 2 min | 0.085 | 37/0 | **7** |
| ZEC / SOL `ForWDA` | SOL | $159K / $1.16M | 8 → 13 → · → · | 18 | **yes**: $3.5K vs $1.8K | 5/5 | already holds / Q>8 | #1 | 96/160, 33 | no earlier snapshot | 0.076 | 37/0 | **7** |
| TSLAx / SOL `CHGfdE` | SOL | $28.6K / $232K | 4 → 6 → 6 → · | 8 | **yes**: $3.4K vs $1.5K | 4/5 | k6 $188 (kMax 8) | #1 | 140/160, 22 | 6→6 in 4 min | 0.024 | 37/0 | **7** |
| Bonk / USDC `31p1hp` | USDC | $185K / $300K | 3 → 2 → · → · | 2 | no | 1/5 | k2 $639 | #3 | 113/160, 8 | no earlier snapshot | 0.167 | 27/0 | **7** |
| ANT / USDC `3p56hq` | USDC | $48.5K / $189K | 12 → 11 → · → · | 16 | **yes**: $3.8K vs $1.8K | 5/5 | already holds / Q>8 | #9 | 64/160, 42 | 16→11 in 22 h | 0.056 | 37/0 | **7** |
| STONK / USDC `J53MM7` | USDC | $88.2K / $341K | 3 → 2 → · → · | 2 | no | 0/5 | k2 $269 | #1 | 133/160, 7 | 3→2 in 23 h | 0.242 | 27/0 | **7** |
| DOGE / SOL `4n9rkp` | SOL | $124K / $928K | 9 → 12 → · → · | 13 | **yes**: $2.0K vs $1.9K | 2/5 | already holds / Q>8 | #1 | 111/160, 29 | no earlier snapshot | 0.049 | 37/0 | **6** |
| PEPE / SOL `HDojZe` | SOL | $47.5K / $168K | 8 → 8 → · → · | 8 | no | 3/5 | k8 $214 (kMax 8) | #3, non-nested k2 | 97/160, 30 | no earlier snapshot | 0.139 | 37/0 | **6** |
| NVDAx / SOL `7qqxVz` | SOL | $27.5K / $928K | 5 → 8 → · → · | 8 | no | 0/5 | k8 $405 (kMax 8) | #1 | 130/160, 23 | no earlier snapshot | 0.012 | 37/0 | **5** |
| SPCX / USDC `7nVQtY` | USDC | $906K / $137K | 13 → 11 → · → · | 11 | no | 1/5 | already holds / Q>8 | #1 | 104/160, 26 | no earlier snapshot | 0.032 | 37/0 | **5** |
| SPCX / ANT `8Md1op` | ANT | $439K / $2.26M | 1 → 1 → 1 → · | 1 | no | 0/5 | k1 $1.9K | #1 | 159/160, 2 | 1→1 in 22 h | 1 | 17/0 | **5** |
| STONK / SOL `zxTpi4` | SOL | $515K / $2.76M | 88 → 68 → · → · | none in curve | n/a (Q beyond the curve) | 0/5 | already holds / Q>8 | #1 | 28/160, 73 | 83→68 in 23 h | 0.015 | 37/0 | **4** |
| DJT / SOL `8AW7Ua` | SOL | $22.1K / $697K | 4 → 6 → · → · | 6 | no | 0/5 | k6 $484 (kMax 8) | #1 | 83/160, 29 | no earlier snapshot | 0.074 | 37/0 | **4** |
| BTC / SOL `2tFYCT` | SOL | $33.6K / $176K | 3 → 0 → · → · | 0 | no | 2/5 | k1 $271 | #— | 28/160, 56 | 4→0 in 24 h | 0.109 | 25/0 | **3** |
<!-- table:end -->

Q columns: the committed panel (Dec 3 19:30 UTC) → round 1 (16:40) → round 2 (16:45) → round 3 (about 17:50). "·" means not re-checked in that round. Every pool read had share reconciliation passing and 100 % of liquidity attributed.

### Checks run on the leaders only

| Pool | Exit Certificate (offline `verify-certificate.ts`) | Token level (`/api/token`, $2K / 5 %) | Notes |
|---|---|---|---|
| OPENAI / USDC | **VERIFIED, 20 passed, 0 failed** | DLMM merged Q 5 (2 pools, 39 wallets); all venues Q 7 when venues can withdraw. 18 % of reserve exact, 71 % approximated (a $327K Raydium CLMM pool). | Pool Q survives the token view |
| TROLL / SOL | **VERIFIED, 20/0** | DLMM Q 9; all venues Q 10. Only 5 % of reserve exact. | The token view is mostly approximation |
| HYPE / SOL | **VERIFIED, 20/0** | DLMM Q 449 ($1.54M depth, 685 wallets); all venues Q 450 | The pool story collapses at the token level |
| SPCX / ANT | **VERIFIED, 19/0** | — | Q 1 illusion; quote is ANT, not cash |

## 4. Stability

<!-- stability:start -->
The 12 strongest candidates, read twice today about 5 minutes apart and compared with the committed panel cycle (about 21 h earlier). Dollar amounts use CoinGecko USD prices at each read.

| Pool | Panel Dec 3 19:30: Q / depth / worst-1 | Read (UTC) | Q | Largest-LP Q | Depth | Worst-1 depth | Largest-LP vs exact at k = Q | Strengthen, first positive row |
|---|---|---|---|---|---|---|---|---|
| OPENAI / USDC `4HTy` | 4 / $4,899 / $3,854 | r1 16:40 | 4 | 6 | $4,810 | $3,754 | $2,293 vs $1,705 | k4 $199 |
|  |  | r2 16:45 | 4 | 6 | $4,810 | $3,754 | $2,293 vs $1,705 | k4 $199 |
| TROLL / SOL `Cgnu` | 6 / $10,397 / $4,857 | r1 16:44 | 5 | 8 | $9,632 | $4,459 | $2,684 vs $1,699 | k5 $139 |
|  |  | r2 16:45 | 5 | 8 | $9,632 | $4,459 | $2,684 vs $1,699 | k5 $139 |
| HYPE / SOL `AWzk` | 3 / $9,379 / $5,766 | r1 16:40 | 4 | 5 | $9,846 | $6,260 | $3,421 vs $1,911 | k4 $35 |
|  |  | r2 16:45 | 4 | 6 | $10,220 | $6,527 | $3,614 vs $1,971 | k4 $12 |
| HYPE / USDC `6F4r` | 6 / $7,642 / $5,669 | r1 16:40 | 5 | 6 | $14,269 | $5,440 | $2,074 vs $1,549 | k5 $294 |
|  |  | r2 16:45 | 5 | 6 | $14,331 | $5,460 | $2,082 vs $1,555 | k5 $289 |
| HYPE / USDC `DXfn` | 7 / $11,514 / $7,675 | r1 16:40 | 7 | 8 | $13,782 | $9,501 | $2,118 vs $1,658 | k7 $177 |
|  |  | r2 16:45 | 7 | 8 | $13,782 | $9,501 | $2,118 vs $1,658 | k7 $177 |
| KLED / SOL `Diy8` | 6 / $11,916 / $8,957 | r1 16:40 | 8 | none | $9,153 | $6,485 | $3,809 vs $1,847 | k8 $63 |
|  |  | r2 16:45 | 9 | none | $10,207 | $7,266 | $3,930 vs $1,837 | none ≤ 8 |
| TAO / SOL `5Hm1` | 3 / $6,727 / $4,551 | r1 16:43 | 3 | 4 | $7,747 | $5,112 | $2,243 vs $1,753 | k3 $144 |
|  |  | r2 16:45 | 3 | 4 | $7,747 | $5,112 | $2,243 vs $1,753 | k3 $144 |
| SPYx / SOL `Ad36` | 3 / $5,742 / $3,260 | r1 16:42 | 7 | 12 | $45,149 | $8,730 | $3,939 vs $1,830 | k7 $64 |
|  |  | r2 16:46 | 7 | 13 | $45,021 | $8,270 | $3,900 vs $1,835 | k7 $62 |
| TSLAx / SOL `CHGf` | 4 / $7,294 / $4,414 | r1 16:41 | 6 | 8 | $18,251 | $7,756 | $3,372 vs $1,539 | k6 $188 |
|  |  | r2 16:46 | 6 | 8 | $18,251 | $7,756 | $3,372 vs $1,539 | k6 $188 |
| MET / USDC `5hbf` | 8 / $14,942 / $11,668 | r1 16:44 | 6 | 7 | $12,026 | $8,825 | $2,087 vs $1,555 | k6 $279 |
|  |  | r2 16:46 | 6 | 7 | $12,026 | $8,825 | $2,087 vs $1,555 | k6 $279 |
| ANT / USDC `FJs4` | 9 / $207,700 / $77,198 | r1 16:43 | 10 | 11 | $301,132 | $85,278 | $2,520 vs $1,916 | none ≤ 8 |
|  |  | r2 16:46 | 10 | 10 | $275,573 | $81,849 | $1,517 vs $1,412 | none ≤ 8 |
| SPCX / ANT `8Md1` | 1 / $45,358 / $351 | r1 16:44 | 1 | 1 | $16,725 | $0 | $0 vs $0 | k1 $1,904 |
|  |  | r2 16:46 | 1 | 1 | $16,633 | $0 | $0 vs $0 | k1 $1,906 |

Round 3 (about 17:50 UTC) is pending; until it lands, the only multi-hour stability evidence is the panel comparison. Reading of the table:
- OPENAI / USDC is the most stable leader: Q 4 in the panel and in both reads, with identical depth.
- TROLL / SOL moved 6 → 5 overnight and then held.
- HYPE / SOL moved 3 → 4, and its largest-LP Q moved 5 → 6 between reads 5 minutes apart. Its margin is 0.044.
- KLED / SOL moved 6 → 8 → 9, and was 7 at 16:36.
<!-- stability:end -->

## 5. Pool notes

**OPENAI / USDC (hero).**
- Market: $79K reserve and $3.8K 24 h volume (CoinGecko); pool created Sep 18, 2025; FDV $1.78M.
- Depth within 5 % is $4,810. Q = 4.
- R_k from k = 0 to 6: $4,810, $3,754, $2,965, $2,315, **$1,705**, $1,240, $896.
- Largest-LP curve from k = 0 to 6: $4,810, $4,081, $3,339, $2,412, **$2,293**, $2,233, $1,916.
- Worst-case proceeds: the average discount goes from 1.90 % with no exit to 4.29 % at k = 3 and **6.17 % at k = 4** (fails).
- Worst coalitions are nested here: #3, then #3 + #7, then + #1, then + #2.
- Robustness: margin 0.148. Q is 3 at ε = 4 % and 4 at ε = 6 %.
- Strengthen, all in one bin and one position:

  | Survives any | Cost | Even spread across the in-band bins |
  |---|---|---|
  | 4 exits | $199 | $229 |
  | 5 exits | $493 | $569 |
  | 6 exits | $690 | |
  | 8 exits | $1,103 | |
- Heatmap: a clean diagonal from Q 20 (small sales, wide ε) down to Q 0. At 5 % it reads 20…5, 3, 1, 0 across the 16 sizes.
- **Weaknesses:**
  - Thin trading, so What changed is likely to show "no change" over hours.
  - The name is a Solana token called OPENAI (mint `Prewe…pgF`, about $1,288 per token), not OpenAI equity. Say what it is on screen, the same way the script says "BTC" isn't Bitcoin.

**TROLL / SOL (backup hero).**
- $74K reserve, $78K volume, 39 wallets; the largest holds 21 %.
- Q = 5, largest-LP Q = 8. After 5 exits: largest-LP $2,684 vs exact $1,699.
- Worst single wallet: #3 by quote value, #5 by capacity.
- Margin 0.151; Q 4 at ε = 4 % and 6 at ε = 6 %.
- Strengthen (one bin each):

  | Survives any | Cost |
  |---|---|
  | 5 exits | $139 |
  | 6 exits | $268 |
  | 7 exits | $390 |
  | 8 exits | $514 |
- Heatmap: 95/160 cells in range, 34 distinct values (more texture than OPENAI's).
- Weaknesses: a meme name, a SOL quote, and a token view that is 95 % approximation.

**KLED / SOL (What changed, hidden dependency).**
- The worst single wallet is **#6 by size** (#7 by capacity).
- The largest-LP test never breaks the sale within its curve; at k = Q it leaves $3,809–$3,930 vs the exact $1,837–$1,847.
- What changed, against the Dec 4 00:52 snapshot (16 h): Q 5 → 9. Shapley split of the change in worst-1 depth:

  | Source | Effect |
  |---|---|
  | LP actions | +$2,732 |
  | Market | −$1,841 |
  | Fees | −$674 |

  8 wallets changed; pattern: "more LPs, same resilience".
- Why it is not the hero: Q read 7 (16:36), 8 (16:40) and 9 (16:45) on the same day. Strengthen first needs reinforcement at k = 8, which the deployed UI's kMax 5 never shows (the tab-strengthen fix would show it).

**ANT / USDC `FJs4` (high Q but concentrated).**
- $625K reserve and $31.7M of 24 h volume: the most-traded pool here.
- Q 10, but one wallet holds 70 % of the side, and that one exit takes depth from $301K to $85K (−72 %).
- Strengthen shows "Already holds" through k = 8. This confirms the other review: a poor Strengthen demo, a good "Who holds the exit" picture.

**SPCX / ANT (Q = 1 illusion).**
- $439K reserve and $2.26M volume, but a single controller holds 100 % of the side, and depth after its exit is $0.
- Quote is ANT, not cash.
- The landing page's matched pair tells this story with less explanation, so keep SPCX/ANT as a spare.

**HYPE / SOL `AWzk`, HYPE / USDC `6F4r` and `DXfn`.**
- Excellent pool-level numbers: decision gaps, and Strengthen at $35 (k = 4) or $294 (k = 5).
- But the token is deep elsewhere (token Q 449), and two of the three have thin margins (0.044 and 0.019).
- Usable as a 5-second "even HYPE has pools like this" aside, not as the hero.

## 6. Recommendation and storyboard (3:00)

**Primary: OPENAI / USDC at $2,000 within 5 %.** Backup: TROLL / SOL with the same storyboard. Supporting pool: KLED / SOL for What changed.

| Time | Screen | What to say / the number on screen |
|---|---|---|
| 0:00–0:12 | Landing, panel table (committed cycle, no RPC) | "CoinGecko lists 191 Meteora pools in this cycle. For each, TailDrop asks: how many LPs must leave before a $2,000 sale can't get out within 5 %?" Point at the Q column, then click **OPENAI / USDC**. |
| 0:12–0:50 | **Overview** | The big **4**. "$79K of reserve on CoinGecko, $4.8K sellable within 5 %." The contrast box: "The usual test removes the 4 biggest LPs and leaves **$2,293**, so the sale survives. The exact worst 4 leave **$1,705**, and it fails." Depth curve with the two lines; worst-case proceeds: "the average discount goes from 1.9 % to 6.2 %". |
| 0:50–1:10 | **Who holds the exit** | "The single most dangerous wallet holds 8 % and is only the **3rd** largest. The largest, at 31 %, matters only from the 3rd exit on. Size isn't what matters: who holds the bins this sale needs is." |
| 1:10–1:25 | **Sensitivity** | The heatmap diagonal: "Q is a function of size and tolerance. At 4 % it's 3, at 6 % it's 4." |
| 1:25–1:55 | **Strengthen** | "**$199** locked in one bin makes this sale survive any 4 exits (Q 4 → 5); an even spread costs $229. Surviving any 5 costs $493." Point at "re-checked on the reinforced pool". |
| 1:55–2:15 | **What changed**: switch to **KLED / SOL** (pre-opened tab) | "Pools move. Over 16 hours KLED went from Q 5 to **9**: LPs added +$2.7K of worst-case depth, the market took −$1.8K." If OPENAI itself shows a change on the day, stay on it and skip the switch. |
| 2:15–2:25 | **Market & venues**, token view (back on OPENAI) | "Couldn't the seller go elsewhere? Across all 20 venues CoinGecko lists, the token's Exit Quorum is still **7**." |
| 2:25–2:50 | **Verification** plus a terminal | Download the Exit Certificate, run `npx tsx scripts/verify-certificate.ts <file>`: "**20 checks pass**: brute force over every pair of LPs, the Meteora SDK at the decisive coalitions, and a least-cost proof for the $199." |
| 2:50–3:00 | Back to Overview | "Counted per wallet, a static snapshot, not a forecast. TailDrop: how many LPs stand between you and your exit, proven, and what it costs to make it hold." |

If time runs short, cut Sensitivity (15 s) first, then the token beat (10 s).

### Re-check on recording day (about 10 minutes, local or live)

1. `/api/pool/4HTy…?sizeUsd=2000&eps=0.05&verify=1`. Proceed only if all of these hold:
   - Q is in 3–6;
   - `naiveDepth[Q]` × price is at least $2,000 while `worstDepth[Q]` is below it (the decision gap still exists);
   - `status.sdkVerified` is true.

   If any fails, run the same check on TROLL / SOL, then HYPE / USDC `6F4r`. Update every number in the storyboard; none of them will be exactly the same.
2. Who holds the exit: the k = 1 coalition's wallet is not the largest. If it now is, drop the 1:00 line and say "the worst 4 aren't the 4 largest" instead (check the coalition at k = Q).
3. Strengthen: the first positive row is at k ≤ 5 (the deployed UI requests kMax 5). If `fdc790d` from `claude/tab-strengthen-43118c` is deployed by then, the tab leads with k = Q, and this check passes for any finite Q.
4. What changed:
   - **Open the hero and KLED on the live site at least 2 hours before recording.** Render's disk is ephemeral, and a pool's history is only what was read since the last restart or deploy.
   - Confirm KLED's tab shows a Q change. If not, pick whichever pool in the table shows a Q change in its window.
5. Token view on the hero; download the certificate and run the verifier.
6. Regenerate the panel (`scripts/panel-latest.ts`) so the landing table includes the hero's current row, and check the matched pair still exists.
7. Warm the free host (open every tab you will show once), then record. Each tab's first live read can take 2–56 s.

### Recorded (no-RPC) mode

- **Use it as the fallback, not the primary.** Recording live, with the URL visible, is the stronger CoinGecko and Solana proof.
- The recorded example is BTC/SOL only: `scripts/record-example.ts` hard-codes the pool, and the Dec 3 recording shows Q 1 with no contrast. **Re-record it on the hero on recording day** so that the fallback, and judges who open the site days later, see the same story as the video. That needs a `--pool` option in `record-example.ts`, a small follow-up outside this analysis.
- If a live read stalls on camera, cut to the recorded hero, which is labelled "recorded"; never present it as live.

## 7. Open items

- No first-time-judge test of this storyboard.
- OPENAI's thin trading means its What changed is untested over hours; round 3 below is the only multi-hour read of it from today.
- **Cross-check with the tab-strengthen session.** It demos Strengthen on **wNEAR / USDC** (`FhdW3Y…`): Q 4 at about 10:50 UTC Dec 4; protected quote $89–166 to survive any 4 exits, about $420–460 for any 5, about $920–980 for any 7 (2 bins), and about $1.9K for all 17 LPs. Its alternatives were ORE / USDC `C7hF6M…` (Q 2) and STONK / USDC `J53MM7…` (Q 2).
  - Here wNEAR / USDC read Q 4 at 16:37, with $269 to survive any 4 and $511 for any 5. The difference is market movement over six hours, or that session's permitted-bins setting.
  - wNEAR is a fine pool for the Strengthen tab on its own: $892K reserve, $1.0M volume, the best margin of the leaders (0.203).
  - It is not the hero, because the largest-LP test gives the same Q (4 = 4, a decision gap at only 1 of 5 sizes) and its worst wallet is the largest one. It has nothing to show on Overview or "Who holds the exit".
  - The storyboard's Strengthen beat stays on the hero; switching pools for one tab costs more than it adds.
