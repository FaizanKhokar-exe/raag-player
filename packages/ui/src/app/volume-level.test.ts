import { describe, expect, it, vi } from 'vitest';
import { createPrefsStore } from '../prefs/prefs-store.js';
import { currentLevel, requestLevel, resetBoostAllowance } from './volume-level.js';

function setup(volume = 1) {
  resetBoostAllowance();
  const prefs = createPrefsStore(undefined);
  const engine = { volume, muted: false };
  const noteVolumeLimit = vi.fn();
  const setVolume = vi.fn((v: number) => { engine.volume = v; });
  const modals: Array<{ onConfirm: (remember: boolean) => void; rememberLabel?: string }> = [];
  const services = {
    prefs,
    playback: { getState: () => ({ setVolume, noteVolumeLimit, engine }) },
    ui: { getState: () => ({ openModal: (m: { onConfirm: (remember: boolean) => void; rememberLabel?: string }) => { modals.push(m); } }) },
  };
  return { services, prefs, modals, setVolume, noteVolumeLimit };
}

describe('volume level (VLC style)', () => {
  it('moves normally up to 100 and stops there when a step would cross it', () => {
    const { services, setVolume } = setup(0.97);
    requestLevel(services, 102, true);
    expect(setVolume).toHaveBeenLastCalledWith(1);
    expect(services.prefs.getState().volumeBoost).toBe(1);
  });

  it('asks before going above 100; nothing changes until confirmed', () => {
    const { services, modals, prefs } = setup(1);
    requestLevel(services, 105, true);
    expect(modals).toHaveLength(1);
    expect(prefs.getState().volumeBoost).toBe(1);
    modals[0]!.onConfirm(false);
    expect(prefs.getState().volumeBoost).toBe(1.05);
    expect(currentLevel(services)).toBe(105);
    requestLevel(services, 110, true); // asked once per run
    expect(modals).toHaveLength(1);
    expect(prefs.getState().volumeBoost).toBe(1.1);
  });

  it('"don\'t show again" is remembered and a step down leaves the booster', () => {
    const { services, modals, prefs } = setup(1);
    requestLevel(services, 105, true);
    modals[0]!.onConfirm(true);
    expect(prefs.getState().boostWarningOff).toBe(true);
    requestLevel(services, 95, true);
    expect(prefs.getState().volumeBoost).toBe(1);
    expect(services.playback.getState().engine.volume).toBe(0.95);
  });

  it('never goes above 200', () => {
    const { services, prefs } = setup(1);
    prefs.getState().setBoostWarningOff(true);
    requestLevel(services, 400, false);
    expect(prefs.getState().volumeBoost).toBe(2);
  });
});

describe('volume at the top', () => {
  it('pressing up at 200% stays at 200% and does not touch the element volume again', () => {
    const { services, prefs, setVolume, noteVolumeLimit } = setup(1);
    prefs.getState().setBoostWarningOff(true);
    requestLevel(services, 200, true);
    setVolume.mockClear();
    requestLevel(services, 205, true);
    expect(prefs.getState().volumeBoost).toBe(2);
    expect(setVolume).not.toHaveBeenCalled();
    expect(noteVolumeLimit).toHaveBeenCalledTimes(1); // the display is told, so it keeps saying 200
  });
});
