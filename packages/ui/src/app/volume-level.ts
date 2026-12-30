import type { PrefsStoreApi } from '../prefs/prefs-store.js';

/**
 * One volume scale like VLC's: 0-100 is the normal volume, 100-200 is the booster (behind a limiter). Going up past 100 stops at 100
 * first; the next step up shows a short hearing warning (unless the person chose "don't show again"), and after it the level goes on to 200.
 */
export const VOLUME_MAX = 200;

interface Needs {
  readonly playback: { getState(): { setVolume(value: number): void; noteVolumeLimit?(): void; readonly engine: { readonly volume: number; readonly muted: boolean } } };
  readonly prefs: PrefsStoreApi;
  readonly ui: { getState(): { openModal(modal: { kind: 'confirm'; title: string; body: string; confirmLabel: string; danger?: boolean; rememberLabel?: string; onConfirm: (remember: boolean) => void }): void } };
}

let allowedThisRun = false;

/** For tests: forget that the warning was already answered in this run. */
export function resetBoostAllowance(): void {
  allowedThisRun = false;
}

export function currentLevel(services: Needs): number {
  const boost = services.prefs.getState().volumeBoost;
  return boost > 1 ? Math.round(boost * 100) : Math.round(services.playback.getState().engine.volume * 100);
}

/** Moves the level to `target` (0-200). `stepwise` (the arrow keys) stops at exactly 100 when it would cross it. */
export function requestLevel(services: Needs, target: number, stepwise: boolean): void {
  const now = currentLevel(services);
  let level = Math.min(VOLUME_MAX, Math.max(0, Math.round(target)));
  if (stepwise && now < 100 && level > 100) level = 100;
  const { playback, prefs, ui } = services;
  if (level === now && level > 100) { // already at the top of the booster: nothing changes, but the display must still say 200
    playback.getState().noteVolumeLimit?.();
    return;
  }
  if (level <= 100) {
    if (prefs.getState().volumeBoost > 1) prefs.getState().setVolumeBoost(1);
    playback.getState().setVolume(level / 100);
    return;
  }
  const apply = (): void => {
    if (playback.getState().engine.volume !== 1) playback.getState().setVolume(1); // (setting 1 again would be reported as hitting the limit)
    prefs.getState().setVolumeBoost(level / 100);
  };
  if (allowedThisRun || prefs.getState().boostWarningOff) { apply(); return; }
  if (now < 100 && playback.getState().engine.volume !== 1) playback.getState().setVolume(1);
  ui.getState().openModal({
    kind: 'confirm',
    title: 'Louder than 100%?',
    body: 'Above 100% the music is louder than it was recorded. That can hurt your hearing and harm speakers or earphones. Raise it slowly.',
    confirmLabel: 'Go up to 200%',
    danger: true,
    rememberLabel: "Don't show this again",
    onConfirm: (remember) => {
      allowedThisRun = true;
      if (remember) prefs.getState().setBoostWarningOff(true);
      apply();
    },
  });
}
