/** Deterministic Dryreach ground: same height and props for every client. */

export const WORLD_HALF = 200;

export const CAMP = { x: -146, z: 16, radius: 26 };
export const HOLE = { x: 24, z: 162, radius: 15 };
export const SPAWN = { x: 6, z: 22 };
export const SUN_CHEST = { x: 6, z: 15.5 };
/** Crossroads. The dry well sits just north of this point, signs stand further out. */
export const HUB = { x: 0, z: 0 };
export const WELL = { x: 0, z: -2 };
export const LOBBY_RADIUS = 4.5;
export const LOBBY_SLOTS = 6;

export const MESAS: { minX: number; maxX: number; minZ: number; maxZ: number; h: number }[] = [
  { minX: -190, maxX: -28, minZ: -192, maxZ: -124, h: 15 },
  { minX: 18, maxX: 192, minZ: -192, maxZ: -116, h: 17 },
  { minX: 148, maxX: 196, minZ: -78, maxZ: 46, h: 13 },
  { minX: 154, maxX: 196, minZ: 86, maxZ: 188, h: 14.5 },
];

const SEED = 0x51a7c0de;

export function clamp(v: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, v));
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash2(ix: number, iz: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  n = (n ^ SEED) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function vnoise(x: number, z: number): number {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const fx = x - x0;
  const fz = z - z0;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const n00 = hash2(x0, z0);
  const n10 = hash2(x0 + 1, z0);
  const n01 = hash2(x0, z0 + 1);
  const n11 = hash2(x0 + 1, z0 + 1);
  const ix0 = n00 + (n10 - n00) * sx;
  const ix1 = n01 + (n11 - n01) * sx;
  return ix0 + (ix1 - ix0) * sz;
}

function fbm(x: number, z: number): number {
  return (
    vnoise(x, z) * 0.56 +
    vnoise(x * 2.13 + 4.2, z * 2.13 + 1.7) * 0.29 +
    vnoise(x * 4.37 + 8.1, z * 4.37 + 3.3) * 0.15
  );
}

export function roadMask(x: number, z: number): number {
  const ns = Math.abs(x) < 5.2 && z > -78 && z < 68 ? 1 - Math.abs(x) / 5.2 : 0;
  const ew = Math.abs(z) < 5.2 && Math.abs(x) < 92 ? 1 - Math.abs(z) / 5.2 : 0;
  const j = Math.exp(-(x * x + z * z) / (18 * 18));
  return clamp(Math.max(ns, ew, j), 0, 1);
}

export function riverBed(x: number, z: number): number {
  if (z < 58) return 0;
  const cx = Math.sin(z * 0.02) * 20 + 6;
  const d = Math.abs(x - cx);
  const bed = Math.max(0, 1 - d / 16);
  return bed * smoothstep(58, 92, z);
}

export function mesaOutside(x: number, z: number, m: (typeof MESAS)[number]): number {
  const dx = Math.max(m.minX - x, 0, x - m.maxX);
  const dz = Math.max(m.minZ - z, 0, z - m.maxZ);
  return Math.hypot(dx, dz);
}

/** Stable 0–5 seat on the lobby ring from a peer id (or any string). */
export function lobbySlot(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) % LOBBY_SLOTS;
}

/**
 * A seat on a 4.5 m ring around the crossroads, facing the hub.
 * Every seat is between 3.5 m and 6.5 m from the center, clear of the well,
 * and the far side of the ring is still under 10 m from the near side.
 */
export function lobbySpawn(slot: number): { x: number; z: number; camYaw: number } {
  const s = ((Math.floor(slot) % LOBBY_SLOTS) + LOBBY_SLOTS) % LOBBY_SLOTS;
  const angle = -Math.PI / 2 + (s + 0.5) * ((Math.PI * 2) / LOBBY_SLOTS);
  let x = HUB.x + Math.cos(angle) * LOBBY_RADIUS;
  let z = HUB.z + Math.sin(angle) * LOBBY_RADIUS;
  const wx = x - WELL.x;
  const wz = z - WELL.z;
  const wd = Math.hypot(wx, wz);
  if (wd < 2.4 && wd > 1e-4) {
    x = WELL.x + (wx / wd) * 2.4;
    z = WELL.z + (wz / wd) * 2.4;
  }
  const hd = Math.hypot(x - HUB.x, z - HUB.z) || 1;
  const clamped = Math.min(6.5, Math.max(3.5, hd));
  x = HUB.x + ((x - HUB.x) / hd) * clamped;
  z = HUB.z + ((z - HUB.z) / hd) * clamped;
  return { x, z, camYaw: Math.atan2(x - HUB.x, z - HUB.z) };
}

export function insideMesa(x: number, z: number): boolean {
  for (const m of MESAS) {
    if (x >= m.minX && x <= m.maxX && z >= m.minZ && z <= m.maxZ) return true;
  }
  return false;
}

export function mesaProximity(x: number, z: number): number {
  let k = 0;
  for (const m of MESAS) {
    const od = mesaOutside(x, z, m);
    if (od < 16) k = Math.max(k, 1 - smoothstep(0, 16, od));
  }
  return k;
}

export function terrainHeight(x: number, z: number): number {
  let h = (fbm(x * 0.011, z * 0.011) - 0.48) * 3.1;
  h += (fbm(x * 0.047 + 2.2, z * 0.047) - 0.5) * 0.5;

  const rm = roadMask(x, z);
  h = h * (1 - rm) + 0.15 * rm;

  h -= riverBed(x, z) * 2.35;

  const dx = x - HOLE.x;
  const dz = z - HOLE.z;
  const dist = Math.hypot(dx, dz);
  if (dist < HOLE.radius) {
    const u = dist / HOLE.radius;
    h -= (1 - u * u) * 2.55;
  }

  for (const m of MESAS) {
    const od = mesaOutside(x, z, m);
    if (od < 14 && od > 0) {
      const k = 1 - smoothstep(0, 14, od);
      h += k * k * 3.6;
    }
  }
  return h;
}

export function holeWaterY(): number {
  const center = terrainHeight(HOLE.x, HOLE.z);
  const rim = terrainHeight(HOLE.x + HOLE.radius * 0.92, HOLE.z);
  return center + (rim - center) * 0.42;
}

export type Collider =
  | { kind: 'cyl'; x: number; z: number; r: number }
  | { kind: 'box'; minX: number; maxX: number; minZ: number; maxZ: number };

export const colliders: Collider[] = [];

export function resolveCollision(x: number, z: number, radius: number): { x: number; z: number } {
  for (let pass = 0; pass < 3; pass++) {
    for (const c of colliders) {
      if (c.kind === 'cyl') {
        const dx = x - c.x;
        const dz = z - c.z;
        const d = Math.hypot(dx, dz);
        const min = radius + c.r;
        if (d < min) {
          if (d > 1e-5) {
            const f = (min - d) / d;
            x += dx * f;
            z += dz * f;
          } else {
            x += min;
          }
        }
      } else {
        const cx = clamp(x, c.minX, c.maxX);
        const cz = clamp(z, c.minZ, c.maxZ);
        let dx = x - cx;
        let dz = z - cz;
        const d2 = dx * dx + dz * dz;
        if (x > c.minX && x < c.maxX && z > c.minZ && z < c.maxZ) {
          const left = x - c.minX;
          const right = c.maxX - x;
          const down = z - c.minZ;
          const up = c.maxZ - z;
          const m = Math.min(left, right, down, up);
          if (m === left) x = c.minX - radius;
          else if (m === right) x = c.maxX + radius;
          else if (m === down) z = c.minZ - radius;
          else z = c.maxZ + radius;
        } else if (d2 < radius * radius) {
          const d = Math.sqrt(d2) || 1;
          const f = (radius - d) / d;
          x += dx * f;
          z += dz * f;
        }
      }
    }
  }
  const lim = WORLD_HALF - 1;
  x = clamp(x, -lim, lim);
  z = clamp(z, -lim, lim);
  return { x, z };
}

export interface Placement {
  x: number;
  z: number;
  rot: number;
  scale: number;
  variant: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RESERVED: { x: number; z: number; r: number }[] = [
  { x: SPAWN.x, z: SPAWN.z, r: 6 },
  { x: SUN_CHEST.x, z: SUN_CHEST.z, r: 4 },
  { x: 0, z: 0, r: 12 },
  { x: CAMP.x, z: CAMP.z, r: 22 },
  { x: HOLE.x, z: HOLE.z, r: HOLE.radius + 2 },
  { x: -134, z: 28, r: 4 },
  { x: 18, z: 148, r: 4 },
  { x: 48, z: 10, r: 5 },
  { x: -150, z: 6, r: 4 },
];

function reserved(x: number, z: number, extra = 0): boolean {
  if (insideMesa(x, z)) return true;
  if (mesaProximity(x, z) > 0.35) return true;
  if (roadMask(x, z) > 0.45) return true;
  if (riverBed(x, z) > 0.55) return true;
  // Keep the walk from spawn to the sun chest clear.
  if (Math.abs(x - 6) < 2.4 && z > 5 && z < 26) return true;
  for (const p of RESERVED) {
    if (Math.hypot(x - p.x, z - p.z) < p.r + extra) return true;
  }
  return false;
}

export interface Dressing {
  trees: Placement[];
  rocks: Placement[];
  bones: Placement[];
  mounds: Placement[];
}

let dressing: Dressing | null = null;

export function getDressing(): Dressing {
  if (dressing) return dressing;
  const rnd = mulberry32(0xd51a07);
  const trees: Placement[] = [];
  const rocks: Placement[] = [];
  const bones: Placement[] = [];
  const mounds: Placement[] = [];
  let guard = 0;
  while (trees.length < 80 && guard < 8000) {
    guard++;
    const x = (rnd() * 2 - 1) * 188;
    const z = (rnd() * 2 - 1) * 188;
    if (reserved(x, z, 1.2)) continue;
    let close = false;
    for (const t of trees) {
      if (Math.hypot(t.x - x, t.z - z) < 7.5) {
        close = true;
        break;
      }
    }
    if (close) continue;
    trees.push({ x, z, rot: rnd() * Math.PI * 2, scale: 0.75 + rnd() * 0.7, variant: rnd() });
  }
  guard = 0;
  while (rocks.length < 36 && guard < 4000) {
    guard++;
    const x = (rnd() * 2 - 1) * 185;
    const z = (rnd() * 2 - 1) * 185;
    if (reserved(x, z, 0.8)) continue;
    rocks.push({ x, z, rot: rnd() * Math.PI * 2, scale: 0.45 + rnd() * 1.15, variant: rnd() });
  }
  guard = 0;
  while (bones.length < 28 && guard < 3000) {
    guard++;
    const x = (rnd() * 2 - 1) * 180;
    const z = (rnd() * 2 - 1) * 180;
    if (insideMesa(x, z) || roadMask(x, z) > 0.6) continue;
    bones.push({ x, z, rot: rnd() * Math.PI * 2, scale: 0.7 + rnd() * 0.8, variant: rnd() });
  }
  guard = 0;
  while (mounds.length < 16 && guard < 3000) {
    guard++;
    const x = (rnd() * 2 - 1) * 170;
    const z = (rnd() * 2 - 1) * 140;
    if (reserved(x, z, 1)) continue;
    mounds.push({ x, z, rot: rnd() * 6, scale: 0.7 + rnd() * 0.9, variant: rnd() });
  }
  dressing = { trees, rocks, bones, mounds };
  return dressing;
}
