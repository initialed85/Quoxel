import { Room, type Client } from "colyseus";
import { PLAYER_HEIGHT, SPAWN_POINT, VOXEL_SIZE } from "../shared/constants";
import {
	EDIT_KIND_EXPLOSION,
	EDIT_KIND_HITSCAN,
	EDIT_KIND_LIGHTNING,
	EnemyStateSchema,
	PlayerStateSchema,
	RoomStateSchema,
	type EditHit,
	type EditMessage,
	type EnemyState,
	type EnemyShotMessage,
	type FireMessage,
	type RespawnMessage,
	type RoomState,
	type ShotMessage,
} from "../shared/net/schema";
import { MONSTERS, type MonsterDef } from "../shared/monsters";
import { WEAPONS, radiusVoxelsFor, type WeaponDef } from "../shared/weapons";
import { carveSphere, craterCentreWorld, encodeRemoved, type RemovedVoxel } from "../shared/voxel/carve";
import { boxCollides, moveBoxAxis, playerCollides, rayBox } from "../shared/voxel/physics";
import { raycastVoxel } from "../shared/voxel/raycast";
import { generateRoom, VoxelWorld } from "../shared/voxel/world";
import { loadQ1ServerMap } from "./q1Assets";

const MAX_FIRE_RANGE = 4096;
const MAX_PROJECTILES = 96;
const PLAYER_HALF_W = 14;
const PLAYER_BOX_HEIGHT = 58;
const GRAVITY = 800;
const RESPAWN_MS = 2600;
const CORPSE_MS = 9000;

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

interface EnemyRuntime {
	id: string;
	def: MonsterDef;
	state: EnemyState;
	health: number;
	vy: number;
	nextAttackAt: number;
	attackUntil: number;
	painUntil: number;
	deadAt: number;
	lastX: number;
	lastZ: number;
	hasLast: boolean;
}

interface PlayerTarget {
	sessionId: string;
	x: number;
	y: number;
	z: number;
}

function isFiniteNumber(v: unknown): v is number {
	return typeof v === "number" && Number.isFinite(v);
}

function clamp(v: number, lo: number, hi: number): number {
	return v < lo ? lo : v > hi ? hi : v;
}

function randInt(lo: number, hi: number): number {
	return lo + Math.floor(Math.random() * (hi - lo + 1));
}

function quakeAngleToYaw(deg: number): number {
	const a = (deg * Math.PI) / 180;
	return Math.atan2(-Math.cos(a), Math.sin(a));
}

function turnToward(current: number, target: number, maxStep: number): number {
	let d = target - current;
	while (d > Math.PI) d -= Math.PI * 2;
	while (d < -Math.PI) d += Math.PI * 2;
	if (Math.abs(d) <= maxStep) return target;
	return current + Math.sign(d) * maxStep;
}

export class QuoxelRoom extends Room<{ state: RoomState }> {
	private world!: VoxelWorld;
	private mapName = "e1m1";
	private spawns: SpawnPoint[] = [];
	private lastFireAt = new Map<string, number>();
	private spawnCounter = 0;
	private projectiles: Projectile[] = [];
	private projectileSeq = 0;
	private enemies = new Map<string, EnemyRuntime>();
	private respawnAt = new Map<string, number>();
	private aiAccum = 0;

	onCreate(options?: QuoxelRoomOptions): void {
		this.mapName = options?.map ?? "e1m1";
		let monsterEntities: Array<{ classname: string; origin: [number, number, number]; angle: number }> = [];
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
				if (e.origin && e.classname.startsWith("monster_")) {
					monsterEntities.push({
						classname: e.classname,
						origin: e.origin,
						angle: typeof e.angle === "number" ? e.angle : 0,
					});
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

		if (monsterEntities.length > 0) this.spawnMonsters(monsterEntities);

		this.setSimulationInterval((deltaMs) => {
			const dt = Math.min(0.1, deltaMs / 1000);
			this.stepProjectiles(dt);
			this.aiAccum += dt;
			if (this.aiAccum >= 0.066) {
				const adt = this.aiAccum;
				this.aiAccum = 0;
				this.stepAI(adt);
			}
		}, 33);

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

	// ---------- monsters ----------

	private spawnMonsters(entities: Array<{ classname: string; origin: [number, number, number]; angle: number }>): void {
		let i = 0;
		let spawned = 0;
		for (const ent of entities) {
			const def = MONSTERS.find((m) => m.entityClass === ent.classname);
			if (!def) continue;
			const id = `m${i++}`;
			const state = new EnemyStateSchema();
			state.kind = def.kind;
			state.x = ent.origin[0];
			state.y = ent.origin[1] - def.feetOffset + 1;
			state.z = ent.origin[2];
			state.yaw = quakeAngleToYaw(ent.angle);
			state.anim = 0;
			// lift out of any solid voxels the entity sits in
			let ok = false;
			for (let lift = 0; lift < 20; lift++) {
				if (!boxCollides(this.world, state.x - def.radius, state.y, state.z - def.radius, state.x + def.radius, state.y + def.height, state.z + def.radius)) {
					ok = true;
					break;
				}
				state.y += this.world.voxelSize;
			}
			if (!ok) continue;
			this.state.enemies.set(id, state);
			this.enemies.set(id, {
				id,
				def,
				state,
				health: def.health,
				vy: 0,
				nextAttackAt: 0,
				attackUntil: 0,
				painUntil: 0,
				deadAt: 0,
				lastX: state.x,
				lastZ: state.z,
				hasLast: false,
			});
			spawned++;
		}
		console.log(`[quoxel] spawned ${spawned} monsters`);
	}

	private alivePlayers(): PlayerTarget[] {
		const out: PlayerTarget[] = [];
		this.state.players.forEach((p, id) => {
			if (p.health > 0) out.push({ sessionId: id, x: p.x, y: p.y, z: p.z });
		});
		return out;
	}

	private hasLOS(ox: number, oy: number, oz: number, tx: number, ty: number, tz: number): boolean {
		const dx = tx - ox;
		const dy = ty - oy;
		const dz = tz - oz;
		const dist = Math.hypot(dx, dy, dz);
		if (dist < 1e-3) return true;
		const hit = raycastVoxel(this.world, ox, oy, oz, dx, dy, dz, dist);
		return !hit || hit.t >= dist - 4;
	}

	private moveCreature(rt: EnemyRuntime, mx: number, mz: number): void {
		const def = rt.def;
		const st = rt.state;
		for (const [axis, delta] of [
			["x", mx],
			["z", mz],
		] as const) {
			if (Math.abs(delta) < 1e-6) continue;
			const before = st[axis];
			const direct = moveBoxAxis(this.world, st.x, st.y, st.z, def.radius, def.height, axis, delta);
			const directDist = Math.abs(direct.pos - before);
			if (!direct.blocked) {
				st[axis] = direct.pos;
				continue;
			}
			// step up a ledge (Quake monsters walk up steps)
			const orig = { x: st.x, y: st.y, z: st.z };
			const up = moveBoxAxis(this.world, st.x, st.y, st.z, def.radius, def.height, "y", 20);
			if (up.pos > st.y + 0.5) {
				st.y = up.pos;
				const lifted = moveBoxAxis(this.world, st.x, st.y, st.z, def.radius, def.height, axis, delta);
				if (Math.abs(lifted.pos - before) > directDist + 0.05) {
					st[axis] = lifted.pos;
					const down = moveBoxAxis(this.world, st.x, st.y, st.z, def.radius, def.height, "y", -22);
					if (down.pos >= orig.y - 0.05) {
						st.y = down.pos;
						continue;
					}
				}
				st.x = orig.x;
				st.y = orig.y;
				st.z = orig.z;
			}
			st[axis] = direct.pos;
		}
	}

	private stepAI(dt: number): void {
		const now = Date.now();

		// respawn dead players
		for (const [sessionId, at] of [...this.respawnAt.entries()]) {
			if (now < at) continue;
			const player = this.state.players.get(sessionId);
			if (!player) {
				this.respawnAt.delete(sessionId);
				continue;
			}
			const spawn = this.spawns[Math.floor(Math.random() * this.spawns.length)];
			player.x = spawn.x;
			player.y = spawn.y;
			player.z = spawn.z;
			player.yaw = spawn.yaw;
			player.health = 100;
			const client = this.clients.find((c) => c.sessionId === sessionId);
			const respawn: RespawnMessage = { x: spawn.x, y: spawn.y, z: spawn.z, yaw: spawn.yaw };
			client?.send("respawn", respawn);
			this.respawnAt.delete(sessionId);
		}

		const players = this.alivePlayers();

		for (const rt of [...this.enemies.values()]) {
			const st = rt.state;
			// dead: hold corpse for a while then remove
			if (st.anim === 4) {
				if (now - rt.deadAt > CORPSE_MS) {
					this.state.enemies.delete(rt.id);
					this.enemies.delete(rt.id);
				}
				continue;
			}
			const def = rt.def;
			if (now >= rt.attackUntil && st.anim === 2) st.anim = 0;
			if (now >= rt.painUntil && st.anim === 3) st.anim = 0;

			// pick nearest visible / near player
			const ex = st.x;
			const ey = st.y + def.eyeHeight;
			const ez = st.z;
			let target: PlayerTarget | null = null;
			let bestDist = Infinity;
			for (const p of players) {
				const d = Math.hypot(p.x - ex, p.z - ez);
				if (d > def.sightRange || d >= bestDist) continue;
				const seen = this.hasLOS(ex, ey, ez, p.x, p.y + 44, p.z) || this.hasLOS(ex, ey, ez, p.x, p.y + 20, p.z);
				if (seen) {
					target = p;
					bestDist = d;
				}
			}
			if (target) {
				rt.lastX = target.x;
				rt.lastZ = target.z;
				rt.hasLast = true;
			} else if (rt.hasLast) {
				const dLast = Math.hypot(rt.lastX - ex, rt.lastZ - ez);
				if (dLast < 900 && now - rt.deadAt > 0) {
					// keep chasing the last known position
					target = { sessionId: "", x: rt.lastX, y: st.y, z: rt.lastZ };
					bestDist = dLast;
					if (dLast < 90) {
						rt.hasLast = false;
						target = null;
					}
				} else {
					rt.hasLast = false;
				}
			}

			if (!target) {
				if (st.anim !== 3) st.anim = 0;
				continue;
			}

			// stunned by pain?
			if (now < rt.painUntil) continue;

			const tx = target.x;
			const tz = target.z;
			const ty = target.y;
			const yawTarget = Math.atan2(-(tx - st.x), -(tz - st.z));
			st.yaw = turnToward(st.yaw, yawTarget, 12 * dt);

			const dist = Math.hypot(tx - st.x, tz - st.z);
			const canSee = target.sessionId !== "" && this.hasLOS(ex, ey, ez, tx, ty + 40, tz);

			if (canSee && dist <= def.attackRange) {
				if (now >= rt.nextAttackAt) {
					this.performAttack(rt, target);
					rt.nextAttackAt = now + def.attackCooldownMs * (0.85 + Math.random() * 0.35);
				}
			} else {
				// chase
				const stopDist = def.attackKind === "melee" ? def.attackRange * 0.75 : def.attackRange * 0.8;
				if (dist > stopDist) {
					const inv = 1 / Math.max(1e-6, dist);
					const step = def.speed * dt;
					this.moveCreature(rt, (tx - st.x) * inv * step, (tz - st.z) * inv * step);
				}
				if (st.anim !== 2) st.anim = 1;
			}

			// gravity
			rt.vy -= GRAVITY * dt;
			const rY = moveBoxAxis(this.world, st.x, st.y, st.z, def.radius, def.height, "y", rt.vy * dt);
			st.y = rY.pos;
			if (rY.blocked) rt.vy = 0;
			if (st.y < this.world.minWorldY - 200) {
				st.y = this.world.minWorldY + 100;
				rt.vy = 0;
			}
		}
	}

	private performAttack(rt: EnemyRuntime, target: PlayerTarget): void {
		const def = rt.def;
		const st = rt.state;
		st.anim = 2;
		rt.attackUntil = Date.now() + 360;
		const ox = st.x;
		const oy = st.y + def.eyeHeight;
		const oz = st.z;

		if (def.attackKind === "melee") {
			const dist = Math.hypot(target.x - ox, target.y + 20 - oy, target.z - oz);
			if (dist <= def.attackRange + 20) {
				this.damagePlayer(target.sessionId, randInt(def.damageMin, def.damageMax));
			}
			return;
		}

		// grunt hitscan burst
		const hits: EditHit[] = [];
		let total = 0;
		const baseDx = target.x - ox;
		const baseDy = target.y + 34 - oy;
		const baseDz = target.z - oz;
		const baseLen = Math.hypot(baseDx, baseDy, baseDz) || 1;
		for (let i = 0; i < def.pellets; i++) {
			let dx = baseDx / baseLen + (Math.random() - 0.5) * 2 * def.spread;
			let dy = baseDy / baseLen + (Math.random() - 0.5) * 2 * def.spread;
			let dz = baseDz / baseLen + (Math.random() - 0.5) * 2 * def.spread;
			const l = Math.hypot(dx, dy, dz) || 1;
			dx /= l;
			dy /= l;
			dz /= l;
			const wall = raycastVoxel(this.world, ox, oy, oz, dx, dy, dz, def.attackRange + 80);
			const wallT = wall ? wall.t : def.attackRange + 80;
			const pt = rayBox(
				ox,
				oy,
				oz,
				dx,
				dy,
				dz,
				target.x - PLAYER_HALF_W,
				target.y,
				target.z - PLAYER_HALF_W,
				target.x + PLAYER_HALF_W,
				target.y + PLAYER_BOX_HEIGHT,
				target.z + PLAYER_HALF_W,
				wallT,
			);
			if (pt !== null && pt < wallT) {
				hits.push({ hx: ox + dx * pt, hy: oy + dy * pt, hz: oz + dz * pt, nx: 0, ny: 0, nz: 0 });
				total += randInt(def.damageMin, def.damageMax);
			} else if (wall) {
				hits.push({ hx: ox + dx * wall.t, hy: oy + dy * wall.t, hz: oz + dz * wall.t, nx: wall.nx, ny: wall.ny, nz: wall.nz });
			} else {
				hits.push({ hx: ox + dx * wallT, hy: oy + dy * wallT, hz: oz + dz * wallT, nx: 0, ny: 0, nz: 0 });
			}
		}
		if (total > 0 && target.sessionId) this.damagePlayer(target.sessionId, total);
		const msg: EnemyShotMessage = { enemyId: rt.id, kind: def.kind, ox, oy, oz, hits };
		this.broadcast("enemyShot", msg);
	}

	private damagePlayer(sessionId: string, amount: number): void {
		const p = this.state.players.get(sessionId);
		if (!p || p.health <= 0) return;
		p.health = Math.max(0, Math.round(p.health - amount));
		if (p.health <= 0) {
			this.respawnAt.set(sessionId, Date.now() + RESPAWN_MS);
		}
	}

	/** Damage an enemy; returns true if this killed it. */
	private damageEnemy(rt: EnemyRuntime, amount: number): boolean {
		if (rt.state.anim === 4) return false;
		rt.health -= amount;
		if (rt.health <= 0) {
			rt.health = 0;
			rt.state.anim = 4;
			rt.deadAt = Date.now();
			rt.attackUntil = 0;
			rt.painUntil = 0;
			return true;
		}
		if (Math.random() < 0.55) {
			rt.state.anim = 3;
			rt.painUntil = Date.now() + 260;
			rt.attackUntil = 0;
		}
		return false;
	}

	/** Nearest alive enemy along a ray (before maxDist), with its hit distance. */
	private rayHitEnemy(
		ox: number,
		oy: number,
		oz: number,
		dx: number,
		dy: number,
		dz: number,
		maxDist: number,
	): { rt: EnemyRuntime; t: number } | null {
		let best: { rt: EnemyRuntime; t: number } | null = null;
		for (const rt of this.enemies.values()) {
			if (rt.state.anim === 4) continue;
			const def = rt.def;
			const st = rt.state;
			const t = rayBox(
				ox,
				oy,
				oz,
				dx,
				dy,
				dz,
				st.x - def.radius,
				st.y,
				st.z - def.radius,
				st.x + def.radius,
				st.y + def.height,
				st.z + def.radius,
				maxDist,
			);
			if (t === null) continue;
			if (!best || t < best.t) best = { rt, t };
		}
		return best;
	}

	/** Area damage from a rocket/grenade blast; returns counts for the shooter's feedback. */
	private explodeAt(cx: number, cy: number, cz: number, radiusUnits: number, def: WeaponDef): { enemyHits: number; killed: number } {
		let enemyHits = 0;
		let killed = 0;
		const base = def.explosionDamage ?? 100;
		for (const rt of this.enemies.values()) {
			if (rt.state.anim === 4) continue;
			const st = rt.state;
			const d = Math.hypot(st.x - cx, st.y + rt.def.height * 0.5 - cy, st.z - cz);
			if (d > radiusUnits) continue;
			const falloff = 1 - 0.6 * (d / radiusUnits);
			const dmg = Math.max(1, Math.round(base * falloff));
			enemyHits++;
			if (this.damageEnemy(rt, dmg)) killed++;
		}
		return { enemyHits, killed };
	}

	// ---------- player fire ----------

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
			const id = `${client.sessionId}:${++this.projectileSeq}`;
			this.projectiles.push({
				id,
				owner: client.sessionId,
				weapon: weaponIdx,
				def,
				x: ox + ndx * 10,
				y: oy + ndy * 10,
				z: oz + ndz * 10,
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

		// hitscan (axe melee, shotguns, single ray, or lightning tick)
		const maxRange = def.range ?? MAX_FIRE_RANGE;
		const radiusVoxels = radiusVoxelsFor(def.carveUnits, this.world.voxelSize);
		const removed: RemovedVoxel[] = [];
		const hits: EditHit[] = [];
		let enemyHits = 0;
		let killed = 0;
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
			const wall = raycastVoxel(this.world, ox, oy, oz, ndx, ndy, ndz, maxRange);
			const wallT = wall ? wall.t : maxRange;
			const eh = this.rayHitEnemy(ox, oy, oz, ndx, ndy, ndz, wallT);
			if (eh && eh.t < wallT) {
				// shot stops on the monster: damage it, no voxel carving
				hits.push({ hx: ox + ndx * eh.t, hy: oy + ndy * eh.t, hz: oz + ndz * eh.t, nx: 0, ny: 0, nz: 0 });
				enemyHits++;
				if (this.damageEnemy(eh.rt, def.damage ?? 10)) killed++;
				continue;
			}
			if (wall) {
				const hx = ox + ndx * wall.t;
				const hy = oy + ndy * wall.t;
				const hz = oz + ndz * wall.t;
				const centre = craterCentreWorld(this.world, wall, radiusVoxels);
				carveSphere(this.world, centre[0], centre[1], centre[2], radiusVoxels, removed);
				hits.push({ hx, hy, hz, nx: wall.nx, ny: wall.ny, nz: wall.nz });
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
		if (enemyHits > 0) message.enemyHits = enemyHits;
		if (killed > 0) message.killed = killed;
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
			const wall = raycastVoxel(this.world, p.x, p.y, p.z, dx, dy, dz, dist);
			const wallT = wall ? wall.t : dist;
			const eh = this.rayHitEnemy(p.x, p.y, p.z, dx, dy, dz, wallT);

			if (eh && eh.t < wallT) {
				// projectile hit a monster
				const hx = p.x + dx * eh.t;
				const hy = p.y + dy * eh.t;
				const hz = p.z + dz * eh.t;
				const removed: RemovedVoxel[] = [];
				let enemyHits = 0;
				let killed = 0;
				let kind: 0 | 1 | 2 = EDIT_KIND_HITSCAN;
				if (p.explosive) {
					kind = EDIT_KIND_EXPLOSION;
					const centre = [hx + dx * 0.4 * this.world.voxelSize, hy + dy * 0.4 * this.world.voxelSize, hz + dz * 0.4 * this.world.voxelSize] as [number, number, number];
					carveSphere(this.world, centre[0], centre[1], centre[2], p.radiusVoxels, removed);
					const ex = this.explodeAt(hx, hy, hz, p.def.projectile?.radiusUnits ?? 30, p.def);
					enemyHits = ex.enemyHits;
					killed = ex.killed;
				} else {
					if (this.damageEnemy(eh.rt, p.def.damage ?? 18)) killed = 1;
					enemyHits = 1;
					carveSphere(this.world, hx, hy, hz, p.radiusVoxels, removed);
				}
				const message: EditMessage = {
					shooter: p.owner,
					weapon: p.weapon,
					kind,
					ox: p.x,
					oy: p.y,
					oz: p.z,
					hits: [{ hx, hy, hz, nx: 0, ny: 0, nz: 0 }],
					edits: encodeRemoved(removed),
					projId: p.id,
					enemyHits,
					killed,
				};
				this.broadcast("edit", message);
				this.projectiles.splice(i, 1);
				continue;
			}

			if (wall) {
				const hx = p.x + dx * wall.t;
				const hy = p.y + dy * wall.t;
				const hz = p.z + dz * wall.t;
				const removed: RemovedVoxel[] = [];
				let enemyHits = 0;
				let killed = 0;
				const centre = craterCentreWorld(this.world, wall, p.radiusVoxels);
				carveSphere(this.world, centre[0], centre[1], centre[2], p.radiusVoxels, removed);
				if (p.explosive) {
					const ex = this.explodeAt(hx, hy, hz, p.def.projectile?.radiusUnits ?? 30, p.def);
					enemyHits = ex.enemyHits;
					killed = ex.killed;
				}
				const message: EditMessage = {
					shooter: p.owner,
					weapon: p.weapon,
					kind: p.explosive ? EDIT_KIND_EXPLOSION : EDIT_KIND_HITSCAN,
					ox: p.x,
					oy: p.y,
					oz: p.z,
					hits: [{ hx, hy, hz, nx: wall.nx, ny: wall.ny, nz: wall.nz }],
					edits: encodeRemoved(removed),
					projId: p.id,
				};
				if (enemyHits > 0) message.enemyHits = enemyHits;
				if (killed > 0) message.killed = killed;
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
		player.health = 100;

		this.state.players.set(client.sessionId, player);
	}

	onLeave(client: Client): void {
		this.state.players.delete(client.sessionId);
		this.respawnAt.delete(client.sessionId);
		for (const key of [...this.lastFireAt.keys()]) {
			if (key.startsWith(`${client.sessionId}:`)) this.lastFireAt.delete(key);
		}
		this.projectiles = this.projectiles.filter((p) => p.owner !== client.sessionId);
	}
}
