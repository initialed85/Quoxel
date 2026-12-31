import * as THREE from "three";
import { CHUNK_SIZE, CHUNKS_X, CHUNKS_Y, CHUNKS_Z } from "../../shared/constants";
import type { RemovedVoxel } from "../../shared/voxel/carve";
import { chunkIndex, type VoxelWorld } from "../../shared/voxel/world";
import { meshChunk, type GeometryData } from "./mesher";

function toGeometry(data: GeometryData): THREE.BufferGeometry {
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.Float32BufferAttribute(data.positions, 3));
	g.setAttribute("normal", new THREE.Float32BufferAttribute(data.normals, 3));
	g.setAttribute("uv", new THREE.Float32BufferAttribute(data.uvs, 2));
	g.setAttribute("color", new THREE.Float32BufferAttribute(data.colors, 3));
	g.setIndex(data.indices);
	g.computeBoundingSphere();
	return g;
}

/** Owns the per-chunk meshes for the voxel world and rebuilds them on edits. */
export class WorldView {
	readonly group = new THREE.Group();
	private solidMeshes: Array<THREE.Mesh | null>;
	private lightMeshes: Array<THREE.Mesh | null>;
	private totalChunkRebuilds = 0;

	constructor(
		private world: VoxelWorld,
		private solidMaterial: THREE.Material,
		private lightMaterial: THREE.Material,
	) {
		const count = CHUNKS_X * CHUNKS_Y * CHUNKS_Z;
		this.solidMeshes = new Array(count).fill(null);
		this.lightMeshes = new Array(count).fill(null);
		for (let cy = 0; cy < CHUNKS_Y; cy++) {
			for (let cz = 0; cz < CHUNKS_Z; cz++) {
				for (let cx = 0; cx < CHUNKS_X; cx++) {
					this.rebuildChunk(cx, cy, cz);
				}
			}
		}
	}

	get rebuildCount(): number {
		return this.totalChunkRebuilds;
	}

	rebuildChunk(cx: number, cy: number, cz: number): void {
		if (cx < 0 || cy < 0 || cz < 0 || cx >= CHUNKS_X || cy >= CHUNKS_Y || cz >= CHUNKS_Z) return;
		const ci = chunkIndex(cx, cy, cz, CHUNKS_X, CHUNKS_Z);
		this.totalChunkRebuilds++;

		const oldSolid = this.solidMeshes[ci];
		if (oldSolid) {
			this.group.remove(oldSolid);
			oldSolid.geometry.dispose();
			this.solidMeshes[ci] = null;
		}
		const oldLight = this.lightMeshes[ci];
		if (oldLight) {
			this.group.remove(oldLight);
			oldLight.geometry.dispose();
			this.lightMeshes[ci] = null;
		}

		const data = meshChunk(this.world, cx, cy, cz);
		if (data.solid) {
			const mesh = new THREE.Mesh(toGeometry(data.solid), this.solidMaterial);
			mesh.castShadow = true;
			mesh.receiveShadow = true;
			mesh.matrixAutoUpdate = false;
			mesh.frustumCulled = true;
			this.group.add(mesh);
			this.solidMeshes[ci] = mesh;
		}
		if (data.light) {
			const mesh = new THREE.Mesh(toGeometry(data.light), this.lightMaterial);
			mesh.castShadow = false;
			mesh.receiveShadow = false;
			mesh.matrixAutoUpdate = false;
			this.group.add(mesh);
			this.lightMeshes[ci] = mesh;
		}
	}

	/** Rebuild every chunk whose geometry could be affected by these removals. */
	rebuildForEdits(edits: Array<{ x: number; y: number; z: number }>): number {
		const dirty = new Set<number>();
		const add = (x: number, y: number, z: number) => {
			const cx = Math.floor(x / CHUNK_SIZE);
			const cy = Math.floor(y / CHUNK_SIZE);
			const cz = Math.floor(z / CHUNK_SIZE);
			if (cx < 0 || cy < 0 || cz < 0 || cx >= CHUNKS_X || cy >= CHUNKS_Y || cz >= CHUNKS_Z) return;
			dirty.add(chunkIndex(cx, cy, cz, CHUNKS_X, CHUNKS_Z));
		};
		for (const e of edits) {
			add(e.x, e.y, e.z);
			// a removed voxel on a chunk border exposes the neighbour's face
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
		for (const ci of dirty) {
			const cx = ci % CHUNKS_X;
			const cz = Math.floor(ci / CHUNKS_X) % CHUNKS_Z;
			const cy = Math.floor(ci / (CHUNKS_X * CHUNKS_Z));
			this.rebuildChunk(cx, cy, cz);
		}
		return dirty.size;
	}

	applyAndRebuild(edits: RemovedVoxel[]): number {
		for (const e of edits) this.world.set(e.x, e.y, e.z, 0);
		return this.rebuildForEdits(edits);
	}

	dispose(): void {
		for (const m of [...this.solidMeshes, ...this.lightMeshes]) {
			if (m) {
				this.group.remove(m);
				m.geometry.dispose();
			}
		}
	}
}
