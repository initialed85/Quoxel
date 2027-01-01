import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { carveRadiusForVoxelSize, carveSphere, craterCentreWorld } from "../shared/voxel/carve";
import { raycastVoxel } from "../shared/voxel/raycast";
import { VoxelWorld } from "../shared/voxel/world";
import { moveAxis, playerCollides } from "../shared/voxel/physics";
import { decodeRle, encodeRle, MAP_HEADER_BYTES, MAP_MAGIC, parseAtlasBinary, parseMapBinary, sampleLight, type Q1MapMeta } from "../shared/q1/format";

test("RLE round-trips arbitrary grids", () => {
	const src = new Uint8Array([0, 0, 0, 5, 5, 1, 0, 9, 9, 9, 9, 9, 3, 0, 0]);
	const rle = encodeRle(src);
	assert.ok(rle.length < src.length + 4);
	const out = new Uint8Array(src.length);
	decodeRle(rle, out);
	assert.deepEqual(Buffer.from(out), Buffer.from(src));

	// long run with multi-byte varint length
	const big = new Uint8Array(40000).fill(7);
	big[39999] = 8;
	const out2 = new Uint8Array(big.length);
	decodeRle(encodeRle(big), out2);
	assert.deepEqual(Buffer.from(out2), Buffer.from(big));
});

test("map binary parser round-trips grid + light volume", () => {
	const world = new VoxelWorld(8, 4, 8, 8, -32, -16, 0);
	world.set(1, 1, 1, 3);
	world.set(2, 1, 1, 3);
	const rle = encodeRle(world.data);
	const lsx = 2,
		lsy = 1,
		lsz = 2;
	const light = new Uint8Array(lsx * lsy * lsz * 3).fill(120);
	const bin = new Uint8Array(MAP_HEADER_BYTES + rle.length + light.length);
	const dv = new DataView(bin.buffer);
	dv.setUint32(0, MAP_MAGIC, true);
	dv.setUint32(4, 8, true);
	dv.setUint32(8, 4, true);
	dv.setUint32(12, 8, true);
	dv.setUint32(16, rle.length, true);
	dv.setUint32(20, lsx, true);
	dv.setUint32(24, lsy, true);
	dv.setUint32(28, lsz, true);
	dv.setUint32(32, 4, true);
	dv.setUint32(36, MAP_HEADER_BYTES, true);
	dv.setUint32(40, MAP_HEADER_BYTES + rle.length, true);
	bin.set(rle, MAP_HEADER_BYTES);
	bin.set(light, MAP_HEADER_BYTES + rle.length);
	const meta = {
		name: "test",
		voxelSize: 8,
		dims: [8, 4, 8],
		origin: [-32, -16, 0],
		spawn: [0, 0, 0],
		spawnYaw: 0,
		textures: [{ name: "x", layer: 0, w: 64, h: 64 }],
		lightDims: [lsx, lsy, lsz],
		lightCellVoxels: 4,
		entities: [],
		items: [],
	} satisfies Q1MapMeta;
	const parsed = parseMapBinary(meta, bin);
	assert.equal(parsed.world.voxelSize, 8);
	assert.equal(parsed.world.originX, -32);
	assert.equal(parsed.world.get(1, 1, 1), 3);
	assert.equal(parsed.world.get(2, 1, 1), 3);
	assert.equal(parsed.world.get(0, 0, 0), 0);
	assert.deepEqual(Buffer.from(parsed.world.data), Buffer.from(world.data));
	assert.equal(parsed.light.sx, 2);
	assert.equal(parsed.light.data[0], 120);
	const rgb: [number, number, number] = [0, 0, 0];
	sampleLight(parsed.light, parsed.world, 0, 0, 0, rgb);
	assert.ok(Math.abs(rgb[0] - 120 / 255) < 1e-6);

	const atlas = new Uint8Array(8 + 2 * 4 * 4 * 4);
	new DataView(atlas.buffer).setUint32(0, 2, true);
	new DataView(atlas.buffer).setUint32(4, 4, true);
	const pa = parseAtlasBinary(atlas);
	assert.equal(pa.layers, 2);
	assert.equal(pa.size, 4);
	assert.equal(pa.data.length, 2 * 4 * 4 * 4);
});

test("8-unit voxel world: raycast, carve and collision respect voxelSize + origin", () => {
	const world = new VoxelWorld(16, 8, 16, 8, -64, -32, 0);
	// solid slab at x = 10 (world x 16..24), air elsewhere
	for (let y = 0; y < 8; y++) for (let z = 0; z < 16; z++) world.set(10, y, z, 2);
	const ox = -64 + 4 * 8 + 4; // centre of voxel x=4
	const hit = raycastVoxel(world, ox, -32 + 4 * 8 + 4, 0, 1, 0, 0);
	assert.ok(hit);
	assert.equal(hit.x, 10);
	assert.equal(hit.nx, -1);
	// face at voxel x=10 starts at world x = -64 + 10*8 = 16
	assert.ok(Math.abs(hit.t - (16 - ox)) < 1e-6, `t=${hit.t}`);

	const centre = craterCentreWorld(world, hit, carveRadiusForVoxelSize(8));
	const removed = carveSphere(world, centre[0], centre[1], centre[2], carveRadiusForVoxelSize(8));
	assert.ok(removed.length > 0);
	assert.equal(world.get(hit.x, hit.y, hit.z), 0);

	// moveAxis snapping at 8u grid with origin offset
	const w2 = new VoxelWorld(16, 8, 16, 8, -64, -32, 0);
	for (let y = 0; y < 8; y++) for (let z = 0; z < 16; z++) w2.set(10, y, z, 2);
	const startX = -64 + 5 * 8 + 4; // world x = -20
	const probe = raycastVoxel;
	void probe;
	const res = moveAxis(w2, startX, -32 + 8, 0, 56, "x", 200);
	assert.equal(res.blocked, true);
	// should stop flush against the face at world x=16 with half-width 12
	assert.ok(Math.abs(res.pos - (16 - 12)) < 0.01, `pos=${res.pos}`);
	assert.equal(playerCollides(w2, res.pos, -32 + 8, 0, 56), false);
});

const q1Dir = path.resolve(process.cwd(), "public/q1");
test("converted e1m1 assets load and look sane", { skip: !fs.existsSync(path.join(q1Dir, "e1m1.json")) }, () => {
	const meta = JSON.parse(fs.readFileSync(path.join(q1Dir, "e1m1.json"), "utf8")) as Q1MapMeta;
	const bin = new Uint8Array(fs.readFileSync(path.join(q1Dir, "e1m1.bin")));
	const parsed = parseMapBinary(meta, bin);
	assert.equal(parsed.world.voxelSize, 8);
	assert.equal(meta.name, "e1m1");
	assert.ok(meta.textures.length > 30, `textures=${meta.textures.length}`);
	assert.ok(meta.items.length > 5, `items=${meta.items.length}`);
	// solidity: solid voxels exist and air is the majority near the top
	let solid = 0;
	for (let i = 0; i < parsed.world.data.length; i += 997) if (parsed.world.data[i] !== 0) solid++;
	assert.ok(solid > 0);
	// spawn must be in open space with a floor nearby
	const sx = parsed.world.voxelX(meta.spawn[0]);
	const sy = parsed.world.voxelY(meta.spawn[1]);
	const sz = parsed.world.voxelZ(meta.spawn[2]);
	assert.equal(parsed.world.isSolid(sx, sy, sz), false, "spawn voxel should be air");
	assert.equal(parsed.world.isSolid(sx, sy, sz), false);
	let foundFloor = false;
	for (let y = sy - 1; y >= Math.max(0, sy - 6); y--) {
		if (parsed.world.isSolid(sx, y, sz)) foundFloor = true;
	}
	assert.ok(foundFloor, "spawn should have a floor beneath it");
	// every material id refers to a valid texture layer
	const maxId = meta.textures.length;
	for (let i = 0; i < parsed.world.data.length; i += 1013) {
		const v = parsed.world.data[i];
		assert.ok(v <= maxId, `material id ${v} > layers ${maxId}`);
	}
	const atlas = parseAtlasBinary(new Uint8Array(fs.readFileSync(path.join(q1Dir, "atlas.bin"))));
	assert.equal(atlas.layers, meta.textures.length);
	assert.equal(atlas.size, 128);
});

test("weapon defs are coherent and their view/projectile models exist", async () => {
	const { WEAPONS, radiusVoxelsFor } = await import("../shared/weapons");
	assert.equal(WEAPONS.length, 8);
	assert.equal(WEAPONS[0].id, "axe");
	assert.equal(WEAPONS[7].id, "lightning");
	assert.equal(WEAPONS.find((w) => w.id === "axe")!.ammoMax, 0, "axe is infinite melee");
	const slots = new Set(WEAPONS.map((w) => w.slot));
	assert.equal(slots.size, WEAPONS.length);
	const kinds = new Set(WEAPONS.map((w) => w.kind));
	assert.ok(kinds.has("hitscan") && kinds.has("projectile") && kinds.has("lightning"));
	// every hitscan/projectile weapon has sensible carving
	for (const w of WEAPONS) {
		assert.ok(w.cooldownMs >= 50, `${w.id} cooldown`);
		if (w.id === "axe") assert.equal(w.ammoMax, 0, "axe has infinite ammo");
		else assert.ok(w.ammoMax > 0, `${w.id} ammo`);
		if (w.kind === "hitscan") {
			assert.ok(w.pellets >= 1 && w.spread >= 0, `${w.id} pellets/spread`);
			assert.ok(radiusVoxelsFor(w.carveUnits, 8) >= 1.35, `${w.id} carve radius`);
		}
		if (w.kind === "projectile") {
			assert.ok(w.projectile, `${w.id} needs projectile def`);
			assert.ok(w.projectile!.speed > 0, `${w.id} projectile speed`);
			assert.ok(radiusVoxelsFor(w.projectile!.radiusUnits, 8) >= 1.35, `${w.id} projectile radius`);
		}
	}
	// distinct impacts: shotgun is multi-pellet; super shotgun more; rockets/grenades explode
	const sg = WEAPONS.find((w) => w.id === "shotgun")!;
	const ssg = WEAPONS.find((w) => w.id === "supershotgun")!;
	assert.ok(sg.pellets > 1 && ssg.pellets > sg.pellets);
	assert.equal(WEAPONS.find((w) => w.id === "rocketlauncher")!.projectile!.explosion, true);
	assert.equal(WEAPONS.find((w) => w.id === "grenadelauncher")!.projectile!.gravity > 0, true);
	assert.ok(WEAPONS.find((w) => w.id === "lightning")!.kind === "lightning");

	if (fs.existsSync(q1Dir)) {
		for (const w of WEAPONS) {
			assert.ok(fs.existsSync(path.join(q1Dir, "mdl", w.viewMdl)), `missing view model ${w.viewMdl}`);
		}
		for (const mdl of ["player.mdl", "grenade.mdl", "missile.mdl"]) {
			assert.ok(fs.existsSync(path.join(q1Dir, "mdl", mdl)), `missing ${mdl}`);
		}
		for (const snd of ["weapons_shotgn2", "weapons_guncock", "weapons_spike2", "weapons_rocket1i", "weapons_lstart", "weapons_r_exp3"]) {
			assert.ok(fs.existsSync(path.join(q1Dir, "sounds", `${snd}.wav`)), `missing sound ${snd}`);
		}
	}
});

test("monster defs are coherent and their models/sounds exist", async () => {
	const { MONSTERS } = await import("../shared/monsters");
	assert.equal(MONSTERS.length, 2);
	const kinds = new Set(MONSTERS.map((m) => m.kind));
	assert.equal(kinds.size, 2);
	for (const m of MONSTERS) {
		assert.ok(m.health > 0 && m.speed > 0, `${m.id} stats`);
		assert.ok(m.radius > 0 && m.height > 0, `${m.id} box`);
		assert.ok(m.attackRange > 0 && m.attackCooldownMs >= 300, `${m.id} attack`);
		assert.ok(m.sounds.death.length > 0 && m.sounds.attack.length > 0, `${m.id} sounds`);
		if (fs.existsSync(q1Dir)) {
			assert.ok(fs.existsSync(path.join(q1Dir, "mdl", m.mdl)), `missing monster mdl ${m.mdl}`);
			for (const list of Object.values(m.sounds)) {
				for (const key of list as string[]) {
					assert.ok(fs.existsSync(path.join(q1Dir, "sounds", `${key}.wav`)), `missing monster sound ${key}`);
				}
			}
		}
	}
	// e1m1 metadata includes the monsters to spawn
	if (fs.existsSync(path.join(q1Dir, "e1m1.json"))) {
		const meta = JSON.parse(fs.readFileSync(path.join(q1Dir, "e1m1.json"), "utf8")) as Q1MapMeta;
		const counts: Record<string, number> = {};
		for (const e of meta.entities) if (e.classname.startsWith("monster_")) counts[e.classname] = (counts[e.classname] ?? 0) + 1;
		assert.equal(counts["monster_army"], 34);
		assert.equal(counts["monster_dog"], 8);
	}
});
