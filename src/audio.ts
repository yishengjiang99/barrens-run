/** Savanna music (Red Mesa Dusk, synthesized fallback) and ElevenLabs effects. */

import { computeSpatialParams, computeVoiceSpatialParams, type SpatialParams, type Vec3 } from './spatial';
import { GenerativeScore, type ScoreScene } from './score';
import type { CharId } from './actors';
import { CAMP, terrainHeight } from './terrain';

interface VoiceTap {
  stream: MediaStream;
  sink: HTMLAudioElement;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  filter: BiquadFilterNode;
  leftDelay: DelayNode;
  rightDelay: DelayNode;
  leftGain: GainNode;
  rightGain: GainNode;
  hang: number;
  speaking: boolean;
}

export const SFX_IDS = [
  'footstep_1',
  'footstep_2',
  'footstep_3',
  'jump',
  'land',
  'attack_outrunner',
  'attack_plainswalker',
  'attack_bristle',
  'attack_strider',
  'interact_drum',
  'interact_chest',
  'interact_water',
  'interact_banner',
  'bird_call_1',
  'bird_call_2',
] as const;

export type SfxId = (typeof SFX_IDS)[number];

const BIRD_PATHS = [
  { cx: 10, cz: -20, r: 28, y: 18, speed: 0.08, phase: 0 },
  { cx: -20, cz: 30, r: 22, y: 16, speed: 0.11, phase: 1.2 },
  { cx: 40, cz: 40, r: 18, y: 20, speed: 0.09, phase: 2.1 },
  { cx: -60, cz: -10, r: 16, y: 15, speed: 0.13, phase: 0.4 },
  { cx: 0, cz: 80, r: 26, y: 22, speed: 0.07, phase: 3 },
];

const EIGHTH = 0.375;
const BARS = 40;
const EIGHTHS = BARS * 6; // 90 seconds exactly, in 6/8

// D Dorian, wide leaps (fifths and the octave) and long silences so the wind can breathe.
const FLUTE_HZ = [293.66, 329.63, 349.23, 392.0, 440.0, 493.88, 523.25, 587.33];
const BASS_HZ = [73.42, 87.31, 98.0, 110.0, 130.81];
const BASS_DEG = [0, 0, 3, 4, 0, 2, 3, 0];
const FLUTE: number[] = [
  0, -1, -1, 4, -1, -1,
  7, -1, -1, 2, -1, -1,
  -1, -1, -1, -1, -1, -1,
  -1, -1, -1, -1, -1, -1,
  -1, -1, -1, -1, -1, -1,
  -1, -1, -1, -1, -1, -1,
  -1, -1, -1, -1, -1, -1,
  3, -1, -1, 0, -1, 4,
  -1, 7, -1, -1, -1, -1,
  -1, -1, -1, -1, -1, -1,
  -1, -1, -1, -1, -1, -1,
  -1, -1, -1, -1, -1, -1,
  -1, -1, -1, -1, -1, -1,
  -1, -1, -1, -1, -1, -1,
  6, -1, 3, -1, 0, -1,
  -1, -1, -1, -1, -1, -1,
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
  private musicLevel = 0;
  private birdAt = 0;
  private birdIndex = 0;
  private buffers = new Map<SfxId, AudioBuffer>();
  private preloadStarted = false;
  private listener: Vec3 = { x: 0, y: 1.6, z: 0 };
  private hearRight: Vec3 = { x: 1, y: 0, z: 0 };
  readonly loadedIds: SfxId[] = [];
  readonly ambienceIds: string[] = [];
  private windBuffer: AudioBuffer | null = null;
  private fireBuffer: AudioBuffer | null = null;
  private windNext = 0;
  private fireNext = 0;
  private synthWind: GainNode | null = null;
  private fireFilter: BiquadFilterNode | null = null;
  private fireLeftDelay: DelayNode | null = null;
  private fireRightDelay: DelayNode | null = null;
  private fireLeftGain: GainNode | null = null;
  private fireRightGain: GainNode | null = null;
  private score!: GainNode;
  private wet: GainNode | null = null;
  private trackBus: GainNode | null = null;
  private live: GenerativeScore | null = null;
  private trackBuffer: AudioBuffer | null = null;
  private trackNext = 0;
  private trackIntro = true;
  /** Live exploration score, the recorded dusk track, or the old synth if that file fails. */
  private musicMode: 'live' | 'track' = 'live';
  private trackFailed = false;
  private sceneMood: ScoreScene = { weights: [], elevation: 0, motion: 0 };
  /**
   * Red Mesa Dusk is mastered at -16.5 LUFS. The wind bed is -20.1 LUFS
   * and then attenuated by 0.4, so 0.14 puts the recording about 5 dB under it.
   * The live score is quieter per voice, so its bus sits a little higher.
   */
  private readonly trackLevel = 0.14;
  private readonly liveLevel = 0.36;
  private readonly synthLevel = 0.9;
  private voiceBus: GainNode | null = null;
  private voices = new Map<string, VoiceTap>();
  private micAnalyser: AnalyserNode | null = null;
  private micHang = 0;
  private meterBuf = new Float32Array(512);
  private micTalking = false;

  unlock(): void {
    if (!this.ctx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctx();
      this.music = this.ctx.createGain();
      this.fifth = this.ctx.createGain();
      this.sfx = this.ctx.createGain();
      this.score = this.ctx.createGain();
      this.music.gain.value = 0;
      this.musicLevel = 0;
      this.fifth.gain.value = 0;
      this.sfx.gain.value = 1;
      this.score.gain.value = 1;
      const dry = this.ctx.createGain();
      const wet = this.ctx.createGain();
      dry.gain.value = 0.74;
      wet.gain.value = 0.4;
      this.wet = wet;
      const convolver = this.ctx.createConvolver();
      convolver.buffer = this.makePlainsImpulse();
      this.score.connect(dry);
      dry.connect(this.music);
      this.score.connect(convolver);
      convolver.connect(wet);
      wet.connect(this.music);
      this.trackBus = this.ctx.createGain();
      this.trackBus.gain.value = 0;
      this.trackBus.connect(this.music);
      this.fifth.connect(this.score);
      this.music.connect(this.ctx.destination);
      this.sfx.connect(this.ctx.destination);
      this.voiceBus = this.ctx.createGain();
      this.voiceBus.gain.value = 1;
      this.voiceBus.connect(this.ctx.destination);
      this.noise = this.makeNoise(2);
      this.startWind();
      this.birdAt = this.ctx.currentTime + 2;
      void this.preload();
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    if (!this.started) {
      this.started = true;
      this.live = new GenerativeScore(this.ctx, this.score);
      this.live.start(this.ctx.currentTime);
      if (!this.muted) this.approachMusic(this.liveLevel, 2.4);
      void this.loadSoundtrack();
    }
  }

  get soundtrack(): 'live' | 'track' | 'synth' {
    if (this.musicMode === 'track' && this.trackFailed) return 'synth';
    return this.musicMode;
  }

  get mood(): string {
    return this.live?.mood ?? 'crossing';
  }

  get phrase(): string {
    return this.live?.phraseName ?? 'rest';
  }

  get blend(): Record<string, number> {
    return this.live?.blend() ?? {};
  }

  get musicDuration(): number {
    return this.trackBuffer?.duration ?? 0;
  }

  /** True once a copy of Red Mesa Dusk has been scheduled on the music bus. */
  get scorePlaying(): boolean {
    return this.musicMode === 'track' && this.trackNext > 0;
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

  /** Voice is not behind the music mute. 1 after the context starts. */
  get voiceGain(): number {
    return this.voiceBus ? this.voiceBus.gain.value : 0;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.musicLevel = muted ? 0 : this.openLevel();
    this.approachMusic(this.musicLevel, 0.22);
  }

  /** Live generative score, or Red Mesa Dusk when the recording is selected. */
  toggleMusicMode(): 'live' | 'track' | 'synth' {
    this.unlock();
    this.musicMode = this.musicMode === 'live' ? 'track' : 'live';
    const toTrack = this.musicMode === 'track';
    this.live?.setAudible(!toTrack, 1.15);
    if (this.trackBus && this.ctx) {
      const now = this.ctx.currentTime;
      this.trackBus.gain.cancelScheduledValues(now);
      this.trackBus.gain.setValueAtTime(Math.max(0.0001, this.trackBus.gain.value), now);
      this.trackBus.gain.linearRampToValueAtTime(toTrack && !this.trackFailed ? 1 : 0.0001, now + 1.15);
    }
    if (toTrack && this.trackFailed) this.beginSynth();
    if (!this.muted) this.approachMusic(this.openLevel(), 1.15);
    return this.soundtrack;
  }

  setScene(weights: { id: string; weight: number }[], elevation: number, motion: number): void {
    this.sceneMood = { weights, elevation, motion };
  }

  private openLevel(): number {
    if (this.musicMode === 'live') return this.liveLevel;
    return this.trackFailed ? this.synthLevel : this.trackLevel;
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

  tick(dt = 1 / 60): void {
    if (!this.ctx || !this.started) return;
    const t = this.ctx.currentTime;
    if (this.live) this.live.update(dt, this.sceneMood);
    if (this.wet && this.live) this.wet.gain.setTargetAtTime(0.32 + 0.4 * this.live.space, t, 0.9);
    if (this.soundtrack === 'synth') {
      while (this.nextEighth < t + 0.28) {
        this.scheduleEighth(this.eighthIndex % EIGHTHS, this.nextEighth);
        this.eighthIndex++;
        this.nextEighth += EIGHTH;
      }
    }
    this.pumpLoops();
    this.updateCampfireSpace();
    if (t > this.birdAt) {
      const path = BIRD_PATHS[this.birdIndex % BIRD_PATHS.length];
      const angle = t * path.speed + path.phase;
      const id: SfxId = this.birdIndex % 2 === 0 ? 'bird_call_1' : 'bird_call_2';
      this.birdIndex++;
      this.playSpatial(id, {
        x: path.cx + Math.cos(angle) * path.r,
        y: path.y,
        z: path.cz + Math.sin(angle) * path.r * 0.75,
      }, 0.7);
      this.birdAt = t + 8 + Math.random() * 4;
    }
  }

  setListener(position: Vec3, cameraRight: Vec3): void {
    this.listener = position;
    this.hearRight = cameraRight;
  }

  /**
   * Remote voice. A muted `<audio>` element keeps Chromium pumping the
   * MediaStream into WebAudio. The graph itself is what you hear.
   */
  hearVoice(id: string, stream: MediaStream): void {
    this.unlock();
    if (!this.ctx || !this.voiceBus) return;
    this.dropVoice(id);
    const ctx = this.ctx;
    const sink = document.createElement('audio');
    sink.muted = true;
    sink.autoplay = true;
    sink.setAttribute('playsinline', '');
    sink.srcObject = stream;
    sink.style.display = 'none';
    document.body.appendChild(sink);
    void sink.play().catch(() => { /* muted autoplay can still reject; the graph remains */ });
    let source: MediaStreamAudioSourceNode;
    try {
      source = ctx.createMediaStreamSource(stream);
    } catch {
      sink.pause();
      sink.srcObject = null;
      sink.remove();
      return;
    }
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.65;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 18000;
    filter.Q.value = 0.7;
    const leftDelay = ctx.createDelay(0.05);
    const rightDelay = ctx.createDelay(0.05);
    const leftGain = ctx.createGain();
    const rightGain = ctx.createGain();
    leftGain.gain.value = 0;
    rightGain.gain.value = 0;
    const merger = ctx.createChannelMerger(2);
    source.connect(analyser);
    source.connect(filter);
    filter.connect(leftDelay);
    filter.connect(rightDelay);
    leftDelay.connect(leftGain);
    rightDelay.connect(rightGain);
    leftGain.connect(merger, 0, 0);
    rightGain.connect(merger, 0, 1);
    merger.connect(this.voiceBus);
    this.voices.set(id, {
      stream,
      sink,
      source,
      analyser,
      filter,
      leftDelay,
      rightDelay,
      leftGain,
      rightGain,
      hang: 0,
      speaking: false,
    });
  }

  dropVoice(id: string): void {
    const tap = this.voices.get(id);
    if (!tap) return;
    this.voices.delete(id);
    try { tap.source.disconnect(); } catch { /* already torn down */ }
    try { tap.filter.disconnect(); } catch { /* already torn down */ }
    try { tap.leftDelay.disconnect(); } catch { /* already torn down */ }
    try { tap.rightDelay.disconnect(); } catch { /* already torn down */ }
    try { tap.leftGain.disconnect(); } catch { /* already torn down */ }
    try { tap.rightGain.disconnect(); } catch { /* already torn down */ }
    tap.sink.pause();
    tap.sink.srcObject = null;
    tap.sink.remove();
  }

  dropAllVoices(): void {
    for (const id of [...this.voices.keys()]) this.dropVoice(id);
  }

  get voiceLinks(): number {
    return this.voices.size;
  }

  meterMic(stream: MediaStream | null): void {
    this.unlock();
    if (!this.ctx || !stream) {
      this.micAnalyser = null;
      this.micHang = 0;
      return;
    }
    try {
      const source = this.ctx.createMediaStreamSource(stream);
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.65;
      source.connect(analyser);
      this.micAnalyser = analyser;
    } catch {
      this.micAnalyser = null;
    }
  }

  /** Steer each open voice toward the speaker's current place. */
  updateVoices(positions: ReadonlyMap<string, Vec3>): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const hangNow = performance.now();
    for (const [id, tap] of this.voices) {
      const pos = positions.get(id);
      const spatial = pos
        ? computeVoiceSpatialParams(this.listener, this.hearRight, pos)
        : null;
      const gainL = spatial ? spatial.leftGain : 0;
      const gainR = spatial ? spatial.rightGain : 0;
      const delayL = spatial ? spatial.leftDelaySec : 0;
      const delayR = spatial ? spatial.rightDelaySec : 0;
      const cutoff = spatial ? spatial.lowpassHz : 18000;
      tap.filter.frequency.setTargetAtTime(cutoff, now, 0.06);
      tap.leftDelay.delayTime.setTargetAtTime(delayL, now, 0.04);
      tap.rightDelay.delayTime.setTargetAtTime(delayR, now, 0.04);
      tap.leftGain.gain.setTargetAtTime(gainL, now, 0.06);
      tap.rightGain.gain.setTargetAtTime(gainR, now, 0.06);
      tap.speaking = this.hot(tap.analyser, hangNow, tap);
    }
    if (this.micAnalyser) {
      const mic = { hang: this.micHang };
      this.micTalking = this.hot(this.micAnalyser, hangNow, mic);
      this.micHang = mic.hang;
    } else {
      this.micTalking = false;
    }
  }

  voiceSpeaking(id: string): boolean {
    return this.voices.get(id)?.speaking ?? false;
  }

  get micSpeaking(): boolean {
    return this.micTalking;
  }

  private hot(analyser: AnalyserNode, now: number, tap: { hang: number }): boolean {
    if (this.meterBuf.length !== analyser.fftSize) this.meterBuf = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(this.meterBuf);
    let sum = 0;
    for (let i = 0; i < this.meterBuf.length; i++) sum += this.meterBuf[i] * this.meterBuf[i];
    const rms = Math.sqrt(sum / Math.max(1, this.meterBuf.length));
    if (rms >= 0.02) tap.hang = now + 240;
    return now < tap.hang;
  }

  /** ElevenLabs clip if it decoded, otherwise a short synthesized burst through the same spatializer. */
  playSpatial(id: SfxId, position: Vec3, volume = 1): void {
    if (!this.ctx || !this.sfx) return;
    const spatial = computeSpatialParams(this.listener, this.hearRight, position);
    if (spatial.gain <= 0.0008) return;
    const clip = this.buffers.get(id);
    if (clip) {
      this.playBuffer(clip, spatial, volume);
      return;
    }
    this.playSynth(id, spatial, volume);
  }

  footstep(run: boolean, position: Vec3 = this.listener): void {
    if (!this.ctx || !this.sfx) return;
    this.footsteps++;
    const n = this.footsteps % 3;
    const id: SfxId = n === 1 ? 'footstep_1' : n === 2 ? 'footstep_2' : 'footstep_3';
    const spatial = computeSpatialParams(this.listener, this.hearRight, position);
    const clip = this.buffers.get(id);
    if (clip && spatial.gain > 0.0008) {
      this.playBuffer(clip, spatial, run ? 0.72 : 0.58);
      return;
    }
    if (spatial.gain <= 0.0008) return;
    this.playSynth(id, spatial, run ? 0.7 : 0.55);
  }

  attack(characterId: CharId = 'outrunner', position: Vec3 = this.listener): void {
    const id = `attack_${characterId}` as SfxId;
    this.playSpatial(id, position, 0.85);
  }

  jump(position: Vec3): void {
    this.playSpatial('jump', position, 0.7);
  }

  land(position: Vec3): void {
    this.playSpatial('land', position, 0.75);
  }

  drumHit(position?: Vec3): void {
    if (position) this.playSpatial('interact_drum', position, 0.9);
    else if (this.ctx) this.drum(this.ctx.currentTime, 0.7, this.sfx);
  }

  chest(position?: Vec3): void {
    if (position) this.playSpatial('interact_chest', position, 0.8);
    else this.playSynth('interact_chest', computeSpatialParams(this.listener, this.hearRight, this.listener), 0.6);
  }

  cloth(position?: Vec3): void {
    if (position) this.playSpatial('interact_banner', position, 0.75);
    else this.playSynth('interact_banner', computeSpatialParams(this.listener, this.hearRight, this.listener), 0.5);
  }

  slosh(position?: Vec3): void {
    if (position) this.playSpatial('interact_water', position, 0.75);
    else this.playSynth('interact_water', computeSpatialParams(this.listener, this.hearRight, this.listener), 0.5);
  }

  /** Sunstone chime. Stays on the effects bus, so muting music leaves it. */
  chime(): void {
    this.unlock();
    if (!this.ctx || !this.sfx) return;
    const time = this.ctx.currentTime;
    const notes = [392, 494, 587];
    notes.forEach((freq, i) => {
      const o = this.ctx!.createOscillator();
      o.type = 'sine';
      o.frequency.value = freq;
      const g = this.ctx!.createGain();
      const start = time + i * 0.16;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(0.08, start + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.9);
      o.connect(g);
      g.connect(this.sfx);
      o.start(start);
      o.stop(start + 0.95);
    });
  }

  private async preload(): Promise<void> {
    if (!this.ctx || this.preloadStarted) return;
    this.preloadStarted = true;
    const base = import.meta.env.BASE_URL;
    await Promise.all(SFX_IDS.map(async (id) => {
      try {
        const res = await fetch(`${base}sfx/${id}.mp3`);
        if (!res.ok) return;
        const bytes = await res.arrayBuffer();
        const decoded = await this.ctx!.decodeAudioData(bytes.slice(0));
        this.buffers.set(id, decoded);
        this.loadedIds.push(id);
      } catch {
        // Keep the synthesized burst for this id.
      }
    }));
    await Promise.all((['ambience_savanna_wind', 'ambience_campfire'] as const).map(async (id) => {
      try {
        const res = await fetch(`${base}sfx/${id}.mp3`);
        if (!res.ok) return;
        const bytes = await res.arrayBuffer();
        const decoded = await this.ctx!.decodeAudioData(bytes.slice(0));
        if (id === 'ambience_savanna_wind') this.windBuffer = decoded;
        else {
          this.fireBuffer = decoded;
          this.ensureCampfireChain();
        }
        this.ambienceIds.push(id);
      } catch {
        // The synthesized wind bed remains if the file cannot be decoded.
      }
    }));
    if (this.windBuffer && this.synthWind) {
      this.synthWind.gain.setTargetAtTime(0.008, this.ctx.currentTime, 0.6);
    }
  }

  private playBuffer(buffer: AudioBuffer, spatial: SpatialParams, volume: number): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = this.spatialFilter(spatial, volume);
    src.connect(filter);
    src.start();
    src.stop(ctx.currentTime + buffer.duration + 0.05);
  }

  /** Source → air lowpass → per-ear delay → per-ear gain → stereo merger → sfx bus. */
  private spatialFilter(spatial: SpatialParams, volume: number): BiquadFilterNode {
    const ctx = this.ctx!;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = spatial.lowpassHz;
    filter.Q.value = 0.7;
    const leftDelay = ctx.createDelay(0.02);
    const rightDelay = ctx.createDelay(0.02);
    leftDelay.delayTime.value = spatial.leftDelaySec;
    rightDelay.delayTime.value = spatial.rightDelaySec;
    const leftGain = ctx.createGain();
    const rightGain = ctx.createGain();
    leftGain.gain.value = spatial.leftGain * volume;
    rightGain.gain.value = spatial.rightGain * volume;
    const merger = ctx.createChannelMerger(2);
    filter.connect(leftDelay);
    filter.connect(rightDelay);
    leftDelay.connect(leftGain);
    rightDelay.connect(rightGain);
    leftGain.connect(merger, 0, 0);
    rightGain.connect(merger, 0, 1);
    merger.connect(this.sfx);
    return filter;
  }

  private playSynth(id: SfxId, spatial: SpatialParams, volume: number): void {
    if (!this.ctx || !this.sfx || spatial.gain <= 0.0008) return;
    const ctx = this.ctx;
    const time = ctx.currentTime;
    const filter = this.spatialFilter(spatial, volume);
    const noise = ctx.createBufferSource();
    noise.buffer = this.noise;
    const color = ctx.createBiquadFilter();
    color.type = id.startsWith('bird') ? 'bandpass' : id.startsWith('attack') ? 'bandpass' : 'lowpass';
    color.frequency.value = id.startsWith('bird') ? 1800 : id.startsWith('attack') ? 900 : id === 'interact_drum' ? 140 : 320;
    const g = ctx.createGain();
    const dur = id.startsWith('bird') ? 0.28 : id.startsWith('footstep') ? 0.09 : 0.22;
    g.gain.setValueAtTime(id.startsWith('footstep') ? 0.35 : 0.45, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur);
    noise.connect(color);
    color.connect(g);
    g.connect(filter);
    noise.start(time);
    noise.stop(time + dur + 0.02);
    if (id.startsWith('bird') || id.startsWith('attack') || id === 'jump') {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(id.startsWith('bird') ? 1400 : 180, time);
      o.frequency.exponentialRampToValueAtTime(id.startsWith('bird') ? 900 : 70, time + dur);
      const og = ctx.createGain();
      og.gain.setValueAtTime(0.2, time);
      og.gain.exponentialRampToValueAtTime(0.001, time + dur);
      o.connect(og);
      og.connect(filter);
      o.start(time);
      o.stop(time + dur + 0.02);
    }
  }

  private scheduleEighth(index: number, time: number): void {
    const inBar = index % 6;
    const bar = Math.floor(index / 6) % 8;
    const accent = inBar === 0 ? 0.55 : inBar === 3 ? 0.38 : inBar === 2 || inBar === 4 ? 0.16 : 0;
    if (accent) this.drum(time, accent, this.score);
    const shaker = inBar === 0 || inBar === 3 ? 0.07 : 0.035;
    this.shaker(time, shaker);

    if (inBar === 0) {
      const deg = BASS_DEG[bar % BASS_DEG.length];
      this.pluck(time, BASS_HZ[deg], 0.16, this.score);
      this.pluck(time, BASS_HZ[deg] * 1.5, 0.1, this.fifth);
    } else if (inBar === 3 && bar % 2 === 1) {
      const deg = BASS_DEG[(bar + 2) % BASS_DEG.length];
      this.pluck(time, BASS_HZ[deg] * 2, 0.07, this.score);
      this.pluck(time, BASS_HZ[deg] * 3, 0.05, this.fifth);
    }

    const phrase = index % FLUTE.length;
    const degree = FLUTE[phrase];
    if (degree >= 0) {
      const dur = FLUTE[(phrase + 1) % FLUTE.length] < 0 ? EIGHTH * 2.05 : EIGHTH * 0.95;
      this.flute(time, FLUTE_HZ[degree], dur, this.score, 0.05);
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

  private makePlainsImpulse(): AudioBuffer {
    const ctx = this.ctx!;
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * 2.6);
    const impulse = ctx.createBuffer(2, len, rate);
    for (let channel = 0; channel < 2; channel++) {
      const data = impulse.getChannelData(channel);
      for (let i = 0; i < len; i++) {
        const t = i / rate;
        const decay = Math.exp(-t * 1.28);
        const early = Math.exp(-t * 28);
        const width = channel === 0 ? 1 : 0.82 + 0.18 * Math.sin(i * 0.017);
        data[i] = (Math.random() * 2 - 1) * decay * (0.3 + 0.7 * early) * width;
      }
    }
    return impulse;
  }

  private async loadSoundtrack(): Promise<void> {
    if (!this.ctx) return;
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}music/dryreach-savanna.mp3`);
      if (!res.ok) throw new Error(`soundtrack ${res.status}`);
      const bytes = await res.arrayBuffer();
      if (!this.ctx) return;
      const decoded = await this.ctx.decodeAudioData(bytes.slice(0));
      if (!this.ctx) return;
      this.trackBuffer = decoded;
    } catch {
      this.trackFailed = true;
      if (this.musicMode === 'track') this.beginSynth();
    }
  }

  private beginSynth(): void {
    if (!this.ctx || this.nextEighth > 0) return;
    this.trackFailed = true;
    this.nextEighth = this.ctx.currentTime + 0.08;
    this.eighthIndex = 0;
    if (this.musicMode === 'track' && !this.muted) this.approachMusic(this.synthLevel, 1.2);
  }

  private approachMusic(level: number, seconds: number): void {
    this.musicLevel = level;
    if (!this.ctx || !this.music) return;
    const now = this.ctx.currentTime;
    this.music.gain.cancelScheduledValues(now);
    this.music.gain.setValueAtTime(this.music.gain.value, now);
    this.music.gain.linearRampToValueAtTime(level, now + seconds);
  }

  private pumpLoops(): void {
    if (!this.ctx) return;
    if (this.musicMode === 'track' && !this.trackFailed && this.trackBuffer) this.scheduleTrack();
    if (this.windBuffer) this.scheduleOverlap(this.windBuffer, this.sfx, 0.4, 'wind');
    if (this.fireBuffer && this.fireFilter) this.scheduleOverlap(this.fireBuffer, this.fireFilter, 0.85, 'fire');
  }

  /** Overlap the mastered loop on the music bus. The first copy eases in; later copies crossfade. */
  private scheduleTrack(): void {
    const ctx = this.ctx!;
    const buffer = this.trackBuffer!;
    const now = ctx.currentTime;
    const dur = buffer.duration;
    const fade = Math.min(3.5, dur * 0.08);
    let next = this.trackNext === 0 ? now + 0.05 : this.trackNext;
    if (next < now - 0.2) next = now + 0.05;
    while (next < now + 0.6) {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const g = ctx.createGain();
      const up = this.trackIntro ? 0.45 : fade;
      g.gain.setValueAtTime(0.0001, next);
      g.gain.linearRampToValueAtTime(1, next + up);
      g.gain.setValueAtTime(1, Math.max(next + up, next + dur - fade));
      g.gain.linearRampToValueAtTime(0.0001, next + dur);
      src.connect(g);
      g.connect(this.trackBus ?? this.music);
      src.start(next);
      src.stop(next + dur + 0.05);
      next += dur - fade;
      this.trackIntro = false;
    }
    this.trackNext = next;
  }

  private scheduleOverlap(buffer: AudioBuffer, dest: AudioNode, level: number, which: 'wind' | 'fire'): void {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    let next = which === 'wind' ? this.windNext : this.fireNext;
    if (next === 0) next = now + 0.05;
    const fade = Math.min(2.4, buffer.duration * 0.18);
    while (next < now + 0.55) {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const g = ctx.createGain();
      const dur = buffer.duration;
      g.gain.setValueAtTime(0.0001, next);
      g.gain.linearRampToValueAtTime(level, next + fade);
      g.gain.setValueAtTime(level, Math.max(next + fade, next + dur - fade));
      g.gain.linearRampToValueAtTime(0.0001, next + dur);
      src.connect(g);
      g.connect(dest);
      src.start(next);
      src.stop(next + dur + 0.03);
      next += dur - fade;
    }
    if (which === 'wind') this.windNext = next;
    else this.fireNext = next;
  }

  private ensureCampfireChain(): void {
    if (!this.ctx || !this.sfx || this.fireFilter) return;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 8000;
    filter.Q.value = 0.7;
    const leftDelay = this.ctx.createDelay(0.02);
    const rightDelay = this.ctx.createDelay(0.02);
    const leftGain = this.ctx.createGain();
    const rightGain = this.ctx.createGain();
    const merger = this.ctx.createChannelMerger(2);
    filter.connect(leftDelay);
    filter.connect(rightDelay);
    leftDelay.connect(leftGain);
    rightDelay.connect(rightGain);
    leftGain.connect(merger, 0, 0);
    rightGain.connect(merger, 0, 1);
    merger.connect(this.sfx);
    this.fireFilter = filter;
    this.fireLeftDelay = leftDelay;
    this.fireRightDelay = rightDelay;
    this.fireLeftGain = leftGain;
    this.fireRightGain = rightGain;
  }

  private updateCampfireSpace(): void {
    if (!this.fireFilter || !this.fireLeftDelay || !this.fireRightDelay || !this.fireLeftGain || !this.fireRightGain) return;
    const y = terrainHeight(CAMP.x, CAMP.z) + 0.5;
    const spatial = computeSpatialParams(this.listener, this.hearRight, { x: CAMP.x, y, z: CAMP.z });
    this.fireFilter.frequency.value = spatial.lowpassHz;
    this.fireLeftDelay.delayTime.value = spatial.leftDelaySec;
    this.fireRightDelay.delayTime.value = spatial.rightDelaySec;
    this.fireLeftGain.gain.value = spatial.leftGain;
    this.fireRightGain.gain.value = spatial.rightGain;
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
    this.synthWind = g;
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
