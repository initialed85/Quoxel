# QUOXEL

Quake 1, in the browser, with everything made of **small destructible voxels**.

Phase 2: **E1M1 is voxelised from the real Quake 1 BSP** — authentic Quake textures,
lightmaps, item MDLs, the Ranger model and Quake WAV sounds — with Quake-feel movement,
a shotgun that carves real holes in the voxel world, and multiplayer sync.

The original phase-1 arena is still available at `/index.html?map=arena`.

![QUOXEL](docs/screenshot.png)

## Play (E1M1)

Live on home-dev: **https://quoxel.dev.initialed85.cc** (open two tabs to see each other).
Use `?map=arena` for the phase-1 test room.

```bash
npm install
npm run dev      # vite + colyseus on http://localhost:5173
```

Open the URL, click to deploy. You spawn at E1M1's `info_player_start`.
Open a second browser/tab to see another Ranger in the map.

| Input | Action |
| --- | --- |
| `W A S D` | move (Quake accel / friction / air-strafe) |
| mouse | look (pointer lock) |
| `Space` | jump |
| `Shift` / `C` | duck |
| LMB | fire current weapon |
| `1`-`8` / wheel | select weapon (AXE, SG, SSG, NG, SNG, GL, RL, LG) |
| `Q` | last weapon |
| `M` | mute SFX |
| `Esc` | release mouse / pause |

## What's in the box

- **E1M1 voxel map** — `tools/convert-q1.ts` reads `e1m1.bsp` (+ palette, item MDLs,
  sounds) straight from the Quake pak and bakes a 266×112×438 grid of 8-unit voxels:
  solidity from BSP `pointContents`, per-voxel texture layer from the matching BSP face
  (plane + polygon lookup), a 32-unit coarse light volume sampled from the BSP lightmaps,
  entities/items/spawns, a 68-layer 128×128 RGBA texture array and RLE-compressed grid
  (`public/q1/`, ~6MB). Rendering: WebGL2 `sampler2DArray` material with world-aligned
  UVs, vertex-coloured (desaturated) lightmap × AO, sky faces rendered as a bright blue
  sky-with-clouds layer, lazy chunk streaming around the player.
  Item pickups (shotgun, nailgun, armor, artifacts…) are rendered from their real
  `.mdl` models, and remote players use the real `player.mdl` Ranger with stand/run frames.
- **Arena (phase 1)** — the 512×512×172 unit test room: 128×64×128 grid of 4-unit voxels
  with dynamic lights, shadows, emissive ceiling panels (`?map=arena`).
- **Renderer** — chunked face-culled mesher with baked per-vertex ambient occlusion,
  procedural 128px texture atlas (no image assets), ACES tone mapping, soft shadows,
  HDR bloom, SMAA, vignette/grain/chromatic aberration, impact lights, volumetric dust
  motes and a spring-animated viewmodel.
- **Destruction** — server-authoritative hitscan DDA raycast → deterministic jittered
  sphere carve → removed voxel list broadcast to all clients → chunk remesh + instanced
  debris cubes + sparks/dust + tracers. Only chunks touching the edit are rebuilt.
- **All 8 Quake weapons** (`shared/weapons.ts`) with real first-person view models
  (`v_axe`, `v_shot`, `v_shot2`, `v_nail`, `v_nail2`, `v_rock`, `v_rock2`, `v_light` MDLs,
  frame fire animations, bob/sway/recoil/muzzle flash) and distinct voxel impacts:
  - **Axe** (slot 1, infinite ammo) — melee swing (86u reach), chops a chunk out of
    whatever is in front of you.
  - **Shotgun / Super Shotgun** — 6 / 14 pellet spread hitscan, each pellet chips its own
    small crater (ragged shotgun blasts in walls).
  - **Nailgun / Super Nailgun** — fast server-simulated nail projectiles (10/18 per sec)
    that chip small holes; visible nails with trails.
  - **Grenade Launcher** — arcing projectile (gravity 800), explodes on impact with a
    ~104u blast, fireball, debris shower and screen shake.
  - **Rocket Launcher** — straight fast rocket (`missile.mdl`), ~128u explosion.
  - **Lightning Gun** — continuous fast-tick hitscan with a jagged additive beam, bright
    impact flash and rapid tunnel-carving.
  Server simulates projectiles + carves authoritatively (per-weapon cooldowns, pooled
  projectiles, multi-ray hitscan edits) and clients render local visual projectiles,
  beams, explosions and tracers from shared weapon defs.
- **Monsters & combat** — E1M1's 34 grunts (`monster_army`) and 8 rottweilers
  (`monster_dog`) spawn from the map entities as server-authoritative enemies
  (`soldier.mdl` / `dog.mdl` with idle/walk/attack/pain/death frame animation, sight
  growls, pain/death sounds, light-tinted to match their room). Simple AI: line-of-sight
  aggro, voxel collision chase with ledge step-up, grunt 3-pellet hitscan bursts
  (up to ~950u, punished by cover/destruction), dog melee bites. Every weapon damages
  them (axe 30, shotgun pellets 4 each, nails 18, lightning 12/tick, rocket/grenade
  blast falloff) with crosshair hit markers + flesh-hit sound; explosions hurt all
  monsters in their blast radius. Players have **health** (HUD, damage flash, pain
  sound, death overlay) and server-driven respawn after 2.6s.
- **Sounds** — Quake WAVs for every weapon (guncock, shotgn2, spike2, grenade, rocket1i,
  lstart, explosions, ricochets, tink, jump/land) extracted by the converter and played
  via WebAudio, with procedural synth SFX as fallback.
- **Movement** — Quake-style `PM_Accelerate` / `PM_Friction` / air-strafe cap, gravity
  800, max speed 320, jump 270, ledge step-up (3 voxels), duck with headroom checks,
  axis-separated AABB voxel collision.
- **Multiplayer** — Colyseus room (`quoxel`, up to 16 players) replicates player schema
  at 20 Hz and broadcasts crater edits; remote players render as blocky Quake rangers
  with name tags and a walk cycle. Falls back to solo if the arena is unreachable.

## Layout

```
shared/        voxel world, raycast, carve, physics, movement, schema, q1 map format+loader
tools/         convert-q1.ts (BSP → voxel converter) + bsp.ts parser
server/        Colyseus room (authoritative world + edits), q1 asset loader, prod entry
web/src/       Three.js client: engine, meshers, world view, weapon, fx, audio, net
web/src/q1/    texture-array material, Q1 chunk mesher, MDL loader, item entities
public/q1/     converted E1M1 assets (generated by tools/convert-q1.ts)
tests/         node:test unit tests for the shared core (+ converted asset sanity)
```

## Commands

```bash
npm run dev         # dev server (client + colyseus room on one port)
npm test            # unit tests (voxel core, q1 format, converted E1M1 sanity)
npm run convert:q1  # regenerate public/q1/ from the Quake pak (see AGENTS.md for the path)
npm run build       # tsc --noEmit + client (dist/client) + server (dist/server)
npm start           # production server on :2567 (serves dist/client + websocket rooms)
```

## Known limits (phase 2)

- Doors/platforms/buttons are not simulated yet — their submodel brushes are omitted, so
  doorways are simply open. Only E1M1's grunts and dogs are implemented (no ogres/shalraths);
  monsters don't alert each other or fight each other yet; no monster projectiles.
  Pickups are scenery only (health/ammo/weapons don't change state yet).
- Ammo/health boxes are BSP item models (`maps/b_*.bsp`), not yet rendered; MDL item
  pickups (weapons, armor, artifacts) are.
- Water/lava/slime are treated as air; no swimming.
- Crater carve is a local sphere — no structural collapse/falling brushes yet.

## Roadmap

- [x] Phase 1: playable voxel arena, destruction, multiplayer
- [x] Phase 2: Quake 1 resources — BSP → voxel E1M1, WAD/BSP textures, lightmaps, MDL
      models (items + Ranger), Quake WAV sounds — E1M1 playable
- [x] Phase 3 (early): E1M1 multiplayer (same Colyseus room/edit sync as the arena)
- [x] Real Quake first-person weapon models + all 7 weapons with unique voxel impacts
- [ ] Phase 3.5: doors/platforms/triggers, ammo/health BSP items, water/lava
- [x] Phase 4 (first pass): grunts + dogs with AI, combat, player health/death/respawn
- [ ] Phase 4.5: monster infighting/alert propagation, more monster types (ogres, shalraths),
      projectiles for monsters
- [ ] Pickups (health/ammo/armour/keys), doors/plats/triggers, level exit
