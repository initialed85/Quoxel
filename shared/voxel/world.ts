import {
	CEIL_Y,
	FLOOR_Y,
	INTERIOR_MAX_X,
	INTERIOR_MAX_Z,
	INTERIOR_MIN,
	Voxel,
	WORLD_X,
	WORLD_Y,
	WORLD_Z,
	type VoxelType,
} from "../constants";

export class VoxelWorld {
	readonly sx: number;
	readonly sy: number;
	readonly sz: number;
	readonly data: Uint8Array;

	constructor(sx = WORLD_X, sy = WORLD_Y, sz = WORLD_Z) {
		this.sx = sx;
		this.sy = sy;
		this.sz = sz;
		this.data = new Uint8Array(sx * sy * sz);
	}

	index(x: number, y: number, z: number): number {
		return x + this.sx * (z + this.sz * y);
	}

	inBounds(x: number, y: number, z: number): boolean {
		return x >= 0 && y >= 0 && z >= 0 && x < this.sx && y < this.sy && z < this.sz;
	}

	get(x: number, y: number, z: number): VoxelType {
		if (!this.inBounds(x, y, z)) return Voxel.Air;
		return this.data[this.index(x, y, z)] as VoxelType;
	}

	set(x: number, y: number, z: number, type: VoxelType): void {
		if (!this.inBounds(x, y, z)) return;
		this.data[this.index(x, y, z)] = type;
	}

	isSolid(x: number, y: number, z: number): boolean {
		return this.get(x, y, z) !== Voxel.Air;
	}

	clone(): VoxelWorld {
		const out = new VoxelWorld(this.sx, this.sy, this.sz);
		out.data.set(this.data);
		return out;
	}
}

function fillBox(
	world: VoxelWorld,
	x0: number,
	y0: number,
	z0: number,
	x1: number,
	y1: number,
	z1: number,
	type: VoxelType,
): void {
	for (let y = y0; y <= y1; y++) {
		for (let z = z0; z <= z1; z++) {
			for (let x = x0; x <= x1; x++) {
				world.set(x, y, z, type);
			}
		}
	}
}

/**
 * The phase-1 test arena: one big hollow square room with a few pillars,
 * a centre platform, crates and ceiling light panels. Deterministic, so the
 * server and every client generate the identical world from the same code.
 */
export function generateRoom(world: VoxelWorld = new VoxelWorld()): VoxelWorld {
	world.data.fill(Voxel.Air);
	const maxX = world.sx - 1;
	const maxY = world.sy - 1;
	const maxZ = world.sz - 1;

	// Outer shell: thick stone walls with a metal trim band near the top
	for (let y = 0; y <= maxY; y++) {
		for (let z = 0; z <= maxZ; z++) {
			for (let x = 0; x <= maxX; x++) {
				const inside =
					x >= INTERIOR_MIN && x <= INTERIOR_MAX_X && z >= INTERIOR_MIN && z <= INTERIOR_MAX_Z && y >= FLOOR_Y && y <= CEIL_Y;
				if (inside) continue;

				let type: VoxelType = Voxel.Stone;
				if (y < FLOOR_Y) type = Voxel.Floor;
				else if (y > CEIL_Y) type = Voxel.Ceiling;
				else if (y >= CEIL_Y - 4) type = Voxel.Metal; // trim band
				world.set(x, y, z, type);
			}
		}
	}

	// Four corner pillars (solid, floor to ceiling)
	for (const [cx, cz] of [
		[32, 32],
		[96, 32],
		[32, 96],
		[96, 96],
	]) {
		fillBox(world, cx - 2, FLOOR_Y, cz - 2, cx + 1, CEIL_Y, cz + 1, Voxel.Metal);
	}

	// Centre platform (2 voxels = 8 units high, step-up gets you on top)
	fillBox(world, 56, FLOOR_Y, 56, 71, FLOOR_Y + 1, 71, Voxel.Metal);

	// A ring of crates to chew up
	const crates: Array<[number, number, number, number, VoxelType]> = [
		[20, 56, 4, 4, Voxel.Stone],
		[44, 82, 5, 5, Voxel.Metal],
		[84, 44, 5, 6, Voxel.Stone],
		[78, 104, 4, 4, Voxel.Stone],
		[104, 84, 6, 4, Voxel.Metal],
		[14, 14, 5, 5, Voxel.Stone],
		[110, 110, 4, 5, Voxel.Metal],
		[18, 100, 4, 3, Voxel.Metal],
	];
	for (const [x, z, size, sy, type] of crates) {
		fillBox(world, x, FLOOR_Y, z, x + size - 1, FLOOR_Y + sy - 1, z + size - 1, type);
	}

	// Ceiling light panels (each 6x6 voxels, one voxel proud of the ceiling)
	for (const [lx, lz] of [
		[40, 40],
		[88, 40],
		[40, 88],
		[88, 88],
	]) {
		fillBox(world, lx - 3, CEIL_Y, lz - 3, lx + 2, CEIL_Y, lz + 2, Voxel.Light);
	}

	return world;
}

export function chunkIndex(cx: number, cy: number, cz: number, chunksX = 4, chunksZ = 4): number {
	return cx + chunksX * (cz + chunksZ * cy);
}
