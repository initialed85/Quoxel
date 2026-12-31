import * as THREE from "three";

/**
 * Quake 1 .mdl (IDPO v6) loader: 8-bit paletted skins, per-frame vertex
 * snapshots (fixed-point * scale + scale_origin), Quake coords converted to
 * engine coords (x, y-up, z) = (qx, qz, -qy).
 */
export interface MdlFrame {
	name: string;
	/** vertex positions in engine coords + units, 3 floats each */
	verts: Float32Array;
}

export interface MdlTriangle {
	facesfront: number;
	verts: [number, number, number];
	uvs: [[number, number], [number, number], [number, number]]; // normalized 0..1
}

export interface Mdl {
	frames: MdlFrame[];
	frameIndexByName: Map<string, number>;
	tris: MdlTriangle[];
	skinTex: THREE.DataTexture;
	frameGeometry(frame: number): THREE.BufferGeometry;
}

function readPaletteTexture(indices: Uint8Array, width: number, height: number, palette: Uint8Array): THREE.DataTexture {
	const rgba = new Uint8Array(width * height * 4);
	for (let i = 0; i < width * height; i++) {
		const p = indices[i] * 3;
		const r = palette[p];
		const g = palette[p + 1];
		const b = palette[p + 2];
		rgba[i * 4] = r;
		rgba[i * 4 + 1] = g;
		rgba[i * 4 + 2] = b;
		// Quake palette key colour (pure blue, #0000ff) is the skin background /
		// transparent key — keep it out of the render instead of drawing blue slivers
		rgba[i * 4 + 3] = r === 0 && g === 0 && b === 255 ? 0 : 255;
	}
	const tex = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat);
	tex.colorSpace = THREE.SRGBColorSpace;
	// Nearest sampling + no mipmaps: mipmapping/bilinear would blend the palette key
	// colour (#0000ff) into silhouette edges and draw a blue fringe. Also authentic.
	tex.magFilter = THREE.NearestFilter;
	tex.minFilter = THREE.NearestFilter;
	tex.generateMipmaps = false;
	tex.needsUpdate = true;
	return tex;
}

const geometryCache = new WeakMap<Mdl, Map<number, THREE.BufferGeometry>>();

export function parseMdl(buf: ArrayBuffer | Uint8Array, palette: Uint8Array): Mdl {
	const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const ident = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
	if (ident !== "IDPO") throw new Error(`not a Quake mdl: ${ident}`);
	const version = view.getInt32(4, true);
	if (version !== 6) throw new Error(`unsupported mdl version ${version}`);

	let off = 8;
	const scale = [view.getFloat32(off, true), view.getFloat32(off + 4, true), view.getFloat32(off + 8, true)];
	off += 12;
	const scaleOrigin = [view.getFloat32(off, true), view.getFloat32(off + 4, true), view.getFloat32(off + 8, true)];
	off += 12;
	off += 4; // boundingradius
	off += 12; // eyeposition
	const numskins = view.getInt32(off, true);
	const skinWidth = view.getInt32(off + 4, true);
	const skinHeight = view.getInt32(off + 8, true);
	const numverts = view.getInt32(off + 12, true);
	const numtris = view.getInt32(off + 16, true);
	const numframes = view.getInt32(off + 20, true);
	off += 24;
	off += 4; // synctype
	off += 4; // flags
	off += 4; // size

	// skins: use the first picture of the first skin
	let skinIndices: Uint8Array | null = null;
	for (let s = 0; s < numskins; s++) {
		const group = view.getInt32(off, true);
		off += 4;
		if (group === 0) {
			const data = bytes.subarray(off, off + skinWidth * skinHeight);
			off += skinWidth * skinHeight;
			if (!skinIndices) skinIndices = data;
		} else {
			const count = view.getInt32(off, true);
			off += 4;
			for (let i = 0; i < count; i++) {
				off += 4; // interval time
				const data = bytes.subarray(off, off + skinWidth * skinHeight);
				off += skinWidth * skinHeight;
				if (!skinIndices) skinIndices = data;
			}
		}
	}
	if (!skinIndices) throw new Error("mdl has no skin");

	// stverts
	const stverts: Array<[number, number]> = new Array(numverts);
	for (let i = 0; i < numverts; i++) {
		const s = view.getInt32(off + 4, true);
		const t = view.getInt32(off + 8, true);
		off += 12;
		stverts[i] = [s, t];
	}

	// triangles
	const tris: MdlTriangle[] = new Array(numtris);
	for (let i = 0; i < numtris; i++) {
		const facesfront = view.getInt32(off, true);
		const v0 = view.getInt32(off + 4, true);
		const v1 = view.getInt32(off + 8, true);
		const v2 = view.getInt32(off + 12, true);
		off += 16;
		const uv = (vi: number, triFront: number): [number, number] => {
			let [s, t] = stverts[vi];
			// Quake's seam handling: on-seam vertices on back-facing tris wrap
			const onseam = s >= skinWidth;
			if (onseam && !triFront) s -= skinWidth;
			void onseam;
			return [(s + 0.5) / skinWidth, (t + 0.5) / skinHeight];
		};
		tris[i] = {
			facesfront,
			verts: [v0, v1, v2],
			uvs: [uv(v0, facesfront), uv(v1, facesfront), uv(v2, facesfront)],
		};
	}

	// frames
	const frames: MdlFrame[] = [];
	const frameIndexByName = new Map<string, number>();
	const readFrame = () => {
		const name = String.fromCharCode(...bytes.subarray(off + 8, off + 24)).split("\0")[0];
		off += 24;
		const verts = new Float32Array(numverts * 3);
		for (let i = 0; i < numverts; i++) {
			const vx = bytes[off];
			const vy = bytes[off + 1];
			const vz = bytes[off + 2];
			off += 4;
			// mdl coords: x forward, y left, z up -> engine (x, z, -y)
			verts[i * 3] = vx * scale[0] + scaleOrigin[0];
			verts[i * 3 + 1] = vz * scale[2] + scaleOrigin[2];
			verts[i * 3 + 2] = -(vy * scale[1] + scaleOrigin[1]);
		}
		frameIndexByName.set(name, frames.length);
		frames.push({ name, verts });
	};
	for (let f = 0; f < numframes; f++) {
		const type = view.getInt32(off, true);
		off += 4;
		if (type === 0) {
			readFrame();
		} else {
			const count = view.getInt32(off, true);
			off += 4;
			for (let i = 0; i < count; i++) {
				off += 4; // time
				readFrame();
			}
		}
	}

	const skinTex = readPaletteTexture(skinIndices, skinWidth, skinHeight, palette);
	const cache = new Map<number, THREE.BufferGeometry>();
	// registry keyed by a token object; we just attach the cache to the returned mdl below
	const mdl: Mdl = {
		frames,
		frameIndexByName,
		tris,
		skinTex,
		frameGeometry(frame: number): THREE.BufferGeometry {
			return geometryFor(mdl, frame);
		},
	};
	geometryCache.set(mdl, cache);
	return mdl;
}

function geometryFor(mdl: Mdl, frame: number): THREE.BufferGeometry {
	const cache = geometryCache.get(mdl)!;
	const cached = cache.get(frame);
	if (cached) return cached;
	const f = mdl.frames[Math.min(mdl.frames.length - 1, Math.max(0, frame))];
	const positions = new Float32Array(mdl.tris.length * 9);
	const uvs = new Float32Array(mdl.tris.length * 6);
	let pi = 0;
	let ui = 0;
	for (const tri of mdl.tris) {
		// Quake MDL triangles are wound clockwise; swap the 2nd/3rd vertex to get
		// three.js' counter-clockwise front faces (otherwise you see through to the
		// inner/background side of the skin, e.g. the blue shotgun view model).
		const order = [0, 2, 1];
		for (const k of order) {
			const vi = tri.verts[k];
			positions[pi++] = f.verts[vi * 3];
			positions[pi++] = f.verts[vi * 3 + 1];
			positions[pi++] = f.verts[vi * 3 + 2];
			uvs[ui++] = tri.uvs[k][0];
			uvs[ui++] = tri.uvs[k][1];
		}
	}
	const geo = new THREE.BufferGeometry();
	geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
	geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
	geo.computeVertexNormals();
	// bake a soft directional shade into vertex colours (unlit material)
	const normals = geo.getAttribute("normal");
	const colors = new Float32Array(positions.length);
	const lx = 0.35;
	const ly = 0.82;
	const lz = 0.45;
	for (let i = 0; i < normals.count; i++) {
		const d = normals.getX(i) * lx + normals.getY(i) * ly + normals.getZ(i) * lz;
		const shade = Math.max(0.35, Math.min(1.25, 0.62 + d * 0.55));
		colors[i * 3] = shade;
		colors[i * 3 + 1] = shade;
		colors[i * 3 + 2] = shade;
	}
	geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
	geo.computeBoundingSphere();
	cache.set(frame, geo);
	return geo;
}

export interface MdlInstance {
	mesh: THREE.Mesh;
	mdl: Mdl;
	setFrame(frame: number): void;
}

/** Create a lit-by-vertex-shade, tinted MDL mesh (tint = sampled map light). */
export function createMdlInstance(mdl: Mdl, frame: number, tint: [number, number, number]): MdlInstance {
	const mat = new THREE.MeshBasicMaterial({
		map: mdl.skinTex,
		vertexColors: true,
		color: new THREE.Color(tint[0], tint[1], tint[2]),
		fog: true,
		alphaTest: 0.5,
	});
	const mesh = new THREE.Mesh(mdl.frameGeometry(frame), mat);
	const inst: MdlInstance = {
		mesh,
		mdl,
		setFrame(f: number) {
			mesh.geometry = mdl.frameGeometry(f);
		},
	};
	return inst;
}
