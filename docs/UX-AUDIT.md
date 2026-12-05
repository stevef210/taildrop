# TailDrop UI/UX audit: a judge's first visit

Audited on Dec 5, 2026 against the live site (https://taildrop-vlsp.onrender.com, build `a0787db`, the same as `main`) at 1280 px and 375 px, in light and dark. Every route was clicked through in a browser. Screenshots are in [`docs/screens/ux/`](screens/ux) (`audit-*.png`; `audit-after-*` show this branch's fixes on a local build). Quotes are the exact on-screen text.

This branch fixes the small things in files no other session owns (Monitor, the Method page, `web/index.html` meta tags, README). Everything else is a recommendation for the owner named in section 8.

---

## 1. Executive summary

TailDrop's idea is strong and original: *how many LP wallets have to leave before your sale no longer fits?* It is exact, verified, and has a shareable "the usual test gives the opposite answer" story. The interface hides it. A judge opening the site sees a research notebook: slot numbers, commit hashes, certificate digests, `npx tsx` commands, ε and k, "TailFact", "HHI", "SDK verified" badges on every card. The same Q appears 3 or 4 times on one screen, and four nav destinations compete with eight pool tabs. The CoinGecko integration, a scored criterion, is mostly invisible on the pages a judge will open: the recorded demo pools and the homepage panel show "—", "unavailable" or "withheld" wherever CoinGecko data would be.

**The 10 highest-impact issues, ranked** (impact on the judging criteria × how many judges hit it):

| # | Issue | Where | Owner |
|---|---|---|---|
| 1 | **CoinGecko looks absent on every demo path.** On recorded pools the sidebar shows `CoinGecko reserve —` and `24h volume —`. The Market & venues tab shows four cards reading **"unavailable"** (Holders, GT Score, CEX −2% depth, Holder value). The homepage table's Reserve column is all "—". Monitor showed "Reported reserve —" on every row (fixed here). The only positive CoinGecko signals are a small "Powered by CoinGecko API" pill and grey footnotes. "CoinGecko data at work" is a judging criterion. | home, pool (recorded), Monitor | foreman + pool page |
| 2 | **The first demo pool is "BTC / SOL", and it is not Bitcoin.** The ticker says `BTC $0.00154`, which reads as a data bug. CoinGecko has no coin for this mint (`/api/asset-tags`: "Not on CoinGecko"). "OPENAI / USDC" (demo) and "tOpenAI / USDC" (ticker) are two different tokens. Only the Method page explains this. | home demo pools, ticker | foreman (pick demo pools) + homepage |
| 3 | **The answer is repeated, not explained.** On the KLED pool page above the fold, `8` appears 3 times ("Exit Quorum · 8", "Survives any 7 modeled wallet withdrawals", tile "8 LP wallets could stop this sale"), `$6,361` twice and `$9,303` twice. "Survives any 7 LP wallets leaving. The worst 8 together stop it." is said three ways. Meanwhile *why it matters* (what happens to a seller) is never said in plain words. | pool Overview + sidebar | pool page |
| 4 | **Engineering provenance is shown first.** The recorded banner opens the pool page with `npx tsx scripts/verify-certificate.ts examples/kled-sol/certificate.json`, and on a phone it takes the whole first screen (audit-pool-kled-recorded-375-light.png). Demo cards print `slot 477,149,790 · v1.0.0 9bf4372 · cert 640ed86e`. Discoveries print "Exit Certificate sha256 c39a0510e7…". Every discovery card carries "Underlying execution model: SDK verified". | home, pool, Discoveries | homepage + pool page |
| 5 | **There is no answer to "why not DexScreener / Birdeye / GeckoTerminal / Bubblemaps / RugCheck?"** None of them is named anywhere in the UI. The difference is TailDrop's main pitch: they show *how much* liquidity there is and *who holds the token*, while TailDrop shows *who can pull the liquidity your sale needs*. Today it is only implied, through "the usual stress test". | homepage hero | homepage |
| 6 | **The search box fails on a token address, which is the most natural input.** Pasting a mint (USDC `EPjFWd…`) shows the full pool page chrome with the "Meteora DLMM" pill, then the raw error **"Invalid account discriminator"**. An invalid string renders the whole pool layout (tabs, scenario, "Exit Quorum —") around "Not a Solana address". The search placeholder says pool address, but the error says "Paste a pool or token address". | header search → pool route | homepage/nav (search) + pool page (error state) |
| 7 | **"Watch this sale" looked broken** (fixed on this branch). From a pool page it landed on the Monitor top, under a full screen of "Ask the panel", with "Watches 0 of 12 · No watches yet" at the bottom. The prefilled form was below the fold and needed another click. | pool → Monitor | Monitor (fixed) |
| 8 | **Too many destinations with no clear first step.** On desktop, the homepage above the fold offers: the green CTA, "Ask in plain words", 4 demo cards × 3 links (name, Recorded, Live), "See the evidence", the featured card title, the search box and 4 nav items. Phone shows the same, after a 4-row data strip (Powered by / Venue / Solana RPC / Network slot) that takes about 140 px. | homepage, header | homepage/nav |
| 9 | **Jargon before definitions.** Visible on first screens: "Exit Quorum", "LP", "DLMM", "k", "ε", "HHI 683", "bin step 50 bps", "all-in (impact + fees)", "Reference: pool spot", "protected quote inventory across the 9 permitted bins", "TailFact", "R7 $2,103 R8 $1,822", "controllers", "witness", "Filler" (fixed). See the glossary, section 6. | everywhere | all owners |
| 10 | **Numbers disagree across one visit.** KLED shows Q 8 (recorded, Dec 4 17:39) on the homepage and pool page, Q 6 on its share card (`/og/…`, panel Dec 3 19:30), and Q 5 on Analyze live (Dec 5). BTC/SOL shows Q 1 on its demo card and "Q 3, stress test says > 10" in the ticker. Each number is time-stamped, but a judge sees contradictions. Analyze live also briefly said "This sale already survives any 5 withdrawals" next to Q 5 (section 5, B4). | home, ticker, share cards, pool | foreman (refresh recordings and panel together) + pool page |

**What works and must be kept:** the headline idea ("Same headline liquidity. Very different exits."), the featured KLED card's **$4,060 "sale survives" vs $1,822 "sale fails"** pair (the best single visual on the site), the depth curve against the stress test, the share card PNGs (`/og/…`, "6 vs 10+"), the Exit Certificate, Strengthen's "$100 fixes it", Exit anatomy's "29 of 2.56 billion" failing combinations, and the recorded/live split, which makes the demo instant. Live analysis is fast once the server is warm: `/api/pool` took 4.4 s for KLED and the full page about 5 s.

---

## 2. First-time judge test

Method: I opened each page cold and read it as a judge who knows DeFi but not TailDrop. I scored what that judge can answer after 5 s (above the fold, no scrolling), 30 s (one scroll and skim) and 3 min (clicking around).

Scale: **0** no answer, **1** hinted at, **2** answered but costs effort, **3** clear.

### Desktop 1280 (light and dark score the same; dark adds nothing and loses nothing)

| Question | 5 s | 30 s | 3 min | Text that helps (+) or hurts (−) |
|---|---|---|---|---|
| What problem does it solve? | 2 | 3 | 3 | + "TailDrop shows how much of a token you can sell, and how that changes when liquidity providers withdraw." − The headline "Same headline liquidity. Very different exits." is clever but abstract: "exit" for "sell" is insider language. |
| How is it different from DexScreener, Birdeye, GeckoTerminal, Bubblemaps, RugCheck? | 1 | 1 | 2 | + "Ranking LPs by how much liquidity they hold says this sale survives 8 withdrawals. It doesn't" (differs from *a stress test*, not from the tools a judge knows). − No competitor or category is named anywhere. |
| Why does the math matter? | 1 | 2 | 3 | + "$4,060 sale survives / $1,822 sale fails". + "Concentration doesn't explain it: 60 wallets, the largest holds 13%." − "TailDrop proves it from every Meteora DLMM position on Solana" asserts rather than shows; "exact", "certificate" and "SDK verified" are trust words without a stake attached. |
| Why does the CoinGecko integration matter? | 0 | 1 | 1 | − Only "Powered by CoinGecko API" (the data strip) at 5 s. At 30 s: "191 Meteora DLMM pools CoinGecko listed by 24 h volume" in 12 px grey, then "CoinGecko reserves not shown after 24 h". At 3 min, on a recorded pool: `CoinGecko reserve —`, Market tab "unavailable" ×4. The one strong sentence appears only on a **live** pool: "COINGECKO VS THE EXIT CoinGecko reports a $107.2K reserve for this pool. 6.13% of it is sellable within 5.0% now". |
| What can a user accomplish? | 1 | 2 | 2 | + Search "Analyze a Meteora DLMM pool address". − It assumes the judge has a pool address (they won't; they have a token name). − "Watch this sale" and "Ask in plain words" are not explained as jobs ("get alerted when…", "find pools where…"). |
| Where to go next? | 2 | 2 | 2 | + The big green CTA. − At least 8 competing links above the fold; "Demo pools" with Recorded/Live chips needs its own legend: "RECORDED one committed read: opens instantly, never changes, certificate verifies offline. LIVE the same pool read from Solana now." |
| **Total (of 18)** | **7** | **11** | **13** | |

### Phone 375 (light and dark)

| Question | 5 s | 30 s | 3 min | Notes |
|---|---|---|---|---|
| Problem | 1 | 3 | 3 | The data strip takes 4 rows (about 140 px) before the logo; the headline starts at about y = 290. |
| Different | 0 | 1 | 1 | The featured card starts below the first screen. |
| Math | 0 | 2 | 2 | The pool page puts the Q numeral at about y = 700 of 812, under the recorded banner's CLI command. |
| CoinGecko | 0 | 0 | 1 | The data strip shows "Powered by CoinGecko API", but it reads as chrome. |
| Accomplish | 1 | 1 | 2 | The ranking table scrolls sideways: only Pool and Exit Quorum show, and "Sellable now" is clipped (audit-home-375-light-full.png). |
| Next | 1 | 2 | 2 | Demo pools and Discoveries are folded into `<details>`, which is good. |
| **Total** | **3** | **9** | **11** | |

**Reading:** the 30-second story works on desktop if the judge reads the featured card. Differentiation and CoinGecko are the weakest answers at every timescale, and those are exactly the "originality" and "CoinGecko data at work" criteria.

---

## 3. Research findings

### The hackathon brief (CoinGecko Long Tail: Analytics, Data & Media)
Source: [Superteam Earn listing](https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data/), read Dec 5. It showed 135 submissions; winners are announced Dec 22.

- Five unweighted criteria: **Usefulness** ("Would someone use it next week?"), **CoinGecko data at work** ("the data drives the product"), **Execution** ("a judge can run it from the README"), **Solana integration**, **Design and demo** ("clear UX and a clear 3-minute story").
- Track lens: whether the insight is original and accurate, and whether people would share it. The listing also says "Show what the numbers mean, not just the numbers."
- Required: CoinGecko data attributed wherever shown, a README with "How Coingecko API is used" and "How Solana is used" sections, and 2–4 screenshots.
- **Implication:** every CoinGecko figure that shows "—" on a demo path costs points directly, and so does every bare number shown without its meaning.

### How clear financial and analytics interfaces work
- **Progressive disclosure.** Defer advanced or rarely used features to a secondary screen, which makes an application "easier to learn and less error-prone" (Nielsen 2006, via [NN/g](https://www.nngroup.com/articles/progressive-disclosure/) and [IxDF](https://ixdf.org/literature/topics/progressive-disclosure)). Dashboards: summary on the first page, more functions on the next, deep dives beyond ([Qlik's DAR pattern](https://community.qlik.com/qlik-blogpost/3059)). TailDrop does the opposite: provenance (slot, commit, certificate digest) sits at the summary level.
- **Inverted pyramid and scanning.** Readers fixate on the first two words of a line and the left edge, so start headings and sentences with the information-carrying words ([NN/g, F-shaped pattern](https://www.nngroup.com/articles/f-shaped-pattern-reading-web-content/)). Here, "Recorded read of KLED / SOL. Read from Solana on Dec 4, 17:39 UTC (slot …)" spends its first words on provenance.
- **Nielsen heuristics** ([NN/g, 10 heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/)):
  - *Match between system and real world*: "ε", "k", "R7", "controllers", "permitted bins" are system words.
  - *Recognition rather than recall*: the Q band colours (red → blue) and the Recorded/Live chips need a legend the reader has to remember.
  - *Error prevention*: the search accepts any string and fails after navigating.
  - *Aesthetic and minimalist design*: repeated Q, badges on every card.
- **Object-oriented UX (ORCA: objects, relationships, calls-to-action, attributes)** models the product around the user's objects before the screens ([LogRocket](https://blog.logrocket.com/ux-design/object-oriented-ux-ooux/), [InfoQ with Sophia Prater](https://www.infoq.com/podcasts/object-oriented-ux-sophia-prater/)). TailDrop's real objects are **Pool**, **Sale** (size + tolerance) and **LP wallet**, plus the **Answer** (Q, depth, the fix). Today "Discovery", "TailFact", "Market insight", "Demo pool" and "Recorded read" are five more objects that are really *views of a Pool answer*. That is why the sessions consolidating Discoveries into pool pages are right.
- **Card sorting** shows how users group these concepts ([Yale usability](https://usability.yale.edu/ux/plan/establish-structure-findability/card-sorting)). With no time for a study, the closest proxy is the competitors' grouping: token or pool first, then risk signals in a side panel.

### What crypto products do on landing and token pages
- **DexScreener** pair pages: chart first (TradingView), with a side panel of price, liquidity, FDV, volume by 5m/1h/6h/24h and transactions; trades below ([DexScreener docs](https://docs.dexscreener.com/llms-full.txt), [TradingView blog](https://www.tradingview.com/blog/en/dex-symbol-pages-get-upgraded-with-more-data-53440)). The lesson: one hero visual, numbers in a compact side panel, and no provenance in the main flow.
- **GeckoTerminal**: the GT Score sits in the right sidebar's market stats, with components (pool, transactions, creation, info, holders) behind it. Locked liquidity % and top holders are risk signals beside the score ([GeckoTerminal scam-pool guide](https://www.geckoterminal.com/features/how-to-spot-a-scam-pool-before-you-trade), [CoinGecko changelog](https://docs.coingecko.com/changelog/onchain-token-top-holder-address)). The lesson: one score, then its breakdown on demand. TailDrop's Q is a natural "score" to show the same way: big, with "what it means" one line under it.
- **RugCheck**: one 0–100 score with a plain label (Good / Warning / Danger), then the list of risks found ([DEXTools RugCheck tutorial](https://www.dextools.io/tutorials/how-to-use-rugcheck-solana-token-risk-tutorial-2026)). The lesson: a **plain verdict word** beside the number. TailDrop has "Survives any 7…" but no verdict word such as "Fragile", "Thin" or "Solid".
- **Bubblemaps**: a single signature visual (bubbles = holders, colour = linked clusters), and the LP wallet is hidden by default ([Bubblemaps wiki](https://wiki.bubblemaps.io/bubblemaps-v2/how-does-it-work), [Bubblemaps blog](https://blog.bubblemaps.io/what-is-bubblemaps-the-visual-onchain-analytics-tool-explained/)). It is recognizable and shareable because of one picture. TailDrop's equivalent is the "largest 8 leave $4,060 / the right 8 leave $1,822" pair, or the depth curve: make that the brand image.
- **Glassnode Studio**: every metric shows its latest value and links to a metric guide, the canonical description, so the explanation is a link and never inline ([Glassnode docs](https://docs.glassnode.com/guides-and-tutorials/metric-guides)). The lesson: Method should be TailDrop's "metric guide", one click from every number, and not repeated on every page.
- **Hackathon judging practice**: the demo video is usually what judges review first; judges may not be deep engineers, so a clear, working demo beats invisible sophistication; test the whole flow end to end ([Colosseum workshop notes](https://blog.colosseum.com/perfecting-your-hackathon-submission/), [Solana Compass, Superteam tips](https://solanacompass.com/learn/Superteam/5-pro-tips-to-win-the-solana-hackathon)).

---

## 4. Site-wide inventory

Classification: **K** keep · **S** simplify · **R** relocate to pool pages · **M** move to internal (Method) · **C** consolidate · **X** remove.

### Global (every route)
| Element | Class | Note |
|---|---|---|
| Data strip: Powered by CoinGecko API · API tier pro · Venue Meteora DLMM · Solana RPC mainnet.helius-rpc.com · Network slot | S | Keep "Powered by CoinGecko API". RPC host, API tier and slot are operator info: move them to Method or a status popover. On a phone the strip is 4 rows. |
| Header: logo + "Exit Quorum analytics", nav (Market scan, Discoveries, Method, Monitor), search | S | Nav label "Monitor" vs footer "Exit Monitor" vs H1 "Exit Monitor"; "Market scan" vs the breadcrumb "TailDrop". Rename "Method" to "How it works". |
| Search "Analyze a Meteora DLMM pool address" | S | Accept a token mint or symbol and resolve it to its pools (a CoinGecko `/tokens/{mint}/pools` lookup already exists for Market & venues); validate before navigating. |
| Theme toggle | K | Works; persists in `localStorage`. |
| Ticker (Market insights, 16 items, prev / pause / next / hide) | S | All controls work. It repeats panel numbers that disagree with the demo cards. Its "BTC $0.00154" looks like an error. It covers the page bottom on every route. Show it on the homepage only, or drop it. |
| Footer (Explore, Data sources, Disclaimer) | K | |
| `document.title` | S | Identical on every route ("TailDrop — Exit Quorum analytics…", now "TailDrop — Can you still sell if the LPs leave?"). Pool pages should be titled "KLED / SOL · Exit Quorum 8 · TailDrop". (Owner: whoever owns `App.tsx` routing.) |

### `#/` homepage (owner: ux-home-nav)
| Element | Class | Note |
|---|---|---|
| H1 "Same headline liquidity. Very different exits." + subline | K / S | Keep the subline, lead with it. Add one line naming what others show ("DexScreener and GeckoTerminal show how much liquidity a pool has. TailDrop shows how many wallets can take it away from your sale."). |
| "Exit Quorum = …" definition + "How it's computed" | K | Good. |
| Green CTA "See why the usual stress test says KLED / SOL survives 8 withdrawals…" | S | 22 words. Try "See a pool the usual check gets wrong →". |
| "Ask in plain words" | R | It goes to Monitor. Either inline a single query box on the homepage or drop it from the hero. |
| Demo pools (4 cards: name, Q, provenance line, Recorded / Live) | S | Remove the slot, commit and cert line. Replace BTC / SOL (not Bitcoin, not on CoinGecko). Explain Q on the card ("8 wallets"). |
| Featured discovery card | K | The best element on the site. Remove the "Underlying execution model: SDK verified" badge and the "RECORDED / slot / certificate" footer. |
| Panel headline "49 pools can't take a $2,000 sale within 5%…; 52 more lose it to one wallet's withdrawal" + provenance line | K / S | A strong fact. Cut the grey provenance line to "191 long-tail Solana pools found via CoinGecko · Dec 3". |
| Recorded 191 / Live scan new toggle | S | "Live scan" is RPC-heavy and slow; keep it, but behind "Explore". |
| Q band tiles (49 / 52 / 30 / 30 / 30) | K | They filter the table. On a phone they read "Q 0", "Q 1" with no words. |
| "The usual largest-LP stress test: 40 confirmed disagreements…; 26 unresolved…" + "See them" | S | "40 of 142 pools: the usual test is wrong" is enough. "See them" works. |
| "Explore all 191 pools →" + ranking table + views (Most withdrawal-dependent / Stress test is wrong / Reserve vs sellable) | S | The Reserve column is all "—" (CoinGecko withheld) and is still shown. The "Reserve vs sellable" view has no data when reserves are withheld: hide both. On a phone the table scrolls sideways. |
| Long grey footnote under the table ("Tagged tokens (66)… Pools that can take the sale now…") | M | About 400 px on a phone. |
| Discoveries cards (8) with Copy link / Copy for X, "Show all 130 TailFacts" | C / R | They are the 4 demo pools again. Being consolidated into pool pages by ux-pool-page. |
| "Market insights: one shareable fact per pool" (folded) | C | Same facts as the ticker and Discoveries. |
| "A matched pair: same reserve, same depth, different exits" (folded) | K / S | A great proof of the headline. Unfold it and put it right under the hero. Retitle it "Similar reserve, similar depth" (the depths differ by 11 %). |

### `#/pool/<address>?recorded=1` and live (owner: ux-pool-page)
| Element | Class | Note |
|---|---|---|
| Breadcrumb "Market scan › KLED / SOL" | K | While loading it shows the address `Diy8bJ…MsHyKv` as the title. |
| Recorded banner (provenance sentence + `npx tsx scripts/verify-certificate.ts …` + Analyze live) | S | One line: "Recorded Dec 4 · numbers frozen · [Analyze live]". Move the command to Verification. |
| Sidebar: avatar "KLE", name, "Meteora DLMM", "bin step 50 bps", Watch this sale | S | Drop "bin step". |
| Sidebar: "Snapshot slot … · every tab uses this read", "Reference: pool spot (+0.11% vs CoinGecko)", "all-in (impact + fees)" | M | Into an "About this read" disclosure. |
| Sidebar hero: "Exit Quorum · sell $2,000 within 5.0%", **8**, chip "Survives any 7 modeled wallet withdrawals", sentence, range bar "$6,361 after worst single-wallet withdrawal · 68.4% retained · $9,303 now" | K / C | The right hero. The sentence repeats the chip: keep one. Add a verdict word. |
| Scenario card (Sell, Sale size, Max average discount, Advanced: Reference price, Discount measures, Verify against Meteora SDK) | K | On recorded reads it is disabled, with "fixed in the recording". |
| CoinGecko reserve / 24h volume / price | S | On recorded reads these show "—". Show "withheld after 24 h · see live" or hide. |
| Executable depth now / After worst single-wallet withdrawal / Largest sell-side liquidity removed "overstates by 34.6%" / "Liquidity providers (by wallet) 60 HHI 683" | C | Repeats the Overview tiles. Remove HHI from the summary. |
| Tabs: Overview, Strengthen, Verification, "DEEPER ANALYSIS", Who holds the exit, Exit anatomy, Sensitivity, What changed, Market & venues (+ "›" scroller) | C | 8 tabs; at 1280 px "Market & venues" is hidden behind "›", and on the Market tab "Verification" is clipped to "fication". Suggest 4: **Overview · Who can pull it · Fix it (Strengthen) · Evidence** (Verification + What changed + Sensitivity + Anatomy as sections). |
| Overview: 3 tiles ($9,303 / $6,361 / 8) | X (dup) | Duplicates the sidebar. |
| Overview: "COINGECKO VS THE EXIT …" (live only) | K | Promote it to the hero. It is the CoinGecko story. On recorded reads it is replaced by "Use Analyze live to set this exit against the reserve CoinGecko reports". |
| Overview: Strengthen line, Verification badges row (Model exact / SDK verified / Decisive coalitions confirmed / Liquidity attributed / Certificate ↓ / Details →) | S | Show one "Verified ✓" with a popover. |
| Overview: "The usual stress test gives the opposite answer" callout | K | |
| Overview: depth chart, zoomed "k = 6–10" + full "All k = 0–25" | S | The chart labels "R7 $2,103 R8 $1,822" should read "after 7: $2,103". One chart with a zoom toggle. |
| Overview: TailFact card (TAILFACT · Small reinforcement · SDK-verified · Copy link · Copy for X), "Show 1 more TailFact" | S | Remove the "TAILFACT" kicker; keep Copy for X. |
| Overview: "The numbers behind it" table, Download Exit Certificate / Liquidity Passport | R | Move to the Evidence tab. |
| Strengthen tab | K / S | "Target: survive any k" offers 0–45 on live: list Q…Q+3 and "all". On recorded reads, "Target sale (USD)", "Max avg. discount ε (%)" and "Recompute all tabs" show although "This recorded read's scenario is fixed". |
| Verification tab | M | Keep for experts; one link from Overview. |
| Who holds the exit | K | The second-best visual (bins × wallets). |
| Exit anatomy | S | "29 of 2.56 billion" is shareable; "controllers", "Essential" need plain words. |
| Sensitivity (Q map grid) | S | A good heatmap; the 17-row grid of numbers is heavy on a phone. |
| What changed (Shapley attribution) | M | "Exact additive decomposition under the chosen model (Shapley over three state components)" is research language. |
| Market & venues | S | On recorded reads: "unavailable" ×4. Hide empty cards and say once that CoinGecko data is withheld on recorded reads. |

### `#/method` (owner: this audit, wording only)
| Element | Class | Note |
|---|---|---|
| TOC + 18 sections, 9,600 px desktop / 19,400 px phone | K | It is the right home for the depth. |
| Lead + Summary dl | S | **Fixed:** added "In plain words" first; the Summary's Question no longer uses q/ε. |
| "TailDrop Architect" | X | **Fixed:** "Strengthen". |
| Pool page tab list | S | **Fixed:** page order, and the missing Exit anatomy added. |
| "Is Q stable?" missing from TOC | S | **Fixed.** |
| CoinGecko section | S | **Fixed:** says recorded reads over 24 h withhold reserve and volume. |

### `#/monitor` (owner: this audit)
| Element | Class | Note |
|---|---|---|
| H1 Exit Monitor, lede, scope note | K | Lede de-jargoned ("a chosen number of LP wallets" instead of "any k"). |
| Ask the panel: input, 5 example chips, Read as / Assumed / Filler / Query, counts, table | S | **Fixed:** "Filler" → "Skipped"; parser note in plain words; the dead reserve example is hidden while reserves are withheld; the empty "Reported reserve" column is dropped; column names match the homepage. Remaining: "sell $5k within 3% surviving 2 withdrawals" returns 0 matches and 55 "require a live scan". Pick examples that return rows. |
| Add a watch form | K | **Fixed:** first and focused when arriving from a pool, and scrolls to the new watch. |
| Settings row (notifications, interval, depth drop, lock horizon, Check all now) | S | Fine for power users; could fold. |
| Watches list, Recent alerts | K | |
| Placement | R | Ask the panel is a cohort query. It belongs on the homepage or the ranking, not under "Monitor". |

### `#/discoveries` and permalinks (owner: ux-home-nav / ux-pool-page; being consolidated)
| Element | Class | Note |
|---|---|---|
| Index: 8 claims on 4 pools, each with "Covers the execution model only…", "Underlying execution model: SDK verified", "Exit Certificate sha256 …" | C | It is the demo pools a third time. |
| Permalink page: Claim, counterfactual table, "Why the methods disagree", peers, provenance, limitations, Copy permanent link / Copy latest link | R | A good evidence page. Make it a section of the pool page; keep the permalink route as a redirect. "CoinGecko reserve: withheld (CoinGecko data over 24 h old)" sits among the stats. |

### Duplicated content (same fact, many places)
- KLED "largest 8 leave $4,060 / right 8 leave $1,822" appears in: hero CTA, featured card, Discoveries featured, discovery permalink, pool Overview callout, Method, README. Fine as a story; trim the copies on the homepage.
- The 4 demo pools appear as: demo cards, Discoveries (8 cards), Market insights, ticker.
- Q on the pool page: sidebar hero, chip, sentence, Overview tile, Overview sentence.

### Inconsistencies
- **Names for one thing.** "Market scan" / "TailDrop" (breadcrumb) / "Market insights"; "Monitor" / "Exit Monitor"; "usual stress test" / "largest-LP stress test" / "largest-LP test" / "Largest sell-side liquidity removed"; "LP wallets" / "controllers" / "liquidity providers (by wallet)" / "addresses"; "Sellable now" / "Executable depth now" / "Depth" / "executable within 5%"; "withdrawals" / "exits" / "LPs leaving".
- **Number formats.** "$60.8K" vs "$107.2K" vs "$9,303" vs "$4,059.53" (Method); "5%" vs "5.0%" vs "5.00%" vs "5 %" (with a space, Monitor and Method); "Dec 4, 17:39 UTC" vs "2026-12-04 17:39:31 UTC" (Strengthen) vs "4 Dec 2026".
- **Capitalization.** Kickers in caps ("FEATURED DISCOVERY", "TAILFACT", "DEEPER ANALYSIS", "READ AS") next to sentence case; "Exit Quorum" capitalized as a proper noun everywhere (fine), "TailFact" coined.
- **Tone.** The hero is marketing ("Very different exits"); the next line is a proof ("checks it against Meteora's own quote engine"); the Overview is academic ("Exact additive decomposition…", "the linear program's dual bound matches the cost").

### Accessibility basics
- **Contrast:** measured text/background pairs pass WCAG AA in both themes (light `.faint` 4.95:1, `.src-tag` 4.91:1; dark `.faint` 5.62:1; Q tiles 5.45–9.07:1). Margins are thin in light mode for 11 px text (`.demo-prov`, `.src-tag`); 11–12 px is used widely, which is too small for dense numbers.
- **Focus:** no global `outline: none` on buttons or links (the browser ring shows); inputs swap the outline for a brand border plus a 3 px glow; custom rings on Q tiles, rows and ticker controls. OK.
- **Keyboard:** tabs are `role="tab"` buttons; the "›" tab scroller is a separate button. The search submits on Enter.
- **Alt text and names:** no `<img>` in the app (inline SVG with `aria-hidden`); icon buttons have labels ("Pause the ticker", "Switch to light mode"). Copy buttons have descriptive `title`s.
- **Motion:** `prefers-reduced-motion` respected for the ticker and Q tiles.
- **Screen readers:** many numbers carry their meaning only in `title` tooltips (demo Q "Exit Quorum for selling $2,000…", column definitions).

### Performance
- Main bundle 474 KB minified / 145 KB brotli; CSS 73 KB / 15 KB; tabs and Monitor are lazy chunks (5–35 KB each). Fine.
- Inter is loaded from Google Fonts as a render-blocking stylesheet: self-host it (`@fontsource/inter` is already a dependency).
- API when warm: recorded endpoints 80–200 ms; `/api/pool` live 4.4 s; `/api/context` 2.5 s; `/api/architect` 2.8 s; `/api/anatomy` 1.8 s.
- **Slow call:** `/api/asset-tags?pools=…` (homepage tags) took **30.9 s** once (uncached CoinGecko lookups). The homepage renders without it, but tag chips pop in late.
- Cold start: Render free tier, about 50 s per the README. A judge who clicks the link after a quiet spell sees nothing for close to a minute. Before judging, keep the instance warm or move to a paid instance (foreman).
- After a deploy, `/assets/<old-hash>.js` returns `index.html` with status 200 (the SPA fallback). A tab opened before the deploy then fails to lazy-load a tab chunk. This is a minor, rare failure: answer 404 under `/assets/`.

---

## 5. Broken interactions (with repro steps)

| # | Severity | Repro | Expected | Actual | Status |
|---|---|---|---|---|---|
| B1 | High | Header search → paste `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (USDC mint) → Enter | "That's a token. Its pools: …" or "Not a Meteora DLMM pool" | Pool page chrome with "Meteora DLMM" pill, all tabs, then **"Invalid account discriminator"** (audit-error-token-address-1280-dark.png) | **Fixed**: the server names what the address is (`src/address-kind.ts`); a token lists its Meteora DLMM pools from CoinGecko, with no pool layout (`web/src/NotAPool.tsx`) |
| B2 | Medium | Header search → type `notanaddress` → Enter | Inline validation in the search box | Navigates to `#/pool/notanaddress`, renders the full pool layout around "Not a Solana address…" (audit-error-invalid-address-1280-light.png) | **Fixed**: header search sends a name to the homepage finder (`#/?q=`); a malformed address gets a plain page without the pool layout |
| B3 | High | Any live pool page → **Watch this sale** | The watch is added, or the prefilled form is in view | Monitor top: Ask panel fills the first screen; bottom says "Watches 0 of 12 · No watches yet" (audit-monitor-watch-from-pool-1280-dark.png) | **Fixed** (audit-after-monitor-watch-from-pool-1280-dark.png) |
| B4 | Medium | KLED recorded → **Analyze live** → read the Overview within the first seconds | Strengthen line consistent with Q | Briefly "This sale already survives any 5 withdrawals." while the header says Q 5 / "Survives any 4"; corrects itself to "Survives any 4 withdrawals. To survive any 5…: at least $140" | **Fixed**: the Strengthen result is cleared when the read or scenario changes |
| B5 | Medium | Monitor → example chip **"over $100k liquidity that fails now"** | Matching pools | "0 match · 0 do not match · 191 outside the filters" (reserves withheld) (audit-monitor-ask-reserve-empty-1280-light.png) | **Fixed**: chip hidden while withheld; typed reserve conditions explain why (audit-after-monitor-ask-reserve-1280-light.png) |
| B6 | Low | Homepage → "Explore all 191 pools" | No empty columns | "Reserve" column, every cell "—" (commit fababd4 meant to hide it; still shown on the live homepage table) | **Fixed** (fababd4): the column is hidden while every reserve is withheld |
| B7 | Low | Homepage ranking view **"Reserve vs sellable"** while reserves are withheld | Hidden or explained | View offered with no reserve data | **Fixed**: the view is offered only when some pool has a reserve |
| B8 | Low | Pool page at 1280 → tab strip | All tabs visible | "Market & venues" hidden behind "›"; on the Market tab "Verification" clipped to "fication" (audit-pool-kled-market-1280-light.png) | **Fixed** by the 6-tab pool page: all tabs fit at 1280 |
| B9 | Low | Recorded pool → **Strengthen** | Read-only scenario | "Target sale (USD)", "Max avg. discount ε (%)", "Recompute all tabs" are shown, next to "This recorded read's scenario is fixed" | **Fixed**: a recorded read shows its sale as text; no fields or Recompute button |
| B10 | Low | Share a link to the site on X/Slack | A card | No og:/twitter: tags on `/` | **Fixed** (`web/index.html`, brand card `og-card.png`; `/p/<pool>` strips the defaults) |
| B11 | Low | Brand share card `/og/<unknown>` | Footer on one line | "Data: CoinGecko API" wraps under the URL (`og-card.png`) | **Fixed**: the credit never wraps (a long scenario is cut short); `og-card.png` re-rendered |
| B12 | Info | `/og/brand` | Brand card | 400 (the `:address` param guard rejects it). The brand card is reachable only through a valid address that isn't in the panel | Open (harmless now that `og-card.png` is static) |

Checked and working: theme toggle (persists); ticker previous / pause / next / hide; Q band tiles filter the table ("Filtered to Exit Quorum 1 · Clear"); "See them"; all 8 pool tabs on recorded KLED; Certificate ↓ (683 KB JSON) and Liquidity Passport (3 KB) downloads; Copy link / Copy for X ("Copied ✓"); Analyze live (≈5 s warm); Add watch (scrolls to the card after the fix); discovery permalink, Copy permanent/latest link; Method TOC buttons.

---

## 6. Glossary: jargon → plain words

| On screen | Plain words to use first (keep the term after it) |
|---|---|
| Exit Quorum, Q | "Wallets to stop your sale": how many LP wallets would have to withdraw before your sale no longer fits |
| LP, liquidity provider, controller | LP wallet: a wallet that deposited liquidity in the pool and can take it out |
| exit, exits | sale / selling (when it means the user's sale); withdrawal (when it means an LP leaving). Don't use "exit" for both |
| withdrawal budget k, "any k withdrawals" | "if 3 LP wallets withdraw" (use the number) |
| ε, max average discount, tolerance, "within 5%" | "at most 5% below the current price, on average" |
| executable depth, sellable now, depth, E_ε | "Sellable now": the largest sale that fits within your price limit |
| R_k, "R7 $2,103" | "Sellable after the worst 7 leave: $2,103" |
| worst case, worst coalition, witness set | "the 8 wallets whose withdrawal hurts this sale most" |
| largest-LP stress test, usual stress test, "Largest sell-side liquidity removed" | "the usual check: remove the biggest LPs" |
| model exact, SDK verified, protocol certified | "Checked against Meteora's own quote engine" (one badge; details in Evidence) |
| Exit Certificate | "Proof file: re-check this result offline" |
| Liquidity Passport | "Summary file for a listing or risk memo" |
| Strengthen, protected quote inventory, permitted bins, Architect | "Fix it: the least locked liquidity that keeps the sale working, and where to put it" |
| bin, bin step 50 bps, active bin | "price step" (hide bin step) |
| all-in (impact + fees), Discount measures | "Fees included" |
| Reference: pool spot / CoinGecko market price | "Price compared against: the pool's price / CoinGecko's market price" |
| HHI | "How concentrated LP ownership is" (or drop it: the point is that it doesn't explain Q) |
| TailFact, Market insight, Discovery | "Finding" (one word for all three) |
| Recorded read / Live | "Saved snapshot (Dec 4)" / "Live from Solana now" |
| collector panel, cycle | "the 191 pools we track, read every 30 min" |
| Exit anatomy, essential wallets, failing combinations | "How many groups of wallets could stop it, and which wallets they all need" |
| What changed, Shapley attribution | "Why it changed since the last read: price moved, fees, or LPs" |
| Filler (Monitor) | "Skipped words" (fixed) |
| modeled, modelled | one spelling: "modeled" (Monitor said "modelled"; fixed) |

---

## 7. Visual identity

**Where it reads as a generic AI dashboard:**
- **Card repetition.** Every element is a rounded 14 px card with a 1 px border: demo cards, discovery cards (8 identical), stat tiles, Monitor sections, method summary. With equal weight on every card, the eye has nowhere to land.
- **Badge confetti.** Pills for "RECORDED", "LIVE", "Meteora DLMM", "bin step 50 bps", "FEATURED DISCOVERY", "Underlying execution model: SDK verified", "TAILFACT", "SDK-verified", "Tokenized stock", "new", "Live price". Pills are status. When everything is a pill, nothing is.
- **Uppercase micro-kickers** ("DEEPER ANALYSIS", "STRENGTHEN", "VERIFICATION", "READ AS", "ASSUMED") over 11–12 px grey text: the house style of generated dashboards.
- **The layout is CoinGecko's coin page**, by design (`docs/BRAND.md`: "a thin global data strip… stat cards, pill tabs… coin-detail pool pages"). It is familiar, but it makes TailDrop look like a CoinGecko clone rather than a new lens. The brand rules forbid looking like a CoinGecko product.
- **The Q band palette** (red → orange → yellow → light blue → blue) is a generic heat scale with no tie to the brand green and lime.

**Distinctive assets to build on:**
- The **gecko tail / dropped tail** mark and the lime drop (#c8f25a). The share cards already use lime dots for "wallets that stop it" and grey circles for "the usual test": **a row of dots, one per LP wallet, filled for the ones that stop your sale**. That is TailDrop's Bubblemaps-bubble: own it. Use it in the pool hero (8 lime dots out of 60), on demo cards and in the ticker.
- The **"$4,060 survives / $1,822 fails" pair**: two numbers, one green, one red, the same 8 wallets. Make it the homepage's hero visual (the matched pair is the same idea at cohort scale).
- The **depth curve** (stair-step falling as wallets leave, with your sale as a horizontal line): the signature chart, used consistently everywhere at one size, with "your sale" always in lime.

**Concrete recommendations:**
1. One hero per page, at least 2× larger than anything else; everything after it is plain text and tables, not cards.
2. Badges only for state the reader acts on (Live/Saved, Fails/Survives). Remove "SDK verified" from cards; show one "Verified" in the pool header.
3. A verdict word with a colour on Q: **Fragile** (0–1), **Thin** (2–3), **Holds** (4–9), **Solid** (10+). The colour scale should run from red to brand green, not to blue.
4. The wallet-dots motif as the brand device (hero, favicon variants, share cards, loading state).
5. Body text at least 14 px and numbers at least 13 px; drop the 11 px provenance lines.
6. Keep dark mode (it is well tuned), and make the lime accent the dark-mode hero colour rather than the default green.

---

## 8. Recommendations by owner (prioritized)

### Homepage and nav (ux-home-nav)
1. **Hero = one sentence of difference plus the $4,060 / $1,822 visual.** For example: "DexScreener shows how much liquidity a pool has. TailDrop shows how many LP wallets can take it away from your sale." Then the KLED pair, then one CTA ("See a pool the usual check gets wrong →").
2. **Make CoinGecko visible at 5 s.** For example, a line under the hero: "191 long-tail pools found with the CoinGecko API · CoinGecko says these pools hold $X; Y % is sellable for a $2,000 sale." If reserves are withheld on the recorded panel, compute this line from a live CoinGecko call (reserves are fresh on live reads) rather than showing "not shown after 24 h".
3. Replace the BTC / SOL demo pool (not Bitcoin, not on CoinGecko); avoid OPENAI vs tOpenAI. Pick 3 pools with recognizable, CoinGecko-listed tokens and a clear story (one fragile, one where the usual test is wrong, one solid).
4. Remove provenance from demo cards (slot, commit, cert) and the "SDK verified" badge from the featured card.
5. Search: accept token mints and symbols (resolve to pools), validate before navigating (B1, B2).
6. Hide the empty Reserve column and the "Reserve vs sellable" view while reserves are withheld (B6, B7).
7. Phone: collapse the data strip to one line ("Powered by CoinGecko API"); move RPC/tier/slot to Method; give the ranking table a phone layout (cards or two columns) instead of a sideways scroll.
8. Nav: Market scan → "Pools"; Method → "How it works"; Monitor → "Watch" (or "Alerts"); match the footer and breadcrumbs.
9. Ticker: homepage only, or remove; never show a price for a token CoinGecko doesn't list.
10. Set `document.title` per route (pool name + Q).

### Pool page (ux-pool-page)
1. **One answer block:** Q + verdict word + one sentence ("8 LP wallets withdrawing would stop a $2,000 KLED sale. The usual check says 19.") + the wallet dots. Remove the duplicate Overview tiles and repeated sentences (issue 3).
2. Recorded banner → one line; move `npx tsx …` to Evidence (issue 4).
3. **CoinGecko on recorded reads:** replace "—" and "unavailable" with one sentence: "CoinGecko figures are withheld 24 h after a read (CoinGecko API terms). [Analyze live] for current reserve, volume, holders and GT Score." Hide the empty cards. Lead the live page with the existing "CoinGecko vs the exit" sentence (issue 1).
4. Tabs: 8 → 4 (Overview · Who can pull it · Fix it · Evidence). Fix the clipped and scrolling strip (B8).
5. Error states: token address → offer its pools; non-DLMM → plain message; never show the pool chrome or raw errors (B1, B2).
6. Don't show the previous read's Strengthen answer after Analyze live or a scenario change (B4).
7. Recorded Strengthen: hide the editable target and "Recompute all tabs" (B9).
8. Chart labels: "after 7 leave: $2,103" instead of "R7 $2,103".
9. Move the HHI, bin step, reference and basis lines into an "About this read" disclosure.
10. Discoveries → a "Findings" section on each pool page, with the permalink route redirecting to it.

### Method / Monitor / meta (this branch)
Done (commits `b7c492f`, `81ca133`, `555282b`):
- Monitor: Watch-this-sale form first and focused, scroll to the new watch (B3); dead reserve example hidden, reserve-filter note, empty reserve column dropped (B5); "Skipped", "LP withdrawals to survive", homepage column names; lede without "k"; "modeled" spelled as elsewhere.
- Method: "In plain words" opening; Summary without q/ε; "Strengthen" instead of "Architect"; tab list in page order with Exit anatomy; "191"; "Is Q stable?" in the TOC; the CoinGecko retention rule stated.
- `web/index.html`: plain title and description; og/twitter tags with the brand card (`web/public/og-card.png`); `/p/<pool>` share links strip the default block (`src/xpost/routes.ts`, one line) (B10).
- README: four recorded pools (BTC is not Bitcoin), CoinGecko reserve withheld on old recordings, Strengthen budgets.

Still open here (left for after the redesign lands, to avoid conflicts):
- Monitor's "Ask the panel" belongs with the ranking. Move it when the homepage settles.
- Monitor example "sell $5k within 3% surviving 2 withdrawals" returns 0 matches; swap it for one that returns rows.
- Date formats on Method and Monitor ("Dec 4, 17:39 UTC" everywhere).

### Foreman
1. **Refresh recordings and the panel together, right before judging**, so the homepage, ticker, share cards and recorded pages agree (issue 10). Re-record the demo pools so their CoinGecko figures are under 24 h old on judging day, or accept "withheld" and make the live path the demo path.
2. **Choose the demo pools** (homepage issue 3), and record the 3-minute video on the live path, where CoinGecko data shows ("CoinGecko reports a $107.2K reserve… 6.13% of it is sellable").
3. **Cold start:** keep the Render instance warm during judging (or upgrade). A judge who waits 50 s on a blank page scores Execution low.
4. Self-host Inter; make `/assets/*` return 404 for missing hashes.
5. Fix the brand share card's footer wrap (`src/xpost/card.ts`, B11).
6. README line 125 describes the homepage as it is today; update it after ux-home-nav lands.
7. Decide one word for TailFact / Discovery / Market insight ("Finding") across code-facing copy.

### Follow-up fixes (Dec 5, after the redesign)

- Look-alike tickers: the BTC / SOL example says "pump.fun token, not Bitcoin" on its chip, title and recorded banner; OPENAI / USDC says "PreStocks pre-IPO token" (manifest `tag`). The ticker writes "BTC (not Bitcoin)" from the asset tags (`src/xpost/disambiguate.ts`).
- Browser tab titles per page: a pool page reads "KLED / SOL · 8 LP wallets can stop the sale · TailDrop".
- Monitor: the "$5k within 3%" example (0 matches) became "sell $2k within 5% surviving 3 withdrawals" (60 matches); a test checks every example chip matches pools in the committed panel.
- One date format ("Dec 4, 17:39 UTC") for the research blocks and the What changed span.
- Still open: numbers from different reads disagree (KLED Q 8 recorded Dec 4, 6 on the panel share card Dec 3, 5 live Dec 5). Each is time-stamped; refreshing the recordings and the panel together before judging (Foreman 1) removes the contradiction. Replacing the BTC / SOL example with a CoinGecko-listed token (homepage 3) is left to that refresh.

---

## Screenshots

| File | What it shows |
|---|---|
| `audit-home-1280-dark.png`, `audit-home-1280-light.png` | Desktop first screen (5-second test) |
| `audit-home-1280-light-full.png`, `audit-home-375-light-full.png` | Whole homepage, ticker hidden |
| `audit-home-375-dark.png`, `audit-home-375-light.png` | Phone first screen: 4-row data strip |
| `audit-pool-kled-recorded-1280-dark.png`, `…-1280-light-full.png` | Pool page: repeated Q, recorded banner with CLI |
| `audit-pool-kled-recorded-375-light.png`, `…-375-dark-full.png` | Phone pool page: Q at the bottom of the first screen |
| `audit-pool-kled-market-1280-light.png` | Market & venues on a recorded read: "unavailable" ×4, clipped tab strip |
| `audit-pool-kled-strengthen-1280-dark.png`, `…-verification-1280-light.png`, `…-holders-1280-dark.png` | Deeper tabs |
| `audit-pool-btc-recorded-1280-light.png` | "BTC / SOL" demo pool |
| `audit-error-invalid-address-1280-light.png`, `audit-error-token-address-1280-dark.png` | B2, B1 |
| `audit-monitor-1280-dark.png`, `audit-monitor-375-light.png`, `audit-monitor-watch-from-pool-1280-dark.png`, `audit-monitor-ask-reserve-empty-1280-light.png` | Monitor before (B3, B5) |
| `audit-after-monitor-watch-from-pool-1280-dark.png`, `audit-after-monitor-ask-reserve-1280-light.png` | Monitor after this branch's fixes |
| `audit-method-1280-light.png`, `audit-method-1280-dark.png`, `audit-method-375-dark.png`, `audit-after-method-plain-words-1280-light.png` | Method before / after |
| `audit-discoveries-1280-light.png`, `audit-discovery-permalink-1280-dark.png` | Discoveries index and permalink |
