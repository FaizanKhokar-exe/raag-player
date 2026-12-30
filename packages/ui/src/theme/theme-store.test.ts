import { describe, expect, it } from 'vitest';
import { createThemeStore } from './theme-store.js';

describe('icon style', () => {
  it('defaults to classic, persists material and ignores junk', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const a = createThemeStore(storage);
    expect(a.getState().iconStyle).toBe('classic');
    a.getState().setIconStyle('material');
    expect(createThemeStore(storage).getState().iconStyle).toBe('material');
    a.getState().setIconStyle('nope' as never);
    expect(a.getState().iconStyle).toBe('classic');
  });
});
