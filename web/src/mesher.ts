import { CHUNK_SIZE, Voxel, type VoxelType } from "../../shared/constants";
import type { VoxelWorld } from "../../shared/voxel/world";
import { ATLAS_TILES, Tile } from "./textures";

export interface GeometryData {
	positions: number[];
	normals: number[];
	uvs: number[];
	colors: number[];
	indices: number[];
}

export interface ChunkMeshData {
	solid: GeometryData | null;
	light: GeometryData | null;
	layers?: undefined;
}

type Vec3 = [number, number, number];

interface FaceDef {
	n: Vec3;
	// 4 corners in CCW order (from outside), relative to voxel [0..1]
	corners: [Vec3, Vec3, Vec3, Vec3];
	// tangent axes for UVs: index of axis for u and v
	uAxis: 0 | 1 | 2;
	vAxis: 0 | 1 | 2;
	uFlip: boolean;
	vFlip: boolean;
}

// All faces are CCW when viewed from outside (three.js front face).
const FACES: FaceDef[] = [
	{
		n: [1, 0, 0],
		corners: [
			[1, 0, 0],
			[1, 1, 0],
			[1, 1, 1],
			[1, 0, 1],
		],
		uAxis: 2,
		vAxis: 1,
		uFlip: false,
		vFlip: false,
	},
	{
		n: [-1, 0, 0],
		corners: [
			[0, 0, 0],
			[0, 0, 1],
			[0, 1, 1],
			[0, 1, 0],
		],
		uAxis: 2,
		vAxis: 1,
		uFlip: true,
		vFlip: false,
	},
	{
		n: [0, 1, 0],
		corners: [
			[0, 1, 0],
			[0, 1, 1],
			[1, 1, 1],
			[1, 1, 0],
		],
		uAxis: 0,
		vAxis: 2,
		uFlip: false,
		vFlip: false,
	},
	{
		n: [0, -1, 0],
		corners: [
			[0, 0, 0],
			[1, 0, 0],
			[1, 0, 1],
			[0, 0, 1],
		],
		uAxis: 0,
		vAxis: 2,
		uFlip: false,
		vFlip: true,
	},
	{
		n: [0, 0, 1],
		corners: [
			[0, 0, 1],
			[1, 0, 1],
			[1, 1, 1],
			[0, 1, 1],
		],
		uAxis: 0,
		vAxis: 1,
		uFlip: false,
		vFlip: false,
	},
	{
		n: [0, 0, -1],
		corners: [
			[0, 0, 0],
			[0, 1, 0],
			[1, 1, 0],
			[1, 0, 0],
		],
		uAxis: 0,
		vAxis: 1,
		uFlip: true,
		vFlip: false,
	},
];

const AO_SHADE = [0.42, 0.62, 0.82, 1.0];

function hash3(x: number, y: number, z: number): number {
	let h = (x * 374761393 + y * 668265263 + z * 2147483647) | 0;
	h = (h ^ (h >>> 13)) * 1274126177;
	h ^= h >>> 16;
	return (h >>> 0) / 4294967295;
}

function tileFor(type: VoxelType, x: number, y: number, z: number): number {
	switch (type) {
		case Voxel.Stone: {
			return hash3(x, y, z) < 0.93 ? Tile.Stone : Tile.StoneDark;
		}
		case Voxel.Floor:
			return Tile.Floor;
		case Voxel.Ceiling:
			return Tile.Ceiling;
		case Voxel.Metal:
			return hash3(x, y, z) < 0.88 ? Tile.Metal : Tile.MetalRust;
		case Voxel.Light:
			return Tile.Light;
		default:
			return Tile.Stone;
	}
}

function emptyData(): GeometryData {
	return { positions: [], normals: [], uvs: [], colors: [], indices: [] };
}

function emitFace(
	data: GeometryData,
	world: VoxelWorld,
	vx: number,
	vy: number,
	vz: number,
	type: VoxelType,
	face: FaceDef,
): void {
	// face visibility handled by caller
	const [nx, ny, nz] = face.n;
	const [nAx, nAy, nAz] = face.n;
	const tangentAxes = ([0, 1, 2] as const).filter((a) => a !== (nx !== 0 ? 0 : ny !== 0 ? 1 : 2));

	const tile = tileFor(type, vx, vy, vz);
	const col = tile % ATLAS_TILES;
	const row = Math.floor(tile / ATLAS_TILES);
	const pad = 0.002;
	const u0 = col / ATLAS_TILES + pad;
	const u1 = (col + 1) / ATLAS_TILES - pad;
	// canvas top row -> v near 1 (flipY)
	const v0 = 1 - (row + 1) / ATLAS_TILES + pad;
	const v1 = 1 - row / ATLAS_TILES - pad;

	const ao: number[] = [];
	const baseIndex = data.positions.length / 3;

	const variation = 0.94 + hash3(vx * 3 + 1, vy * 5 + 2, vz * 7 + 3) * 0.1;

	const V = world.voxelSize;
	for (let i = 0; i < 4; i++) {
		const c = face.corners[i];
		const px = world.originX + (vx + c[0]) * V;
		const py = world.originY + (vy + c[1]) * V;
		const pz = world.originZ + (vz + c[2]) * V;
		data.positions.push(px, py, pz);
		data.normals.push(nAx, nAy, nAz);

		// UVs from the tangent axes
		const cx = c[0];
		const cy = c[1];
		const cz = c[2];
		const comps: [number, number, number] = [cx, cy, cz];
		let uu = comps[face.uAxis];
		let vv = comps[face.vAxis];
		if (face.uFlip) uu = 1 - uu;
		if (face.vFlip) vv = 1 - vv;
		data.uvs.push(u0 + (u1 - u0) * uu, v0 + (v1 - v0) * vv);

		// Ambient occlusion: three neighbours on the outside of this face
		const sA = comps[tangentAxes[0]] === 1 ? 1 : -1;
		const sB = comps[tangentAxes[1]] === 1 ? 1 : -1;
		const offA: Vec3 = [0, 0, 0];
		offA[tangentAxes[0]] = sA;
		const offB: Vec3 = [0, 0, 0];
		offB[tangentAxes[1]] = sB;

		const ax = vx + nx + offA[0];
		const ay = vy + ny + offA[1];
		const az = vz + nz + offA[2];
		const bx = vx + nx + offB[0];
		const by = vy + ny + offB[1];
		const bz = vz + nz + offB[2];
		const cxn = vx + nx + offA[0] + offB[0];
		const cyn = vy + ny + offA[1] + offB[1];
		const czn = vz + nz + offA[2] + offB[2];

		const s1 = world.isSolid(ax, ay, az);
		const s2 = world.isSolid(bx, by, bz);
		const cc = world.isSolid(cxn, cyn, czn);
		const aoLevel = s1 && s2 ? 0 : 3 - ((s1 ? 1 : 0) + (s2 ? 1 : 0) + (cc ? 1 : 0));
		ao.push(aoLevel);
		const shade = AO_SHADE[aoLevel] * variation;
		data.colors.push(shade, shade, shade);
	}

	// Pick the diagonal that avoids AO interpolation artifacts
	const flip = ao[0] + ao[2] > ao[1] + ao[3];
	if (flip) {
		data.indices.push(baseIndex + 1, baseIndex + 2, baseIndex + 3, baseIndex + 1, baseIndex + 3, baseIndex + 0);
	} else {
		data.indices.push(baseIndex + 0, baseIndex + 1, baseIndex + 2, baseIndex + 0, baseIndex + 2, baseIndex + 3);
	}
}

/**
 * Build triangles for one chunk from the voxel world. Only faces exposed to air
 * are emitted; light-emitting voxels go into a separate (unlit) geometry so
 * they can bloom. Colours carry baked ambient occlusion.
 */
export function meshChunk(world: VoxelWorld, cx: number, cy: number, cz: number): ChunkMeshData {
	const solid = emptyData();
	const light = emptyData();

	const x0 = cx * CHUNK_SIZE;
	const y0 = cy * CHUNK_SIZE;
	const z0 = cz * CHUNK_SIZE;
	const x1 = Math.min(x0 + CHUNK_SIZE, world.sx);
	const y1 = Math.min(y0 + CHUNK_SIZE, world.sy);
	const z1 = Math.min(z0 + CHUNK_SIZE, world.sz);

	for (let y = y0; y < y1; y++) {
		for (let z = z0; z < z1; z++) {
			for (let x = x0; x < x1; x++) {
				const type = world.get(x, y, z);
				if (type === Voxel.Air) continue;
				const target = type === Voxel.Light ? light : solid;
				for (const face of FACES) {
					const [nx, ny, nz] = face.n;
					if (world.isSolid(x + nx, y + ny, z + nz)) continue;
					emitFace(target, world, x, y, z, type, face);
				}
			}
		}
	}

	return {
		solid: solid.indices.length > 0 ? solid : null,
		light: light.indices.length > 0 ? light : null,
	};
}
