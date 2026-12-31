import { Room, type Client } from "colyseus";
import { PLAYER_HEIGHT, SPAWN_POINT, VOXEL_SIZE } from "../shared/constants";
import {
	EDIT_KIND_EXPLOSION,
	EDIT_KIND_HITSCAN,
	EDIT_KIND_LIGHTNING,
	PlayerStateSchema,
	RoomStateSchema,
	type EditHit,
	type EditMessage,
	type FireMessage,
	type RoomState,
	type ShotMessage,
} from "../shared/net/schema";
import { WEAPONS, radiusVoxelsFor, type WeaponDef } from "../shared/weapons";
import { carveSphere, craterCentreWorld, encodeRemoved, type RemovedVoxel } from "../shared/voxel/carve";
import { playerCollides } from "../shared/voxel/physics";
import { raycastVoxel } from "../shared/voxel/raycast";
import { generateRoom, VoxelWorld } from "../shared/voxel/world";
import { loadQ1ServerMap } from "./q1Assets";

const MAX_FIRE_RANGE = 4096;
const MAX_PROJECTILES = 96;

export interface MoveMessage {
	x: number;
	y: number;
	z: number;
	yaw: number;
	pitch: number;
	duck: boolean;
	moving: boolean;
	onGround: boolean;
	weapon: number;
}

export interface QuoxelRoomOptions {
	map?: string; // "e1m1" (default) or "arena"
}

interface SpawnPoint {
	x: number;
	y: number;
	z: number;
	yaw: number;
}

interface Projectile {
	id: string;
	owner: string;
	weapon: number;
	def: WeaponDef;
	x: number;
	y: number;
	z: number;
	vx: number;
	vy: number;
	vz: number;
	gravity: number;
	radiusVoxels: number;
	life: number;
	explosive: boolean;
}

function isFiniteNumber(v: unknown): v is number {
	return typeof v === "number" && Number.isFinite(v);
}

function clamp(v: number, lo: number, hi: number): number {
	return v < lo ? lo : v > hi ? hi : v;
}

function quakeAngleToYaw(deg: number): number {
	const a = (deg * Math.PI) / 180;
	return Math.atan2(-Math.cos(a), Math.sin(a));
}

export class QuoxelRoom extends Room<{ state: RoomState }> {
	private world!: VoxelWorld;
	private mapName = "e1m1";
	private spawns: SpawnPoint[] = [];
	private lastFireAt = new Map<string, number>();
	private spawnCounter = 0;
	private projectiles: Projectile[] = [];
	private projectileSeq = 0;

	onCreate(options?: QuoxelRoomOptions): void {
		this.mapName = options?.map ?? "e1m1";
		if (this.mapName === "arena") {
			this.world = generateRoom(new VoxelWorld());
			this.spawns.push({ x: SPAWN_POINT.x, y: SPAWN_POINT.y, z: SPAWN_POINT.z, yaw: 0 });
			for (let i = 0; i < 6; i++) {
				const a = (i * Math.PI * 2) / 6;
				this.spawns.push({
					x: SPAWN_POINT.x + Math.cos(a) * 22 * VOXEL_SIZE,
					y: 4 * VOXEL_SIZE,
					z: SPAWN_POINT.z + Math.sin(a) * 22 * VOXEL_SIZE,
					yaw: Math.atan2(-Math.cos(a), -Math.sin(a)),
				});
			}
		} else {
			const loaded = loadQ1ServerMap(this.mapName);
			this.world = loaded.world;
			const meta = loaded.meta;
			this.spawns.push({ x: meta.spawn[0], y: meta.spawn[1], z: meta.spawn[2], yaw: meta.spawnYaw });
			for (const e of meta.entities) {
				if ((e.classname === "info_player_deathmatch" || e.classname === "info_player_coop") && e.origin) {
					const yaw = quakeAngleToYaw(typeof e.angle === "number" ? e.angle : 0);
					this.spawns.push({ x: e.origin[0], y: e.origin[1] - 24 + 1, z: e.origin[2], yaw });
				}
			}
			for (const s of this.spawns) this.liftToClearSpace(s);
			console.log(
				`[quoxel] room map=${this.mapName} grid=${this.world.sx}x${this.world.sy}x${this.world.sz} voxel=${this.world.voxelSize} spawns=${this.spawns.length}`,
			);
		}

		this.setState(new RoomStateSchema());
		this.maxClients = 16;
		this.patchRate = 50;
		this.setSimulationInterval((deltaMs) => this.stepProjectiles(Math.min(0.1, deltaMs / 1000)), 33);

		this.onMessage("move", (client, msg: MoveMessage) => {
			const player = this.state.players.get(client.sessionId);
			if (!player || !msg) return;
			if (!isFiniteNumber(msg.x) || !isFiniteNumber(msg.y) || !isFiniteNumber(msg.z)) return;
			const margin = this.world.voxelSize * 4;
			player.x = clamp(msg.x, this.world.minWorldX - margin, this.world.maxWorldX + margin);
			player.y = clamp(msg.y, this.world.minWorldY - margin, this.world.maxWorldY + margin);
			player.z = clamp(msg.z, this.world.minWorldZ - margin, this.world.maxWorldZ + margin);
			if (isFiniteNumber(msg.yaw)) player.yaw = msg.yaw;
			if (isFiniteNumber(msg.pitch)) player.pitch = clamp(msg.pitch, -Math.PI / 2, Math.PI / 2);
			if (isFiniteNumber(msg.weapon)) player.weapon = clamp(Math.floor(msg.weapon), 0, WEAPONS.length - 1);
			player.duck = !!msg.duck;
			player.moving = !!msg.moving;
			player.onGround = !!msg.onGround;
		});

		this.onMessage("fire", (client: Client, msg: FireMessage) => this.handleFire(client, msg));
	}

	private liftToClearSpace(s: SpawnPoint): void {
		for (let i = 0; i < 16; i++) {
			if (!playerCollides(this.world, s.x, s.y, s.z, PLAYER_HEIGHT)) return;
			s.y += this.world.voxelSize;
		}
	}

	private handleFire(client: Client, msg: FireMessage): void {
		if (!msg) return;
		const weaponIdx = Math.floor(msg.weapon);
		const def = WEAPONS[weaponIdx];
		if (!def) return;
		const { ox, oy, oz, rays } = msg;
		if (![ox, oy, oz].every(isFiniteNumber) || !Array.isArray(rays) || rays.length < 3) return;

		const now = Date.now();
		const key = `${client.sessionId}:${weaponIdx}`;
		const last = this.lastFireAt.get(key) ?? 0;
		// lightning ticks fast; other weapons respect their cooldown (a little slack for jitter)
		const minInterval = def.kind === "lightning" ? 30 : Math.max(40, def.cooldownMs * 0.72);
		if (now - last < minInterval) return;
		this.lastFireAt.set(key, now);

		if (def.kind === "projectile") {
			if (this.projectiles.length >= MAX_PROJECTILES) return;
			const [dx, dy, dz] = rays;
			if (![dx, dy, dz].every(isFiniteNumber)) return;
			const len = Math.hypot(dx, dy, dz);
			if (len < 1e-6) return;
			const ndx = dx / len;
			const ndy = dy / len;
			const ndz = dz / len;
			const pdef = def.projectile!;
			// start a little in front of the eye so the projectile doesn't spawn inside geometry
			const sx = ox + ndx * 10;
			const sy = oy + ndy * 10;
			const sz = oz + ndz * 10;
			const id = `${client.sessionId}:${++this.projectileSeq}`;
			this.projectiles.push({
				id,
				owner: client.sessionId,
				weapon: weaponIdx,
				def,
				x: sx,
				y: sy,
				z: sz,
				vx: ndx * pdef.speed,
				vy: ndy * pdef.speed,
				vz: ndz * pdef.speed,
				gravity: pdef.gravity,
				radiusVoxels: radiusVoxelsFor(pdef.radiusUnits, this.world.voxelSize),
				life: pdef.lifeSec,
				explosive: pdef.explosion,
			});
			const shot: ShotMessage = { shooter: client.sessionId, weapon: weaponIdx, id, ox, oy, oz, dx: ndx, dy: ndy, dz: ndz };
			this.broadcast("shot", shot);
			return;
		}

		// hitscan (shotguns, axe melee, single ray, or lightning tick)
		const maxRange = def.range ?? MAX_FIRE_RANGE;
		const radiusVoxels = radiusVoxelsFor(def.carveUnits, this.world.voxelSize);
		const removed: RemovedVoxel[] = [];
		const hits: EditHit[] = [];
		const rayCount = Math.min(def.kind === "lightning" ? 1 : def.pellets, Math.floor(rays.length / 3), 24);
		for (let i = 0; i < rayCount; i++) {
			const dx = rays[i * 3];
			const dy = rays[i * 3 + 1];
			const dz = rays[i * 3 + 2];
			if (![dx, dy, dz].every(isFiniteNumber)) continue;
			const len = Math.hypot(dx, dy, dz);
			if (len < 1e-6) continue;
			const ndx = dx / len;
			const ndy = dy / len;
			const ndz = dz / len;
			const hit = raycastVoxel(this.world, ox, oy, oz, ndx, ndy, ndz, maxRange);
			if (hit) {
				const hx = ox + ndx * hit.t;
				const hy = oy + ndy * hit.t;
				const hz = oz + ndz * hit.t;
				const centre = craterCentreWorld(this.world, hit, radiusVoxels);
				carveSphere(this.world, centre[0], centre[1], centre[2], radiusVoxels, removed);
				hits.push({ hx, hy, hz, nx: hit.nx, ny: hit.ny, nz: hit.nz });
			} else {
				hits.push({ hx: ox + ndx * maxRange, hy: oy + ndy * maxRange, hz: oz + ndz * maxRange, nx: 0, ny: 0, nz: 0 });
			}
		}
		if (hits.length === 0) return;

		const kind = def.kind === "lightning" ? EDIT_KIND_LIGHTNING : EDIT_KIND_HITSCAN;
		const message: EditMessage = {
			shooter: client.sessionId,
			weapon: weaponIdx,
			kind,
			ox,
			oy,
			oz,
			hits,
			edits: encodeRemoved(removed),
		};
		this.broadcast("edit", message);
	}

	private stepProjectiles(dt: number): void {
		if (this.projectiles.length === 0) return;
		for (let i = this.projectiles.length - 1; i >= 0; i--) {
			const p = this.projectiles[i];
			p.life -= dt;
			if (p.life <= 0) {
				this.projectiles.splice(i, 1);
				continue;
			}
			p.vy -= p.gravity * dt;
			const mx = p.vx * dt;
			const my = p.vy * dt;
			const mz = p.vz * dt;
			const dist = Math.hypot(mx, my, mz);
			if (dist < 1e-6) continue;
			const dx = mx / dist;
			const dy = my / dist;
			const dz = mz / dist;
			const hit = raycastVoxel(this.world, p.x, p.y, p.z, dx, dy, dz, dist);
			if (hit) {
				const hx = p.x + dx * hit.t;
				const hy = p.y + dy * hit.t;
				const hz = p.z + dz * hit.t;
				const removed: RemovedVoxel[] = [];
				const centre = craterCentreWorld(this.world, hit, p.radiusVoxels);
				carveSphere(this.world, centre[0], centre[1], centre[2], p.radiusVoxels, removed);
				const message: EditMessage = {
					shooter: p.owner,
					weapon: p.weapon,
					kind: p.explosive ? EDIT_KIND_EXPLOSION : EDIT_KIND_HITSCAN,
					ox: p.x,
					oy: p.y,
					oz: p.z,
					hits: [{ hx, hy, hz, nx: hit.nx, ny: hit.ny, nz: hit.nz }],
					edits: encodeRemoved(removed),
					projId: p.id,
				};
				this.broadcast("edit", message);
				this.projectiles.splice(i, 1);
				continue;
			}
			p.x += mx;
			p.y += my;
			p.z += mz;
			const margin = 256;
			if (
				p.x < this.world.minWorldX - margin ||
				p.x > this.world.maxWorldX + margin ||
				p.y < this.world.minWorldY - margin ||
				p.y > this.world.maxWorldY + margin ||
				p.z < this.world.minWorldZ - margin ||
				p.z > this.world.maxWorldZ + margin
			) {
				this.projectiles.splice(i, 1);
			}
		}
	}

	onJoin(client: Client, options?: { name?: string }): void {
		const player = new PlayerStateSchema();
		const rawName = typeof options?.name === "string" ? options.name.trim().slice(0, 16) : "";
		player.name = rawName || `player-${client.sessionId.slice(0, 4)}`;

		const spawn = this.spawns[this.spawnCounter % this.spawns.length];
		const ring = Math.floor(this.spawnCounter / this.spawns.length);
		this.spawnCounter++;
		const offset = ring * this.world.voxelSize;
		player.x = spawn.x + offset;
		player.y = spawn.y;
		player.z = spawn.z;
		player.yaw = spawn.yaw;
		player.pitch = 0;
		player.duck = false;
		player.moving = false;
		player.onGround = true;
		player.fireSeq = 0;
		player.weapon = 0;

		this.state.players.set(client.sessionId, player);
	}

	onLeave(client: Client): void {
		this.state.players.delete(client.sessionId);
		for (const key of [...this.lastFireAt.keys()]) {
			if (key.startsWith(`${client.sessionId}:`)) this.lastFireAt.delete(key);
		}
		this.projectiles = this.projectiles.filter((p) => p.owner !== client.sessionId);
	}
}
