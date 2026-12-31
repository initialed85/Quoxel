import * as THREE from "three";

/**
 * Unlit voxel material that samples a WebGL2 texture array (`sampler2DArray`).
 * uv comes from the geometry (world-aligned texture coordinates, wrapping
 * per layer) and `layer` picks the array slice. Vertex colours carry the baked
 * Quake lightmap light * ambient occlusion.
 */
export function createArrayMaterial(atlas: { size: number; layers: number; data: Uint8Array }, opts?: { anisotropy?: number; fog?: boolean }): THREE.MeshBasicMaterial {
	const tex = new THREE.DataArrayTexture(atlas.data, atlas.size, atlas.size, atlas.layers);
	tex.format = THREE.RGBAFormat;
	tex.type = THREE.UnsignedByteType;
	tex.wrapS = THREE.RepeatWrapping;
	tex.wrapT = THREE.RepeatWrapping;
	tex.minFilter = THREE.LinearMipmapLinearFilter;
	tex.magFilter = THREE.LinearFilter;
	tex.generateMipmaps = true;
	tex.anisotropy = Math.min(8, opts?.anisotropy ?? 4);
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.needsUpdate = true;

	// dummy map so that three defines USE_MAP and sets up vMapUv
	const dummy = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
	dummy.needsUpdate = true;

	const material = new THREE.MeshBasicMaterial({
		map: dummy,
		vertexColors: true,
		fog: opts?.fog ?? true,
	});

	material.onBeforeCompile = (shader) => {
		shader.uniforms.uArrayMap = { value: tex };
		shader.vertexShader = shader.vertexShader
			.replace("#include <common>", "#include <common>\nattribute float layer;\nvarying float vLayer;")
			.replace("#include <uv_vertex>", "#include <uv_vertex>\nvLayer = layer;");
		shader.fragmentShader = shader.fragmentShader
			.replace("#include <common>", "#include <common>\nuniform highp sampler2DArray uArrayMap;\nvarying float vLayer;")
			.replace(
				"#include <map_fragment>",
				`#ifdef USE_MAP
	vec4 sampledDiffuseColor = texture( uArrayMap, vec3( vMapUv, vLayer ) );
	diffuseColor *= sampledDiffuseColor;
#endif`,
			);
		if (!shader.fragmentShader.includes("sampledDiffuseColor = texture( uArrayMap")) {
			console.warn("[array-material] failed to patch map_fragment");
		}
	};
	material.customProgramCacheKey = () => "quoxel-array-material";
	// keep a reference so the array texture isn't GC'd
	(material as THREE.MeshBasicMaterial & { arrayMap?: THREE.DataArrayTexture }).arrayMap = tex;
	return material;
}
