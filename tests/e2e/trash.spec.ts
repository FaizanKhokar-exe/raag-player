import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type ElectronApplication } from '@playwright/test';
import { makeSandbox, openLibrary, count, trackRow, trackTitles, playTrack, waitPlaying, FIXTURE, type Sandbox } from './library-fixture.js';

/**
 * v0.31.0 "Move to Recycle Bin". Electron's real `shell.trashItem` needs a desktop trash (not present under xvfb), so the
 * test replaces ONLY that call (it moves the file into a sandbox "bin" folder, which is what the recycle bin does) and the
 * native confirmation dialog (answered by the test). Everything else - the IPC, validation, the library cleanup, the
 * renderer - is the real app. The real Windows Recycle Bin is NOT exercised here.
 */
let box: Sandbox;
test.beforeEach(() => { box = makeSandbox(); });
test.afterEach(() => { fs.rmSync(box.sandbox, { recursive: true, force: true }); });
test.setTimeout(90_000);

async function stubTrash(app: ElectronApplication, bin: string, answer: 0 | 1, failFor?: string): Promise<void> {
  await app.evaluate(({ dialog, shell }, { bin, answer, failFor }) => {
    const g = globalThis as unknown as { __asked: { message: string; detail: string }[]; __trashed: string[] };
    g.__asked = [];
    g.__trashed = [];
    (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async (...args: unknown[]) => {
      const options = args[args.length - 1] as { message: string; detail: string };
      g.__asked.push({ message: options.message, detail: options.detail });
      return { response: answer };
    };
    const fsx = process.mainModule?.require('node:fs') as typeof import('node:fs');
    const pathx = process.mainModule?.require('node:path') as typeof import('node:path');
    (shell as unknown as { trashItem: unknown }).trashItem = async (file: string) => {
      if (failFor !== undefined && file.includes(failFor)) throw new Error('locked');
      fsx.mkdirSync(bin, { recursive: true });
      fsx.renameSync(file, pathx.join(bin, pathx.basename(file)));
      g.__trashed.push(file);
    };
  }, { bin, answer, failFor });
}
const asked = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __asked: { message: string; detail: string }[] }).__asked);

test('select several songs, press Delete: files go to the bin, rows leave the library; Cancel touches nothing', async () => {
  const { app, window } = await openLibrary(box);
  const bin = path.join(box.sandbox, 'bin');
  const names = await trackTitles(window);
  const [first, second, third] = [names[0] as string, names[1] as string, names[2] as string];

  // Cancel first: nothing happens.
  await stubTrash(app, bin, 0);
  await trackRow(window, first).click({ modifiers: ['Control'] });
  await trackRow(window, second).click({ modifiers: ['Control'] });
  await window.keyboard.press('Delete');
  await expect.poll(async () => (await asked(app)).length).toBe(1);
  expect((await asked(app))[0]?.message).toBe('Move 2 songs to the Recycle Bin?');
  await expect(count(window, 'tracks')).toHaveText(String(FIXTURE.length));
  expect(fs.existsSync(bin)).toBe(false);

  // Now agree.
  await stubTrash(app, bin, 1);
  await window.keyboard.press('Delete');
  await expect(count(window, 'tracks')).toHaveText(String(FIXTURE.length - 2), { timeout: 15_000 });
  expect(await trackTitles(window)).not.toContain(first);
  expect(await trackTitles(window)).not.toContain(second);
  expect(await trackTitles(window)).toContain(third);
  expect(fs.readdirSync(bin)).toHaveLength(2);
  expect(fs.readdirSync(box.music).filter((f) => f.endsWith('.wav'))).toHaveLength(FIXTURE.length - 2);
  await expect(window.getByText('Moved 2 songs to the Recycle Bin')).toBeVisible();
  await app.close();
});

test('the context menu deletes one song, even the one that is playing; a locked file stays in the library', async () => {
  const { app, window } = await openLibrary(box);
  const bin = path.join(box.sandbox, 'bin');
  const names = await trackTitles(window);
  const playing = names[0] as string;
  const locked = names[1] as string;
  await playTrack(window, playing);
  await waitPlaying(window);

  await stubTrash(app, bin, 1, locked);
  await trackRow(window, playing).click({ button: 'right' });
  await window.getByRole('menuitem', { name: /Move to Recycle Bin/ }).click();
  await expect(count(window, 'tracks')).toHaveText(String(FIXTURE.length - 1), { timeout: 15_000 });
  expect(fs.readdirSync(bin)).toHaveLength(1);

  await trackRow(window, locked).click({ button: 'right' });
  await window.getByRole('menuitem', { name: /Move to Recycle Bin/ }).click();
  await expect(window.getByText(/Could not move that song/)).toBeVisible();
  await expect(count(window, 'tracks')).toHaveText(String(FIXTURE.length - 1));
  expect(await trackTitles(window)).toContain(locked);
  expect(fs.readdirSync(box.music).some((f) => f.includes(locked))).toBe(true);
  await app.close();
});
