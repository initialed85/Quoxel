import * as THREE from "three";
import { PLAYER_EYE_HEIGHT, PLAYER_EYE_HEIGHT_DUCK, SPAWN_POINT } from "../../shared/constants";
import { createPlayerState, stepPlayer, type PlayerInput, type PlayerMoveState } from "../../shared/player/movement";
import { carveRadiusForVoxelSize, carveSphere, craterCentreWorld, decodeRemoved, type RemovedVoxel } from "../../shared/voxel/carve";
import { raycastVoxel } from "../../shared/voxel/raycast";
import { generateRoom, type VoxelWorld } from "../../shared/voxel/world";
import type { Q1MapMeta } from "../../shared/q1/format";
import { loadQ1Pack } from "../../shared/q1/load";
import {
	EDIT_KIND_EXPLOSION,
	EDIT_KIND_HITSCAN,
	EDIT_KIND_LIGHTNING,
	type EditHit,
	type EditMessage,
	type ShotMessage,
} from "../../shared/net/schema";
import { WEAPONS, radiusVoxelsFor, type WeaponDef } from "../../shared/weapons";
import { AudioFx } from "./audio";
import { Engine } from "./engine";
import { Fx } from "./fx";
import { meshChunk } from "./mesher";
import { Net } from "./net";
import { RemotePlayers } from "./remotePlayers";
import { createAtlasTexture, createMuzzleTexture, createParticleTexture } from "./textures";
import { WorldView } from "./worldView";
import { createArrayMaterial } from "./q1/material";
import { meshChunkQ1, type Q1MeshConfig } from "./q1/q1Mesher";
import { ItemEntities } from "./q1/items";
import { parseMdl } from "./q1/mdl";
import { WeaponView } from "./q1/viewmodel";
import { ProjectileView } from "./q1/projectiles";
import { MonsterView, type MonsterEvents } from "./q1/monsters";

const SENSITIVITY = 0.0022;
const FIXED_STEP = 1 / 120;
const Q1_BASE = "/q1";
const RELOAD_MS = 1150;

// ---------- DOM ----------
const canvas = document.getElementById("game") as HTMLCanvasElement;
const overlay = document.getElementById("overlay") as HTMLDivElement;
const hud = document.getElementById("hud") as HTMLDivElement;
const crosshair = document.getElementById("crosshair") as HTMLDivElement;
const fpsEl = document.getElementById("fps") as HTMLSpanElement;
const posEl = document.getElementById("pos") as HTMLSpanElement;
const netDot = document.getElementById("net-dot") as HTMLSpanElement;
const netStatusEl = document.getElementById("net-status") as HTMLSpanElement;
const netPlayersEl = document.getElementById("net-players") as HTMLSpanElement;
const ammoEl = document.getElementById("ammo-count") as HTMLDivElement;
const healthEl = document.getElementById("health-val") as HTMLDivElement;
const damageFlashEl = document.getElementById("damage-flash") as HTMLDivElement;
const deathOverlayEl = document.getElementById("death-overlay") as HTMLDivElement;
const weaponNameEl = document.getElementById("weapon-name") as HTMLDivElement;
const weaponsEl = document.getElementById("weapons") as HTMLDivElement;
const overlayStatus = document.getElementById("overlay-status") as HTMLSpanElement;

// ---------- engine / shared bits ----------
const engine = new Engine(canvas);
const particleTex = createParticleTexture();
const muzzleTex = createMuzzleTexture();
const fx = new Fx(engine.scene, particleTex, muzzleTex);
const audio = new AudioFx();
const remote = new RemotePlayers(engine.scene, muzzleTex);
const net = new Net();

// ---------- state filled by boot() ----------
let world: VoxelWorld;
let view: WorldView;
let weaponView!: WeaponView;
let projectiles!: ProjectileView;
let items: ItemEntities | null = null;
let monsters!: MonsterView;
let mapName = "e1m1";
let mapMeta: Q1MapMeta | null = null;
let carveRadius = 2.5;
let player: PlayerMoveState;
let isLazyWorld = false;

const keys = new Set<string>();
let firing = false;
let started = false;
let paused = false;
let currentWeapon = 0;
let lastWeapon = 0;
let lastShotAt = -1e9;
const ammo: number[] = WEAPONS.map((w) => w.ammoMax);
const reloadUntil: number[] = WEAPONS.map(() => 0);
let lookDx = 0;
let lookDy = 0;
let eyeHeight = PLAYER_EYE_HEIGHT;
let bobPhase = 0;
let landKick = 0;
let viewKick = 0;
let stepTimer = 0;
let moveSendTimer = 0;
let crosshairResetTimer = 0;
let hitMarkerTimer = 0;
let myHealth = 100;
let isDead = false;
let damageFlashTimer = 0;
const tmpVecA = new THREE.Vector3();

const monsterEvents: MonsterEvents = {
	sound: (key, x, y, z, volume) => {
		tmpVecA.set(x, y, z);
		const d = engine.camera.position.distanceTo(tmpVecA);
		const att = Math.pow(Math.max(0, 1 - d / 2600), 1.4);
		if (att > 0.02 && volume > 0.01) audio.playSample(key, Math.min(1, volume * att * 1.6), 0.94 + Math.random() * 0.12);
	},
	death: (x, y, z) => {
		fx.spawnSparks(x, y + 22, z, { x: 0, y: 0.6, z: 0 }, 26, [0.62, 0.1, 0.07], 280, 0.65);
		fx.spawnSparks(x, y + 18, z, { x: 0, y: 0.7, z: 0 }, 12, [0.4, 0.35, 0.3], 140, 1.0);
	},
};

// ---------- HUD helpers ----------
function buildWeaponStrip(): void {
	weaponsEl.innerHTML = "";
	WEAPONS.forEach((w, i) => {
		const el = document.createElement("div");
		el.className = "wslot";
		el.dataset.i = String(i);
		el.innerHTML = `<b>${w.slot}</b>${w.short}`;
		weaponsEl.appendChild(el);
	});
}

function refreshWeaponHud(now: number): void {
	const def = WEAPONS[currentWeapon];
	weaponNameEl.textContent = def.name;
	const infinite = def.ammoMax <= 0;
	const reloading = !infinite && ammo[currentWeapon] <= 0 && now < reloadUntil[currentWeapon];
	ammoEl.textContent = infinite ? "∞" : reloading ? "··" : `${ammo[currentWeapon]}`;
	ammoEl.classList.toggle("low", !infinite && (reloading || ammo[currentWeapon] <= 6));
	const slots = weaponsEl.children;
	for (let i = 0; i < slots.length; i++) slots[i].classList.toggle("active", i === currentWeapon);
}

function selectWeapon(index: number): void {
	const next = Math.max(0, Math.min(WEAPONS.length - 1, index));
	if (next === currentWeapon) return;
	lastWeapon = currentWeapon;
	currentWeapon = next;
	weaponView.setWeapon(currentWeapon);
	// brief switch delay so you don't insta-fire the new gun on the same click
	lastShotAt = performance.now() - WEAPONS[currentWeapon].cooldownMs + 220;
	audio.playSample("lock4", 0.3, 1.35);
	refreshWeaponHud(performance.now());
}

// ---------- input ----------
function setOverlayVisible(visible: boolean): void {
	overlay.classList.toggle("hidden", !visible);
	hud.classList.toggle("hidden", visible || !started);
}

function beginPlay(): void {
	audio.init();
	started = true;
	paused = false;
	setOverlayVisible(false);
	refreshWeaponHud(performance.now());
	try {
		const maybePromise = canvas.requestPointerLock?.() as unknown as Promise<void> | undefined;
		maybePromise?.catch?.(() => {});
	} catch {
		// headless / unsupported: keep playing without mouse capture
	}
}

function bindInput(): void {
	overlay.addEventListener("click", beginPlay);

	document.addEventListener("pointerlockchange", () => {
		if (document.pointerLockElement === canvas) {
			if (started && paused) {
				paused = false;
				setOverlayVisible(false);
			}
		} else if (started && !paused) {
			paused = true;
			firing = false;
			keys.clear();
			setOverlayVisible(true);
			overlayStatus.textContent = "paused · click to resume";
		}
	});

	document.addEventListener("mousemove", (e) => {
		if (document.pointerLockElement !== canvas || paused) return;
		const dx = -e.movementX * SENSITIVITY;
		const dy = -e.movementY * SENSITIVITY;
		player.yaw += dx;
		player.pitch = THREE.MathUtils.clamp(player.pitch + dy, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);
		lookDx += dx;
		lookDy += dy;
	});

	document.addEventListener("mousedown", (e) => {
		if (e.button !== 0) return;
		if (document.pointerLockElement === canvas && !paused) {
			firing = true;
			audio.init();
		}
	});
	document.addEventListener("mouseup", (e) => {
		if (e.button === 0) firing = false;
	});
	document.addEventListener("contextmenu", (e) => e.preventDefault());
	document.addEventListener(
		"wheel",
		(e) => {
			if (document.pointerLockElement !== canvas || paused) return;
			const dir = e.deltaY > 0 ? 1 : WEAPONS.length - 1;
			selectWeapon((currentWeapon + dir) % WEAPONS.length);
		},
		{ passive: true },
	);

	window.addEventListener("keydown", (e) => {
		if (e.code === "KeyM") {
			audio.init();
			audio.setEnabled(!audio.isEnabled);
			return;
		}
		if (!started || paused) return;
		if (e.code.startsWith("Digit")) {
			const n = Number(e.code.slice(5));
			if (n >= 1 && n <= WEAPONS.length) {
				selectWeapon(n - 1);
				e.preventDefault();
				return;
			}
		}
		if (e.code === "KeyQ") {
			selectWeapon(lastWeapon);
			e.preventDefault();
			return;
		}
		keys.add(e.code);
		if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"].includes(e.code)) e.preventDefault();
	});
	window.addEventListener("keyup", (e) => {
		keys.delete(e.code);
	});
	window.addEventListener("blur", () => {
		keys.clear();
		firing = false;
	});
}

// ---------- shooting ----------
function currentForward(): THREE.Vector3 {
	return new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(player.pitch, player.yaw, 0, "YXZ"));
}

function currentEye(): THREE.Vector3 {
	return new THREE.Vector3(player.x, player.y + eyeHeight, player.z);
}

function pulseCrosshair(fired: boolean, hit: boolean): void {
	if (fired) {
		crosshair.classList.add("fire");
		crosshairResetTimer = 0.09;
	}
	if (hit) {
		crosshair.classList.add("hit");
		hitMarkerTimer = 0.13;
	}
}

/** Random direction inside a cone of half-angle `cone` around `fwd`. */
function spreadDirection(fwd: THREE.Vector3, cone: number): THREE.Vector3 {
	if (cone <= 0) return fwd.clone();
	const up = Math.abs(fwd.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
	const right = new THREE.Vector3().crossVectors(fwd, up).normalize();
	const upv = new THREE.Vector3().crossVectors(right, fwd).normalize();
	const r = Math.sqrt(Math.random()) * Math.tan(cone);
	const a = Math.random() * Math.PI * 2;
	return fwd
		.clone()
		.addScaledVector(right, Math.cos(a) * r)
		.addScaledVector(upv, Math.sin(a) * r)
		.normalize();
}

function doShoot(): void {
	if (isDead) return;
	const def = WEAPONS[currentWeapon];
	const origin = currentEye();
	const forward = currentForward();

	weaponView.fire();
	// sound: Quake WAV if available, else synth fallback
	if (!audio.playSample(def.fireSound, def.fireVolume, 0.95 + Math.random() * 0.1)) {
		if (def.kind === "hitscan" || def.kind === "lightning") audio.fire(def.fireVolume);
	}
	if (def.pumpSound) audio.playSample(def.pumpSound.key, def.pumpSound.volume, 1, def.pumpSound.delay);
	engine.addShake(def.shake);
	engine.flash(def.flash * 1.35, def.flash * 0.95, def.flash * 0.55, 16);
	viewKick += def.recoil * 0.022;
	pulseCrosshair(true, false);

	if (def.ammoMax > 0) {
		ammo[currentWeapon]--;
		if (ammo[currentWeapon] <= 0) reloadUntil[currentWeapon] = performance.now() + RELOAD_MS;
	}

	const rays: number[] = [];
	const count = def.kind === "hitscan" ? def.pellets : 1;
	for (let i = 0; i < count; i++) {
		const d = def.spread > 0 ? spreadDirection(forward, def.spread) : forward;
		rays.push(d.x, d.y, d.z);
	}

	const sent = net.sendFire({ weapon: currentWeapon, ox: origin.x, oy: origin.y, oz: origin.z, rays });
	if (!sent) localFireFallback(def, origin, rays);
}

/** Offline fallback: apply the shot locally with the same visuals as a server edit. */
function localFireFallback(def: WeaponDef, origin: THREE.Vector3, rays: number[]): void {
	const removed: RemovedVoxel[] = [];
	const hits: EditHit[] = [];
	let kind: 0 | 1 | 2 = def.kind === "lightning" ? EDIT_KIND_LIGHTNING : EDIT_KIND_HITSCAN;
	const radiusUnits = def.kind === "projectile" ? (def.projectile?.radiusUnits ?? def.carveUnits) : def.carveUnits;
	const radiusVoxels = radiusVoxelsFor(radiusUnits, world.voxelSize);
	const rayCount = def.kind === "hitscan" ? def.pellets : 1;
	for (let i = 0; i < rayCount; i++) {
		const dx = rays[i * 3];
		const dy = rays[i * 3 + 1];
		const dz = rays[i * 3 + 2];
		const maxRange = def.range ?? 4096;
		const hit = raycastVoxel(world, origin.x, origin.y, origin.z, dx, dy, dz, maxRange);
		if (hit) {
			const hx = origin.x + dx * hit.t;
			const hy = origin.y + dy * hit.t;
			const hz = origin.z + dz * hit.t;
			const centre = craterCentreWorld(world, hit, radiusVoxels);
			carveSphere(world, centre[0], centre[1], centre[2], radiusVoxels, removed);
			hits.push({ hx, hy, hz, nx: hit.nx, ny: hit.ny, nz: hit.nz });
		} else {
			hits.push({ hx: origin.x + dx * maxRange, hy: origin.y + dy * maxRange, hz: origin.z + dz * maxRange, nx: 0, ny: 0, nz: 0 });
		}
	}
	if (def.kind === "projectile" && def.projectile?.explosion && hits.length > 0) kind = EDIT_KIND_EXPLOSION;
	applyEditMessage({
		shooter: net.mySessionId || "local",
		weapon: WEAPONS.indexOf(def),
		kind,
		ox: origin.x,
		oy: origin.y,
		oz: origin.z,
		hits,
		edits: removed.flatMap((v) => [v.x, v.y, v.z, v.type]),
	});
}

function applyEditMessage(msg: EditMessage): void {
	const def = WEAPONS[msg.weapon] ?? WEAPONS[0];
	const removed = decodeRemoved(msg.edits);
	const isMe = msg.shooter === net.mySessionId;
	const origin = new THREE.Vector3(msg.ox, msg.oy, msg.oz);
	const muzzle = new THREE.Vector3();
	if (isMe) {
		weaponView.getMuzzleWorld(muzzle);
	} else {
		const rm = remote.getMuzzleWorld(msg.shooter, muzzle);
		if (!rm) muzzle.copy(origin);
	}

	if (msg.projId) projectiles.remove(msg.projId);
	if (removed.length > 0) view.applyAndRebuild(removed);

	if (msg.kind === EDIT_KIND_EXPLOSION) {
		const hit = msg.hits[0];
		if (!hit) return;
		const centre = new THREE.Vector3(hit.hx, hit.hy, hit.hz);
		if (removed.length > 0) {
			fx.spawnDebris(removed, new THREE.Vector3(0, 0.35, 0), hit.hx, hit.hy, hit.hz, 190);
			fx.spawnSparks(hit.hx, hit.hy, hit.hz, { x: hit.nx, y: hit.ny + 0.5, z: hit.nz }, 80, [1.0, 0.62, 0.25], 700, 0.9);
			fx.spawnSparks(hit.hx, hit.hy, hit.hz, { x: 0, y: 1, z: 0 }, 40, [0.46, 0.43, 0.4], 380, 1.5);
			fx.flashImpact(hit.hx, hit.hy, hit.hz, 3200);
			fx.addFireball(hit.hx, hit.hy, hit.hz, (def.projectile?.radiusUnits ?? 28) * 0.8, 0.34);
		}
		const dist = engine.camera.position.distanceTo(centre);
		const atten = Math.max(0, 1 - dist / 2600);
		if (isMe || atten > 0.02) {
			audio.playSample("r_exp3", (isMe ? 1 : Math.pow(atten, 1.3)) * 0.95, 0.88 + Math.random() * 0.22);
			engine.addShake(isMe ? 0.85 : Math.min(0.75, Math.pow(atten, 1.5) * 0.9));
			const f = isMe ? 1 : Math.pow(atten, 2) * 0.5;
			engine.flash(0.07 * f, 0.05 * f, 0.022 * f, 11);
		}
		if (isMe) {
			pulseCrosshair(false, removed.length > 0 || (msg.enemyHits ?? 0) > 0);
			if ((msg.enemyHits ?? 0) > 0) audio.playSample("h2ohit1", 0.8, (msg.killed ?? 0) > 0 ? 0.8 : 1.05);
		}
		return;
	}

	// hitscan pellets / nails / lightning tick
	const isBeam = msg.kind === EDIT_KIND_LIGHTNING;
	for (const hit of msg.hits) {
		const hp = new THREE.Vector3(hit.hx, hit.hy, hit.hz);
		if (isBeam) {
			fx.addBeam(muzzle, hp, 0xa9d4ff, 0.95);
		} else {
			fx.addTracer(muzzle, hp, def.kind === "projectile" ? 0xffe0a0 : 0xffc070, 0.92, def.kind === "projectile" ? 0.5 : 0.65, 0.075);
		}
		if (removed.length > 0) {
			fx.spawnSparks(
				hit.hx + hit.nx * 2,
				hit.hy + hit.ny * 2,
				hit.hz + hit.nz * 2,
				{ x: hit.nx, y: hit.ny, z: hit.nz },
				msg.hits.length > 3 ? 5 : 12,
				isBeam ? [0.62, 0.82, 1.0] : [1.0, 0.72, 0.36],
				isBeam ? 320 : 260,
				0.4,
			);
			if (def.kind === "projectile" || isBeam) fx.flashImpact(hit.hx, hit.hy, hit.hz, 380);
		}
	}
	if (removed.length > 0 && msg.hits.length > 0) {
		const first = msg.hits[0];
		const dir = new THREE.Vector3(first.hx - origin.x, first.hy - origin.y, first.hz - origin.z);
		if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
		dir.normalize();
		fx.spawnDebris(removed, dir, first.hx, first.hy, first.hz);
	}

	if (isMe) {
		if (removed.length > 0 || (msg.enemyHits ?? 0) > 0) {
			pulseCrosshair(false, true);
			if ((msg.enemyHits ?? 0) > 0) audio.playSample("h2ohit1", 0.8, (msg.killed ?? 0) > 0 ? 0.8 : 1.05);
			else if (def.hitSound) audio.playSample(def.hitSound, 0.85, 0.95 + Math.random() * 0.15);
			else if (def.kind === "hitscan") audio.impact(0.5);
			if (def.kind === "hitscan") engine.addShake(0.1);
		}
	} else {
		const dist = engine.camera.position.distanceTo(origin);
		const vol = Math.max(0, 1 - dist / 2600);
		if (vol > 0.02) {
			if (def.kind !== "projectile") audio.playSample(def.fireSound, Math.pow(vol, 1.4) * def.fireVolume);
			remote.flashMuzzle(msg.shooter);
			fx.flashMuzzle(muzzle.x, muzzle.y, muzzle.z, 420, Math.max(0.15, Math.pow(vol, 1.4)));
		}
	}
}

function handleShot(msg: ShotMessage): void {
	projectiles.spawn(
		msg.id,
		msg.weapon,
		msg.ox + msg.dx * 10,
		msg.oy + msg.dy * 10,
		msg.oz + msg.dz * 10,
		msg.dx,
		msg.dy,
		msg.dz,
	);
	const isMe = msg.shooter === net.mySessionId;
	if (isMe) return;
	const def = WEAPONS[msg.weapon];
	const origin = new THREE.Vector3(msg.ox, msg.oy, msg.oz);
	const dist = engine.camera.position.distanceTo(origin);
	const vol = Math.max(0, 1 - dist / 2600);
	if (vol > 0.02 && def) {
		audio.playSample(def.fireSound, Math.pow(vol, 1.4) * def.fireVolume);
		remote.flashMuzzle(msg.shooter);
		const muzzle = remote.getMuzzleWorld(msg.shooter, new THREE.Vector3()) ?? origin;
		fx.flashMuzzle(muzzle.x, muzzle.y, muzzle.z, 420, Math.max(0.15, Math.pow(vol, 1.4)));
	}
}

// ---------- network ----------
function bindNet(): void {
	net.onStatus = (status) => {
		netDot.className = status === "connected" ? "online" : status === "offline" || status === "disconnected" ? "offline" : "";
		netStatusEl.textContent = status === "connected" ? "online" : status === "connecting" ? "connecting" : "solo";
		if (!started) {
			overlayStatus.textContent =
				status === "connected"
					? "connected · arena ready"
					: status === "connecting"
						? "connecting to arena…"
						: "arena unreachable · solo mode";
		}
	};

	net.onState = (state) => {
		remote.sync(state.players as unknown as { forEach: (cb: (value: never, key: string) => void) => void }, net.mySessionId);
		const players = state.players as unknown as { get?: (key: string) => { health: number } | undefined; forEach: (cb: (v: never) => void) => void };
		const me = players.get?.(net.mySessionId);
		if (me && typeof me.health === "number") {
			const hp = Math.round(me.health);
			if (hp < myHealth && hp > 0) {
				engine.flash(0.09, 0.012, 0.012, 9);
				engine.addShake(0.25);
				audio.playSample("pain1", 0.7, 0.95 + Math.random() * 0.1);
				damageFlashEl.classList.remove("hit");
				void damageFlashEl.offsetWidth;
				damageFlashEl.classList.add("hit");
				damageFlashTimer = 0.18;
			} else if (hp <= 0 && myHealth > 0) {
				engine.flash(0.14, 0.01, 0.01, 6);
				engine.addShake(0.5);
			}
			myHealth = hp;
			healthEl.textContent = `${hp}`;
			healthEl.classList.toggle("low", hp <= 25);
			if (hp <= 0 && !isDead) {
				isDead = true;
				firing = false;
				keys.clear();
				deathOverlayEl.classList.remove("hidden");
			}
		}
		const enemies = state.enemies as unknown as { forEach: (cb: (value: never, key: string) => void) => void } | undefined;
		if (enemies && monsters) {
			monsters.sync(enemies, monsterEvents, engine.camera.position, performance.now());
		}
	};

	net.onEdit = (msg: EditMessage) => applyEditMessage(msg);
	net.onShot = (msg: ShotMessage) => handleShot(msg);
	net.onEnemyShot = (msg) => {
		const muzzle = new THREE.Vector3(msg.ox, msg.oy, msg.oz);
		const dist = engine.camera.position.distanceTo(muzzle);
		const vol = Math.max(0, 1 - dist / 2600);
		if (vol > 0.02) fx.flashMuzzle(msg.ox, msg.oy, msg.oz, 380, Math.max(0.15, Math.pow(vol, 1.4)));
		for (const hit of msg.hits) {
			const hp = new THREE.Vector3(hit.hx, hit.hy, hit.hz);
			fx.addTracer(muzzle, hp, 0xffd0a0, 0.85, 0.55, 0.075);
			if (hit.nx !== 0 || hit.ny !== 0 || hit.nz !== 0) {
				fx.spawnSparks(hit.hx + hit.nx * 2, hit.hy + hit.ny * 2, hit.hz + hit.nz * 2, { x: hit.nx, y: hit.ny, z: hit.nz }, 6, [1.0, 0.72, 0.36], 240, 0.35);
			}
		}
	};
	net.onRespawn = (msg) => {
		player.x = msg.x;
		player.y = msg.y;
		player.z = msg.z;
		player.yaw = msg.yaw;
		player.vx = player.vy = player.vz = 0;
		player.pitch = 0;
		isDead = false;
		myHealth = 100;
		deathOverlayEl.classList.add("hidden");
		firing = false;
	};
}

// ---------- map loading ----------
async function fetchBytes(rel: string): Promise<Uint8Array> {
	const resp = await fetch(`${Q1_BASE}/${rel}`);
	if (!resp.ok) throw new Error(`failed to fetch ${rel}: ${resp.status}`);
	return new Uint8Array(await resp.arrayBuffer());
}

function buildArena(): void {
	const atlas = createAtlasTexture(engine.renderer);
	world = generateRoom();
	const solidMat = new THREE.MeshStandardMaterial({ map: atlas, roughness: 0.88, metalness: 0.06, vertexColors: true });
	const lightMat = new THREE.MeshBasicMaterial({ map: atlas, vertexColors: true, color: 0xffffff, fog: false });
	view = new WorldView(world, (kind) => (kind === "solid" ? solidMat : lightMat), (w, cx, cy, cz) => meshChunk(w, cx, cy, cz));
	engine.scene.add(view.group);
	engine.setWorldLightMode("arena");
	player = createPlayerState(SPAWN_POINT.x, SPAWN_POINT.y, SPAWN_POINT.z, 0);
	carveRadius = carveRadiusForVoxelSize(world.voxelSize);
	mapName = "arena";
}

async function buildQ1(name: string): Promise<void> {
	overlayStatus.textContent = "loading quake map…";
	const readJson = async (rel: string): Promise<Q1MapMeta> => {
		const resp = await fetch(`${Q1_BASE}/${rel}`);
		if (!resp.ok) throw new Error(`failed to fetch ${rel}: ${resp.status}`);
		return (await resp.json()) as Q1MapMeta;
	};
	const pack = await loadQ1Pack(name, readJson, fetchBytes);
	world = pack.binary.world;
	const light = pack.binary.light;
	mapMeta = pack.meta;

	let maxLayer = 0;
	for (const t of pack.meta.textures) maxLayer = Math.max(maxLayer, t.layer);
	const texW = new Float32Array(maxLayer + 1).fill(64);
	const texH = new Float32Array(maxLayer + 1).fill(64);
	for (const t of pack.meta.textures) {
		texW[t.layer] = t.w;
		texH[t.layer] = t.h;
	}
	const cfg: Q1MeshConfig = { texW, texH, light, lightBoost: 3.8, skyLayers: pack.meta.skyLayers ?? [] };

	const material = createArrayMaterial(pack.atlas, { anisotropy: engine.renderer.capabilities.getMaxAnisotropy() });
	view = new WorldView(world, () => material, (w, cx, cy, cz) => meshChunkQ1(w, cfg, cx, cy, cz), { lazyRadiusChunks: 3 });
	engine.scene.add(view.group);
	engine.setWorldLightMode("unlit");
	engine.scene.fog = new THREE.FogExp2(0x0b0f16, 0.00085);
	isLazyWorld = true;

	// debris colours = average colour of each texture layer
	const layerCount = pack.atlas.layers;
	const sums = new Float64Array(layerCount * 3);
	const size = pack.atlas.size;
	const data = pack.atlas.data;
	for (let l = 0; l < layerCount; l++) {
		const base = l * size * size * 4;
		for (let i = 0; i < size * size; i++) {
			const o = base + i * 4;
			sums[l * 3] += data[o];
			sums[l * 3 + 1] += data[o + 1];
			sums[l * 3 + 2] += data[o + 2];
		}
	}
	const n = size * size;
	const layerColours: Array<[number, number, number]> = [];
	for (let l = 0; l < layerCount; l++) {
		layerColours.push([sums[l * 3] / n / 255, sums[l * 3 + 1] / n / 255, sums[l * 3 + 2] / n / 255]);
	}
	fx.voxelColours = (type: number) => layerColours[type - 1] ?? [0.5, 0.47, 0.42];

	items = await ItemEntities.load(engine.scene, pack.meta, world, light, fetchBytes);
	monsters.setLight(light, world);
	void audio.loadQuakeSamples(Q1_BASE);

	// real Quake ranger model for remote players
	try {
		const [palette, playerMdlBytes] = await Promise.all([fetchBytes("palette.lmp"), fetchBytes("mdl/player.mdl")]);
		remote.setPlayerMdl(parseMdl(playerMdlBytes, palette.subarray(0, 768)));
	} catch (err) {
		console.warn("[q1] failed to load player.mdl, keeping blocky rangers", err);
	}

	const spawn = pack.meta.spawn;
	player = createPlayerState(spawn[0], spawn[1], spawn[2], pack.meta.spawnYaw);
	carveRadius = carveRadiusForVoxelSize(world.voxelSize);
	mapName = name;
	view.setFocus(player.x, player.y, player.z);
}

// ---------- main loop ----------
let accumulator = 0;
let lastTime = performance.now();
let fpsSmooth = 60;
let hudTimer = 0;
let elapsed = 0;

function frame(now: number): void {
	requestAnimationFrame(frame);
	const frameDt = Math.min(0.05, (now - lastTime) / 1000);
	lastTime = now;
	fpsSmooth += (1 / Math.max(1e-3, frameDt) - fpsSmooth) * 0.05;

	const active = started && !paused;
	const dt = active ? frameDt : 0;
	elapsed += frameDt;

	if (active) {
		const input: PlayerInput = {
			forward: (keys.has("KeyW") || keys.has("ArrowUp") ? 1 : 0) - (keys.has("KeyS") || keys.has("ArrowDown") ? 1 : 0),
			right: (keys.has("KeyD") ? 1 : 0) - (keys.has("KeyA") ? 1 : 0),
			jump: keys.has("Space"),
			duck: keys.has("ShiftLeft") || keys.has("ControlLeft") || keys.has("KeyC"),
			yaw: player.yaw,
		};

		accumulator += dt;
		let steps = 0;
		while (accumulator >= FIXED_STEP && steps < 10) {
			const prevVy = player.vy;
			const wasOnGround = player.onGround;
			stepPlayer(world, player, input, FIXED_STEP);
			if (player.jumping) audio.jump();
			if (!wasOnGround && player.onGround && prevVy < -140) {
				audio.land();
				landKick = -Math.min(7, Math.abs(prevVy) * 0.04);
			}
			accumulator -= FIXED_STEP;
			steps++;
		}
		if (steps === 10) accumulator = 0;

		// footsteps
		if (player.onGround && player.horizontalSpeed > 70) {
			stepTimer -= dt;
			if (stepTimer <= 0) {
				audio.step();
				stepTimer = THREE.MathUtils.clamp(0.44 - player.horizontalSpeed * 0.0007, 0.24, 0.42);
			}
		} else {
			stepTimer = 0;
		}

		// weapon cadence / reload
		const def = WEAPONS[currentWeapon];
		const infinite = def.ammoMax <= 0;
		const reloading = infinite ? false : ammo[currentWeapon] <= 0 && now < reloadUntil[currentWeapon];
		if (!infinite && ammo[currentWeapon] <= 0 && now >= reloadUntil[currentWeapon]) {
			ammo[currentWeapon] = def.ammoMax;
			reloadUntil[currentWeapon] = 0;
		}
		if (firing && !isDead && !reloading && now - lastShotAt >= def.cooldownMs) {
			lastShotAt = now;
			doShoot();
		}

		// network state send
		moveSendTimer += dt;
		if (moveSendTimer >= 0.05) {
			moveSendTimer = 0;
			net.sendMove({
				x: player.x,
				y: player.y,
				z: player.z,
				yaw: player.yaw,
				pitch: player.pitch,
				duck: player.duck,
				moving: player.onGround && player.horizontalSpeed > 25,
				onGround: player.onGround,
				weapon: currentWeapon,
			});
		}

		// viewmodel pose
		weaponView.update(dt, {
			speed: player.horizontalSpeed,
			onGround: player.onGround,
			lookDx,
			lookDy,
		});
		lookDx = 0;
		lookDy = 0;

		// camera
		const targetEye = player.duck ? PLAYER_EYE_HEIGHT_DUCK : PLAYER_EYE_HEIGHT;
		eyeHeight += (targetEye - eyeHeight) * Math.min(1, dt * 14);
		const speedAmp = player.onGround ? Math.min(1, player.horizontalSpeed / 320) : 0;
		if (player.onGround && player.horizontalSpeed > 30) bobPhase += dt * (4.2 + player.horizontalSpeed * 0.03);
		const bobY = Math.sin(bobPhase * 2) * 1.0 * speedAmp;
		const bobX = Math.cos(bobPhase) * 0.7 * speedAmp;
		landKick += (0 - landKick) * Math.min(1, dt * 10);
		viewKick *= Math.exp(-9 * dt);
		const strafe = input.right;
		const roll = -strafe * 0.013 + Math.sin(bobPhase) * 0.0035 * speedAmp;

		engine.camera.position.set(player.x + bobX, player.y + eyeHeight + bobY + landKick, player.z);
		engine.camera.rotation.set(player.pitch + viewKick, player.yaw, roll);

		if (isLazyWorld) view.setFocus(player.x, player.y, player.z);
		fx.update(dt, world);
		projectiles.update(dt, world);
		remote.update(dt);
		items?.update(elapsed, engine.camera.position);
		const enemiesState = (net.room?.state as { enemies?: unknown } | undefined)?.enemies as
			| { forEach: (cb: (value: never, key: string) => void) => void }
			| undefined;
		if (enemiesState && monsters) {
			monsters.smooth(dt, enemiesState);
			monsters.update(dt, now, engine.camera.position, monsterEvents);
		}
		if (damageFlashTimer > 0) {
			damageFlashTimer -= dt;
			if (damageFlashTimer <= 0) damageFlashEl.classList.remove("hit");
		}

		if (crosshairResetTimer > 0) {
			crosshairResetTimer -= dt;
			if (crosshairResetTimer <= 0) crosshair.classList.remove("fire");
		}
		if (hitMarkerTimer > 0) {
			hitMarkerTimer -= dt;
			if (hitMarkerTimer <= 0) crosshair.classList.remove("hit");
		}

		hudTimer += dt;
		if (hudTimer >= 0.25) {
			hudTimer = 0;
			fpsEl.textContent = `${Math.round(fpsSmooth)}`;
			posEl.textContent = `${Math.round(player.x)}, ${Math.round(player.y)}, ${Math.round(player.z)}`;
			netPlayersEl.textContent = `${net.playerCount}`;
			if (net.status === "connected") {
				netStatusEl.textContent = net.latencyMs ? `online ${Math.round(net.latencyMs)}ms` : "online";
			}
			refreshWeaponHud(now);
		}
	} else if (!started) {
		engine.camera.position.set(player.x, player.y + eyeHeight, player.z);
		engine.camera.rotation.set(player.pitch, player.yaw + Math.sin(performance.now() * 0.0002) * 0.3, 0);
		remote.update(0);
		items?.update(elapsed, engine.camera.position);
		if (isLazyWorld) view.setFocus(player.x, player.y, player.z);
	}

	engine.render(active ? dt : 0);
}

// ---------- boot ----------
async function boot(): Promise<void> {
	bindInput();
	bindNet();
	buildWeaponStrip();

	const params = new URLSearchParams(location.search);
	const wantArena = params.get("map") === "arena";
	setOverlayVisible(true);
	overlayStatus.textContent = "loading map…";

	// weapons + projectile visuals load from the q1 asset dir regardless of map
	try {
		weaponView = await WeaponView.load(engine.camera, muzzleTex, fetchBytes);
	} catch (err) {
		console.warn("[boot] failed to load view models, using fallback gun", err);
		weaponView = new WeaponView(engine.camera, [], muzzleTex);
	}
	try {
		projectiles = await ProjectileView.load(engine.scene, fetchBytes);
	} catch (err) {
		console.warn("[boot] failed to load projectile models", err);
		projectiles = new ProjectileView();
		engine.scene.add(projectiles.group);
	}
	try {
		monsters = await MonsterView.load(engine.scene, fetchBytes);
	} catch (err) {
		console.warn("[boot] failed to load monster models", err);
		monsters = new MonsterView();
		engine.scene.add(monsters.group);
	}
	weaponView.setWeapon(currentWeapon);

	try {
		if (wantArena) {
			buildArena();
		} else {
			await buildQ1("e1m1");
		}
	} catch (err) {
		console.error("[boot] failed to load map, falling back to arena", err);
		buildArena();
	}

	eyeHeight = PLAYER_EYE_HEIGHT;
	engine.camera.position.set(player.x, player.y + eyeHeight, player.z);
	engine.camera.rotation.set(0, player.yaw, 0);
	overlayStatus.textContent = "connecting to arena…";
	refreshWeaponHud(performance.now());

	const name =
		params.get("name") || localStorage.getItem("quoxel-name") || `ranger-${Math.floor(Math.random() * 900 + 100)}`;
	localStorage.setItem("quoxel-name", name);
	const roomName = mapName === "arena" ? "arena" : "quoxel";
	void net.connect(name, roomName);

	// debug / test hooks
	(window as unknown as { __quoxel?: unknown }).__quoxel = {
		ready: true,
		map: mapName,
		engine,
		world,
		view,
		fx,
		net,
		player,
		items,
		audio,
		weaponView,
		projectiles,
		monsters,
		meta: mapMeta,
		start: () => beginPlay(),
		shoot: () => {
			if (!started) beginPlay();
			lastShotAt = performance.now();
			doShoot();
		},
		selectWeapon: (i: number) => selectWeapon(i),
		look: (yaw: number, pitch = 0) => {
			player.yaw = yaw;
			player.pitch = pitch;
		},
		teleport: (x: number, y: number, z: number) => {
			player.x = x;
			player.y = y;
			player.z = z;
			player.vx = player.vy = player.vz = 0;
		},
		setKey: (code: string, down: boolean) => {
			if (down) keys.add(code);
			else keys.delete(code);
		},
		setFiring: (on: boolean) => {
			firing = on;
			if (on) audio.init();
		},
		voxelAt: (x: number, y: number, z: number) => world.get(x, y, z),
		enemies: () => monsters.debugList(),
		health: () => myHealth,
		hurt: (n: number) => {
			myHealth = Math.max(0, myHealth - n);
		},
		stats: () => ({
			fps: Math.round(fpsSmooth),
			map: mapName,
			pos: [Math.round(player.x * 10) / 10, Math.round(player.y * 10) / 10, Math.round(player.z * 10) / 10],
			yaw: player.yaw,
			pitch: player.pitch,
			onGround: player.onGround,
			duck: player.duck,
			chunkRebuilds: view.rebuildCount,
			loadedChunks: view.loadedChunkCount,
			debris: fx.debrisCount,
			players: net.playerCount,
			netStatus: net.status,
			sessionId: net.mySessionId,
			voxelSize: world.voxelSize,
			items: items ? mapMeta?.items.length ?? 0 : 0,
			samples: audio.loadedSamples,
			weapon: currentWeapon,
			weaponId: WEAPONS[currentWeapon].id,
			ammo: ammo[currentWeapon],
			projectiles: projectiles.count,
			monsters: monsters.count,
			health: myHealth,
			dead: isDead,
		}),
	};
	requestAnimationFrame(frame);
}

void boot();
