import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { test, expect } from '@playwright/test';
import { launchApp, pickFolders } from './helpers.js';
import { artworkWavBytes } from './media-fixtures.js';

/** A real, incompressible RGB PNG (like a photographic cover): `size` x `size`, different per seed. */
function noisePng(size: number, seed: number): Buffer {
  const row = size * 3 + 1;
  const raw = Buffer.alloc(row * size);
  let state = seed * 2654435761 + 1;
  for (let y = 0; y < size; y += 1) {
    raw[y * row] = 0;
    for (let x = 0; x < size * 3; x += 1) {
      state = (state * 1664525 + 1013904223) >>> 0;
      raw[y * row + 1 + x] = state >>> 24;
    }
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)) >>> 0, 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

const SONGS = Number(process.env.RAAG_PERF_SONGS ?? 300);

test.skip(process.env.RAAG_PERF !== '1', 'dev measurement only: RAAG_PERF=1');
test('perf: a 300-song library with real-size covers stays responsive', async () => {
  test.setTimeout(240_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'raag-perf-'));
  const music = path.join(root, 'music');
  const userData = path.join(root, 'user');
  const perAlbum = Number(process.env.RAAG_PERF_PER_ALBUM ?? 10);
  const albums = SONGS / perAlbum;
  for (let a = 0; a < albums; a += 1) {
    const folder = path.join(music, `Artist ${a % 15}`, `Album ${a}`);
    fs.mkdirSync(folder, { recursive: true });
    const png = noisePng(Number(process.env.RAAG_PERF_COVER ?? 500), a + 1);
    for (let t = 0; t < perAlbum; t += 1) fs.writeFileSync(path.join(folder, `Song ${a}-${t}.wav`), artworkWavBytes(30, { title: `Song ${a}-${t}`, artist: `Artist ${a % 15}`, album: `Album ${a}`, png }));
  }
  const { app, window } = await launchApp({ userDataDir: userData });
  await window.setViewportSize({ width: 1360, height: 820 });
  await pickFolders(app, music);
  await app.evaluate(() => {
    const g = globalThis as unknown as { __lag: number[] };
    g.__lag = [];
    let last = Date.now();
    setInterval(() => { const now = Date.now(); g.__lag.push(now - last - 50); last = now; }, 50);
  });
  const t0 = Date.now();
  await window.getByTestId('home-add-folder').click();
  await expect(window.getByTestId('nav-songs-count')).toHaveText(String(SONGS), { timeout: 180_000 });
  const scanMs = Date.now() - t0;

  await window.evaluate(() => {
    const w = window as unknown as { __long: number[]; __frames: number[] };
    w.__long = [];
    w.__frames = [];
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) w.__long.push(Math.round(entry.duration)); }).observe({ entryTypes: ['longtask'] });
    let last = performance.now();
    const frame = (now: number): void => { w.__frames.push(Math.round(now - last)); last = now; requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
  });
  const stats = async (label: string, action: () => Promise<void>) => {
    await window.evaluate(() => { const w = window as unknown as { __long: number[]; __frames: number[] }; w.__long = []; w.__frames = []; });
    const start = Date.now();
    await action();
    const elapsed = Date.now() - start;
    const data = await window.evaluate(() => {
      const w = window as unknown as { __long: number[]; __frames: number[] };
      const frames = [...w.__frames].sort((a, b) => a - b);
      return { longTasks: w.__long.length, longTaskTotalMs: w.__long.reduce((s, v) => s + v, 0), worstLongMs: Math.max(0, ...w.__long), frames: frames.length, p95FrameMs: frames[Math.floor(frames.length * 0.95)] ?? 0, worstFrameMs: frames[frames.length - 1] ?? 0 };
    });
    console.log('PERF', label, JSON.stringify({ elapsed, ...data }));
  };

  await stats('open Songs', async () => { await window.getByTestId('nav-songs').click(); await expect(window.getByTestId('track-row').first()).toBeVisible(); await window.waitForTimeout(1500); });
  await stats('scroll Songs top-to-bottom', async () => {
    const list = window.locator('[data-testid="track-list"]').first();
    await list.evaluate(async (el) => {
      let box = el as HTMLElement;
      while (box.parentElement !== null && !(box.scrollHeight > box.clientHeight + 50 && /(auto|scroll)/.test(getComputedStyle(box).overflowY))) box = box.parentElement; for (let i = 0; i < 40; i += 1) { box.scrollTop += box.scrollHeight / 40; await new Promise((r) => requestAnimationFrame(r)); } });
  });
  await stats('open Albums', async () => { await window.getByTestId('nav-albums').click(); await window.waitForTimeout(2500); });
  await stats('open Artists', async () => { await window.getByTestId('nav-artists').click(); await window.waitForTimeout(1500); });
  await stats('open Home', async () => { await window.getByTestId('nav-home').click(); await window.waitForTimeout(1500); });
  const cdp = await window.context().newCDPSession(window);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
  await window.getByTestId('nav-songs').click();
  const row = window.getByTestId('track-row').first();
  await row.hover();
  await cdp.send('Profiler.start');
  await stats('play + 6 s on Songs (profiled)', async () => {
    await row.getByTestId('row-play').click();
    await window.waitForTimeout(6000);
  });
  const { profile } = (await cdp.send('Profiler.stop')) as unknown as { profile: { nodes: Array<{ id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }>; samples: number[]; timeDeltas: number[] } };
  const self = new Map<number, number>();
  profile.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0)));
  const byName = new Map<string, number>();
  for (const node of profile.nodes) {
    const name = `${node.callFrame.functionName || '(anon)'} ${node.callFrame.url.split('/').pop() ?? ''}:${node.callFrame.lineNumber}`;
    byName.set(name, (byName.get(name) ?? 0) + (self.get(node.id) ?? 0));
  }
  const total = [...byName.values()].reduce((x, y) => x + y, 0);
  console.log('PERF profile total ms', Math.round(total / 1000));
  for (const [name, micro] of [...byName.entries()].sort((x, y) => y[1] - x[1]).slice(0, 14)) console.log('PERF   ', Math.round(micro / 1000), 'ms', name);
  const lag = await app.evaluate(() => { const l = (globalThis as unknown as { __lag: number[] }).__lag.slice().sort((a, b) => a - b); return { samples: l.length, p95: l[Math.floor(l.length * 0.95)], worst: l[l.length - 1], over100: l.filter((v) => v > 100).length }; });
  console.log('PERF main-process event-loop lag', JSON.stringify(lag));
  console.log("PERF scanMs", scanMs);
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
});
