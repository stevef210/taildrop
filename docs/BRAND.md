# TailDrop — brand notes

**Name.** TailDrop. Geckos drop their tails to escape a predator (autotomy). The tool tells you whether
*you* can drop your bag in a long-tail market. "Exit Quorum" stays the name of the metric:
"TailDrop — Exit Quorum analytics".

**Independence.** TailDrop is an independent tool built on the CoinGecko API. It is not a CoinGecko product
and must not look like one. Rules:

- Never use "CoinGecko" or "Gecko" in the product name, logo, or wordmark.
- Never copy CoinGecko's logo, mascot, wordmark, images, CSS, or brand colors. TailDrop's green (`#168a46`
  light, `#35c46c` dark) and lime drop (`#c8f25a`) are its own.
- Credit CoinGecko as a data source only. The footer carries "Market data: CoinGecko API", linking to
  https://www.coingecko.com/en/api, and a line saying TailDrop is not affiliated with or endorsed by CoinGecko.

**Mark.** `web/public/favicon.svg` and `web/src/Logo.tsx` hold an original drawing: a curled gecko tail with
a small head on a green rounded square, and a lime drop falling away from it (the dropped tail). The
wordmark is "Tail" in ink and "Drop" in brand green, set in the system sans stack (Inter if installed).

**Art direction.** Market-data-site conventions, meaning layout patterns rather than anyone's assets:

- a thin global data strip with a theme toggle, then a sticky nav with logo, links and search;
- stat cards, pill tabs and a filter toolbar;
- a ranked table with a `#` column, token avatars, pair names, status pills and an inline meter;
- coin-detail pool pages: a left column (hero number, range bar, key-value list, scenario and info cards)
  and a right column with sticky underline tabs over the sections;
- a multi-column footer.

**Tokens.** All UI tokens are in `web/src/styles.css`. Dark mode uses its own chosen steps, not an inverted
light palette. It follows the system setting until the user picks a mode with the toggle, which is saved in
`localStorage["taildrop-theme"]`.

**Charts.** The chart palette (`--series-*`, `--seq-*`, status) is the dataviz reference palette, unchanged.
Validation on 2026-12-02 with `validate_palette.js`:

- Categorical light (surface `#ffffff`): all checks pass. Contrast is a WARN for orange, teal and amber,
  which have legends and tooltips as relief.
- Categorical dark (surface `#161b22`): all checks pass.
- The blue sequential ramp is used as a sequential heatmap. Every cell carries a text label, and it behaves
  the same on the old `#191919` dark surface as on the new one.

Status colors always ship with an icon and a label: ✕ / ! / ▲ / ✓.
