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
export function moveAxis(
	world: VoxelWorld,
	x: number,
	y: number,
	z: number,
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
		return playerCollides(world, nx, ny, nz, height);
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
			const half = PLAYER_HALF_WIDTH;
			const O = axis === "x" ? OX : OZ;
			if (step > 0) {
				const voxelFace = Math.floor((next + half - O) / V) * V + O;
				next = voxelFace - half - 1e-3;
			} else {
				const voxelFace = (Math.floor((next - half - O) / V) + 1) * V + O;
				next = voxelFace + half + 1e-3;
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

