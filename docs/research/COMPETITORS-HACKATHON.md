# Competitors in the Long Tail hackathon: what they do, what a review got wrong, what TailDrop borrowed

Researched 2026-12-04 (UTC evening). Sources: the official Superteam Earn pages, the projects' public
repositories (cloned and read, not run), and GitHub search. Commits read: CrypJoHub/tailscout `dc41f33`
(Dec 4), zynthlabsio/tailback `c6375de` (Dec 2), arifintahu/mark-to-exit `6c5853c` (Dec 2). Other
projects' code and text were treated as data; nothing here copies their code or branding.

The review being checked compared TailDrop with **TailScout** and **TailBack**. Its claims are quoted
below in paraphrase, with a verdict on each.

---

## 1. The official listing

Pages: <https://superteam.fun/earn/hackathon/long-tail/> (hub) and
<https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data> (Analytics track).
Both render their rules with JavaScript; they were read in a browser on Dec 4.

- **Tracks.** Five, with five winners each: Analytics, Data & Media; AI Agents; Consumer Apps; Trading &
  Financial Markets; Seeker Mobile Apps. The hub page totals $31,250 in USDC, CoinGecko API plans worth
  $90,432 and 8 Seeker phones ("$125,000+"). Some third-party summaries still give an older figure of four
  tracks and 20 winners; the live page says five and 25.
- **Analytics prizes.** 1st $3,000 USDC, 2nd $2,000, 3rd $1,250, each with a one-year Lite plan; 4th and 5th
  get a one-year Analyst plan and no cash. Places can go unawarded if nothing meets the bar.
- **Judging.** Five shared criteria: usefulness for a specific user next week; CoinGecko data driving the
  product; end-to-end execution a judge can run from the README; meaningful Solana use (on-chain data,
  wallets, payments, programs, Actions or Blinks); design and a clear 3-minute demo. The Analytics track
  adds its own lens: "is the insight original and accurate, and would people share it?"
- **Existing projects.** Only new work counts. An existing project may enter only with a new, clearly
  separate feature built from Dec 1, and the README must describe it. The hub FAQ says the same: an
  extension must spell out in its README what is new.
  TailDrop was started on Dec 2, so all of it is new work. The README should still say so in one line,
  as Mark-to-Exit's README does near the top (all of its code dates from Dec 1 on); that section
  belongs to the session that owns the README.
- **Submission.** Live app link, public repo, a demo video of up to 3 minutes, a README with setup steps,
  `.env.example`, "How CoinGecko API is used", "How Solana is used", 2 to 4 screenshots, and CoinGecko
  attribution wherever its data is shown. Leaked keys or fabricated results disqualify. One project per track.
- **Track fit.** The listing's own rule of thumb: if people mainly read what it produces, enter Analytics.
- **Scale.** The Analytics listing showed **105 submissions** on Dec 4 with 11 days left.

---

## 2. TailScout (CrypJoHub/tailscout, AI Agents track)

Repo <https://github.com/CrypJoHub/tailscout>, live <https://tailscout-tau.vercel.app>. Plain Node, no
dependencies, CoinGecko onchain (GeckoTerminal) endpoints, still changing daily (the last 50 commits are all from Dec 4).

Do not confuse it with **zynthlabsio/tailscout**, a different "TailScout" (AI Agents) by Zynth Labs, the
team behind TailBack. That one anchors a digest hash per research cycle in a Solana devnet memo.

| Review claim | Verdict | Evidence |
|---|---|---|
| 100-point rubric in `src/score.js` | **Correct** | `score.js:5-9` lists the five parts |
| Liquidity 30 by reserve thresholds ($250K+ 30, $100–250K 25, $50–100K 19, $20–50K 12, $5–20K 6) | **Correct** | `score.js:26-30` |
| Volume momentum 25 | **Correct**, with a detail | `score.js:38-50`: turnover (24h volume / liquidity × 6, capped at 15) plus up to 10 for a "two-sided" buy/sell ratio. The ratio counts **transactions**, not volume (`coingecko.js:91`) |
| Stability 20, but at most 17 is ever awarded, so the top score is 97 | **Correct** | `score.js:55-62`: starts at 10; 24h moves of 1–5 % give 17, the maximum branch. 30 + 25 + 17 + 15 + 10 = 97 |
| Age 15, market size 10 | **Correct** | `score.js:72-77`, `score.js:85-88` |
| Holder-concentration penalties −5 / −12 | **Correct** | `enrich.js:23-30` (top-10 holders > 40 % → −5, > 60 % → −12; pools labelled LP excluded, `coingecko.js:154-160`) |
| "Liquidity" is a real exit measure | **Not claimed by the review, but worth stating** | `liquidityUsd = reserve_in_usd` (`coingecko.js:80`): the whole pool's reported reserve, both sides, before any withdrawal. This is exactly the number TailDrop shows can mislead (BMT/USDC and FLOAT/SOL: about $100K each, Q 1 vs 27 in the Dec 3 panel) |
| Keyword-based natural-language filters in `ask.js`; "safe" = score ≥ 70; "deep" = ≥ $100K liquidity | **Mostly correct** | `ask.js:140` ("safe" → 70). The $100K floor comes from the word stem "liquid" (`ask.js:144`), not from "deep": "deep liquidity" works, "deep" alone does nothing |
| Unrecognised words | **Not in the review** | Silently ignored by design (`ask.js:9-10`); the UI shows only the criteria understood |
| Template explanations in 25 languages, no LLM | **Correct** | 25 locale blocks in `src/i18n.js`; `explain.js:4-7` says the sentences are built from score reasons and flags, with an LLM layer left for later. No LLM client anywhere in `src/` or `api/` |
| Guardian watchlist alerts | **Correct** | `guardian.js:82-90` (absolute risks: score < 35, liquidity < $20K, top-10 > 60 %) and client-side change warnings against a baseline stored at star time, first poll silent, browser notification if granted (`public/index.html:949-1021`). Up to 25 pools (`guardian.js:93`), rechecked every minute |
| Enriches only top candidates, so scores rest on uneven evidence | **Correct** | `enrichTop` (`enrich.js:39-46`) enriches 10 of the feed's 25 cards (`feed.js:57`), 8 in Fresh, 10 or 30 in Ask (`ask.js:263-269`). Unenriched tokens never get the holder penalty, so two tokens with the same concentration can differ by up to 12 points depending on rank |

**What it is good at:** a fast, explainable screener with a working watchlist and plain-language
search. **What it does not measure:** whether an exit actually fills; who provides the liquidity.

---

## 3. TailBack (zynthlabsio/tailback, Trading track)

The review could not find the source. It is public: <https://github.com/zynthlabsio/tailback>
(one commit, Dec 2), site <https://zynthlabsio.github.io/tailback/>, demo video
<https://www.youtube.com/watch?v=yDmX4PVxtLA> (not watched for this note).

| Review claim | Verdict | Evidence |
|---|---|---|
| Backtests 4 strategies: buy-and-hold, Donchian breakout, RSI mean reversion, liquidity-filtered DCA | **Correct** (three rules plus the buy-and-hold benchmark) | `src/engine/strategies.mjs:67` (buy & hold), `:98` (breakout, 20/10-day channel, `:101-102`), `:192` (RSI 14, buy ≤ 30, sell ≥ 55, `:196-197`), `:264` (DCA, $250 every 7 days, `:267-268`) |
| "Liquidity-filtered" DCA | **Misleading name** | It filters on **volume**, not liquidity: a buy is skipped unless the day's volume is at least the median of the previous 14 days (`strategies.mjs:257-295`). Pool reserve is only a universe gate (≥ $25K, `universe.mjs:30`) |
| 16 tokens | **Correct for the published run** | `docs/sample-run/summary.json`: 16 tokens, run `20261202-2113`. The universe is rebuilt each run (up to 40 candidates, pool age ≥ 60 days, ≥ 60 daily candles: `universe.mjs:30-32`, `run-backtests.mjs:24`), so the count is not fixed |
| Fixed 25 bp fee and 50 bp slippage per side | **Correct** | `strategies.mjs:19` and `:22-26`; the same cost applies to $250 and $10,000 trades, in any pool |
| Result hashes anchored in Solana devnet memos | **Correct** | `src/chain/anchor.mjs:1-35`: SHA-256 of the published `runs.json` in a memo `tailback:<runId>:<sha256>`; refuses mainnet (`:77-79`); the keypair is read from a local file. The sample run carries a devnet signature |

**Why the fixed cost matters:** a 75 bp round number is plausible for a deep pool and far off for a
thin one. On the Dec 4 live reads used in TailDrop's screenshots, a $2,000 FLOAT sale cost a modelled
1.99 % all-in (2.7× the fixed 0.75 %), 2.83 % after the worst two withdrawals, and BMT's sale does not
fill at all after one withdrawal. A fixed percentage cannot express "does not fill".

---

## 4. Other public Long Tail entries

GitHub search on Dec 4 found about 40 public entries; most of the 105 Analytics submissions are not
findable this way, so this is a sample, not a census.

**Nearest neighbours to TailDrop (exit size, slippage, liquidity risk):**

| Project | Track | What it measures | Difference from TailDrop |
|---|---|---|---|
| [arifintahu/mark-to-exit](https://github.com/arifintahu/mark-to-exit) | Trading | What a full sale of a wallet or Squads vault returns, and days to exit | Depth from CoinGecko's `cost_to_move_down_usd` (2 % depth summed over Solana DEX markets); haircut linear in size, worst case 2× base, no number beyond 2× depth (`src/engine/slippage.ts`). Validated against Jupiter quotes. Nothing about who provides the liquidity or what happens if they leave. The closest idea to TailDrop's, and well executed |
| [yufulove/tailguard-solana-quant](https://github.com/yufulove/tailguard-solana-quant) | Trading | Slippage-aware backtests, LP VaR, guarded Jupiter links via Actions/Blinks | Constant-product impact from `reserve_in_usd`; treats every pool as x·y = k |
| [wwwaang3/tailback-solana-quant](https://github.com/wwwaang3/tailback-solana-quant) | Trading | Survivorship-free backtests, CLMM range planner, "max safe clip" sizing | Same constant-product approximation; the "max safe clip" is the nearest cousin of executable depth, but with no LP stress |
| [xdrmotivation-sketch/gecko-lp-planner](https://github.com/xdrmotivation-sketch/gecko-lp-planner) | Trading | LP fee yield and impermanent loss across DEXes | The LP's view, not the seller's |
| [LeBongo420/token-health](https://github.com/LeBongo420/token-health) | Analytics | Plain-English token health check, launch survival | Its sell estimate treats the deepest pool as a 50/50 pool (its README says so) |

**Common Analytics themes:** launchpad survival studies (at least four, following the listing's own idea
list), narrative or sector rotation trackers (three or more), daily recap generators, "radars" and
dashboards over trending pools, tokenized-stock premium trackers, and embeddable charts.

**Finding.** No public entry found measures an exit conditioned on LP withdrawals, reads DLMM bins
directly, or names the wallets an exit depends on. Every exit or slippage estimate seen uses either the
reported pool reserve with a constant-product formula or CoinGecko's 2 % depth figure. That supports
TailDrop's claim to an original insight under the Analytics lens. It does not prove no private
submission does the same.

---

## 5. Ideas worth borrowing, and what was built

| Idea | From | Status in TailDrop |
|---|---|---|
| A watchlist that rechecks and notifies | TailScout Guardian | **Built: Exit Monitor** (`#/monitor`). It watches an execution requirement, not a price: pool + sale size + max average discount + "must survive any k withdrawals" (met ⇔ Q > k). Status met / breached / unknown, with margin, Q, stressed depth, critical wallet, next lock release, and the read's time, slot and source. Alerts: breach and recovery, Q falling (e.g. 27 → 9), stressed depth falling by ≥ 10 / 25 / 50 %, critical wallet changing, a Q-lowering lock releasing within the window. First read is silent (as Guardian's is); stale reads (two missed checks, at least 15 min) show as unknown and raise nothing; the same read is never evaluated twice; each alert key has a 6 h cooldown, shared across open tabs through localStorage. Browser notifications only after opt-in. Scope note on the page: checks run only while it is open; modelled, not a forecast |
| Plain-language search | TailScout Ask | **Built: Ask the panel**, on the monitor page. A deterministic parser for phrases like "sell $5k within 3% surviving 2 withdrawals" or "pools where one wallet breaks a $2k sale", plus reserve, LP-count and quote-token filters. Unlike Ask TailScout it lists every word it did not use, as filler or as ignored, and states every default. The panel holds one scenario ($2,000 within 5 %); for other scenarios, monotonicity (depth grows with the discount, shrinks with each withdrawal) settles some pools exactly and the rest are shown as "requires a live scan" with a link, never guessed |
| A fixed slippage assumption | TailBack | **Built as a contrast: cost realism**, on each watch card. TailBack's 50 bps slippage + 25 bps fee per side (0.75 % all-in; 0.50 % on the price-impact basis) against TailDrop's modelled average discount for the same sale, now and after the worst k withdrawals, in percent and in dollars, with "does not fill" where that is the answer |
| On-chain commitments of published results | TailBack, Zynth TailScout | **Designed, not built** (section 6). Needs a funded keypair, which is the user's decision |
| "All code written from Dec 1" in the README | Mark-to-Exit | **Suggested** to the README owner (section 1) |
| Validation against an aggregator's quotes | Mark-to-Exit | TailDrop already checks against Meteora's own SDK quote engine for the pool. A Jupiter cross-check would be a different claim (best route, not this pool) and is not proposed |
| 25 languages | TailScout | Not borrowed: large surface, little effect on the Analytics lens |

Screenshots (Dec 4, local server, live reads): `docs/screens/monitor-watches-dark.jpg` (two watches,
a breached and a met requirement, and a Q-fall alert from the panel's 27 to a live 9),
`docs/screens/monitor-ask-light.jpg` (a phrase with an ignored word and pools that need a live scan),
`docs/screens/monitor-375-light.jpg` (phone width), `docs/screens/monitor-pool-watch-link-dark.png`
(the "Watch this sale" link on a pool page). The alert in the first one was set up by giving the watch
the Dec 3 panel's Q (27, same $2,000 / 5 % sale) as its previous reference, then checking live.

### Suggested lead line (for the homepage owner)

> A token can have $100,000 in liquidity and still depend on one wallet for your exit.

Backed by the Dec 3 panel (191 pools, $2,000 within 5 %): of the 78 pools whose CoinGecko-reported
reserve is at least $100K, 22 have Q = 1 (one withdrawal breaks the sale) and 3 more already fail with
every LP present. The largest is CTM/SOL: $1.8M reported reserve, Q = 1. BMT/USDC and FLOAT/SOL,
about $100K each, have Q 1 and 27 in that cycle.

---

## 6. Design: on-chain hash commitments (not built)

**Goal.** Make TailDrop's published numbers tamper-evident in time: anyone can check that a panel or an
Exit Certificate existed, byte for byte, at a given slot.

**What to hash.** Already-canonical artefacts, so nothing new needs defining:
- each Exit Certificate (its sha256 digest is already computed and shown, e.g. `certificateDigest` in
  `examples/*/manifest.json`);
- each collector panel file (`reports/panel-latest.json` and the per-cycle files), sha256 of the exact bytes;
- optionally, a daily Merkle root over every certificate issued that day, so one memo covers many.

**Memo format.** `taildrop:v1:<kind>:<id>:<sha256-hex>`, e.g. `taildrop:v1:panel:2026-12-03T19:30Z:<hash>`,
sent with the SPL Memo program. One memo per collector cycle (every 30 min) is 48 transactions a day.

**Cluster.** Devnet is free but makes no promise to keep history (devnet ledgers have been reset), so a
devnet anchor is a demo, not an archive. Mainnet costs the base fee (5,000 lamports per signature) plus
any priority fee: roughly 0.00024 SOL a day at 48 memos. Recommendation: mainnet, with a daily Merkle root
if cost or noise matters.

**Key custody.** A dedicated keypair holding only a few cents of SOL, created and funded by the user,
stored outside the repo (path in an env var, never committed, never logged), used only by the collector
host. Losing it loses nothing but future anchors; leaking it risks only its balance.

**Verification.** A script (`scripts/verify-anchor.ts`) fetches the transaction by signature, reads the
memo, recomputes the file's sha256 and compares; the page links the transaction on a Solana explorer.

**What it proves, and what not.** It proves a file existed unchanged no later than a slot. It does not
prove the numbers are right (the certificate's offline re-derivation does that), nor that unfavourable
results were not left unpublished, unless every cycle is anchored on a fixed schedule; gaps in the
schedule are then visible.

**Without a keypair.** Git history and the deployed site already timestamp results, more weakly
(force-push can rewrite). That is the status quo.

**Decision for the user:** whether to create and fund a keypair, and mainnet or devnet.
