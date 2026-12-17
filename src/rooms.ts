/** Shared savanna rooms. Capacity is the whole mesh, including the host. */

export const ROOM_CAPACITY = 6;
export const FIRST_PUBLIC_ROOM = 'PUB1';

export interface RoomDecision {
  code: string;
  advanced: boolean;
}

/** Host admits a joiner only while the room is under capacity. */
export function hostAcceptsJoin(occupants: number): boolean {
  return occupants < ROOM_CAPACITY;
}

/**
 * 1-based public codes. PUB1–PUB9, then PU10–PU99, then P100… so every
 * code stays four characters, which is what the URL hash accepts.
 */
export function publicRoomCode(index: number): string {
  const n = Math.max(1, Math.floor(index));
  if (n <= 9) return `PUB${n}`;
  if (n <= 99) return `PU${String(n).padStart(2, '0')}`;
  return `P${String(Math.min(n, 999)).padStart(3, '0')}`;
}

export function publicRoomIndex(code: string): number | null {
  const c = code.toUpperCase();
  const pub = /^PUB([1-9])$/.exec(c);
  if (pub) return Number(pub[1]);
  const pu = /^PU(\d{2})$/.exec(c);
  if (pu) {
    const n = Number(pu[1]);
    return n >= 10 ? n : null;
  }
  const p = /^P(\d{3})$/.exec(c);
  if (p) {
    const n = Number(p[1]);
    return n >= 100 ? n : null;
  }
  return null;
}

export function isPublicRoom(code: string): boolean {
  return publicRoomIndex(code) !== null;
}

export function nextPublicRoom(code: string): string | null {
  const n = publicRoomIndex(code);
  if (n === null) return null;
  return publicRoomCode(n + 1);
}

/**
 * A public auto-join that was refused advances to the next savanna room.
 * An explicit `#room=` (or a typed private code) stays on that code.
 */
export function rollPublicRoom(code: string, explicit: boolean): RoomDecision {
  if (explicit || !isPublicRoom(code)) return { code, advanced: false };
  const next = nextPublicRoom(code);
  if (!next || next === code) return { code, advanced: false };
  return { code: next, advanced: true };
}

/**
 * What a joining client does when a room answers. Under capacity, stay.
 * At 6 players a public room rolls forward (PUB1 → PUB2 → …).
 */
export function clientRoomAfterFull(room: string, explicit: boolean, occupants: number): RoomDecision {
  if (hostAcceptsJoin(occupants)) return { code: room, advanced: false };
  return rollPublicRoom(room, explicit);
}
