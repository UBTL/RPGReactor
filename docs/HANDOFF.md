# Handoff

Read [STATUS.md](STATUS.md) for open work. Earlier: [archive/handoff](archive/handoff/).

Changes belong in the editor changelog; behavior goes in the commit message and the guides. Size limits and the rollover are in [README.md](README.md#keeping-status-and-handoff-short); `docs-budget.test.cjs` enforces them.

## Where things stand (2026-12-06)

- **Development:** **0.99.8.3** released 2026-12-07 UTC; the next work opens 0.99.8.4. Runtime **20261206.15**, synced into all 18 (MZ Map Set, git-ignored, is the 18th). NW.js **0.120.0** everywhere.
- **CI:** green on main ([47726148556](https://github.com/Psychronic-Games/RPGReactor/actions/runs/47726148556), the commit 0.99.8.3 was cut from). Pull requests 114 to 119 (Xehanort88) merged; 116 to 119 read before merging (2026-12-06).
- **Windows machines:** the Iris Xe laptop (i5-1145G7), the Demo only; the MSI, RTX 3060 Laptop and Intel UHD (i5-10500H), all 16.
- **Published:** [0.99.8.3](https://github.com/Psychronic-Games/RPGReactor/releases/tag/v0.99.8.3), Latest (2026-12-07 UTC); the whole suite before the cut: 10,899 passed, 12 skipped. The 0.99.8.2 [itch devlog](https://psychronic.itch.io/rpg-reactor/devlog/1827314/rpg-reactor-09982-released) is posted; the 0.99.8.3 one is drafted (`docs/posts/itch-devlog-0.99.8.3.md`), waiting for the owner's yes.
- **Live demo:** demo.rpgreactor.org (the owner's VPS), runtime 20261115.12; one kept test account, `E2EChat1`. Admin `/reactor-online/admin`. Deploy: `deploy-vps.cjs`.
- **Forge:** humans have the new head since 2026-11-29; Props **62**, clothing Preview 61. Next: [CHARACTER-ASSEMBLY.md](CHARACTER-ASSEMBLY.md) step 1. Sound Effect Generator rebuilt 2026-12-03, its sounds not yet judged by ear.
- **Pre-release audit:** commands, Database, battles, maps, saving and building done (eight decisions open). Next: Forge tools (`docs/AUDIT-PLAN.md`).
- **3D models:** one folder each (2026-12-05); rigging and clothing: [OPEN-ITEMS](OPEN-ITEMS.md) 30.
- **Faces:** the owner's separate session with another model; leave face code alone, check `git status` before scripted edits.
- **Resume:** [OPEN-ITEMS.md](OPEN-ITEMS.md) and [STATUS.md](STATUS.md#open-work). V-Sync on by default; F2 shows what the machine could draw.

## 2026-12-13

- **Jolt Physics for limp bodies (experimental, cloud session on `claude/beautiful-ramanujan-9785ev`, not committed).** Controls › "Limp body physics": Built-in or Jolt Physics (`reactorPhysics.ragdollEngine`, `"reactor"` or `"jolt"`; a map may set its own). `runtime/reactor_jolt.js` builds a Jolt ragdoll from the same joint points as the built-in one (capsule limbs, rounded box torso, one-way hinges for knees and elbows, cones elsewhere, joint friction by limb weight, a height field of the map's ground around the body) and writes the points back, so `poseRagdoll` and the downed pose are unchanged. Jolt (`runtime/libs/jolt-physics.js` + `.wasm`, 3 MB, MIT) ships in the runtime and is copied into every project like three.js, nothing fetched from the internet; the game reads it from its own `js/libs` when a 3D map loads, only in a project that picks it; until it has loaded, or if it fails, a body uses the built-in ragdoll. `editor/build-scripts/vendor-jolt.cjs` converts the npm build to a plain script. Runtime **20261213.1**, synced into the Demo only (the one project in that checkout).
- **Measured (Node, the figure from `controls-physics`):** 40 drops all at rest within 7 s, 3 s on average; after the first second knees and elbows within 6° of their limits (the landing blow itself can force up to 22° for a few frames). Headless Chromium loads Jolt from a script tag in 122 ms. Not yet seen in NW.js or on a real model. Test: `jolt-ragdoll` (new).
- **Open:** changelog entries wait for 0.99.8.4 to open; a body sometimes comes to rest on its side (top shoulder 0.6-0.75 tiles up).
