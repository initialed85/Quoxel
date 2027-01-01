import { PLAYER_HALF_WIDTH } from "../constants";
import type { VoxelWorld } from "./world";

export interface Aabb {
	minX: number;
	minY: number;
	minZ: number;
	maxX: number;
	maxY: number;
	maxZ: number;
}

/** True if the axis-aligned box overlaps any solid voxel. */
export function boxCollides(world: VoxelWorld, minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): boolean {
	const V = world.voxelSize;
	const x0 = Math.floor((minX - world.originX) / V);
	const x1 = Math.floor((maxX - 1e-6 - world.originX) / V);
	const y0 = Math.floor((minY - world.originY) / V);
	const y1 = Math.floor((maxY - 1e-6 - world.originY) / V);
	const z0 = Math.floor((minZ - world.originZ) / V);
	const z1 = Math.floor((maxZ - 1e-6 - world.originZ) / V);

	for (let y = y0; y <= y1; y++) {
		for (let z = z0; z <= z1; z++) {
			for (let x = x0; x <= x1; x++) {
				if (world.inBounds(x, y, z) && world.isSolid(x, y, z)) return true;
			}
		}
	}
	return false;
}

export interface PlayerBox {
	x: number; // feet centre
	y: number;
	z: number;
	height: number;
}

export function playerCollides(world: VoxelWorld, x: number, y: number, z: number, height: number): boolean {
	return boxCollides(
		world,
		x - PLAYER_HALF_WIDTH,
		y,
		z - PLAYER_HALF_WIDTH,
		x + PLAYER_HALF_WIDTH,
		y + height,
		z + PLAYER_HALF_WIDTH,
	);
}

/**
 * Move an axis-aligned box along one axis by `delta`, clipping against the
 * voxel grid. Returns the new coordinate and whether movement was stopped.
 * The box is treated as [coord - half, coord + half] horizontally and
 * [coord, coord + height] vertically.
 */
/** Move an axis-aligned box (half-width halfW, height h, feet at y) along one axis. */
export function moveBoxAxis(
	world: VoxelWorld,
	x: number,
	y: number,
	z: number,
	halfW: number,
	height: number,
	axis: "x" | "y" | "z",
	delta: number,
): { pos: number; blocked: boolean } {
	const start = axis === "x" ? x : axis === "y" ? y : z;
	if (delta === 0) return { pos: start, blocked: false };
	const V = world.voxelSize;
	const OX = world.originX;
	const OY = world.originY;
	const OZ = world.originZ;
	const maxStep = V * 0.5; // sub-step so a single snap is always enough
	let pos = start;
	let remaining = delta;
	let anyBlocked = false;

	const collides = (p: number): boolean => {
		const nx = axis === "x" ? p : x;
		const ny = axis === "y" ? p : y;
		const nz = axis === "z" ? p : z;
		return boxCollides(world, nx - halfW, ny, nz - halfW, nx + halfW, ny + height, nz + halfW);
	};

	while (Math.abs(remaining) > 1e-9) {
		const step = Math.max(-maxStep, Math.min(maxStep, remaining));
		remaining -= step;
		let next = pos + step;
		if (!collides(next)) {
			pos = next;
			continue;
		}
		// Snap flush against the blocking voxel face
		if (axis === "x" || axis === "z") {
			const O = axis === "x" ? OX : OZ;
			if (step > 0) {
				const voxelFace = Math.floor((next + halfW - O) / V) * V + O;
				next = voxelFace - halfW - 1e-3;
			} else {
				const voxelFace = (Math.floor((next - halfW - O) / V) + 1) * V + O;
				next = voxelFace + halfW + 1e-3;
			}
		} else {
			if (step > 0) {
				const voxelFace = Math.floor((next + height - OY) / V) * V + OY;
				next = voxelFace - height - 1e-3;
			} else {
				const voxelFace = (Math.floor((next - OY) / V) + 1) * V + OY;
				next = voxelFace + 1e-3;
			}
		}
		if (collides(next)) {
			anyBlocked = true;
			break;
		}
		pos = next;
		anyBlocked = true;
		break;
	}
	return { pos, blocked: anyBlocked };
}

export function moveAxis(
	world: VoxelWorld,
	x: number,
	y: number,
	z: number,
	height: number,
	axis: "x" | "y" | "z",
	delta: number,
): { pos: number; blocked: boolean } {
	return moveBoxAxis(world, x, y, z, PLAYER_HALF_WIDTH, height, axis, delta);
}

/** Ray vs axis-aligned box (feet at y, half width hw, height h): returns t along unit dir or null. */
export function rayBox(
	ox: number,
	oy: number,
	oz: number,
	dx: number,
	dy: number,
	dz: number,
	minX: number,
	minY: number,
	minZ: number,
	maxX: number,
	maxY: number,
	maxZ: number,
	maxDist = Infinity,
): number | null {
	let tmin = 0;
	let tmax = maxDist;
	const axes: Array<[number, number, number, number]> = [
		[ox, dx, minX, maxX],
		[oy, dy, minY, maxY],
		[oz, dz, minZ, maxZ],
	];
	for (const [o, d, lo, hi] of axes) {
		if (Math.abs(d) < 1e-9) {
			if (o < lo || o > hi) return null;
			continue;
		}
		let t1 = (lo - o) / d;
		let t2 = (hi - o) / d;
		if (t1 > t2) {
			const tmp = t1;
			t1 = t2;
			t2 = tmp;
		}
		tmin = Math.max(tmin, t1);
		tmax = Math.min(tmax, t2);
		if (tmin > tmax) return null;
	}
	return tmin;
}

/**
 * Try to step the player up onto a ledge <= STEP_HEIGHT while walking into it.
 * Returns the lifted position if successful, otherwise null.
 */
export function tryStepUp(
	world: VoxelWorld,
	x: number,
	y: number,
	z: number,
	height: number,
	dx: number,
	dz: number,
	stepHeight: number,
): { y: number } | null {
	if (playerCollides(world, x + dx, y + stepHeight, z + dz, height)) return null;
	// Find the lowest supported height at the new horizontal position
	for (let rise = stepHeight; rise >= 1; rise -= 1) {
		const ny = y + rise;
		if (playerCollides(world, x + dx, ny, z + dz, height)) continue;
		// drop back down to nearest floor below ny (cheap: test voxel boundaries)
		return { y: ny };
	}
	return null;
}

