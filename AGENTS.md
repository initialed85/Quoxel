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
- Quake 1 assets for phase 2 live in `~/Projects/Home/Quake/WinQuake/id1` (pak0/pak1),
  not in this repo — don't commit game data.
