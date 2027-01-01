import * as THREE from 'three';
import type { ClipName } from './actors';

/**
 * Strafe and turn clips built on the exported rigs.
 * Each bone's local axes are measured from the bind pose, so the same
 * step reads on Outrunner, Plainswalker, Bristle, and Strider.
 */

const AXIS = [
  new THREE.Vector3(1, 0, 0),
  new THREE.Vector3(0, 1, 0),
  new THREE.Vector3(0, 0, 1),
];

type Axis = [number, number] | null;
interface Axes { forward: Axis; side: Axis; up: Axis }
interface Spec { forward?: number; side?: number; up?: number }

const POSE_BONES = [
  'thighL', 'thighR', 'shinL', 'shinR', 'footL', 'footR',
  'spine', 'chest', 'neck', 'head',
  'upper_armL', 'upper_armR', 'lower_armL', 'lower_armR',
  'hips', 'pelvis',
  'rider_spine', 'rider_hips', 'rider_armL', 'rider_armR',
  'rider_thighL', 'rider_thighR', 'wingL', 'wingR', 'tail', 'tail2',
];

function boneAliases(name: string): string[] {
  const aliases = [name];
  const dotted = name.replace(/([A-Za-z0-9])([LR])$/, '$1.$2');
  if (dotted !== name) aliases.push(dotted);
  const compact = name.replace('.', '');
  if (compact !== name) aliases.push(compact);
  return aliases;
}

function findBone(root: THREE.Object3D, name: string): THREE.Bone | null {
  const names = boneAliases(name);
  let found: THREE.Bone | null = null;
  root.traverse((obj) => {
    const bone = obj as THREE.Bone;
    if (!found && bone.isBone && names.includes(bone.name)) found = bone;
  });
  return found;
}

function bestAxis(bone: THREE.Bone, probe: THREE.Object3D, rest: THREE.Quaternion, goal: THREE.Vector3, avoid: number | null): Axis {
  const base = new THREE.Vector3();
  const p = new THREE.Vector3();
  const d = new THREE.Vector3();
  const q = new THREE.Quaternion();
  probe.getWorldPosition(base);
  let best: { score: number; axis: number; sign: number } | null = null;
  for (let axis = 0; axis < 3; axis++) {
    if (axis === avoid) continue;
    for (const sign of [1, -1]) {
      q.setFromAxisAngle(AXIS[axis], sign * 0.45);
      bone.quaternion.copy(rest).multiply(q);
      bone.updateWorldMatrix(true, true);
      probe.getWorldPosition(p);
      d.copy(p).sub(base);
      const score = d.dot(goal);
      if (!best || score > best.score) best = { score, axis, sign };
    }
  }
  bone.quaternion.copy(rest);
  bone.updateWorldMatrix(true, true);
  if (!best || best.score < 0.003) return null;
  return [best.axis, best.sign];
}

function calibrate(root: THREE.Object3D, modelRight: THREE.Vector3, modelForward: THREE.Vector3, modelUp: THREE.Vector3): Map<string, Axes> {
  const maps = new Map<string, Axes>();
  const rests = new Map<string, THREE.Quaternion>();
  for (const name of POSE_BONES) {
    const bone = findBone(root, name);
    if (bone) rests.set(name, bone.quaternion.clone());
  }
  for (const name of POSE_BONES) {
    const bone = findBone(root, name);
    const rest = rests.get(name);
    if (!bone || !rest) continue;
    const probe = bone.children.find((child) => (child as THREE.Bone).isBone) ?? bone;
    const forward = bestAxis(bone, probe, rest, modelForward, null);
    const side = bestAxis(bone, probe, rest, modelRight, forward ? forward[0] : null);
    const up = bestAxis(bone, probe, rest, modelUp, forward ? forward[0] : null);
    maps.set(name, { forward, side, up });
  }
  return maps;
}

function deltaQuat(axes: Axes, spec: Spec): THREE.Quaternion {
  const e = [0, 0, 0];
  const apply = (axis: Axis, angle: number | undefined) => {
    if (!axis || !angle) return;
    e[axis[0]] += axis[1] * angle;
  };
  apply(axes.forward, spec.forward);
  apply(axes.side, spec.side);
  apply(axes.up, spec.up);
  const euler = new THREE.Euler(e[0], e[1], e[2], 'XYZ');
  return new THREE.Quaternion().setFromEuler(euler);
}

function strafePose(phase: number, dir: number): Record<string, Spec> {
  const s = Math.sin(phase * Math.PI * 2);
  const reach = Math.sin(phase * Math.PI * 2);
  const liftL = Math.max(0, s);
  const liftR = Math.max(0, -s);
  const lean = 0.34 * dir;
  return {
    thighL: { side: dir * 0.25 + 0.72 * reach, forward: 0.28 * s },
    thighR: { side: dir * 0.25 - 0.72 * reach, forward: -0.28 * s },
    shinL: { up: 0.12 + 0.95 * liftL },
    shinR: { up: 0.12 + 0.95 * liftR },
    footL: { forward: -0.22 * s },
    footR: { forward: 0.22 * s },
    'hips': { side: lean * 0.65 },
    'pelvis': { side: lean * 0.65 },
    'spine': { side: lean, forward: 0.06 },
    'chest': { side: -lean * 0.9, forward: 0.05 },
    'neck': { side: -lean * 0.45 },
    'head': { side: -lean * 0.55 },
    upper_armL: { side: 0.22 * dir, forward: -0.28 * s },
    upper_armR: { side: 0.22 * dir, forward: 0.28 * s },
    lower_armL: { up: 0.18 },
    lower_armR: { up: 0.18 },
    rider_hips: { side: lean * 0.4 },
    rider_spine: { side: -lean * 0.7 },
    rider_armL: { forward: -0.2 * s },
    rider_armR: { forward: 0.2 * s },
    wingL: { side: 0.18 * dir },
    wingR: { side: -0.18 * dir },
    'tail': { side: -0.4 * dir },
    'tail2': { side: -0.25 * dir },
  };
}

function turnPose(phase: number, dir: number): Record<string, Spec> {
  const s = Math.sin(phase * Math.PI * 2);
  const liftL = Math.max(0, s);
  const liftR = Math.max(0, -s);
  return {
    thighL: { forward: 0.15 * dir + 0.55 * s, side: -0.32 * dir },
    thighR: { forward: -0.15 * dir - 0.55 * s, side: 0.42 * dir },
    shinL: { up: 0.16 + 1.05 * liftL },
    shinR: { up: 0.16 + 1.05 * liftR },
    footL: { forward: 0.2 * dir },
    footR: { forward: -0.28 * dir },
    'hips': { side: 0.22 * dir },
    'pelvis': { side: 0.22 * dir },
    'spine': { side: 0.5 * dir, forward: 0.05 },
    'chest': { side: 0.62 * dir },
    'neck': { side: -0.2 * dir },
    'head': { side: -0.32 * dir },
    upper_armL: { forward: 0.22 * dir, side: 0.12 },
    upper_armR: { forward: -0.18 * dir, side: -0.08 },
    rider_spine: { side: 0.48 * dir },
    rider_hips: { side: 0.2 * dir },
    wingL: { forward: 0.15 * s },
    wingR: { forward: -0.15 * s },
    'tail': { side: -0.55 * dir },
    'tail2': { side: -0.3 * dir },
  };
}

function clipFromPoses(name: ClipName, duration: number, samples: Record<string, Spec>[], maps: Map<string, Axes>, rests: Map<string, THREE.Quaternion>): THREE.AnimationClip {
  const times = samples.map((_, i) => (duration * i) / (samples.length - 1));
  const tracks: THREE.KeyframeTrack[] = [];
  for (const [bone, axes] of maps) {
    const rest = rests.get(bone);
    if (!rest) continue;
    const values: number[] = [];
    let used = false;
    for (const spec of samples) {
      const pose = spec[bone];
      const q = pose ? rest.clone().multiply(deltaQuat(axes, pose)) : rest.clone();
      if (pose) used = true;
      values.push(q.x, q.y, q.z, q.w);
    }
    if (!used) continue;
    tracks.push(new THREE.QuaternionKeyframeTrack(`${bone}.quaternion`, times, values));
  }
  return new THREE.AnimationClip(name, duration, tracks);
}

export function buildLocomotionClips(model: THREE.Object3D): Partial<Record<ClipName, THREE.AnimationClip>> {
  model.updateMatrixWorld(true);
  const left = findBone(model, 'thighL');
  const right = findBone(model, 'thighR');
  const hips = findBone(model, 'hips') ?? findBone(model, 'pelvis') ?? findBone(model, 'root');
  const head = findBone(model, 'head') ?? findBone(model, 'rider_head') ?? findBone(model, 'neck');
  if (!left || !right || !hips || !head) return {};

  const l = new THREE.Vector3();
  const r = new THREE.Vector3();
  const h = new THREE.Vector3();
  const hd = new THREE.Vector3();
  left.getWorldPosition(l);
  right.getWorldPosition(r);
  hips.getWorldPosition(h);
  head.getWorldPosition(hd);
  const modelRight = r.sub(l).normalize();
  const modelUp = hd.sub(h).normalize();
  const modelForward = new THREE.Vector3().crossVectors(modelRight, modelUp).normalize();
  if (modelForward.lengthSq() < 0.5) return {};

  const rests = new Map<string, THREE.Quaternion>();
  for (const name of POSE_BONES) {
    const bone = findBone(model, name);
    if (bone) rests.set(name, bone.quaternion.clone());
  }
  const maps = calibrate(model, modelRight, modelForward, modelUp);
  const steps = 9;
  const strafeL: Record<string, Spec>[] = [];
  const strafeR: Record<string, Spec>[] = [];
  const turnL: Record<string, Spec>[] = [];
  const turnR: Record<string, Spec>[] = [];
  for (let i = 0; i < steps; i++) {
    const phase = i / (steps - 1);
    strafeL.push(strafePose(phase, -1));
    strafeR.push(strafePose(phase, 1));
    turnL.push(turnPose(phase, -1));
    turnR.push(turnPose(phase, 1));
  }
  const clips: Partial<Record<ClipName, THREE.AnimationClip>> = {
    strafe_left: clipFromPoses('strafe_left', 0.72, strafeL, maps, rests),
    strafe_right: clipFromPoses('strafe_right', 0.72, strafeR, maps, rests),
    turn_left: clipFromPoses('turn_left', 0.58, turnL, maps, rests),
    turn_right: clipFromPoses('turn_right', 0.58, turnR, maps, rests),
  };
  // The hide hangs down the back. A turn plants a foot through a hem that
  // sits still, so the lower bone lags behind the step. The upper bone
  // barely moves, or the cloak tips out into a board.
  hangHide(clips, findBone(model, 'cloak'), -0.05, 0.03, 0.4);
  hangHide(clips, findBone(model, 'cloak2'), -0.22, 0.12, 1.15);
  return clips;
}

function hangHide(
  clips: Partial<Record<ClipName, THREE.AnimationClip>>,
  bone: THREE.Bone | null,
  base: number,
  amp: number,
  delay: number,
): void {
  if (!bone) return;
  const axis = new THREE.Vector3(1, 0, 0);
  for (const clip of Object.values(clips)) {
    if (!clip) continue;
    const steps = 9;
    const times: number[] = [];
    const values: number[] = [];
    for (let i = 0; i < steps; i++) {
      const phase = i / (steps - 1);
      times.push(clip.duration * phase);
      const angle = base + amp * Math.sin(phase * Math.PI * 2 - delay);
      const q = bone.quaternion.clone().multiply(new THREE.Quaternion().setFromAxisAngle(axis, angle));
      values.push(q.x, q.y, q.z, q.w);
    }
    clip.tracks.push(new THREE.QuaternionKeyframeTrack(`${bone.name}.quaternion`, times, values));
  }
}
