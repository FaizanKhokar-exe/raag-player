import { describe, expect, it } from 'vitest';
import { CATEGORIES, CUSTOM_LIMIT, LIMITS, ORIGINAL, PRESETS, effectiveRate, isIdentity, needsChain, presetById, sameParams, sanitizeCustomPresets, sanitizeParams } from './soundlab.js';

describe('presets', () => {
  it('has 40+ presets with unique ids and names, every category used, all inside the limits', () => {
    expect(PRESETS.length).toBeGreaterThanOrEqual(40);
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
    expect(new Set(PRESETS.map((p) => p.name)).size).toBe(PRESETS.length);
    for (const category of CATEGORIES) expect(PRESETS.some((p) => p.category === category), category).toBe(true);
    for (const p of PRESETS) expect(sameParams(p.params, sanitizeParams(p.params)), p.id).toBe(true);
  });
  it('Original is the identity; every other preset changes something', () => {
    expect(isIdentity(presetById('original')!.params)).toBe(true);
    for (const p of PRESETS.filter((x) => x.id !== 'original')) expect(sameParams(p.params, ORIGINAL), p.id).toBe(false);
  });
  it('no two presets have the same parameters', () => {
    for (let a = 0; a < PRESETS.length; a += 1) for (let b = a + 1; b < PRESETS.length; b += 1) expect(sameParams(PRESETS[a]!.params, PRESETS[b]!.params), `${PRESETS[a]!.id} = ${PRESETS[b]!.id}`).toBe(false);
  });
  it('pure speed presets need no graph (the element does it); everything else does or is 8D', () => {
    expect(needsChain(presetById('sped-up')!.params)).toBe(false);
    expect(needsChain(presetById('ultra-slowed')!.params)).toBe(false);
    expect(needsChain(presetById('slowed-reverb')!.params)).toBe(true);
    expect(needsChain(presetById('pitch-up')!.params)).toBe(true);
    expect(presetById('8d')!.params.eightD).toBe(true);
  });
  it('speed presets distinguish tempo-only from tempo+pitch', () => {
    expect(presetById('speed-keep')!.params.keepPitch).toBe(true);
    expect(presetById('sped-up')!.params.keepPitch).toBe(false);
    expect(presetById('pitch-up')!.params.speed).toBe(1); // pitch is independent of tempo
  });
});

describe('sanitizing', () => {
  it('clamps, replaces junk and drops unknown keys', () => {
    const p = sanitizeParams({ speed: 99, pitch: -99, reverb: 'x', bass: NaN, evil: 1, keepPitch: 'yes', eightD: true });
    expect(p.speed).toBe(LIMITS.speed.max);
    expect(p.pitch).toBe(LIMITS.pitch.min);
    expect(p.reverb).toBe(ORIGINAL.reverb);
    expect(p.bass).toBe(ORIGINAL.bass);
    expect(p.keepPitch).toBe(true);
    expect(p.eightD).toBe(true);
    expect('evil' in p).toBe(false);
    expect(sanitizeParams(undefined)).toEqual(ORIGINAL);
    expect(sanitizeParams('str')).toEqual(ORIGINAL);
  });
  it('custom presets: bad entries are dropped, names trimmed, ids unique, the list capped', () => {
    const list = sanitizeCustomPresets([{ id: 'a-1', name: '  Mine  ', params: { bass: 5 } }, { id: 'a-1', name: 'dup', params: {} }, { id: 'BAD ID', name: 'x', params: {} }, { id: 'b', name: '', params: {} }, null, 7]);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 'a-1', name: 'Mine' });
    expect(list[0]!.params.bass).toBe(5);
    const many = Array.from({ length: 50 }, (_, i) => ({ id: `p${i}`, name: `n${i}`, params: {} }));
    expect(sanitizeCustomPresets(many)).toHaveLength(CUSTOM_LIMIT);
    expect(sanitizeCustomPresets('nope')).toEqual([]);
  });
});

describe('speed', () => {
  it('multiplies the player speed and stays in a playable range', () => {
    expect(effectiveRate(1, { speed: 1.25 })).toBe(1.25);
    expect(effectiveRate(1.5, { speed: 2 })).toBe(3);
    expect(effectiveRate(2, { speed: 2 })).toBe(4);
    expect(effectiveRate(0.5, { speed: 0.5 })).toBe(0.25);
  });
});
