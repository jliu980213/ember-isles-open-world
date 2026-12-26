# Ember Isles — 12 Shards · 3 Lighthouses · 8 Landmarks · 6 Chests · 12 Golden Bells · 6 Sky Rings · Living Village · 3-Phase Golem Boss

[![make.fun · best-open-world-game-20261224-0000](https://make.fun/badge/best-open-world-game-20261224-0000.svg)](https://make.fun/bounty/best-open-world-game-20261224-0000?utm_source=github&utm_medium=readme&utm_campaign=best-open-world-game-20261224-0000)
[![rank](https://make.fun/badge/best-open-world-game-20261224-0000/jliu980213/ember-isles-open-world/rank.svg)](https://make.fun/bounty/best-open-world-game-20261224-0000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-open-world-game-20261224-0000)
[![reward](https://make.fun/badge/best-open-world-game-20261224-0000/jliu980213/ember-isles-open-world/reward.svg)](https://make.fun/bounty/best-open-world-game-20261224-0000?utm_source=github&utm_medium=readme&utm_campaign=best-open-world-game-20261224-0000)

A 3D open-world exploration game in the browser: an archipelago of ember-lit
islands, three dark lighthouses, and a volcano shrine. Built with Three.js,
fully offline — no network requests, no build step.

![3-phase golem boss — hero, boss HP bar, 12/12 shards, 3/3 lighthouses](screenshots/1-boss.jpg)
![Gliding over the archipelago — minimap, quest tracker, lighthouse beam](screenshots/2-glide.jpg)
![Village life — NPC quests, market stall, lantern strings, day-night cycle](screenshots/3-village.jpg)
![Village at night — lit windows, lantern festival, 2/3 lighthouses burning](screenshots/4-night.jpg)

## The loop

1. **Collect 12 Ember Shards** scattered across the islands — on cliffs,
   in ruins, guarded by enemies.
2. **Light the 3 lighthouses** — each one needs shards and a climb; its
   beam sweeps the sea and reveals the route onward.
3. **Face the boss at the Volcano Shrine** — with all three beams lit, the
   shrine gate opens for the final fight.

Side quests, a village shop and achievements run alongside the main line,
so exploration always pays off.

## Systems

- **Traversal**: run, jump, **glide** from any height, **climb** cliffs and
  towers, **dodge roll** — all gated by a **stamina** wheel that refills
  on the ground.
- **Combat**: **three-hit combo** sword chain, dodge-roll i-frames,
  enemy health bars and telegraphed attacks, a multi-phase shrine boss.
- **World**: procedural island terrain with village, paths, ruins and
  landmarks; **day/night cycle** with lighthouse beams and village lights
  at night; sea, sky and weather ambience.
- **Living village**: wandering villagers on daily routes, chickens and
  sheep, a turning **windmill**, market clutter, stone lanterns, laundry
  lines, pollen and falling leaves.
- **Collect & fly**: **12 golden bells** hidden across the isles, **6 sky
  rings** to glide through, **wishing stones** that grant a small blessing.
- **HUD & meta**: **minimap** with quest markers, **quest tracker**,
  **shop** (spend shards/coins on upgrades and healing), **side quests**,
  **achievements**, pause menu.

## Controls

| Input | Action |
|---|---|
| `W A S D` | Move |
| Mouse | Camera / look |
| `Space` | Jump; hold in air to glide |
| `J` | Attack (press repeatedly for the 3-hit combo) |
| `K` | Dodge roll |
| `E` | Interact (talk, light lighthouse, shop, pick up) |
| `Q` | Use healing item |
| `P` | Pause |

Climbing is automatic: run into a climbable wall and keep moving up;
stamina drains while climbing and gliding.

## Run it (offline)

No server, no install, no network:

- Open `game/index.html` directly in a desktop browser (Chrome recommended).
  The only file it loads is `game/assets/three.min.js`, by relative path.
- Or run the entrypoint, which copies `game/` and `screenshots/` into an
  output directory (default `out/`, override with `MAKEFUN_OUTPUT_DIR`)
  and writes a `dossier.json` describing the entry:

```sh
node main.ts            # Node 22+
```

Then open `out/game/index.html`.

## Tech & attribution

- Game code: single self-contained `game/index.html` (HTML/CSS/JS, no
  external requests — verified by grep: zero `http(s)://` references).
- Rendering: [Three.js](https://threejs.org/) (`game/assets/three.min.js`),
  MIT License, © Three.js contributors. The library file is vendored
  unmodified; this attribution covers its license notice.
- Music & sound: original, synthesized in-browser with WebAudio — no
  sampled or third-party audio.
- Art: all geometry, colors and text are original to this project.
- License: MIT, see `LICENSE`.

## Submission notes

- Entry for the make.fun bounty **best-open-world-game-20261224-0000**.
- `vendor/makefun-game.ts`: copied from the official make.fun kit unchanged;
  `main.ts` imports `buildDossier` from it to write `dossier.json`.
- Build session records are uploaded with the entry as a transcript bundle.

## Systems added in the competition window

- `game/ember-weather.js` — dynamic weather state machine (clear, breeze,
  ember-rain, storm) with particle systems that follow the player.
- `game/ember-journal.js` — exploration journal persisting landmark
  discoveries, achievements and play statistics across sessions.
- `game/ember-quests.js` — faction quest chains, daily bounties with
  deterministic generation, NPC dialogue trees and reputation tiers.
- `game/ember-crafting.js` — gathering nodes, inventory with weight and
  freshness, crafting stations, cooking, and a three-shop economy with
  daily price movement and haggling.
- `game/ember-wildlife.js` — twenty-four species across land, sky and
  water, biome ecology scoring, fishing, and an insect field guide.
- `game/ember-audio.js` — adaptive procedural score that follows time of
  day and weather, plus a synthesized sound-effect library and mixer.
- `game/ember-dungeons.js` — seeded procedural dungeons: BSP rooms,
  traps, elite affixes, boss floors, loot tables and expedition scoring.
- `game/ember-sailing.js` — sail polar physics, currents, port trading
  routes, ship upgrades, storms and chart exploration.
- `game/ember-companions.js` — recruitable companions with affinity,
  skill trees, feeding, evolution and combat orders.

Every module is plain JavaScript with no network access, failure-isolated
from the core quest, and independently testable under Node.
