import { VoxelWorld } from "../voxel/world";

/** Binary layout of a converted Quake map (.bin):
 *  u32 magic 'QXQ1' (LE: 0x31515851)
 *  u32 gridSx, u32 gridSy, u32 gridSz
 *  u32 rleByteLength
 *  u32 lightSx, u32 lightSy, u32 lightSz
 *  u32 lightCellVoxels
 *  u32 gridRleOffset, u32 lightOffset   (absolute offsets into the buffer)
 *  ... grid RLE bytes ... light rgb bytes ...
 */
export const MAP_MAGIC = 0x31515851;
export const MAP_HEADER_BYTES = 44;

export interface Q1TextureMeta {
	name: string;
	layer: number;
	/** native texture size in Quake units (1 texel = 1 unit) */
	w: number;
	h: number;
}

export interface Q1Entity {
	classname: string;
	origin?: [number, number, number]; // engine coords: (qx, qz, -qy)
	angle?: number;
	[key: string]: unknown;
}

export interface Q1ItemEntity {
	classname: string;
	origin: [number, number, number];
	mdl: string;
}

export interface Q1MapMeta {
	name: string;
	voxelSize: number;
	dims: [number, number, number];
	origin: [number, number, number]; // engine world coords of voxel (0,0,0) min corner
	spawn: [number, number, number]; // engine world coords, feet
	spawnYaw: number;
	textures: Q1TextureMeta[];
	lightDims: [number, number, number];
	lightCellVoxels: number;
	entities: Q1Entity[];
	items: Q1ItemEntity[];
	/** texture layers that are Quake sky faces (rendered bright, unlit) */
	skyLayers?: number[];
	svgSource?: string;
}

export interface Q1LightVolume {
	sx: number;
	sy: number;
	sz: number;
	cellVoxels: number;
	/** RGB bytes, layout x + sx*(z + sz*y) */
	data: Uint8Array;
}

export interface Q1MapBinary {
	meta: Q1MapMeta;
	world: VoxelWorld;
	light: Q1LightVolume;
}

function readU32(view: DataView, off: number): number {
	return view.getUint32(off, true);
}

export function decodeRle(src: Uint8Array, out: Uint8Array): void {
	let si = 0;
	let oi = 0;
	while (si < src.length && oi < out.length) {
		const value = src[si++];
		let count = 0;
		let shift = 0;
		while (true) {
			const b = src[si++];
			count |= (b & 0x7f) << shift;
			if ((b & 0x80) === 0) break;
			shift += 7;
			if (shift > 28) throw new Error("bad RLE length");
		}
		out.fill(value, oi, Math.min(out.length, oi + count));
		oi += count;
	}
	if (oi !== out.length) throw new Error(`RLE decoded ${oi} bytes, expected ${out.length}`);
}

export function encodeRle(src: Uint8Array): Uint8Array {
	// worst case: 1 byte value + up to 5 bytes varint per run, but runs >= 1 byte;
	// be safe and build with a chunked array
	const chunks: number[] = [];
	let i = 0;
	while (i < src.length) {
		const v = src[i];
		let run = 1;
		while (i + run < src.length && src[i + run] === v && run < 0x7fffffff) run++;
		chunks.push(v);
		let n = run;
		while (n >= 0x80) {
			chunks.push((n & 0x7f) | 0x80);
			n >>>= 7;
		}
		chunks.push(n);
		i += run;
	}
	return Uint8Array.from(chunks);
}

export function parseMapBinary(meta: Q1MapMeta, buf: ArrayBuffer | Uint8Array): Q1MapBinary {
	const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const magic = readU32(view, 0);
	if (magic !== MAP_MAGIC) throw new Error(`bad map magic 0x${magic.toString(16)}`);
	const gsx = readU32(view, 4);
	const gsy = readU32(view, 8);
	const gsz = readU32(view, 12);
	const rleLen = readU32(view, 16);
	const lsx = readU32(view, 20);
	const lsy = readU32(view, 24);
	const lsz = readU32(view, 28);
	const cellVoxels = readU32(view, 32);
	const rleOff = readU32(view, 36);
	const lightOff = readU32(view, 40);

	if (gsx !== meta.dims[0] || gsy !== meta.dims[1] || gsz !== meta.dims[2]) {
		throw new Error("map binary dims do not match meta");
	}

	const world = new VoxelWorld(gsx, gsy, gsz, meta.voxelSize, meta.origin[0], meta.origin[1], meta.origin[2]);
	decodeRle(bytes.subarray(rleOff, rleOff + rleLen), world.data);

	const lightLen = lsx * lsy * lsz * 3;
	const lightData = bytes.slice(lightOff, lightOff + lightLen);
	const light: Q1LightVolume = {
		sx: lsx,
		sy: lsy,
		sz: lsz,
		cellVoxels,
		data: lightData,
	};
	return { meta, world, light };
}

/** Parse atlas.bin: u32 numLayers, u32 layerSize, then numLayers * size * size * 4 RGBA bytes. */
export function parseAtlasBinary(buf: ArrayBuffer | Uint8Array): { size: number; layers: number; data: Uint8Array } {
	const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const layers = readU32(view, 0);
	const size = readU32(view, 4);
	const data = bytes.subarray(8, 8 + layers * size * size * 4);
	return { size, layers, data };
}

/** Trilinear sample of the coarse light volume at a world position (returns linear-ish 0..1 rgb). */
export function sampleLight(light: Q1LightVolume, world: VoxelWorld, wx: number, wy: number, wz: number, out: [number, number, number]): void {
	const span = light.cellVoxels * world.voxelSize;
	// light cell c is centred at origin + (c + 0.5) * span
	let fx = (wx - world.originX) / span - 0.5;
	let fy = (wy - world.originY) / span - 0.5;
	let fz = (wz - world.originZ) / span - 0.5;
	fx = Math.max(0, Math.min(light.sx - 1.001, fx));
	fy = Math.max(0, Math.min(light.sy - 1.001, fy));
	fz = Math.max(0, Math.min(light.sz - 1.001, fz));
	const x0 = Math.floor(fx);
	const y0 = Math.floor(fy);
	const z0 = Math.floor(fz);
	const tx = fx - x0;
	const ty = fy - y0;
	const tz = fz - z0;
	const d = light.data;
	let r = 0;
	let g = 0;
	let b = 0;
	const x1 = Math.min(light.sx - 1, x0 + 1);
	const y1 = Math.min(light.sy - 1, y0 + 1);
	const z1 = Math.min(light.sz - 1, z0 + 1);
	for (let dz = 0; dz < 2; dz++) {
		const wzF = dz === 0 ? 1 - tz : tz;
		const z = dz === 0 ? z0 : z1;
		for (let dy = 0; dy < 2; dy++) {
			const wyF = dy === 0 ? 1 - ty : ty;
			const y = dy === 0 ? y0 : y1;
			for (let dx = 0; dx < 2; dx++) {
				const wxF = dx === 0 ? 1 - tx : tx;
				const x = dx === 0 ? x0 : x1;
				const w = wxF * wyF * wzF;
				const idx = (x + light.sx * (z + light.sz * y)) * 3;
				r += d[idx] * w;
				g += d[idx + 1] * w;
				b += d[idx + 2] * w;
			}
		}
	}
	out[0] = r / 255;
	out[1] = g / 255;
	out[2] = b / 255;
}

export const Q1_CONTENT = {
	EMPTY: -1,
	SOLID: -2,
	WATER: -3,
	SLIME: -4,
	LAVA: -5,
	SKY: -6,
} as const;
