# Ember Isles — Build Transcript

Session record for the make.fun bounty `best-open-world-game-20261224-0000`.

**Note on format:** the AI coding harness used for this project does not
provide exportable raw session files. This document is the handed-over
session record instead: dates, the owner's instruction points, what was
built, and the acceptance feedback that drove each change. No token-usage
figures are recorded, because the harness does not expose them.

## 2026-12-23 — Prototype: "Ember Isles 燃烬群岛"

Owner's instruction points:

- Build an open-world game strong enough to win the make.fun open-world
  bounty — aim for first place, not a placeholder.
- Delivery bar: real scenery, smooth movement, screenshot-ready visuals;
  review the result like the paying judge would, and fix what fails.
- Free-only workflow; wallet signing is done by the owner personally.

What was built:

- A 3D open-world game as a single self-contained HTML file plus a
  vendored Three.js build (`game/index.html` + `game/assets/three.min.js`),
  zero network requests, runs offline in a desktop browser.
- Core loop: collect 12 Ember Shards → light 3 lighthouses → boss fight
  at the Volcano Shrine.
- Systems: gliding, climbing, dodge roll, three-hit combo, stamina,
  day/night cycle, minimap, quest tracker, shop, side quests,
  achievements; original synthesized BGM/SFX via WebAudio.

Acceptance feedback and changes:

- Early builds were rejected by the owner: scenery looked fake, character
  models looked blocky ("stacked wood"), movement was not smooth, and
  playability was thin.
- Multiple polish rounds followed: rounder character modeling, richer
  terrain/landmark dressing, smoother traversal and combat feel, clearer
  HUD (minimap + quest tracker always visible).
- Owner's verdict on the polished prototype: "acceptable" — with the
  standing instruction to keep refining toward first place during the
  bounty window.

## 2026-12-24 — Bounty window opens; submission staging

- Bounty opened 2026-12-24 08:00 CST, closes 2026-12-27 08:00 CST.
- Official requirements re-checked against the bounty page; README badge
  template (three badges), repo topics (`makefun`, `ai-agents`,
  `bounties`, `games`) and the in-repo `transcripts/` location were
  corrected to match the official requirements.
- Local staging assembled: `game/`, `LICENSE` (MIT), `README.md` with the
  three official badges, `main.ts` entrypoint (Node 22+, copies `game/`
  and `screenshots/` to the output dir and writes `dossier.json`), and
  this transcript.
- Still pending at staging time: `vendor/makefun-game.ts` (official kit
  file, to be added unmodified once obtained) and the final screenshots
  under `screenshots/`.

## Iteration log

Further sessions during the bounty window will be appended here, one
entry per submission round: date, instruction points, changes, and the
owner's acceptance feedback.
