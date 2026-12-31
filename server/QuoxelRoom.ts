import { Room, type Client } from "colyseus";
import { PLAYER_HEIGHT, SPAWN_POINT, VOXEL_SIZE, WORLD_X, WORLD_Y, WORLD_Z } from "../shared/constants";
import { PlayerStateSchema, RoomStateSchema, type EditMessage, type FireMessage, type RoomState } from "../shared/net/schema";
import { carveRadiusForVoxelSize, carveSphere, craterCentreWorld, encodeRemoved, type RemovedVoxel } from "../shared/voxel/carve";
import { playerCollides } from "../shared/voxel/physics";
import { raycastVoxel } from "../shared/voxel/raycast";
import { generateRoom, VoxelWorld } from "../shared/voxel/world";
import { loadQ1ServerMap } from "./q1Assets";

const MAX_FIRE_RANGE = 4096;
const MIN_FIRE_INTERVAL_MS = 90;

export interface MoveMessage {
	x: number;
	y: number;
	z: number;
	yaw: number;
	pitch: number;
	duck: boolean;
	moving: boolean;
	onGround: boolean;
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
	private carveRadiusVoxels = 2.5;
	private mapName = "e1m1";
	private spawns: SpawnPoint[] = [];
	private lastFireAt = new Map<string, number>();
	private spawnCounter = 0;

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
			// make sure every spawn has some headroom
			for (const s of this.spawns) this.liftToClearSpace(s);
			console.log(
				`[quoxel] room map=${this.mapName} grid=${this.world.sx}x${this.world.sy}x${this.world.sz} voxel=${this.world.voxelSize} spawns=${this.spawns.length}`,
			);
		}
		this.carveRadiusVoxels = carveRadiusForVoxelSize(this.world.voxelSize);

		this.setState(new RoomStateSchema());
		this.maxClients = 16;
		this.patchRate = 50;

		this.onMessage("move", (client, msg: MoveMessage) => {
			const player = this.state.players.get(client.sessionId);
			if (!player || !msg) return;
			if (!isFiniteNumber(msg.x) || !isFiniteNumber(msg.y) || !isFiniteNumber(msg.z)) return;
			const margin = VOXEL_SIZE * 2;
			player.x = clamp(msg.x, this.world.minWorldX - margin, this.world.maxWorldX + margin);
			player.y = clamp(msg.y, this.world.minWorldY - margin, this.world.maxWorldY + margin);
			player.z = clamp(msg.z, this.world.minWorldZ - margin, this.world.maxWorldZ + margin);
			if (isFiniteNumber(msg.yaw)) player.yaw = msg.yaw;
			if (isFiniteNumber(msg.pitch)) player.pitch = clamp(msg.pitch, -Math.PI / 2, Math.PI / 2);
			player.duck = !!msg.duck;
			player.moving = !!msg.moving;
			player.onGround = !!msg.onGround;
		});

		this.onMessage("fire", (client: Client, msg: FireMessage) => {
			if (!msg) return;
			const now = Date.now();
			const last = this.lastFireAt.get(client.sessionId) ?? 0;
			if (now - last < MIN_FIRE_INTERVAL_MS) return;
			this.lastFireAt.set(client.sessionId, now);

			const { ox, oy, oz, dx, dy, dz } = msg;
			if (![ox, oy, oz, dx, dy, dz].every(isFiniteNumber)) return;
			const len = Math.hypot(dx, dy, dz);
			if (len < 1e-6) return;
			const ndx = dx / len;
			const ndy = dy / len;
			const ndz = dz / len;

			const hit = raycastVoxel(this.world, ox, oy, oz, ndx, ndy, ndz, MAX_FIRE_RANGE);

			let edits: RemovedVoxel[] = [];
			let hx: number;
			let hy: number;
			let hz: number;
			let nx = 0;
			let ny = 0;
			let nz = 0;

			if (hit) {
				hx = ox + ndx * hit.t;
				hy = oy + ndy * hit.t;
				hz = oz + ndz * hit.t;
				nx = hit.nx;
				ny = hit.ny;
				nz = hit.nz;

				const centre = craterCentreWorld(this.world, hit, this.carveRadiusVoxels);
				const removed: RemovedVoxel[] = [];
				carveSphere(this.world, centre[0], centre[1], centre[2], this.carveRadiusVoxels, removed);
				edits = removed;
			} else {
				hx = ox + ndx * MAX_FIRE_RANGE;
				hy = oy + ndy * MAX_FIRE_RANGE;
				hz = oz + ndz * MAX_FIRE_RANGE;
			}

			const message: EditMessage = {
				shooter: client.sessionId,
				ox,
				oy,
				oz,
				hx,
				hy,
				hz,
				nx,
				ny,
				nz,
				edits: encodeRemoved(edits),
			};
			this.broadcast("edit", message);
		});
	}

	private liftToClearSpace(s: SpawnPoint): void {
		for (let i = 0; i < 16; i++) {
			if (!playerCollides(this.world, s.x, s.y, s.z, PLAYER_HEIGHT)) return;
			s.y += this.world.voxelSize;
		}
	}

	onJoin(client: Client, options?: { name?: string }): void {
		const player = new PlayerStateSchema();
		const rawName = typeof options?.name === "string" ? options.name.trim().slice(0, 16) : "";
		player.name = rawName || `player-${client.sessionId.slice(0, 4)}`;

		// pick the next spawn point, nudge sideways if the slot is already taken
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

		this.state.players.set(client.sessionId, player);
	}

	onLeave(client: Client): void {
		this.state.players.delete(client.sessionId);
		this.lastFireAt.delete(client.sessionId);
	}
}

// keep unused imports referenced for future multi-map work
void [WORLD_X, WORLD_Y, WORLD_Z];
