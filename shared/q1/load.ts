import { parseAtlasBinary, parseMapBinary, type Q1MapBinary, type Q1MapMeta } from "./format";

export interface Q1LoadedPack {
	meta: Q1MapMeta;
	binary: Q1MapBinary;
	atlas: { size: number; layers: number; data: Uint8Array };
}

/**
 * Load a converted Quake map. `read(path)` receives paths relative to the q1
 * asset root (e.g. "e1m1.json").
 */
export async function loadQ1Pack(
	mapName: string,
	readJson: (path: string) => Promise<Q1MapMeta>,
	readBytes: (path: string) => Promise<Uint8Array>,
): Promise<Q1LoadedPack> {
	const meta = await readJson(`${mapName}.json`);
	const [bin, atlasBuf] = await Promise.all([readBytes(`${mapName}.bin`), readBytes("atlas.bin")]);
	const binary = parseMapBinary(meta, bin);
	const atlas = parseAtlasBinary(atlasBuf);
	return { meta, binary, atlas };
}
