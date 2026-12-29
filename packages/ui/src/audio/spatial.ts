/**
 * 8D audio, the pure part: the settings, their limits, the orbit geometry. No Web Audio in here,
 * so all of it is unit-testable; `audio-engine.ts` turns it into nodes.
 *
 * What 8D is: the song seems to circle around the listener's head. It is built for headphones and earbuds (the head-related
 * transfer function that places a sound in 3D only means something when each ear hears its own channel) and is done live,
 * on the audio that is playing: nothing is stored and no file is ever changed.
 */

export interface SpatialConfig {
  readonly enabled: boolean;
  /** Seconds the sound takes to go once round the head. */
  readonly secondsPerTurn: number;
  /** 0..1: how far out to the sides it swings (small = stays near the front, large = wide). */
  readonly width: number;
  /** 0..1: how much of the sound is the "room" (a soft, short reverb that makes the circling feel outside the head). */
  readonly room: number;
  readonly direction: 'clockwise' | 'counter';
}

export const SPATIAL_SECONDS_RANGE = { min: 3, max: 40 } as const;

export const SPATIAL_DEFAULT: SpatialConfig = { enabled: false, secondsPerTurn: 12, width: 0.75, room: 0, direction: 'clockwise' };

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/**
 * Any stored/typed value -> a valid config (never throws). Since v0.32.1 8D is a plain on/off: the speed, width and direction are
 * the "Classic 8D" values (the manual controls were removed), so an older saved custom value is ignored.
 */
export function sanitizeSpatial(raw: unknown): SpatialConfig {
  const p = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  return { ...SPATIAL_DEFAULT, enabled: p['enabled'] === true };
}

/** The distance the sound circles at (metres in the panner's space). Everything sits on or inside this radius, so the level never rises above the original. */
export const ORBIT_RADIUS = 2;

/** How wide the side-to-side swing is, as a fraction of the radius, for a `width` of 0..1. Never below 0.35: a nearly mono swing would barely move. */
export const swingFor = (width: number): number => 0.35 + 0.65 * clamp(width, 0, 1);

/** Where the sound is at `seconds` into the effect (x to the listener's right, z towards the front is negative). Used by the engine's tests and the on-screen orbit. */
export function orbitPosition(config: SpatialConfig, seconds: number): { x: number; z: number } {
  const angle = (2 * Math.PI * seconds) / config.secondsPerTurn;
  const side = config.direction === 'counter' ? -1 : 1;
  return { x: side * ORBIT_RADIUS * swingFor(config.width) * Math.sin(angle), z: -ORBIT_RADIUS * Math.cos(angle) };
}
