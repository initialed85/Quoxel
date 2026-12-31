import { Voxel } from "../constants";
import type { VoxelWorld } from "./world";

/** One removed voxel; flattened to [x, y, z, type, ...] for the wire. */
export interface RemovedVoxel {
	x: number;
	y: number;
	z: number;
	type: number;
}

function hash3(x: number, y: number, z: number): number {
	let h = (x * 374761393 + y * 668265263 + z * 2147483647) | 0;
	h = (h ^ (h >>> 13)) * 1274126177;
	h = h ^ (h >>> 16);
	return (h >>> 0) / 4294967295;
}

/**
 * Carve a roughly-spherical crater out of the voxel grid. Centre is in world
 * units, radius in voxels. The edge is jittered deterministically so craters
 * look chipped rather than perfectly round, and every client/server agrees.
 */
export function carveSphere(
	world: VoxelWorld,
	cxUnits: number,
	cyUnits: number,
	czUnits: number,
	radiusVoxels: number,
	out: RemovedVoxel[] = [],
): RemovedVoxel[] {
	const V = world.voxelSize;
	const cx = (cxUnits - world.originX) / V;
	const cy = (cyUnits - world.originY) / V;
	const cz = (czUnits - world.originZ) / V;
	const r = radiusVoxels;

	const minX = Math.floor(cx - r);
	const maxX = Math.ceil(cx + r);
	const minY = Math.floor(cy - r);
	const maxY = Math.ceil(cy + r);
	const minZ = Math.floor(cz - r);
	const maxZ = Math.ceil(cz + r);

	for (let y = minY; y <= maxY; y++) {
		for (let z = minZ; z <= maxZ; z++) {
			for (let x = minX; x <= maxX; x++) {
				if (!world.inBounds(x, y, z)) continue;
				const type = world.get(x, y, z);
				if (type === Voxel.Air) continue;

				const dx = x + 0.5 - cx;
				const dy = y + 0.5 - cy;
				const dz = z + 0.5 - cz;
				const dist2 = dx * dx + dy * dy + dz * dz;
				// jitter grows towards the rim: keeps the core clean, ragged edge
				const rr = r * (0.75 + 0.45 * hash3(x, y, z));
				if (dist2 > rr * rr) continue;
				world.set(x, y, z, Voxel.Air);
				out.push({ x, y, z, type });
			}
		}
	}
	return out;
}

export function applyRemoved(world: VoxelWorld, removed: RemovedVoxel[]): void {
	for (const v of removed) {
		world.set(v.x, v.y, v.z, Voxel.Air);
	}
}

export function encodeRemoved(removed: RemovedVoxel[]): number[] {
	const flat = new Array<number>(removed.length * 4);
	for (let i = 0; i < removed.length; i++) {
		const v = removed[i];
		flat[i * 4] = v.x;
		flat[i * 4 + 1] = v.y;
		flat[i * 4 + 2] = v.z;
		flat[i * 4 + 3] = v.type;
	}
	return flat;
}

export function decodeRemoved(flat: number[]): RemovedVoxel[] {
	const n = Math.floor(flat.length / 4);
	const out: RemovedVoxel[] = new Array(n);
	for (let i = 0; i < n; i++) {
		out[i] = { x: flat[i * 4], y: flat[i * 4 + 1], z: flat[i * 4 + 2], type: flat[i * 4 + 3] };
	}
	return out;
}

/** Crater radius in voxels for a given voxel size: roughly a 20u-wide blast. */
export function carveRadiusForVoxelSize(voxelSize: number): number {
	// 4u arena voxels -> 2.5 (10u radius); 8u E1M1 voxels -> 1.55 (12u radius)
	return Math.max(1.55, 10 / voxelSize);
}

/** World-space crater centre for a hit on a specific world (handles voxel size/origin). */
export function craterCentreWorld(
	world: VoxelWorld,
	hit: { x: number; y: number; z: number; nx: number; ny: number; nz: number },
	radiusVoxels: number,
): [number, number, number] {
	const inset = Math.max(0.35, Math.min(0.85, radiusVoxels * 0.35));
	const V = world.voxelSize;
	return [
		world.originX + (hit.x + 0.5 + hit.nx * inset) * V,
		world.originY + (hit.y + 0.5 + hit.ny * inset) * V,
		world.originZ + (hit.z + 0.5 + hit.nz * inset) * V,
	];
}
