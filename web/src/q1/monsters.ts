import * as THREE from "three";
import { MONSTERS, type MonsterDef } from "../../../shared/monsters";
import { sampleLight, type Q1LightVolume } from "../../../shared/q1/format";
import type { VoxelWorld } from "../../../shared/voxel/world";
import { parseMdl, type Mdl } from "./mdl";

interface MonsterModel {
	def: MonsterDef;
	mdl: Mdl;
	frames: { idle: number[]; walk: number[]; attack: number[]; pain: number[]; death: number[] };
}

interface EnemyTarget {
	kind: number;
	x: number;
	y: number;
	z: number;
	yaw: number;
	anim: number;
}

interface Avatar {
	id: string;
	kind: number;
	model: MonsterModel;
	mesh: THREE.Mesh;
	material: THREE.MeshBasicMaterial;
	// smoothed state
	x: number;
	y: number;
	z: number;
	yaw: number;
	anim: number;
	initialised: boolean;
	// animation
	animTime: number;
	currentFrame: number;
	dead: boolean;
	idleSoundAt: number;
	alerted: boolean;
	tintAt: number;
}

export interface MonsterEvents {
	/** distance-free base volume; the view passes distance-attenuated volume */
	sound(key: string, x: number, y: number, z: number, volume: number): void;
	death(x: number, y: number, z: number, kind: number): void;
}

function categoriseFrames(mdl: Mdl, def: MonsterDef): MonsterModel["frames"] {
	const collect = (prefix: string): number[] => {
		const out: Array<{ i: number; n: number }> = [];
		mdl.frames.forEach((f, i) => {
			if (!f.name.startsWith(prefix)) return;
			const rest = f.name.slice(prefix.length);
			if (!/^\d+$/.test(rest)) return;
			out.push({ i, n: Number(rest) });
		});
		out.sort((a, b) => a.n - b.n);
		return out.map((e) => e.i);
	};
	const p = def.framePrefixes;
	const frames = {
		idle: collect(p.idle),
		walk: collect(p.walk),
		attack: collect(p.attack),
		pain: collect(p.pain),
		death: collect(p.death),
	};
	for (const key of ["idle", "walk", "attack", "pain", "death"] as const) {
		if (frames[key].length === 0) frames[key] = [0];
	}
	return frames;
}

/**
 * Renders server-simulated monsters from their replicated state: interpolates
 * position/yaw, plays idle/walk/attack/pain/death frame animation from the
 * real Quake monster MDLs, and emits sound/death events for the caller.
 */
export class MonsterView {
	readonly group = new THREE.Group();
	private models = new Map<number, MonsterModel>();
	private avatars = new Map<string, Avatar>();
	private lightRef: { light: Q1LightVolume; world: VoxelWorld } | null = null;
	private tmpColor = new THREE.Color();

	static async load(scene: THREE.Scene, readBytes: (path: string) => Promise<Uint8Array>): Promise<MonsterView> {
		const view = new MonsterView();
		scene.add(view.group);
		try {
			const palette = (await readBytes("palette.lmp")).subarray(0, 768);
			for (const def of MONSTERS) {
				try {
					const mdl = parseMdl(await readBytes(`mdl/${def.mdl}`), palette);
					view.models.set(def.kind, { def, mdl, frames: categoriseFrames(mdl, def) });
				} catch (err) {
					console.warn("[monsters] failed to load", def.mdl, err);
				}
			}
		} catch {
			// no q1 assets
		}
		return view;
	}

	setLight(light: Q1LightVolume, world: VoxelWorld): void {
		this.lightRef = { light, world };
	}

	/** Update avatar targets from the replicated enemies map and fire transition events. */
	sync(enemies: { forEach: (cb: (value: EnemyTarget, key: string) => void) => void }, events: MonsterEvents, cameraPos: THREE.Vector3, now: number): void {
		const seen = new Set<string>();
		enemies.forEach((e, id) => {
			seen.add(id);
			let av = this.avatars.get(id);
			if (!av) {
				const model = this.models.get(e.kind);
				if (!model) return;
				const material = new THREE.MeshBasicMaterial({
					map: model.mdl.skinTex,
					vertexColors: true,
					alphaTest: 0.5,
					color: new THREE.Color(1, 0.96, 0.9),
					fog: true,
				});
				const mesh = new THREE.Mesh(model.mdl.frameGeometry(model.frames.idle[0]), material);
				mesh.position.set(e.x, e.y, e.z);
				mesh.rotation.y = e.yaw + Math.PI / 2;
				this.group.add(mesh);
				av = {
					id,
					kind: e.kind,
					model,
					mesh,
					material,
					x: e.x,
					y: e.y,
					z: e.z,
					yaw: e.yaw,
					anim: e.anim,
					initialised: false,
					animTime: 0,
					currentFrame: model.frames.idle[0],
					dead: false,
					idleSoundAt: now + 4000 + Math.random() * 7000,
					alerted: false,
					tintAt: 0,
				};
				this.avatars.set(id, av);
				this.tintAvatar(av);
				return;
			}
			const prevAnim = av.anim;
			av.anim = e.anim;
			const def = av.model.def;
			const dist = Math.hypot(e.x - cameraPos.x, e.y - cameraPos.y, e.z - cameraPos.z);
			const vol = Math.pow(Math.max(0, 1 - dist / 2400), 1.4);
			if (e.anim !== prevAnim && vol > 0.02) {
				if (e.anim === 2 && def.sounds.attack.length > 0) {
					events.sound(def.sounds.attack[0], e.x, e.y + def.eyeHeight, e.z, 0.75 * vol);
				} else if (e.anim === 3 && def.sounds.pain.length > 0) {
					events.sound(def.sounds.pain[Math.floor(Math.random() * def.sounds.pain.length)], e.x, e.y + def.eyeHeight, e.z, 0.7 * vol);
				} else if (e.anim === 1 && !av.alerted) {
					av.alerted = true;
					if (def.sounds.sight.length > 0) events.sound(def.sounds.sight[0], e.x, e.y + def.eyeHeight, e.z, 0.75 * vol);
				}
			}
			if (e.anim === 4 && !av.dead) {
				av.dead = true;
				av.animTime = 0;
				av.currentFrame = -1;
				if (def.sounds.death.length > 0) events.sound(def.sounds.death[0], e.x, e.y + def.eyeHeight, e.z, 0.85 * Math.max(0.15, vol));
				events.death(e.x, e.y, e.z, e.kind);
			}
		});
		for (const [id, av] of this.avatars) {
			if (seen.has(id)) continue;
			this.group.remove(av.mesh);
			av.material.dispose();
			this.avatars.delete(id);
		}
	}

	private tintAvatar(av: Avatar): void {
		if (!this.lightRef) return;
		const rgb: [number, number, number] = [0.5, 0.5, 0.5];
		sampleLight(this.lightRef.light, this.lightRef.world, av.x, av.y + 28, av.z, rgb);
		const boost = 3.0;
		this.tmpColor.setRGB(
			Math.min(1.6, Math.max(0.35, rgb[0] * boost)),
			Math.min(1.6, Math.max(0.35, rgb[1] * boost)),
			Math.min(1.6, Math.max(0.35, rgb[2] * boost)),
		);
		av.material.color.copy(this.tmpColor);
	}

	update(dt: number, now: number, cameraPos: THREE.Vector3, events: MonsterEvents): void {
		for (const av of this.avatars.values()) {
			const dist = Math.hypot(av.x - cameraPos.x, av.y - cameraPos.y, av.z - cameraPos.z);
			const visible = dist < 2600;
			av.mesh.visible = visible;
			if (!visible) continue;
			const def = av.model.def;
			const frames = av.model.frames;
			av.animTime += dt;

			// idle growls occasionally
			if (!av.dead && av.anim === 0 && now >= av.idleSoundAt) {
				av.idleSoundAt = now + 7000 + Math.random() * 9000;
				if (def.sounds.idle.length > 0 && dist < 1100) {
					const vol = Math.pow(Math.max(0, 1 - dist / 1300), 1.5) * 0.4;
					if (vol > 0.02) events.sound(def.sounds.idle[Math.floor(Math.random() * def.sounds.idle.length)], av.x, av.y + def.eyeHeight, av.z, vol);
				}
			}

			// frame selection
			let frame = frames.idle[0];
			if (av.dead) {
				const seq = frames.death;
				const dur = Math.max(0.35, seq.length * 0.055);
				const idx = Math.min(seq.length - 1, Math.floor((av.animTime / dur) * seq.length));
				frame = seq[idx];
			} else if (av.anim === 2) {
				const seq = frames.attack;
				const dur = 0.36;
				const idx = Math.min(seq.length - 1, Math.floor((av.animTime / dur) * seq.length));
				frame = seq[idx];
			} else if (av.anim === 3) {
				const seq = frames.pain;
				const idx = Math.min(seq.length - 1, Math.floor((av.animTime / 0.26) * seq.length));
				frame = seq[idx];
			} else if (av.anim === 1) {
				const seq = frames.walk;
				const idx = Math.floor(av.animTime * (def.id === "dog" ? 11 : 8)) % seq.length;
				frame = seq[idx];
			} else {
				const seq = frames.idle;
				const idx = Math.floor(av.animTime * 2.6) % seq.length;
				frame = seq[idx];
			}
			if (frame !== av.currentFrame) {
				av.currentFrame = frame;
				av.mesh.geometry = av.model.mdl.frameGeometry(frame);
			}
		}
	}

	/** Smooth the avatar transforms toward the latest replicated targets (call every frame). */
	smooth(dt: number, targets: { forEach: (cb: (value: EnemyTarget, key: string) => void) => void }): void {
		const k = 1 - Math.exp(-14 * dt);
		const yawK = 1 - Math.exp(-10 * dt);
		targets.forEach((e, id) => {
			const av = this.avatars.get(id);
			if (!av) return;
			av.x += (e.x - av.x) * k;
			av.y += (e.y - av.y) * k;
			av.z += (e.z - av.z) * k;
			let dy = e.yaw - av.yaw;
			while (dy > Math.PI) dy -= Math.PI * 2;
			while (dy < -Math.PI) dy += Math.PI * 2;
			av.yaw += dy * yawK;
			av.mesh.position.set(av.x, av.y, av.z);
			// MDL faces +X in engine space; rotate so it faces its yaw (forward = -sin, -cos)
			av.mesh.rotation.y = av.yaw + Math.PI / 2;
			const tnow = performance.now();
			if (tnow - av.tintAt > 1500) {
				av.tintAt = tnow;
				this.tintAvatar(av);
			}
		});
	}

	get count(): number {
		return this.avatars.size;
	}

	/** Snapshot of avatar positions/kinds for tests/debug. */
	debugList(): Array<{ id: string; kind: number; x: number; y: number; z: number; dead: boolean; anim: number }> {
		return [...this.avatars.values()].map((a) => ({ id: a.id, kind: a.kind, x: Math.round(a.x), y: Math.round(a.y), z: Math.round(a.z), dead: a.dead, anim: a.anim }));
	}
}
