/**
 * Named reaches of the savanna. Real-time music can call `zoneWeights`
 * and blend stems from the weights directly. Coordinates are the
 * authority for the minimap, discovery banners, and terrain landmarks.
 */

export interface MapZone {
  id: string;
  name: string;
  x: number;
  z: number;
  /** Outer edge. Weight falls to 0 here. */
  radius: number;
}

export const ZONES: readonly MapZone[] = [
  { id: 'crossing', name: 'Four-Roads Crossing', x: 0, z: 0, radius: 34 },
  { id: 'camp', name: 'Bristle Camp', x: -146, z: 16, radius: 30 },
  { id: 'overlook', name: 'Red Mesa Overlook', x: 78, z: -138, radius: 62 },
  { id: 'ruins', name: 'Sunstone Ruins', x: 112, z: -56, radius: 26 },
  { id: 'flats', name: 'Bone Flats', x: 122, z: 96, radius: 30 },
  { id: 'oasis', name: 'Drybed Oasis', x: 24, z: 162, radius: 36 },
] as const;

/** Walkable cap cut out of the north mesa. */
export const OVERLOOK_PLATEAU = { minX: 56, maxX: 102, minZ: -160, maxZ: -116 };

/** Switchback from the north road up onto the plateau. t is implied by order. */
export const OVERLOOK_RAMP: readonly { x: number; z: number }[] = [
  { x: 80, z: -80 },
  { x: 60, z: -98 },
  { x: 98, z: -114 },
  { x: 78, z: -128 },
];

/** Deck across the cracked river, north of the oasis pool. */
export const OASIS_BRIDGE = { x0: -4, x1: 22, z: 136, halfWidth: 2.1 };

export const RUINS = ZONES[3];
export const BONE_FLATS = ZONES[4];

export interface ZoneWeight {
  id: string;
  name: string;
  /** 0 at the outer radius, 1 inside half that radius. Not normalized. */
  weight: number;
}

function smooth(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0 || 1)));
  return t * t * (3 - 2 * t);
}

export function zoneWeights(x: number, z: number): ZoneWeight[] {
  return ZONES.map((zone) => {
    const dist = Math.hypot(x - zone.x, z - zone.z);
    const inner = zone.radius * 0.45;
    const weight = 1 - smooth(inner, zone.radius, dist);
    return { id: zone.id, name: zone.name, weight };
  });
}

/** The zone the player is inside, when one is clearly louder than the grass. */
export function dominantZone(x: number, z: number): ZoneWeight | null {
  let best: ZoneWeight | null = null;
  for (const zone of zoneWeights(x, z)) {
    if (!best || zone.weight > best.weight) best = zone;
  }
  if (!best || best.weight < 0.18) return null;
  return best;
}
