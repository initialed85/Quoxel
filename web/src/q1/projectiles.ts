import * as THREE from "three";
import { WEAPONS } from "../../../shared/weapons";
import { raycastVoxel } from "../../../shared/voxel/raycast";
import type { VoxelWorld } from "../../../shared/voxel/world";
import { parseMdl, type Mdl } from "./mdl";

interface ProjectileEntry {
	id: string;
	weapon: number;
	mesh: THREE.Object3D;
	x: number;
	y: number;
	z: number;
	vx: number;
	vy: number;
	vz: number;
	gravity: number;
	life: number;
	stuck: boolean;
	spin: boolean;
}

/**
 * Client-side visuals for server-simulated projectiles (nails, grenades,
 * rockets). Position/velocity come from the same shared weapon defs the server
 * uses; impacts are removed when the server's authoritative edit arrives.
 */
export class ProjectileView {
	readonly group = new THREE.Group();
	private entries = new Map<string, ProjectileEntry>();
	private mdls = new Map<string, Mdl>();
	private tmpVec = new THREE.Vector3();
	private tmpQuat = new THREE.Quaternion();
	private zAxis = new THREE.Vector3(0, 0, 1);

	static async load(scene: THREE.Scene, readBytes: (path: string) => Promise<Uint8Array>): Promise<ProjectileView> {
		const out = new ProjectileView();
		scene.add(out.group);
		try {
			const palette = (await readBytes("palette.lmp")).subarray(0, 768);
			for (const name of ["grenade.mdl", "missile.mdl"]) {
				try {
					out.mdls.set(name, parseMdl(await readBytes(`mdl/${name}`), palette));
				} catch {
					// optional model; procedural fallback will be used
				}
			}
		} catch {
			// no q1 assets: procedural only
		}
		return out;
	}

	spawn(id: string, weapon: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): void {
		this.remove(id);
		const def = WEAPONS[weapon];
		const pdef = def?.projectile;
		if (!def || !pdef) return;

		let mesh: THREE.Object3D;
		let spin = false;
		if (pdef.mdl && this.mdls.has(pdef.mdl)) {
			const mdl = this.mdls.get(pdef.mdl)!;
			const material = new THREE.MeshBasicMaterial({ map: mdl.skinTex, vertexColors: true, color: new THREE.Color(1.1, 1.0, 0.92), fog: true, alphaTest: 0.5 });
			mesh = new THREE.Mesh(mdl.frameGeometry(0), material);
			spin = true;
		} else if (pdef.explosion) {
			const mat = new THREE.MeshBasicMaterial({ color: 0x2d3036 });
			mesh = new THREE.Mesh(new THREE.SphereGeometry(2.6, 8, 6), mat);
		} else {
			// nail: small elongated glowing spike
			const mat = new THREE.MeshBasicMaterial({ color: 0xffd98a });
			const m = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, 7), mat);
			mesh = m;
		}
		mesh.position.set(ox, oy, oz);
		this.group.add(mesh);

		this.entries.set(id, {
			id,
			weapon,
			mesh,
			x: ox,
			y: oy,
			z: oz,
			vx: dx * pdef.speed,
			vy: dy * pdef.speed,
			vz: dz * pdef.speed,
			gravity: pdef.gravity,
			life: pdef.lifeSec,
			stuck: false,
			spin,
		});
	}

	remove(id: string | undefined): void {
		if (!id) return;
		const e = this.entries.get(id);
		if (!e) return;
		this.group.remove(e.mesh);
		// (geometry is cached on the Mdl, only the material is per-instance)
		const mat = (e.mesh as THREE.Mesh).material;
		if (mat && !Array.isArray(mat) && !(mat as THREE.MeshBasicMaterial).map) mat.dispose();
		this.entries.delete(id);
	}

	/** Remove everything (e.g. on map change). */
	clear(): void {
		for (const id of [...this.entries.keys()]) this.remove(id);
	}

	update(dt: number, world: VoxelWorld): void {
		for (const e of [...this.entries.values()]) {
			e.life -= dt;
			if (e.life <= 0) {
				this.remove(e.id);
				continue;
			}
			if (!e.stuck) {
				e.vy -= e.gravity * dt;
				const mx = e.vx * dt;
				const my = e.vy * dt;
				const mz = e.vz * dt;
				const dist = Math.hypot(mx, my, mz);
				if (dist > 1e-6) {
					const hit = raycastVoxel(world, e.x, e.y, e.z, mx / dist, my / dist, mz / dist, dist);
					if (hit) {
						// freeze at the impact point until the server's edit removes us
						e.x += (mx / dist) * hit.t;
						e.y += (my / dist) * hit.t;
						e.z += (mz / dist) * hit.t;
						e.stuck = true;
						e.life = Math.min(e.life, 0.5);
					} else {
						e.x += mx;
						e.y += my;
						e.z += mz;
					}
				}
			}
			e.mesh.position.set(e.x, e.y, e.z);
			if (e.spin) {
				e.mesh.rotation.x += dt * 9;
				e.mesh.rotation.y += dt * 7;
			} else {
				const v = this.tmpVec.set(e.vx, e.vy, e.vz);
				if (v.lengthSq() > 1) {
					v.normalize();
					this.tmpQuat.setFromUnitVectors(this.zAxis, v);
					e.mesh.quaternion.copy(this.tmpQuat);
				}
			}
		}
	}

	get count(): number {
		return this.entries.size;
	}
}
