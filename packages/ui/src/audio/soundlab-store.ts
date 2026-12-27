import { createStore, type StoreApi } from 'zustand/vanilla';
import type { PrefsStoreApi } from '../prefs/prefs-store.js';
import { CUSTOM_LIMIT, LIMITS, ORIGINAL, PRESETS, clampParam, presetById, sameParams, sanitizeParams, type NumericKey, type SoundLabParams } from './soundlab.js';

/**
 * SoundLab state (v0.31.0): which transformation is on and its parameters. Deliberately NOT persisted - the song sounds normal
 * every time the app starts - except the listener's own saved presets, which live in the preferences (`soundLabCustom`).
 * The audio side (graph, element speed, 8D) follows this store in `audio-controls.ts`.
 */
export interface SoundLabState {
  /** A built-in preset id, a custom preset id, or 'custom' (sliders moved by hand). */
  readonly presetId: string;
  readonly params: SoundLabParams;
  /** Search box text of the panel (kept so closing and reopening does not lose it within a session). */
  readonly open: boolean;
  /** `true` while anything differs from the original sound (the indicator and "Reset to Original" use this). */
  readonly active: boolean;
  setOpen(open: boolean): void;
  applyPreset(id: string): void;
  setParam<K extends keyof SoundLabParams>(key: K, value: SoundLabParams[K]): void;
  reset(): void;
  /** Saves the current settings as a custom preset (same name replaces it). `false` for an empty name or a full list. */
  saveCustom(name: string): boolean;
  renameCustom(id: string, name: string): void;
  deleteCustom(id: string): void;
  /** Deletes every custom preset and returns to the original sound ("restore defaults"). */
  restoreDefaults(): void;
}
export type SoundLabStoreApi = StoreApi<SoundLabState>;

const isActive = (p: SoundLabParams): boolean => !sameParams(p, ORIGINAL);

export function createSoundLabStore(prefs: Pick<PrefsStoreApi, 'getState'>): SoundLabStoreApi {
  let counter = 0;
  const newId = (): string => `c-${Date.now().toString(36)}-${(counter += 1).toString(36)}`;
  return createStore<SoundLabState>((set, get) => {
    const choose = (presetId: string, params: SoundLabParams): void => set({ presetId, params, active: isActive(params) });
    return {
      presetId: 'original',
      params: ORIGINAL,
      open: false,
      active: false,
      setOpen: (open) => set({ open }),
      applyPreset(id) {
        const builtIn = presetById(id);
        if (builtIn !== undefined) return choose(builtIn.id, builtIn.params);
        const mine = prefs.getState().soundLabCustom.find((p) => p.id === id);
        if (mine !== undefined) choose(mine.id, mine.params);
      },
      setParam(key, value) {
        const next = { ...get().params, [key]: typeof value === 'number' ? clampParam(key as NumericKey, value) : value } as SoundLabParams;
        // moving a slider off a preset makes it "hand made" - unless it lands exactly on a known preset
        const exact = [...PRESETS, ...prefs.getState().soundLabCustom].find((p) => sameParams(p.params, next));
        choose(exact?.id ?? 'custom', next);
      },
      reset: () => choose('original', ORIGINAL),
      saveCustom(name) {
        const clean = name.trim().slice(0, 28);
        if (clean === '') return false;
        const list = prefs.getState().soundLabCustom;
        const existing = list.find((p) => p.name.toLowerCase() === clean.toLowerCase());
        if (existing === undefined && list.length >= CUSTOM_LIMIT) return false;
        const id = existing?.id ?? newId();
        const entry = { id, name: clean, params: sanitizeParams(get().params) };
        prefs.getState().setSoundLabCustom(existing === undefined ? [...list, entry] : list.map((p) => (p.id === id ? entry : p)));
        set({ presetId: id });
        return true;
      },
      renameCustom(id, name) {
        const clean = name.trim().slice(0, 28);
        if (clean === '') return;
        const list = prefs.getState().soundLabCustom;
        if (list.some((p) => p.id !== id && p.name.toLowerCase() === clean.toLowerCase())) return;
        prefs.getState().setSoundLabCustom(list.map((p) => (p.id === id ? { ...p, name: clean } : p)));
      },
      deleteCustom(id) {
        prefs.getState().setSoundLabCustom(prefs.getState().soundLabCustom.filter((p) => p.id !== id));
        if (get().presetId === id) set({ presetId: 'custom' }); // the sound stays as it is; it just no longer has a saved name
      },
      restoreDefaults() {
        prefs.getState().setSoundLabCustom([]);
        choose('original', ORIGINAL);
      },
    };
  });
}
export { LIMITS };
