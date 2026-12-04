# X auto-post

TailDrop's X account posts new TailFacts with a stat card. Each post carries:
- the coin and its address;
- the fact's one best number;
- a link that reopens the scenario on the pool page.

The poster is **dry run by default**: it writes the posts and their PNGs to a local folder. It posts to X only when `X_AUTOPOST_LIVE=1` is set and the account has been authorized.

| Piece | File |
|---|---|
| Clickbait ranking, value buckets, dedupe key | [`src/xpost/appeal.ts`](../src/xpost/appeal.ts) |
| Post text per type, X weighted length, link | [`src/xpost/compose.ts`](../src/xpost/compose.ts) |
| Stat card PNG (satori + resvg-wasm), ELI5 line | [`src/xpost/card.ts`](../src/xpost/card.ts) |
| Candidates, rate limits, state, dry run and live cycle | [`src/xpost/autopost.ts`](../src/xpost/autopost.ts) |
| X API v2 client (OAuth 2.0 PKCE, media upload, create post) | [`src/xpost/x-client.ts`](../src/xpost/x-client.ts) |
| `/og/:address`, `/p/:address`, `/x/preview` | [`src/xpost/routes.ts`](../src/xpost/routes.ts) |
| CLI | [`scripts/x-autopost.ts`](../scripts/x-autopost.ts), [`scripts/x-auth.ts`](../scripts/x-auth.ts) |
| Profile pictures and headers | [`scripts/x-brand-assets.ts`](../scripts/x-brand-assets.ts) → `docs/x-brand/` |
| Ticker disambiguation (BTC, OPENAI, …) | [`src/xpost/disambiguate.ts`](../src/xpost/disambiguate.ts) |
| Tests | [`tests/xpost.test.ts`](../tests/xpost.test.ts), [`tests/xpost-hardening.test.ts`](../tests/xpost-hardening.test.ts) |

## Clickbait review

A post has to land in one glance: a named coin, one big number, and a claim that contradicts what the reader would assume. Every post is built only from the fact's own `values`, the same numbers as its headline (see [TAILFACTS.md](TAILFACTS.md)). It keeps the fact's caveats:
- the sale and the tolerance;
- "exact worst case under the modeled withdrawal assumptions" (never "every coalition checked": the engine solves the worst case through its dual, it does not enumerate coalitions);
- "not a forecast";
- "not a claim about who controls it".

**Ticker disambiguation.** A long-tail token can carry a famous symbol: the demo "BTC / SOL" pool sells a pump.fun Solana token (`C5xph2yL6gMdxmuLGxJBkGpmuDFfyi5fqkBNhvL6pump`), not Bitcoin. When the sold symbol is on the list in `src/xpost/disambiguate.ts` (BTC, ETH, SOL, OPENAI, SPCX, TSLA, …) and the token's CoinGecko asset tag (`src/asset-kind.ts`) does not confirm it, the post and the card add "Solana token named BTC — not Bitcoin", and the symbol loses its cashtag (X would link `$BTC` to Bitcoin). A coin is confirmed when CoinGecko's coin id is the asset or a wrapped or bridged form of it; a company only when CoinGecko files the token under a tokenized-stock category (which still implies no redemption right). Without a tag (no CoinGecko lookup, e.g. `--no-mint`, or the server's tag cache missed for 3 s) the line says "not verified as Bitcoin". The line is never dropped to fit 280 characters.

A test checks every generated post and ELI5 line against the TailFacts banned-word list, plus crypto hype words (*moon, 100x, ape*).

| Rank | Type | Appeal | Feed source | Why it travels (or not) |
|---|---|---|---|---|
| 1 | 5 · One withdrawal stops the sale | 0.95 | panel | One wallet against a whole pool. "Up to $60.8K with every LP present, $0 after one withdrawal." |
| 2 | 1 · Reserve vs executable depth | 0.92 | panel | Big reported number vs small sellable number: "$1.8M in reserves; largest sale within 5%: $4,672." |
| 3 | 16 · Largest-LP test, different answer | 0.85 | panel | Contrarian: the usual stress test says fine, the exact solve says 3. |
| 4 | 21 · Value and depth diverge | 0.80 | pool page | "Reserve up, depth down" is strong. It needs two snapshots, so it is not in the feed yet. |
| 5 | 11 · Same wallet, several pools | 0.78 | live scan | An address tied to several pools. Needs its hedge and scan data. |
| 6 | 15 · Lock expiry | 0.75 | pool page | A date and a drop, but needs "not a forecast" and a live analysis. |
| 7 | 2 · Largest LP is not the worst exit | 0.72 | live scan | Surprises LPs. The panel has no largest-LP curve. |
| 8 | 20 · Outlier among similar reserves | 0.62 | panel | A clear ratio, but the comparison set is abstract. |
| 9 | 3 · Concentrated, still deeper | 0.50 | panel | Two pools and two percentages: takes a second read. |
| 10 | 6 · Withdrawal tolerance | 0.42 | panel | The positive story, useful for balance. Never says "safe". |
| — | 14 · Costly reinforcement | 0.30 | — | **Too subtle for X**: protected quote inventory, permitted bins. |
| — | 13 · Small reinforcement | 0.28 | — | **Too subtle**: LP-facing vocabulary. |
| — | 18 · Near a threshold | 0.25 | — | **Too subtle**: a sensitivity margin reads as noise out of context. |
| — | 7–10 historical | — | — | Off until T1 is done. Never posted. |

**Ranking a post:** `xScore = 100 × appeal × (0.4 + 0.5 × punch + 0.1 × known)`.
- *punch* is the engine's own (surprise + magnitude) / 2, so within a type the most unusual and largest fact wins.
- *known* grows with the pool's reserve, from 0 at $10K to 1 at $1M; bigger pools are more likely to be coins people know.
- Reduced-confidence facts score 0 and are never posted.

### Templates

Each template has a hook line, the coin, the best stat, the coin address and the link. The link counts 23 characters. Lines are dropped until the post fits X's 280 weighted characters, in this order:
1. the scenario line;
2. the second stat line;
3. the full coin address (it is shortened instead);
4. the first stat line.

Hook lines (`$T` is a cashtag when X would make one, 1–6 letters; otherwise the bare symbol):

| Type | Hook |
|---|---|
| 5 | One LP wallet can stop a $2,000 `$T` sale. |
| 1 | `$T` shows $R in reserves. The largest sale that stays within a 5% average discount: $D. |
| 16 | The usual largest-LP stress test says it takes *n* LP withdrawals to stop a $2,000 `$T` sale. The exact answer: *Q*. (or "finds no break within *k*") |
| 20 | `$T` keeps $W of executable depth after its worst LP withdrawal. *n* pools with similar reserves: median $M. |
| 3 | `$T` loses *x*% of its executable depth to its worst LP withdrawal, and still keeps *r*× more than *peer*, which keeps *y*%. |
| 6 | It takes *Q* LP withdrawals to stop a $2,000 `$T` sale. (wide) / `$T` keeps *x*% of its executable depth after the worst single LP withdrawal. |
| 2 | In `$T`, the worst single LP withdrawal is not the largest LP. |
| 11 | One LP wallet is the worst single withdrawal in *n* pools of the same scan, `$T` among them. |
| 15 | Locked `$T` liquidity releases *date*. Holding prices at this read, Exit Quorum for a $2,000 sale goes from *a* to *b*. |
| 21 | Over *span*, `$T`'s executable depth moved *a* while its reported reserve moved *v*. |

**Coin address:** the sold token's mint, as `CA: <mint>`, so people can search or copy it. The CLI looks it up once per pool from CoinGecko's onchain pool endpoint and caches it in `mints.json`. Without it, the pool address is shown.

**Link: none by default.** X charges $0.20 for a post that contains a URL and $0.015 for one that does not (see the cost note below), so posts end with "Current pool state and method: link in bio" and the card footer shows the site in bold. Put the site in the account's bio. To link anyway, `X_LINK_MODE=share` adds `/p/<pool>?<the fact's evidence query>`, which serves an `og:image` and then opens `#/pool/<pool>?tab=…&sizeUsd=…&eps=…`; `X_LINK_MODE=hash` links to the hash directly. Either link opens the pool **as it is now**, not the collector read the fact came from (pinned reads expire after minutes), so the link line is labeled "Current state:" and the `/p` page's description gives the fact's Solana state time and says the page shows the current state. When content-addressed links to archived reads exist, they should replace this.

## Stat card

The card is 1200×675 PNG. It shows:
- the brand and the fact's kicker (an outlined pill, so lime stays for the numbers that matter);
- the pair, an Exit Quorum chip, and a short address;
- the one hero number and what it is;
- the best stat drawn: bars on one linear scale (every LP present vs after the worst withdrawal, with a tick for the sale; reserve vs the sellable sliver; the pool vs its peers), or dots for the largest-LP test vs the exact count. Other types show up to three number tiles;
- an **ELI5** line in everyday words, from the same values;
- the scenario and Solana state time, "Data: CoinGecko API", and the site in bold (the posts carry no link).

It is sized for an X phone timeline, where it shows about 506 px wide (0.42×): no text is below 20 px, and the hero, pair and chart values are 30 px and up.

**How it renders:** satori lays out an element tree and writes SVG with text as paths, using bundled Inter WOFF files. `@resvg/resvg-wasm` rasterizes it.
- No browser and no native binary, so `npm ci` on Render needs nothing platform-specific.
- The same fact gives the same bytes (tested).
- Measured on the dev machine: about 60 ms per card after a one-time initialization of about 150 ms. Peak RSS of the CLI process is about 185 MB with the full panel loaded.
- The bundled Inter subset has no arrows, "∞" or "≤", so the card writes "to", "no limit" and "at most" instead (tested).

**`og:image`:** `/og/<pool>` renders the pool's best postable fact from the latest collector cycle, or a brand card when it has none. Facts and PNGs are cached per version of `reports/panel-latest.json`, so a crawler burst costs one render per pool. No Solana RPC and no CoinGecko call. `/p/<pool>` injects `og:` and `twitter:` tags (`summary_large_image`) into the app's `index.html`. Only validated pool-page parameters are kept.

## Pipeline

```
reports/panel-latest.json (or <site>/api/panel-latest)
  → every postable fact of every pool (poolFacts with the cycle as cohort and reference)
  → xScore, dedupe key = pool : type : value bucket
  → gate: quiet hours, max per 24 h, minimum gap
  → select: best new candidate (key, pool and coin cooldowns; ×0.75 for each of the last 3 posts of the same type)
  → compose text, render card, look up the coin address
  → dry run: <state>/queue/<time>-<coin>-<type>-<pool>.{txt,png,json} + queue/index.html
     live:    upload media → create post → <state>/sent/… + posted.json
```

**Value buckets:** a post repeats only when its story repeats. Examples:
- Q = 1 stays `q1`.
- A reserve-to-depth ratio is bucketed by log₂, so it must double to count as new.
- A benchmark is bucketed by (Q, largest-LP Q).

The same key may come back after `X_REPOST_AFTER_DAYS`.

**State:** JSON files under `X_STATE_DIR` (default `data/x-autopost/`, gitignored). Dry runs keep their own `dry-run/posted.json`, so going live does not skip facts that were only previewed.

**Fail closed.** A live cycle refuses to post (`StateUnavailableError`) when `posted.json` cannot be read or parsed or has no valid `posts` list, and when it is missing while `sent/` already holds posts (the history was lost, or `X_STATE_DIR` points elsewhere). Without its history the poster could repeat posts or exceed its daily limit. Fix or restore the file by hand; the poster never rewrites it from nothing. Dry runs and previews stay lenient (an unreadable dry-run history reads as empty). Note that `sent/` is written just before the post is created, so a cycle whose publish failed leaves a `sent/` record without a `posted.json` entry: on a first run that makes the next live cycle refuse until it is cleared.

**Lock.** Every cycle runs under `<state>/autopost.lock`, created exclusively with the process id and time. A second cycle (a second scheduler, or `--loop` plus a manual run) fails with `LockHeldError` instead of reading the same history and posting twice. A lock whose process is gone, or older than 30 minutes, is taken over.

| Setting | Default | Meaning |
|---|---|---|
| `X_AUTOPOST_LIVE` | unset | `1` posts to X. Anything else is a dry run. `--dry-run` forces a dry run. |
| `X_SITE_ORIGIN` | `https://taildrop-vlsp.onrender.com` | Links and card footer. |
| `X_LINK_MODE` | `none` | `none` (no URL, $0.015 a post), `share` (`/p/…`) or `hash` (`/#/pool/…`), both $0.20 a post. |
| `X_MAX_PER_DAY` | 4 | Posts in any 24 h. |
| `X_MIN_GAP_MINUTES` | 150 | Between posts. |
| `X_QUIET_HOURS_UTC` | `5-12` | No posts from 05:00 to 11:59 UTC (US night). Empty = none. |
| `X_POOL_COOLDOWN_DAYS` | 7 | Same pool. |
| `X_COIN_COOLDOWN_DAYS` | 2 | Same sold symbol, any pool. |
| `X_REPOST_AFTER_DAYS` | 30 | Same pool, type and value bucket. |
| `X_MIN_SCORE` | 35 | Below this, nothing is posted. |
| `X_STATE_DIR` | `data/x-autopost` | Queue, logs, tokens, mint cache. |
| `X_CLIENT_ID`, `X_CLIENT_SECRET` | — | OAuth 2.0 keys of the X app (live only). |
| `X_REDIRECT_URI` | `http://127.0.0.1:8789/x/callback` | Must match the app's callback URL. |

**Commands:**
- `npm run x:autopost` runs one cycle.
- `npm run x:autopost -- --preview 8` writes the next 8 posts to `<state>/preview/`. The state is untouched.
- `npm run x:autopost -- --loop 30` runs a cycle every 30 minutes.
- `--panel-url <site>` reads the deployed site's cycle instead of the local file.

`/x/preview` on the site shows the same ranking, without coin addresses.

**Where it runs:** on an always-on machine, for example the one that runs the collector, by Task Scheduler or `--loop`. Not on Render:
- the free instance's disk is wiped on every deploy and restart, which would lose `posted.json` and the refresh token and could repost;
- the instance sleeps when idle.

The site only serves `/p` and `/og`, which need no keys. New facts appear when `reports/panel-latest.json` is regenerated, whether locally or by a deploy.

## X API (read 2026-12-04)

- **Pricing:** pay-per-use credits; no free tier for new developers. Source: [docs.x.com pricing](https://docs.x.com/x-api/getting-started/pricing).
  - Create post: **$0.015** per request.
  - Create post **with a URL: $0.20** per request.
  - Media upload: no price listed (the only media line is metadata, $0.005).
  - At 4 posts a day: about **$1.80/month** with the default `X_LINK_MODE=none`, or about **$24/month** with links.
- **Media:** `POST https://api.x.com/2/media/upload`, multipart `media` + `media_category=tweet_image` (PNG up to 5 MB), returns `data.id`. Then `POST /2/tweets` with `{ text, media: { media_ids } }`.
- **Auth:** OAuth 1.0a is disabled for newly created apps and retires on Jan 31, 2027. The client uses **OAuth 2.0 Authorization Code with PKCE (S256)** as a confidential client (Basic auth at the token endpoint).
  - Scopes: `tweet.read tweet.write users.read media.write offline.access`.
  - The access token lasts about 2 h, and `offline.access` adds a refresh token.
  - The newest refresh token is always written back, in case X rotates it.
  - X keeps one live grant per app and user, so authorizing again elsewhere revokes the stored tokens.
- **Automation rules** ([developer guidelines](https://docs.x.com/developer-guidelines)):
  - turn on the account's **Automated** label, which names the managing account;
  - say in the bio that it is a bot and who runs it;
  - no unsolicited @mentions;
  - no identical posts across accounts.

## CoinGecko API terms (read 2026-12-04, version of Sept 5, 2025)

- **Attribution (§4.1.3):** "Powered by CoinGecko" must appear legibly near the data. The site footer has it, and the card says "Data: CoinGecko API".
- **Branding (§4.1.4):** never imply endorsement or partnership, and do not use CoinGecko's logo (also [BRAND.md](BRAND.md)).
- **§6.2:** forbids reproducing or *deriving from* Data except as expressly permitted, and does not expressly permit public posts of derived metrics.
  - Exit Quorum and depth come from on-chain Solana state. USD conversions use CoinGecko prices.
  - Type 1 quotes CoinGecko's reported reserve directly.
  - Posting these publicly is the main open question.
- **Other limits:** §4.1.7.3 forbids using Data in advertisements, and §4.1.7.6 forbids public statements about CoinGecko without consent.
- **Suggestion:** this is a CoinGecko hackathon entry, so ask the organizers to confirm that posting derived analytics with attribution is fine. Until then, `X_MIN_SCORE` or a type filter can hold back type 1.

This is a reading of the published terms, not legal advice.

## Going live (the user's steps)

1. **App:** in the X developer console, on the account that should own the app and pay for credits (it may be the TailDrop account itself), open the app → **User authentication settings → Set up**:
   - App permissions: **Read and write**.
   - Type of app: **Web App, Automated App or Bot** (confidential client).
   - Callback URI: `http://127.0.0.1:8789/x/callback`.
   - Website URL: `https://taildrop-vlsp.onrender.com`.
2. **Keys:** copy the **OAuth 2.0 Client ID and Client Secret** shown after saving. These are not the Consumer Key. Put them in `.env` yourself as `X_CLIENT_ID=` and `X_CLIENT_SECRET=`. They are not needed in the Render environment.
3. **Credits:** add credits under Billing (pay-per-use) and set a spending limit.
4. **Authorize:** run `npm run x:auth`, open the link **while signed in to the account that should post**, and approve. Tokens go to `data/x-autopost/x-tokens.json` and are never printed.
5. **Check the queue:** run `npm run x:autopost -- --preview 8` and review `data/x-autopost/preview/index.html`.
6. **Go live:** set `X_AUTOPOST_LIVE=1` in `.env`. Run `npm run x:autopost -- --loop 30`, or schedule `npm run x:autopost` every 30 minutes.
7. **Profile:** set it up as in the next section before the first live post.

## X profile

Posts say "link in bio", so the profile carries the link and explains the account.

- **Name:** `TailDrop`. **Handle:** a short free handle with TailDrop in it.
- **Bio** (160 characters at most; X counts plain characters here). Pick one:
  - `Can you exit? Exit Quorum: the fewest LP wallets whose exit stops your sale. Daily facts on Solana long-tail pools. Automated. Long Tail hackathon entry.` (153)
  - `Automated TailFacts on Solana long-tail pools: how few LP wallets can stop your sale. Built for the Long Tail hackathon. Data: CoinGecko API. Not advice.` (153)
  - `Bot posting TailFacts: how few LP wallets can stop a sale in Solana long-tail pools. Run by the TailDrop team. Long Tail hackathon entry. Not advice.` (149)
- **Website field:** `https://taildrop-vlsp.onrender.com`. This is the "link in bio"; it costs nothing.
- **Location** (optional): `Solana`.
- **Picture:** `docs/x-brand/pfp-1-green.png`. **Header:** `docs/x-brand/header-1-dark.png` (it explains the metric and carries the hackathon tag).
- **Automated label:** Settings → Your account → Account information → Automation → choose the managing account. The label shows that account's handle publicly.
- **Pinned post:** posted by hand from the X app, which uses no API credits, so it may carry the link. Attach `header-1-dark.png`. Draft (fits 280 with the link):

  > What is Exit Quorum?
  >
  > The fewest LP wallets whose withdrawal stops your sale within your price tolerance. We solve it exactly for Solana long-tail pools.
  >
  > Each TailFact card has an ELI5. Built for the Long Tail hackathon.
  >
  > taildrop-vlsp.onrender.com

- **Hackathon mention:** say "Long Tail hackathon entry" or "built for". Do not call TailDrop a CoinGecko partner or product, and do not use CoinGecko's logo (§4.1.4). If you tag the organizers, take their handles from the official hackathon page.

