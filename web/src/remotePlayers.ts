import * as THREE from "three";
import { PLAYER_HEIGHT, PLAYER_HEIGHT_DUCK, VOXEL_SIZE } from "../../shared/constants";
import { parseMdl, type Mdl } from "./q1/mdl";

interface RemoteTarget {
	name: string;
	x: number;
	y: number;
	z: number;
	yaw: number;
	pitch: number;
	duck: boolean;
	moving: boolean;
	onGround: boolean;
}

interface Avatar {
	group: THREE.Group;
	legL: THREE.Group | null;
	legR: THREE.Group | null;
	armR: THREE.Group | null;
	muzzleFlash: THREE.Mesh;
	nameSprite: THREE.Sprite;
	target: RemoteTarget;
	initialised: boolean;
	walkPhase: number;
	lastX: number;
	lastZ: number;
	speed: number;
	duckLerp: number;
	flashTimer: number;
	// MDL-based ranger (Quake maps) vs boxy fallback avatar (arena)
	mdlMesh: THREE.Mesh | null;
	mdl: Mdl | null;
	standFrames: number[];
	runFrames: number[];
	currentFrame: number;
	animTime: number;
}

const PALETTE = [
	[0x6b6548, 0x4c5e3a],
	[0x5c4a3c, 0x3f4a5e],
	[0x6b5240, 0x5b3f3f],
	[0x4a5a4a, 0x3a3a4a],
	[0x6b5f3a, 0x35505c],
];

function makeNameSprite(name: string, colour: string): THREE.Sprite {
	const canvas = document.createElement("canvas");
	canvas.width = 256;
	canvas.height = 64;
	const ctx = canvas.getContext("2d")!;
	ctx.font = "bold 34px monospace";
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	ctx.shadowColor = "rgba(0,0,0,0.9)";
	ctx.shadowBlur = 8;
	ctx.fillStyle = colour;
	ctx.fillText(name.slice(0, 14), 128, 34);
	const tex = new THREE.CanvasTexture(canvas);
	tex.colorSpace = THREE.SRGBColorSpace;
	const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: true, fog: false });
	const sprite = new THREE.Sprite(mat);
	sprite.scale.set(30, 7.5, 1);
	return sprite;
}

function buildMdlAvatar(name: string, index: number, muzzleTex: THREE.Texture, mdl: Mdl): Avatar {
	const group = new THREE.Group();
	const mat = new THREE.MeshBasicMaterial({
		map: mdl.skinTex,
		vertexColors: true,
		color: new THREE.Color(0.95, 0.9, 0.84),
		fog: true,
		alphaTest: 0.5,
	});
	const standFrames: number[] = [];
	for (let i = 1; i <= 5; i++) {
		const f = mdl.frameIndexByName.get(`stand${i}`);
		if (f !== undefined) standFrames.push(f);
	}
	const runFrames: number[] = [];
	for (let i = 1; i <= 6; i++) {
		const f = mdl.frameIndexByName.get(`axrun${i}`) ?? mdl.frameIndexByName.get(`rockrun${i}`);
		if (f !== undefined) runFrames.push(f);
	}
	if (standFrames.length === 0) standFrames.push(0);
	if (runFrames.length === 0) runFrames.push(standFrames[0]);
	const startFrame = standFrames[0];
	const mesh = new THREE.Mesh(mdl.frameGeometry(startFrame), mat);
	// player.mdl is authored around the Quake bbox centre (feet at -24)
	mesh.position.y = 24;
	mesh.frustumCulled = false;
	group.add(mesh);

	const flashMat = new THREE.MeshBasicMaterial({
		map: muzzleTex,
		transparent: true,
		blending: THREE.AdditiveBlending,
		depthWrite: false,
		fog: false,
		opacity: 0.9,
	});
	const muzzleFlash = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), flashMat);
	muzzleFlash.position.set(14, 2, 16);
	muzzleFlash.visible = false;
	group.add(muzzleFlash);

	const nameSprite = makeNameSprite(name, index % 2 === 0 ? "#ffd28a" : "#9fe0ff");
	nameSprite.position.set(0, 72, 0);
	group.add(nameSprite);

	return {
		group,
		legL: null,
		legR: null,
		armR: null,
		muzzleFlash,
		nameSprite,
		target: { name, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, duck: false, moving: false, onGround: true },
		initialised: false,
		walkPhase: 0,
		lastX: 0,
		lastZ: 0,
		speed: 0,
		duckLerp: 0,
		flashTimer: 0,
		mdlMesh: mesh,
		mdl,
		standFrames,
		runFrames,
		currentFrame: startFrame,
		animTime: 0,
	};
}

function buildAvatar(name: string, index: number, muzzleTex: THREE.Texture): Avatar {
	const [armourHex, darkHex] = PALETTE[index % PALETTE.length];
	const armour = new THREE.MeshStandardMaterial({ color: armourHex, roughness: 0.75, metalness: 0.2 });
	const dark = new THREE.MeshStandardMaterial({ color: darkHex, roughness: 0.7, metalness: 0.25 });
	const skin = new THREE.MeshStandardMaterial({ color: 0xb08a64, roughness: 0.85 });
	const gunMat = new THREE.MeshStandardMaterial({ color: 0x26282c, roughness: 0.4, metalness: 0.8 });

	const group = new THREE.Group();

	const addBox = (parent: THREE.Object3D, w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh => {
		const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
		m.position.set(x, y, z);
		m.castShadow = true;
		m.receiveShadow = true;
		parent.add(m);
		return m;
	};

	// legs pivot at the hips (y = 24)
	const legL = new THREE.Group();
	legL.position.set(-5.5, 24, 0);
	addBox(legL, 7, 24, 9, dark, 0, -12, 0);
	group.add(legL);
	const legR = new THREE.Group();
	legR.position.set(5.5, 24, 0);
	addBox(legR, 7, 24, 9, dark, 0, -12, 0);
	group.add(legR);

	// torso + shoulders
	addBox(group, 22, 24, 12, armour, 0, 36, 0);
	addBox(group, 16, 11, 13.5, dark, 0, 41, 0);
	addBox(group, 8, 8, 11, armour, -14, 46, 0);
	addBox(group, 8, 8, 11, armour, 14, 46, 0);

	// head + helmet-ish top
	addBox(group, 11, 11, 11, skin, 0, 52.5, 0);
	addBox(group, 12, 4.5, 12, dark, 0, 57, 0);

	// right arm + shotgun, pivoted at shoulder
	const armR = new THREE.Group();
	armR.position.set(12, 46, 0);
	addBox(armR, 6, 6, 20, armour, 1, -7, -8);
	addBox(armR, 3.4, 4.2, 17, gunMat, 1, -10, -13);
	addBox(armR, 2.2, 2.8, 5, dark, 1, -10, -21);
	group.add(armR);

	// left arm
	const armL = new THREE.Group();
	armL.position.set(-12, 46, 0);
	addBox(armL, 6, 6, 18, armour, -1, -7, -7);
	group.add(armL);

	// muzzle flash sprite at gun tip
	const flashMat = new THREE.MeshBasicMaterial({
		map: muzzleTex,
		transparent: true,
		blending: THREE.AdditiveBlending,
		depthWrite: false,
		fog: false,
		opacity: 0.9,
	});
	const muzzleFlash = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), flashMat);
	muzzleFlash.position.set(1, -10, -22);
	muzzleFlash.visible = false;
	armR.add(muzzleFlash);

	const nameSprite = makeNameSprite(name, index % 2 === 0 ? "#ffd28a" : "#9fe0ff");
	nameSprite.position.set(0, 72, 0);
	group.add(nameSprite);

	return {
		group,
		legL,
		legR,
		armR,
		muzzleFlash,
		nameSprite,
		target: { name, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, duck: false, moving: false, onGround: true },
		initialised: false,
		walkPhase: 0,
		lastX: 0,
		lastZ: 0,
		speed: 0,
		duckLerp: 0,
		flashTimer: 0,
		mdlMesh: null,
		mdl: null,
		standFrames: [],
		runFrames: [],
		currentFrame: 0,
		animTime: 0,
	};
}

export class RemotePlayers {
	readonly group = new THREE.Group();
	private avatars = new Map<string, Avatar>();
	private index = 0;
	private playerMdl: Mdl | null = null;

	constructor(
		private scene: THREE.Scene,
		private muzzleTex: THREE.Texture,
	) {
		scene.add(this.group);
	}

	/** Use the real Quake ranger model for remote players (used on Quake maps). */
	setPlayerMdl(mdl: Mdl): void {
		this.playerMdl = mdl;
		// rebuild any existing avatars with the new model
		for (const [id, avatar] of this.avatars) {
			this.group.remove(avatar.group);
			this.avatars.delete(id);
		}
	}

	/** Update targets from the latest Colyseus state. */
	sync(players: { forEach: (cb: (value: RemoteTarget & { name: string }, key: string) => void) => void }, myId: string): void {
		const seen = new Set<string>();
		players.forEach((p, id) => {
			if (id === myId) return;
			seen.add(id);
			let avatar = this.avatars.get(id);
			if (!avatar) {
				avatar = this.playerMdl
					? buildMdlAvatar(p.name || "player", this.index++, this.muzzleTex, this.playerMdl)
					: buildAvatar(p.name || "player", this.index++, this.muzzleTex);
				this.avatars.set(id, avatar);
				this.group.add(avatar.group);
			}
			avatar.target.name = p.name || "player";
			avatar.target.x = p.x;
			avatar.target.y = p.y;
			avatar.target.z = p.z;
			avatar.target.yaw = p.yaw;
			avatar.target.pitch = p.pitch;
			avatar.target.duck = p.duck;
			avatar.target.moving = p.moving;
			avatar.target.onGround = p.onGround;
		});
		for (const [id, avatar] of this.avatars) {
			if (!seen.has(id)) {
				this.group.remove(avatar.group);
				this.avatars.delete(id);
			}
		}
	}

	/** Short muzzle flash for a remote shooter. */
	flashMuzzle(id: string): void {
		const avatar = this.avatars.get(id);
		if (!avatar) return;
		avatar.muzzleFlash.visible = true;
		avatar.muzzleFlash.rotation.z = Math.random() * Math.PI * 2;
		avatar.flashTimer = 0.06;
	}

	/** World position of a remote player's gun muzzle (for tracers). */
	getMuzzleWorld(id: string, target: THREE.Vector3): THREE.Vector3 | null {
		const avatar = this.avatars.get(id);
		if (!avatar) return null;
		avatar.group.updateWorldMatrix(true, true);
		return avatar.muzzleFlash.getWorldPosition(target);
	}

	update(dt: number): void {
		for (const avatar of this.avatars.values()) {
			const t = avatar.target;
			if (!avatar.initialised) {
				avatar.group.position.set(t.x, t.y, t.z);
				avatar.group.rotation.y = t.yaw;
				avatar.lastX = t.x;
				avatar.lastZ = t.z;
				avatar.initialised = true;
			}
			const k = 1 - Math.exp(-16 * dt);
			avatar.group.position.x += (t.x - avatar.group.position.x) * k;
			avatar.group.position.y += (t.y - avatar.group.position.y) * k;
			avatar.group.position.z += (t.z - avatar.group.position.z) * k;

			// yaw with shortest-arc wrap (MDL ranger faces local +Z, first-person yaw faces -Z)
			const yawOffset = avatar.mdlMesh ? Math.PI / 2 : 0;
			let dy = t.yaw + yawOffset - avatar.group.rotation.y;
			while (dy > Math.PI) dy -= Math.PI * 2;
			while (dy < -Math.PI) dy += Math.PI * 2;
			avatar.group.rotation.y += dy * k;

			// duck compression (feet-anchored)
			avatar.duckLerp += ((t.duck ? 1 : 0) - avatar.duckLerp) * Math.min(1, dt * 12);
			const heightScale = THREE.MathUtils.lerp(PLAYER_HEIGHT, PLAYER_HEIGHT_DUCK, avatar.duckLerp) / PLAYER_HEIGHT;
			avatar.group.scale.y = heightScale;

			// measured speed (units/s) for the walk cycle
			const dx = avatar.group.position.x - avatar.lastX;
			const dz = avatar.group.position.z - avatar.lastZ;
			avatar.lastX = avatar.group.position.x;
			avatar.lastZ = avatar.group.position.z;
			const instSpeed = dt > 0 ? Math.hypot(dx, dz) / dt : 0;
			avatar.speed += (instSpeed - avatar.speed) * Math.min(1, dt * 10);

			const moving = avatar.speed > 25 && t.onGround;
			const amp = THREE.MathUtils.clamp(avatar.speed / 300, 0, 1);
			if (moving) avatar.walkPhase += dt * (4 + avatar.speed * 0.035);

			if (avatar.mdlMesh && avatar.mdl) {
				avatar.animTime += dt;
				let frame: number;
				if (!t.onGround) {
					frame = avatar.runFrames[1] ?? avatar.runFrames[0];
				} else if (moving) {
					const fps = 5 + avatar.speed * 0.04;
					frame = avatar.runFrames[Math.floor(avatar.animTime * fps) % avatar.runFrames.length];
				} else {
					frame = avatar.standFrames[Math.floor(avatar.animTime * 2.5) % avatar.standFrames.length];
				}
				if (frame !== avatar.currentFrame) {
					avatar.currentFrame = frame;
					avatar.mdlMesh.geometry = avatar.mdl.frameGeometry(frame);
				}
			} else if (avatar.legL && avatar.legR && avatar.armR) {
				const swing = moving ? Math.sin(avatar.walkPhase) * 0.75 * amp : 0;
				avatar.legL.rotation.x = THREE.MathUtils.lerp(avatar.legL.rotation.x, swing, Math.min(1, dt * 14));
				avatar.legR.rotation.x = THREE.MathUtils.lerp(avatar.legR.rotation.x, -swing, Math.min(1, dt * 14));
				if (!t.onGround) {
					avatar.legL.rotation.x = 0.35;
					avatar.legR.rotation.x = -0.2;
				}
				avatar.armR.rotation.x = THREE.MathUtils.lerp(avatar.armR.rotation.x, Math.sin(avatar.walkPhase * 0.5) * 0.06 * amp, Math.min(1, dt * 8));
			}

			// name sprite floats and stays upright in world space
			avatar.nameSprite.position.y = 72 * (1 / Math.max(0.3, heightScale));

			if (avatar.flashTimer > 0) {
				avatar.flashTimer -= dt;
				const mat = avatar.muzzleFlash.material as THREE.MeshBasicMaterial;
				mat.opacity = Math.max(0, avatar.flashTimer / 0.06);
				if (avatar.flashTimer <= 0) avatar.muzzleFlash.visible = false;
			}
		}
	}

	dispose(): void {
		this.scene.remove(this.group);
	}
}

export { VOXEL_SIZE };
