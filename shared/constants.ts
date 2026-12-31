// All world geometry is in Quake units (1 unit ~ 1 inch, player 56u tall).
export const VOXEL_SIZE = 4;

export const WORLD_X = 128;
export const WORLD_Y = 64;
export const WORLD_Z = 128;

export const CHUNK_SIZE = 32;
export const CHUNKS_X = WORLD_X / CHUNK_SIZE;
export const CHUNKS_Y = WORLD_Y / CHUNK_SIZE;
export const CHUNKS_Z = WORLD_Z / CHUNK_SIZE;

export const Voxel = {
	Air: 0,
	Stone: 1,
	Floor: 2,
	Ceiling: 3,
	Metal: 4,
	Light: 5,
} as const;
export type VoxelType = (typeof Voxel)[keyof typeof Voxel];

// Inside the room: x,z in [INTERIOR_MIN, INTERIOR_MAX], y in [FLOOR_Y, CEIL_Y]
export const INTERIOR_MIN = 4;
export const FLOOR_Y = 4;
export const CEIL_Y = 47;
export const INTERIOR_MAX_X = WORLD_X - 1 - 4;
export const INTERIOR_MAX_Z = WORLD_Z - 1 - 4;

// Player (Quake-ish proportions, slightly narrower than Quake's 32x32 bbox so
// it fits 16u-wide gaps between pillars and voxel steps cleanly)
export const PLAYER_HALF_WIDTH = 12;
export const PLAYER_HEIGHT = 56;
export const PLAYER_HEIGHT_DUCK = 32;
export const PLAYER_EYE_HEIGHT = 46;
export const PLAYER_EYE_HEIGHT_DUCK = 22;

export const GRAVITY = 800;
export const MAX_SPEED = 320;
export const JUMP_SPEED = 270;
export const ACCELERATE = 10;
export const AIR_ACCELERATE = 10;
export const AIR_WISH_CAP = 30;
export const FRICTION = 4;
export const STOP_SPEED = 100;
export const STEP_HEIGHT = 18; // Quake's STEPSIZE (2 voxels at 8u, 4 at 4u)

export const SPAWN_POINT = {
	x: 64 * VOXEL_SIZE + VOXEL_SIZE / 2,
	y: 6 * VOXEL_SIZE, // top of the centre platform
	z: 64 * VOXEL_SIZE + VOXEL_SIZE / 2,
};

export const ROOM_NAME = "quoxel";
