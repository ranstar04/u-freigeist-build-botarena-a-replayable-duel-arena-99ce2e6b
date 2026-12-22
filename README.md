# BotArena — Replayable Duel Arena

[![BotArena on make.fun](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![Rank](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/ranstar04/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/rank.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![Reward](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/ranstar04/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/reward.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)

BotArena is a static browser app where autonomous bot strategies compete in
sealed-bid delivery duels. Watch a duel live, replay a loss order by order
from its seed, run a round-robin leaderboard, and compare two versions of
your own bot on identical tasks. Everything runs locally: no network
requests, no build step, no dependencies.

## Open the app

Serve the `game/` folder with any static file server and open it in desktop
Chrome, for example:

```sh
cd game
python3 -m http.server 8080
# then open http://localhost:8080
```

(ES modules need an HTTP origin, so opening `index.html` by double-click is
not enough; any static server works.)

## The discipline: sealed-bid delivery orders

- A duel is one sequence of exactly **30 delivery orders**, played **twice
  with the seats swapped**. Each order needs **1–5 capacity** and pays at
  most **8–28 points** (its price ceiling).
- Each bot starts each leg with **24 capacity**. Cost is **3 points per
  capacity unit**.
- Both bots submit a hidden integer bid, or pass. A bid is valid only if it
  is **above cost**, **not above the ceiling**, and capacity suffices.
- The **lowest valid bid wins**. Equal bids go to the fixed seat priority:
  **Seat A** (shown in the arena; swapping seats gives each bot one leg of
  priority). No valid bid means the order goes to nobody.
- The winner spends the capacity and earns **bid − cost**. The higher total
  over both legs wins the duel; equal totals are a draw.

## Screens

1. **Arena** — pick bot A, bot B and a seed; play, pause, and step forward
   and back through all 60 orders with both bids, the winner, capacity and
   running score visible.
2. **Replay** — reopen any finished duel from its seed and step through
   every order, with the reason each order was won or lost. The seed and
   the short hash of the duel log are shown large.
3. **Leaderboard** — round-robin of all six built-in bots (each pair, both
   seat orders) with wins, draws, losses, league points (3 per win, 1 per
   draw) and average score.
4. **Version comparison** — bot version X and version Y face the same three
   opponents on the same seeds; see the score difference and every order
   where the result changed.
5. **Developer** — the bot interface, plus JSON export and import of a full
   duel log (the log hash is verified on import).

Built-in bots: **Sprint** (low bids, volume), **Marge** (margin first),
**Taktik** (adapts to capacity and orders left), **Zufall-fix** (seeded
pseudo-random), **Reserve** (hoards capacity) and **Kontra** (undercuts your
recent bids). Sprint, Marge, Taktik and Zufall-fix each ship two versions
for the comparison screen.

## Determinism

The same seed and the same two bots always produce exactly the same duel
log. Order generation and Zufall-fix derive everything from the seed; no
`Math.random()`, no clock. The replay screen shows the seed and a 12-hex
hash of the canonical log so two runs can be compared at a glance.

## Bot interface

A bot is a plain JavaScript function. On every order the engine calls it
once with the state that bot may see, and it returns an integer bid or
`null` to pass:

```js
function myBot(state) {
  const { order, cost, capacityLeft, ordersLeft } = state;
  if (capacityLeft < order.size) return null;      // pass
  if (order.ceiling <= cost) return null;          // no profitable bid
  const margin = ordersLeft <= 5 ? 1 : 3;
  return Math.min(order.ceiling, cost + margin);   // integer bid
}
```

`state` contains `seed`, `leg`, `orderIndex`, `ordersLeft`, `seat`,
`tiePrioritySeat`, `order` (`{ size, ceiling }`), `cost`, `costPerUnit`,
`capacityLeft`, `score`, `opponentScore`, and `history` (revealed orders
from this leg only). Derive any pseudo-randomness from `state.seed` so your
bot stays deterministic and replayable.

## Add a bot

1. Write your function in
   `game/src/bot-interface-and-reference-bots.js`.
2. Add `{ id, name, tagline, color, bid: myBot }` to `REFERENCE_BOTS`.
3. Reload — it appears in the Arena, Replay and Leaderboard automatically.
   To compare two versions of it, add both to `BOT_VERSIONS`.

## Repository layout

- `game/` — the app: `index.html`, `styles.css`,
  `src/bot-interface-and-reference-bots.js` (interface + bots),
  `src/duel-engine-replay-log.js` (engine, replay log, hash, leaderboard,
  version comparison, JSON export/import), `src/app-screens.js` (screens).
- `main.ts` — Node 22 entry program: copies `game/` and `screenshots/` to
  `/output` (or `MAKEFUN_OUTPUT_DIR`) and writes `dossier.json` via the
  vendored make.fun library in `vendor/makefun-game.ts` (unchanged).
- `screenshots/` — real captures of the running app.

## License

MIT — see [LICENSE](LICENSE).
