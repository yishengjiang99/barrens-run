/** Distance fade and stereo interaural delay. Pure math, no audio nodes. */

export const MAX_ITD_SEC = 0.0008;
export const NEAR_DIST = 3;
export const MAX_DIST = 60;
export const SILENT_DIST = 65;
/** Voice stays full beside you and is gone once someone is across the camp. */
export const VOICE_NEAR_DIST = 4;
export const VOICE_FAR_DIST = 38;
export const VOICE_SILENT_DIST = 45;
const NEAR_CUTOFF = 18000;
const FAR_CUTOFF = 1600;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface SpatialParams {
  distance: number;
  /** 1 inside 3 m, smooth inverse-distance to 60 m, 0 past 65 m. */
  gain: number;
  /** -1 left of the listener, +1 right, from the horizontal camera-right axis. */
  pan: number;
  leftDelaySec: number;
  rightDelaySec: number;
  /** Distance fade times the near/far ear level. */
  leftGain: number;
  rightGain: number;
  lowpassHz: number;
}

function clamp(v: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, v));
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Full volume inside NEAR_DIST, inverse-distance after that, silent past SILENT_DIST. */
export function distanceGain(distance: number): number {
  if (distance <= NEAR_DIST) return 1;
  if (distance >= SILENT_DIST) return 0;
  const tail = 1 - smoothstep(MAX_DIST, SILENT_DIST, distance);
  return (NEAR_DIST / distance) * tail;
}

function airCutoff(distance: number, near: number, far: number): number {
  const t = smoothstep(near, far, distance);
  return NEAR_CUTOFF + (FAR_CUTOFF - NEAR_CUTOFF) * t;
}

/** Full inside 4 m, fading through 38 m, silent past 45 m. */
export function voiceDistanceGain(distance: number): number {
  if (distance <= VOICE_NEAR_DIST) return 1;
  if (distance >= VOICE_SILENT_DIST) return 0;
  const tail = 1 - smoothstep(VOICE_FAR_DIST, VOICE_SILENT_DIST, distance);
  return (VOICE_NEAR_DIST / distance) * tail;
}

/**
 * Listener is the local camera. `cameraRight` is the listener's right-hand axis.
 * A source on the left (pan < 0) delays the right ear so the left stream arrives first.
 * A source on the right (pan > 0) delays the left ear so the right stream arrives first.
 */
function mix(
  listenerPos: Vec3,
  cameraRight: Vec3,
  sourcePos: Vec3,
  gain: number,
  near: number,
  far: number,
): SpatialParams {
  const dx = sourcePos.x - listenerPos.x;
  const dy = sourcePos.y - listenerPos.y;
  const dz = sourcePos.z - listenerPos.z;
  const distance = Math.hypot(dx, dy, dz);
  const horiz = Math.hypot(dx, dz);
  const rightLen = Math.hypot(cameraRight.x, cameraRight.z);
  let pan = 0;
  if (horiz > 1e-5 && rightLen > 1e-5) {
    const dirX = dx / horiz;
    const dirZ = dz / horiz;
    pan = clamp((dirX * cameraRight.x + dirZ * cameraRight.z) / rightLen, -1, 1);
  }
  const absPan = Math.abs(pan);
  const leftDelaySec = pan > 0 ? absPan * MAX_ITD_SEC : 0;
  const rightDelaySec = pan < 0 ? absPan * MAX_ITD_SEC : 0;
  const nearEarGain = 1;
  const farEarGain = 1 - 0.35 * absPan;
  const leftIld = pan > 0 ? farEarGain : nearEarGain;
  const rightIld = pan < 0 ? farEarGain : nearEarGain;
  return {
    distance,
    gain,
    pan,
    leftDelaySec,
    rightDelaySec,
    leftGain: gain * leftIld,
    rightGain: gain * rightIld,
    lowpassHz: airCutoff(distance, near, far),
  };
}

export function computeSpatialParams(listenerPos: Vec3, cameraRight: Vec3, sourcePos: Vec3): SpatialParams {
  const dx = sourcePos.x - listenerPos.x;
  const dy = sourcePos.y - listenerPos.y;
  const dz = sourcePos.z - listenerPos.z;
  const distance = Math.hypot(dx, dy, dz);
  return mix(listenerPos, cameraRight, sourcePos, distanceGain(distance), NEAR_DIST, MAX_DIST);
}

/** Same ears as the effects bus, with the shorter proximity window. */
export function computeVoiceSpatialParams(listenerPos: Vec3, cameraRight: Vec3, sourcePos: Vec3): SpatialParams {
  const dx = sourcePos.x - listenerPos.x;
  const dy = sourcePos.y - listenerPos.y;
  const dz = sourcePos.z - listenerPos.z;
  const distance = Math.hypot(dx, dy, dz);
  return mix(listenerPos, cameraRight, sourcePos, voiceDistanceGain(distance), VOICE_NEAR_DIST, VOICE_FAR_DIST);
}
