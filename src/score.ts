/**
 * Live exploration score. Phrases are built as they are needed, and the
 * mix follows zone weights from `zoneWeights` plus elevation and motion.
 * Everything stays in a warm low-to-mid register.
 */

export interface ScoreScene {
  weights: { id: string; weight: number }[];
  /** 0 on the grass, 1 on the mesa cap. */
  elevation: number;
  /** 0 standing, 1 running. */
  motion: number;
}

const D2 = 73.42;
const IDS = ['crossing', 'camp', 'overlook', 'ruins', 'flats', 'oasis'] as const;
type ZoneId = (typeof IDS)[number];

const SCALES: Record<string, number[]> = {
  dorian: [0, 2, 3, 5, 7, 9],
  phrygian: [0, 1, 3, 5, 7, 8],
  mixolydian: [0, 2, 4, 5, 7, 9],
};

function clamp(v: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, v));
}

function hz(semi: number, root = D2): number {
  return root * 2 ** (semi / 12);
}

/** Flute stays between D4 and B4. */
function fluteHz(semi: number): number {
  let f = hz(semi, 293.66);
  if (f > 500) f /= 2;
  if (f < 280) f *= 2;
  return f;
}

type Phrase = 'rest' | 'ask' | 'breath' | 'answer';

export class GenerativeScore {
  private ctx: AudioContext;
  private out: GainNode;
  private noise: AudioBuffer;
  private bass: OscillatorNode;
  private bass2: OscillatorNode;
  private bassFilter: BiquadFilterNode;
  private bassGain: GainNode;
  private fifth: OscillatorNode;
  private fifthGain: GainNode;
  private pad: OscillatorNode;
  private padGain: GainNode;
  private w: Record<ZoneId, number> = { crossing: 1, camp: 0, overlook: 0, ruins: 0, flats: 0, oasis: 0 };
  private elevation = 0;
  private motion = 0;
  private next = 0;
  private lastClock = 0;
  private step = 0;
  private eighth = 0.46;
  private phrase: Phrase = 'rest';
  private left = 7;
  private motif: number[] = [0, 2, 3, 7, 3];
  private note = 0;
  private rng = 0x51a7c0de;
  phraseName: Phrase = 'rest';
  mood: ZoneId = 'crossing';
  private sounding = false;
  /** 0 dry grass, 1 wide mesa air. The reverb wet gain follows this. */
  space = 0.2;

  constructor(ctx: AudioContext, dest: AudioNode) {
    this.ctx = ctx;
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(dest);
    this.noise = this.makeNoise();

    this.bassFilter = ctx.createBiquadFilter();
    this.bassFilter.type = 'lowpass';
    this.bassFilter.frequency.value = 240;
    this.bassFilter.Q.value = 0.4;
    this.bassGain = ctx.createGain();
    this.bassGain.gain.value = 0.0001;
    this.bassFilter.connect(this.bassGain);
    this.bassGain.connect(this.out);

    this.bass = ctx.createOscillator();
    this.bass.type = 'triangle';
    this.bass.frequency.value = D2;
    this.bass2 = ctx.createOscillator();
    this.bass2.type = 'sine';
    this.bass2.frequency.value = D2 * 1.007;
    const bassMix = ctx.createGain();
    bassMix.gain.value = 0.55;
    this.bass.connect(this.bassFilter);
    this.bass2.connect(bassMix);
    bassMix.connect(this.bassFilter);

    this.fifth = ctx.createOscillator();
    this.fifth.type = 'sine';
    this.fifth.frequency.value = hz(7);
    this.fifthGain = ctx.createGain();
    this.fifthGain.gain.value = 0.0001;
    const fifthFilter = ctx.createBiquadFilter();
    fifthFilter.type = 'lowpass';
    fifthFilter.frequency.value = 320;
    this.fifth.connect(fifthFilter);
    fifthFilter.connect(this.fifthGain);
    this.fifthGain.connect(this.out);

    this.pad = ctx.createOscillator();
    this.pad.type = 'sine';
    this.pad.frequency.value = hz(12);
    this.padGain = ctx.createGain();
    this.padGain.gain.value = 0.0001;
    const padFilter = ctx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.value = 420;
    this.pad.connect(padFilter);
    padFilter.connect(this.padGain);
    this.padGain.connect(this.out);

    const lfo = ctx.createOscillator();
    lfo.frequency.value = 4.2;
    const depth = ctx.createGain();
    depth.gain.value = 1.1;
    lfo.connect(depth);
    depth.connect(this.bass.frequency);
    lfo.start();
    this.bass.start();
    this.bass2.start();
    this.fifth.start();
    this.pad.start();
  }

  start(when: number): void {
    this.sounding = true;
    this.next = when + 0.12;
    const now = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(now);
    this.out.gain.setValueAtTime(0.0001, now);
    this.out.gain.linearRampToValueAtTime(1, now + 2.4);
  }

  setAudible(on: boolean, seconds: number): void {
    this.sounding = on;
    if (!on) this.next = 0;
    const now = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(now);
    this.out.gain.setValueAtTime(Math.max(0.0001, this.out.gain.value), now);
    this.out.gain.linearRampToValueAtTime(on ? 1 : 0.0001, now + seconds);
  }

  update(dt: number, scene: ScoreScene): void {
    const nowClock = this.ctx.currentTime;
    const elapsed = this.lastClock ? Math.min(1, Math.max(0.001, nowClock - this.lastClock)) : Math.max(0.001, dt);
    this.lastClock = nowClock;
    const k = 1 - Math.exp(-3.4 * elapsed);
    for (const id of IDS) {
      const target = scene.weights.find((w) => w.id === id)?.weight ?? 0;
      this.w[id] += (target - this.w[id]) * k;
    }
    this.elevation += (scene.elevation - this.elevation) * k;
    this.motion += (scene.motion - this.motion) * k;
    this.mood = this.dominant();
    this.space = clamp(this.w.overlook * 0.75 + this.elevation * 0.85 + this.w.flats * 0.25, 0, 1);
    this.phraseName = this.phrase;
    this.glideBed();

    const now = this.ctx.currentTime;
    const eighthTarget = 0.5 - this.motion * 0.07 + this.w.overlook * 0.05 + this.w.flats * 0.04 - this.w.camp * 0.04;
    this.eighth += (eighthTarget - this.eighth) * 0.04;
    if (!this.sounding) return;
    if (this.next < now) this.next = now + 0.06;
    while (this.next < now + 0.28) {
      this.schedule(this.step, this.next);
      this.step += 1;
      this.next += this.eighth;
    }
  }

  blend(): Record<ZoneId, number> {
    return { ...this.w };
  }

  private dominant(): ZoneId {
    let best: ZoneId = 'crossing';
    let n = 0.22;
    for (const id of IDS) {
      if (this.w[id] > n) {
        best = id;
        n = this.w[id];
      }
    }
    return best;
  }

  private glideBed(): void {
    const now = this.ctx.currentTime;
    const camp = this.w.camp;
    const flats = this.w.flats;
    const ruins = this.w.ruins;
    const bed = Math.max(this.w.crossing, 1 - clamp(camp + this.w.overlook + ruins + flats + this.w.oasis, 0, 1));
    const bassDb = 0.07 * (0.45 + bed * 0.6 + flats * 0.45 + ruins * 0.35);
    this.bass.frequency.setTargetAtTime(D2, now, 0.8);
    this.bass2.frequency.setTargetAtTime(D2 * 1.006, now, 0.8);
    this.bassGain.gain.setTargetAtTime(bassDb, now, 0.6);
    this.bassFilter.frequency.setTargetAtTime(200 + camp * 40 + this.motion * 30, now, 0.5);
    const fifthSemi = camp > this.w.overlook ? 5 : 7;
    this.fifth.frequency.setTargetAtTime(hz(fifthSemi), now, 0.7);
    const fifthGain = 0.045 * clamp(camp * 0.9 + this.w.overlook * 0.55 + this.elevation * 0.45, 0, 1);
    this.fifthGain.gain.setTargetAtTime(Math.max(0.0001, fifthGain), now, 0.7);
    const still = 1 - clamp(this.motion * 1.4, 0, 1);
    this.pad.frequency.setTargetAtTime(hz(ruins > 0.4 ? 1 : 12), now, 1);
    this.padGain.gain.setTargetAtTime(0.035 * still * (0.4 + bed + this.space * 0.5), now, 0.8);
  }

  private schedule(step: number, time: number): void {
    this.left -= 1;
    if (this.left <= 0) this.advance();
    const scale = this.scale();
    const savanna = Math.max(this.w.crossing, 0.25);
    if (this.phrase === 'ask' || this.phrase === 'answer') {
      const slot = this.note;
      this.note += 1;
      const play = slot < this.motif.length && (slot % 2 === 0 || this.roll() > 0.72);
      if (play) {
        const degree = this.motif[Math.min(slot, this.motif.length - 1)] % scale.length;
        const semi = scale[degree];
        const air = 0.45 * savanna + 0.35 * this.w.flats + 0.4 * this.w.oasis + 0.3 * this.w.overlook;
        if (air > 0.08 && this.roll() > 0.18) this.flute(time, fluteHz(semi), 0.034 * air, this.phrase === 'answer' ? 0.7 : 0.95);
        if ((savanna > 0.3 || this.w.oasis > 0.35) && slot % 2 === 0) this.pluck(time, hz(semi, 110), 0.05 * (savanna + this.w.oasis));
      }
    } else if (this.roll() > 0.82 && savanna > 0.3) {
      this.pluck(time, hz(this.roll() > 0.5 ? 0 : 7, 110), 0.03 * savanna);
    }

    const groove = this.w.camp * (0.35 + this.motion * 0.7) + this.motion * 0.18;
    if (groove > 0.12 && step % 4 === 0) this.tom(time, 0.07 * groove);
    if (groove > 0.28 && step % 4 === 2) this.conga(time, 0.045 * groove);
    if (this.motion > 0.45 && step % 2 === 1) this.shaker(time, 0.012 * this.motion);

    const horn = this.w.overlook * 0.7 + this.elevation * 0.6;
    if (horn > 0.28 && step % 16 === 4) this.horn(time, hz(this.roll() > 0.5 ? 12 : 19), 0.04 * horn);

    if (this.w.ruins > 0.4 && step % 13 === 2) this.chime(time, fluteHz(this.w.ruins > 0.7 ? 0 : 5), 0.028 * this.w.ruins);
    if ((this.w.ruins > 0.35 || this.w.flats > 0.4) && this.phrase === 'ask' && this.note === 1) {
      this.sigh(time, hz(this.w.ruins > this.w.flats ? 1 : 0), 0.04 * Math.max(this.w.ruins, this.w.flats));
    }
  }

  private scale(): number[] {
    if (this.w.ruins > 0.45 && this.w.ruins >= this.w.oasis) return SCALES.phrygian;
    if (this.w.oasis > 0.45) return SCALES.mixolydian;
    return SCALES.dorian;
  }

  private advance(): void {
    if (this.phrase === 'rest') {
      this.phrase = 'ask';
      this.motif = this.makeMotif(1);
      this.left = 6 + (this.rollInt() % 4);
    } else if (this.phrase === 'ask') {
      this.phrase = 'breath';
      this.left = 2 + (this.rollInt() % 3);
    } else if (this.phrase === 'breath') {
      this.phrase = 'answer';
      this.motif = this.vary(this.motif);
      this.left = 5 + (this.rollInt() % 5);
    } else {
      this.phrase = 'rest';
      this.left = 5 + (this.rollInt() % 7);
    }
    this.note = 0;
  }

  private makeMotif(bias: number): number[] {
    const len = 4 + (this.rollInt() % 3);
    const notes: number[] = [0];
    let p = 0;
    for (let i = 1; i < len; i++) {
      const step = (this.rollInt() % 5) - 2 + bias;
      p = clamp(p + step, 0, 5);
      notes.push(p);
    }
    return notes;
  }

  private vary(motif: number[]): number[] {
    return motif.map((n, i) => clamp(5 - n + (i === motif.length - 1 ? 0 : this.rollInt() % 3 - 1), 0, 5));
  }

  private roll(): number {
    this.rng = (Math.imul(this.rng, 1664525) + 1013904223) >>> 0;
    return this.rng / 4294967296;
  }

  private rollInt(): number {
    return this.rng = (Math.imul(this.rng, 1664525) + 1013904223) >>> 0;
  }

  private flute(time: number, freq: number, vel: number, dur: number): void {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(freq * 0.985, time);
    o.frequency.exponentialRampToValueAtTime(freq, time + 0.14);
    o.frequency.linearRampToValueAtTime(freq * 1.008, time + dur * 0.8);
    const body = ctx.createOscillator();
    body.type = 'triangle';
    body.frequency.setValueAtTime(freq, time);
    const g = this.envelope(time, dur, vel, 0.08);
    const quiet = ctx.createGain();
    quiet.gain.value = 0.18;
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 720;
    const breath = ctx.createBufferSource();
    breath.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = Math.min(640, freq * 1.4);
    bp.Q.value = 2.2;
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.0001, time);
    bg.gain.exponentialRampToValueAtTime(vel * 0.22, time + 0.1);
    bg.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    o.connect(filt);
    body.connect(quiet);
    quiet.connect(filt);
    filt.connect(g);
    breath.connect(bp);
    bp.connect(bg);
    bg.connect(g);
    o.start(time);
    body.start(time);
    breath.start(time);
    o.stop(time + dur + 0.05);
    body.stop(time + dur + 0.05);
    breath.stop(time + dur + 0.05);
  }

  private pluck(time: number, freq: number, vel: number): void {
    const ctx = this.ctx;
    const f = clamp(freq, 80, 280);
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(f * 1.01, time);
    o.frequency.exponentialRampToValueAtTime(f, time + 0.08);
    const g = this.envelope(time, 1.05, vel, 0.012);
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.setValueAtTime(680, time);
    filt.frequency.exponentialRampToValueAtTime(280, time + 0.7);
    o.connect(filt);
    filt.connect(g);
    o.start(time);
    o.stop(time + 1.1);
  }

  private horn(time: number, freq: number, vel: number): void {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = clamp(freq, 130, 260);
    const over = ctx.createOscillator();
    over.type = 'triangle';
    over.frequency.value = o.frequency.value;
    const quiet = ctx.createGain();
    quiet.gain.value = 0.22;
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 480;
    const g = this.envelope(time, 2.4, vel, 0.45);
    o.connect(filt);
    over.connect(quiet);
    quiet.connect(filt);
    filt.connect(g);
    o.start(time);
    over.start(time);
    o.stop(time + 2.5);
    over.stop(time + 2.5);
  }

  private sigh(time: number, freq: number, vel: number): void {
    const o = this.ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(freq * 1.01, time);
    o.frequency.linearRampToValueAtTime(freq * 0.985, time + 2.2);
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 260;
    const g = this.envelope(time, 2.6, vel, 0.5);
    o.connect(filt);
    filt.connect(g);
    o.start(time);
    o.stop(time + 2.7);
  }

  private tom(time: number, vel: number): void {
    const o = this.ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(118, time);
    o.frequency.exponentialRampToValueAtTime(62, time + 0.22);
    const g = this.envelope(time, 0.38, vel, 0.008);
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 280;
    o.connect(filt);
    filt.connect(g);
    o.start(time);
    o.stop(time + 0.4);
  }

  private conga(time: number, vel: number): void {
    const o = this.ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(196, time);
    o.frequency.exponentialRampToValueAtTime(110, time + 0.12);
    const g = this.envelope(time, 0.22, vel, 0.006);
    o.connect(g);
    o.start(time);
    o.stop(time + 0.24);
  }

  private shaker(time: number, vel: number): void {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1400;
    bp.Q.value = 0.7;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vel, time);
    g.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.out);
    src.start(time);
    src.stop(time + 0.06);
  }

  private chime(time: number, freq: number, vel: number): void {
    const partials = [1, 2.02, 2.76];
    const gains = [1, 0.22, 0.08];
    partials.forEach((p, i) => {
      const o = this.ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = clamp(freq * p, 180, 640);
      const g = this.envelope(time, 1.8, vel * gains[i], 0.01);
      o.connect(g);
      o.start(time);
      o.stop(time + 1.85);
    });
  }

  private envelope(time: number, dur: number, peak: number, attack: number): GainNode {
    const g = this.ctx.createGain();
    const a = Math.max(0.008, attack);
    const level = Math.max(0.0002, peak);
    g.gain.setValueAtTime(0.0001, time);
    g.gain.exponentialRampToValueAtTime(level, time + a);
    g.gain.exponentialRampToValueAtTime(0.0001, time + Math.max(dur, a + 0.05));
    g.connect(this.out);
    return g;
  }

  private makeNoise(): AudioBuffer {
    const len = Math.floor(this.ctx.sampleRate * 1.5);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  }
}
