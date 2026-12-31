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

/**
 * Dense voxel grid. `data[i]` is the material id: 0 = air, 1..N = solid
 * material (N maps to a texture layer in the renderer).
 *
 * Coordinates: voxel (x,y,z) occupies the world-space box
 * [origin + (x..x+1)*voxelSize] on each axis. World units are Quake units.
 */
export class VoxelWorld {
	readonly sx: number;
	readonly sy: number;
	readonly sz: number;
	readonly voxelSize: number;
	readonly originX: number;
	readonly originY: number;
	readonly originZ: number;
	readonly data: Uint8Array;

	constructor(
		sx = WORLD_X,
		sy = WORLD_Y,
		sz = WORLD_Z,
		voxelSize = 4,
		originX = 0,
		originY = 0,
		originZ = 0,
	) {
		this.sx = sx;
		this.sy = sy;
		this.sz = sz;
		this.voxelSize = voxelSize;
		this.originX = originX;
		this.originY = originY;
		this.originZ = originZ;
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

	/** World coordinate -> voxel coordinate (floored). */
	voxelX(wx: number): number {
		return Math.floor((wx - this.originX) / this.voxelSize);
	}
	voxelY(wy: number): number {
		return Math.floor((wy - this.originY) / this.voxelSize);
	}
	voxelZ(wz: number): number {
		return Math.floor((wz - this.originZ) / this.voxelSize);
	}

	/** Centre of voxel (x,y,z) in world coordinates. */
	centreX(x: number): number {
		return this.originX + (x + 0.5) * this.voxelSize;
	}
	centreY(y: number): number {
		return this.originY + (y + 0.5) * this.voxelSize;
	}
	centreZ(z: number): number {
		return this.originZ + (z + 0.5) * this.voxelSize;
	}

	/** World bounds of the grid. */
	get minWorldX(): number {
		return this.originX;
	}
	get maxWorldX(): number {
		return this.originX + this.sx * this.voxelSize;
	}
	get minWorldY(): number {
		return this.originY;
	}
	get maxWorldY(): number {
		return this.originY + this.sy * this.voxelSize;
	}
	get minWorldZ(): number {
		return this.originZ;
	}
	get maxWorldZ(): number {
		return this.originZ + this.sz * this.voxelSize;
	}

	clone(): VoxelWorld {
		const out = new VoxelWorld(this.sx, this.sy, this.sz, this.voxelSize, this.originX, this.originY, this.originZ);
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
 * The phase-1 arena: one big hollow square room with pillars, a centre
 * platform, crates and ceiling light panels. Deterministic, so server and
 * every client generate the identical world.
 */
export function generateRoom(world: VoxelWorld = new VoxelWorld()): VoxelWorld {
	world.data.fill(Voxel.Air);
	const maxX = world.sx - 1;
	const maxY = world.sy - 1;
	const maxZ = world.sz - 1;

	for (let y = 0; y <= maxY; y++) {
		for (let z = 0; z <= maxZ; z++) {
			for (let x = 0; x <= maxX; x++) {
				const inside =
					x >= INTERIOR_MIN && x <= INTERIOR_MAX_X && z >= INTERIOR_MIN && z <= INTERIOR_MAX_Z && y >= FLOOR_Y && y <= CEIL_Y;
				if (inside) continue;

				let type: VoxelType = Voxel.Stone;
				if (y < FLOOR_Y) type = Voxel.Floor;
				else if (y > CEIL_Y) type = Voxel.Ceiling;
				else if (y >= CEIL_Y - 4) type = Voxel.Metal;
				world.set(x, y, z, type);
			}
		}
	}

	for (const [cx, cz] of [
		[32, 32],
		[96, 32],
		[32, 96],
		[96, 96],
	]) {
		fillBox(world, cx - 2, FLOOR_Y, cz - 2, cx + 1, CEIL_Y, cz + 1, Voxel.Metal);
	}

	fillBox(world, 56, FLOOR_Y, 56, 71, FLOOR_Y + 1, 71, Voxel.Metal);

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

export function chunkIndex(cx: number, cy: number, cz: number, chunksX: number, chunksZ: number): number {
	return cx + chunksX * (cz + chunksZ * cy);
}
