import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, utimesSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDownloadTarget, createFileHasher, createTokenFile, listLocalFiles, openSource, pathExists } from './cloud-adapters.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'raag-cloud-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('cloud adapters', () => {
  it('hashes sha256 + md5 and remembers it until the file changes', async () => {
    const f = path.join(dir, 'a.mp3');
    writeFileSync(f, 'hello');
    const h = createFileHasher(path.join(dir, 'cache.json'), () => undefined);
    const a = await h.hashFile(f);
    expect(a.sha256).toBe(createHash('sha256').update('hello').digest('hex'));
    expect(a.md5).toBe(createHash('md5').update('hello').digest('hex'));
    await h.flush();
    expect(readFileSync(path.join(dir, 'cache.json'), 'utf8')).toContain(a.sha256);
    writeFileSync(f, 'hello world');
    utimesSync(f, new Date(), new Date(Date.now() + 5000));
    expect((await h.hashFile(f)).sha256).toBe(createHash('sha256').update('hello world').digest('hex'));
  });
  it('lists tracks with their own .lrc and skips missing files', async () => {
    writeFileSync(path.join(dir, 'a.mp3'), 'x');
    writeFileSync(path.join(dir, 'a.lrc'), '[00:01.00]hi');
    writeFileSync(path.join(dir, 'b.mp3'), 'yy');
    const files = await listLocalFiles([
      { sourcePath: path.join(dir, 'a.mp3'), title: 'A', artist: 'X', album: undefined, durationSeconds: 120.4 },
      { sourcePath: path.join(dir, 'b.mp3'), title: 'B', artist: 'X', album: 'Al', durationSeconds: undefined },
      { sourcePath: path.join(dir, 'gone.mp3'), title: 'G', artist: 'X', album: undefined, durationSeconds: 1 },
    ]);
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ size: 1, lyricsPath: path.join(dir, 'a.lrc'), song: { title: 'A', album: '', durationSec: 120 } });
    expect(files[1]?.lyricsPath).toBeUndefined();
  });
  it('reads a source in ranges', async () => {
    writeFileSync(path.join(dir, 's.bin'), '0123456789');
    const s = await openSource(path.join(dir, 's.bin'));
    expect(s.size).toBe(10);
    expect(Buffer.from(await s.read(8, 100)).toString()).toBe('89');
  });
  it('download target: verifies via hash, commits without ever replacing an existing file, aborts cleanly', async () => {
    const dest = path.join(dir, 'sub', 'song.mp3');
    const t = await createDownloadTarget(dest);
    await t.write(Buffer.from('ab'));
    await t.write(Buffer.from('cd'));
    expect(await t.finish()).toEqual({ sha256: createHash('sha256').update('abcd').digest('hex'), size: 4 });
    await t.commit();
    expect(readFileSync(dest, 'utf8')).toBe('abcd');
    expect(existsSync(`${dest}.partial`)).toBe(false);
    const again = await createDownloadTarget(dest);
    await again.write(Buffer.from('zzzz'));
    await again.finish();
    await expect(again.commit()).rejects.toThrow();
    expect(readFileSync(dest, 'utf8')).toBe('abcd'); // the existing file survived
    await again.abort();
    expect(existsSync(`${dest}.partial`)).toBe(false);
    expect(await pathExists(dest)).toBe(true);
  });
  it('token file round-trips and removes', async () => {
    const f = createTokenFile(path.join(dir, 't.bin'));
    expect(await f.read()).toBeUndefined();
    await f.write(new Uint8Array([1, 2, 3]));
    expect([...(await f.read()) as Uint8Array]).toEqual([1, 2, 3]);
    await f.remove();
    expect(await f.read()).toBeUndefined();
  });
});
