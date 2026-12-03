# Liquidity Passport

A short, versioned JSON summary of one pool's exit liquidity for one sale. It is meant to travel: attach it to a token listing, a risk memo, a launch review or an integration. Every number is taken from an **Exit Certificate**, and the passport carries that certificate's sha256 digest. Anyone holding the certificate can re-derive the claim offline (`npx tsx scripts/verify-certificate.ts <certificate.json>`).

- Format: `taildrop-liquidity-passport/1`
- Schema: [`passport.schema.json`](passport.schema.json) (JSON Schema 2020-12)
- Endpoint: `GET /api/passport/:pool?sizeUsd=2000&eps=0.05[&sell=<mint>][&ref=market][&basis=impact][&route=1][&download=1][&withCertificate=1]`
- Every request reads the chain again, so a certificate downloaded separately is a different certificate with a different digest. To keep the pair, ask for `withCertificate=1`: the response is `{ passport, certificate }`, from the same read, and `passport.verification.certificate.digest` equals `certificate.digest`.
- In the app: **Download Liquidity Passport**, under the Exit Quorum on any pool page
- Code: `src/passport.ts` (pure: certificate + analysis + optional live context → passport); tests in `tests/passport.test.ts`

## Fields

| Field | What it says | Source |
|---|---|---|
| `pool`, `state` | Pool address, name, bin step; when it was read and at which slots | chain snapshot |
| `tokens` | Sold and quote mints, symbols, USD prices | chain, CoinGecko |
| `sale` | Sale size (tokens and USD), side, tolerance ε, basis (all-in or price impact), reference (pool or market price) | request |
| `reported` | The pool reserve and 24 h volume CoinGecko reports | CoinGecko |
| `depth.noWithdrawals` | Executable depth with every LP present at 2 %, 5 % and the sale's ε: the largest sale whose average net price (fees included) stays within the tolerance | engine |
| `depth.afterWorstWithdrawals` | Worst-case depth after **any** 1, 2, 3 LP withdrawals (R₁, R₂, R₃), at the sale's ε | engine (exact dual) |
| `depth.ofReportedReserve` | Executable depth at ε as a share of the reported reserve | |
| `exitQuorum` | Q: the fewest LP withdrawals that make the sale impossible within ε; its range across attribution scenarios; the sale sizes over which Q stays the same; the least quote liquidity whose withdrawal stops the sale | engine |
| `control` | Controllers (owner addresses), HHI, the largest one's share and whether it is a program; attributed, locked and unattributed shares of the sale-side liquidity | chain |
| `venueCoverage` | How many pools CoinGecko lists for the sold token, their total reserve, and this pool's share of it | CoinGecko |
| `verification` | Whether the engine's quotes match the Meteora SDK's (each within 10⁻⁴ or within the program's integer rounding), how many were checked, the largest relative error over quotes large enough to resolve 10⁻⁴ (dust-sized quotes, a few raw units per bin, are held to rounding only; see METHOD), whether the decisive checks agreed; the certificate's format, digest and download URL | SDK, certificate |
| `strengthen` | Least locked liquidity that lets the sale survive any max(1, Q) withdrawals (quote, USD, share of side liquidity) and Q after adding it; optimality is proven by the certificate's dual | Architect |
| `lockSchedule` | Locked positions and the next lock release, with Q after it | chain |
| `routeDependency` | Whether the quote token is cash (SOL, USDC, USDT). If not, and `route=1` was asked, the route quorum through the quote token's own markets, evaluated for at most `kMax` withdrawals. `quorumDlmmOnly` (second leg on Meteora DLMM pools, exact from chain) is a conservative bound, at most the true route quorum; `quorum` (second leg on every modeled venue, other AMMs approximated as constant product) is an approximate scenario. `quorumResult` / `quorumDlmmOnlyResult` give the typed result (below) | route bound |
| `change` | Change since the earliest kept snapshot within 24 h: Q before and after, depth after the worst exit before and after, and which part moved it most (trades, fees or LPs) | change attribution |
| `caveats` | What the passport does not say | |
| `digest` | sha256 of the passport JSON without `digest`, keys in the order written | |

Numbers keep 6 significant figures. Depths are in USD at the sold token's CoinGecko price when there is one, otherwise in sold-token units (`depth.unit` says which). `null` means not available. A `null` pool quorum (`exitQuorum`, `strengthen`, `lockSchedule`, `change`) is read off the full worst-case curve and means no set of withdrawals stops the sale. A `null` **route** quorum (`routeDependency.quorum`, `quorumDlmmOnly`) does not: the route curve stops at `routeDependency.kMax`, so it means no failure within `kMax` withdrawals (Q > kMax evaluated).

### Typed quorum results

`routeDependency.quorumResult` and `quorumDlmmOnlyResult` say what was established, so `null` is never read two ways:

| `kind` | Other field | Meaning |
|---|---|---|
| `finite` | `value` | Q = value |
| `infinite` | `controllers` | The curve covers every controller and no set of withdrawals stops the sale |
| `beyond-budget` | `evaluatedThrough` | No failure for k = 0..evaluatedThrough, and the curve stops before every controller is removed: Q > evaluatedThrough, possibly finite |
| `not-evaluated` | `reason` | No curve was computed (for example, no supported settlement venue) |

Example: 10 equal LPs on each leg at 1:1 prices and a sale of 40. Budgets 0..5 leave at least 50, so no failure; the full curve fails at 7. With `kMax` = 5 the result is `{ "kind": "beyond-budget", "evaluatedThrough": 5 }`, never `infinite`.

## What it is not

- **Not a live feed.** It describes the pool at the recorded slots. Liquidity can move at any time; `change` shows how much it moved recently.
- **Not identity.** Withdrawals are counted by owner address. One entity can control several addresses, so Q is a statement about addresses.
- **Not the token's whole market.** Depth counts this pool only; `venueCoverage` shows how much of the token's reported reserve sits elsewhere.
- **Not authentication.** The digests show the files were not edited after generation. They do not prove the chain state: that needs the accounts re-read at the recorded slots.
- Not investment advice and not a protocol guarantee.

## Versioning

A field is never renamed or given a new meaning within `/1`. New optional fields would bump the minor documentation, and anything that changes the meaning of an existing field gets a new format string (`/2`). Consumers should check `format` first.

Changes within `/1`:

- **1.1** (2026-12): `routeDependency` gains the optional `quorumResult` and `quorumDlmmOnlyResult` (typed results, above). The schema now lists `noSettlementRoute` and `bound`, which the service already wrote, and gives the route quorums their own definition (`$defs/routeQuorum`): a `null` route quorum always meant "no failure within `kMax`", and the schema now says so instead of reusing the pool quorum's "no set of withdrawals stops the sale". The route caveat now says that only `quorumDlmmOnly` is a conservative bound and `quorum` is an approximate scenario. No existing field changed meaning.
