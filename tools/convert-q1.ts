/**
 * Offline Quake 1 → Quoxel converter.
 *
 *   tsx tools/convert-q1.ts [--map e1m1] [--pak <path to dir with pak0.pak>]
 *
 * Reads e1m1.bsp (+ palette, item MDLs, sounds) from the Quake pak files and
 * writes everything the game needs into public/q1/:
 *
 *   e1m1.json   metadata: dims, origin, textures, entities, items, spawn
 *   e1m1.bin    RLE voxel grid (material id per voxel) + coarse light volume
 *   atlas.bin   texture array layers (RGBA, 128x128 each)
 *   palette.lmp Quake palette (for MDL skins)
 *   mdl/*.mdl   item / player models
 *   sounds/*.wav Quake sound effects
 *
 * Voxel grid: 8-unit voxels over the BSP world model bounds. Solid voxels get
 * a texture layer from the matching BSP face (plane/polygon lookup) and a
 * coarse (32-unit) light volume sampled from the BSP lightmaps.
 */
import fs from "node:fs";
import path from "node:path";
import { Bsp, parseEntities, type BspFace } from "./bsp";
import { encodeRle, MAP_HEADER_BYTES, MAP_MAGIC, type Q1Entity, type Q1ItemEntity, type Q1MapMeta, type Q1TextureMeta } from "../shared/q1/format";

const VOXEL_SIZE = 8;
const LAYER_SIZE = 128;
const LIGHT_CELL_VOXELS = 4; // 32 world units
const BUCKET_SIZE = 32;

const args = process.argv.slice(2);
function arg(name: string, fallback: string): string {
	const i = args.indexOf(`--${name}`);
	return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const mapName = arg("map", "e1m1");
const pakDir = arg("pak", "/home/edward/Projects/Home/Quake/WinQuake/id1");
const outDir = arg("out", path.resolve(process.cwd(), "public/q1"));

// ---------- pak ----------
class Pak {
	private buf: Buffer;
	private entries = new Map<string, { offset: number; size: number }>();
	constructor(buf: Buffer) {
		this.buf = buf;
		const ident = buf.subarray(0, 4).toString("ascii");
		if (ident !== "PACK") throw new Error("not a pak file");
		const dirOfs = buf.readInt32LE(4);
		const dirLen = buf.readInt32LE(8);
		for (let i = 0; i < dirLen / 64; i++) {
			const base = dirOfs + i * 64;
			const name = buf.subarray(base, base + 56).toString("ascii").split("\0")[0];
			this.entries.set(name, { offset: buf.readInt32LE(base + 56), size: buf.readInt32LE(base + 60) });
		}
	}
	has(name: string): boolean {
		return this.entries.has(name);
	}
	read(name: string): Buffer | null {
		const e = this.entries.get(name);
		if (!e) return null;
		return this.buf.subarray(e.offset, e.offset + e.size);
	}
}

const pak0 = new Pak(fs.readFileSync(path.join(pakDir, "pak0.pak")));
const pak1Path = path.join(pakDir, "pak1.pak");
const pak1 = fs.existsSync(pak1Path) ? new Pak(fs.readFileSync(pak1Path)) : null;
function readPak(name: string): Buffer | null {
	return pak0.read(name) ?? pak1?.read(name) ?? null;
}

const t0 = Date.now();
const log = (msg: string) => console.log(`[convert] ${msg} (+${((Date.now() - t0) / 1000).toFixed(1)}s)`);

// ---------- palette ----------
const paletteBuf = readPak("gfx/palette.lmp");
if (!paletteBuf || paletteBuf.length < 768) throw new Error("gfx/palette.lmp missing from pak");
const palette = paletteBuf.subarray(0, 768);

// ---------- bsp ----------
const bspBuf = pak0.read(`maps/${mapName}.bsp`);
if (!bspBuf) throw new Error(`maps/${mapName}.bsp missing from pak0`);
const bsp = new Bsp(bspBuf);
log(`parsed ${mapName}.bsp: ${bsp.faces.length} faces, ${bsp.miptex.length} miptex, ${bsp.models.length} models`);

// coordinate transform: Quake (x, y, z-up) -> engine (x, y-up, z) = (qx, qz, -qy)
const q2e = (x: number, y: number, z: number): [number, number, number] => [x, z, -y];
const e2q = (x: number, y: number, z: number): [number, number, number] => [x, -z, y];
const nq2e = (x: number, y: number, z: number): [number, number, number] => [x, z, -y];
const ne2q = (x: number, y: number, z: number): [number, number, number] => [x, -z, y];

const world = bsp.models[0];
const eMin: [number, number, number] = [world.mins[0], world.mins[2], -world.maxs[1]];
const eMax: [number, number, number] = [world.maxs[0], world.maxs[2], -world.mins[1]];
const originX = Math.floor(eMin[0] / VOXEL_SIZE) * VOXEL_SIZE;
const originY = Math.floor(eMin[1] / VOXEL_SIZE) * VOXEL_SIZE;
const originZ = Math.floor(eMin[2] / VOXEL_SIZE) * VOXEL_SIZE;
const sx = Math.floor((eMax[0] - originX) / VOXEL_SIZE) + 1;
const sy = Math.floor((eMax[1] - originY) / VOXEL_SIZE) + 1;
const sz = Math.floor((eMax[2] - originZ) / VOXEL_SIZE) + 1;
const totalVoxels = sx * sy * sz;
log(`grid ${sx}x${sy}x${sz} = ${(totalVoxels / 1e6).toFixed(1)}M voxels of ${VOXEL_SIZE}u, origin [${originX}, ${originY}, ${originZ}]`);

const grid = new Uint8Array(totalVoxels);
const solidMask = new Uint8Array(totalVoxels);

// ---------- fast pointContents ----------
const planes = bsp.planes.map((p) => [...p.normal, p.dist] as [number, number, number, number]);
const nodes = bsp.nodes;
const leafContents = new Int32Array(bsp.leafs.length);
for (let i = 0; i < bsp.leafs.length; i++) leafContents[i] = bsp.leafs[i].contents;
const rootNode = world.headnode[0];

function pointContents(px: number, py: number, pz: number): number {
	let node = rootNode;
	let guard = 0;
	while (node >= 0) {
		const n = nodes[node];
		const pl = planes[bsp.planes.length ? n.planenum : 0];
		const d = pl[0] * px + pl[1] * py + pl[2] * pz - pl[3];
		node = d >= 0 ? n.children[0] : n.children[1];
		if (++guard > 1000) return -1;
	}
	return leafContents[-node - 1];
}

// ---------- 1: solidity ----------
let solidCount = 0;
{
	for (let y = 0; y < sy; y++) {
		const ey = originY + (y + 0.5) * VOXEL_SIZE;
		for (let z = 0; z < sz; z++) {
			const ez = originZ + (z + 0.5) * VOXEL_SIZE;
			const qy = -ez;
			const rowBase = sx * (z + sz * y);
			for (let x = 0; x < sx; x++) {
				const ex = originX + (x + 0.5) * VOXEL_SIZE;
				const c = pointContents(ex, qy, ey);
				if (c === -2 || c === -6) {
					// CONTENTS_SOLID or CONTENTS_SKY
					solidMask[rowBase + x] = 1;
					solidCount++;
				}
			}
		}
	}
}
log(`solid pass: ${(solidCount / 1e6).toFixed(2)}M solid voxels (${((solidCount / totalVoxels) * 100).toFixed(1)}%)`);

// ---------- faces: names, layers, engine-space bounds, bucket index ----------
const faceNameCount = new Map<string, number>();
for (const f of bsp.faces) {
	const name = f.texture && f.texture.width > 0 ? f.textureName : "default";
	f.textureName = name;
	faceNameCount.set(name, (faceNameCount.get(name) ?? 0) + 1);
}
const sortedNames = [...faceNameCount.entries()].sort((a, b) => b[1] - a[1]).map((e) => e[0]);
const nameToLayer = new Map<string, number>();
sortedNames.forEach((name, i) => nameToLayer.set(name, i));
const textureMetas: Q1TextureMeta[] = [];
const textureMip: Array<Bsp["miptex"][number]> = [];
for (const name of sortedNames) {
	// find a representative miptex with pixels for this name
	let found = null;
	for (const m of bsp.miptex) {
		if (m && m.name === name && m.width > 0 && m.height > 0) {
			found = m;
			break;
		}
	}
	if (!found) found = { name, width: 64, height: 64, mip0: new Uint8Array(64 * 64).fill(0) };
	const layer = nameToLayer.get(name)!;
	textureMip.push(found);
	textureMetas.push({ name, layer, w: found.width, h: found.height });
}
const faceLayer = new Int32Array(bsp.faces.length);
for (let i = 0; i < bsp.faces.length; i++) faceLayer[i] = nameToLayer.get(bsp.faces[i].textureName)!;
log(`textures: ${sortedNames.length} unique layers (most common: ${sortedNames.slice(0, 5).join(", ")})`);

// engine-space face normal/bounds + buckets
const faceNormalE: Array<[number, number, number]> = [];
const faceDistE: number[] = [];
const buckets = new Map<number, number[]>();
function bucketKey(bx: number, by: number, bz: number): number {
	return (bx + 1024) | ((by + 1024) << 11) | ((bz + 1024) << 22);
}
for (let i = 0; i < bsp.faces.length; i++) {
	const f = bsp.faces[i];
	// plane in engine coords: point P = q2e(Pq); q normal -> engine normal
	const [nx, ny, nz] = nq2e(f.normal[0], f.normal[1], f.normal[2]);
	// dot(nq, Pq) = dot(ne, Pe) so dist is unchanged
	faceNormalE.push([nx, ny, nz]);
	faceDistE.push(f.dist);
	// engine AABB
	const minX = Math.min(f.min[0]);
	const maxX = Math.max(f.max[0]);
	const minY = Math.min(f.min[2]);
	const maxY = Math.max(f.max[2]);
	const minZ = Math.min(-f.max[1]);
	const maxZ = Math.max(-f.min[1]);
	const bx0 = Math.floor(minX / BUCKET_SIZE) - 1;
	const bx1 = Math.floor(maxX / BUCKET_SIZE) + 1;
	const by0 = Math.floor(minY / BUCKET_SIZE) - 1;
	const by1 = Math.floor(maxY / BUCKET_SIZE) + 1;
	const bz0 = Math.floor(minZ / BUCKET_SIZE) - 1;
	const bz1 = Math.floor(maxZ / BUCKET_SIZE) + 1;
	for (let bz = bz0; bz <= bz1; bz++) {
		for (let by = by0; by <= by1; by++) {
			for (let bx = bx0; bx <= bx1; bx++) {
				const k = bucketKey(bx, by, bz);
				let arr = buckets.get(k);
				if (!arr) {
					arr = [];
					buckets.set(k, arr);
				}
				arr.push(i);
			}
		}
	}
}
log(`face buckets: ${buckets.size} cells`);

function collectCandidates(ex: number, ey: number, ez: number, radius: number): number[] {
	const lo = (v: number) => Math.floor((v - radius) / BUCKET_SIZE);
	const hi = (v: number) => Math.floor((v + radius) / BUCKET_SIZE);
	const out = new Set<number>();
	for (let bz = lo(ez); bz <= hi(ez); bz++) {
		for (let by = lo(ey); by <= hi(ey); by++) {
			for (let bx = lo(ex); bx <= hi(ex); bx++) {
				const arr = buckets.get(bucketKey(bx, by, bz));
				if (arr) for (const fi of arr) out.add(fi);
			}
		}
	}
	return [...out];
}

const FACE_DIRS: Array<[number, number, number]> = [
	[1, 0, 0],
	[-1, 0, 0],
	[0, 1, 0],
	[0, -1, 0],
	[0, 0, 1],
	[0, 0, -1],
];

/** Find the BSP face that best matches a voxel boundary face; returns layer + face index or null. */
function matchFace(px: number, py: number, pz: number, nx: number, ny: number, nz: number): number {
	const [qx, qy, qz] = e2q(px, py, pz);
	const [fnx, fny, fnz] = ne2q(nx, ny, nz);
	const cands = collectCandidates(px, py, pz, 2);
	let best = -1;
	let bestScore = Infinity;
	for (const fi of cands) {
		const f = bsp.faces[fi];
		if (f.numedges < 3) continue;
		const n = faceNormalE[fi];
		const dot = n[0] * nx + n[1] * ny + n[2] * nz;
		if (dot < 0.98) continue;
		const pd = Math.abs(n[0] * px + n[1] * py + n[2] * pz - faceDistE[fi]);
		if (pd > VOXEL_SIZE + 2) continue;
		if (pd >= bestScore) continue;
		if (Math.abs(n[0] * fnx + n[1] * fny + n[2] * fnz) < 0.5) continue;
		if (!bsp.pointInFace(f, qx, qy, qz, 1.5)) continue;
		best = fi;
		bestScore = pd;
	}
	if (best >= 0) return best;
	// fallback: any orientation face containing the point (ramps / sloped stairs)
	bestScore = Infinity;
	for (const fi of cands) {
		const f = bsp.faces[fi];
		if (f.numedges < 3) continue;
		const n = faceNormalE[fi];
		const dot = n[0] * nx + n[1] * ny + n[2] * nz;
		if (dot < -0.2) continue;
		const pd = Math.abs(n[0] * px + n[1] * py + n[2] * pz - faceDistE[fi]);
		if (pd > VOXEL_SIZE + 2) continue;
		const score = pd + (1 - dot) * 20;
		if (score >= bestScore) continue;
		if (!bsp.pointInFace(f, qx, qy, qz, 2)) continue;
		best = fi;
		bestScore = score;
	}
	return best;
}

// ---------- 2: texture per exposed solid voxel ----------
let matchedFaces = 0;
let missedFaces = 0;
for (let y = 0; y < sy; y++) {
	for (let z = 0; z < sz; z++) {
		for (let x = 0; x < sx; x++) {
			const idx = x + sx * (z + sz * y);
			if (solidMask[idx] === 0) continue;
			let layer = -1;
			for (let di = 0; di < 6; di++) {
				const [dx, dy, dz] = FACE_DIRS[di];
				const nx = x + dx;
				const ny = y + dy;
				const nz = z + dz;
				// outside the grid counts as solid (invisible boundary), only in-bounds air exposes faces
				if (nx < 0 || ny < 0 || nz < 0 || nx >= sx || ny >= sy || nz >= sz) continue;
				const nidx = nx + sx * (nz + sz * ny);
				if (solidMask[nidx] !== 0) continue;
				const px = originX + (x + 0.5 + dx * 0.5) * VOXEL_SIZE;
				const py = originY + (y + 0.5 + dy * 0.5) * VOXEL_SIZE;
				const pz = originZ + (z + 0.5 + dz * 0.5) * VOXEL_SIZE;
				const fi = matchFace(px, py, pz, dx, dy, dz);
				if (fi >= 0) {
					layer = faceLayer[fi];
					matchedFaces++;
					break;
				} else {
					missedFaces++;
				}
			}
			grid[idx] = layer >= 0 ? layer + 1 : 0; // 0 = still unassigned
		}
	}
}
log(`surface texture pass: ${matchedFaces} matched, ${missedFaces} missed`);

// ---------- 3: BFS fill layers into solid interiors ----------
{
	let seedCount = 0;
	for (let i = 0; i < totalVoxels; i++) if (grid[i] > 0) seedCount++;
	const queue = new Int32Array(solidCount);
	let head = 0;
	let tail = 0;
	for (let i = 0; i < totalVoxels; i++) if (grid[i] > 0) queue[tail++] = i;
	const sxz = sx * sz;
	while (head < tail) {
		const idx = queue[head++];
		const v = grid[idx];
		const y = Math.floor(idx / sxz);
		const rem = idx - y * sxz;
		const z = Math.floor(rem / sx);
		const x = rem - z * sx;
		if (x > 0 && solidMask[idx - 1] === 1 && grid[idx - 1] === 0) {
			grid[idx - 1] = v;
			queue[tail++] = idx - 1;
		}
		if (x < sx - 1 && solidMask[idx + 1] === 1 && grid[idx + 1] === 0) {
			grid[idx + 1] = v;
			queue[tail++] = idx + 1;
		}
		if (z > 0 && solidMask[idx - sx] === 1 && grid[idx - sx] === 0) {
			grid[idx - sx] = v;
			queue[tail++] = idx - sx;
		}
		if (z < sz - 1 && solidMask[idx + sx] === 1 && grid[idx + sx] === 0) {
			grid[idx + sx] = v;
			queue[tail++] = idx + sx;
		}
		if (y > 0 && solidMask[idx - sxz] === 1 && grid[idx - sxz] === 0) {
			grid[idx - sxz] = v;
			queue[tail++] = idx - sxz;
		}
		if (y < sy - 1 && solidMask[idx + sxz] === 1 && grid[idx + sxz] === 0) {
			grid[idx + sxz] = v;
			queue[tail++] = idx + sxz;
		}
	}
	let leftovers = 0;
	for (let i = 0; i < totalVoxels; i++) {
		if (solidMask[i] === 1 && grid[i] === 0) {
			grid[i] = 1;
			leftovers++;
		}
	}
	log(`BFS layer fill: ${seedCount} seeds, ${leftovers} isolated solids defaulted`);
}

// ---------- 4: light volume ----------
// Coarse light grid sampled from the BSP lightmaps. For each cell centre we
// look for the nearest face (on either side, so cells inside walls inherit the
// wall's light) whose polygon contains the projected point, and sample its
// lightmap. Remaining cells are diffusion-filled from their lit neighbours.
const lsx = Math.ceil(sx / LIGHT_CELL_VOXELS);
const lsy = Math.ceil(sy / LIGHT_CELL_VOXELS);
const lsz = Math.ceil(sz / LIGHT_CELL_VOXELS);
const lightData = new Uint8Array(lsx * lsy * lsz * 3);
{
	const span = LIGHT_CELL_VOXELS * VOXEL_SIZE; // 32
	const sky: [number, number, number] = [150, 158, 176];
	const fallback: [number, number, number] = [46, 44, 42];
	const lit = new Uint8Array(lsx * lsy * lsz);
	let litCells = 0;
	// 8 surrounding buckets (~ up to 96u away)
	const searchR = span * 1.0;
	for (let ly = 0; ly < lsy; ly++) {
		const ey = originY + (ly + 0.5) * span;
		for (let lz = 0; lz < lsz; lz++) {
			const ez = originZ + (lz + 0.5) * span;
			for (let lx = 0; lx < lsx; lx++) {
				const ex = originX + (lx + 0.5) * span;
				const [qx, qy, qz] = e2q(ex, ey, ez);
				const cands = collectCandidates(ex, ey, ez, searchR);
				let bestD = Infinity;
				let bestLight: [number, number, number] | null = null;
				for (const fi of cands) {
					const f = bsp.faces[fi];
					if (f.numedges < 3) continue;
					const n = faceNormalE[fi];
					const pd = n[0] * ex + n[1] * ey + n[2] * ez - faceDistE[fi];
					const apd = Math.abs(pd);
					if (apd > 160 || pd < -span * 1.5) continue;
					if (apd >= bestD) continue;
					if (!bsp.pointInFace(f, qx, qy, qz, 2)) continue;
					const light = bsp.sampleFaceLight(f, qx, qy, qz);
					if (light) {
						bestLight = light;
						bestD = apd;
					} else if (f.textureName.startsWith("sky")) {
						bestLight = sky;
						bestD = apd;
					}
				}
				const cell = lx + lsx * (lz + lsz * ly);
				if (bestLight) {
					lightData[cell * 3] = bestLight[0];
					lightData[cell * 3 + 1] = bestLight[1];
					lightData[cell * 3 + 2] = bestLight[2];
					lit[cell] = 1;
					litCells++;
				}
			}
		}
	}
	const totalCells = lsx * lsy * lsz;
	// diffusion fill: unlit cells inherit the average of their lit neighbours
	for (let pass = 0; pass < 16; pass++) {
		let filled = 0;
		const newly: number[] = [];
		for (let ly = 0; ly < lsy; ly++) {
			for (let lz = 0; lz < lsz; lz++) {
				for (let lx = 0; lx < lsx; lx++) {
					const cell = lx + lsx * (lz + lsz * ly);
					if (lit[cell]) continue;
					let r = 0;
					let g = 0;
					let b = 0;
					let n = 0;
					for (const [dx, dy, dz] of FACE_DIRS) {
						const nx = lx + dx;
						const ny = ly + dy;
						const nz = lz + dz;
						if (nx < 0 || ny < 0 || nz < 0 || nx >= lsx || ny >= lsy || nz >= lsz) continue;
						const nc = nx + lsx * (nz + lsz * ny);
						if (!lit[nc]) continue;
						r += lightData[nc * 3];
						g += lightData[nc * 3 + 1];
						b += lightData[nc * 3 + 2];
						n++;
					}
					if (n > 0) {
						lightData[cell * 3] = Math.round(r / n);
						lightData[cell * 3 + 1] = Math.round(g / n);
						lightData[cell * 3 + 2] = Math.round(b / n);
						newly.push(cell);
					}
				}
			}
		}
		for (const c of newly) {
			lit[c] = 1;
			filled++;
		}
		if (filled === 0) break;
	}
	let unlit = 0;
	// Quake's RGB lightmaps have some strongly tinted lights; when you amplify them
	// and diffuse-fill a coarse volume the result reads as psychedelic rainbow
	// blotches. Keep only a little of the chroma so the lighting reads mostly
	// neutral/warm like GLQuake, with a hint of coloured mood.
	const CHROMA = 0.28;
	for (let cell = 0; cell < totalCells; cell++) {
		const o = cell * 3;
		if (!lit[cell]) {
			lightData[o] = fallback[0];
			lightData[o + 1] = fallback[1];
			lightData[o + 2] = fallback[2];
			unlit++;
		}
		const r = lightData[o];
		const g = lightData[o + 1];
		const b = lightData[o + 2];
		const lum = 0.299 * r + 0.587 * g + 0.114 * b;
		lightData[o] = Math.max(0, Math.min(255, Math.round(lum + (r - lum) * CHROMA)));
		lightData[o + 1] = Math.max(0, Math.min(255, Math.round(lum + (g - lum) * CHROMA)));
		lightData[o + 2] = Math.max(0, Math.min(255, Math.round(lum + (b - lum) * CHROMA)));
	}
	log(`light volume ${lsx}x${lsy}x${lsz}: ${litCells}/${totalCells} cells lit directly, ${unlit} fallback`);
}

// ---------- 5: atlas ----------
const skyLayers: number[] = [];
for (const meta of textureMetas) {
	if (meta.name.startsWith("sky")) skyLayers.push(meta.layer);
}
const atlas = new Uint8Array(8 + textureMetas.length * LAYER_SIZE * LAYER_SIZE * 4);
{
	const dv = new DataView(atlas.buffer);
	dv.setUint32(0, textureMetas.length, true);
	dv.setUint32(4, LAYER_SIZE, true);
	for (const meta of textureMetas) {
		const mip = textureMip[meta.layer]!;
		const base = 8 + meta.layer * LAYER_SIZE * LAYER_SIZE * 4;
		const isSky = meta.name.startsWith("sky");
		for (let py = 0; py < LAYER_SIZE; py++) {
			const srcY = Math.min(mip.height - 1, Math.floor((py * mip.height) / LAYER_SIZE));
			for (let px = 0; px < LAYER_SIZE; px++) {
				const srcX = Math.min(mip.width - 1, Math.floor((px * mip.width) / LAYER_SIZE));
				const pi = mip.mip0[srcY * mip.width + srcX] ?? 0;
				let r = palette[pi * 3];
				let g = palette[pi * 3 + 1];
				let b = palette[pi * 3 + 2];
				if (isSky) {
					// Quake's sky texture is black with bright cloud shapes; compose it over a
					// blue sky gradient so the voxel sky slabs read as sky rather than a dark slab
					const v = py / (LAYER_SIZE - 1);
					const skyR = 96 + v * 70;
					const skyG = 142 + v * 62;
					const skyB = 222 + v * 20;
					const lum = (r + g + b) / 3 / 255;
					if (lum < 0.06) {
						r = skyR;
						g = skyG;
						b = skyB;
					} else {
						const cloud = Math.min(1, lum * 1.35);
						r = skyR + (244 - skyR) * cloud;
						g = skyG + (246 - skyG) * cloud;
						b = skyB + (252 - skyB) * cloud;
					}
				}
				const o = base + (py * LAYER_SIZE + px) * 4;
				atlas[o] = r;
				atlas[o + 1] = g;
				atlas[o + 2] = b;
				atlas[o + 3] = 255;
			}
		}
	}
}

// ---------- 6: entities / items ----------
const ITEM_MODELS: Record<string, string> = {
	weapon_supershotgun: "g_shot.mdl",
	weapon_nailgun: "g_nail.mdl",
	weapon_supernailgun: "g_nail2.mdl",
	weapon_grenadelauncher: "g_rock.mdl",
	weapon_rocketlauncher: "g_rock2.mdl",
	weapon_lightning: "g_light.mdl",
	item_armor1: "armor.mdl",
	item_armor2: "armor.mdl",
	item_armorInv: "armor.mdl",
	item_artifact_super_damage: "quaddama.mdl",
	item_artifact_invulnerability: "invulner.mdl",
	item_artifact_envirosuit: "suit.mdl",
	item_artifact_invisibility: "invisibl.mdl",
};

const rawEntities = parseEntities(bsp.entityText);
const entities: Q1Entity[] = [];
const items: Q1ItemEntity[] = [];
let spawn: [number, number, number] = [0, 0, 0];
let spawnYaw = 0;
for (const e of rawEntities) {
	const out: Record<string, unknown> = { classname: e.classname };
	let origin: [number, number, number] | null = null;
	if (e.origin) {
		const [qx, qy, qz] = e.origin.trim().split(/\s+/).map(Number);
		if ([qx, qy, qz].every(Number.isFinite)) {
			origin = q2e(qx, qy, qz);
			out.origin = origin;
		}
	}
	for (const [k, v] of Object.entries(e)) {
		if (k === "classname" || k === "origin") continue;
		if (k === "angle" || k === "spawnflags" || k === "light" || k === "health" || k === "wait" || k === "speed" || k === "dmg") {
			const n = Number(v);
			if (Number.isFinite(n)) {
				out[k] = n;
				if (k === "angle") out.angle = n;
				continue;
			}
		}
		out[k] = v;
	}
	entities.push(out as Q1Entity);

	if (e.classname === "info_player_start" && origin) {
		// player feet are 24 units below the entity origin (Quake bbox z: -24..32)
		spawn = [origin[0], origin[1] - 24 + 1, origin[2]];
		const ang = e.angle ? Number(e.angle) : 0;
		// Quake angle 0 faces +X (quake); convert yaw for our convention (yaw 0 looks -Z, +yaw turns left)
		// quake dir (cos a, sin a, 0) -> engine (cos a, 0, -sin a); look dir = (-sin(yaw), 0, -cos(yaw))
		// => sin(yaw) = -cos a, cos(yaw) = sin a => yaw = atan2(-cos a, sin a)
		spawnYaw = Math.atan2(-Math.cos((ang * Math.PI) / 180), Math.sin((ang * Math.PI) / 180));
	}
	if (origin) {
		const mdl = ITEM_MODELS[e.classname];
		if (mdl) items.push({ classname: e.classname, origin, mdl });
	}
}
log(`entities: ${entities.length}, item models: ${items.length}, spawn [${spawn.map((v) => v.toFixed(0)).join(", ")}] yaw=${spawnYaw.toFixed(2)}`);

// verify spawn is in open space
{
	const vx = Math.floor((spawn[0] - originX) / VOXEL_SIZE);
	const vy = Math.floor((spawn[1] - originY) / VOXEL_SIZE);
	const vz = Math.floor((spawn[2] - originZ) / VOXEL_SIZE);
	const solid = grid[vx + sx * (vz + sz * vy)];
	log(`spawn voxel [${vx},${vy},${vz}] material=${solid}`);
}

// ---------- 7: write outputs ----------
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(path.join(outDir, "mdl"), { recursive: true });
fs.mkdirSync(path.join(outDir, "sounds"), { recursive: true });

const rle = encodeRle(grid);
const bin = new Uint8Array(MAP_HEADER_BYTES + rle.length + lightData.length);
const view = new DataView(bin.buffer);
view.setUint32(0, MAP_MAGIC, true);
view.setUint32(4, sx, true);
view.setUint32(8, sy, true);
view.setUint32(12, sz, true);
view.setUint32(16, rle.length, true);
view.setUint32(20, lsx, true);
view.setUint32(24, lsy, true);
view.setUint32(28, lsz, true);
view.setUint32(32, LIGHT_CELL_VOXELS, true);
view.setUint32(36, MAP_HEADER_BYTES, true);
view.setUint32(40, MAP_HEADER_BYTES + rle.length, true);
bin.set(rle, MAP_HEADER_BYTES);
bin.set(lightData, MAP_HEADER_BYTES + rle.length);

const meta: Q1MapMeta = {
	name: mapName,
	voxelSize: VOXEL_SIZE,
	dims: [sx, sy, sz],
	origin: [originX, originY, originZ],
	spawn,
	spawnYaw,
	textures: textureMetas,
	lightDims: [lsx, lsy, lsz],
	lightCellVoxels: LIGHT_CELL_VOXELS,
	entities,
	items,
	skyLayers,
};
fs.writeFileSync(path.join(outDir, `${mapName}.json`), JSON.stringify(meta));
fs.writeFileSync(path.join(outDir, `${mapName}.bin`), bin);
fs.writeFileSync(path.join(outDir, "atlas.bin"), atlas);
fs.writeFileSync(path.join(outDir, "palette.lmp"), palette);
log(`wrote ${mapName}.json (${(JSON.stringify(meta).length / 1024).toFixed(0)}KB), ${mapName}.bin (${(bin.length / 1024 / 1024).toFixed(2)}MB, rle ${(rle.length / 1024 / 1024).toFixed(2)}MB), atlas.bin (${(atlas.length / 1024 / 1024).toFixed(2)}MB)`);

// ---------- 8: copy MDLs + sounds ----------
const VIEW_MODELS = ["v_axe.mdl", "v_shot.mdl", "v_shot2.mdl", "v_nail.mdl", "v_nail2.mdl", "v_rock.mdl", "v_rock2.mdl", "v_light.mdl"];
const PROJECTILE_MODELS = ["grenade.mdl", "missile.mdl"];
const mdls = new Set<string>([
	"progs/player.mdl",
	"progs/soldier.mdl",
	"progs/dog.mdl",
	...Object.values(ITEM_MODELS).map((m) => `progs/${m}`),
	...VIEW_MODELS.map((m) => `progs/${m}`),
	...PROJECTILE_MODELS.map((m) => `progs/${m}`),
]);
for (const mdl of mdls) {
	const buf = readPak(mdl);
	if (buf) {
		fs.writeFileSync(path.join(outDir, "mdl", path.basename(mdl)), buf);
	} else {
		console.warn(`[convert] missing ${mdl}`);
	}
}
log(`copied ${mdls.size} MDLs`);

const SOUNDS = [
	"weapons/shotgn2.wav", // super shotgun blast
	"weapons/guncock.wav", // shotgun fire
	"weapons/sgun1.wav", // shotgun pump / rocket launch
	"weapons/r_exp3.wav", // explosion
	"weapons/ric1.wav",
	"weapons/ric2.wav",
	"weapons/ric3.wav",
	"weapons/spike2.wav", // nailgun
	"weapons/tink1.wav", // nails hitting wall
	"weapons/grenade.wav", // grenade launcher
	"weapons/bounce.wav",
	"weapons/rocket1i.wav", // rocket launcher
	"weapons/lstart.wav", // lightning gun
	"weapons/lhit.wav",
	"weapons/ax1.wav",
	"weapons/pkup.wav", // weapon pickup
	"weapons/lock4.wav",
	"misc/h2ohit1.wav",
	"player/axhit1.wav",
	"player/axhit2.wav",
	"soldier/idle.wav",
	"soldier/sight1.wav",
	"soldier/pain1.wav",
	"soldier/pain2.wav",
	"soldier/sattck1.wav",
	"soldier/death1.wav",
	"dog/idle.wav",
	"dog/dsight.wav",
	"dog/dattack1.wav",
	"dog/dpain1.wav",
	"dog/ddeath.wav",
	"player/udeath.wav",
	"player/plyrjmp8.wav", // jump
	"player/land.wav",
	"player/land2.wav",
	"player/pain1.wav",
	"items/health1.wav",
	"items/r_item1.wav",
	"items/r_item2.wav",
	"items/armor1.wav",
	"doors/medtry1.wav",
	"doors/meduse1.wav",
	"doors/drclos4.wav",
	"doors/doormv1.wav",
	"ambience/hum1.wav",
	"ambience/drone6.wav",
	"ambience/wind2.wav",
	"misc/water1.wav",
];
let copiedSounds = 0;
for (const s of SOUNDS) {
	const buf = readPak(`sound/${s}`);
	if (buf) {
		fs.writeFileSync(path.join(outDir, "sounds", s.replace("/", "_").replace(".wav", "") + ".wav"), buf);
		copiedSounds++;
	}
}
log(`copied ${copiedSounds} sounds`);
log("done");
