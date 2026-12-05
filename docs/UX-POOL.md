# Pool page: summary first, analysis underneath

The pool page (`#/pool/<address>`) is now TailDrop's main page for one pool. A first-time reader gets the answer in one sentence and three numbers. Under that come the reason, what stands out, the cheapest fix, the proof, and what the answer does not tell you. An experienced reader opens the advanced analysis or moves to the deeper tabs. Discoveries now live on their pool's page.

Screenshots are in `docs/screens/ux/`:

- **Before** (live site, Dec 5): `before-pool-recorded-1280-light.png`, `before-pool-recorded-375-dark.png`, `before-pool-live-1280-dark.png`, `before-pool-live-375-light.png`.
- **After** (this branch, local server): `after-pool-recorded-1280-light.png`, `after-pool-recorded-375-dark.png`, `after-pool-recorded-advanced-open-1280-dark.png`, `after-pool-discovery-permalink-1280-light.png` (a discovery link landing on its pool), `after-pool-who-controls-1280-light.png`, `after-pool-live-1280-dark.png`, `after-pool-live-375-light.png`.

## The page from top to bottom

1. **Recorded-read banner** (recorded pools only). It is one line: which read, the sale, and that its numbers do not move. The verify command sits behind *How to check it*. *Analyze live* stays on the right.
2. **Title column**: pair, venue, bin step, *Watch this sale*, and the snapshot line. Below it are the sale form (*Your sale*) and *Pool at a glance*: reserve, 24 h volume, price, and LP wallets with the largest wallet's share. HHI moved into the tooltip. On a phone the compact scenario bar comes first, and the form and the figures move under the analysis, as before.
3. **Verdict** (above the tabs, on every tab):
   - One plain sentence, for example "This sale survives any 7 liquidity providers leaving. Eight together would stop it."
   - Three numbers: sellable now, still sellable if the worst LP wallet leaves (with the share kept), and how many LP wallets could stop the sale, labelled *Exit Quorum*.
   - A *Stress test* line when the usual test gives the opposite answer.
   - The CoinGecko reserve line.
   - Data-quality and coverage warnings.

   This replaces the side hero and the exit card, which said the same thing twice.
4. **Tabs**: Overview · Strengthen · Verification | *Deeper analysis*: Who controls the exit · What changed · Market & venues.

### Overview
- **Why.** First the usual stress test's opposite answer, when there is one. Then the depth chart, with a plain caption (blue = exact worst case, orange = usual test).
- **What stands out about this pool.** A recorded pool shows its discoveries. A live pool shows its TailFacts and links the recorded read's discoveries, since those come from a different read. See below.
- **The cheapest fix, and the proof.** The Strengthen line, the proof badges and the two downloads. The badges have plain labels: *Exact answer*, *Meteora's SDK agrees*, *Tipping point confirmed*, *Liquidity traced*. The technical name stays in each tooltip.
- **What this doesn't tell you.** One block:
  - no probability of withdrawal, and prediction is not tested;
  - addresses are not identities;
  - static snapshot;
  - other venues;
  - a past read, or the next block;
  - untraced liquidity, when coverage is below 100 %.
- **Advanced analysis.** Four expanders; each renders only once opened:
  - *The numbers behind the answer*: why Q = N with R<sub>k</sub>, the every-k table, exact vs simpler stress tests, robust capacity, and proceeds after the worst k.
  - *How firm is this answer* (was the Sensitivity tab): the Exit Quorum map, where clicking a cell sets the sale on a live page; the reference-price swing; robustness. Its summary flags "the reference price changes it" or "close to a threshold".
  - *How this pool ranks among the market*: its place in the homepage's three rankings for the latest 191-pool collector cycle, with the counts that explain it (pools needing fewer withdrawals, its group, the pools that can't take the sale), labelled as a different read.
  - *Terms used on this page*: Exit Quorum, LP wallet, coalition, ε, R<sub>k</sub>, the largest-LP test, LP duality, HHI, the Shapley split, protected liquidity and the Exit Certificate, in plain words.

  Then *More analysis*: one line per deeper tab.

## Tab-by-tab classification

| Before | Decision | Where it is now | Why |
|---|---|---|---|
| Overview | **Simplify** | Overview | It opened with the same answer twice (side hero + exit card), then a chart, a TailFact card and a fold. Now it has one verdict, then why, what stands out, fix and proof, limits, and the advanced analysis. |
| Strengthen | **Keep** | Strengthen | It is the product's second question (what fixes it). Its tab is unchanged; the Overview links to it with the cheapest-fix line. |
| Verification | **Keep** | Verification | This is the proof: downloads, SDK checks, coverage, pool facts. The Overview carries its badges and downloads. |
| Who holds the exit | **Consolidate** | Who controls the exit | It merges with Exit anatomy: both answer "which wallets, and how many groups, can stop the sale". Headline renamed to match. |
| Exit anatomy | **Consolidate** | Who controls the exit, section `#anatomy` | It sits below the holders. `?tab=anatomy` opens this tab and scrolls to it. |
| Sensitivity | **Consolidate** | Overview → Advanced → *How firm is this answer* | It is about how firm the Overview's answer is, so it sits under that answer. `?tab=sensitivity` opens the Overview with this section open and in view. |
| What changed | **Keep** | What changed | Historical comparison: it has its own data (baselines, kept snapshots) and reads. |
| Market & venues | **Keep** | Market & venues | Liquidity and execution beyond the pool: market run, CoinGecko context, route to settlement, token across venues. It is where the routed exit slot is. |
| Discoveries page | **Move** | Each pool's Overview, *What stands out* | A discovery is a claim about one recorded pool; it belongs next to that pool's answer. `#/discoveries/...` links redirect there. |
| Side panel: depth now, after worst withdrawal, largest sell-side removed, HHI | **Remove** (duplicates) | The verdict; *The numbers behind the answer* (largest-LP after worst 1); the LP-wallets tooltip (HHI) | They repeated the verdict's numbers or were jargon up front. |
| Method page | No change | – | Nothing moved there; the glossary covers the terms on the page. |

## Discoveries on pool pages

- **A recorded pool's Overview** lists its discoveries under *What stands out about this pool*. Each one shows:
  - its kicker as a heading;
  - the plain sentence;
  - for the opposite answer, the two-number comparison (largest 8 leave $4,060, sale looks safe / worst 8 leave $1,822, sale fails);
  - the verification badge.

  *Evidence and how to check it* opens everything the old discovery page had: the claim with its numbers, the counterfactual table, why the methods disagree (the member tables), the fix, peers with robust z-scores, the statuses, the SDK checks, the certificate digest and download, the verify command, provenance, limitations, a link to the evidence tab, *Analyze it live now*, and *Copy permanent link* / *Copy latest link*.
- **Discovery links still work.**
  - `#/discoveries/<permanent id>` and `#/discoveries/latest/<recording>/<kind>` (and the older `<recording>/<kind>`) still resolve with `resolveDiscovery`. They `location.replace` to `#/pool/<pool>?recorded=1&dx=<permanent id>`, plus `&dxv=latest` for a latest link. The pool page opens that discovery, outlines it and scrolls it into view.
  - A latest link says so and links the permanent one.
  - A permanent link whose recording is gone still shows "This recording is gone" and nothing in its place. A failed load still shows a retry, not "gone".
  - `#/discoveries` lists every claim by pool, each opening on its pool.
- **The homepage views** (`HeroDiscovery`, `DiscoveriesSection`) are unchanged. Their links go through the redirect.
- **On a live pool page** the recorded read's discoveries are a different read, so they are linked in one line, not shown as this page's numbers.
- **Computation and data are unchanged** (`src/discovery.ts`). The only change there is the evidence tab labels ("Who controls the exit", "How firm is this answer"). The same two labels changed in `src/tailfacts.ts`, so TailFacts' "Evidence:" links name the new places.

## Research slots: where the foreman's data plugs in

`web/src/ResearchSlots.tsx` has two components. Each renders nothing until it gets data:

- `IndependenceSlot({ pool, data })`: **"Independence of the LP wallets"**. It is rendered in the *Who controls the exit* tab, after Exit anatomy.
- `RoutedExitSlot({ pool, data })`: **"Routed exit (Jupiter)"**. It is rendered in *Market & venues*, right after the route to settlement.

Both get their `data` from one object in `PoolView` (`web/src/App.tsx`):

```ts
const research: { independence: ResearchEntry | null; routedExit: ResearchEntry | null } = { independence: null, routedExit: null };
```

To wire them, fill `research.independence` with this pool's entry in `reports/independence.json` and `research.routedExit` with its entry in `reports/routed-exit.json`. Load them, for example, from a static API route like `/api/panel-latest`. Until a purpose-built renderer replaces the slot body (`Entry` in ResearchSlots.tsx), an entry shows as a labelled list of its top-level values.

## Nothing lost: checklist

| Function | Where | Checked |
|---|---|---|
| Exit Certificate download | Overview (proof badge and button); Verification | Same `EvidenceLink`/`Downloads`, same URLs with the page's `at` |
| Liquidity Passport download | Overview button; Verification | Same |
| Analyze live | Recorded banner | Same `poolHash` without `recorded` |
| Watch this sale | Title row (live pages) | Same `addWatchHref` |
| Scenario changes | Side form (sell side, size, discount, reference, basis, SDK check); phone scenario bar; the Exit Quorum map's cells (*How firm is this answer*); Strengthen's scenario buttons | Same state and handlers |
| Strengthen | Tab (panel, protection, lock schedule); Overview line | Unchanged |
| Holders, before/after, dependency profile | Who controls the exit | Unchanged component |
| Exit anatomy | Who controls the exit, `#anatomy` | Unchanged component, same request |
| Sensitivity map, robustness, reference price | Overview → Advanced → How firm | Same components |
| Threshold evidence, every-k table, benchmark, robust capacity, worst execution | Overview → Advanced → The numbers behind the answer | Same components |
| TailFacts with share buttons | Overview → What stands out (live; recorded pools without discoveries) | Same `PoolTailFacts` |
| What changed | Tab | Unchanged |
| Market run, context, route, token quorum, venues | Market & venues | Unchanged; CoinGecko calls still start only once the tab is opened |
| Verification, coverage, pool facts | Verification | Unchanged |
| Expired-snapshot refresh | Above the page | Unchanged |
| Pool links with `tab=` | Every old value | `overview`, `strengthen`, `verification`, `holders`, `changes`, `market` as before; `sensitivity` and `anatomy` open their new place (tests/pool-page-model.test.ts) |
| Discovery permanent and latest links | Redirect to the pool | Checked in the browser: permanent, latest (with its note), a gone recording, the index |

## Checks

- `npx tsc --noEmit -p .` and `npx tsc --noEmit -p web`: clean.
- `npx vitest run`: 64 files, 1104 tests pass. The new `tests/pool-page-model.test.ts` covers the tab aliases, the verdict wording, discovery landing links, and the ranking against the homepage's own order on `reports/panel-latest.json`.
- `npm run build:web`: OK.
- Browser: recorded KLED and BTC (1280 light/dark, 375 dark), live BTC/SOL (1280 dark, 375 light), discovery links, `?tab=sensitivity` and `?tab=anatomy`. At 1280 the six tabs fit on one row.

## Left for others

- **Method page.** The "Reading a pool page" list (`App.tsx` Method, near `m-verify`) still describes the old eight tabs. It should now say: Overview with *How firm is this answer*, and *Who controls the exit* with Exit anatomy. This was outside this task's Method scope (anchors only).
- **Site nav and footer.** These still link `#/discoveries`; that page still works. ux-home-nav owns the nav.
