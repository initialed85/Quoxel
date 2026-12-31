import { Room, type Client } from "colyseus";
import { SPAWN_POINT, VOXEL_SIZE, WORLD_X, WORLD_Y, WORLD_Z } from "../shared/constants";
import { PlayerStateSchema, RoomStateSchema, type EditMessage, type FireMessage, type RoomState } from "../shared/net/schema";
import { carveSphere, craterCentre, encodeRemoved, type RemovedVoxel } from "../shared/voxel/carve";
import { raycastVoxel } from "../shared/voxel/raycast";
import { generateRoom, VoxelWorld } from "../shared/voxel/world";

const CARVE_RADIUS = 2.4; // voxels
const MAX_FIRE_RANGE = 2048;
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

function isFiniteNumber(v: unknown): v is number {
	return typeof v === "number" && Number.isFinite(v);
}

function clamp(v: number, lo: number, hi: number): number {
	return v < lo ? lo : v > hi ? hi : v;
}

export class QuoxelRoom extends Room<{ state: RoomState }> {
	// Authoritative world; identical to the clients' procedural room
	private world = new VoxelWorld();
	private lastFireAt = new Map<string, number>();
	private spawnCounter = 0;

	onCreate(): void {
		generateRoom(this.world);
		this.setState(new RoomStateSchema());
		this.maxClients = 16;
		this.patchRate = 50;

		this.onMessage("move", (client, msg: MoveMessage) => {
			const player = this.state.players.get(client.sessionId);
			if (!player || !msg) return;
			if (!isFiniteNumber(msg.x) || !isFiniteNumber(msg.y) || !isFiniteNumber(msg.z)) return;
			const margin = VOXEL_SIZE;
			player.x = clamp(msg.x, -margin, WORLD_X * VOXEL_SIZE + margin);
			player.y = clamp(msg.y, -margin, WORLD_Y * VOXEL_SIZE + margin);
			player.z = clamp(msg.z, -margin, WORLD_Z * VOXEL_SIZE + margin);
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

				const centre = craterCentre(hit, CARVE_RADIUS);
				const removed: RemovedVoxel[] = [];
				carveSphere(this.world, centre[0], centre[1], centre[2], CARVE_RADIUS, removed);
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

	onJoin(client: Client, options?: { name?: string }): void {
		const player = new PlayerStateSchema();
		const rawName = typeof options?.name === "string" ? options.name.trim().slice(0, 16) : "";
		player.name = rawName || `player-${client.sessionId.slice(0, 4)}`;

		// spawn in a ring around the centre platform so players don't stack
		const angle = (this.spawnCounter++ * Math.PI * 2) / 6;
		const radius = this.spawnCounter === 1 ? 0 : 22 * VOXEL_SIZE;
		player.x = SPAWN_POINT.x + Math.cos(angle) * radius;
		player.y = this.spawnCounter === 1 ? SPAWN_POINT.y : 4 * VOXEL_SIZE;
		player.z = SPAWN_POINT.z + Math.sin(angle) * radius;
		player.yaw = Math.atan2(-Math.cos(angle), -Math.sin(angle));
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
