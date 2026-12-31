import { CHUNK_SIZE, Voxel } from "../../../shared/constants";
import { sampleLight, type Q1LightVolume } from "../../../shared/q1/format";
import type { VoxelWorld } from "../../../shared/voxel/world";
import type { GeometryData } from "../mesher";

type Vec3 = [number, number, number];

interface FaceDef {
	n: Vec3;
	corners: [Vec3, Vec3, Vec3, Vec3];
	// world-aligned uv from vertex world position and texture world size (in units)
	uv: (px: number, py: number, pz: number, w: number, h: number) => [number, number];
}

const FACES: FaceDef[] = [
	{
		n: [1, 0, 0],
		corners: [
			[1, 0, 0],
			[1, 1, 0],
			[1, 1, 1],
			[1, 0, 1],
		],
		uv: (px, py, pz, w, h) => [-pz / w, -py / h],
	},
	{
		n: [-1, 0, 0],
		corners: [
			[0, 0, 0],
			[0, 0, 1],
			[0, 1, 1],
			[0, 1, 0],
		],
		uv: (px, py, pz, w, h) => [pz / w, -py / h],
	},
	{
		n: [0, 1, 0],
		corners: [
			[0, 1, 0],
			[0, 1, 1],
			[1, 1, 1],
			[1, 1, 0],
		],
		uv: (px, py, pz, w, h) => [px / w, pz / h],
	},
	{
		n: [0, -1, 0],
		corners: [
			[0, 0, 0],
			[1, 0, 0],
			[1, 0, 1],
			[0, 0, 1],
		],
		uv: (px, py, pz, w, h) => [px / w, -pz / h],
	},
	{
		n: [0, 0, 1],
		corners: [
			[0, 0, 1],
			[1, 0, 1],
			[1, 1, 1],
			[0, 1, 1],
		],
		uv: (px, py, pz, w, h) => [px / w, -py / h],
	},
	{
		n: [0, 0, -1],
		corners: [
			[0, 0, 0],
			[0, 1, 0],
			[1, 1, 0],
			[1, 0, 0],
		],
		uv: (px, py, pz, w, h) => [-px / w, -py / h],
	},
];

const AO_SHADE = [0.42, 0.64, 0.84, 1.0];
const LIGHT_BOOST = 3.8;
const MIN_LIGHT = 0.05;

export interface Q1MeshConfig {
	texW: Float32Array; // world width per layer (native texels = units)
	texH: Float32Array;
	light: Q1LightVolume;
	lightBoost?: number;
	skyLayers?: number[];
}

export interface Q1GeometryData extends GeometryData {
	layers: number[];
}

function emptyData(): Q1GeometryData {
	return { positions: [], normals: [], uvs: [], colors: [], layers: [], indices: [] };
}

/**
 * Mesh one chunk of a Quake voxel map: face-culled, world-aligned UVs into the
 * texture array (one material id per voxel), vertex colours = baked lightmap
 * light (trilinear from the coarse light volume) * ambient occlusion.
 */
export function meshChunkQ1(world: VoxelWorld, cfg: Q1MeshConfig, cx: number, cy: number, cz: number): { solid: Q1GeometryData | null } {
	const data = emptyData();
	const V = world.voxelSize;
	const OX = world.originX;
	const OY = world.originY;
	const OZ = world.originZ;
	const boost = cfg.lightBoost ?? LIGHT_BOOST;
	const lightRgb: [number, number, number] = [0, 0, 0];
	let skyFlag: Uint8Array | null = null;
	if (cfg.skyLayers && cfg.skyLayers.length > 0) {
		let maxL = 0;
		for (const l of cfg.skyLayers) maxL = Math.max(maxL, l);
		skyFlag = new Uint8Array(maxL + 1);
		for (const l of cfg.skyLayers) skyFlag[l] = 1;
	}

	const x0 = cx * CHUNK_SIZE;
	const y0 = cy * CHUNK_SIZE;
	const z0 = cz * CHUNK_SIZE;
	const x1 = Math.min(x0 + CHUNK_SIZE, world.sx);
	const y1 = Math.min(y0 + CHUNK_SIZE, world.sy);
	const z1 = Math.min(z0 + CHUNK_SIZE, world.sz);

	// treat out-of-grid as solid so we never emit the world's outer shell
	const solidAt = (x: number, y: number, z: number): boolean => {
		if (x < 0 || y < 0 || z < 0 || x >= world.sx || y >= world.sy || z >= world.sz) return true;
		return world.data[x + world.sx * (z + world.sz * y)] !== Voxel.Air;
	};

	for (let y = y0; y < y1; y++) {
		for (let z = z0; z < z1; z++) {
			for (let x = x0; x < x1; x++) {
				const type = world.get(x, y, z);
				if (type === Voxel.Air) continue;
				const layer = type - 1;
				const tw = cfg.texW[layer] ?? 64;
				const th = cfg.texH[layer] ?? 64;

				for (const face of FACES) {
					const [nx, ny, nz] = face.n;
					if (solidAt(x + nx, y + ny, z + nz)) continue;

					const ao: number[] = [];
					const base = data.positions.length / 3;
					const tangentAxes = ([0, 1, 2] as const).filter((a) => a !== (nx !== 0 ? 0 : ny !== 0 ? 1 : 2));

					for (let i = 0; i < 4; i++) {
						const c = face.corners[i];
						const px = OX + (x + c[0]) * V;
						const py = OY + (y + c[1]) * V;
						const pz = OZ + (z + c[2]) * V;
						data.positions.push(px, py, pz);
						data.normals.push(nx, ny, nz);
						const [uu, vv] = face.uv(px, py, pz, tw, th);
						data.uvs.push(uu, vv);
						data.layers.push(layer);

						// ambient occlusion from the three neighbours outside the face
						const comps: [number, number, number] = [c[0], c[1], c[2]];
						const sA = comps[tangentAxes[0]] === 1 ? 1 : -1;
						const sB = comps[tangentAxes[1]] === 1 ? 1 : -1;
						const offA: Vec3 = [0, 0, 0];
						offA[tangentAxes[0]] = sA;
						const offB: Vec3 = [0, 0, 0];
						offB[tangentAxes[1]] = sB;
						const s1 = world.isSolid(x + nx + offA[0], y + ny + offA[1], z + nz + offA[2]);
						const s2 = world.isSolid(x + nx + offB[0], y + ny + offB[1], z + nz + offB[2]);
						const cc = world.isSolid(
							x + nx + offA[0] + offB[0],
							y + ny + offA[1] + offB[1],
							z + nz + offA[2] + offB[2],
						);
						const aoLevel = s1 && s2 ? 0 : 3 - ((s1 ? 1 : 0) + (s2 ? 1 : 0) + (cc ? 1 : 0));
						ao.push(aoLevel);
						if (skyFlag && skyFlag[layer]) {
							// sky: always bright, ignore the map's baked light volume (no black blotches)
							data.colors.push(1.05, 1.1, 1.22);
						} else {
							const aoFactor = 0.62 + 0.38 * AO_SHADE[aoLevel];
							// baked light sampled just off the surface on the air side
							sampleLight(cfg.light, world, px + nx * 1.5, py + ny * 1.5, pz + nz * 1.5, lightRgb);
							const r = Math.max(MIN_LIGHT, lightRgb[0] * boost) * aoFactor;
							const g = Math.max(MIN_LIGHT, lightRgb[1] * boost) * aoFactor;
							const b = Math.max(MIN_LIGHT, lightRgb[2] * boost) * aoFactor;
							data.colors.push(Math.min(2.6, r), Math.min(2.6, g), Math.min(2.6, b));
						}
					}

					const flip = ao[0] + ao[2] > ao[1] + ao[3];
					if (flip) {
						data.indices.push(base + 1, base + 2, base + 3, base + 1, base + 3, base + 0);
					} else {
						data.indices.push(base + 0, base + 1, base + 2, base + 0, base + 2, base + 3);
					}
				}
			}
		}
	}

	return { solid: data.indices.length > 0 ? data : null };
}
