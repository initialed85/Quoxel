import type { VoxelType } from "../constants";
import type { VoxelWorld } from "./world";

export interface RaycastHit {
	// voxel coordinates of the hit voxel
	x: number;
	y: number;
	z: number;
	// hit face normal (voxel axis), zero when the ray started inside the voxel
	nx: number;
	ny: number;
	nz: number;
	// distance along the (unit) ray in world units
	t: number;
	type: VoxelType;
}

/**
 * Amanatides & Woo voxel traversal. Origin and direction are in world units;
 * the direction does not need to be normalised (it is normalised here).
 * Works for any VoxelWorld voxel size / origin.
 */
export function raycastVoxel(
	world: VoxelWorld,
	ox: number,
	oy: number,
	oz: number,
	dx: number,
	dy: number,
	dz: number,
	maxDist = 8192,
): RaycastHit | null {
	const len = Math.hypot(dx, dy, dz);
	if (len < 1e-9) return null;
	dx /= len;
	dy /= len;
	dz /= len;

	const V = world.voxelSize;
	const X0 = world.originX;
	const Y0 = world.originY;
	const Z0 = world.originZ;

	let x = Math.floor((ox - X0) / V);
	let y = Math.floor((oy - Y0) / V);
	let z = Math.floor((oz - Z0) / V);

	const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
	const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
	const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;

	const tDeltaX = stepX !== 0 ? Math.abs(V / dx) : Infinity;
	const tDeltaY = stepY !== 0 ? Math.abs(V / dy) : Infinity;
	const tDeltaZ = stepZ !== 0 ? Math.abs(V / dz) : Infinity;

	// world coord of the next voxel boundary along each axis
	let tMaxX = stepX > 0 ? ((x + 1) * V + X0 - ox) / dx : stepX < 0 ? (x * V + X0 - ox) / dx : Infinity;
	let tMaxY = stepY > 0 ? ((y + 1) * V + Y0 - oy) / dy : stepY < 0 ? (y * V + Y0 - oy) / dy : Infinity;
	let tMaxZ = stepZ > 0 ? ((z + 1) * V + Z0 - oz) / dz : stepZ < 0 ? (z * V + Z0 - oz) / dz : Infinity;

	let nx = 0;
	let ny = 0;
	let nz = 0;
	let t = 0;

	// Started inside a solid voxel: report it with no normal.
	if (world.inBounds(x, y, z) && world.isSolid(x, y, z)) {
		return { x, y, z, nx: 0, ny: 0, nz: 0, t: 0, type: world.get(x, y, z) };
	}

	for (let i = 0; i < 32768; i++) {
		if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
			t = tMaxX;
			x += stepX;
			tMaxX += tDeltaX;
			nx = -stepX;
			ny = 0;
			nz = 0;
		} else if (tMaxY <= tMaxZ) {
			t = tMaxY;
			y += stepY;
			tMaxY += tDeltaY;
			nx = 0;
			ny = -stepY;
			nz = 0;
		} else {
			t = tMaxZ;
			z += stepZ;
			tMaxZ += tDeltaZ;
			nx = 0;
			ny = 0;
			nz = -stepZ;
		}

		if (t > maxDist) return null;

		// Left the grid on the side we are travelling towards: nothing more to hit.
		if (stepX > 0 ? x >= world.sx : stepX < 0 ? x < 0 : false) return null;
		if (stepY > 0 ? y >= world.sy : stepY < 0 ? y < 0 : false) return null;
		if (stepZ > 0 ? z >= world.sz : stepZ < 0 ? z < 0 : false) return null;

		if (world.inBounds(x, y, z) && world.isSolid(x, y, z)) {
			return { x, y, z, nx, ny, nz, t, type: world.get(x, y, z) };
		}
	}
	return null;
}
