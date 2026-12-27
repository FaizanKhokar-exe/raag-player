import { describe, expect, it } from 'vitest';
import { createPrefsStore } from '../prefs/prefs-store.js';
import { ORIGINAL, presetById } from './soundlab.js';
import { createSoundLabStore } from './soundlab-store.js';

const setup = () => {
  const prefs = createPrefsStore();
  return { prefs, lab: createSoundLabStore(prefs) };
};

describe('SoundLab store', () => {
  it('starts on the original sound and is not active', () => {
    const { lab } = setup();
    expect(lab.getState()).toMatchObject({ presetId: 'original', params: ORIGINAL, active: false, open: false });
  });
  it('applies a preset, then Reset returns to the original', () => {
    const { lab } = setup();
    lab.getState().applyPreset('nightcore');
    expect(lab.getState().params).toEqual(presetById('nightcore')!.params);
    expect(lab.getState().active).toBe(true);
    lab.getState().reset();
    expect(lab.getState().params).toEqual(ORIGINAL);
    expect(lab.getState().active).toBe(false);
  });
  it('a slider moved off a preset becomes a custom mix; landing back on a preset names it again; values are clamped', () => {
    const { lab } = setup();
    lab.getState().applyPreset('bass-boost');
    lab.getState().setParam('reverb', 0.5);
    expect(lab.getState().presetId).toBe('custom');
    lab.getState().setParam('reverb', 0);
    expect(lab.getState().presetId).toBe('bass-boost');
    lab.getState().setParam('speed', 50);
    expect(lab.getState().params.speed).toBe(2);
    lab.getState().setParam('keepPitch', false);
    expect(lab.getState().params.keepPitch).toBe(false);
  });
  it('unknown preset ids change nothing', () => {
    const { lab } = setup();
    lab.getState().applyPreset('nope');
    expect(lab.getState().presetId).toBe('original');
  });
  it('custom presets: save (same name replaces), apply, rename, delete, restore defaults', () => {
    const { lab, prefs } = setup();
    expect(lab.getState().saveCustom('x')).toBe(true); // saving the unchanged sound is allowed; the UI disables it, the store does not crash
    lab.getState().restoreDefaults();
    lab.getState().applyPreset('slowed-reverb');
    lab.getState().setParam('bass', 6);
    expect(lab.getState().saveCustom('  My mix  ')).toBe(true);
    const saved = prefs.getState().soundLabCustom;
    expect(saved).toHaveLength(1);
    expect(saved[0]!.name).toBe('My mix');
    expect(lab.getState().presetId).toBe(saved[0]!.id);
    lab.getState().reset();
    lab.getState().applyPreset(saved[0]!.id);
    expect(lab.getState().params.bass).toBe(6);
    expect(lab.getState().params.speed).toBe(0.85);
    lab.getState().setParam('bass', 7);
    expect(lab.getState().saveCustom('my MIX')).toBe(true); // same name (any case) replaces
    expect(prefs.getState().soundLabCustom).toHaveLength(1);
    expect(prefs.getState().soundLabCustom[0]!.params.bass).toBe(7);
    const id = prefs.getState().soundLabCustom[0]!.id;
    lab.getState().renameCustom(id, 'Renamed');
    expect(prefs.getState().soundLabCustom[0]!.name).toBe('Renamed');
    lab.getState().deleteCustom(id);
    expect(prefs.getState().soundLabCustom).toEqual([]);
    expect(lab.getState().params.bass).toBe(7); // the sound stays
    expect(lab.getState().saveCustom('   ')).toBe(false);
    lab.getState().saveCustom('A');
    lab.getState().restoreDefaults();
    expect(prefs.getState().soundLabCustom).toEqual([]);
    expect(lab.getState().active).toBe(false);
  });
  it('the active transformation is not part of the saved preferences (only saved presets are)', () => {
    const { lab, prefs } = setup();
    lab.getState().applyPreset('ultra-slowed');
    expect(JSON.stringify(prefs.getState())).not.toContain('ultra');
    expect('soundLabCustom' in prefs.getState()).toBe(true);
  });
});
