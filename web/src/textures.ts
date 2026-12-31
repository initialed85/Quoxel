import * as THREE from "three";

export const ATLAS_TILES = 4; // 4x4 tiles
export const TILE_PX = 128;

// Tile indices in the atlas
export const Tile = {
	Stone: 0,
	Floor: 1,
	Ceiling: 2,
	Metal: 3,
	Light: 4,
	StoneMoss: 5,
	MetalRust: 6,
	StoneDark: 7,
} as const;

function hash2(x: number, y: number, seed: number): number {
	let h = (x * 374761393 + y * 668265263 + seed * 2246822519) | 0;
	h = (h ^ (h >>> 13)) * 1274126177;
	h ^= h >>> 16;
	return (h >>> 0) / 4294967295;
}

function smooth(t: number): number {
	return t * t * (3 - 2 * t);
}

function valueNoise(x: number, y: number, seed: number): number {
	const xi = Math.floor(x);
	const yi = Math.floor(y);
	const xf = smooth(x - xi);
	const yf = smooth(y - yi);
	const a = hash2(xi, yi, seed);
	const b = hash2(xi + 1, yi, seed);
	const c = hash2(xi, yi + 1, seed);
	const d = hash2(xi + 1, yi + 1, seed);
	return a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf;
}

function fbm(x: number, y: number, seed: number, octaves = 4): number {
	let sum = 0;
	let amp = 0.5;
	let freq = 1;
	let norm = 0;
	for (let i = 0; i < octaves; i++) {
		sum += amp * valueNoise(x * freq, y * freq, seed + i * 17);
		norm += amp;
		amp *= 0.5;
		freq *= 2;
	}
	return sum / norm;
}

function clamp255(v: number): number {
	return v < 0 ? 0 : v > 255 ? 255 : v;
}

function setPixel(data: Uint8ClampedArray, size: number, ox: number, oy: number, x: number, y: number, r: number, g: number, b: number, a = 255): void {
	if (x < 0 || y < 0 || x >= TILE_PX || y >= TILE_PX) return;
	const i = ((oy + y) * size + (ox + x)) * 4;
	data[i] = clamp255(r);
	data[i + 1] = clamp255(g);
	data[i + 2] = clamp255(b);
	data[i + 3] = a;
}

// Chunky voxel-block edge treatment: a dark seam around every tile plus a lit
// top-left / shaded bottom-right bevel so each 4-unit voxel reads as a block.
function blockEdge(x: number, y: number): number {
	const ex = Math.min(x, TILE_PX - 1 - x);
	const ey = Math.min(y, TILE_PX - 1 - y);
	if (ex < 4 || ey < 4) return 0.34; // seam between voxels
	if (ey < 10 && y < TILE_PX / 2) return 1.14; // top highlight
	if (ey < 10 && y >= TILE_PX / 2) return 0.8; // bottom shadow
	if (ex < 10 && x < TILE_PX / 2) return 1.07;
	if (ex < 10 && x >= TILE_PX / 2) return 0.84;
	return 1.0;
}

type Painter = (x: number, y: number, u: number, v: number) => [number, number, number];

function paintTile(data: Uint8ClampedArray, size: number, tile: number, fn: Painter): void {
	const ox = (tile % ATLAS_TILES) * TILE_PX;
	const oy = Math.floor(tile / ATLAS_TILES) * TILE_PX;
	for (let y = 0; y < TILE_PX; y++) {
		for (let x = 0; x < TILE_PX; x++) {
			const [r, g, b] = fn(x, y, x / TILE_PX, y / TILE_PX);
			setPixel(data, size, ox, oy, x, y, r, g, b);
		}
	}
}

// Grey-brown Quake rune stone: a single chiselled block per voxel.
const stoneBricks: Painter = (x, y, u, v) => {
	const n = fbm(x * 0.06, y * 0.06, 11, 4);
	const n2 = fbm(x * 0.3, y * 0.3, 5, 2);
	// chipped/cracked diagonal fissures
	const crack = Math.abs(fbm(x * 0.045 + 13, y * 0.045, 23, 3) - 0.5) < 0.028 ? 0.6 : 1;
	// a recessed inner panel with corner notch, like a carved block
	const inset = x > 22 && x < 105 && y > 22 && y < 105 ? 0.93 : 1;
	const pit = hash2(x, y, 3) > 0.992 ? 0.7 : 1;
	let base = 118 + (n - 0.5) * 34 + (n2 - 0.5) * 16;
	base *= crack * inset * pit * blockEdge(x, y);
	return [base * 1.02, base * 0.98, base * 0.92];
};

// Damp mossy stone (rare accent blocks)
const stoneMoss: Painter = (x, y, u, v) => {
	const n = fbm(x * 0.06, y * 0.06, 41, 4);
	const moss = Math.max(0, fbm(x * 0.025, y * 0.025, 7, 3) - 0.44) * 2.4;
	const base = (96 + (n - 0.5) * 30) * blockEdge(x, y);
	return [base * 0.86 + moss * 22, base * 0.98 + moss * 52, base * 0.82];
};

// Blue-grey metal floor plate: rivets in the corners, inset panel, strong seams
const floorTile: Painter = (x, y, u, v) => {
	const n = fbm(x * 0.07, y * 0.07, 31, 3);
	const speck = hash2(x, y, 9) > 0.985 ? 20 : 0;
	let base = 104 + (n - 0.5) * 20 + speck;
	// inset square
	const insetLine = Math.abs(Math.max(Math.abs(x - 63.5), Math.abs(y - 63.5)) - 38) < 3 ? 0.7 : 1;
	base *= insetLine;
	// rivets near the corners
	const rx0 = x - 18;
	const ry0 = y - 18;
	const rx1 = x - 109;
	const ry1 = y - 109;
	const rivet =
		rx0 * rx0 + ry0 * ry0 < 26 || rx1 * rx1 + ry0 * ry0 < 26 || rx0 * rx0 + ry1 * ry1 < 26 || rx1 * rx1 + ry1 * ry1 < 26 ? 1.5 : 0;
	base *= rivet || 1;
	base *= blockEdge(x, y);
	return [base * 0.8, base * 0.87, base * 1.0];
};

// Dark rough rock ceiling
const ceilingTile: Painter = (x, y) => {
	const n = fbm(x * 0.055, y * 0.055, 61, 4);
	const stain = fbm(x * 0.02 + 7, y * 0.02, 3, 2);
	const base = (96 + n * 24 + (stain - 0.5) * 16) * blockEdge(x, y);
	return [base * 0.88, base * 0.94, base * 1.04];
};

// Rust-orange Quake tech panel
const metalTile: Painter = (x, y) => {
	const n = fbm(x * 0.08, y * 0.08, 71, 3);
	const scratch = hash2(Math.floor(x / 3), y, 13) > 0.95 ? 18 : 0;
	const rust = Math.max(0, fbm(x * 0.03 + 4, y * 0.03, 17, 3) - 0.5) * 2.2;
	let base = 104 + (n - 0.5) * 26 + scratch;
	// horizontal band + rivets
	const band = Math.abs(y - 64) < 5 ? 0.72 : 1;
	base *= band;
	const rx = (x % 64) - 32;
	const ry = (y % 64) - 32;
	void rx;
	void ry;
	const r0 = Math.hypot(x - 20, y - 20) < 7 ? 1.45 : 0;
	const r1 = Math.hypot(x - 108, y - 20) < 7 ? 1.45 : 0;
	const r2 = Math.hypot(x - 20, y - 108) < 7 ? 1.45 : 0;
	const r3 = Math.hypot(x - 108, y - 108) < 7 ? 1.45 : 0;
	base *= (r0 || r1 || r2 || r3) === 0 ? 1 : 1.45;
	base *= blockEdge(x, y);
	return [base * 0.98 + rust * 24, base * 0.86 + rust * 8, base * 0.72];
};

const metalRust: Painter = (x, y) => {
	const n = fbm(x * 0.07, y * 0.07, 91, 4);
	const rust = Math.max(0, fbm(x * 0.05, y * 0.05, 27, 3) - 0.35) * 2;
	let base = (86 + (n - 0.5) * 24) * blockEdge(x, y);
	return [base * 1.12 + rust * 38, base * 0.78 + rust * 10, base * 0.56];
};

// Emissive ceiling light panel: bright bars inside a dark frame
const lightTile: Painter = (x, y) => {
	const edge = Math.min(x, y, TILE_PX - 1 - x, TILE_PX - 1 - y);
	if (edge < 12) {
		const frame = (52 + fbm(x * 0.2, y * 0.2, 5, 2) * 20) * (edge < 3 ? 0.5 : 1);
		return [frame * 1.1, frame * 0.9, frame * 0.62];
	}
	const bar = y > 22 && y < 50 ? 1 : y > 76 && y < 104 ? 1 : 0;
	const n = fbm(x * 0.12, y * 0.12, 33, 2);
	const hot = bar ? 1 : 0.5;
	return [255 * hot + n * 3, 228 * hot + n * 3, 150 * hot + n * 8];
};

export function createAtlasCanvas(): HTMLCanvasElement {
	const size = ATLAS_TILES * TILE_PX;
	const canvas = document.createElement("canvas");
	canvas.width = size;
	canvas.height = size;
	const ctx = canvas.getContext("2d")!;
	const img = ctx.createImageData(size, size);
	const data = img.data;
	paintTile(data, size, Tile.Stone, stoneBricks);
	paintTile(data, size, Tile.StoneMoss, stoneMoss);
	paintTile(data, size, Tile.Floor, floorTile);
	paintTile(data, size, Tile.Ceiling, ceilingTile);
	paintTile(data, size, Tile.Metal, metalTile);
	paintTile(data, size, Tile.Light, lightTile);
	paintTile(data, size, Tile.MetalRust, metalRust);
	paintTile(data, size, Tile.StoneDark, stoneBricks);
	ctx.putImageData(img, 0, 0);
	return canvas;
}

export function createAtlasTexture(renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
	const canvas = createAtlasCanvas();
	const tex = new THREE.CanvasTexture(canvas);
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.magFilter = THREE.LinearFilter;
	tex.minFilter = THREE.LinearMipmapLinearFilter;
	tex.generateMipmaps = true;
	tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
	tex.needsUpdate = true;
	return tex;
}

export function createParticleTexture(): THREE.CanvasTexture {
	const size = 64;
	const canvas = document.createElement("canvas");
	canvas.width = size;
	canvas.height = size;
	const ctx = canvas.getContext("2d")!;
	const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
	g.addColorStop(0, "rgba(255,255,255,1)");
	g.addColorStop(0.2, "rgba(255,240,200,0.9)");
	g.addColorStop(0.5, "rgba(255,180,80,0.35)");
	g.addColorStop(1, "rgba(0,0,0,0)");
	ctx.fillStyle = g;
	ctx.fillRect(0, 0, size, size);
	const tex = new THREE.CanvasTexture(canvas);
	tex.colorSpace = THREE.SRGBColorSpace;
	return tex;
}

export function createMuzzleTexture(): THREE.CanvasTexture {
	const size = 128;
	const canvas = document.createElement("canvas");
	canvas.width = size;
	canvas.height = size;
	const ctx = canvas.getContext("2d")!;
	ctx.translate(size / 2, size / 2);
	const g = ctx.createRadialGradient(0, 0, 0, 0, 0, size / 2);
	g.addColorStop(0, "rgba(255,255,240,1)");
	g.addColorStop(0.25, "rgba(255,220,140,0.85)");
	g.addColorStop(0.6, "rgba(255,140,40,0.25)");
	g.addColorStop(1, "rgba(0,0,0,0)");
	ctx.fillStyle = g;
	ctx.beginPath();
	for (let i = 0; i < 12; i++) {
		const a = (i / 12) * Math.PI * 2;
		const r = i % 2 === 0 ? size * 0.48 : size * 0.22;
		const x = Math.cos(a) * r;
		const y = Math.sin(a) * r;
		if (i === 0) ctx.moveTo(x, y);
		else ctx.lineTo(x, y);
	}
	ctx.closePath();
	ctx.fill();
	// hot core
	ctx.fillStyle = "rgba(255,255,255,0.95)";
	ctx.beginPath();
	ctx.arc(0, 0, size * 0.12, 0, Math.PI * 2);
	ctx.fill();
	const tex = new THREE.CanvasTexture(canvas);
	tex.colorSpace = THREE.SRGBColorSpace;
	return tex;
}

/** Approximate base colours per voxel type (for debris tinting / dust). */
export const VOXEL_COLOURS: Record<number, [number, number, number]> = {
	1: [0.52, 0.46, 0.38], // Stone
	2: [0.3, 0.32, 0.36], // Floor
	3: [0.24, 0.21, 0.18], // Ceiling
	4: [0.6, 0.42, 0.26], // Metal
	5: [0.98, 0.86, 0.55], // Light
};
