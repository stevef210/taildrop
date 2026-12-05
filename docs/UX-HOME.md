# Homepage and navigation redesign (Dec 5, 2026)

The goal: a judge who has never seen TailDrop understands it in five seconds. The first screen says what the problem is, what is different, why CoinGecko matters and what to do next. The sophisticated parts stay one click away.

Scope: the homepage (`ScanView` and its parts in `web/src/App.tsx`, `ScanParts.tsx`, `Ticker.tsx`), the site header and the footer. The pool page, `Discoveries.tsx` and the Method page are owned by other sessions and were not changed.

## 1. Every homepage element, classified

Verdicts: **Keep**, **Simplify**, **Relocate** (to pool pages), **Internal** (Method page or footer), **Consolidate**, **Remove**.

| Element (before) | Verdict | Reasoning |
|---|---|---|
| Top bar: "Powered by CoinGecko API" | Keep | Required attribution, and the CoinGecko track should see it at a glance. |
| Top bar: API tier, Solana RPC host | Internal (footer) | Operator details. A judge doesn't need them to understand the product, so they move to the footer's data sources. |
| Top bar: Venue "Meteora DLMM" | Consolidate | The hero already says Meteora DLMM. |
| Top bar: Network slot | Relocate | Only meaningful next to a pool's own read. Shown on live pool pages only. |
| Top bar: Live / Recorded mode badge | Keep (pool pages) | Already pool-page only. |
| Brand tag "Exit Quorum analytics" | Simplify | Jargon at the first glance. It becomes "Solana exit liquidity". |
| Nav "Market scan" | Consolidate | The logo is home. The link becomes "Pools", which reads as the parent of a pool page. |
| Nav "Discoveries" | Remove (link only) | Its claims are pool facts, and they belong on pool pages (ux-pool-page). The `#/discoveries…` routes and permalinks still work. |
| Nav "Method" | Simplify | Renamed "How it works". Same route. |
| Nav "Monitor" | Consolidate | Empty for a first visitor. It is reached from a pool page's "Watch this sale", the homepage's "Ask in plain words" and the footer. The nav shows "Watchlist" once the visitor has a watch, or while on the page. |
| Nav search box | Simplify | On the homepage the hero's address box replaces it, so there is one input, not two. Other pages keep it. The placeholder now says "Paste a pool address". |
| Hero H1 "Same headline liquidity. Very different exits." | Simplify | The idea is right but abstract. It now names the problem: headline liquidity isn't your exit, and a few LP wallets can take it away. |
| Lead text (plain and technical) | Simplify | One plain sentence, plus the Exit Quorum defined once in words. "LP duality", certificates and the SDK move to the "What's different" list and to Method. |
| CTA "See why the usual stress test says KLED / SOL survives 8…" | Simplify | A 2-line button that needs context. Next steps are now three plain actions: paste an address, try an example pool, see the ranking. |
| "Ask in plain words" pill | Relocate | It queries the ranking, so it sits beside the ranking's controls. |
| Demo pools (4 cards with slot, build hash, cert digest) | Simplify | Kept as "Try an example" chips under the address box: name and a plain verdict, opening the recorded read instantly. Slots, hashes and digests stay on pool pages. |
| Featured discovery card (hero side) | Consolidate | The best single proof that "exact" matters. It now has its own short section, "Why exact matters", one example with two numbers, linking to the evidence. |
| Ranking headline (49 can't / 52 lose…) | Keep, move up | Now the hero's right side: the count where one wallet can stop a $2k sale, and the top pools. |
| Source line (cohort, cycle, reserve note) | Simplify | One line: recorded time, how CoinGecko picked the 191 pools. The reserve-retention note stays in a tooltip. |
| Recorded / Live scan switch | Keep | The live scan is the product's live CoinGecko → Solana path. It sits in the ranking's header. |
| Q distribution bar | Simplify | Kept as the ranking's overview and filter, with plain labels ("1 wallet", "can't take it now") instead of "Q 1". |
| Stress-test line (40 disagreements, 26 unresolved…) | Consolidate | Into "Why exact matters" as one plain sentence with "See the 40 pools". The unresolved and agree counts move to the table's stress view. |
| "Explore all 191 pools" gate | Remove | The ranking is the product, so the grouped table shows directly (3 rows per band, "Show more" per band). |
| Rank view pills, filter, live toolbar | Keep | Table controls, shown with the table. |
| Table footnote (definitions, HHI) | Simplify | Short definitions. "HHI" leaves the homepage, including the row details; the pool page keeps it. |
| Discoveries section (featured claim + 8 cards) | Remove | It repeated the hero's featured claim, and the cards repeat pool facts. Each claim belongs on its pool page. |
| "Market insights" fold (TailFacts) | Remove | One fact per pool is pool-page content (`PoolTailFacts`). The ticker still surfaces them. |
| "Matched pair" fold | Remove | The fragile side has a single LP, so concentration explains it (as its own note says). "Why exact matters" is the stronger proof. |
| Ticker | Keep, relabel | It is the only live CoinGecko price on the homepage, and it is part of TailDrop's look. The label "Market insights" becomes "Pool facts". |
| Footer "Discoveries" link | Remove | As in the nav. The footer gains the data-source details (CoinGecko tier, RPC). |

## 2. The new homepage, top to bottom

1. **Hero.**
   - **Left:**
     - the problem in one heading;
     - the Exit Quorum in one sentence;
     - one box that opens any pool by address, or finds a ranked pool by token symbol (keyboard suggestions, each with its verdict in words);
     - "Or open an example": the four recorded pools, which open instantly.
   - **Right, the latest scan's actionable answer:** "52 of 191 long-tail pools lose a $2,000 sale to one wallet's withdrawal", 49 more too shallow, and the five deepest of the 52. Each row shows sellable now → after the worst wallet leaves, with a bar and the sale tick, and opens its pool.
2. **What's different:** four short points, ruled, not boxed:
   - the exact worst case;
   - checked by Meteora's engine;
   - the cheapest fix;
   - pools found by CoinGecko.

   Then "How it works →".
3. **Why exact matters:** KLED / SOL. The 8 largest LPs leave $4,060 (the sale survives); the right 8 wallets leave $1,822 (the sale fails). It links to the recorded pool page and to "the 40 of 142 ranked pools where the stress test is wrong", which switches the table to that view.
4. **All 191 pools, ranked:**
   - the source line;
   - Recorded / Live scan;
   - the distribution bar in words ("1 wallet", "2–3 wallets", …; on a phone, the counts);
   - the grouped table, shown directly;
   - "Fewest wallets first" / "Stress test is wrong" / "Reserve vs sellable";
   - "Ask in plain words";
   - "Run a live scan".
5. Footer: Pools, How it works, Exit Monitor. Data sources now carry the CoinGecko tier and, in a tooltip, the RPC host.

**Header:**
- **Top bar:** "Powered by CoinGecko API" and the theme switch. Pool pages add Live / Recorded and, when live, the network slot.
- **Nav:**
  - "Pools" (active on the homepage and on pool pages);
  - "How it works";
  - "Watchlist", shown only once the browser watches a sale, or while on `#/monitor`.
- **Search box:** on every page except the homepage, which has its own.

## 3. Before and after

Screenshots: `docs/screens/ux/before-home-*` (live site, Dec 5) and `after-home-*` (this branch, local build). Each comes at desktop 1280 and phone 375, light and dark, as `*-first-screen` (with the ticker) and `*-full`.

| | Before | After |
|---|---|---|
| First screen, desktop | Abstract heading, two lead paragraphs, a 2-line CTA, the featured-discovery card | Problem, one-line definition, pool box, examples. The 52 pools where one wallet stops a $2k sale, with the five deepest. The four "what's different" points start in view. |
| First screen, phone | Top bar on 4 rows (tier, RPC, slot), nav and search on 2 rows, then a 2-line CTA | Top bar on 1 row, nav on 1 row; heading, definition, pool box and examples, and the "52" card begins |
| Words a newcomer must decode | Q, HHI, slot, cert digest, build hash, "insufficient depth", "withdrawal-dependent" | Exit Quorum, defined once |
| Page height (light) | desktop 2,002 px (table hidden behind "Explore"); phone 3,943 px | desktop 3,305 px (the table is shown); phone 4,269 px |
| Repeated content | KLED claim shown twice; 8 discovery cards; three folds | One example of each kind |

**Nothing essential was lost** (checked on the local build, port 8791):
- **Routes:**
  - `#/`, `#/method`, `#/monitor` and `#/discoveries` render;
  - so do a permanent link (`#/discoveries/kled-Diy8bJcV/…/c39a0510`) and a latest link (`#/discoveries/latest/kled-sol/opposite-answer`);
  - so do `#/pool/<addr>?recorded=1` (no slot shown) and a live `#/pool/<addr>` (network slot shown).
- **Live scan:** CoinGecko discovery and the per-pool Solana computation run, including the per-minute retry.
- **Pool box:** "kled" lists both KLED / SOL pools, and ↓ + Enter opens the second.
- **Example chips** open the recorded pages.
- **"See the 40 … pools"** switches the table to "Stress test is wrong" and shows the unresolved / agree counts there.
- **Checks:** `npx tsc --noEmit -p .`, `npx tsc --noEmit -p web`, `npx vitest run` (1097 tests) and `npm run build:web` pass.

## 4. For other sessions

- **Pool page (ux-pool-page):**
  - the crumb still says "Market scan"; the nav now calls that page "Pools";
  - the homepage links its KLED / SOL example to `#/pool/<pool>?recorded=1`, so the Discoveries content belongs there;
  - "Watch this sale" is now the main way into the Exit Monitor.
- **Method page:**
  - it still describes the ranking view as "Most withdrawal-dependent" (App.tsx, the Method list), and it links `#/discoveries`;
  - the view is now labelled "Fewest wallets first", and the band labels are "Too shallow now" / "1 wallet can stop the sale".
- **Screenshots:** `scripts/capture-screens.mjs --readme` crops "the landing's matched pair", which the homepage no longer shows. `docs/screens/landing-matched-pair.png` is unchanged.
- **Unused exports:** `TailFactsSection` (TailFacts.tsx) and `HeroDiscovery` / `DiscoveriesSection` (Discoveries.tsx) are no longer used by the homepage. They were left in place.
