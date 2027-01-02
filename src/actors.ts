import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { buildLocomotionClips } from './motions';

export const CHAR_IDS = ['outrunner', 'plainswalker', 'bristle', 'strider'] as const;
export type CharId = (typeof CHAR_IDS)[number];
export type ClipName = 'idle' | 'walk' | 'run' | 'attack' | 'hit' | 'strafe_left' | 'strafe_right' | 'turn_left' | 'turn_right';
export const CLIP_NAMES: ClipName[] = ['idle', 'walk', 'run', 'attack', 'hit', 'strafe_left', 'strafe_right', 'turn_left', 'turn_right'];
const BAKED_CLIPS: ClipName[] = ['idle', 'walk', 'run', 'attack', 'hit'];

export const CHAR_LABEL: Record<CharId, string> = {
  outrunner: 'Outrunner',
  plainswalker: 'Plainswalker',
  bristle: 'Bristle',
  strider: 'Strider',
};

export const CHAR_BLURB: Record<CharId, string> = {
  outrunner: 'Tall reach, bone-laced leather, a spear slung across the back.',
  plainswalker: 'Heavy shoulders, curved horns, and a hide cloak.',
  bristle: 'Short and stocky, a quilled back, a club in hand.',
  strider: 'A rider seated on a two-legged bird-lizard. The mount walks, runs, and strikes.',
};

export interface RigTemplate {
  scene: THREE.Object3D;
  clips: THREE.AnimationClip[];
}

function clipByName(clips: THREE.AnimationClip[], name: string): THREE.AnimationClip {
  const exact = THREE.AnimationClip.findByName(clips, name);
  if (exact) return exact;
  const loose = clips.find((c) => c.name.toLowerCase() === name || c.name.toLowerCase().endsWith(name));
  if (!loose) throw new Error(`Character is missing the ${name} clip`);
  return loose;
}

export async function loadRigs(): Promise<Record<CharId, RigTemplate>> {
  const loader = new GLTFLoader();
  const base = import.meta.env.BASE_URL;
  const entries = await Promise.all(
    CHAR_IDS.map(async (id) => {
      const gltf = await loader.loadAsync(`${base}models/${id}.glb`);
      return [id, { scene: gltf.scene, clips: gltf.animations }] as const;
    }),
  );
  // One warm rim on every body, so figures separate from the dust behind
  // them at chase distance. Patched once on the shared template materials.
  for (const [, rig] of entries) {
    rig.scene.traverse((obj: THREE.Object3D) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        const std = mat as THREE.MeshStandardMaterial;
        if (!std || typeof std.onBeforeCompile !== 'function') continue;
        std.onBeforeCompile = (shader) => {
          shader.uniforms.uRimColor = { value: new THREE.Color(0xffb36b) };
          shader.uniforms.uRimStrength = { value: 0.38 };
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', '#include <common>\nuniform vec3 uRimColor;\nuniform float uRimStrength;')
            .replace(
              '#include <opaque_fragment>',
              `{
                float rimF = pow(1.0 - clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0), 3.0);
                outgoingLight += uRimColor * rimF * uRimStrength;
              }
              #include <opaque_fragment>`,
            );
        };
        std.customProgramCacheKey = () => 'dryreach-rim';
      }
    });
  }
  return Object.fromEntries(entries) as unknown as Record<CharId, RigTemplate>;
}

export class CharacterVisual {
  readonly root = new THREE.Group();
  readonly mixer: THREE.AnimationMixer;
  readonly actions: Record<ClipName, THREE.AnimationAction>;
  current: ClipName = 'idle';
  locomotion: ClipName = 'idle';
  attacking = false;
  private attackUntil = 0;
  /** Mixer time when the crossfade has finished and the active clip is pinned at weight 1. */
  private fadeUntil = 0;
  height: number;

  constructor(template: RigTemplate) {
    const model = cloneSkinned(template.scene);
    model.traverse((obj: THREE.Object3D) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
      }
    });
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    model.position.y -= box.min.y;
    this.height = Math.max(0.8, box.max.y - box.min.y);
    this.root.add(model);
    model.updateMatrixWorld(true);
    const extra = buildLocomotionClips(model);
    this.mixer = new THREE.AnimationMixer(model);
    const actions = {} as Record<ClipName, THREE.AnimationAction>;
    for (const name of CLIP_NAMES) {
      const clip = extra[name] ?? (BAKED_CLIPS.includes(name) ? clipByName(template.clips, name) : new THREE.AnimationClip(name, 0.4, []));
      if (!clip) throw new Error(`Character is missing the ${name} clip`);
      const action = this.mixer.clipAction(clip);
      action.enabled = true;
      action.play();
      action.setEffectiveWeight(name === 'idle' ? 1 : 0);
      if (name === 'attack' || name === 'hit') {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      } else {
        action.setLoop(THREE.LoopRepeat, Infinity);
      }
      actions[name] = action;
    }
    this.actions = actions;
    this.mixer.addEventListener('finished', (ev) => {
      const action = (ev as { action: THREE.AnimationAction }).action;
      if (action === this.actions.attack || action === this.actions.hit) {
        this.attacking = false;
        this.fadeTo(this.locomotion, 0.16);
      }
    });
  }

  /**
   * Local body only. Crossfades idle, walk, run, strafe, and turn.
   * `timeScale` speeds the same clip (jog vs sprint) without restarting it.
   */
  updateLocal(dt: number, desired: ClipName, timeScale = 1): void {
    this.locomotion = desired;
    const loco = this.actions[desired];
    if (loco) loco.setEffectiveTimeScale(timeScale);
    if (!this.attacking && this.current !== desired) this.fadeTo(desired, 0.12);
    this.mixer.update(dt);
    this.pinWeights();
    if (this.attacking) {
      const atk = this.actions.attack;
      const dur = atk.getClip().duration || 0.5;
      const held = performance.now() < this.attackUntil;
      const finished = atk.paused || atk.time >= dur - 0.04;
      if (!held && (finished || (this.current !== 'attack' && this.current !== 'hit'))) {
        this.attacking = false;
        if (this.current !== this.locomotion) this.fadeTo(this.locomotion, 0.1);
      }
    }
  }

  /** Local bone rotations, so a stride shows up even when the joint itself stays put. */
  poseSample(): number[] {
    this.root.traverse((obj) => {
      const mesh = obj as THREE.SkinnedMesh;
      if (mesh.isSkinnedMesh) mesh.skeleton.update();
    });
    const hits: number[] = [];
    this.root.traverse((obj) => {
      const bone = obj as THREE.Bone;
      if (!bone.isBone) return;
      if (!/thigh|shin|foot|upper_arm|tail|neck/i.test(bone.name)) return;
      const q = bone.quaternion;
      hits.push(
        Math.round(q.x * 1000) / 1000,
        Math.round(q.y * 1000) / 1000,
        Math.round(q.z * 1000) / 1000,
        Math.round(q.w * 1000) / 1000,
      );
    });
    return hits;
  }

  /** Used by the menu cards and the attack button. */
  playClip(name: ClipName): void {
    if (name === 'attack') {
      this.attack();
      return;
    }
    if (name === 'hit') {
      const next = this.actions.hit;
      const prev = this.actions[this.current];
      next.setLoop(THREE.LoopOnce, 1);
      next.clampWhenFinished = true;
      next.reset();
      next.setEffectiveWeight(1);
      next.play();
      if (prev && prev !== next) prev.crossFadeTo(next, 0.08, false);
      this.current = 'hit';
      this.attacking = true;
      return;
    }
    this.attacking = false;
    this.locomotion = name;
    this.fadeTo(name, 0.12);
  }

  attack(): void {
    const next = this.actions.attack;
    const prev = this.actions[this.current];
    next.enabled = true;
    next.paused = false;
    next.setLoop(THREE.LoopOnce, 1);
    next.clampWhenFinished = true;
    next.reset();
    next.setEffectiveWeight(1);
    next.play();
    if (prev && prev !== next) next.crossFadeFrom(prev, 0.08, false);
    this.current = 'attack';
    this.attacking = true;
    this.attackUntil = performance.now() + 650;
    this.fadeUntil = performance.now() + 80;
  }

  /**
   * Remote bodies are driven only by the snapshots they send.
   * This does not read the local keyboard.
   */
  applyRemote(clip: ClipName, time: number): void {
    const name: ClipName = CLIP_NAMES.includes(clip) ? clip : 'idle';
    for (const key of CLIP_NAMES) {
      const action = this.actions[key];
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.clampWhenFinished = false;
      action.enabled = true;
      action.paused = false;
      action.setEffectiveWeight(key === name ? 1 : 0);
      action.play();
    }
    const action = this.actions[name];
    const dur = action.getClip().duration || 1;
    action.time = ((time % dur) + dur) % dur;
    action.paused = false;
    this.current = name;
    this.attacking = name === 'attack' || name === 'hit';
    // dt 0 still samples the pose at action.time, which is the snapshot clock.
    this.mixer.update(0);
  }

  private fadeTo(name: ClipName, duration: number): void {
    if (this.current === name) return;
    const next = this.actions[name];
    const prev = this.actions[this.current];
    next.enabled = true;
    next.paused = false;
    if (name === 'attack' || name === 'hit') {
      next.setLoop(THREE.LoopOnce, 1);
      next.clampWhenFinished = true;
    } else {
      next.setLoop(THREE.LoopRepeat, Infinity);
      next.clampWhenFinished = false;
    }
    // Weight is the base; the fade interpolant multiplies it. Set 1 first,
    // then schedule 0→1, otherwise setEffectiveWeight cancels the fade.
    next.reset();
    next.setEffectiveWeight(1);
    next.play();
    if (prev && prev !== next && prev.enabled) prev.crossFadeTo(next, duration, false);
    this.current = name;
    this.attacking = name === 'attack' || name === 'hit';
    this.fadeUntil = performance.now() + duration * 1000;
  }

  /** After the crossfade, the playing clip is exactly weight 1 and the others are 0. */
  private pinWeights(): void {
    if (this.attacking) return;
    if (performance.now() < this.fadeUntil) return;
    for (const key of CLIP_NAMES) {
      const action = this.actions[key];
      const target = key === this.current ? 1 : 0;
      // A finished fadeOut leaves weight at 1 and disables the action.
      // Enabling it again would bring that clip back, so write the weight itself.
      if (Math.abs(action.weight - target) > 0.001 || Math.abs(action.getEffectiveWeight() - target) > 0.001) {
        action.enabled = true;
        action.setEffectiveWeight(target);
      }
    }
  }
}
