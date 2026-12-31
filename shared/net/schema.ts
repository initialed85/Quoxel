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

/** Client -> server fire request. Client predicts the muzzle for feel. */
export interface FireMessage {
	ox: number;
	oy: number;
	oz: number;
	dx: number;
	dy: number;
	dz: number;
}

/** Server -> clients crater result. */
export interface EditMessage {
	shooter: string;
	// hit face centre in world units (tracer end)
	hx: number;
	hy: number;
	hz: number;
	// face normal for the spark puff orientation
	nx: number;
	ny: number;
	nz: number;
	// second tracer/muzzle origin so remote clients can draw the shot
	ox: number;
	oy: number;
	oz: number;
	// flat [x,y,z,type, ...] removed voxels
	edits: number[];
}

/** Server -> clients: a player fired (for muzzle flash/sound only). */
export interface ShotMessage {
	shooter: string;
	ox: number;
	oy: number;
	oz: number;
	dx: number;
	dy: number;
	dz: number;
}
