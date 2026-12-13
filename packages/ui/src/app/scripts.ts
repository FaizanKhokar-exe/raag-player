/**
 * Which writing system a line is in, so each gets a typeface made for it (the default display face has no Urdu, Hindi, Tamil...
 * letters and the system would pick whatever it likes, often a thin or badly joined one). Decided by the FIRST letter that belongs
 * to a known script, like `isRtlText`. Pure, no fonts are bundled: the stacks in the stylesheet name faces Windows ships.
 */
export type ScriptKind = 'arabic' | 'hebrew' | 'devanagari' | 'bengali' | 'gurmukhi' | 'gujarati' | 'tamil' | 'telugu' | 'kannada' | 'malayalam' | 'thai' | 'han' | 'kana' | 'hangul' | 'cyrillic' | 'greek' | 'latin';

const RANGES: ReadonlyArray<readonly [ScriptKind, RegExp]> = [
  ['arabic', /\p{Script=Arabic}|\p{Script=Syriac}|\p{Script=Thaana}/u],
  ['hebrew', /\p{Script=Hebrew}/u],
  ['devanagari', /\p{Script=Devanagari}/u],
  ['bengali', /\p{Script=Bengali}/u],
  ['gurmukhi', /\p{Script=Gurmukhi}/u],
  ['gujarati', /\p{Script=Gujarati}/u],
  ['tamil', /\p{Script=Tamil}/u],
  ['telugu', /\p{Script=Telugu}/u],
  ['kannada', /\p{Script=Kannada}/u],
  ['malayalam', /\p{Script=Malayalam}/u],
  ['thai', /\p{Script=Thai}/u],
  ['han', /\p{Script=Han}/u],
  ['kana', /\p{Script=Hiragana}|\p{Script=Katakana}/u],
  ['hangul', /\p{Script=Hangul}/u],
  ['cyrillic', /\p{Script=Cyrillic}/u],
  ['greek', /\p{Script=Greek}/u],
  ['latin', /\p{Script=Latin}/u],
];

export function scriptOf(text: string): ScriptKind {
  for (const ch of text) {
    for (const [kind, pattern] of RANGES) if (pattern.test(ch)) return kind;
  }
  return 'latin';
}

/** The `lang` that makes the browser pick the right regional glyphs and shaping for the line. */
export function langOf(kind: ScriptKind): string | undefined {
  switch (kind) {
    case 'arabic': return 'ur';
    case 'hebrew': return 'he';
    case 'devanagari': return 'hi';
    case 'bengali': return 'bn';
    case 'gurmukhi': return 'pa';
    case 'gujarati': return 'gu';
    case 'tamil': return 'ta';
    case 'telugu': return 'te';
    case 'kannada': return 'kn';
    case 'malayalam': return 'ml';
    case 'thai': return 'th';
    case 'han': return 'zh';
    case 'kana': return 'ja';
    case 'hangul': return 'ko';
    case 'cyrillic': return 'ru';
    case 'greek': return 'el';
    default: return undefined;
  }
}
