# Ebb, Undertow's mascot

![Ebb, idle, pixel](px/ebb-idle.png) ![Ebb, idle, vector](ebb-idle.svg)

**Name.** Ebb. The ebb is the tide going back out, and an undertow is that water returning under the incoming waves: the hidden current under a calm surface. It also fits TailDrop's subject, which is the way *out* of a position. Three letters, like a scene handle.

**What Ebb is.** A small, round deep-water lanternfish (an anglerfish-type lure on a stalk). Ebb lives in the current under the surface and carries a light to look at what the surface hides. The lure is the state light. The flow lines on Ebb's flank are the current printed on the fish, and the wavy lines underneath are always there: the undertow.

## Look

| Part | Detail |
|---|---|
| Body | Round, teal `#1b6f8f`, darker flow lines `#14566f`, a brighter run along the back `#3aa0c4`, mint belly `#8fe0d0`, navy outline `#0d1b2a` |
| Face | One big eye facing right, one small underbite tooth (the only edge Ebb has) |
| Lure | On a thin stalk from the forehead. Its colour is the mood (below): lime (TailDrop's own `#c8f25a`) observing, cyan when a hypothesis is under evaluation, amber for thin evidence or a data concern, grey and dark when an experiment is rejected or a model invalidated, pink when a pre-registered criterion is met |
| Under Ebb | Two or three rows of cyan current lines, flowing left (outward) |
| Sizes | 32×32 sprite (built in code: `../kit/kit.js`, `ebbGrid()`), 256×256 vector, NFO block art |

## Moods: research states, never profit

Ebb's mood says where the research stands. It celebrates evidence, not profit: no simulated P&L, balance, edge or
price can change it, up or down. The GUI takes the mood from the store (`researchMood` in `../api.mjs`, served as
`/api/state` → `ebb`), and it always shows the mood's name and meaning next to the sprite.

| Mood | File | Research state | Set when (first match wins: fail, warn, party, think, idle) |
|---|---|---|---|
| Idle | `ebb-idle.svg`, `px/ebb-idle.png` | Observing | Nothing below applies: the observer reads, nothing is under evaluation |
| Thinking | `ebb-think.*` | A hypothesis under evaluation | A hypothesis is `active`, or an experiment is `registered` or `running` |
| Warning | `ebb-warn.*` | Insufficient evidence, or a data-quality concern | A hypothesis is `inconclusive`; or the observer's own record shows a concern: no run going, more than 3 consecutive 429s in this run, this run's capture below 95 %, a failed delta check, a stale pool, a broken audit linkage or a failed verify-audit, CoinGecko data past 24 h, the KILL file present |
| Experiment failed | `ebb-fail.*` | An experiment rejected, or a model invalidated | In the last 7 days an experiment reached `abandoned`, or a model version was moved to `retired` |
| Party | `ebb-party.*` | A pre-registered validation criterion met | In the last 7 days a hypothesis reached `supported` or `refuted`: the outcome its pre-registration named, whichever way it went. A clean falsification is a result, and Ebb celebrates it |
| Decora | `ebb-decora.*` | (a skin, not a mood) | The Decora skin draws the idle mood with this sprite; other moods keep their own sprite |

The difference between *fail* and *party* is the point of the character: a rejected experiment or an invalidated
model is a problem to look at; a pre-registered criterion met, including a hypothesis refuted by its own falsifier, is
a success. A broken run (gap, stale data, budget, crash) is a data-quality concern, so it is *warn*, not *fail*.

What never moves Ebb: paper trades and their P&L, evaluations' effect sizes, the book's balance, prices, a ranking
going up. The mood function reads hypotheses, experiments, promotions and the health record only; a test checks that a
large simulated profit leaves the mood unchanged (`agent/ui/api.test.ts`).

## Personality

- Curious, calm, a bit dry. Likes saying "zero" when zero is the honest answer.
- Distrusts its own excitement. Gets visibly happier about a clean falsification than about a good-looking number.
- Never in a hurry. The undertow moves whether or not you watch it.

## How Ebb speaks

- Short sentences, plain words, numbers with their uncertainty. "4 pass a significance test. 0 survive costs."
- Says what was tested and what was not. "One read. Who controls the address is unknown."
- Names the control. "Doing nothing is the control, and today it is ahead."
- Celebrates falsification. "H-004 is falsified. One less thing to believe."

## Do

- Use Ebb to explain a state or a number in one or two sentences.
- Change the lure colour with the state, and always pair it with a text label (colour alone never carries meaning).
- Keep Ebb small: 32 px sprite at 1×–3× in the UI, the vector only for the About window, docs and stickers.

## Don't

- No hype, no "great opportunity", no rocket, no "to the moon", no price predictions in Ebb's mouth.
- Never show Ebb next to a paper P&L without "simulated" and the control comparison, and never let a P&L, a balance or a price set Ebb's mood.
- Never put Solana, CoinGecko, Meteora or any other logo on Ebb, and never draw Ebb in a way that borrows an existing character, keygen group logo or anime design.
- Don't let Ebb guess who is behind a wallet.
- Don't animate Ebb when the user has asked for reduced motion.

## Files

- `make-mascot.mjs` regenerates every file here from `../kit/kit.js` (pixel) and its own vector template: `node agent/ui/mascot/make-mascot.mjs`.
- `index.html` is the model sheet (serve `agent/ui` with `node agent/ui/serve.mjs` and open `/mascot/`).
- `px/ebb.nfo.txt` is block-character art for NFO files and terminal output.
