import * as THREE from "three";
import { sampleLight, type Q1LightVolume, type Q1MapMeta } from "../../../shared/q1/format";
import type { VoxelWorld } from "../../../shared/voxel/world";
import { createMdlInstance, parseMdl, type Mdl, type MdlInstance } from "./mdl";

interface ItemView {
	inst: MdlInstance;
	baseX: number;
	baseY: number;
	baseZ: number;
	phase: number;
	spawn: number;
}

/**
 * Renders the Quake item entities (weapons, armor, artifacts) as their real
 * MDL models, bobbing/spinning like the original game, tinted by the map's
 * baked light at their spawn point.
 */
export class ItemEntities {
	readonly group = new THREE.Group();
	private items: ItemView[] = [];
	private mdls = new Map<string, Mdl>();
	private dispose: () => void = () => {};

	static async load(
		scene: THREE.Scene,
		meta: Q1MapMeta,
		world: VoxelWorld,
		light: Q1LightVolume,
		readBytes: (path: string) => Promise<Uint8Array>,
	): Promise<ItemEntities> {
		const out = new ItemEntities();
		scene.add(out.group);

		// palette
		const palette = await readBytes("palette.lmp");
		const lightRgb: [number, number, number] = [0.5, 0.5, 0.5];

		for (const item of meta.items) {
			if (!out.mdls.has(item.mdl)) {
				try {
					const bytes = await readBytes(`mdl/${item.mdl}`);
					out.mdls.set(item.mdl, parseMdl(bytes, palette));
				} catch (err) {
					console.warn("[items] failed to load mdl", item.mdl, err);
					continue;
				}
			}
			const mdl = out.mdls.get(item.mdl)!;
			sampleLight(light, world, item.origin[0], item.origin[1] + 16, item.origin[2], lightRgb);
			const boost = 3.2;
			const tint: [number, number, number] = [
				Math.min(1.5, Math.max(0.25, lightRgb[0] * boost)),
				Math.min(1.5, Math.max(0.25, lightRgb[1] * boost)),
				Math.min(1.5, Math.max(0.25, lightRgb[2] * boost)),
			];
			const inst = createMdlInstance(mdl, 0, tint);
			inst.mesh.position.set(item.origin[0], item.origin[1], item.origin[2]);
			inst.mesh.frustumCulled = true;
			out.group.add(inst.mesh);
			out.items.push({
				inst,
				baseX: item.origin[0],
				baseY: item.origin[1],
				baseZ: item.origin[2],
				phase: Math.random() * Math.PI * 2,
				spawn: item.origin[1],
			});
		}
		return out;
	}

	update(time: number, cameraPos: THREE.Vector3): void {
		for (const it of this.items) {
			// Quake item_bob: tiny hover + slow yaw spin
			const dx = it.baseX - cameraPos.x;
			const dz = it.baseZ - cameraPos.z;
			if (dx * dx + dz * dz > 1800 * 1800) continue;
			const bob = Math.sin(time * 2 + it.phase) * 2.5;
			it.inst.mesh.position.set(it.baseX, it.baseY + bob + 8, it.baseZ);
			it.inst.mesh.rotation.y = time * 1.6 + it.phase;
		}
	}

	disposeAll(): void {
		this.dispose();
	}
}
