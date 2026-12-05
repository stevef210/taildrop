# Ebb, Undertow's mascot

![Ebb, idle, pixel](px/ebb-idle.png) ![Ebb, idle, vector](ebb-idle.svg)

**Name.** Ebb. The ebb is the tide going back out, and an undertow is that water returning under the incoming waves: the hidden current under a calm surface. It also fits TailDrop's subject, which is the way *out* of a position. Three letters, like a scene handle.

**What Ebb is.** A small, round deep-water lanternfish (an anglerfish-type lure on a stalk). Ebb lives in the current under the surface and carries a light to look at what the surface hides. The lure is the state light. The flow lines on Ebb's flank are the current printed on the fish, and the wavy lines underneath are always there: the undertow.

## Look

| Part | Detail |
|---|---|
| Body | Round, teal `#1b6f8f`, darker flow lines `#14566f`, a brighter run along the back `#3aa0c4`, mint belly `#8fe0d0`, navy outline `#0d1b2a` |
| Face | One big eye facing right, one small underbite tooth (the only edge Ebb has) |
| Lure | On a thin stalk from the forehead. Its colour is the state: lime (TailDrop's own `#c8f25a`) idle, cyan thinking, amber warning, grey and dark when an experiment broke, pink when a hypothesis is falsified |
| Under Ebb | Two or three rows of cyan current lines, flowing left (outward) |
| Sizes | 32×32 sprite (built in code: `../kit/kit.js`, `ebbGrid()`), 256×256 vector, NFO block art |

## States

| State | File | When the UI uses it |
|---|---|---|
| Idle | `ebb-idle.svg`, `px/ebb-idle.png` | Headers, empty states, the home bubble |
| Thinking | `ebb-think.*` | A cycle, a census or a test is running |
| Warning | `ebb-warn.*` | Data health, a budget or a gate is near its limit; a hypothesis draft was rejected by the rule checker |
| Experiment failed | `ebb-fail.*` | The *run* broke: gap, stale data, budget, crash. Not a scientific result |
| Falsified! | `ebb-party.*` | A hypothesis met its falsifier. This is a result, and Ebb celebrates it |
| Decora | `ebb-decora.*` | The Harajuku skin (direction E) and onboarding: clips on the stalk and fin, stars by the eye |

The difference between *fail* and *party* is the point of the character: a broken experiment is a problem, a falsified hypothesis is a success.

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
- Never show Ebb next to a paper P&L without "simulated" and the control comparison.
- Never put Solana, CoinGecko, Meteora or any other logo on Ebb, and never draw Ebb in a way that borrows an existing character, keygen group logo or anime design.
- Don't let Ebb guess who is behind a wallet.
- Don't animate Ebb when the user has asked for reduced motion.

## Files

- `make-mascot.mjs` regenerates every file here from `../kit/kit.js` (pixel) and its own vector template: `node agent/ui/mascot/make-mascot.mjs`.
- `index.html` is the model sheet (serve `agent/ui` with `node agent/ui/serve.mjs` and open `/mascot/`).
- `px/ebb.nfo.txt` is block-character art for NFO files and terminal output.
