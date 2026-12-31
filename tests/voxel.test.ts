import assert from "node:assert/strict";
import { test } from "node:test";
import {
	CEIL_Y,
	FLOOR_Y,
	INTERIOR_MAX_X,
	INTERIOR_MAX_Z,
	INTERIOR_MIN,
	SPAWN_POINT,
	VOXEL_SIZE,
	Voxel,
	WORLD_X,
	WORLD_Y,
	WORLD_Z,
} from "../shared/constants";
import { applyRemoved, carveSphere, craterCentreWorld, decodeRemoved, encodeRemoved } from "../shared/voxel/carve";
import { raycastVoxel } from "../shared/voxel/raycast";
import { generateRoom, VoxelWorld } from "../shared/voxel/world";
import { boxCollides, moveAxis, playerCollides } from "../shared/voxel/physics";
import { createPlayerState, stepPlayer } from "../shared/player/movement";

function spawnPoint() {
	return SPAWN_POINT;
}

test("room shell is solid, interior is air, spawn is clear", () => {
	const world = generateRoom();
	assert.equal(world.isSolid(0, 10, 0), true);
	assert.equal(world.isSolid(WORLD_X - 1, 10, WORLD_Z - 1), true);
	assert.equal(world.isSolid(64, WORLD_Y - 1, 64), true);
	assert.equal(world.isSolid(64, 0, 64), true);
	assert.equal(world.get(2, 10, 2), Voxel.Stone);
	assert.equal(world.get(64, 2, 64), Voxel.Floor);
	// open interior well away from features
	assert.equal(world.isSolid(50, 30, 50), false);
	// pillars
	assert.equal(world.get(32, 30, 32), Voxel.Metal);
	// ceiling light panels are light type
	assert.equal(world.get(40, CEIL_Y, 40), Voxel.Light);

	const s = spawnPoint();
	assert.equal(
		playerCollides(world, s.x, s.y, s.z, 56),
		false,
		"spawn point must be clear of voxels",
	);
	// and there is floor underneath
	assert.equal(playerCollides(world, s.x, s.y - 1, s.z, 56), true);
});

test("interior bounds match constants", () => {
	const world = generateRoom();
	assert.equal(world.isSolid(INTERIOR_MIN, FLOOR_Y + 1, 60), false);
	assert.equal(world.isSolid(INTERIOR_MIN - 1, FLOOR_Y + 1, 60), true);
	assert.equal(world.isSolid(INTERIOR_MAX_X, FLOOR_Y + 1, 60), false);
	assert.equal(world.isSolid(INTERIOR_MAX_X + 1, FLOOR_Y + 1, 60), true);
	assert.equal(world.isSolid(60, CEIL_Y, 60), false);
	assert.equal(world.isSolid(60, CEIL_Y + 1, 60), true);
});

test("raycast hits the nearest wall with the right normal and distance", () => {
	const world = generateRoom();
	const origin: [number, number, number] = [60 * VOXEL_SIZE, 30 * VOXEL_SIZE, 60 * VOXEL_SIZE];
	// shoot -Z from just above floor at interior height, in an unobstructed lane
	const hit = raycastVoxel(world, origin[0], origin[1], origin[2], 0, 0, -1);
	assert.ok(hit);
	assert.equal(hit.z, INTERIOR_MIN - 1);
	assert.equal(hit.y, 30);
	assert.equal(hit.x, 60);
	assert.equal(hit.nz, 1);
	assert.equal(hit.nx, 0);
	assert.equal(hit.ny, 0);
	const expectedT = origin[2] - (hit.z + 1) * VOXEL_SIZE;
	assert.ok(Math.abs(hit.t - expectedT) < 1e-6, `t=${hit.t} expected=${expectedT}`);
});

test("raycast returns null when nothing within maxDist", () => {
	const world = generateRoom();
	const origin: [number, number, number] = [60 * VOXEL_SIZE, 30 * VOXEL_SIZE, 60 * VOXEL_SIZE];
	assert.equal(raycastVoxel(world, origin[0], origin[1], origin[2], 0, 0, -1, 10), null);
});

test("raycast starting inside a solid voxel reports it with no normal", () => {
	const world = generateRoom();
	const hit = raycastVoxel(world, 0.5, 10, 0.5, 1, 0, 0);
	assert.ok(hit);
	assert.equal(hit.x, 0);
	assert.equal(hit.y, 2);
	assert.equal(hit.z, 0);
	assert.equal(hit.nx, 0);
	assert.equal(hit.t, 0);
});

test("carveSphere removes voxels, leaves a cavity and is deterministic", () => {
	// thick solid block so the crater can bore a real tunnel
	const a = new VoxelWorld(32, 32, 32);
	a.data.fill(Voxel.Stone);
	const b = a.clone();
	const hit = raycastVoxel(a, 16.5 * VOXEL_SIZE, 16.5 * VOXEL_SIZE, -20, 0, 0, 1);
	assert.ok(hit);
	assert.equal(hit.z, 0);
	assert.equal(hit.nz, -1);
	const centre = craterCentreWorld(a, hit, 3);
	const removedA = carveSphere(a, centre[0], centre[1], centre[2], 3);
	const removedB = carveSphere(b, centre[0], centre[1], centre[2], 3);
	assert.ok(removedA.length > 20, `expected a real crater, removed ${removedA.length}`);
	assert.deepEqual(removedA, removedB);
	for (const v of removedA) assert.equal(a.get(v.x, v.y, v.z), Voxel.Air);

	// the ray now travels deeper through the tunnel
	const hit2 = raycastVoxel(a, 16.5 * VOXEL_SIZE, 16.5 * VOXEL_SIZE, -20, 0, 0, 1);
	assert.ok(hit2);
	assert.ok(hit2.t >= hit.t + VOXEL_SIZE * 2, `hole should be deeper than the old surface: ${hit2.t} vs ${hit.t}`);

	// wire round-trip reproduces the exact same removed set on a fresh world
	const c = new VoxelWorld(32, 32, 32);
	c.data.fill(Voxel.Stone);
	applyRemoved(c, decodeRemoved(encodeRemoved(removedA)));
	assert.deepEqual(Buffer.from(c.data), Buffer.from(a.data));

	// and on the real room: a shot hole removes a chunk of wall
	const room = generateRoom();
	const origin: [number, number, number] = [60 * VOXEL_SIZE, 30 * VOXEL_SIZE, 60 * VOXEL_SIZE];
	const wallHit = raycastVoxel(room, origin[0], origin[1], origin[2], 0, 0, -1);
	assert.ok(wallHit);
	const c2 = craterCentreWorld(room, wallHit, 2.2);
	const roomRemoved = carveSphere(room, c2[0], c2[1], c2[2], 2.2);
	assert.ok(roomRemoved.length > 5, `expected a real crater, removed ${roomRemoved.length}`);
	for (const v of roomRemoved) assert.equal(room.get(v.x, v.y, v.z), Voxel.Air);
});

test("AABB collision and moveAxis snapping", () => {
	const world = generateRoom();
	const s = spawnPoint();
	assert.equal(boxCollides(world, s.x - 12, s.y, s.z - 12, s.x + 12, s.y + 56, s.z + 12), false);

	// move down into the platform floor: should snap onto y = platform top (24)
	const down = moveAxis(world, s.x, s.y, s.z, 56, "y", -20);
	assert.equal(down.blocked, true);
	assert.ok(down.pos > s.y - 0.1 && down.pos < s.y + 0.1, `snapped y=${down.pos}`);
	assert.equal(playerCollides(world, s.x, down.pos, s.z, 56), false);

	// walk into the wall: movement is clipped just short of the wall face
	let x = 64 * VOXEL_SIZE;
	let blockedAt = 0;
	for (let i = 0; i < 500; i++) {
		const r = moveAxis(world, x, 30 * VOXEL_SIZE, 60 * VOXEL_SIZE, 56, "x", 8);
		x = r.pos;
		if (r.blocked) {
			blockedAt = x;
			break;
		}
	}
	assert.ok(blockedAt > 0, "should have hit a wall or pillar");
	assert.equal(playerCollides(world, blockedAt, 30 * VOXEL_SIZE, 60 * VOXEL_SIZE, 56), false);
});

test("player walks, friction stops them, gravity lands them, jump leaves the ground", () => {
	const world = generateRoom();
	const s = createPlayerState(SPAWN_POINT.x, SPAWN_POINT.y, SPAWN_POINT.z, 0);
	const dt = 1 / 60;
	const input = { forward: 1, right: 0, jump: false, duck: false, yaw: 0 };

	// settle onto ground
	for (let i = 0; i < 10; i++) stepPlayer(world, s, input, dt);
	assert.equal(s.onGround, true);

	// walk forward (-Z) for a second
	const z0 = s.z;
	for (let i = 0; i < 60; i++) stepPlayer(world, s, input, dt);
	assert.ok(s.z < z0 - 150, `expected to travel, moved ${z0 - s.z}`);
	assert.ok(s.horizontalSpeed > 200);

	// release input: friction stops them
	const idle = { forward: 0, right: 0, jump: false, duck: false, yaw: 0 };
	for (let i = 0; i < 120; i++) stepPlayer(world, s, idle, dt);
	assert.ok(s.horizontalSpeed < 1, `should have stopped, speed=${s.horizontalSpeed}`);

	// jump
	const y0 = s.y;
	stepPlayer(world, s, { ...idle, jump: true }, dt);
	assert.ok(s.vy > 0);
	let peak = s.y;
	for (let i = 0; i < 120; i++) {
		stepPlayer(world, s, idle, dt);
		peak = Math.max(peak, s.y);
	}
	assert.ok(peak > y0 + 20, `jump peak ${peak} vs ${y0}`);
	assert.equal(s.onGround, true);
	assert.ok(Math.abs(s.y - y0) < 0.5, "should land back at the same height");
});

test("duck lowers the player but refuses to stand under low ceilings", () => {
	const world = new VoxelWorld(16, 16, 16);
	// floor at y=0, ceiling at y=3 voxels = 12 units -> only ducked (32u) doesn't fit either...
	// make a 10-voxel (40u) tall tunnel: standing 56 doesn't fit, ducked 32 does.
	for (let z = 0; z < 16; z++) {
		for (let x = 0; x < 16; x++) {
			for (let y = 0; y < 16; y++) {
				const solid = y < 1 || y > 10;
				world.set(x, y, z, solid ? Voxel.Stone : Voxel.Air);
			}
		}
	}
	const s = createPlayerState(32, 4, 32, 0);
	s.duck = true;
	s.onGround = true;
	const dt = 1 / 60;
	const duckInput = { forward: 0, right: 0, jump: false, duck: true, yaw: 0 };
	for (let i = 0; i < 5; i++) stepPlayer(world, s, duckInput, dt);
	assert.equal(s.duck, true);
	// let go of duck: no headroom (44u ceiling < 56u standing), stays ducked
	for (let i = 0; i < 30; i++) stepPlayer(world, s, { ...duckInput, duck: false }, dt);
	assert.equal(s.duck, true);
});
