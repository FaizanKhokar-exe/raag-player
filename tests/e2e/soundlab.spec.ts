import fs from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { makeSandbox, openLibrary, playTrack, waitPlaying, placeLyrics, trackTitles, nav, type Sandbox } from './library-fixture.js';

/**
 * SoundLab in the real Electron app: the panel, the presets, the element speed / pitch behaviour, position and lyrics sync
 * preservation, song changes, fullscreen lyrics, themes and window sizes. The audio PROCESSING itself is measured in
 * soundlab-dsp.spec.ts. Not verified here: how it sounds on real speakers.
 */
let box: Sandbox;
test.beforeEach(() => { box = makeSandbox(); });
test.afterEach(() => { fs.rmSync(box.sandbox, { recursive: true, force: true }); });
test.setTimeout(120_000);

const rate = (page: Page) => page.evaluate(() => {
  const a = document.getElementById('raag-audio') as HTMLAudioElement;
  return { rate: a.playbackRate, keep: a.preservesPitch, t: a.currentTime, paused: a.paused };
});
const panel = (page: Page) => page.getByTestId('soundlab-panel');
const openPanel = async (page: Page) => { await page.getByTestId('player-soundlab').click(); await expect(panel(page)).toHaveAttribute('data-open', 'true'); };

test('open from the player bar, pick presets: speed and pitch behaviour is real, position is kept, Reset restores everything', async () => {
  const { app, window } = await openLibrary(box);
  const names = await trackTitles(window);
  await playTrack(window, names[0] as string);
  await waitPlaying(window);
  await openPanel(window);
  await expect(window.getByTestId('soundlab-state')).toHaveText('Original');
  await expect(window.getByTestId('soundlab-song')).toHaveText(names[0] as string);

  const before = await rate(window);
  await window.getByTestId('soundlab-preset-nightcore').click();
  await expect.poll(async () => (await rate(window)).rate).toBe(1.4);
  const now = await rate(window);
  expect(now.keep).toBe(false); // tape style: pitch follows speed
  expect(now.t).toBeGreaterThanOrEqual(before.t); // the position was NOT reset
  expect(now.paused).toBe(false);
  await expect(window.getByTestId('soundlab-state')).toHaveText('Nightcore');

  await window.getByTestId('soundlab-preset-speed-keep').click();
  await expect.poll(async () => (await rate(window)).rate).toBe(1.25);
  expect((await rate(window)).keep).toBe(true); // tempo only

  await window.getByTestId('soundlab-preset-slowed-reverb').click(); // needs the audio graph: must not throw or stop playback
  await expect.poll(async () => (await rate(window)).rate).toBe(0.85);
  await window.waitForTimeout(600);
  const t1 = (await rate(window)).t;
  await window.waitForTimeout(600);
  expect((await rate(window)).t).toBeGreaterThan(t1);
  expect((await rate(window)).paused).toBe(false);

  // the effect survives a song change
  await window.keyboard.press('Escape');
  await expect(panel(window)).toHaveAttribute('data-open', 'false');
  await window.getByTestId('player-next').click();
  await expect.poll(async () => (await rate(window)).rate).toBe(0.85);

  await openPanel(window);
  await window.getByTestId('soundlab-reset').click();
  await expect.poll(async () => (await rate(window)).rate).toBe(1);
  expect((await rate(window)).keep).toBe(true);
  await expect(window.getByTestId('soundlab-state')).toHaveText('Original');
  await app.close();
});

test('search, advanced sliders, custom presets (save, apply, rename, delete) and restore defaults', async () => {
  const { app, window } = await openLibrary(box);
  await openPanel(window);
  await window.getByTestId('soundlab-search').fill('echo');
  await expect(window.getByTestId('soundlab-preset-echo')).toBeVisible();
  await expect(window.getByTestId('soundlab-preset-nightcore')).toHaveCount(0);
  await window.getByTestId('soundlab-search').fill('zzzz');
  await expect(window.getByTestId('soundlab-none')).toBeVisible();
  await window.getByTestId('soundlab-search').fill('');

  await window.getByTestId('soundlab-advanced').click();
  await window.getByTestId('soundlab-slider-speed').fill('1.5');
  await expect(window.getByTestId('soundlab-state')).toHaveText('Custom mix');
  await expect.poll(async () => (await rate(window)).rate).toBe(1.5);
  await window.getByTestId('soundlab-keeppitch').click();
  await expect.poll(async () => (await rate(window)).keep).toBe(false);

  await window.getByTestId('soundlab-save').click();
  await window.getByTestId('soundlab-save-name').fill('Gym speed');
  await window.getByTestId('soundlab-save-ok').click();
  await expect(window.getByTestId('soundlab-custom')).toHaveText('Gym speed');
  await window.getByTestId('soundlab-reset').click();
  await expect.poll(async () => (await rate(window)).rate).toBe(1);
  await window.getByTestId('soundlab-custom').click();
  await expect.poll(async () => (await rate(window)).rate).toBe(1.5);

  // saved presets are kept with the preferences
  const stored = await window.evaluate(() => JSON.parse(localStorage.getItem('raag.prefs.v1') ?? '{}').soundLabCustom as { name: string; params: { speed: number } }[]);
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ name: 'Gym speed', params: { speed: 1.5 } });
  // ...but the ACTIVE effect is not: it is gone after a restart
  expect(await window.evaluate(() => (JSON.parse(localStorage.getItem('raag.prefs.v1') ?? '{}') as { speed: number }).speed)).toBe(1);

  await window.getByRole('button', { name: 'Rename Gym speed' }).click();
  await window.getByTestId('soundlab-rename-input').fill('Run');
  await window.getByTestId('soundlab-rename-input').press('Enter');
  await expect(window.getByTestId('soundlab-custom')).toHaveText('Run');
  await window.getByTestId('soundlab-custom-delete').click();
  await expect(window.getByTestId('soundlab-custom')).toHaveCount(0);

  await window.getByTestId('soundlab-save').isDisabled().catch(() => undefined);
  await window.getByTestId('soundlab-defaults').click();
  await expect(window.getByTestId('soundlab-state')).toHaveText('Original');
  await expect.poll(async () => (await rate(window)).rate).toBe(1);
  await app.close();
});

test('fullscreen lyrics: the side button opens SoundLab without moving the lyrics clock; the lyrics stay uncovered; Esc closes the panel first', async () => {
  const { app, window } = await openLibrary(box);
  const names = await trackTitles(window);
  placeLyrics(box, names[0] as string, 'basic.lrc');
  await playTrack(window, names[0] as string);
  await waitPlaying(window);
  await nav(window, 'lyrics').click();
  await window.getByTestId('np-mode-lyrics').click();
  await expect(window.getByTestId('now-playing')).toBeVisible();
  await expect(window.getByTestId('np-soundlab')).toBeVisible();

  const stageBefore = await window.getByTestId('now-playing').boundingBox();
  const t0 = (await rate(window)).t;
  await window.getByTestId('np-soundlab').click();
  await expect(panel(window)).toHaveAttribute('data-open', 'true');
  await window.getByTestId('soundlab-preset-daycore').click();
  await expect.poll(async () => (await rate(window)).rate).toBe(0.75);
  const panelBox = await panel(window).boundingBox();
  // Now Playing keeps its full size (v0.32.1) but its content makes room: no in-flow child reaches under the panel.
  const stageNow = await window.getByTestId('now-playing').boundingBox();
  expect(stageNow!.width).toBeGreaterThanOrEqual(stageBefore!.width - 1);
  const contentRight = await window.getByTestId('now-playing').evaluate((np) => Math.max(...[...np.children].filter((c) => getComputedStyle(c).position !== 'absolute' && getComputedStyle(c).position !== 'fixed').map((c) => c.getBoundingClientRect().right)));
  expect(contentRight).toBeLessThanOrEqual(panelBox!.x + 1);
  const t1 = (await rate(window)).t;
  expect(t1).toBeGreaterThanOrEqual(t0); // the clock kept going; it was not restarted
  expect((await rate(window)).paused).toBe(false);

  await window.keyboard.press('Escape');
  await expect(panel(window)).toHaveAttribute('data-open', 'false');
  await expect(window.getByTestId('now-playing')).toBeVisible(); // the first Esc closed only the panel
  await expect.poll(async () => window.getByTestId('now-playing').evaluate((np) => getComputedStyle(np).paddingRight)).toBe('0px');
  await app.close();
});

test('works in light and dark themes and at small window sizes (panel stays inside the window)', async () => {
  const { app, window } = await openLibrary(box);
  for (const size of [{ width: 1360, height: 820 }, { width: 900, height: 600 }]) {
    await window.setViewportSize(size);
    await openPanel(window);
    await expect.poll(async () => { const r = (await panel(window).boundingBox())!; return r.x + r.width; }, { timeout: 5000 }).toBeLessThanOrEqual(size.width + 1); // after the slide-in
    const b = (await panel(window).boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.height).toBeLessThanOrEqual(size.height + 1);
    await expect(window.getByTestId('soundlab-preset-lofi')).toBeVisible();
    await window.getByTestId('soundlab-close').click();
    await expect(panel(window)).toHaveAttribute('data-open', 'false');
  }
  for (const theme of ['light', 'dark']) {
    await window.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await openPanel(window);
    const bg = await panel(window).evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).not.toBe('rgba(0, 0, 0, 0)');
    await window.getByTestId('soundlab-close').click();
  }
  await app.close();
});

test('shortcut X opens and closes SoundLab (not while typing); the panel scrolls smoothly and has no 8D switch of its own', async () => {
  const { app, window } = await openLibrary(box);
  await window.keyboard.press('x');
  await expect(panel(window)).toHaveAttribute('data-open', 'true');
  await window.getByTestId('soundlab-search').type('x'); // typing "x" in the search box must not close the panel
  await expect(panel(window)).toHaveAttribute('data-open', 'true');
  await window.getByTestId('soundlab-search').fill('');
  await expect(window.getByTestId('spatial-switch')).toHaveCount(0);
  await window.getByTestId('soundlab-panel').locator('.nx-soundlab-scroll').evaluate((el) => { el.scrollTop = 400; });
  await expect.poll(() => window.getByTestId('soundlab-panel').locator('.nx-soundlab-scroll').evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  const scroll = await window.getByTestId('soundlab-panel').locator('.nx-soundlab-scroll').evaluate((el) => ({ behavior: getComputedStyle(el).scrollBehavior, overscroll: getComputedStyle(el).overscrollBehaviorY, top: el.scrollTop }));
  expect(scroll.behavior).toBe('smooth');
  expect(scroll.overscroll).toBe('contain');
  expect(scroll.top).toBeGreaterThan(0);
  await window.getByTestId('soundlab-close').click();
  await window.keyboard.press('x');
  await expect(panel(window)).toHaveAttribute('data-open', 'true');
  await window.keyboard.press('x');
  await expect(panel(window)).toHaveAttribute('data-open', 'false');
  await app.close();
});

test('sliding SoundLab never shows the page underneath: Now Playing keeps its full size and the panel is opaque while it moves', async () => {
  const { app, window } = await openLibrary(box);
  const names = await trackTitles(window);
  await playTrack(window, names[0] as string);
  await waitPlaying(window);
  await nav(window, 'lyrics').click();
  await window.getByTestId('np-mode-lyrics').click();
  await expect(window.getByTestId('now-playing')).toBeVisible();
  const viewport = window.viewportSize() ?? { width: 1280, height: 800 };
  const frame = () => window.evaluate(() => {
    const np = document.querySelector('[data-testid="now-playing"]') as HTMLElement;
    const lab = document.querySelector('[data-testid="soundlab-panel"]') as HTMLElement;
    return { npWidth: np.getBoundingClientRect().width, labOpacity: getComputedStyle(lab).opacity };
  });
  await window.keyboard.press('x');
  for (let i = 0; i < 6; i += 1) { // sample the whole slide, in and then out
    const f = await frame();
    expect(f.npWidth).toBeGreaterThanOrEqual(viewport.width - 1);
    expect(f.labOpacity).toBe('1');
    await window.waitForTimeout(70);
  }
  await window.keyboard.press('x');
  for (let i = 0; i < 6; i += 1) {
    const f = await frame();
    expect(f.npWidth).toBeGreaterThanOrEqual(viewport.width - 1);
    await window.waitForTimeout(70);
  }
  await app.close();
});
