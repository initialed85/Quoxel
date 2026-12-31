/** Quake 1 BSP (version 29) reader used by the offline voxelizer. */

export interface BspPlane {
	normal: [number, number, number];
	dist: number;
	type: number;
}

export interface BspNode {
	planenum: number;
	children: [number, number];
	mins: [number, number, number];
	maxs: [number, number, number];
	firstface: number;
	numfaces: number;
}

export interface BspLeaf {
	contents: number;
	visofs: number;
	mins: [number, number, number];
	maxs: [number, number, number];
	firstmarksurface: number;
	nummarksurfaces: number;
}

export interface BspTexInfo {
	vecs: [number, number, number, number, number, number, number, number]; // s[3],sOff,t[3],tOff
	miptex: number;
	flags: number;
}

export interface BspMipTex {
	name: string;
	width: number;
	height: number;
	mip0: Uint8Array; // width*height palette indices
}

export interface BspFace {
	planenum: number;
	side: number;
	firstedge: number;
	numedges: number;
	texinfo: number;
	styles: [number, number, number, number];
	lightofs: number;
	// derived (Quake coords)
	normal: [number, number, number];
	dist: number;
	texinfoData: BspTexInfo;
	texture: BspMipTex | null;
	textureName: string;
	verts: Float32Array; // polygon vertices, 3 per vertex
	textureMins: [number, number];
	extents: [number, number];
	lightWidth: number;
	lightHeight: number;
	hasLight: boolean;
	min: [number, number, number];
	max: [number, number, number];
}

export interface BspModel {
	mins: [number, number, number];
	maxs: [number, number, number];
	origin: [number, number, number];
	headnode: [number, number, number, number];
	visleafs: number;
	firstface: number;
	numfaces: number;
}

const LUMP = {
	ENTITIES: 0,
	PLANES: 1,
	TEXTURES: 2,
	VERTEXES: 3,
	VISIBILITY: 4,
	NODES: 5,
	TEXINFO: 6,
	FACES: 7,
	LIGHTING: 8,
	CLIPNODES: 9,
	LEAFS: 10,
	MARKSURFACES: 11,
	EDGES: 12,
	SURFEDGES: 13,
	MODELS: 14,
} as const;

export class Bsp {
	private view: DataView;
	private bytes: Uint8Array;
	readonly lumps: Array<[number, number]> = [];
	readonly planes: BspPlane[] = [];
	readonly nodes: BspNode[] = [];
	readonly leafs: BspLeaf[] = [];
	readonly texinfos: BspTexInfo[] = [];
	readonly vertexes: Float32Array;
	readonly edges: Uint16Array;
	readonly surfedges: Int32Array;
	readonly faces: BspFace[] = [];
	readonly models: BspModel[] = [];
	readonly lighting: Uint8Array;
	readonly miptex: Array<BspMipTex | null> = [];
	readonly entityText: string;
	readonly version: number;

	constructor(buf: ArrayBuffer | Uint8Array) {
		this.bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
		this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
		this.version = this.view.getInt32(0, true);
		if (this.version !== 29) throw new Error(`unsupported BSP version ${this.version}`);
		for (let i = 0; i < 15; i++) {
			this.lumps.push([this.view.getInt32(4 + i * 8, true), this.view.getInt32(8 + i * 8, true)]);
		}
		this.entityText = new TextDecoder().decode(this.bytes.subarray(this.lumps[LUMP.ENTITIES][0], this.lumps[LUMP.ENTITIES][0] + this.lumps[LUMP.ENTITIES][1]));

		const u8 = this.bytes;
		// planes
		{
			const [off, len] = this.lumps[LUMP.PLANES];
			for (let i = 0; i < len / 20; i++) {
				const o = off + i * 20;
				this.planes.push({
					normal: [this.view.getFloat32(o, true), this.view.getFloat32(o + 4, true), this.view.getFloat32(o + 8, true)],
					dist: this.view.getFloat32(o + 12, true),
					type: this.view.getInt32(o + 16, true),
				});
			}
		}
		// texinfo
		{
			const [off, len] = this.lumps[LUMP.TEXINFO];
			for (let i = 0; i < len / 40; i++) {
				const o = off + i * 40;
				const vecs: number[] = [];
				for (let k = 0; k < 8; k++) vecs.push(this.view.getFloat32(o + k * 4, true));
				this.texinfos.push({
					vecs: vecs as BspTexInfo["vecs"],
					miptex: this.view.getInt32(o + 32, true),
					flags: this.view.getInt32(o + 36, true),
				});
			}
		}
		// vertexes
		{
			const [off, len] = this.lumps[LUMP.VERTEXES];
			const n = len / 12;
			this.vertexes = new Float32Array(n * 3);
			for (let i = 0; i < n * 3; i++) this.vertexes[i] = this.view.getFloat32(off + i * 4, true);
		}
		// edges
		{
			const [off, len] = this.lumps[LUMP.EDGES];
			const n = len / 4;
			this.edges = new Uint16Array(n * 2);
			for (let i = 0; i < n * 2; i++) this.edges[i] = this.view.getUint16(off + i * 2, true);
		}
		// surfedges
		{
			const [off, len] = this.lumps[LUMP.SURFEDGES];
			const n = len / 4;
			this.surfedges = new Int32Array(n);
			for (let i = 0; i < n; i++) this.surfedges[i] = this.view.getInt32(off + i * 4, true);
		}
		// lighting
		{
			const [off, len] = this.lumps[LUMP.LIGHTING];
			this.lighting = u8.subarray(off, off + len);
		}
		// nodes
		{
			const [off, len] = this.lumps[LUMP.NODES];
			for (let i = 0; i < len / 24; i++) {
				const o = off + i * 24;
				this.nodes.push({
					planenum: this.view.getInt32(o, true),
					children: [this.view.getInt16(o + 4, true), this.view.getInt16(o + 6, true)],
					mins: [this.view.getInt16(o + 8, true), this.view.getInt16(o + 10, true), this.view.getInt16(o + 12, true)],
					maxs: [this.view.getInt16(o + 14, true), this.view.getInt16(o + 16, true), this.view.getInt16(o + 18, true)],
					firstface: this.view.getUint16(o + 20, true),
					numfaces: this.view.getUint16(o + 22, true),
				});
			}
		}
		// leafs
		{
			const [off, len] = this.lumps[LUMP.LEAFS];
			for (let i = 0; i < len / 28; i++) {
				const o = off + i * 28;
				this.leafs.push({
					contents: this.view.getInt32(o, true),
					visofs: this.view.getInt32(o + 4, true),
					mins: [this.view.getInt16(o + 8, true), this.view.getInt16(o + 10, true), this.view.getInt16(o + 12, true)],
					maxs: [this.view.getInt16(o + 14, true), this.view.getInt16(o + 16, true), this.view.getInt16(o + 18, true)],
					firstmarksurface: this.view.getUint16(o + 20, true),
					nummarksurfaces: this.view.getUint16(o + 22, true),
				});
			}
		}
		// textures (miptex)
		{
			const [toff, tlen] = this.lumps[LUMP.TEXTURES];
			const nummip = this.view.getInt32(toff, true);
			const end = toff + tlen;
			for (let i = 0; i < nummip; i++) {
				const mofsRel = this.view.getInt32(toff + 4 + i * 4, true);
				if (mofsRel < 0) {
					this.miptex.push(null);
					continue;
				}
				const mo = toff + mofsRel;
				if (mo + 40 > end) {
					this.miptex.push(null);
					continue;
				}
				let name = "";
				for (let k = 0; k < 16; k++) {
					const c = u8[mo + k];
					if (c === 0) break;
					name += String.fromCharCode(c);
				}
				const width = this.view.getUint32(mo + 16, true);
				const height = this.view.getUint32(mo + 20, true);
				const mip0Ofs = this.view.getUint32(mo + 24, true);
				const dataStart = mo + mip0Ofs;
				if (width === 0 || height === 0 || dataStart + width * height > end) {
					this.miptex.push({ name, width: 0, height: 0, mip0: new Uint8Array(0) });
					continue;
				}
				this.miptex.push({ name, width, height, mip0: u8.subarray(dataStart, dataStart + width * height) });
			}
		}
		// faces
		{
			const [off, len] = this.lumps[LUMP.FACES];
			for (let i = 0; i < len / 20; i++) {
				const o = off + i * 20;
				const planenum = this.view.getUint16(o, true);
				const side = this.view.getUint16(o + 2, true);
				const firstedge = this.view.getInt32(o + 4, true);
				const numedges = this.view.getInt16(o + 8, true);
				const texinfoIdx = this.view.getInt16(o + 10, true);
				const styles = [u8[o + 12], u8[o + 13], u8[o + 14], u8[o + 15]] as [number, number, number, number];
				const lightofs = this.view.getInt32(o + 16, true);

				const plane = this.planes[planenum];
				const sgn = side ? -1 : 1;
				const normal: [number, number, number] = [plane.normal[0] * sgn, plane.normal[1] * sgn, plane.normal[2] * sgn];
				const dist = plane.dist * sgn;
				const ti = this.texinfos[texinfoIdx] ?? { vecs: [1, 0, 0, 0, 0, 1, 0, 0] as BspTexInfo["vecs"], miptex: 0, flags: 0 };
				const tex = ti.miptex >= 0 ? this.miptex[ti.miptex] ?? null : null;
				const textureName = tex?.name ?? "";

				const verts = new Float32Array(numedges * 3);
				const min: [number, number, number] = [Infinity, Infinity, Infinity];
				const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
				let minS = Infinity;
				let minT = Infinity;
				let maxS = -Infinity;
				let maxT = -Infinity;
				for (let k = 0; k < numedges; k++) {
					const se = this.surfedges[firstedge + k];
					let vi: number;
					if (se >= 0) vi = this.edges[se * 2];
					else vi = this.edges[-se * 2 + 1];
					const x = this.vertexes[vi * 3];
					const y = this.vertexes[vi * 3 + 1];
					const z = this.vertexes[vi * 3 + 2];
					verts[k * 3] = x;
					verts[k * 3 + 1] = y;
					verts[k * 3 + 2] = z;
					min[0] = Math.min(min[0], x);
					min[1] = Math.min(min[1], y);
					min[2] = Math.min(min[2], z);
					max[0] = Math.max(max[0], x);
					max[1] = Math.max(max[1], y);
					max[2] = Math.max(max[2], z);
					const s = x * ti.vecs[0] + y * ti.vecs[1] + z * ti.vecs[2] + ti.vecs[3];
					const t = x * ti.vecs[4] + y * ti.vecs[5] + z * ti.vecs[6] + ti.vecs[7];
					minS = Math.min(minS, s);
					maxS = Math.max(maxS, s);
					minT = Math.min(minT, t);
					maxT = Math.max(maxT, t);
				}
				const textureMins: [number, number] = [Math.floor(minS / 16) * 16, Math.floor(minT / 16) * 16];
				const extents: [number, number] = [
					Math.ceil(maxS / 16) * 16 - textureMins[0],
					Math.ceil(maxT / 16) * 16 - textureMins[1],
				];
				const lightWidth = extents[0] / 16 + 1;
				const lightHeight = extents[1] / 16 + 1;
				const special = (ti.flags & 1) !== 0; // TEX_SPECIAL (sky/liquid)
				const hasLight = lightofs >= 0 && !special && lightofs + lightWidth * lightHeight * 3 <= this.lighting.length;

				this.faces.push({
					planenum,
					side,
					firstedge,
					numedges,
					texinfo: texinfoIdx,
					styles,
					lightofs,
					normal,
					dist,
					texinfoData: ti,
					texture: tex,
					textureName,
					verts,
					textureMins,
					extents,
					lightWidth,
					lightHeight,
					hasLight,
					min,
					max,
				});
			}
		}
		// models
		{
			const [off, len] = this.lumps[LUMP.MODELS];
			for (let i = 0; i < len / 64; i++) {
				const o = off + i * 64;
				const f = (k: number) => this.view.getFloat32(o + k * 4, true);
				const i32 = (k: number) => this.view.getInt32(o + k * 4, true);
				this.models.push({
					mins: [f(0), f(1), f(2)],
					maxs: [f(3), f(4), f(5)],
					origin: [f(6), f(7), f(8)],
					headnode: [i32(9), i32(10), i32(11), i32(12)],
					visleafs: i32(13),
					firstface: i32(14),
					numfaces: i32(15),
				});
			}
		}
	}

	/** Quake's SV_HullPointContents for the world model (hull 0: headnode[0]). */
	pointContents(px: number, py: number, pz: number): number {
		let node = this.models[0].headnode[0];
		let guard = 0;
		while (node >= 0) {
			const n = this.nodes[node];
			const p = this.planes[n.planenum];
			const d = p.normal[0] * px + p.normal[1] * py + p.normal[2] * pz - p.dist;
			node = d >= 0 ? n.children[0] : n.children[1];
			if (++guard > 1000) return -1;
		}
		return this.leafs[-node - 1].contents;
	}

	/** Sample a face's lightmap at a point in Quake coordinates. */
	sampleFaceLight(face: BspFace, px: number, py: number, pz: number): [number, number, number] | null {
		if (!face.hasLight) return null;
		const v = face.texinfoData.vecs;
		const s = px * v[0] + py * v[1] + pz * v[2] + v[3];
		const t = px * v[4] + py * v[5] + pz * v[6] + v[7];
		const ds = s - face.textureMins[0];
		const dt = t - face.textureMins[1];
		if (ds < -0.5 || dt < -0.5 || ds > face.extents[0] + 0.5 || dt > face.extents[1] + 0.5) return null;
		let lx = Math.floor(ds / 16);
		let ly = Math.floor(dt / 16);
		lx = Math.max(0, Math.min(face.lightWidth - 1, lx));
		ly = Math.max(0, Math.min(face.lightHeight - 1, ly));
		const idx = face.lightofs + (ly * face.lightWidth + lx) * 3;
		if (idx < 0 || idx + 2 >= this.lighting.length) return null;
		return [this.lighting[idx], this.lighting[idx + 1], this.lighting[idx + 2]];
	}

	/** Point inside face polygon test using texinfo (s,t) projection. */
	pointInFace(face: BspFace, px: number, py: number, pz: number, tolerance = 0): boolean {
		const v = face.texinfoData.vecs;
		const ps = px * v[0] + py * v[1] + pz * v[2] + v[3];
		const pt = px * v[4] + py * v[5] + pz * v[6] + v[7];
		let sign = 0;
		const n = face.verts.length / 3;
		for (let i = 0; i < n; i++) {
			const j = (i + 1) % n;
			const ax = face.verts[i * 3];
			const ay = face.verts[i * 3 + 1];
			const az = face.verts[i * 3 + 2];
			const bx = face.verts[j * 3];
			const by = face.verts[j * 3 + 1];
			const bz = face.verts[j * 3 + 2];
			const as = ax * v[0] + ay * v[1] + az * v[2] + v[3];
			const at = ax * v[4] + ay * v[5] + az * v[6] + v[7];
			const bs = bx * v[0] + by * v[1] + bz * v[2] + v[3];
			const bt = bx * v[4] + by * v[5] + bz * v[6] + v[7];
			const es = bs - as;
			const et = bt - at;
			const elen = Math.hypot(es, et) || 1;
			// signed distance to edge
			const cross = (es * (pt - at) - et * (ps - as)) / elen;
			if (cross > tolerance) {
				if (sign < 0) return false;
				sign = 1;
			} else if (cross < -tolerance) {
				if (sign > 0) return false;
				sign = -1;
			}
		}
		return true;
	}
}

export interface ParsedEntity {
	classname: string;
	[key: string]: string;
}

export function parseEntities(text: string): ParsedEntity[] {
	const out: ParsedEntity[] = [];
	let cur: Record<string, string> | null = null;
	for (const rawLine of text.split("\n")) {
		const line = rawLine.trim();
		if (line === "{") {
			cur = {};
		} else if (line === "}") {
			if (cur && cur.classname) out.push(cur as ParsedEntity);
			cur = null;
		} else if (cur && line.startsWith('"')) {
			const parts = line.split('"');
			if (parts.length >= 4) cur[parts[1]] = parts[3];
		}
	}
	return out;
}
