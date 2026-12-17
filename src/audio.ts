/** Original savanna music and effects, synthesized in the Web Audio API. */

const EIGHTH = 0.375;
const BARS = 40;
const EIGHTHS = BARS * 6; // 90 seconds exactly, in 6/8

const FLUTE_HZ = [293.66, 329.63, 349.23, 392.0, 440.0, 523.25];
const BASS_HZ = [73.42, 87.31, 98.0, 110.0, 130.81];
const BASS_DEG = [0, 0, 3, 4, 0, 2, 3, 0];
const FLUTE: number[] = [
  0, -1, -1, 2, -1, -1,
  4, -1, 3, -1, 2, -1,
  -1, -1, 0, -1, -1, 2,
  3, -1, -1, 4, -1, 2,
  0, -1, 2, -1, 4, -1,
  5, -1, 4, -1, 3, -1,
  2, -1, -1, 0, -1, -1,
  -1, -1, 2, -1, 0, -1,
];

export class SavannaAudio {
  ctx: AudioContext | null = null;
  private music!: GainNode;
  private fifth!: GainNode;
  private sfx!: GainNode;
  private noise!: AudioBuffer;
  private nextEighth = 0;
  private eighthIndex = 0;
  private started = false;
  muted = false;
  footsteps = 0;
  private musicLevel = 0.9;
  private birdAt = 0;

  unlock(): void {
    if (!this.ctx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctx();
      this.music = this.ctx.createGain();
      this.fifth = this.ctx.createGain();
      this.sfx = this.ctx.createGain();
      this.music.gain.value = this.musicLevel;
      this.fifth.gain.value = 0;
      this.sfx.gain.value = 1;
      this.fifth.connect(this.music);
      this.music.connect(this.ctx.destination);
      this.sfx.connect(this.ctx.destination);
      this.noise = this.makeNoise(2);
      this.startWind();
      this.birdAt = this.ctx.currentTime + 2;
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    if (!this.started) {
      this.started = true;
      this.nextEighth = this.ctx.currentTime + 0.08;
      this.eighthIndex = 0;
    }
  }

  get running(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  get musicGain(): number {
    return this.ctx ? this.musicLevel : 0;
  }

  get sfxGain(): number {
    return this.sfx ? this.sfx.gain.value : 0;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.musicLevel = muted ? 0 : 0.9;
    if (!this.ctx || !this.music) return;
    const now = this.ctx.currentTime;
    this.music.gain.cancelScheduledValues(now);
    this.music.gain.setValueAtTime(this.musicLevel, now);
  }

  toggleMute(): void {
    this.unlock();
    this.setMuted(!this.muted);
  }

  /** 0 far from camp, 1 inside the west camp. Fades the fifth-higher layer. */
  setCamp(amount: number): void {
    if (!this.ctx || !this.fifth) return;
    this.fifth.gain.setTargetAtTime(amount, this.ctx.currentTime, 0.45);
  }

  tick(): void {
    if (!this.ctx || !this.started) return;
    const t = this.ctx.currentTime;
    while (this.nextEighth < t + 0.28) {
      this.scheduleEighth(this.eighthIndex % EIGHTHS, this.nextEighth);
      this.eighthIndex++;
      this.nextEighth += EIGHTH;
    }
    if (t > this.birdAt) {
      this.chirp(t + 0.02);
      this.birdAt = t + 8 + Math.random() * 4;
    }
  }

  footstep(run: boolean): void {
    if (!this.ctx || !this.sfx) return;
    this.footsteps++;
    const time = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = (run ? 240 : 160) + Math.random() * 90;
    bp.Q.value = 0.7;
    const g = this.ctx.createGain();
    const vel = run ? 0.28 : 0.18;
    g.gain.setValueAtTime(vel, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.09);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.sfx);
    src.start(time);
    src.stop(time + 0.1);
  }

  attack(): void {
    if (!this.ctx || !this.sfx) return;
    const time = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 900;
    bp.Q.value = 0.6;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.42, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.07);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.sfx);
    src.start(time);
    src.stop(time + 0.08);
  }

  drumHit(): void {
    if (!this.ctx) return;
    this.drum(this.ctx.currentTime, 0.7, this.sfx);
  }

  chest(): void {
    if (!this.ctx || !this.sfx) return;
    const time = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(180, time);
    o.frequency.exponentialRampToValueAtTime(70, time + 0.22);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 600;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.22, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.28);
    o.connect(g);
    src.connect(lp);
    lp.connect(g);
    g.connect(this.sfx);
    o.start(time);
    o.stop(time + 0.3);
    src.start(time);
    src.stop(time + 0.3);
  }

  cloth(): void {
    if (!this.ctx || !this.sfx) return;
    const time = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1400;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.16, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.25);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.sfx);
    src.start(time);
    src.stop(time + 0.26);
  }

  slosh(): void {
    if (!this.ctx || !this.sfx) return;
    const time = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(220, time);
    o.frequency.exponentialRampToValueAtTime(90, time + 0.18);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.12, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.2);
    o.connect(g);
    g.connect(this.sfx);
    o.start(time);
    o.stop(time + 0.22);
  }

  private scheduleEighth(index: number, time: number): void {
    const inBar = index % 6;
    const bar = Math.floor(index / 6) % 8;
    const accent = inBar === 0 ? 0.55 : inBar === 3 ? 0.38 : inBar === 2 || inBar === 4 ? 0.16 : 0;
    if (accent) this.drum(time, accent, this.music);
    const shaker = inBar === 0 || inBar === 3 ? 0.07 : 0.035;
    this.shaker(time, shaker);

    if (inBar === 0) {
      const deg = BASS_DEG[bar % BASS_DEG.length];
      this.pluck(time, BASS_HZ[deg], 0.16, this.music);
      this.pluck(time, BASS_HZ[deg] * 1.5, 0.1, this.fifth);
    } else if (inBar === 3 && bar % 2 === 1) {
      const deg = BASS_DEG[(bar + 2) % BASS_DEG.length];
      this.pluck(time, BASS_HZ[deg] * 2, 0.07, this.music);
      this.pluck(time, BASS_HZ[deg] * 3, 0.05, this.fifth);
    }

    const phrase = index % FLUTE.length;
    const degree = FLUTE[phrase];
    if (degree >= 0) {
      const dur = FLUTE[(phrase + 1) % FLUTE.length] < 0 ? EIGHTH * 2.05 : EIGHTH * 0.95;
      this.flute(time, FLUTE_HZ[degree], dur, this.music, 0.07);
      this.flute(time, FLUTE_HZ[degree] * 1.5, dur, this.fifth, 0.055);
    }
  }

  private drum(time: number, vel: number, dest: GainNode): void {
    if (!this.ctx) return;
    const o = this.ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(148, time);
    o.frequency.exponentialRampToValueAtTime(52, time + 0.14);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vel, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.2);
    o.connect(g);
    g.connect(dest);
    o.start(time);
    o.stop(time + 0.22);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 280;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(vel * 0.45, time);
    ng.gain.exponentialRampToValueAtTime(0.001, time + 0.05);
    src.connect(bp);
    bp.connect(ng);
    ng.connect(dest);
    src.start(time);
    src.stop(time + 0.06);
  }

  private shaker(time: number, vel: number): void {
    if (!this.ctx) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 4500;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vel, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.045);
    src.connect(hp);
    hp.connect(g);
    g.connect(this.music);
    src.start(time);
    src.stop(time + 0.05);
  }

  private pluck(time: number, freq: number, vel: number, dest: GainNode): void {
    if (!this.ctx) return;
    const o = this.ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.value = freq;
    const o2 = this.ctx.createOscillator();
    o2.type = 'sine';
    o2.frequency.value = freq * 2;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vel, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 1.35);
    const g2 = this.ctx.createGain();
    g2.gain.setValueAtTime(vel * 0.35, time);
    g2.gain.exponentialRampToValueAtTime(0.001, time + 0.45);
    o.connect(g);
    g.connect(dest);
    o2.connect(g2);
    g2.connect(dest);
    o.start(time);
    o.stop(time + 1.4);
    o2.start(time);
    o2.stop(time + 0.5);
  }

  private flute(time: number, freq: number, dur: number, dest: GainNode, vel: number): void {
    if (!this.ctx) return;
    const o = this.ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(freq, time);
    o.frequency.linearRampToValueAtTime(freq * 1.012, time + dur * 0.7);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, time);
    g.gain.exponentialRampToValueAtTime(vel, time + 0.06);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = Math.max(200, freq * 2);
    bp.Q.value = 3.2;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(vel * 0.45, time);
    ng.gain.exponentialRampToValueAtTime(0.001, time + dur);
    o.connect(g);
    g.connect(dest);
    src.connect(bp);
    bp.connect(ng);
    ng.connect(dest);
    o.start(time);
    o.stop(time + dur + 0.02);
    src.start(time);
    src.stop(time + dur);
  }

  private chirp(time: number): void {
    if (!this.ctx || !this.sfx) return;
    const base = 1200 + Math.random() * 700;
    const notes = [base, base * 1.25, base * 0.92];
    notes.forEach((freq, i) => {
      const t0 = time + i * 0.11;
      const o = this.ctx!.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(freq, t0);
      o.frequency.exponentialRampToValueAtTime(freq * 1.08, t0 + 0.09);
      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.05, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.14);
      o.connect(g);
      g.connect(this.sfx);
      o.start(t0);
      o.stop(t0 + 0.16);
    });
  }

  private startWind(): void {
    if (!this.ctx || !this.sfx) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 480;
    const g = this.ctx.createGain();
    g.gain.value = 0.045;
    const lfo = this.ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const depth = this.ctx.createGain();
    depth.gain.value = 0.02;
    lfo.connect(depth);
    depth.connect(g.gain);
    src.connect(lp);
    lp.connect(g);
    g.connect(this.sfx);
    src.start();
    lfo.start();
  }

  private makeNoise(seconds: number): AudioBuffer {
    const ctx = this.ctx!;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  }
}
