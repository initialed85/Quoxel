import * as THREE from "three";
import { PLAYER_EYE_HEIGHT, PLAYER_EYE_HEIGHT_DUCK, SPAWN_POINT, VOXEL_SIZE } from "../../shared/constants";
import { createPlayerState, stepPlayer, type PlayerInput, type PlayerMoveState } from "../../shared/player/movement";
import { carveRadiusForVoxelSize, carveSphere, craterCentreWorld, decodeRemoved } from "../../shared/voxel/carve";
import { raycastVoxel } from "../../shared/voxel/raycast";
import { generateRoom, type VoxelWorld } from "../../shared/voxel/world";
import type { Q1MapMeta } from "../../shared/q1/format";
import { loadQ1Pack } from "../../shared/q1/load";
import type { EditMessage } from "../../shared/net/schema";
import { AudioFx } from "./audio";
import { Engine } from "./engine";
import { Fx } from "./fx";
import { meshChunk } from "./mesher";
import { Net } from "./net";
import { RemotePlayers } from "./remotePlayers";
import { createAtlasTexture, createMuzzleTexture, createParticleTexture } from "./textures";
import { Weapon } from "./weapon";
import { WorldView } from "./worldView";
import { createArrayMaterial } from "./q1/material";
import { meshChunkQ1, type Q1MeshConfig } from "./q1/q1Mesher";
import { ItemEntities } from "./q1/items";
import { parseMdl } from "./q1/mdl";

const FIRE_INTERVAL_MS = 160;
const SENSITIVITY = 0.0022;
const FIXED_STEP = 1 / 120;
const Q1_BASE = "/q1";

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
const overlayStatus = document.getElementById("overlay-status") as HTMLSpanElement;

// ---------- engine / shared bits ----------
const engine = new Engine(canvas);
const particleTex = createParticleTexture();
const muzzleTex = createMuzzleTexture();
const fx = new Fx(engine.scene, particleTex);
const weapon = new Weapon(engine.camera, muzzleTex);
const audio = new AudioFx();
const remote = new RemotePlayers(engine.scene, muzzleTex);
const net = new Net();

// ---------- state filled by boot() ----------
let world: VoxelWorld;
let view: WorldView;
let items: ItemEntities | null = null;
let mapName = "e1m1";
let mapMeta: Q1MapMeta | null = null;
let carveRadius = 2.5;
let player: PlayerMoveState;
let isLazyWorld = false;

const keys = new Set<string>();
let firing = false;
let started = false;
let paused = false;
let lastShotAt = -1e9;
let ammo = 30;
let reloadTimer = 0;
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

	window.addEventListener("keydown", (e) => {
		if (e.code === "KeyM") {
			audio.init();
			audio.setEnabled(!audio.isEnabled);
			return;
		}
		if (!started || paused) return;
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

function localShoot(origin: THREE.Vector3, dir: THREE.Vector3, muzzle: THREE.Vector3): void {
	const hit = raycastVoxel(world, origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, 4096);
	if (!hit) {
		fx.addTracer(muzzle, origin.clone().addScaledVector(dir, 1024));
		return;
	}
	const hx = origin.x + dir.x * hit.t;
	const hy = origin.y + dir.y * hit.t;
	const hz = origin.z + dir.z * hit.t;
	const centre = craterCentreWorld(world, hit, carveRadius);
	const removed = carveSphere(world, centre[0], centre[1], centre[2], carveRadius);
	view.rebuildForEdits(removed);

	const normal = { x: hit.nx, y: hit.ny, z: hit.nz };
	fx.spawnDebris(removed, dir, hx, hy, hz);
	fx.spawnSparks(hx + hit.nx * 2, hy + hit.ny * 2, hz + hit.nz * 2, normal, Math.min(34, 12 + removed.length), [1.0, 0.72, 0.36], 300, 0.42);
	fx.spawnSparks(hx, hy, hz, normal, 12, [0.5, 0.46, 0.4], 120, 0.95);
	fx.flashImpact(hx, hy, hz, 750);
	fx.addTracer(muzzle, new THREE.Vector3(hx, hy, hz));
	audio.blast(0.9);
	audio.impact(0.8);
	engine.addShake(0.22);
	engine.flash(0.035, 0.026, 0.014, 14);
	pulseCrosshair(false, removed.length > 0);
	ammo--;
	if (ammo <= 0) reloadTimer = 1.15;
}

function doShoot(): void {
	const origin = currentEye();
	const dir = currentForward();
	const muzzle = weapon.getMuzzleWorld(new THREE.Vector3());

	weapon.fire();
	audio.fire(1);
	engine.addShake(0.3);
	engine.flash(0.07, 0.05, 0.028, 16);
	viewKick += 0.03;
	ammo--;
	if (ammo <= 0) reloadTimer = 1.15;
	pulseCrosshair(true, false);

	const sent = net.sendFire({ ox: origin.x, oy: origin.y, oz: origin.z, dx: dir.x, dy: dir.y, dz: dir.z });
	if (!sent) localShoot(origin, dir, muzzle);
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
	};

	net.onEdit = (msg: EditMessage) => {
		const removed = decodeRemoved(msg.edits);
		const isMe = msg.shooter === net.mySessionId;
		const origin = new THREE.Vector3(msg.ox, msg.oy, msg.oz);
		const hit = new THREE.Vector3(msg.hx, msg.hy, msg.hz);
		const dir = hit.clone().sub(origin);
		if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
		dir.normalize();

		const muzzle = new THREE.Vector3();
		if (isMe) {
			weapon.getMuzzleWorld(muzzle);
		} else {
			const remoteMuzzle = remote.getMuzzleWorld(msg.shooter, muzzle);
			if (!remoteMuzzle) muzzle.copy(origin);
			remote.flashMuzzle(msg.shooter);
		}

		if (removed.length > 0) {
			view.applyAndRebuild(removed);
			fx.spawnDebris(removed, dir, hit.x, hit.y, hit.z);
			fx.spawnSparks(
				hit.x + msg.nx * 2,
				hit.y + msg.ny * 2,
				hit.z + msg.nz * 2,
				{ x: msg.nx, y: msg.ny, z: msg.nz },
				Math.min(34, 12 + removed.length),
				[1.0, 0.72, 0.36],
				300,
				0.42,
			);
			fx.spawnSparks(hit.x, hit.y, hit.z, { x: msg.nx, y: msg.ny, z: msg.nz }, 12, [0.5, 0.46, 0.4], 120, 0.95);
			fx.flashImpact(hit.x, hit.y, hit.z, 750);
		}
		fx.addTracer(muzzle, hit);

		if (isMe) {
			if (removed.length > 0) {
				audio.blast(0.9);
				audio.impact(0.8);
				engine.addShake(0.22);
				engine.flash(0.035, 0.026, 0.014, 14);
				pulseCrosshair(false, true);
			}
		} else {
			const dist = engine.camera.position.distanceTo(origin);
			const vol = Math.pow(Math.max(0, 1 - dist / 2400), 1.6);
			audio.fire(vol * 0.85);
			if (removed.length > 0) audio.blast(vol * 0.8);
			fx.flashMuzzle(muzzle.x, muzzle.y, muzzle.z, 480, Math.max(0.15, vol));
		}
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
	const cfg: Q1MeshConfig = { texW, texH, light, lightBoost: 3.8 };

	const material = createArrayMaterial(pack.atlas, { anisotropy: engine.renderer.capabilities.getMaxAnisotropy() });
	view = new WorldView(
		world,
		() => material,
		(w, cx, cy, cz) => meshChunkQ1(w, cfg, cx, cy, cz),
		{ lazyRadiusChunks: 3 },
	);
	engine.scene.add(view.group);
	engine.setWorldLightMode("unlit");
	engine.scene.fog = new THREE.FogExp2(0x0b0f16, 0.00085);
	isLazyWorld = true;

	// debris colours = average colour of each texture layer
	const layerCount = pack.atlas.layers;
	const sums = new Float64Array(layerCount * 3);
	const size = pack.atlas.size;
	const data = pack.atlas.data;
	for (let i = 0; i < size * size; i++) {
		const r = data[i * 4];
		const g = data[i * 4 + 1];
		const b = data[i * 4 + 2];
		for (let l = 0; l < layerCount; l++) {
			const o = (l * size * size + i) * 4;
			sums[l * 3] += data[o];
			sums[l * 3 + 1] += data[o + 1];
			sums[l * 3 + 2] += data[o + 2];
			void r;
			void g;
			void b;
		}
	}
	const n = size * size;
	const layerColours: Array<[number, number, number]> = [];
	for (let l = 0; l < layerCount; l++) {
		layerColours.push([sums[l * 3] / n / 255, sums[l * 3 + 1] / n / 255, sums[l * 3 + 2] / n / 255]);
	}
	fx.voxelColours = (type: number) => layerColours[type - 1] ?? [0.5, 0.47, 0.42];

	items = await ItemEntities.load(engine.scene, pack.meta, world, light, fetchBytes);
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

		// firing cadence
		if (firing && now - lastShotAt >= FIRE_INTERVAL_MS && reloadTimer <= 0) {
			lastShotAt = now;
			doShoot();
		}
		if (reloadTimer > 0) {
			reloadTimer -= dt;
			if (reloadTimer <= 0) {
				ammo = 30;
				reloadTimer = 0;
			}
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
			});
		}

		// viewmodel pose
		weapon.update(dt, {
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
		remote.update(dt);
		items?.update(elapsed, engine.camera.position);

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
			if (reloadTimer > 0) {
				ammoEl.textContent = "··";
				ammoEl.classList.add("low");
			} else {
				ammoEl.textContent = `${ammo}`;
				ammoEl.classList.toggle("low", ammo <= 6);
			}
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

	const params = new URLSearchParams(location.search);
	const wantArena = params.get("map") === "arena";
	setOverlayVisible(true);
	overlayStatus.textContent = "loading map…";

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
		weapon,
		net,
		player,
		items,
		audio,
		meta: mapMeta,
		start: () => beginPlay(),
		shoot: () => {
			if (!started) beginPlay();
			doShoot();
		},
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
		voxelAt: (x: number, y: number, z: number) => world.get(x, y, z),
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
		}),
	};
	requestAnimationFrame(frame);
}

void boot();
