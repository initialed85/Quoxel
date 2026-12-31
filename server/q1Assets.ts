import fs from "node:fs";
import path from "node:path";
import { parseMapBinary, type Q1MapMeta } from "../shared/q1/format";
import type { VoxelWorld } from "../shared/voxel/world";

export interface Q1ServerMap {
	meta: Q1MapMeta;
	world: VoxelWorld;
	dir: string;
}

function findQ1Dir(): string {
	const candidates = [path.resolve(process.cwd(), "public/q1"), path.resolve(process.cwd(), "dist/client/q1")];
	for (const dir of candidates) {
		if (fs.existsSync(dir)) return dir;
	}
	throw new Error(`q1 assets not found (looked in ${candidates.join(", ")})`);
}

let cachedDir: string | null = null;

export function loadQ1ServerMap(mapName: string): Q1ServerMap {
	const dir = cachedDir ?? (cachedDir = findQ1Dir());
	const meta = JSON.parse(fs.readFileSync(path.join(dir, `${mapName}.json`), "utf8")) as Q1MapMeta;
	const bin = fs.readFileSync(path.join(dir, `${mapName}.bin`));
	const parsed = parseMapBinary(meta, new Uint8Array(bin));
	return { meta, world: parsed.world, dir };
}
