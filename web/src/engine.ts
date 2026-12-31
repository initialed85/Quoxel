import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { SMAAPass } from "three/addons/postprocessing/SMAAPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { CEIL_Y, VOXEL_SIZE } from "../../shared/constants";

const FinalShader = {
	uniforms: {
		tDiffuse: { value: null as THREE.Texture | null },
		time: { value: 0 },
		resolution: { value: new THREE.Vector2(1, 1) },
		shake: { value: new THREE.Vector2(0, 0) },
		aberration: { value: 0.0012 },
		vignette: { value: 0.42 },
		grain: { value: 0.016 },
		flash: { value: new THREE.Color(0, 0, 0) },
	},
	vertexShader: /* glsl */ `
		varying vec2 vUv;
		void main() {
			vUv = uv;
			gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
		}
	`,
	fragmentShader: /* glsl */ `
		uniform sampler2D tDiffuse;
		uniform float time;
		uniform vec2 resolution;
		uniform vec2 shake;
		uniform float aberration;
		uniform float vignette;
		uniform float grain;
		uniform vec3 flash;
		varying vec2 vUv;

		void main() {
			vec2 uv = vUv + shake;
			vec2 dir = uv - 0.5;
			float amt = aberration * (0.35 + dot(dir, dir) * 2.5);
			vec3 col;
			col.r = texture2D(tDiffuse, uv + dir * amt).r;
			col.g = texture2D(tDiffuse, uv).g;
			col.b = texture2D(tDiffuse, uv - dir * amt).b;

			// vignette
			float v = 1.0 - vignette * pow(clamp(length(dir) * 1.35, 0.0, 1.0), 2.4);
			col *= v;

			// film grain (a touch stronger in the darks)
			float g = fract(sin(dot(uv * resolution + vec2(time * 60.0, time * 37.0), vec2(12.9898, 78.233))) * 43758.5453);
			float lum = dot(col, vec3(0.299, 0.587, 0.114));
			col += (g - 0.5) * grain * (0.35 + 0.65 * (1.0 - clamp(lum, 0.0, 1.0)));

			col += flash;
			gl_FragColor = vec4(col, 1.0);
		}
	`,
};

export class Engine {
	readonly renderer: THREE.WebGLRenderer;
	readonly scene = new THREE.Scene();
	readonly camera: THREE.PerspectiveCamera;
	readonly composer: EffectComposer;
	readonly bloomPass: UnrealBloomPass;
	readonly finalPass: ShaderPass;
	private smaaPass: SMAAPass;
	private outputPass: OutputPass;

	private hemi!: THREE.HemisphereLight;
	private ambient!: THREE.AmbientLight;
	private spot!: THREE.SpotLight;
	private lamps: THREE.PointLight[] = [];
	private shakeAmount = 0;
	private shakeTime = 0;
	private flashColor = new THREE.Color(0, 0, 0);
	private flashDecay = 12;
	private time = 0;

	constructor(canvas: HTMLCanvasElement) {
		this.renderer = new THREE.WebGLRenderer({
			canvas,
			antialias: false,
			powerPreference: "high-performance",
			stencil: false,
		});
		this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
		this.renderer.setSize(window.innerWidth, window.innerHeight);
		this.renderer.outputColorSpace = THREE.SRGBColorSpace;
		this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
		this.renderer.toneMappingExposure = 1.38;
		this.renderer.shadowMap.enabled = true;
		this.renderer.shadowMap.type = THREE.PCFShadowMap;

		this.scene.background = new THREE.Color(0x05070c);
		this.scene.fog = new THREE.FogExp2(0x0a0d14, 0.00065);

		this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 1, 4096);
		this.camera.rotation.order = "YXZ";
		this.scene.add(this.camera);

		// Ambient fill: cool sky above, warm bounce from below
		this.hemi = new THREE.HemisphereLight(0xaac2e0, 0x7a6e60, 1.0);
		this.scene.add(this.hemi);

		// Cool ambient lift so shadows read blue-ish against the warm lamps
		this.ambient = new THREE.AmbientLight(0x46506a, 0.55);
		this.scene.add(this.ambient);

		// Key light from above with shadows
		const spot = new THREE.SpotLight(0xfff1e0, 140, 1400, Math.PI / 2.1, 0.9, 1);
		spot.position.set(64 * VOXEL_SIZE, CEIL_Y * VOXEL_SIZE + 60, 64 * VOXEL_SIZE);
		spot.target.position.set(64 * VOXEL_SIZE, 16, 64 * VOXEL_SIZE);
		spot.castShadow = true;
		spot.shadow.mapSize.set(2048, 2048);
		spot.shadow.camera.near = 20;
		spot.shadow.camera.far = 900;
		spot.shadow.bias = -0.0015;
		spot.shadow.normalBias = 0.6;
		this.spot = spot;
		this.scene.add(spot);
		this.scene.add(spot.target);

		// Warm point lights sitting under the ceiling light panels
		for (const [lx, lz] of [
			[40, 40],
			[88, 40],
			[40, 88],
			[88, 88],
		]) {
			const p = new THREE.PointLight(0xffdcb0, 95, 700, 1);
			p.position.set(lx * VOXEL_SIZE, CEIL_Y * VOXEL_SIZE - 14, lz * VOXEL_SIZE);
			this.scene.add(p);
			this.lamps.push(p);
		}

		// post-processing chain
		this.composer = new EffectComposer(this.renderer);
		this.composer.addPass(new RenderPass(this.scene, this.camera));
		this.bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.38, 0.55, 0.86);
		this.composer.addPass(this.bloomPass);
		this.finalPass = new ShaderPass(FinalShader);
		this.composer.addPass(this.finalPass);
		this.smaaPass = new SMAAPass();
		this.composer.addPass(this.smaaPass);
		this.outputPass = new OutputPass();
		this.composer.addPass(this.outputPass);

		this.resize();
		window.addEventListener("resize", () => this.resize());
	}

	/** Arena uses dynamic lights; Quake maps are lit by baked lightmaps (MDL/viewmodel use a soft fill). */
	setWorldLightMode(mode: "arena" | "unlit"): void {
		const arena = mode === "arena";
		this.spot.intensity = arena ? 140 : 0;
		for (const p of this.lamps) p.intensity = arena ? 95 : 0;
		this.hemi.intensity = arena ? 1.0 : 0.65;
		this.ambient.intensity = arena ? 0.55 : 0.45;
	}

	resize(): void {
		const w = window.innerWidth;
		const h = window.innerHeight;
		this.camera.aspect = w / h;
		this.camera.updateProjectionMatrix();
		this.renderer.setSize(w, h);
		this.composer.setSize(w, h);
		this.bloomPass.setSize(w, h);
		this.smaaPass.setSize(w, h);
		this.finalPass.uniforms.resolution.value.set(w, h);
	}

	addShake(amount: number): void {
		this.shakeAmount = Math.min(1.2, this.shakeAmount + amount);
	}

	flash(r: number, g: number, b: number, decay = 12): void {
		this.flashColor.setRGB(r, g, b);
		this.flashDecay = decay;
	}

	update(dt: number): void {
		this.time += dt;
		const u = this.finalPass.uniforms;
		u.time.value = this.time;

		// decaying screen shake, jittered each frame
		this.shakeTime += dt * 60;
		if (this.shakeAmount > 0.0005) {
			const s = this.shakeAmount;
			const sx = Math.sin(this.shakeTime * 1.7) * 0.004 * s + (Math.random() - 0.5) * 0.006 * s;
			const sy = Math.cos(this.shakeTime * 2.3) * 0.004 * s + (Math.random() - 0.5) * 0.006 * s;
			u.shake.value.set(sx, sy);
			this.shakeAmount = Math.max(0, this.shakeAmount - dt * (3.5 + this.shakeAmount * 4));
		} else {
			u.shake.value.set(0, 0);
			this.shakeAmount = 0;
		}

		this.flashColor.multiplyScalar(Math.exp(-this.flashDecay * dt));
		u.flash.value.copy(this.flashColor);
	}

	render(dt: number): void {
		this.update(dt);
		this.composer.render(dt);
	}
}
