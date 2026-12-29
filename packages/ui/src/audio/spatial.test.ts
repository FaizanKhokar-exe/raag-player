import { describe, expect, it } from 'vitest';
import { ORBIT_RADIUS, SPATIAL_DEFAULT, orbitPosition, sanitizeSpatial, swingFor } from './spatial.js';

describe('8D settings', () => {
  it('is a plain on/off: everything else is fixed, whatever was stored', () => {
    expect(sanitizeSpatial(undefined)).toEqual(SPATIAL_DEFAULT);
    expect(sanitizeSpatial({ enabled: true })).toEqual({ ...SPATIAL_DEFAULT, enabled: true });
    expect(sanitizeSpatial({ enabled: true, secondsPerTurn: 1, width: 5, room: 0.9, direction: 'counter' })).toEqual({ ...SPATIAL_DEFAULT, enabled: true });
    expect(sanitizeSpatial({ enabled: 'yes' }).enabled).toBe(false);
  });
});

describe('the orbit', () => {
  const config = { ...SPATIAL_DEFAULT, secondsPerTurn: 10, width: 1 };
  it('starts in front, is at the right after a quarter turn, behind after half, and is back after a full turn', () => {
    const start = orbitPosition(config, 0);
    expect(start.x).toBeCloseTo(0);
    expect(start.z).toBeCloseTo(-ORBIT_RADIUS);
    expect(orbitPosition(config, 2.5).x).toBeCloseTo(ORBIT_RADIUS * swingFor(1));
    expect(orbitPosition(config, 5).z).toBeCloseTo(ORBIT_RADIUS);
    expect(orbitPosition(config, 10).x).toBeCloseTo(0);
    expect(orbitPosition(config, 10).z).toBeCloseTo(-ORBIT_RADIUS);
  });
  it('counter-clockwise goes to the left first, and the sound never leaves the radius (so it never gets louder)', () => {
    expect(orbitPosition({ ...config, direction: 'counter' }, 2.5).x).toBeLessThan(0);
    for (let t = 0; t < 10; t += 0.25) {
      const { x, z } = orbitPosition(config, t);
      expect(Math.hypot(x, z)).toBeLessThanOrEqual(ORBIT_RADIUS + 1e-9);
    }
  });
  it('a narrower width swings less to the sides but never collapses to mono', () => {
    expect(swingFor(0)).toBeCloseTo(0.35);
    expect(swingFor(1)).toBeCloseTo(1);
  });
});
