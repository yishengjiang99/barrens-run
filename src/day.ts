/** Shared savanna clock. Phase 0 is dawn, 0.25 noon, 0.5 dusk, 0.75 midnight. */

export const DAY_SECONDS = 180;

export function dayPhase(elapsed: number, cycle = DAY_SECONDS): number {
  const wrapped = ((elapsed % cycle) + cycle) % cycle;
  return wrapped / cycle;
}

export function daylight(phase: number): number {
  return Math.max(0, Math.sin(phase * Math.PI * 2));
}

export function nightAmount(phase: number): number {
  return 1 - daylight(phase);
}
