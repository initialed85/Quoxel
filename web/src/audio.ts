/** Tiny procedural WebAudio SFX kit (no assets needed for phase 1). */
export class AudioFx {
	private ctx: AudioContext | null = null;
	private master: GainNode | null = null;
	private noiseBuffer: AudioBuffer | null = null;
	private ambientNodes: AudioNode[] = [];
	private enabled = true;
	private samples = new Map<string, AudioBuffer>();
	private sampleFiles: Record<string, string> = {
		guncock: "weapons_guncock",
		shotgn2: "weapons_shotgn2",
		sgun1: "weapons_sgun1",
		r_exp3: "weapons_r_exp3",
		ric1: "weapons_ric1",
		ric2: "weapons_ric2",
		ric3: "weapons_ric3",
		spike2: "weapons_spike2",
		tink1: "weapons_tink1",
		grenade: "weapons_grenade",
		bounce: "weapons_bounce",
		rocket1i: "weapons_rocket1i",
		lstart: "weapons_lstart",
		lhit: "weapons_lhit",
		ax1: "weapons_ax1",
		axhit1: "player_axhit1",
		axhit2: "player_axhit2",
		pickup: "weapons_pkup",
		lock4: "weapons_lock4",
		h2ohit1: "misc_h2ohit1",
		jump: "player_plyrjmp8",
		land: "player_land",
		land2: "player_land2",
		pain1: "player_pain1",
		health1: "items_health1",
	};

	/** Load the extracted Quake WAVs (optional; synth SFX remain the fallback). */
	async loadQuakeSamples(baseUrl: string): Promise<void> {
		this.init();
		if (!this.ctx) return;
		const ctx = this.ctx;
		await Promise.all(
			Object.entries(this.sampleFiles).map(async ([key, file]) => {
				try {
					const resp = await fetch(`${baseUrl}/sounds/${file}.wav`);
					if (!resp.ok) return;
					const buf = await resp.arrayBuffer();
					const audio = await ctx.decodeAudioData(buf);
					this.samples.set(key, audio);
				} catch {
					// keep synth fallback for this sound
				}
			}),
		);
	}

	/** Play a loaded Quake WAV sample; returns false if not loaded (caller can fall back to synth). */
	playSample(key: string, volume: number, rate = 1, delay = 0): boolean {
		return this.sample(key, volume, rate, delay);
	}

	private sample(key: string, volume: number, rate = 1, delay = 0): boolean {
		const ctx = this.ctx;
		const master = this.master;
		if (!ctx || !master || !this.enabled) return false;
		const buf = this.samples.get(key);
		if (!buf) return false;
		const src = ctx.createBufferSource();
		src.buffer = buf;
		src.playbackRate.value = rate;
		const g = ctx.createGain();
		g.gain.value = Math.max(0, Math.min(1.2, volume));
		src.connect(g);
		g.connect(master);
		src.start(ctx.currentTime + delay);
		return true;
	}

	init(): void {
		if (this.ctx) {
			if (this.ctx.state === "suspended") void this.ctx.resume();
			return;
		}
		const Ctor: typeof AudioContext | undefined =
			window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
		if (!Ctor) return;
		this.ctx = new Ctor();
		this.master = this.ctx.createGain();
		this.master.gain.value = 0.55;
		this.master.connect(this.ctx.destination);

		const len = Math.floor(this.ctx.sampleRate * 2);
		this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
		const data = this.noiseBuffer.getChannelData(0);
		for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

		this.startAmbient();
	}

	setEnabled(on: boolean): void {
		this.enabled = on;
		if (this.master && this.ctx) {
			this.master.gain.setTargetAtTime(on ? 0.55 : 0, this.ctx.currentTime, 0.05);
		}
	}

	get isEnabled(): boolean {
		return this.enabled;
	}

	get loadedSamples(): number {
		return this.samples.size;
	}

	private noise(opts: {
		dur: number;
		gain: number;
		type: BiquadFilterType;
		f0: number;
		f1?: number;
		q?: number;
		delay?: number;
		attack?: number;
	}): void {
		const ctx = this.ctx;
		const master = this.master;
		if (!ctx || !master || !this.noiseBuffer || !this.enabled) return;
		const t = ctx.currentTime + (opts.delay ?? 0);
		const dur = opts.dur;
		const src = ctx.createBufferSource();
		src.buffer = this.noiseBuffer;
		src.loop = true;
		const filter = ctx.createBiquadFilter();
		filter.type = opts.type;
		filter.Q.value = opts.q ?? 0.9;
		filter.frequency.setValueAtTime(Math.max(20, opts.f0), t);
		filter.frequency.exponentialRampToValueAtTime(Math.max(20, opts.f1 ?? opts.f0), t + dur);
		const g = ctx.createGain();
		g.gain.setValueAtTime(0.0001, t);
		g.gain.exponentialRampToValueAtTime(Math.max(0.0002, opts.gain), t + (opts.attack ?? 0.004));
		g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
		src.connect(filter);
		filter.connect(g);
		g.connect(master);
		src.start(t, Math.random() * 1.5);
		src.stop(t + dur + 0.05);
	}

	private tone(opts: {
		dur: number;
		gain: number;
		type: OscillatorType;
		f0: number;
		f1?: number;
		delay?: number;
	}): void {
		const ctx = this.ctx;
		const master = this.master;
		if (!ctx || !master || !this.enabled) return;
		const t = ctx.currentTime + (opts.delay ?? 0);
		const osc = ctx.createOscillator();
		osc.type = opts.type;
		osc.frequency.setValueAtTime(Math.max(20, opts.f0), t);
		osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.f1 ?? opts.f0), t + opts.dur);
		const g = ctx.createGain();
		g.gain.setValueAtTime(0.0001, t);
		g.gain.exponentialRampToValueAtTime(Math.max(0.0002, opts.gain), t + 0.003);
		g.gain.exponentialRampToValueAtTime(0.0001, t + opts.dur);
		osc.connect(g);
		g.connect(master);
		osc.start(t);
		osc.stop(t + opts.dur + 0.05);
	}

	/** Player's own weapon: punchy shotgun-ish blast. */
	fire(volume = 1): void {
		if (volume <= 0.01) return;
		if (this.sample("fire", volume, 0.94 + Math.random() * 0.12)) {
			this.sample("pump", volume * 0.55, 0.95 + Math.random() * 0.1, 0.3);
			return;
		}
		this.noise({ dur: 0.26, gain: 0.9 * volume, type: "bandpass", f0: 1800, f1: 260, q: 0.7, attack: 0.001 });
		this.noise({ dur: 0.4, gain: 0.55 * volume, type: "lowpass", f0: 700, f1: 120, q: 0.5, attack: 0.001 });
		this.tone({ dur: 0.22, gain: 0.75 * volume, type: "sine", f0: 150, f1: 42 });
		this.noise({ dur: 0.05, gain: 0.35 * volume, type: "highpass", f0: 4200, q: 0.5, attack: 0.0005 });
	}

	/** Debris/rock chunk blasting apart. */
	blast(volume = 1): void {
		if (volume <= 0.01) return;
		if (this.sample("blast", volume * 0.9, 0.82 + Math.random() * 0.2)) return;
		this.noise({ dur: 0.38, gain: 0.55 * volume, type: "lowpass", f0: 1300, f1: 180, q: 0.6, attack: 0.002 });
		this.tone({ dur: 0.26, gain: 0.4 * volume, type: "sine", f0: 95, f1: 36 });
	}

	impact(volume = 1): void {
		if (volume <= 0.01) return;
		const key = `ric${1 + Math.floor(Math.random() * 3)}`;
		if (this.sample(key, volume * 0.7, 0.9 + Math.random() * 0.25)) return;
		this.noise({ dur: 0.09, gain: 0.35 * volume, type: "bandpass", f0: 2400, f1: 900, q: 1.2, attack: 0.001 });
	}

	jump(): void {
		if (this.sample("jump", 0.7, 1)) return;
		this.tone({ dur: 0.12, gain: 0.14, type: "sine", f0: 180, f1: 240 });
	}

	land(): void {
		if (this.sample(Math.random() < 0.5 ? "land" : "land2", 0.7, 1)) return;
		this.noise({ dur: 0.14, gain: 0.3, type: "lowpass", f0: 420, f1: 110, q: 0.7 });
		this.tone({ dur: 0.14, gain: 0.22, type: "sine", f0: 110, f1: 48 });
	}

	step(): void {
		this.noise({ dur: 0.06, gain: 0.14, type: "bandpass", f0: 520 + Math.random() * 180, f1: 300, q: 1.1, attack: 0.001 });
	}

	private startAmbient(): void {
		const ctx = this.ctx;
		const master = this.master;
		if (!ctx || !master || !this.noiseBuffer) return;
		// low dread drone: two detuned saws through a slow lowpass + noise wash
		const droneGain = ctx.createGain();
		droneGain.gain.value = 0.035;
		const lp = ctx.createBiquadFilter();
		lp.type = "lowpass";
		lp.frequency.value = 180;
		lp.Q.value = 2;
		for (const f of [41, 41.7, 61.5]) {
			const osc = ctx.createOscillator();
			osc.type = "sawtooth";
			osc.frequency.value = f;
			osc.connect(lp);
			osc.start();
			this.ambientNodes.push(osc);
		}
		lp.connect(droneGain);
		droneGain.connect(master);

		const hiss = ctx.createBufferSource();
		hiss.buffer = this.noiseBuffer;
		hiss.loop = true;
		const bp = ctx.createBiquadFilter();
		bp.type = "bandpass";
		bp.frequency.value = 220;
		bp.Q.value = 0.6;
		const hissGain = ctx.createGain();
		hissGain.gain.value = 0.018;
		hiss.connect(bp);
		bp.connect(hissGain);
		hissGain.connect(master);
		hiss.start();
		this.ambientNodes.push(hiss);
	}
}
