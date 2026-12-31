import { schema, t } from "@colyseus/schema";

/** Per-player replicated state. Positions are in Quake units. */
export const PlayerStateSchema = schema(
	{
		name: t.string(),
		x: t.number(),
		y: t.number(),
		z: t.number(),
		yaw: t.number(),
		pitch: t.number(),
		duck: t.boolean(),
		moving: t.boolean(),
		onGround: t.boolean(),
		fireSeq: t.number(),
		weapon: t.number(),
	},
	"PlayerState",
);
export type PlayerState = InstanceType<typeof PlayerStateSchema>;

/** Root room state. */
export const RoomStateSchema = schema(
	{
		players: t.map(PlayerStateSchema),
	},
	"RoomState",
);
export type RoomState = InstanceType<typeof RoomStateSchema>;

/**
 * Client -> server shot request. `weapon` indexes shared/weapons.ts WEAPONS.
 * `rays` is flat [dx,dy,dz, ...] (unit-ish directions): one ray per hitscan
 * pellet, one for lightning, one for a projectile launch.
 */
export interface FireMessage {
	weapon: number;
	ox: number;
	oy: number;
	oz: number;
	rays: number[];
}

export const EDIT_KIND_HITSCAN = 0;
export const EDIT_KIND_EXPLOSION = 1;
export const EDIT_KIND_LIGHTNING = 2;

export interface EditHit {
	hx: number;
	hy: number;
	hz: number;
	nx: number;
	ny: number;
	nz: number;
}

/** Server -> clients: the authoritative result of a shot / projectile impact. */
export interface EditMessage {
	shooter: string;
	weapon: number;
	kind: 0 | 1 | 2;
	ox: number;
	oy: number;
	oz: number;
	hits: EditHit[];
	/** flat [x, y, z, type, ...] removed voxels */
	edits: number[];
	/** projectile id when this edit was caused by a projectile impact */
	projId?: string;
}

/** Server -> clients: a projectile was launched (render it locally). */
export interface ShotMessage {
	shooter: string;
	weapon: number;
	id: string;
	ox: number;
	oy: number;
	oz: number;
	dx: number;
	dy: number;
	dz: number;
}
