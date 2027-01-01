# AGENTS.md — Quoxel

Quake 1 in the browser, everything small destructible voxels. Three.js + TS + Colyseus.

## Commands

- `npm run dev` — Vite serves the client AND hosts the Colyseus rooms on :5173
  (`colyseus/vite` plugin imports `server/index.ts`; there is no separate dev server).
- `npm test` — `node --import tsx --test tests/*.test.ts` (shared core unit tests).
- `npm run build` — tsc + Vite: the Colyseus plugin forces two outputs,
  `dist/client` (static SPA) and `dist/server/server.mjs` (virtual entry, listens on :2567).
- `npm start` — `NODE_ENV=production node dist/server/server.mjs`; static files come from
  `dist/client` relative to cwd. No tsx/TypeScript at runtime.

## Conventions / gotchas

- Units are **Quake units** everywhere in physics/world (player 56u tall, 4u voxels).
  World grid is 128×64×128 voxels; interior x,z ∈ [4, 123], y ∈ [4, CEIL_Y].
- `shared/` is imported by both client and server. Server is authoritative for destruction:
  client sends `fire {ox,oy,oz,dx,dy,dz}`, server raycasts/carves/broadcasts `edit`
  (flat `[x,y,z,type,...]` removed list + hit point + shooter). Clients apply + remesh +
  spawn debris. Keep carve deterministic (hash-jittered) so worlds agree.
- Mesher: chunk = 32³, face-culled, per-vertex AO in the colour attribute, light voxels go
  into a separate MeshBasicMaterial geometry so they bloom. Rebuild touches only chunks
  around the edit (incl. neighbours if the voxel is on a chunk border).
- Coarse-collision uses local AABB + `moveAxis` (sub-step 2u, snap to voxel face). Step-up
  is 3 voxels. All movement lives in `shared/player/movement.ts` (tested, no three.js).
- Schema uses the functional API (`schema({...})` from `@colyseus/schema`). Client `onMessage("*")`
  routes by type string.
- Renderer: WebGLRenderer(antialias:false) → EffectComposer(RenderPass → UnrealBloom →
  FinalShader → SMAAShadowPass → OutputPass). PCFShadowMap (PCFSoftShadowMap removed in r185+).
- Wire debug/test hooks live on `window.__quoxel` (ready, stats, shoot, look, setKey, start).
- Quake 1 pak lives in `~/Projects/Home/Quake/WinQuake/id1` (pak0/pak1). `npm run convert:q1`
  regenerates `public/q1/` (e1m1.json/bin, atlas.bin, palette.lmp, mdl/, sounds/) from it;
  those generated assets ARE committed so CI/Docker can build without the pak. Converter
  flags: `--map e1m1 --pak <dir> --out <dir>`. Voxel size 8u; grid dims/origin are in the
  JSON meta (not global constants — `VoxelWorld` carries `voxelSize` + `originX/Y/Z`).
- Q1 rendering: `web/src/q1/material.ts` patches `#include <map_fragment>` (NOT the
  expanded chunk — onBeforeCompile sees raw includes) to sample a `DataArrayTexture`
  via `layer` attribute; `q1Mesher.ts` builds world-aligned UVs + vertex colour =
  coarse light volume (trilinear) × AO (unlit MeshBasicMaterial). `WorldView` supports
  lazy chunk streaming (`lazyRadiusChunks`) for the 504-chunk E1M1 grid; edits to
  unloaded chunks just stay in the grid until loaded.
- Server loads the same `public/q1` (or `dist/client/q1` in prod) via `server/q1Assets.ts`.
  Room names: `quoxel` (defineRoom defaultOptions `{map:"e1m1"}`), `arena` (`{map:"arena"}`).
- Weapons: `shared/weapons.ts` is the single source of truth (7 defs: kind
  hitscan/projectile/lightning, pellets, spread, carveUnits, projectile speed/gravity/
  radius, cooldowns, sounds). Server `handleFire` carves hitscan/lightning (multi-ray,
  capped 24) and simulates projectiles in `setSimulationInterval(33ms)` broadcasting
  `edit` (kind 0 hitscan / 1 explosion / 2 lightning, hits[]) and `shot` (projectile
  spawn) messages; clients render from those (`applyEditMessage`, `handleShot`).
  Viewmodels: `web/src/q1/viewmodel.ts` loads all `v_*.mdl` (real Quake first-person
  models; authored eye-centred so we anchor each model bottom-right via bbox,
  rotation.y=π/2); `web/src/q1/projectiles.ts` renders grenade/missile MDLs + nails.
  Radius helper `radiusVoxelsFor` floors at 1.35 voxels so every hit chips voxels.
- Monsters: `shared/monsters.ts` defs (grunt = `soldier.mdl`, dog = `dog.mdl`); server
  spawns from meta entities (`monster_army`/`monster_dog`) into `state.enemies`
  (EnemyStateSchema: kind/x/y/z/yaw/anim 0 idle 1 walk 2 attack 3 pain 4 dead). AI runs
  inside the 33ms simulation interval (every ~66ms): LOS raycast → chase via
  `moveBoxAxis` + step-up → attack (grunt hitscan burst broadcasts `enemyShot`, dog
  melee) → damagePlayer (schema health, respawn after 2.6s via `respawn` message to the
  client). Player shots check `rayHitEnemy` before the wall ray (hit stops on monster,
  no carve; `enemyHits`/`killed` in EditMessage for hit markers); explosions call
  `explodeAt` for radius-falloff damage. Client: `web/src/q1/monsters.ts` interpolates,
  animates frames from MDL frame-name prefixes, emits sound/death events.
- MDL: `web/src/q1/mdl.ts` parses IDPO v6 (paletted skins via `palette.lmp`, frames
  converted Quake(x,y,z) → engine(x,z,-y)); `items.ts` renders item entities bobbing/spinning;
  `remotePlayers.ts` uses `player.mdl` ranger (yawOffset +π/2, mesh y+24 for feet anchor).
- Quake map textures/lightmaps come from the BSP itself (miptex + lighting lump); the
  `gfx/palette.lmp` is only needed for MDL skins and miptex palettes at convert time.
