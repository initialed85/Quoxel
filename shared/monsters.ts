/** Quake 1 monsters presented in E1M1: grunts ("monster_army" -> soldier.mdl) and dogs. */
export type MonsterKind = 0 | 1; // 0 = army (grunt), 1 = dog

export interface MonsterDef {
	kind: MonsterKind;
	id: "army" | "dog";
	name: string;
	entityClass: string;
	mdl: string;
	health: number;
	/** collision half-width / height (world units) */
	radius: number;
	height: number;
	/** model origin is centred; feet are this far below it */
	feetOffset: number;
	eyeHeight: number;
	speed: number;
	sightRange: number;
	attackRange: number;
	attackCooldownMs: number;
	attackKind: "hitscan" | "melee";
	/** hitscan: pellets & spread; melee: single bite */
	pellets: number;
	spread: number;
	damageMin: number;
	damageMax: number;
	/** animation frame name prefixes (matched with a numeric suffix) */
	framePrefixes: { idle: string; walk: string; attack: string; pain: string; death: string };
	sounds: { idle: string[]; sight: string[]; pain: string[]; attack: string[]; death: string[] };
}

export const MONSTERS: MonsterDef[] = [
	{
		kind: 0,
		id: "army",
		name: "GRUNT",
		entityClass: "monster_army",
		mdl: "soldier.mdl",
		health: 30,
		radius: 16,
		height: 56,
		feetOffset: 24,
		eyeHeight: 40,
		speed: 190,
		sightRange: 1400,
		attackRange: 950,
		attackCooldownMs: 1900,
		attackKind: "hitscan",
		pellets: 3,
		spread: 0.05,
		damageMin: 3,
		damageMax: 6,
		framePrefixes: { idle: "stand", walk: "run", attack: "shoot", pain: "pain", death: "death" },
		sounds: {
			idle: ["soldier_idle"],
			sight: ["soldier_sight1"],
			pain: ["soldier_pain1", "soldier_pain2"],
			attack: ["soldier_sattck1"],
			death: ["soldier_death1"],
		},
	},
	{
		kind: 1,
		id: "dog",
		name: "ROTTWEILER",
		entityClass: "monster_dog",
		mdl: "dog.mdl",
		health: 25,
		radius: 22,
		height: 36,
		feetOffset: 24,
		eyeHeight: 22,
		speed: 290,
		sightRange: 1300,
		attackRange: 105,
		attackCooldownMs: 950,
		attackKind: "melee",
		pellets: 1,
		spread: 0,
		damageMin: 8,
		damageMax: 16,
		framePrefixes: { idle: "stand", walk: "run", attack: "attack", pain: "pain", death: "death" },
		sounds: {
			idle: ["dog_idle"],
			sight: ["dog_dsight"],
			pain: ["dog_dpain1"],
			attack: ["dog_dattack1"],
			death: ["dog_ddeath"],
		},
	},
];

export function monsterDefByKind(kind: number): MonsterDef | null {
	return MONSTERS.find((m) => m.kind === kind) ?? null;
}
