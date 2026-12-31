import * as THREE from "three";

export interface WeaponPose {
	speed: number;
	onGround: boolean;
	lookDx: number; // radians yaw delta this frame
	lookDy: number; // radians pitch delta this frame
}

/** First-person procedural shotgun with bob, sway, recoil, flash and kick light. */
export class Weapon {
	readonly group = new THREE.Group();
	private gun = new THREE.Group();
	private basePos = new THREE.Vector3(7.6, -6.6, -12.8);
	private baseRot = new THREE.Euler(0.015, 0.12, 0.0);

	private recoilPos = 0;
	private recoilVel = 0;
	private bobTime = 0;
	private bobAmp = 0;
	private sway = new THREE.Vector2();
	private flashSprite: THREE.Mesh;
	private flashLight: THREE.PointLight;
	private flashTimer = 0;
	private muzzleAnchor = new THREE.Object3D();
	private muzzleWorld = new THREE.Vector3();
	private tmpMat = new THREE.Matrix4();

	constructor(camera: THREE.PerspectiveCamera, muzzleTex: THREE.Texture) {
		const metal = new THREE.MeshStandardMaterial({ color: 0x7c8592, metalness: 0.45, roughness: 0.42 });
		const dark = new THREE.MeshStandardMaterial({ color: 0x363b43, metalness: 0.4, roughness: 0.5 });
		const wood = new THREE.MeshStandardMaterial({ color: 0x9a6538, metalness: 0.05, roughness: 0.68 });
		const accent = new THREE.MeshStandardMaterial({ color: 0xb85a1a, metalness: 0.4, roughness: 0.5, emissive: 0x2a0e00 });

		const box = (w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number, rx = 0, rz = 0) => {
			const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
			m.position.set(x, y, z);
			m.rotation.x = rx;
			m.rotation.z = rz;
			m.castShadow = false;
			m.receiveShadow = false;
			this.gun.add(m);
			return m;
		};
		const cyl = (r: number, len: number, mat: THREE.Material, x: number, y: number, z: number) => {
			const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 12), mat);
			m.rotation.x = Math.PI / 2;
			m.position.set(x, y, z);
			this.gun.add(m);
			return m;
		};

		// receiver + barrel + tube
		box(2.6, 2.4, 7.2, metal, 0, 0, -2.2);
		box(2.2, 0.9, 5.6, dark, 0, 1.25, -3.4);
		cyl(0.62, 10.6, dark, 0, 0.62, -9.2);
		cyl(0.36, 8.2, dark, 0, -0.5, -7.6);
		box(1.9, 1.25, 4.0, metal, 0, 0.62, -6.4);
		// pump / fore-end
		box(2.0, 1.7, 3.8, wood, 0, -1.0, -7.0);
		// stock + grip
		box(2.05, 2.9, 4.8, wood, 0, -1.4, 3.9, -0.1);
		box(1.3, 3.0, 1.5, wood, 0, -2.35, 0.7, 0.3);
		box(1.0, 0.35, 1.8, dark, 0, -1.35, -0.9);
		// sights + muzzle ring + accent
		box(0.3, 0.75, 0.4, dark, 0, 1.6, -10.2);
		box(0.28, 0.55, 0.35, dark, 0, 1.35, -3.9);
		cyl(0.88, 0.25, accent, 0, 0.62, -14.2);

		this.muzzleAnchor.position.set(0, 0.62, -15.0);
		this.gun.add(this.muzzleAnchor);

		// muzzle flash sprite (camera-space plane, always faces us)
		const flashMat = new THREE.MeshBasicMaterial({
			map: muzzleTex,
			transparent: true,
			blending: THREE.AdditiveBlending,
			depthTest: false,
			depthWrite: false,
			fog: false,
			opacity: 1,
		});
		this.flashSprite = new THREE.Mesh(new THREE.PlaneGeometry(11, 11), flashMat);
		this.flashSprite.position.set(0, 0.62, -15.4);
		this.flashSprite.visible = false;
		this.flashSprite.renderOrder = 1000;
		this.gun.add(this.flashSprite);

		this.flashLight = new THREE.PointLight(0xffb060, 0, 520, 1);
		this.flashLight.position.set(0, 0.4, -15);
		this.gun.add(this.flashLight);

		this.gun.scale.setScalar(0.72);
		this.gun.position.copy(this.basePos);
		this.gun.rotation.copy(this.baseRot);
		this.group.add(this.gun);
		this.group.renderOrder = 10;

		camera.add(this.group);

		// small camera-attached fill so the viewmodel always reads
		const fill = new THREE.PointLight(0xffe8d0, 42, 80, 1);
		fill.position.set(1, 1.5, 0);
		camera.add(fill);
	}

	/** Pull the trigger: recoil impulse + muzzle flash + light. */
	fire(): void {
		this.recoilVel += 11.5;
		this.flashTimer = 0.05;
		const mat = this.flashSprite.material as THREE.MeshBasicMaterial;
		this.flashSprite.visible = true;
		this.flashSprite.rotation.z = Math.random() * Math.PI * 2;
		const s = 0.75 + Math.random() * 0.6;
		this.flashSprite.scale.set(s, s, 1);
		mat.opacity = 1;
		this.flashLight.intensity = 1500;
	}

	update(dt: number, pose: WeaponPose): void {
		// recoil spring
		const acc = -220 * this.recoilPos - 22 * this.recoilVel;
		this.recoilVel += acc * dt;
		this.recoilPos += this.recoilVel * dt;

		// bob
		const moveAmp = pose.onGround ? Math.min(1, pose.speed / 300) : 0;
		this.bobAmp += (moveAmp - this.bobAmp) * Math.min(1, dt * 8);
		this.bobTime += dt * (3.5 + pose.speed * 0.032);
		const bobX = Math.cos(this.bobTime) * 0.28 * this.bobAmp;
		const bobY = Math.abs(Math.sin(this.bobTime)) * 0.34 * this.bobAmp - this.bobAmp * 0.1;
		const idle = Math.sin(performance.now() * 0.0013) * 0.1;

		// look sway (lagging behind the view)
		const targetSwayX = THREE.MathUtils.clamp(-pose.lookDx * 30, -2.2, 2.2);
		const targetSwayY = THREE.MathUtils.clamp(pose.lookDy * 30, -2.0, 2.0);
		const swayLerp = Math.min(1, dt * 10);
		this.sway.x += (targetSwayX - this.sway.x) * swayLerp;
		this.sway.y += (targetSwayY - this.sway.y) * swayLerp;

		this.gun.position.set(
			this.basePos.x + bobX + this.sway.x * 0.35,
			this.basePos.y + bobY + idle + this.sway.y * 0.3 - this.recoilPos * 0.1,
			this.basePos.z + this.recoilPos * 0.32,
		);
		this.gun.rotation.set(
			this.baseRot.x - this.recoilPos * 0.028 + this.sway.y * 0.04,
			this.baseRot.y + this.sway.x * 0.035,
			this.baseRot.z + this.sway.x * 0.05,
		);

		// flash decay
		if (this.flashTimer > 0) {
			this.flashTimer -= dt;
			const mat = this.flashSprite.material as THREE.MeshBasicMaterial;
			const k = Math.max(0, this.flashTimer / 0.05);
			mat.opacity = k;
			this.flashLight.intensity = 1500 * k * k;
			if (this.flashTimer <= 0) {
				this.flashSprite.visible = false;
				this.flashLight.intensity = 0;
			}
		}
	}

	/** World-space position of the muzzle (for tracers). */
	getMuzzleWorld(target: THREE.Vector3): THREE.Vector3 {
		this.group.updateWorldMatrix(true, true);
		this.muzzleAnchor.getWorldPosition(this.muzzleWorld);
		return target.copy(this.muzzleWorld);
	}

	/** Approximate position of the gun body for avoiding self-clipping flashes. */
	getGunMatrix(): THREE.Matrix4 {
		this.gun.updateWorldMatrix(true, false);
		this.tmpMat.copy(this.gun.matrixWorld);
		return this.tmpMat;
	}
}
