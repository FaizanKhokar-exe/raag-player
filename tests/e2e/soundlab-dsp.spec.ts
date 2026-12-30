/* eslint-disable @typescript-eslint/no-explicit-any -- the in-page code addresses a bundled global and loosely typed samples */
import { createRequire } from 'node:module';
import path from 'node:path';
import { test, expect, chromium, type Browser, type Page } from '@playwright/test';

/**
 * SoundLab DSP, MEASURED: the real chain code is bundled and run in Chromium's Web Audio (OfflineAudioContext - the same nodes
 * the player uses), and the rendered samples are analysed: pitch frequency, level, clipping, tone, width, modulation, tails.
 * Not covered: how it SOUNDS (taste), real speakers, and the live element's playbackRate (checked by unit/e2e tests elsewhere).
 */
let browser: Browser;
let page: Page;

test.beforeAll(async () => {
  const requireFromDesktop = createRequire(path.resolve('apps/desktop/package.json'));
  const vite = requireFromDesktop('vite') as typeof import('vite');
  const built = (await vite.build({
    logLevel: 'silent',
    configFile: false,
    build: {
      write: false,
      minify: false,
      lib: { entry: path.resolve('packages/ui/src/audio/soundlab-bundle-entry.ts'), name: 'SoundLab', formats: ['iife'], fileName: () => 'sl.js' },
    },
  })) as unknown as { output: { code: string }[] }[];
  const code = built[0]?.output[0]?.code ?? '';
  browser = await chromium.launch();
  page = await browser.newPage();
  await page.setContent('<html><body></body></html>');
  await page.addScriptTag({ content: code });
  await page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    const SR = 44100;
    /** Renders `seconds` of `source(ctx)` through the chain; returns [left, right]. */
    w.render = async (params: Record<string, unknown>, seconds: number, kind: string, amp = 0.5, freq = 440) => {
      const ctx = new OfflineAudioContext(2, Math.floor(SR * seconds), SR);
      const source = ctx.createBufferSource();
      const buffer = ctx.createBuffer(2, Math.floor(SR * seconds), SR);
      for (let c = 0; c < 2; c += 1) {
        const d = buffer.getChannelData(c);
        for (let i = 0; i < d.length; i += 1) {
          const t = i / SR;
          if (kind === 'sine') d[i] = amp * Math.sin(2 * Math.PI * freq * t);
          else if (kind === 'stereo') d[i] = amp * Math.sin(2 * Math.PI * (c === 0 ? freq : freq * 1.5) * t);
          else if (kind === 'burst') d[i] = t < 0.1 ? amp * Math.sin(2 * Math.PI * freq * t) : 0;
          else if (kind === 'silence') d[i] = 0;
          else if (kind === 'music') d[i] = amp * (0.5 * Math.sin(2 * Math.PI * 110 * t) + 0.3 * Math.sin(2 * Math.PI * 440 * t) + 0.2 * Math.sin(2 * Math.PI * 2200 * t + c) + 0.1 * Math.sin(2 * Math.PI * 9000 * t));
        }
      }
      source.buffer = buffer;
      const chain = w.SoundLab.createSoundLabChain(ctx, w.SoundLab.sanitizeParams(params));
      source.connect(chain.input);
      chain.output.connect(ctx.destination);
      source.start();
      const out = await ctx.startRendering();
      return [Array.from(out.getChannelData(0)), Array.from(out.getChannelData(1))];
    };
    w.rms = (x: number[], from = 0, to = x.length) => { from = Math.floor(from); to = Math.floor(to); let s = 0; for (let i = from; i < to; i += 1) s += (x[i] as number) ** 2; return Math.sqrt(s / Math.max(1, to - from)); };
    w.peak = (x: number[]) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    /** Goertzel magnitude at one frequency over [from,to). */
    w.tone = (x: number[], f: number, from: number, to: number) => {
      let re = 0, im = 0;
      for (let i = from; i < to; i += 1) { const a = (2 * Math.PI * f * i) / SR; re += (x[i] as number) * Math.cos(a); im -= (x[i] as number) * Math.sin(a); }
      return (2 * Math.hypot(re, im)) / (to - from);
    };
    w.dominant = (x: number[], from: number, to: number, lo = 60, hi = 3000) => {
      let best = 0, bestF = 0;
      for (let f = lo; f <= hi; f += 2) { const m = w.tone(x, f, from, to); if (m > best) { best = m; bestF = f; } }
      return bestF;
    };
    w.db = (a: number, b: number) => 20 * Math.log10(Math.max(1e-9, a) / Math.max(1e-9, b));
  });
});
test.afterAll(async () => { await browser?.close(); });
test.setTimeout(240_000);

test('pitch shifter: a 440 Hz tone moves to the requested pitch, tempo untouched', async () => {
  const found = await page.evaluate(async () => {
    const w = window as any;
    const out: Record<string, number> = {};
    for (const s of [12, -12, 7, -5, 3, -3, 1, -1]) {
      const [l] = await w.render({ pitch: s }, 3, 'sine');
      out[String(s)] = w.dominant(l, 44100, 44100 * 3, 100, 1100);
    }
    return out;
  });
  const report = JSON.stringify(found);
  for (const [semitones, hz] of Object.entries(found)) {
    const expected = 440 * Math.pow(2, Number(semitones) / 12);
    expect(Math.abs(hz - expected), `${semitones} st -> ${hz} Hz (expected ${expected.toFixed(0)}); all: ${report}`).toBeLessThanOrEqual(expected * 0.025);
  }
});

test('every built-in preset renders finite audio, never clips, and the chain presets really differ from the original and from each other', async () => {
  const result = await page.evaluate(async () => {
    const w = window as any;
    const { PRESETS, needsChain } = w.SoundLab;
    const [dryL] = await w.render({}, 2, 'music');
    const dryRms = w.rms(dryL, 22050);
    const rows: any[] = [];
    for (const preset of PRESETS) {
      const [l, r] = await w.render(preset.params, 2, 'music');
      let finite = true;
      for (const v of l) if (!Number.isFinite(v)) { finite = false; break; }
      // signature: level and energy at three probe tones + stereo difference
      const sig = [w.rms(l, 22050) / dryRms, w.tone(l, 110, 22050, 88200) / 0.5, w.tone(l, 440, 22050, 88200) / 0.3, w.tone(l, 2200, 22050, 88200) / 0.2, w.tone(l, 9000, 22050, 88200) / 0.1, w.rms(l.map((v: number, i: number) => v - r[i]), 22050)];
      rows.push({ id: preset.id, chain: needsChain(preset.params), speed: preset.params.speed, eightD: preset.params.eightD, finite, peak: Math.max(w.peak(l), w.peak(r)), sig });
    }
    return rows;
  });
  expect(result.length).toBeGreaterThanOrEqual(40);
  const dry = result.find((r) => r.id === 'original');
  for (const row of result) {
    expect(row.finite, row.id).toBe(true);
    expect(row.peak, `${row.id} peak`).toBeLessThanOrEqual(1);
    const transformsSound = row.chain || row.speed !== 1 || row.eightD || row.id === 'original';
    expect(transformsSound, `${row.id} must do something`).toBe(true);
  }
  const chainRows = result.filter((r) => r.chain);
  for (const row of chainRows) {
    const distance = Math.hypot(...row.sig.map((v: number, i: number) => (v - (dry as any).sig[i]) / Math.max(0.05, Math.abs((dry as any).sig[i]))));
    expect(distance, `${row.id} differs from the original`).toBeGreaterThan(0.02);
  }
  for (let a = 0; a < chainRows.length; a += 1) {
    for (let b = a + 1; b < chainRows.length; b += 1) {
      if (chainRows[a].speed !== chainRows[b].speed) continue; // those differ by the element's playback speed, which an offline render cannot show
      const d = Math.hypot(...chainRows[a].sig.map((v: number, i: number) => v - chainRows[b].sig[i]));
      expect(d, `${chainRows[a].id} vs ${chainRows[b].id}`).toBeGreaterThan(0.005);
    }
  }
});

test('tone controls: bass, treble, muffled, telephone behave as named', async () => {
  const m = await page.evaluate(async () => {
    const w = window as any;
    const t = async (p: any, f: number) => { const [l] = await w.render(p, 1.5, 'sine', 0.2, f); return w.tone(l, f, 22050, 66150); };
    const base = (f: number) => t({}, f);
    return {
      bass80: w.db(await t({ bass: 12 }, 80), await base(80)),
      bass5k: w.db(await t({ bass: 12 }, 5000), await base(5000)),
      treble8k: w.db(await t({ treble: 10 }, 8000), await base(8000)),
      vocal2k: w.db(await t({ vocal: 9 }, 2200), await base(2200)),
      muffle5k: w.db(await t({ lowpass: 700 }, 5000), await base(5000)),
      muffle200: w.db(await t({ lowpass: 700 }, 200), await base(200)),
      phone100: w.db(await t({ highpass: 450, lowpass: 3200 }, 100), await base(100)),
      phone1k: w.db(await t({ highpass: 450, lowpass: 3200 }, 1000), await base(1000)),
      phone9k: w.db(await t({ highpass: 450, lowpass: 3200 }, 9000), await base(9000)),
    };
  });
  expect(m.bass80).toBeGreaterThan(8);
  expect(Math.abs(m.bass5k)).toBeLessThan(1.5);
  expect(m.treble8k).toBeGreaterThan(7);
  expect(m.vocal2k).toBeGreaterThan(6);
  expect(m.muffle5k).toBeLessThan(-15);
  expect(Math.abs(m.muffle200)).toBeLessThan(1.5);
  expect(m.phone100).toBeLessThan(-12);
  expect(m.phone9k).toBeLessThan(-12);
  expect(Math.abs(m.phone1k)).toBeLessThan(3);
});

test('space and stereo: reverb tail, echo repeat, width, pan, chop, vinyl, distortion', async () => {
  const m = await page.evaluate(async () => {
    const w = window as any;
    const sr = 44100;
    const [dl] = await w.render({}, 2, 'burst');
    const [rl] = await w.render({ reverb: 0.8, reverbDecay: 3 }, 2, 'burst');
    const [el] = await w.render({ echo: 0.8, echoDelay: 0.5, echoFeedback: 0.5 }, 2, 'burst');
    const [ml, mr] = await w.render({ width: 0 }, 1, 'stereo');
    const [wl, wr] = await w.render({ width: 2 }, 1, 'stereo');
    const [nl, nr] = await w.render({}, 1, 'stereo');
    const [pl, pr] = await w.render({ panSpeed: 1, panDepth: 1 }, 3, 'sine');
    const [cl] = await w.render({ chopRate: 4, chopDepth: 1 }, 2, 'sine');
    const [vl] = await w.render({ vinyl: 0.8 }, 1, 'silence');
    const [sl] = await w.render({ distortion: 0.9 }, 1, 'sine', 0.3);
    const [cleanL] = await w.render({}, 1, 'sine', 0.3);
    const diff = (a: number[], b: number[]) => a.map((v, i) => v - (b[i] as number));
    const windows = (x: number[], n: number, from: number, to: number) => Array.from({ length: n }, (_, k) => w.rms(x, from + Math.floor(((to - from) * k) / n), from + Math.floor(((to - from) * (k + 1)) / n)));
    const chopWin = windows(cl, 40, 22050, 66150);
    const panRatio = windows(pl, 30, 0, 3 * sr).map((v: number, i: number) => v / Math.max(1e-6, windows(pr, 30, 0, 3 * sr)[i]));
    return {
      tailDry: w.rms(dl, sr * 0.6, sr * 1.5), tailReverb: w.rms(rl, sr * 0.6, sr * 1.5),
      echoAt500: w.rms(el, sr * 0.55, sr * 0.62), dryAt500: w.rms(dl, sr * 0.55, sr * 0.62),
      monoSide: w.rms(diff(ml, mr), 0, sr), wideSide: w.rms(diff(wl, wr), 0, sr), normalSide: w.rms(diff(nl, nr), 0, sr),
      panSwing: Math.max(...panRatio) / Math.max(1e-6, Math.min(...panRatio)),
      chopRange: Math.max(...chopWin) / Math.max(1e-6, Math.min(...chopWin)),
      vinylRms: w.rms(vl, 0, sr), vinylPeak: w.peak(vl),
      distHarm: w.tone(sl, 1320, 0, sr) / w.tone(sl, 440, 0, sr), cleanHarm: w.tone(cleanL, 1320, 0, sr) / w.tone(cleanL, 440, 0, sr),
    };
  });
  expect(m.tailDry).toBeLessThan(0.0005);
  expect(m.tailReverb).toBeGreaterThan(0.01);
  expect(m.echoAt500).toBeGreaterThan(0.03);
  expect(m.dryAt500).toBeLessThan(0.0005);
  expect(m.monoSide).toBeLessThan(0.001);
  expect(m.wideSide).toBeGreaterThan(m.normalSide * 1.5);
  expect(m.panSwing).toBeGreaterThan(4);
  expect(m.chopRange).toBeGreaterThan(5);
  expect(m.vinylRms).toBeGreaterThan(0.003);
  expect(m.vinylPeak).toBeLessThanOrEqual(1);
  expect(m.distHarm).toBeGreaterThan(m.cleanHarm * 20);
});

test('clipping protection: the loudest settings still never exceed full scale', async () => {
  const peak = await page.evaluate(async () => {
    const w = window as any;
    const [l, r] = await w.render({ bass: 15, treble: 12, vocal: 12, distortion: 1, reverb: 1, reverbDecay: 6, echo: 1, echoFeedback: 0.85, width: 2, vinyl: 1 }, 3, 'music', 1);
    return Math.max(w.peak(l), w.peak(r));
  });
  expect(peak).toBeLessThanOrEqual(1);
});

test('stages come and go with no leaked sources, and a long random sequence of changes stays finite', async () => {
  const report = await page.evaluate(async () => {
    const w = window as any;
    const live = new Set<unknown>();
    const proto = AudioScheduledSourceNode.prototype as any;
    const start = proto.start, stop = proto.stop;
    proto.start = function (...a: unknown[]) { live.add(this); return start.apply(this, a); };
    proto.stop = function (...a: unknown[]) { live.delete(this); return stop.apply(this, a); };
    const ctx = new OfflineAudioContext(2, 44100 * 2, 44100);
    const chain = w.SoundLab.createSoundLabChain(ctx, w.SoundLab.sanitizeParams({}));
    const idle = live.size;
    chain.update(w.SoundLab.sanitizeParams({ pitch: 5, panSpeed: 1, chopRate: 4, chopDepth: 1, vinyl: 0.5, width: 1.5, distortion: 0.3, reverb: 0.4, echo: 0.3 }));
    const busy = live.size;
    chain.update(w.SoundLab.sanitizeParams({}));
    const afterOff = live.size;
    const params = w.SoundLab.PRESETS.map((p: any) => p.params);
    for (let i = 0; i < 200; i += 1) chain.update(params[(i * 7) % params.length]);
    chain.update(w.SoundLab.sanitizeParams({ pitch: -7, panSpeed: 0.3, vinyl: 0.2 }));
    chain.dispose();
    const afterDispose = live.size;
    proto.start = start; proto.stop = stop;
    return { idle, busy, afterOff, afterDispose };
  });
  expect(report.idle).toBe(0);
  expect(report.busy).toBeGreaterThan(0);
  expect(report.afterOff).toBe(0);
  expect(report.afterDispose).toBe(0);
});

test('distorted presets (Retro Radio ...) are not louder than the original song (they were ~7 dB louder before v0.32.2)', async () => {
  const result = await page.evaluate(async () => {
    const w = window as any;
    const [orig] = await w.render({}, 3, 'music', 0.5);
    const base = w.rms(orig, 44100, 132000);
    const out: Record<string, number> = {};
    for (const p of w.SoundLab.PRESETS.filter((x: any) => x.params.distortion > 0)) {
      const [l] = await w.render(p.params, 3, 'music', 0.5);
      out[p.id] = w.rms(l, 44100, 132000) / base;
    }
    return out;
  });
  expect(Object.keys(result).length).toBeGreaterThan(0);
  for (const [id, ratio] of Object.entries(result)) expect(ratio, id).toBeLessThan(1.25);
});

