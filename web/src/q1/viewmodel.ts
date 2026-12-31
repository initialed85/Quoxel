import * as THREE from "three";
import { WEAPONS, type WeaponDef } from "../../../shared/weapons";
import { parseMdl, type Mdl } from "./mdl";

export interface ViewPose {
	speed: number;
	onGround: boolean;
	lookDx: number; // radians yaw delta this frame
	lookDy: number; // radians pitch delta this frame
}

interface WeaponModel {
	def: WeaponDef;
	mdl: Mdl;
	mesh: THREE.Mesh;
	material: THREE.MeshBasicMaterial;
	/** camera-local approximate muzzle position */
	muzzle: THREE.Vector3;
	/** base offset so the gun sits held bottom-right regardless of model authoring */
	offset: THREE.Vector3;
	/** duration (s) of one fire animation cycle */
	animDuration: number;
}

const YAW_ALIGN = Math.PI / 2; // Quake models face +X -> camera looks down -Z
// View models are authored eye-centred with the barrel pointing straight ahead;
// Quake renders them shifted right/down (and slightly bigger) like a held gun.
const GUN_SCALE = 1.16;
const GUN_YAW = 0.04;
// Quake view models are authored from the eye (forward = -Z, up = +Y): keep their
// authored vertical/depth placement and only nudge the horizontal centre so the gun
// sits held to the right. (Anchoring the bbox centre in Y broke wide/tall models like
// the rocket launcher, whose bbox centre is far from its grip.)
const GUN_ANCHOR_X = 5.2;

/**
 * First-person weapon view using the real Quake v_*.mdl models (paletted
 * skins, frame-based fire animations), with Quake-style bob/sway/recoil and a
 * muzzle flash sprite + light. Falls back to a simple box gun if the models
 * can't be loaded.
 */
export class WeaponView {
	readonly group = new THREE.Group();
	private gunRoot = new THREE.Group();
	private models: WeaponModel[] = [];
	private fallback: THREE.Group | null = null;
	private current = 0;
	private frame = 0;
	private animTime = 0;
	private animating = false;

	private bobTime = 0;
	private bobAmp = 0;
	private sway = new THREE.Vector2();
	private recoilPos = 0;
	private recoilVel = 0;
	private flashSprite: THREE.Mesh;
	private flashLight: THREE.PointLight;
	private flashTimer = 0;
	private tmpDir = new THREE.Vector3();

	constructor(
		private camera: THREE.PerspectiveCamera,
		models: Array<{ def: WeaponDef; mdl: Mdl }>,
		muzzleTex: THREE.Texture,
	) {
		for (const { def, mdl } of models) {
			const material = new THREE.MeshBasicMaterial({
				map: mdl.skinTex,
				vertexColors: true,
				color: new THREE.Color(1.0, 0.97, 0.9),
				fog: false,
				depthTest: true,
				alphaTest: 0.5,
			});
			const mesh = new THREE.Mesh(mdl.frameGeometry(0), material);
			mesh.rotation.y = YAW_ALIGN;
			mesh.frustumCulled = false;
			mesh.visible = false;
			mesh.renderOrder = 20;
			this.gunRoot.add(mesh);
			const muzzle = computeMuzzle(mdl, 0);
			const bbox = cameraLocalBbox(mdl, 0);
			const offset = new THREE.Vector3(GUN_ANCHOR_X - ((bbox.minX + bbox.maxX) / 2) * GUN_SCALE, 0, 0);
			const frames = mdl.frames.length;
			const animDuration = Math.min(0.5, Math.max(0.22, frames * 0.05));
			this.models.push({ def, mdl, mesh, material, muzzle, offset, animDuration });
		}

		const flashMat = new THREE.MeshBasicMaterial({
			map: muzzleTex,
			transparent: true,
			blending: THREE.AdditiveBlending,
			depthTest: false,
			depthWrite: false,
			fog: false,
			opacity: 1,
		});
		this.flashSprite = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), flashMat);
		this.flashSprite.visible = false;
		this.flashSprite.renderOrder = 1000;
		this.gunRoot.add(this.flashSprite);

		this.flashLight = new THREE.PointLight(0xffb060, 0, 520, 1);
		this.gunRoot.add(this.flashLight);

		this.gunRoot.scale.setScalar(GUN_SCALE);
		this.gunRoot.rotation.y = GUN_YAW;
		this.group.add(this.gunRoot);
		camera.add(this.group);

		// soft camera fill so the viewmodel reads in dark corridors (only affects standard materials,
		// which is harmless for the unlit MDL material, kept for the fallback gun)
		if (models.length === 0) this.buildFallback();
		this.setWeapon(0);
	}

	/** Load all v_*.mdl view models from the q1 asset dir. */
	static async load(
		camera: THREE.PerspectiveCamera,
		muzzleTex: THREE.Texture,
		readBytes: (path: string) => Promise<Uint8Array>,
	): Promise<WeaponView> {
		const palette = (await readBytes("palette.lmp")).subarray(0, 768);
		const cache = new Map<string, Mdl>();
		const models: Array<{ def: WeaponDef; mdl: Mdl }> = [];
		for (const def of WEAPONS) {
			let mdl = cache.get(def.viewMdl);
			if (!mdl) {
				mdl = parseMdl(await readBytes(`mdl/${def.viewMdl}`), palette);
				cache.set(def.viewMdl, mdl);
			}
			models.push({ def, mdl });
		}
		return new WeaponView(camera, models, muzzleTex);
	}

	private buildFallback(): void {
		const g = new THREE.Group();
		const mat = new THREE.MeshBasicMaterial({ color: 0x808a96 });
		const barrel = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.6, 14), mat);
		barrel.position.set(5.5, -5, -14);
		const stock = new THREE.Mesh(new THREE.BoxGeometry(2.2, 3.2, 8), new THREE.MeshBasicMaterial({ color: 0x7c4f2a }));
		stock.position.set(5.5, -5.8, -6);
		g.add(barrel, stock);
		this.fallback = g;
		this.gunRoot.add(g);
	}

	private currentModel(): WeaponModel | null {
		return this.models[this.current] ?? null;
	}

	setWeapon(index: number): void {
		this.current = Math.max(0, Math.min(WEAPONS.length - 1, index));
		this.models.forEach((m, i) => {
			m.mesh.visible = i === this.current;
		});
		if (this.fallback) this.fallback.visible = this.models.length === 0;
		this.frame = 0;
		this.animating = false;
		this.animTime = 0;
		const model = this.currentModel();
		if (model) {
			model.mesh.geometry = model.mdl.frameGeometry(0);
			const muzzle = model.muzzle;
			const size = 5.5;
			this.flashSprite.scale.setScalar(size);
			this.flashSprite.userData.baseScale = size;
			this.flashSprite.position.copy(muzzle);
			this.flashLight.position.copy(muzzle);
		} else if (this.fallback && this.models.length === 0) {
			this.flashSprite.scale.setScalar(7);
			this.flashSprite.position.set(-2.0, 3.0, -24);
			this.flashLight.position.copy(this.flashSprite.position);
		}
	}

	/** Pull the trigger: recoil impulse + fire animation + muzzle flash. */
	fire(): void {
		const model = this.currentModel();
		const def = model?.def ?? WEAPONS[this.current];
		this.recoilVel += Math.min(1.8, def.recoil) * 10.5;
		this.animating = true;
		this.animTime = 0;
		this.frame = 0;
		this.flashTimer = 0.055;
		const mat = this.flashSprite.material as THREE.MeshBasicMaterial;
		this.flashSprite.visible = true;
		this.flashSprite.rotation.z = Math.random() * Math.PI * 2;
		const s = (this.flashSprite.scale.x || 8) * (0.75 + Math.random() * 0.55);
		this.flashSprite.userData.baseScale = this.flashSprite.scale.x || 8;
		this.flashSprite.scale.setScalar(s);
		mat.opacity = 1;
		this.flashLight.intensity = Math.min(1500, 1000 + def.flash * 6000);
	}

	update(dt: number, pose: ViewPose): void {
		const model = this.currentModel();
		const def = model?.def ?? WEAPONS[this.current];

		// fire frame animation
		if (model) {
			if (this.animating) {
				this.animTime += dt;
				const frames = model.mdl.frames.length;
				const idx = Math.floor((this.animTime / model.animDuration) * frames);
				if (idx >= frames) {
					this.animating = false;
					if (this.frame !== 0) {
						this.frame = 0;
						model.mesh.geometry = model.mdl.frameGeometry(0);
					}
				} else if (idx !== this.frame) {
					this.frame = idx;
					model.mesh.geometry = model.mdl.frameGeometry(idx);
				}
			}
		}

		// recoil spring
		const acc = -230 * this.recoilPos - 24 * this.recoilVel;
		this.recoilVel += acc * dt;
		this.recoilPos += this.recoilVel * dt;

		// bob
		const moveAmp = pose.onGround ? Math.min(1, pose.speed / 300) : 0;
		this.bobAmp += (moveAmp - this.bobAmp) * Math.min(1, dt * 8);
		this.bobTime += dt * (3.5 + pose.speed * 0.032);
		const bobX = Math.cos(this.bobTime) * 1.4 * this.bobAmp;
		const bobY = Math.abs(Math.sin(this.bobTime)) * 1.7 * this.bobAmp - this.bobAmp * 0.5;
		const idle = Math.sin(performance.now() * 0.0013) * 0.4;

		// look sway (lagging behind the view)
		const targetSwayX = THREE.MathUtils.clamp(-pose.lookDx * 140, -7, 7);
		const targetSwayY = THREE.MathUtils.clamp(pose.lookDy * 140, -6, 6);
		const swayLerp = Math.min(1, dt * 10);
		this.sway.x += (targetSwayX - this.sway.x) * swayLerp;
		this.sway.y += (targetSwayY - this.sway.y) * swayLerp;

		// per-model bottom-right anchor + bob/sway/kick in units
		const base = model?.offset ?? new THREE.Vector3(0, 0, 0);
		this.gunRoot.position.set(
			base.x + bobX + this.sway.x * 0.55,
			base.y + bobY + idle + this.sway.y * 0.45 - this.recoilPos * 0.35,
			base.z + this.recoilPos * 1.1,
		);
		this.gunRoot.rotation.set(-this.recoilPos * 0.035 + this.sway.y * 0.004, GUN_YAW + this.sway.x * 0.004 + this.recoilPos * 0.012, this.sway.x * 0.006);

		// flash decay
		if (this.flashTimer > 0) {
			this.flashTimer -= dt;
			const mat = this.flashSprite.material as THREE.MeshBasicMaterial;
			const k = Math.max(0, this.flashTimer / 0.055);
			mat.opacity = k;
			this.flashLight.intensity = (1000 + def.flash * 6000) * k * k;
			if (this.flashTimer <= 0) {
				this.flashSprite.visible = false;
				this.flashLight.intensity = 0;
			}
		}
	}

	/** World-space position of the muzzle (for tracers/beams). */
	getMuzzleWorld(target: THREE.Vector3): THREE.Vector3 {
		this.flashSprite.updateWorldMatrix(true, false);
		this.flashSprite.getWorldPosition(target);
		return target;
	}

	/** Point along the barrel a bit less deep than the flash sprite for projectile origins. */
	getBarrelWorld(target: THREE.Vector3, distanceAlongForward = 26): THREE.Vector3 {
		this.camera.getWorldDirection(this.tmpDir);
		return target.copy(this.camera.position).addScaledVector(this.tmpDir, distanceAlongForward);
	}
}

interface Bbox {
	minX: number;
	maxX: number;
	minY: number;
	maxY: number;
	minZ: number;
	maxZ: number;
}

/** Bounding box of a model frame in camera-local space (after YAW_ALIGN rotation). */
function cameraLocalBbox(mdl: Mdl, frameIndex: number): Bbox {
	const f = mdl.frames[Math.min(frameIndex, mdl.frames.length - 1)];
	const out: Bbox = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
	for (let i = 0; i < f.verts.length; i += 3) {
		// camera-local = (z_engine, y_engine, -x_engine)
		const cx = f.verts[i + 2];
		const cy = f.verts[i + 1];
		const cz = -f.verts[i];
		out.minX = Math.min(out.minX, cx);
		out.maxX = Math.max(out.maxX, cx);
		out.minY = Math.min(out.minY, cy);
		out.maxY = Math.max(out.maxY, cy);
		out.minZ = Math.min(out.minZ, cz);
		out.maxZ = Math.max(out.maxZ, cz);
	}
	return out;
}

/** Approximate barrel tip in camera-local space from a model frame's vertices. */
function computeMuzzle(mdl: Mdl, frameIndex: number): THREE.Vector3 {
	const frame = mdl.frames[Math.min(frameIndex, mdl.frames.length - 1)];
	let maxX = -Infinity;
	for (let i = 0; i < frame.verts.length; i += 3) maxX = Math.max(maxX, frame.verts[i]);
	// average the vertices near the forward tip (the barrel end)
	let sumY = 0;
	let sumZ = 0;
	let n = 0;
	for (let i = 0; i < frame.verts.length; i += 3) {
		if (frame.verts[i] >= maxX - 8) {
			sumY += frame.verts[i + 1];
			sumZ += frame.verts[i + 2];
			n++;
		}
	}
	const y = n ? sumY / n : 0;
	const z = n ? sumZ / n : 0;
	// model (x forward, y up, z) rotated by YAW_ALIGN (π/2) -> camera-local (z, y, -x)
	return new THREE.Vector3(z, y, -maxX - 2);
}
