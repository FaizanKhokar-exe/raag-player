import { describe, expect, it } from 'vitest';
import { langOf, scriptOf } from './scripts.js';

describe('scriptOf', () => {
  it('names the writing system by the first letter that belongs to one', () => {
    expect(scriptOf('میں تجھے یاد کروں')).toBe('arabic');
    expect(scriptOf('  ♪ तुम ही हो')).toBe('devanagari');
    expect(scriptOf('வணக்கம்')).toBe('tamil');
    expect(scriptOf('ਸਤ ਸ੍ਰੀ ਅਕਾਲ')).toBe('gurmukhi');
    expect(scriptOf('사랑해')).toBe('hangul');
    expect(scriptOf('愛してる')).toBe('han');
    expect(scriptOf('ありがとう')).toBe('kana');
    expect(scriptOf('Привет')).toBe('cyrillic');
    expect(scriptOf('Hello مرحبا')).toBe('latin');
    expect(scriptOf('')).toBe('latin');
    expect(scriptOf('123 ...')).toBe('latin');
  });
  it('gives a language tag for the regional shapes, none for Latin', () => {
    expect(langOf('arabic')).toBe('ur');
    expect(langOf('devanagari')).toBe('hi');
    expect(langOf('latin')).toBeUndefined();
  });
});
