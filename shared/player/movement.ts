import {
	AIR_ACCELERATE,
	AIR_WISH_CAP,
	ACCELERATE,
	FRICTION,
	GRAVITY,
	JUMP_SPEED,
	MAX_SPEED,
	PLAYER_HEIGHT,
	PLAYER_HEIGHT_DUCK,
	STEP_HEIGHT,
	STOP_SPEED,
} from "../constants";
import { moveAxis, playerCollides } from "../voxel/physics";
import type { VoxelWorld } from "../voxel/world";

export interface PlayerInput {
	forward: number; // +1 forward (W), -1 back (S)
	right: number; // +1 right (D), -1 left (A)
	jump: boolean;
	duck: boolean;
	yaw: number; // radians, 0 looks down -Z
}

export interface PlayerMoveState {
	x: number; // feet centre, world units
	y: number;
	z: number;
	vx: number;
	vy: number;
	vz: number;
	yaw: number;
	pitch: number;
	duck: boolean;
	onGround: boolean;
	jumping: boolean; // true on the tick a jump started (for sound)
	// outputs for view/bob
	horizontalSpeed: number;
}

export function createPlayerState(x: number, y: number, z: number, yaw = 0): PlayerMoveState {
	return {
		x,
		y,
		z,
		vx: 0,
		vy: 0,
		vz: 0,
		yaw,
		pitch: 0,
		duck: false,
		onGround: false,
		jumping: false,
		horizontalSpeed: 0,
	};
}

export function playerHeight(state: { duck: boolean }): number {
	return state.duck ? PLAYER_HEIGHT_DUCK : PLAYER_HEIGHT;
}

function quakeFriction(s: PlayerMoveState, dt: number): void {
	const speed = Math.hypot(s.vx, s.vz);
	if (speed < 1e-4) {
		s.vx = 0;
		s.vz = 0;
		return;
	}
	const control = speed < STOP_SPEED ? STOP_SPEED : speed;
	const drop = control * FRICTION * dt;
	const newSpeed = Math.max(0, speed - drop);
	const scale = newSpeed / speed;
	s.vx *= scale;
	s.vz *= scale;
}

function quakeAccelerate(s: PlayerMoveState, wx: number, wz: number, wishSpeed: number, accel: number, dt: number): void {
	const current = s.vx * wx + s.vz * wz;
	const add = wishSpeed - current;
	if (add <= 0) return;
	const accelSpeed = Math.min(accel * dt * wishSpeed, add);
	s.vx += accelSpeed * wx;
	s.vz += accelSpeed * wz;
}

function attemptHorizontal(s: PlayerMoveState, world: VoxelWorld, height: number, axis: "x" | "z", delta: number): void {
	if (delta === 0) return;
	const before = axis === "x" ? s.x : s.z;
	const origX = s.x;
	const origY = s.y;
	const origZ = s.z;

	const direct = moveAxis(world, s.x, s.y, s.z, height, axis, delta);
	const directDist = Math.abs(direct.pos - before);

	if (!direct.blocked) {
		if (axis === "x") s.x = direct.pos;
		else s.z = direct.pos;
		return;
	}

	// Try stepping up onto a ledge <= STEP_HEIGHT
	if (s.onGround) {
		const up = moveAxis(world, s.x, s.y, s.z, height, "y", STEP_HEIGHT);
		const liftedY = up.pos;
		if (liftedY > s.y + 0.05) {
			const lifted = moveAxis(world, s.x, liftedY, s.z, height, axis, delta);
			const stepDist = Math.abs(lifted.pos - before);
			if (stepDist > directDist + 0.01) {
				if (axis === "x") s.x = lifted.pos;
				else s.z = lifted.pos;
				const down = moveAxis(world, s.x, liftedY, s.z, height, "y", -(STEP_HEIGHT + 0.5));
				if (down.pos >= origY - 0.05) {
					s.y = down.pos;
					return;
				}
				// no landing within step height: restore
				s.x = origX;
				s.y = origY;
				s.z = origZ;
			}
		}
	}

	if (axis === "x") s.x = direct.pos;
	else s.z = direct.pos;
}

/**
 * Advance one fixed simulation step (dt seconds) of Quake-style player
 * movement: accelerated/friction ground movement, capped air strafe accel,
 * gravity, jumping, ducking, ledge step-up and voxel AABB collision.
 */
export function stepPlayer(world: VoxelWorld, s: PlayerMoveState, input: PlayerInput, dt: number): void {
	s.yaw = input.yaw;
	s.jumping = false;

	// Ducking: can always duck, can only stand when there's headroom
	if (input.duck) {
		s.duck = true;
	} else if (s.duck) {
		const canStand = !playerCollides(world, s.x, s.y, s.z, PLAYER_HEIGHT);
		if (canStand) s.duck = false;
	}
	const height = playerHeight(s);

	// Ground probe (keeps onGround stable while walking on flat floors)
	if (!s.onGround && s.vy <= 0) {
		const probe = moveAxis(world, s.x, s.y, s.z, height, "y", -0.05);
		if (probe.blocked) {
			s.y = probe.pos;
			s.onGround = true;
			s.vy = 0;
		}
	}

	// Wish direction in the horizontal plane
	let fwd = input.forward;
	let right = input.right;
	const len = Math.hypot(fwd, right);
	if (len > 1) {
		fwd /= len;
		right /= len;
	}
	// yaw 0 looks down -Z; +yaw turns left (three.js convention)
	const sin = Math.sin(s.yaw);
	const cos = Math.cos(s.yaw);
	let wx = -sin * fwd + cos * right;
	let wz = -cos * fwd - sin * right;
	const wlen = Math.hypot(wx, wz);
	if (wlen > 1e-6) {
		wx /= wlen;
		wz /= wlen;
	}

	const wishSpeed = MAX_SPEED * (s.duck ? 0.66 : 1);

	if (s.onGround) {
		quakeFriction(s, dt);
		if (wlen > 1e-6) quakeAccelerate(s, wx, wz, wishSpeed, ACCELERATE, dt);
		if (input.jump) {
			s.vy = JUMP_SPEED;
			s.onGround = false;
			s.jumping = true;
		} else {
			s.vy = 0;
		}
	} else {
		if (wlen > 1e-6) {
			quakeAccelerate(s, wx, wz, Math.min(wishSpeed, AIR_WISH_CAP), AIR_ACCELERATE, dt);
		}
		s.vy -= GRAVITY * dt;
	}

	// Horizontal movement, axis-separated with step-up
	attemptHorizontal(s, world, height, "x", s.vx * dt);
	attemptHorizontal(s, world, height, "z", s.vz * dt);

	// Vertical movement
	const moveY = s.vy * dt;
	if (moveY !== 0) {
		const r = moveAxis(world, s.x, s.y, s.z, height, "y", moveY);
		s.y = r.pos;
		if (r.blocked) {
			if (s.vy < 0) s.onGround = true;
			s.vy = 0;
		} else {
			s.onGround = false;
		}
	} else if (s.onGround) {
		// Stay glued to the ground while walking down single steps
		const down = moveAxis(world, s.x, s.y, s.z, height, "y", -STEP_HEIGHT);
		if (down.blocked) s.y = down.pos;
		else s.onGround = false;
	}

	s.horizontalSpeed = Math.hypot(s.vx, s.vz);
}
