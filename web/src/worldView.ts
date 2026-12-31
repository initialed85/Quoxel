import * as THREE from "three";
import { CHUNK_SIZE } from "../../shared/constants";
import type { RemovedVoxel } from "../../shared/voxel/carve";
import { chunkIndex, type VoxelWorld } from "../../shared/voxel/world";
import type { GeometryData } from "./mesher";

export interface ChunkMeshResult {
	solid: GeometryData | null;
	light?: GeometryData | null;
}

export type MeshFn = (world: VoxelWorld, cx: number, cy: number, cz: number) => ChunkMeshResult;

function toGeometry(data: GeometryData & { layers?: number[] }): THREE.BufferGeometry {
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.Float32BufferAttribute(data.positions, 3));
	if (data.normals.length > 0) g.setAttribute("normal", new THREE.Float32BufferAttribute(data.normals, 3));
	g.setAttribute("uv", new THREE.Float32BufferAttribute(data.uvs, 2));
	g.setAttribute("color", new THREE.Float32BufferAttribute(data.colors, 3));
	if (data.layers) g.setAttribute("layer", new THREE.Float32BufferAttribute(data.layers, 1));
	g.setIndex(data.indices);
	g.computeBoundingSphere();
	return g;
}

interface ChunkEntry {
	solid: THREE.Mesh | null;
	light: THREE.Mesh | null;
}

/**
 * Owns the per-chunk meshes for a voxel world. Supports either building every
 * chunk up front (small arena) or lazy loading around a moving focus point
 * (big Quake maps), evicting distant chunks and rebuilding touched ones.
 */
export class WorldView {
	readonly group = new THREE.Group();
	private chunksX: number;
	private chunksY: number;
	private chunksZ: number;
	private loaded = new Map<number, ChunkEntry>();
	private lazyRadius: number | null = null;
	private focusCx = Number.NaN;
	private focusCy = Number.NaN;
	private focusCz = Number.NaN;
	private totalChunkRebuilds = 0;

	constructor(
		private world: VoxelWorld,
		private materialFor: (kind: "solid" | "light") => THREE.Material,
		private meshFn: MeshFn,
		opts?: { lazyRadiusChunks?: number },
	) {
		this.chunksX = Math.ceil(world.sx / CHUNK_SIZE);
		this.chunksY = Math.ceil(world.sy / CHUNK_SIZE);
		this.chunksZ = Math.ceil(world.sz / CHUNK_SIZE);

		if (opts?.lazyRadiusChunks === undefined) {
			for (let cy = 0; cy < this.chunksY; cy++) {
				for (let cz = 0; cz < this.chunksZ; cz++) {
					for (let cx = 0; cx < this.chunksX; cx++) {
						this.rebuildChunk(cx, cy, cz);
					}
				}
			}
		} else {
			this.lazyRadius = opts.lazyRadiusChunks;
		}
	}

	get rebuildCount(): number {
		return this.totalChunkRebuilds;
	}

	get loadedChunkCount(): number {
		return this.loaded.size;
	}

	/** Lazy mode: keep chunks within radius of this world position meshed. */
	setFocus(wx: number, wy: number, wz: number): void {
		if (this.lazyRadius === null) return;
		const cx = Math.floor(worldToVoxel(this.world, wx, 0) / CHUNK_SIZE);
		const cy = Math.floor(worldToVoxel(this.world, wy, 1) / CHUNK_SIZE);
		const cz = Math.floor(worldToVoxel(this.world, wz, 2) / CHUNK_SIZE);
		if (cx === this.focusCx && cy === this.focusCy && cz === this.focusCz) return;
		this.focusCx = cx;
		this.focusCy = cy;
		this.focusCz = cz;
		const R = this.lazyRadius;

		for (let y = Math.max(0, cy - R); y <= Math.min(this.chunksY - 1, cy + R); y++) {
			for (let z = Math.max(0, cz - R); z <= Math.min(this.chunksZ - 1, cz + R); z++) {
				for (let x = Math.max(0, cx - R); x <= Math.min(this.chunksX - 1, cx + R); x++) {
					const ci = chunkIndex(x, y, z, this.chunksX, this.chunksZ);
					if (!this.loaded.has(ci)) this.rebuildChunk(x, y, z);
				}
			}
		}
		// evict chunks beyond radius + 1 for hysteresis
		const evictR = R + 1;
		for (const ci of [...this.loaded.keys()]) {
			const x = ci % this.chunksX;
			const z = Math.floor(ci / this.chunksX) % this.chunksZ;
			const y = Math.floor(ci / (this.chunksX * this.chunksZ));
			const d = Math.max(Math.abs(x - cx), Math.abs(y - cy), Math.abs(z - cz));
			if (d > evictR) this.dropChunk(ci);
		}
	}

	private dropChunk(ci: number): void {
		const entry = this.loaded.get(ci);
		if (!entry) return;
		for (const mesh of [entry.solid, entry.light]) {
			if (mesh) {
				this.group.remove(mesh);
				mesh.geometry.dispose();
			}
		}
		this.loaded.delete(ci);
	}

	rebuildChunk(cx: number, cy: number, cz: number): void {
		if (cx < 0 || cy < 0 || cz < 0 || cx >= this.chunksX || cy >= this.chunksY || cz >= this.chunksZ) return;
		const ci = chunkIndex(cx, cy, cz, this.chunksX, this.chunksZ);
		if (this.lazyRadius !== null && !this.loaded.has(ci)) {
			// make sure buildChunk via rebuild puts it in `loaded`
		}
		this.dropChunk(ci);
		this.totalChunkRebuilds++;

		const data = this.meshFn(this.world, cx, cy, cz);
		const entry: ChunkEntry = { solid: null, light: null };

		if (data.solid) {
			const mesh = new THREE.Mesh(toGeometry(data.solid as GeometryData & { layers?: number[] }), this.materialFor("solid"));
			mesh.castShadow = false;
			mesh.receiveShadow = false;
			mesh.matrixAutoUpdate = false;
			mesh.frustumCulled = true;
			this.group.add(mesh);
			entry.solid = mesh;
		}
		if (data.light) {
			const mesh = new THREE.Mesh(toGeometry(data.light as GeometryData & { layers?: number[] }), this.materialFor("light"));
			mesh.castShadow = false;
			mesh.receiveShadow = false;
			mesh.matrixAutoUpdate = false;
			mesh.frustumCulled = true;
			this.group.add(mesh);
			entry.light = mesh;
		}
		this.loaded.set(ci, entry);
	}

	/** Rebuild loaded chunks whose geometry could be affected by these removals. */
	rebuildForEdits(edits: Array<{ x: number; y: number; z: number }>): number {
		const dirty = new Set<number>();
		const add = (x: number, y: number, z: number) => {
			const cx = Math.floor(x / CHUNK_SIZE);
			const cy = Math.floor(y / CHUNK_SIZE);
			const cz = Math.floor(z / CHUNK_SIZE);
			if (cx < 0 || cy < 0 || cz < 0 || cx >= this.chunksX || cy >= this.chunksY || cz >= this.chunksZ) return;
			dirty.add(chunkIndex(cx, cy, cz, this.chunksX, this.chunksZ));
		};
		for (const e of edits) {
			add(e.x, e.y, e.z);
			const lx = e.x % CHUNK_SIZE;
			const ly = e.y % CHUNK_SIZE;
			const lz = e.z % CHUNK_SIZE;
			if (lx === 0) add(e.x - 1, e.y, e.z);
			if (lx === CHUNK_SIZE - 1) add(e.x + 1, e.y, e.z);
			if (ly === 0) add(e.x, e.y - 1, e.z);
			if (ly === CHUNK_SIZE - 1) add(e.x, e.y + 1, e.z);
			if (lz === 0) add(e.x, e.y, e.z - 1);
			if (lz === CHUNK_SIZE - 1) add(e.x, e.y, e.z + 1);
		}
		let rebuilt = 0;
		for (const ci of dirty) {
			if (!this.loaded.has(ci)) continue; // unloaded chunk will be meshed correctly when loaded
			const cx = ci % this.chunksX;
			const cz = Math.floor(ci / this.chunksX) % this.chunksZ;
			const cy = Math.floor(ci / (this.chunksX * this.chunksZ));
			this.rebuildChunk(cx, cy, cz);
			rebuilt++;
		}
		return rebuilt;
	}

	applyAndRebuild(edits: RemovedVoxel[]): number {
		for (const e of edits) this.world.set(e.x, e.y, e.z, 0);
		return this.rebuildForEdits(edits);
	}

	dispose(): void {
		for (const ci of [...this.loaded.keys()]) this.dropChunk(ci);
	}
}

function worldToVoxel(world: VoxelWorld, v: number, axis: 0 | 1 | 2): number {
	const o = axis === 0 ? world.originX : axis === 1 ? world.originY : world.originZ;
	return (v - o) / world.voxelSize;
}
