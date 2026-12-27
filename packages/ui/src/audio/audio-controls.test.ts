import { createStore } from 'zustand/vanilla';
import { describe, expect, it, vi } from 'vitest';
import { createAudioControls, formatRemaining, type AudioElementLike } from './audio-controls.js';
import type { AudioEngine } from './audio-engine.js';
import { createPrefsStore } from '../prefs/prefs-store.js';
import { createSoundLabStore } from './soundlab-store.js';

function setup() {
  const audio: AudioElementLike = { playbackRate: 1, defaultPlaybackRate: 1 };
  const engineCalls: string[] = [];
  const engine = {
    connect: () => (engineCalls.push('connect'), true),
    resume: () => void engineCalls.push('resume'),
    setEqEnabled: (e: boolean) => void engineCalls.push(`enabled:${e}`),
    setGains: (g: readonly number[]) => void engineCalls.push(`gains:${g[0]}`),
    setSpatial: (c: { enabled: boolean }) => void engineCalls.push(`spatial:${c.enabled}`),
    setSoundLab: (p: { reverb: number; speed: number }) => void engineCalls.push(`lab:${p.reverb}:${p.speed}`),
    setBoost: () => undefined,
    spatialAvailable: false,
  } as unknown as AudioEngine;
  const prefs = createPrefsStore(undefined);
  const pause = vi.fn();
  const playback = createStore<{ session: { current?: { track: { id: string } } } | undefined; pause: () => void }>(() => ({ session: { current: { track: { id: 'a' } } }, pause }));
  let time = 0;
  let tick: (() => void) | undefined;
  const soundLab = createSoundLabStore(prefs);
  const controls = createAudioControls({
    audio,
    engine,
    prefs,
    soundLab,
    playback: playback as never,
    now: () => time,
    setInterval: (handler) => ((tick = handler), 1),
    clearInterval: () => (tick = undefined),
  });
  return { audio, engineCalls, soundLab, prefs, pause, playback, controls, advance: (ms: number) => { time += ms; tick?.(); } };
}

describe('SoundLab and the audio controls', () => {
  it('speed: tape-style presets change speed AND pitch, keep-pitch presets only the tempo; both survive a track change; Reset restores 1x', () => {
    const t = setup();
    t.soundLab.getState().applyPreset('nightcore');
    expect(t.audio.playbackRate).toBe(1.4);
    expect(t.audio.preservesPitch).toBe(false);
    t.audio.playbackRate = 1; // a load resets it
    t.playback.setState({ session: { current: { track: { id: 'b' } } } });
    expect(t.audio.playbackRate).toBe(1.4);
    t.soundLab.getState().applyPreset('speed-keep');
    expect(t.audio.playbackRate).toBe(1.25);
    expect(t.audio.preservesPitch).toBe(true);
    t.soundLab.getState().reset();
    expect(t.audio.playbackRate).toBe(1);
    expect(t.audio.defaultPlaybackRate).toBe(1);
    expect(t.audio.preservesPitch).toBe(true);
  });
  it('multiplies with the speed chosen in the player', () => {
    const t = setup();
    t.prefs.getState().setSpeed(1.5);
    t.soundLab.getState().applyPreset('sped-up'); // 1.25
    expect(t.audio.playbackRate).toBeCloseTo(1.875);
  });
  it('pushes the parameters to the engine on every change (the engine keeps them until its graph exists) and again when it is activated', () => {
    const t = setup();
    t.soundLab.getState().applyPreset('reverb');
    expect(t.engineCalls).toContain('lab:0.35:1');
    t.engineCalls.length = 0;
    t.controls.getState().activateEngine();
    expect(t.engineCalls).toContain('lab:0.35:1');
    t.soundLab.getState().setParam('reverb', 0.6);
    expect(t.engineCalls).toContain('lab:0.6:1');
  });
  it('an 8D preset turns the 8D engine on, without touching the player\'s own 8D choice; Reset turns it back off', () => {
    const t = setup();
    t.controls.getState().activateEngine();
    t.engineCalls.length = 0;
    t.soundLab.getState().applyPreset('8d');
    expect(t.engineCalls).toContain('spatial:true');
    expect(t.prefs.getState().spatial.enabled).toBe(false);
    t.soundLab.getState().reset();
    expect(t.engineCalls.at(-1)).toBe('lab:0:1');
    expect(t.engineCalls).toContain('spatial:false');
  });
});

describe('audio controls', () => {
  it('applies speed to the element and keeps it across track changes', () => {
    const t = setup();
    t.prefs.getState().setSpeed(1.5);
    expect(t.audio.playbackRate).toBe(1.5);
    expect(t.audio.defaultPlaybackRate).toBe(1.5);
    t.audio.playbackRate = 1; // a load resets it
    t.playback.setState({ session: { current: { track: { id: 'b' } } } });
    expect(t.audio.playbackRate).toBe(1.5);
  });
  it('pushes EQ changes to the engine once it is active', () => {
    const t = setup();
    t.controls.getState().activateEngine();
    expect(t.controls.getState().engineReady).toBe(true);
    t.prefs.getState().setEqEnabled(true);
    t.prefs.getState().setEqBand(0, 5);
    expect(t.engineCalls).toContain('enabled:true');
    expect(t.engineCalls).toContain('gains:5');
  });
  it('the timer counts down, then pauses and says so', () => {
    const t = setup();
    t.controls.getState().setSleepTimer(10);
    expect(t.controls.getState().sleepRemainingMs).toBe(600_000);
    t.advance(60_000);
    expect(t.controls.getState().sleepRemainingMs).toBe(540_000);
    expect(t.pause).not.toHaveBeenCalled();
    t.advance(540_000);
    expect(t.pause).toHaveBeenCalledTimes(1);
    expect(t.controls.getState().sleep).toEqual({ mode: 'off' });
    expect(t.controls.getState().notice).toMatch(/Sleep timer/);
  });
  it('cancel and invalid minutes clear the timer', () => {
    const t = setup();
    t.controls.getState().setSleepTimer(5);
    t.controls.getState().cancelSleep();
    expect(t.controls.getState().sleep.mode).toBe('off');
    t.controls.getState().setSleepTimer(0);
    expect(t.controls.getState().sleep.mode).toBe('off');
    t.advance(10 * 60_000);
    expect(t.pause).not.toHaveBeenCalled();
  });
  it('end-of-track mode pauses when a different track becomes current', () => {
    const t = setup();
    t.controls.getState().setSleepEndOfTrack();
    expect(t.controls.getState().sleep).toEqual({ mode: 'track', trackId: 'a' });
    t.playback.setState({ session: { current: { track: { id: 'a' } } } });
    expect(t.pause).not.toHaveBeenCalled();
    t.playback.setState({ session: { current: { track: { id: 'b' } } } });
    expect(t.pause).toHaveBeenCalledTimes(1);
    expect(t.controls.getState().sleep.mode).toBe('off');
  });
  it('formats the remaining time', () => {
    expect(formatRemaining(61_000)).toBe('1:01');
    expect(formatRemaining(-5)).toBe('0:00');
  });
});

import { fadeLevel } from './audio-controls.js';
describe('fadeLevel', () => {
  const base = { sleepRemainingMs: undefined, sleepFade: true };
  it('fades in at the start and out at the end of a long song, full in between, and never for short ones', () => {
    expect(fadeLevel({ ...base, positionMs: 0, durationMs: 200_000, fadeSec: 4 })).toBe(0);
    expect(fadeLevel({ ...base, positionMs: 2000, durationMs: 200_000, fadeSec: 4 })).toBeCloseTo(0.5, 1);
    expect(fadeLevel({ ...base, positionMs: 100_000, durationMs: 200_000, fadeSec: 4 })).toBe(1);
    expect(fadeLevel({ ...base, positionMs: 199_000, durationMs: 200_000, fadeSec: 4 })).toBeLessThan(0.2);
    expect(fadeLevel({ ...base, positionMs: 0, durationMs: 10_000, fadeSec: 4 })).toBe(1);
    expect(fadeLevel({ ...base, positionMs: 0, durationMs: 200_000, fadeSec: 0 })).toBe(1);
  });
  it('lowers the volume over the last 20 s of a sleep timer only when enabled', () => {
    expect(fadeLevel({ positionMs: 50_000, durationMs: 200_000, fadeSec: 0, sleepRemainingMs: 10_000, sleepFade: true })).toBeCloseTo(0.5, 1);
    expect(fadeLevel({ positionMs: 50_000, durationMs: 200_000, fadeSec: 0, sleepRemainingMs: 10_000, sleepFade: false })).toBe(1);
    expect(fadeLevel({ positionMs: 50_000, durationMs: 200_000, fadeSec: 0, sleepRemainingMs: 60_000, sleepFade: true })).toBe(1);
  });
});
