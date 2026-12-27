/**
 * SoundLab (v0.31.0): the MODEL - the parameters of a real-time audio transformation, their limits, the built-in presets and
 * the sanitising of anything read back from storage. No audio here; `soundlab-chain.ts` turns these numbers into Web Audio nodes
 * and `audio-controls.ts` applies speed to the media element. Nothing here ever touches a file: the song on disk is never changed.
 */

export interface SoundLabParams {
  /** Playback speed factor (multiplies the speed chosen in the player). */
  readonly speed: number;
  /** true: speed changes the tempo only (pitch kept). false: speed changes tempo AND pitch together (tape / Nightcore style). */
  readonly keepPitch: boolean;
  /** Pitch shift in semitones, independent of the speed (a real pitch shifter, not a rate change). */
  readonly pitch: number;
  /** Reverb amount 0..1 and its length in seconds. */
  readonly reverb: number;
  readonly reverbDecay: number;
  /** Echo amount 0..1, delay seconds, feedback 0..0.85. */
  readonly echo: number;
  readonly echoDelay: number;
  readonly echoFeedback: number;
  /** Tone, in dB. */
  readonly bass: number;
  readonly treble: number;
  readonly vocal: number;
  /** Band limits in Hz: below `highpass` and above `lowpass` is cut (20 / 20000 = nothing cut). */
  readonly highpass: number;
  readonly lowpass: number;
  /** Stereo width: 0 = mono, 1 = the song, 2 = twice as wide. */
  readonly width: number;
  /** Auto-pan speed in Hz (0 = off) and depth 0..1. */
  readonly panSpeed: number;
  readonly panDepth: number;
  /** Distortion amount 0..1. */
  readonly distortion: number;
  /** Vinyl hiss and crackle level 0..1. */
  readonly vinyl: number;
  /** Rhythmic chopping: rate in Hz (0 = off) and depth 0..1. */
  readonly chopRate: number;
  readonly chopDepth: number;
  /** Wet / dry: scales the reverb and echo (1 = as set, 0 = none). */
  readonly wet: number;
  /** Turns on the player's own HRTF 8D engine while this is active. */
  readonly eightD: boolean;
}

export const ORIGINAL: SoundLabParams = {
  speed: 1, keepPitch: true, pitch: 0, reverb: 0, reverbDecay: 2.4, echo: 0, echoDelay: 0.32, echoFeedback: 0.35,
  bass: 0, treble: 0, vocal: 0, highpass: 20, lowpass: 20000, width: 1, panSpeed: 0, panDepth: 0.8,
  distortion: 0, vinyl: 0, chopRate: 0, chopDepth: 0, wet: 1, eightD: false,
};

export type NumericKey = Exclude<{ [K in keyof SoundLabParams]: SoundLabParams[K] extends number ? K : never }[keyof SoundLabParams], never>;

export const LIMITS: Readonly<Record<NumericKey, { readonly min: number; readonly max: number }>> = {
  speed: { min: 0.5, max: 2 }, pitch: { min: -12, max: 12 }, reverb: { min: 0, max: 1 }, reverbDecay: { min: 0.3, max: 6 },
  echo: { min: 0, max: 1 }, echoDelay: { min: 0.05, max: 1 }, echoFeedback: { min: 0, max: 0.85 },
  bass: { min: -12, max: 15 }, treble: { min: -12, max: 12 }, vocal: { min: -9, max: 12 },
  highpass: { min: 20, max: 2000 }, lowpass: { min: 500, max: 20000 }, width: { min: 0, max: 2 },
  panSpeed: { min: 0, max: 2 }, panDepth: { min: 0, max: 1 }, distortion: { min: 0, max: 1 }, vinyl: { min: 0, max: 1 },
  chopRate: { min: 0, max: 16 }, chopDepth: { min: 0, max: 1 }, wet: { min: 0, max: 1 },
};
const NUMERIC = Object.keys(LIMITS) as NumericKey[];

export function clampParam(key: NumericKey, value: unknown): number {
  const { min, max } = LIMITS[key];
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : ORIGINAL[key];
}

/** Any stored/untrusted object -> valid parameters (unknown keys dropped, bad numbers replaced, everything clamped). */
export function sanitizeParams(raw: unknown): SoundLabParams {
  const p = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const out: Record<string, number | boolean> = { ...ORIGINAL };
  for (const key of NUMERIC) out[key] = clampParam(key, p[key]);
  out['keepPitch'] = typeof p['keepPitch'] === 'boolean' ? p['keepPitch'] : ORIGINAL.keepPitch;
  out['eightD'] = typeof p['eightD'] === 'boolean' ? p['eightD'] : ORIGINAL.eightD;
  return out as unknown as SoundLabParams;
}

const NEAR = 1e-3;
/** True when these parameters change nothing about the sound (the chain is then not built at all - zero processing). */
export function isIdentity(p: SoundLabParams): boolean {
  return (
    Math.abs(p.speed - 1) < NEAR && Math.abs(p.pitch) < 0.05 && p.reverb * p.wet < NEAR && p.echo * p.wet < NEAR &&
    Math.abs(p.bass) < 0.05 && Math.abs(p.treble) < 0.05 && Math.abs(p.vocal) < 0.05 && p.highpass <= 20.5 && p.lowpass >= 19_999 &&
    Math.abs(p.width - 1) < NEAR && p.panSpeed < NEAR && p.distortion < NEAR && p.vinyl < NEAR && (p.chopRate < NEAR || p.chopDepth < NEAR)
  );
}

/** True when only the element speed differs (no node is needed in the graph). */
export function needsChain(p: SoundLabParams): boolean {
  return !isIdentity({ ...p, speed: 1 });
}

export type PresetCategory = 'Speed & pitch' | 'Reverb & space' | 'Spatial' | 'Bass & tone' | 'Creative' | 'Combos';
export const CATEGORIES: readonly PresetCategory[] = ['Speed & pitch', 'Reverb & space', 'Spatial', 'Bass & tone', 'Creative', 'Combos'];

export interface SoundLabPreset {
  readonly id: string;
  readonly name: string;
  readonly category: PresetCategory;
  readonly blurb: string;
  readonly params: SoundLabParams;
}

const make = (id: string, name: string, category: PresetCategory, blurb: string, change: Partial<SoundLabParams>): SoundLabPreset => ({
  id, name, category, blurb, params: sanitizeParams({ ...ORIGINAL, ...change }),
});

export const PRESETS: readonly SoundLabPreset[] = [
  make('original', 'Original', 'Speed & pitch', 'The song exactly as it is.', {}),
  make('sped-up', 'Sped Up', 'Speed & pitch', 'Faster, higher: the tape-speed sound.', { speed: 1.25, keepPitch: false }),
  make('slowed', 'Slowed', 'Speed & pitch', 'Slower and lower, like a slowed tape.', { speed: 0.85, keepPitch: false }),
  make('nightcore', 'Nightcore', 'Speed & pitch', 'Much faster and brighter.', { speed: 1.4, keepPitch: false, treble: 5 }),
  make('daycore', 'Daycore', 'Speed & pitch', 'Slow and deep.', { speed: 0.75, keepPitch: false }),
  make('super-slowed', 'Super Slowed', 'Speed & pitch', 'Half speed, heavy.', { speed: 0.6, keepPitch: false }),
  make('ultra-slowed', 'Ultra Slowed', 'Speed & pitch', 'The slowest: 0.5x.', { speed: 0.5, keepPitch: false }),
  make('speed-keep', 'Faster (same pitch)', 'Speed & pitch', 'Quicker tempo, the voice keeps its pitch.', { speed: 1.25, keepPitch: true }),
  make('slow-keep', 'Slower (same pitch)', 'Speed & pitch', 'Slower tempo, the voice keeps its pitch.', { speed: 0.8, keepPitch: true }),
  make('pitch-up', 'Higher Pitch', 'Speed & pitch', 'Pitch up 3 semitones, same tempo.', { pitch: 3 }),
  make('pitch-down', 'Lower Pitch', 'Speed & pitch', 'Pitch down 3 semitones, same tempo.', { pitch: -3 }),

  make('reverb', 'Reverb', 'Reverb & space', 'A medium room.', { reverb: 0.35, reverbDecay: 1.8 }),
  make('echo', 'Echo', 'Reverb & space', 'Clear repeats.', { echo: 0.4, echoDelay: 0.3, echoFeedback: 0.4 }),
  make('deep-echo', 'Deep Echo', 'Reverb & space', 'Long, fading repeats.', { echo: 0.5, echoDelay: 0.55, echoFeedback: 0.6, lowpass: 7000 }),
  make('spacious', 'Spacious', 'Reverb & space', 'Open and airy.', { reverb: 0.4, reverbDecay: 3.2, width: 1.3 }),
  make('hall', 'Hall', 'Reverb & space', 'A concert hall.', { reverb: 0.5, reverbDecay: 3.6 }),
  make('ambient', 'Ambient Reverb', 'Reverb & space', 'A huge, washed-out space.', { reverb: 0.65, reverbDecay: 5.5, lowpass: 9000 }),

  make('8d', '8D', 'Spatial', 'The sound circles your head (headphones).', { eightD: true }),
  make('8d-reverb', '8D + Reverb', 'Spatial', 'Circling sound in a hall.', { eightD: true, reverb: 0.35, reverbDecay: 2.6 }),
  make('3d', '3D Stereo Movement', 'Spatial', 'Slow, wide movement between the ears.', { panSpeed: 0.15, panDepth: 0.85, width: 1.5 }),
  make('wide', 'Stereo Widening', 'Spatial', 'A wider stage.', { width: 1.8 }),
  make('pan-lr', 'Left / Right Pan', 'Spatial', 'Bounces left to right.', { panSpeed: 0.5, panDepth: 1 }),

  make('bass-boost', 'Bass Boosted', 'Bass & tone', 'More low end.', { bass: 9 }),
  make('deep-bass', 'Deep Bass', 'Bass & tone', 'Very heavy lows.', { bass: 14, treble: -2 }),
  make('treble', 'Treble Boost', 'Bass & tone', 'Brighter highs.', { treble: 8 }),
  make('vocal', 'Vocal Boosted', 'Bass & tone', 'Voices come forward.', { vocal: 7, bass: -2 }),
  make('muffled', 'Muffled', 'Bass & tone', 'As if heard through a wall.', { lowpass: 700, treble: -4 }),
  make('telephone', 'Telephone', 'Bass & tone', 'Thin, narrow phone sound.', { highpass: 450, lowpass: 3200, vocal: 4 }),
  make('warm', 'Warm', 'Bass & tone', 'Softer highs, fuller lows.', { bass: 4, treble: -3, lowpass: 12000 }),
  make('distortion', 'Distortion', 'Bass & tone', 'Gritty overdrive.', { distortion: 0.55, bass: -2 }),
  make('lofi', 'Lo-fi', 'Bass & tone', 'Narrow, dusty and soft.', { highpass: 160, lowpass: 4500, distortion: 0.2, vinyl: 0.25, reverb: 0.12, reverbDecay: 1.2 }),

  make('chopped', 'Chopped & Screwed', 'Creative', 'Slow, deep, with rhythmic cuts.', { speed: 0.78, keepPitch: false, reverb: 0.2, reverbDecay: 2, chopRate: 3, chopDepth: 0.6, bass: 4 }),
  make('vaporwave', 'Vaporwave', 'Creative', 'Slow, dreamy, washed.', { speed: 0.8, keepPitch: false, reverb: 0.4, reverbDecay: 3.2, lowpass: 9000, width: 1.3 }),
  make('glitch', 'Glitch', 'Creative', 'Fast stutter cuts.', { chopRate: 11, chopDepth: 1 }),
  make('vinyl', 'Vinyl', 'Creative', 'Record hiss and crackle.', { vinyl: 0.6, highpass: 60, lowpass: 14000 }),
  make('retro-radio', 'Retro Radio', 'Creative', 'An old AM radio.', { highpass: 380, lowpass: 4200, distortion: 0.3, vinyl: 0.2, vocal: 3 }),

  make('sped-reverb', 'Sped Up + Reverb', 'Combos', 'Fast and spacious.', { speed: 1.2, keepPitch: false, reverb: 0.35, reverbDecay: 2.2 }),
  make('slowed-bass', 'Slowed + Bass', 'Combos', 'Slow and heavy.', { speed: 0.85, keepPitch: false, bass: 9 }),
  make('slowed-reverb', 'Slowed + Reverb', 'Combos', 'The popular slowed + reverb sound.', { speed: 0.85, keepPitch: false, reverb: 0.4, reverbDecay: 3 }),
  make('slowed-reverb-echo', 'Slowed + Reverb + Echo', 'Combos', 'Slowed, spacious, with repeats.', { speed: 0.85, keepPitch: false, reverb: 0.35, reverbDecay: 3, echo: 0.25, echoDelay: 0.45, echoFeedback: 0.4 }),
  make('nightcore-bass', 'Nightcore + Bass', 'Combos', 'Fast, bright and heavy.', { speed: 1.35, keepPitch: false, bass: 8 }),
  make('ultra-reverb', 'Ultra Slowed + Reverb', 'Combos', 'Half speed in a huge space.', { speed: 0.55, keepPitch: false, reverb: 0.5, reverbDecay: 4.5 }),
  make('lofi-vinyl', 'Lo-fi + Vinyl', 'Combos', 'Dusty, crackly, calm.', { highpass: 180, lowpass: 4000, distortion: 0.15, vinyl: 0.55, reverb: 0.15, reverbDecay: 1.4 }),
  make('deep-voice', 'Deep Voice', 'Combos', 'A lower, bigger voice, same tempo.', { pitch: -4, bass: 5, vocal: 2 }),
  make('dreamy', 'Dreamy', 'Combos', 'Soft, floating and wide.', { reverb: 0.5, reverbDecay: 4, echo: 0.2, echoDelay: 0.5, echoFeedback: 0.45, width: 1.4, treble: -2, lowpass: 11000 }),
];

export const presetById = (id: string): SoundLabPreset | undefined => PRESETS.find((preset) => preset.id === id);

export interface CustomSoundLabPreset {
  readonly id: string;
  readonly name: string;
  readonly params: SoundLabParams;
}
export const CUSTOM_LIMIT = 20;

export function sanitizeCustomPresets(raw: unknown): readonly CustomSoundLabPreset[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomSoundLabPreset[] = [];
  for (const entry of raw) {
    if (out.length >= CUSTOM_LIMIT || typeof entry !== 'object' || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const name = typeof e['name'] === 'string' ? e['name'].trim().slice(0, 28) : '';
    const id = typeof e['id'] === 'string' && /^[a-z0-9-]{1,40}$/.test(e['id']) ? e['id'] : '';
    if (name === '' || id === '' || out.some((o) => o.id === id)) continue;
    out.push({ id, name, params: sanitizeParams(e['params']) });
  }
  return out;
}

/** The speed the media element gets: the player's own speed times SoundLab's, kept inside what browsers play well. */
export const effectiveRate = (playerSpeed: number, lab: Pick<SoundLabParams, 'speed'>): number => Math.min(4, Math.max(0.25, playerSpeed * lab.speed));

export function sameParams(a: SoundLabParams, b: SoundLabParams): boolean {
  return (Object.keys(ORIGINAL) as (keyof SoundLabParams)[]).every((key) => (typeof a[key] === 'number' ? Math.abs((a[key] as number) - (b[key] as number)) < 1e-6 : a[key] === b[key]));
}
