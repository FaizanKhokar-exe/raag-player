import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createThumbnailDisk } from './thumbnail-disk.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raag-thumbs-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const key = (n: number, size = 'sm'): string => `${n.toString(16).padStart(40, '0')}-${size}`;

describe('thumbnail disk cache', () => {
  it('misses, then round-trips; no .partial file is left behind', async () => {
    const disk = createThumbnailDisk(path.join(dir, 't'));
    expect(await disk.read(key(1))).toBeUndefined();
    await disk.write(key(1), new Uint8Array([1, 2, 3]));
    expect([...(await disk.read(key(1)))!]).toEqual([1, 2, 3]);
    expect(fs.readdirSync(path.join(dir, 't'))).toEqual([`${key(1)}.jpg`]);
  });
  it('refuses any key that is not a content hash (no path can come from outside)', async () => {
    const disk = createThumbnailDisk(dir);
    for (const bad of ['../x', 'a/b', '..\\x', `${key(1)}.jpg`, 'short-sm', `${key(1)}-lg`, '']) {
      await expect(disk.read(bad)).rejects.toThrow();
      await expect(disk.write(bad, new Uint8Array([1]))).rejects.toThrow();
    }
  });
  it('prunes the oldest files first until the folder fits the budget', async () => {
    const disk = createThumbnailDisk(dir);
    for (let i = 1; i <= 4; i += 1) {
      await disk.write(key(i), new Uint8Array(100));
      const when = new Date(Date.now() - (10 - i) * 60_000);
      fs.utimesSync(path.join(dir, `${key(i)}.jpg`), when, when);
    }
    expect(await disk.prune(250)).toBe(2);
    expect(fs.readdirSync(dir).sort()).toEqual([`${key(3)}.jpg`, `${key(4)}.jpg`]);
    expect(await disk.prune(250)).toBe(0);
    expect(await createThumbnailDisk(path.join(dir, 'missing')).prune(1)).toBe(0);
  });
});
