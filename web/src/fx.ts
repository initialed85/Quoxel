import * as THREE from "three";
import { CEIL_Y, FLOOR_Y, INTERIOR_MAX_X, INTERIOR_MAX_Z, INTERIOR_MIN, VOXEL_SIZE, WORLD_X, WORLD_Y, WORLD_Z } from "../../shared/constants";
import type { RemovedVoxel } from "../../shared/voxel/carve";
import type { VoxelWorld } from "../../shared/voxel/world";
import { VOXEL_COLOURS } from "./textures";

const MAX_DEBRIS = 1600;
const MAX_SPARKS = 900;
const MAX_TRACERS = 28;
const GRAVITY = 800;

interface Debris {
	x: number;
	y: number;
	z: number;
	vx: number;
	vy: number;
	vz: number;
	rx: number;
	ry: number;
	rz: number;
	wx: number;
	wy: number;
	wz: number;
	size: number;
	life: number;
	maxLife: number;
	bounces: number;
	solid: boolean;
	r: number;
	g: number;
	b: number;
}

interface Spark {
	x: number;
	y: number;
	z: number;
	vx: number;
	vy: number;
	vz: number;
	life: number;
	maxLife: number;
	r: number;
	g: number;
	b: number;
	drag: number;
	gravity: number;
	slotIndex: number;
}

interface Tracer {
	mesh: THREE.Mesh;
	life: number;
	maxLife: number;
	baseOpacity: number;
}

interface Fireball {
	mesh: THREE.Mesh;
	life: number;
	maxLife: number;
	radius: number;
}

interface FlashLight {
	light: THREE.PointLight;
	life: number;
	maxLife: number;
	intensity: number;
}

function rand(a: number, b: number): number {
	return a + Math.random() * (b - a);
}

/** Voxel debris cubes, additive sparks/dust, tracers, impact flashes and air motes. */
export class Fx {
	private debrisMesh: THREE.InstancedMesh;
	private debris: Debris[] = [];
	private dummy = new THREE.Object3D();
	private tmpColor = new THREE.Color();
	/** optional per-material colour lookup (Quake texture layers) */
	voxelColours?: (type: number) => [number, number, number];

	private sparkGeo: THREE.BufferGeometry;
	private sparkPositions: Float32Array;
	private sparkColors: Float32Array;
	private sparks: Spark[] = [];
	private sparkSlots: number[] = [];

	private tracers: Tracer[] = [];
	private fireballs: Fireball[] = [];
	private flashLights: FlashLight[] = [];
	private motes: THREE.Points;
	private moteData: { x: number; y: number; z: number; vx: number; vy: number; vz: number; phase: number }[] = [];
	constructor(
		private scene: THREE.Scene,
		particleTex: THREE.Texture,
		muzzleTex: THREE.Texture,
	) {
		void muzzleTex;

		// ---- debris ----
		const debrisMat = new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0.08 });
		this.debrisMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), debrisMat, MAX_DEBRIS);
		this.debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
		this.debrisMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DEBRIS * 3), 3);
		this.debrisMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
		this.debrisMesh.count = 0;
		this.debrisMesh.frustumCulled = false;
		this.debrisMesh.castShadow = false;
		this.debrisMesh.receiveShadow = false;
		scene.add(this.debrisMesh);

		// ---- sparks ----
		this.sparkGeo = new THREE.BufferGeometry();
		this.sparkPositions = new Float32Array(MAX_SPARKS * 3);
		this.sparkColors = new Float32Array(MAX_SPARKS * 3);
		for (let i = 0; i < MAX_SPARKS; i++) {
			this.sparkPositions[i * 3 + 1] = -10000;
			this.sparkSlots.push(i);
		}
		this.sparkGeo.setAttribute("position", new THREE.BufferAttribute(this.sparkPositions, 3));
		this.sparkGeo.setAttribute("color", new THREE.BufferAttribute(this.sparkColors, 3));
		const sparkMat = new THREE.PointsMaterial({
			size: 3.0,
			map: particleTex,
			transparent: true,
			depthWrite: false,
			blending: THREE.AdditiveBlending,
			vertexColors: true,
			sizeAttenuation: true,
		});
		const points = new THREE.Points(this.sparkGeo, sparkMat);
		points.frustumCulled = false;
		scene.add(points);

		// ---- tracers ----
		const tracerMat = () =>
			new THREE.MeshBasicMaterial({
				color: 0xffc070,
				transparent: true,
				opacity: 0,
				blending: THREE.AdditiveBlending,
				depthWrite: false,
				fog: false,
			});
		for (let i = 0; i < MAX_TRACERS; i++) {
			const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), tracerMat());
			mesh.visible = false;
			mesh.frustumCulled = false;
			scene.add(mesh);
			this.tracers.push({ mesh, life: 0, maxLife: 0.08, baseOpacity: 0.9 });
		}

		// ---- fireball sprites (explosions) ----
		for (let i = 0; i < 5; i++) {
			const mat = new THREE.MeshBasicMaterial({
				map: particleTex,
				transparent: true,
				blending: THREE.AdditiveBlending,
				depthWrite: false,
				depthTest: true,
				fog: false,
				opacity: 0,
				color: 0xffc070,
			});
			const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
			mesh.visible = false;
			mesh.renderOrder = 5;
			scene.add(mesh);
			this.fireballs.push({ mesh, life: 0, maxLife: 0.28, radius: 30 });
		}

		// ---- impact / muzzle point lights ----
		for (let i = 0; i < 4; i++) {
			const light = new THREE.PointLight(0xffb060, 0, 420, 1);
			light.visible = false;
			scene.add(light);
			this.flashLights.push({ light, life: 0, maxLife: 0.18, intensity: 0 });
		}

		// ---- floating dust motes ----
		const MOTE_COUNT = 180;
		const motePos = new Float32Array(MOTE_COUNT * 3);
		const moteCol = new Float32Array(MOTE_COUNT * 3);
		for (let i = 0; i < MOTE_COUNT; i++) {
			const x = rand(INTERIOR_MIN * VOXEL_SIZE, (INTERIOR_MAX_X + 1) * VOXEL_SIZE);
			const y = rand(FLOOR_Y * VOXEL_SIZE, CEIL_Y * VOXEL_SIZE);
			const z = rand(INTERIOR_MIN * VOXEL_SIZE, (INTERIOR_MAX_Z + 1) * VOXEL_SIZE);
			this.moteData.push({ x, y, z, vx: rand(-4, 4), vy: rand(-2, 3), vz: rand(-4, 4), phase: Math.random() * 10 });
			motePos[i * 3] = x;
			motePos[i * 3 + 1] = y;
			motePos[i * 3 + 2] = z;
			const warm = Math.random();
			moteCol[i * 3] = 0.55 + warm * 0.35;
			moteCol[i * 3 + 1] = 0.42 + warm * 0.25;
			moteCol[i * 3 + 2] = 0.3 + warm * 0.12;
		}
		const moteGeo = new THREE.BufferGeometry();
		moteGeo.setAttribute("position", new THREE.BufferAttribute(motePos, 3));
		moteGeo.setAttribute("color", new THREE.BufferAttribute(moteCol, 3));
		const moteMat = new THREE.PointsMaterial({
			size: 2.2,
			map: particleTex,
			transparent: true,
			opacity: 0.28,
			depthWrite: false,
			blending: THREE.AdditiveBlending,
			vertexColors: true,
			sizeAttenuation: true,
		});
		this.motes = new THREE.Points(moteGeo, moteMat);
		this.motes.frustumCulled = false;
		scene.add(this.motes);
	}

	get debrisCount(): number {
		return this.debris.length;
	}

	/** Throw debris cubes out of the voxels that were just destroyed. */
	spawnDebris(removed: RemovedVoxel[], shotDir: THREE.Vector3, hitX: number, hitY: number, hitZ: number, maxCount = 110): void {
		if (removed.length === 0) return;
		const budget = Math.min(removed.length, maxCount);
		const stride = Math.max(1, Math.floor(removed.length / budget));
		let spawned = 0;
		for (let i = 0; i < removed.length && spawned < budget; i += stride) {
			const v = removed[i];
			const col = this.voxelColours ? this.voxelColours(v.type) : (VOXEL_COLOURS[v.type] ?? VOXEL_COLOURS[1]);
			const cx = (v.x + 0.5) * VOXEL_SIZE;
			const cy = (v.y + 0.5) * VOXEL_SIZE;
			const cz = (v.z + 0.5) * VOXEL_SIZE;
			let dx = cx - hitX;
			let dy = cy - hitY;
			let dz = cz - hitZ;
			const dl = Math.hypot(dx, dy, dz) || 1;
			dx /= dl;
			dy /= dl;
			dz /= dl;
			const speed = rand(60, 320);
			this.debris.push({
				x: cx + rand(-1, 1),
				y: cy + rand(-1, 1),
				z: cz + rand(-1, 1),
				vx: dx * speed + shotDir.x * rand(40, 180) + rand(-40, 40),
				vy: dy * speed + shotDir.y * rand(10, 80) + rand(60, 220),
				vz: dz * speed + shotDir.z * rand(40, 180) + rand(-40, 40),
				rx: Math.random() * 6.28,
				ry: Math.random() * 6.28,
				rz: Math.random() * 6.28,
				wx: rand(-9, 9),
				wy: rand(-9, 9),
				wz: rand(-9, 9),
				size: VOXEL_SIZE * rand(0.2, 0.42),
				life: rand(1.6, 3.4),
				maxLife: 3.4,
				bounces: 0,
				solid: true,
				r: col[0],
				g: col[1],
				b: col[2],
			});
			spawned++;
		}
		// if we're over the pool, drop the oldest
		if (this.debris.length > MAX_DEBRIS) this.debris.splice(0, this.debris.length - MAX_DEBRIS);
	}

	spawnSparks(
		x: number,
		y: number,
		z: number,
		dir: { x: number; y: number; z: number },
		count: number,
		color: [number, number, number],
		speed = 260,
		life = 0.4,
	): void {
		for (let i = 0; i < count; i++) {
			const slot = this.sparkSlots.pop();
			if (slot === undefined) return;
			const spread = 0.65;
			let vx = dir.x + rand(-spread, spread);
			let vy = dir.y + rand(-spread, spread) + 0.25;
			let vz = dir.z + rand(-spread, spread);
			const l = Math.hypot(vx, vy, vz) || 1;
			const s = speed * rand(0.25, 1.1);
			vx = (vx / l) * s;
			vy = (vy / l) * s;
			vz = (vz / l) * s;
			const bright = rand(0.7, 1.6);
			const maxLife = life * rand(0.5, 1.3);
			this.sparks.push({
				x,
				y,
				z,
				vx,
				vy,
				vz,
				life: maxLife,
				maxLife,
				r: color[0] * bright,
				g: color[1] * bright,
				b: color[2] * bright,
				drag: 2.4,
				gravity: 180,
				slotIndex: slot,
			});
		}
	}

	addTracer(from: THREE.Vector3, to: THREE.Vector3, colour = 0xffc070, opacity = 0.95, width = 0.7, life = 0.075): void {
		const len = from.distanceTo(to);
		if (len < 1) return;
		let tracer = this.tracers.find((t) => t.life <= 0);
		if (!tracer) tracer = this.tracers[0];
		const mesh = tracer.mesh;
		mesh.position.copy(from).add(to).multiplyScalar(0.5);
		const dir = new THREE.Vector3().subVectors(to, from).normalize();
		mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
		mesh.scale.set(width, width, len);
		mesh.visible = true;
		(mesh.material as THREE.MeshBasicMaterial).color.setHex(colour);
		(mesh.material as THREE.MeshBasicMaterial).opacity = opacity;
		tracer.life = life;
		tracer.maxLife = life;
		tracer.baseOpacity = opacity;
	}

	/** Jagged lightning-style beam made of a few jittered additive segments. */
	addBeam(from: THREE.Vector3, to: THREE.Vector3, colour = 0xa9d4ff, opacity = 0.95): void {
		const len = from.distanceTo(to);
		if (len < 1) return;
		const dir = new THREE.Vector3().subVectors(to, from).normalize();
		// perpendicular basis for jitter
		const perpA = new THREE.Vector3(1, 0, 0);
		if (Math.abs(dir.x) > 0.9) perpA.set(0, 1, 0);
		perpA.cross(dir).normalize();
		const perpB = new THREE.Vector3().crossVectors(dir, perpA).normalize();
		const segs = Math.min(4, Math.max(2, Math.round(len / 320)));
		const points: THREE.Vector3[] = [from.clone()];
		for (let i = 1; i < segs; i++) {
			const t = i / segs;
			const jitter = Math.min(14, len * 0.02);
			points.push(
				from
					.clone()
					.addScaledVector(dir, len * t)
					.addScaledVector(perpA, (Math.random() - 0.5) * jitter * 2)
					.addScaledVector(perpB, (Math.random() - 0.5) * jitter * 2),
			);
		}
		points.push(to.clone());
		for (let i = 0; i < points.length - 1; i++) {
			const a = points[i];
			const b = points[i + 1];
			this.addTracer(a, b, colour, opacity, 2.4, 0.09);
			this.addTracer(a, b, 0xffffff, opacity * 0.85, 1.0, 0.09);
		}
	}

	/** Expanding additive fireball sprite for explosions. */
	addFireball(x: number, y: number, z: number, radius: number, life = 0.28): void {
		const fb = this.fireballs.find((f) => f.life <= 0) ?? this.fireballs[0];
		fb.mesh.position.set(x, y, z);
		fb.mesh.rotation.z = Math.random() * Math.PI * 2;
		fb.mesh.visible = true;
		fb.life = life;
		fb.maxLife = life;
		fb.radius = radius;
		fb.mesh.scale.setScalar(radius * 0.5);
		(fb.mesh.material as THREE.MeshBasicMaterial).opacity = 1;
		// face the camera each frame while alive (billboard handled in updateTracers)
	}

	flashMuzzle(x: number, y: number, z: number, intensity = 900, intensityScale = 1): void {
		const flash = this.flashLights.find((f) => f.life <= 0) ?? this.flashLights[0];
		flash.light.position.set(x, y, z);
		flash.light.visible = true;
		flash.light.intensity = intensity * intensityScale;
		flash.intensity = intensity * intensityScale;
		flash.life = 0.09;
		flash.maxLife = 0.09;
	}

	flashImpact(x: number, y: number, z: number, intensity = 650): void {
		const flash = this.flashLights.find((f) => f.life <= 0) ?? this.flashLights[this.flashLights.length - 1];
		flash.light.position.set(x, y, z);
		flash.light.visible = true;
		flash.light.intensity = intensity;
		flash.intensity = intensity;
		flash.life = 0.14;
		flash.maxLife = 0.14;
	}

	update(dt: number, world: VoxelWorld): void {
		this.updateDebris(dt, world);
		this.updateSparks(dt);
		this.updateTracers(dt);
		this.updateFireballs(dt);
		this.updateFlashLights(dt);
		this.updateMotes(dt);
	}

	private updateFireballs(dt: number): void {
		const cam = this.scene.getObjectByProperty("isCamera", true) as THREE.Camera | null;
		for (const fb of this.fireballs) {
			if (fb.life <= 0) continue;
			fb.life -= dt;
			const mat = fb.mesh.material as THREE.MeshBasicMaterial;
			if (fb.life <= 0) {
				fb.mesh.visible = false;
				mat.opacity = 0;
				continue;
			}
			const k = 1 - fb.life / fb.maxLife; // 0 -> 1
			const scale = fb.radius * (0.5 + k * 1.7);
			fb.mesh.scale.setScalar(scale);
			mat.opacity = Math.pow(1 - k, 1.4);
			if (cam) fb.mesh.quaternion.copy(cam.quaternion);
		}
	}

	private updateDebris(dt: number, world: VoxelWorld): void {
		const G = GRAVITY;
		for (let i = this.debris.length - 1; i >= 0; i--) {
			const d = this.debris[i];
			d.life -= dt;
			if (d.life <= 0) {
				this.debris[i] = this.debris[this.debris.length - 1];
				this.debris.pop();
				continue;
			}
			d.vy -= G * dt;
			// simple drag
			const drag = Math.exp(-0.6 * dt);
			d.vx *= drag;
			d.vz *= drag;

			let nx = d.x + d.vx * dt;
			let ny = d.y + d.vy * dt;
			let nz = d.z + d.vz * dt;

			const V = VOXEL_SIZE;
			const solidAt = (px: number, py: number, pz: number) =>
				world.isSolid(Math.floor(px / V), Math.floor(py / V), Math.floor(pz / V));

			if (d.solid && (solidAt(nx, ny, nz) || solidAt(nx, d.y, nz))) {
				// bounce off: try axis-separated rejection
				d.bounces++;
				if (solidAt(d.x, ny, d.z)) {
					ny = d.y;
					d.vy = -d.vy * 0.32;
					d.vx *= 0.6;
					d.vz *= 0.6;
				}
				if (solidAt(nx, d.y, d.z)) {
					nx = d.x;
					d.vx = -d.vx * 0.32;
				}
				if (solidAt(d.x, d.y, nz)) {
					nz = d.z;
					d.vz = -d.vz * 0.32;
				}
				d.wx *= 0.6;
				d.wy *= 0.6;
				d.wz *= 0.6;
				if (d.bounces > 5 || Math.hypot(d.vx, d.vy, d.vz) < 30) {
					// settle: freeze roughly where it is
					d.life = Math.min(d.life, 0.7);
				}
			}
			d.x = nx;
			d.y = ny;
			d.z = nz;
			d.rx += d.wx * dt;
			d.ry += d.wy * dt;
			d.rz += d.wz * dt;
		}

		const count = Math.min(this.debris.length, MAX_DEBRIS);
		const dummy = this.dummy;
		const colors = this.debrisMesh.instanceColor!;
		for (let i = 0; i < count; i++) {
			const d = this.debris[i];
			const shrink = d.life < 0.35 ? Math.max(0.001, d.life / 0.35) : 1;
			dummy.position.set(d.x, d.y, d.z);
			dummy.rotation.set(d.rx, d.ry, d.rz);
			dummy.scale.setScalar(d.size * shrink);
			dummy.updateMatrix();
			this.debrisMesh.setMatrixAt(i, dummy.matrix);
			colors.setXYZ(i, d.r * 0.35, d.g * 0.35, d.b * 0.35); // albedo-ish (lighting multiplies up)
		}
		this.debrisMesh.count = count;
		this.debrisMesh.instanceMatrix.needsUpdate = true;
		if (colors) colors.needsUpdate = true;
	}

	private updateSparks(dt: number): void {
		for (let i = this.sparks.length - 1; i >= 0; i--) {
			const s = this.sparks[i];
			s.life -= dt;
			if (s.life <= 0) {
				this.sparkPositions[s.slotIndex * 3 + 1] = -10000;
				this.sparkColors[s.slotIndex * 3] = 0;
				this.sparkColors[s.slotIndex * 3 + 1] = 0;
				this.sparkColors[s.slotIndex * 3 + 2] = 0;
				this.sparkSlots.push(s.slotIndex);
				this.sparks[i] = this.sparks[this.sparks.length - 1];
				this.sparks.pop();
				continue;
			}
			const drag = Math.exp(-s.drag * dt);
			s.vx *= drag;
			s.vz *= drag;
			s.vy = s.vy * drag - s.gravity * dt;
			s.x += s.vx * dt;
			s.y += s.vy * dt;
			s.z += s.vz * dt;
			const f = s.life / s.maxLife;
			const slot = s.slotIndex;
			this.sparkPositions[slot * 3] = s.x;
			this.sparkPositions[slot * 3 + 1] = s.y;
			this.sparkPositions[slot * 3 + 2] = s.z;
			this.sparkColors[slot * 3] = s.r * f;
			this.sparkColors[slot * 3 + 1] = s.g * f;
			this.sparkColors[slot * 3 + 2] = s.b * f;
		}
		this.sparkGeo.attributes.position.needsUpdate = true;
		this.sparkGeo.attributes.color.needsUpdate = true;
	}

	private updateTracers(dt: number): void {
		for (const t of this.tracers) {
			if (t.life <= 0) continue;
			t.life -= dt;
			const mat = t.mesh.material as THREE.MeshBasicMaterial;
			if (t.life <= 0) {
				t.mesh.visible = false;
				mat.opacity = 0;
			} else {
				mat.opacity = t.baseOpacity * (t.life / t.maxLife);
			}
		}
	}

	private updateFlashLights(dt: number): void {
		for (const f of this.flashLights) {
			if (f.life <= 0) {
				if (f.light.visible) {
					f.light.visible = false;
					f.light.intensity = 0;
				}
				continue;
			}
			f.life -= dt;
			const k = Math.max(0, f.life / f.maxLife);
			f.light.intensity = f.intensity * k * k;
		}
	}

	private updateMotes(dt: number): void {
		const pos = this.motes.geometry.attributes.position as THREE.BufferAttribute;
		const arr = pos.array as Float32Array;
		const minX = INTERIOR_MIN * VOXEL_SIZE;
		const maxX = (INTERIOR_MAX_X + 1) * VOXEL_SIZE;
		const minZ = INTERIOR_MIN * VOXEL_SIZE;
		const maxZ = (INTERIOR_MAX_Z + 1) * VOXEL_SIZE;
		const minY = FLOOR_Y * VOXEL_SIZE;
		const maxY = CEIL_Y * VOXEL_SIZE;
		for (let i = 0; i < this.moteData.length; i++) {
			const m = this.moteData[i];
			m.phase += dt * 0.4;
			m.x += (m.vx + Math.sin(m.phase) * 3) * dt;
			m.y += (m.vy + Math.cos(m.phase * 0.7) * 2) * dt;
			m.z += (m.vz + Math.cos(m.phase * 0.5) * 3) * dt;
			if (m.x < minX) m.x = maxX;
			if (m.x > maxX) m.x = minX;
			if (m.y < minY) m.y = maxY;
			if (m.y > maxY) m.y = minY;
			if (m.z < minZ) m.z = maxZ;
			if (m.z > maxZ) m.z = minZ;
			arr[i * 3] = m.x;
			arr[i * 3 + 1] = m.y;
			arr[i * 3 + 2] = m.z;
		}
		pos.needsUpdate = true;
	}
}
