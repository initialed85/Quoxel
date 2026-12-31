# QUOXEL

Quake 1, in the browser, with everything made of **small destructible voxels**.

Phase 1 proof: a Three.js + TypeScript + Colyseus arena that proves the core loop —
Quake-feel first-person movement, a shotgun that carves real holes in a 4-unit voxel
world, voxel debris and sparks, and multiplayer state + destruction sync.

![QUOXEL](docs/screenshot.png)

## Play (phase 1 arena)

Live on home-dev: **https://quoxel.dev.initialed85.cc** (open two tabs to see each other).

```bash
npm install
npm run dev      # vite + colyseus on http://localhost:5173
```

Open the URL, click to deploy. Open a second browser/tab to see another ranger in the arena.

| Input | Action |
| --- | --- |
| `W A S D` | move (Quake accel / friction / air-strafe) |
| mouse | look (pointer lock) |
| `Space` | jump |
| `Shift` / `C` | duck |
| LMB | fire (carves a crater, throws debris) |
| `M` | mute procedural SFX |
| `Esc` | release mouse / pause |

## What's in the box

- **World** — a 512×512×172 unit room generated deterministically from a 128×64×128 grid
  of 4-unit voxels (pillars, a centre platform, crates, emissive ceiling panels).
  The same `shared/` generator runs on the server and every client.
- **Renderer** — chunked face-culled mesher with baked per-vertex ambient occlusion,
  procedural 128px texture atlas (no image assets), ACES tone mapping, soft shadows,
  HDR bloom, SMAA, vignette/grain/chromatic aberration, impact lights, volumetric dust
  motes and a spring-animated viewmodel.
- **Destruction** — server-authoritative hitscan DDA raycast → deterministic jittered
  sphere carve → removed voxel list broadcast to all clients → chunk remesh + instanced
  debris cubes + sparks/dust + tracers. Only chunks touching the edit are rebuilt.
- **Movement** — Quake-style `PM_Accelerate` / `PM_Friction` / air-strafe cap, gravity
  800, max speed 320, jump 270, ledge step-up (3 voxels), duck with headroom checks,
  axis-separated AABB voxel collision.
- **Multiplayer** — Colyseus room (`quoxel`, up to 16 players) replicates player schema
  at 20 Hz and broadcasts crater edits; remote players render as blocky Quake rangers
  with name tags and a walk cycle. Falls back to solo if the arena is unreachable.
- **Audio** — fully procedural WebAudio SFX (no assets yet).

## Layout

```
shared/        deterministic voxel world, raycast, carve, physics, movement, schema
server/        Colyseus room (authoritative world + edits) and prod entry
web/src/       Three.js client: engine, mesher, world view, weapon, fx, audio, net
tests/         node:test unit tests for the shared core
```

## Commands

```bash
npm run dev      # dev server (client + colyseus room on one port)
npm test         # shared voxel/raycast/carve/physics/movement tests
npm run build    # tsc --noEmit + client (dist/client) + server (dist/server)
npm start        # production server on :2567 (serves dist/client + websocket rooms)
```

## Roadmap

- [x] Phase 1: playable voxel arena, destruction, multiplayer
- [ ] Phase 2: Quake 1 resources — BSP → voxel world, MDL models, sounds (E1M1 playable)
- [ ] Phase 3: multiplayer on E1M1
- [ ] Phase 4: AI — co-op players vs enemies on E1M1
