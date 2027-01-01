/** Quake 1 weapons: shared definitions used by client (fire logic, HUD, viewmodel)
 *  and server (authoritative carving / projectile simulation). */

export type WeaponKind = "hitscan" | "projectile" | "lightning";

export interface WeaponProjectileDef {
	mdl: string | null; // Quake MDL (rocket/grenade) or null -> procedural nail
	speed: number; // Quake units / s
	gravity: number; // Quake units / s^2 (0 = straight)
	/** carve radius on impact, world units (crater size) */
	radiusUnits: number;
	/** seconds before despawning if it never hits */
	lifeSec: number;
	/** radius for a projectile that only chips (nails) vs explodes */
	explosion: boolean;
}

export interface WeaponDef {
	id: string;
	name: string;
	short: string;
	/** HUD slot 1..7 */
	slot: number;
	viewMdl: string; // progs/v_*.mdl basename in public/q1/mdl
	kind: WeaponKind;
	cooldownMs: number;
	ammoMax: number;
	/** hitscan: number of pellets per shot */
	pellets: number;
	/** radians half-angle cone for hitscan pellets / lightning */
	spread: number;
	/** hitscan/lightning crater radius in world units */
	carveUnits: number;
	projectile?: WeaponProjectileDef;
	recoil: number; // viewmodel kick impulse
	shake: number;
	flash: number; // screen flash strength
	/** melee range in world units (hitscan kinds only; default unlimited) */
	range?: number;
	/** damage per hitscan ray / pellet / lightning tick */
	damage?: number;
	/** damage at the centre of a projectile explosion (falls off with distance) */
	explosionDamage?: number;
	/** optional extra sound played when the shot actually hits something */
	hitSound?: string;
	/** audio sample key (see AudioFx.sampleFiles) */
	fireSound: string;
	/** optional delayed secondary sound (e.g. shotgun pump) */
	pumpSound?: { key: string; delay: number; volume: number };
	fireVolume: number;
	impactSound: "ric" | "tink" | "blast";
}

export const WEAPONS: WeaponDef[] = [
	{
		id: "axe",
		name: "AXE",
		short: "AXE",
		slot: 1,
		viewMdl: "v_axe.mdl",
		kind: "hitscan",
		cooldownMs: 640,
		ammoMax: 0, // melee: infinite
		pellets: 1,
		spread: 0,
		carveUnits: 12,
		range: 86,
		damage: 30,
		recoil: 1.15,
		shake: 0.22,
		flash: 0.008,
		fireSound: "ax1",
		fireVolume: 0.6,
		impactSound: "tink",
		hitSound: "axhit1",
	},
	{
		id: "shotgun",
		name: "SHOTGUN",
		short: "SG",
		slot: 2,
		viewMdl: "v_shot.mdl",
		kind: "hitscan",
		cooldownMs: 520,
		ammoMax: 30,
		pellets: 6,
		spread: 0.06,
		carveUnits: 7,
		damage: 4,
		recoil: 1.0,
		shake: 0.26,
		flash: 0.06,
		fireSound: "guncock",
		pumpSound: { key: "sgun1", delay: 0.32, volume: 0.5 },
		fireVolume: 0.9,
		impactSound: "ric",
	},
	{
		id: "supershotgun",
		name: "SUPER SHOTGUN",
		short: "SSG",
		slot: 3,
		viewMdl: "v_shot2.mdl",
		kind: "hitscan",
		cooldownMs: 820,
		ammoMax: 30,
		pellets: 14,
		spread: 0.095,
		carveUnits: 7,
		damage: 4,
		recoil: 1.7,
		shake: 0.42,
		flash: 0.09,
		fireSound: "shotgn2",
		pumpSound: { key: "sgun1", delay: 0.42, volume: 0.45 },
		fireVolume: 1.0,
		impactSound: "ric",
	},
	{
		id: "nailgun",
		name: "NAILGUN",
		short: "NG",
		slot: 4,
		viewMdl: "v_nail.mdl",
		kind: "projectile",
		cooldownMs: 110,
		ammoMax: 100,
		pellets: 1,
		spread: 0.008,
		carveUnits: 6,
		projectile: { mdl: null, speed: 1050, gravity: 0, radiusUnits: 6, lifeSec: 3, explosion: false },
		damage: 18,
		recoil: 0.28,
		shake: 0.06,
		flash: 0.015,
		fireSound: "spike2",
		fireVolume: 0.55,
		impactSound: "tink",
	},
	{
		id: "supernailgun",
		name: "SUPER NAILGUN",
		short: "SNG",
		slot: 5,
		viewMdl: "v_nail2.mdl",
		kind: "projectile",
		cooldownMs: 60,
		ammoMax: 150,
		pellets: 1,
		spread: 0.012,
		carveUnits: 6,
		projectile: { mdl: null, speed: 1150, gravity: 0, radiusUnits: 6, lifeSec: 3, explosion: false },
		damage: 18,
		recoil: 0.34,
		shake: 0.07,
		flash: 0.018,
		fireSound: "spike2",
		fireVolume: 0.5,
		impactSound: "tink",
	},
	{
		id: "grenadelauncher",
		name: "GRENADE LAUNCHER",
		short: "GL",
		slot: 6,
		viewMdl: "v_rock.mdl",
		kind: "projectile",
		cooldownMs: 850,
		ammoMax: 25,
		pellets: 1,
		spread: 0.004,
		carveUnits: 20,
		projectile: { mdl: "grenade.mdl", speed: 620, gravity: 800, radiusUnits: 104, lifeSec: 5, explosion: true },
		explosionDamage: 110,
		recoil: 1.2,
		shake: 0.3,
		flash: 0.05,
		fireSound: "grenade",
		fireVolume: 0.85,
		impactSound: "blast",
	},
	{
		id: "rocketlauncher",
		name: "ROCKET LAUNCHER",
		short: "RL",
		slot: 7,
		viewMdl: "v_rock2.mdl",
		kind: "projectile",
		cooldownMs: 820,
		ammoMax: 25,
		pellets: 1,
		spread: 0.004,
		carveUnits: 24,
		projectile: { mdl: "missile.mdl", speed: 880, gravity: 0, radiusUnits: 128, lifeSec: 5, explosion: true },
		explosionDamage: 120,
		recoil: 1.5,
		shake: 0.4,
		flash: 0.065,
		fireSound: "rocket1i",
		fireVolume: 0.95,
		impactSound: "blast",
	},
	{
		id: "lightning",
		name: "LIGHTNING GUN",
		short: "LG",
		slot: 8,
		viewMdl: "v_light.mdl",
		kind: "lightning",
		cooldownMs: 55,
		ammoMax: 100,
		pellets: 1,
		spread: 0.0,
		carveUnits: 7,
		damage: 12,
		recoil: 0.12,
		shake: 0.05,
		flash: 0.02,
		fireSound: "lstart",
		fireVolume: 0.45,
		impactSound: "tink",
	},
];

export const WEAPON_COUNT = WEAPONS.length;

export function weaponIndexById(id: string): number {
	return Math.max(0, WEAPONS.findIndex((w) => w.id === id));
}

/** Crater radius in voxels for a world-unit radius. */
export function radiusVoxelsFor(radiusUnits: number, voxelSize: number): number {
	// never smaller than 1.35 voxels so a hit always chips out at least a couple of voxels
	return Math.max(1.35, radiusUnits / voxelSize);
}
