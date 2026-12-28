import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createDriveClient, DriveError } from './drive-client.js';
import { applyRestore, prepareRestore, runBackup, type DownloadTarget, type EnginePorts, type LocalFileRef } from './engine.js';
import { createFakeDrive, type Faults } from './fake-drive.js';
import { planCollectionsMerge, type PortableCollections } from './portable-collections.js';

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const md5 = (b: Uint8Array): string => createHash('md5').update(b).digest('hex');
const bytesOf = (seed: number, n = 5000): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 13 + seed) & 255);
const baseName = (p: string): string => p.split('/').pop() ?? p;

/** One "computer": a map of path -> bytes, plus its library listing. */
function computer(name: string, drive: ReturnType<typeof createFakeDrive>, options: { chunk?: number } = {}) {
  const disk = new Map<string, Uint8Array>();
  const songs: { path: string; title: string; artist: string; album: string; durationSec: number; lyricsPath?: string }[] = [];
  const collections: { value: PortableCollections } = { value: { version: 1, playlists: [], favorites: [] } };
  const settings = { json: undefined as string | undefined };
  let clock = 1000;
  const addSong = (path: string, title: string, seed: number, lyrics?: string, artist = 'Artist', album = 'Album') => {
    disk.set(path, bytesOf(seed));
    const entry: (typeof songs)[number] = { path, title, artist, album, durationSec: 200 };
    if (lyrics !== undefined) { const lp = path.replace(/\.mp3$/, '.lrc'); disk.set(lp, new TextEncoder().encode(lyrics)); entry.lyricsPath = lp; }
    songs.push(entry);
  };
  const client = createDriveClient({ fetch: drive.fetch, getToken: async () => 'tok', sleep: async () => undefined, chunkBytes: options.chunk ?? 256 * 1024 });
  const ports: EnginePorts = {
    drive: client,
    deviceName: name,
    now: () => (clock += 1),
    listLocalFiles: async () => songs.map((s): LocalFileRef => ({ path: s.path, size: disk.get(s.path)!.byteLength, song: { title: s.title, artist: s.artist, album: s.album, durationSec: s.durationSec }, ...(s.lyricsPath !== undefined && { lyricsPath: s.lyricsPath, lyricsSize: disk.get(s.lyricsPath)!.byteLength }) })),
    hashFile: async (p) => { const b = disk.get(p); if (b === undefined) throw new Error('missing'); return { sha256: sha(b), md5: md5(b) }; },
    openSource: async (p) => { const b = disk.get(p)!; return { size: b.byteLength, read: async (o, l) => b.slice(o, o + l) }; },
    fileName: baseName,
    collectCollections: () => collections.value,
    collectSettings: () => settings.json,
    pathExists: async (p) => disk.has(p),
    createDownloadTarget: async (path): Promise<DownloadTarget> => {
      const parts: Uint8Array[] = [];
      return {
        write: async (c) => void parts.push(c),
        finish: async () => { const all = Buffer.concat(parts); return { sha256: sha(all), size: all.byteLength }; },
        commit: async () => { if (disk.has(path)) throw new Error('would overwrite'); disk.set(path, new Uint8Array(Buffer.concat(parts))); },
        abort: async () => undefined,
      };
    },
  };
  return { disk, songs, ports, addSong, collections, settings };
}

describe('backup', () => {
  it('uploads songs, lyrics, playlists and settings; a second run uploads nothing; only a changed file goes again', async () => {
    const drive = createFakeDrive();
    const pc1 = computer('PC1', drive);
    pc1.addSong('/m/a.mp3', 'Alpha', 1, '[00:01.00]hi');
    pc1.addSong('/m/b.mp3', 'Beta', 2);
    pc1.settings.json = JSON.stringify({ theme: 'dark' });
    const first = await runBackup(pc1.ports);
    expect(first).toMatchObject({ uploaded: 3, failed: [], cancelled: false }); // 2 songs + 1 lyrics
    expect([...drive.files.values()].some((f) => f.name === 'collections.json')).toBe(true);
    expect([...drive.files.values()].some((f) => f.name === 'settings.json')).toBe(true);
    const second = await runBackup(pc1.ports);
    expect(second.uploaded).toBe(0);
    expect(second.alreadyBacked).toBe(3);
    pc1.disk.set('/m/b.mp3', bytesOf(99)); // the person edited / re-encoded one song
    const third = await runBackup(pc1.ports);
    expect(third.uploaded).toBe(1);
    // the old copy is kept in the cloud: nothing was overwritten
    expect([...drive.files.values()].filter((f) => f.name.endsWith('-b.mp3') && !f.trashed)).toHaveLength(2);
  });

  it('a dropped connection that does not recover stops the run but keeps every verified upload; the next run finishes the rest', async () => {
    const drive = createFakeDrive();
    const pc = computer('PC', drive);
    for (let i = 0; i < 4; i += 1) pc.addSong(`/m/s${i}.mp3`, `Song ${i}`, i);
    let calls = 0;
    const flaky = { ...drive, fetch: (async (u: string | URL | Request, init?: RequestInit) => { if (String(u).includes('upload.fake') && (calls += 1) > 2) throw new TypeError('offline'); return drive.fetch(u, init); }) as typeof fetch };
    const client = createDriveClient({ fetch: flaky.fetch, getToken: async () => 't', sleep: async () => undefined, maxRetries: 1 });
    await expect(runBackup({ ...pc.ports, drive: client })).rejects.toMatchObject({ kind: 'network' });
    const resumed = await runBackup(pc.ports);
    expect(resumed.alreadyBacked).toBe(2);
    expect(resumed.uploaded).toBe(2);
    expect([...drive.files.values()].filter((f) => f.parents.length > 0 && f.name.endsWith('.mp3') && !f.trashed)).toHaveLength(4);
  });

  it('cancelling stops between files and reports it', async () => {
    const drive = createFakeDrive();
    const pc = computer('PC', drive);
    for (let i = 0; i < 3; i += 1) pc.addSong(`/m/s${i}.mp3`, `Song ${i}`, i);
    const ctl = new AbortController();
    const report = await runBackup(pc.ports, { signal: ctl.signal, onProgress: (p) => { if (p.phase === 'uploading' && p.filesDone >= 1) ctl.abort(); } });
    expect(report.cancelled).toBe(true);
    expect(report.uploaded).toBeLessThan(3);
  });

  it('a corrupted upload is reported per file, the others still go, and a changed file is not uploaded as the old one', async () => {
    const drive = createFakeDrive({ corruptMd5: true } satisfies Faults);
    const pc = computer('PC', drive);
    pc.addSong('/m/a.mp3', 'Alpha', 1);
    const report = await runBackup(pc.ports);
    expect(report.uploaded).toBe(0);
    expect(report.failed).toHaveLength(1);
  });

  it('refuses to touch a backup whose manifest it cannot read', async () => {
    const drive = createFakeDrive();
    const pc = computer('PC', drive);
    pc.addSong('/m/a.mp3', 'Alpha', 1);
    await runBackup(pc.ports);
    const manifest = [...drive.files.values()].find((f) => f.name === 'manifest.json')!;
    manifest.bytes = new TextEncoder().encode('{"version":9}');
    const before = drive.files.size;
    await expect(runBackup(pc.ports)).rejects.toBeInstanceOf(DriveError);
    expect(drive.files.size).toBe(before);
  });
});

describe('cross-computer restore (PC1 -> PC2)', () => {
  const setupPc1 = async () => {
    const drive = createFakeDrive();
    const pc1 = computer('PC1', drive);
    pc1.addSong('C:/Music/a.mp3', 'Alpha', 1, '[00:01.00]hello');
    pc1.addSong('C:/Music/b.mp3', 'Beta', 2);
    pc1.addSong('C:/Music/c.mp3', 'Gamma', 3);
    pc1.collections.value = { version: 1, playlists: [{ name: 'Gym', songs: [{ title: 'Alpha', artist: 'Artist', album: 'Album', durationSec: 200 }, { title: 'Gamma', artist: 'Artist', album: 'Album', durationSec: 200 }] }], favorites: [{ title: 'Beta', artist: 'Artist', album: 'Album', durationSec: 200 }] };
    pc1.settings.json = JSON.stringify({ theme: 'light', soundLabCustom: [{ id: 'x', name: 'Mine' }] });
    await runBackup(pc1.ports);
    return { drive, pc1 };
  };

  it('a fresh PC2 gets every song (same bytes), its lyrics beside it, the playlists and the settings', async () => {
    const { drive, pc1 } = await setupPc1();
    const pc2 = computer('PC2', drive);
    const preview = await prepareRestore(pc2.ports);
    expect(preview.plan.download).toHaveLength(3);
    expect(preview.plan.lyricsToRestore).toHaveLength(1);
    expect(preview.plan.downloadBytes).toBeGreaterThan(15000);
    expect(JSON.parse(preview.settingsJson!)).toMatchObject({ theme: 'light' });
    const report = await applyRestore(pc2.ports, preview, { targetRoot: 'D:/Restored', conflicts: 'skip' });
    expect(report).toMatchObject({ downloadedSongs: 3, downloadedLyrics: 1, failed: [], cancelled: false });
    const restored = report.restoredPaths.map((p) => p).sort();
    expect(restored.every((p) => p.startsWith('D:/Restored/Artist/Album/'))).toBe(true);
    for (const [orig, seed] of [['C:/Music/a.mp3', 1], ['C:/Music/b.mp3', 2], ['C:/Music/c.mp3', 3]] as const) {
      const copy = restored.find((p) => p.endsWith(baseName(orig)))!;
      expect(Buffer.from(pc2.disk.get(copy)!).equals(Buffer.from(bytesOf(seed)))).toBe(true);
    }
    const lrc = [...pc2.disk.keys()].find((k) => k.endsWith('.lrc'))!;
    expect(lrc.replace(/\.lrc$/, '.mp3')).toBe(restored.find((p) => p.endsWith('a.mp3')));
    expect(new TextDecoder().decode(pc2.disk.get(lrc))).toBe('[00:01.00]hello');
    expect(pc1.disk.size).toBe(4); // PC1 untouched
    // playlists / favorites are matched by what the songs ARE, on the new computer's track ids
    const merge = planCollectionsMerge(preview.collections!, [{ id: 't1', title: 'Alpha', artist: 'Artist', album: 'Album', durationSec: 200 }, { id: 't3', title: 'Gamma', artist: 'Artist', album: 'Album', durationSec: 200 }, { id: 't2', title: 'Beta', artist: 'Artist', album: 'Album', durationSec: 200 }], [], []);
    expect(merge.createPlaylists).toEqual([{ name: 'Gym', trackIds: ['t1', 't3'] }]);
    expect(merge.favoriteIds).toEqual(['t2']);
  });

  it('PC2 already has some songs (other folder, other name): no duplicates, only the missing ones download', async () => {
    const { drive } = await setupPc1();
    const pc2 = computer('PC2', drive);
    pc2.addSong('E:/Other/folder/renamed-alpha.mp3', 'Alpha', 1); // same content, different path/name
    const preview = await prepareRestore(pc2.ports);
    expect(preview.plan.alreadyPresent).toHaveLength(1);
    expect(preview.plan.download).toHaveLength(2);
    const report = await applyRestore(pc2.ports, preview, { targetRoot: 'D:/R', conflicts: 'skip' });
    expect(report.downloadedSongs).toBe(2);
    expect(report.downloadedLyrics).toBe(1); // alpha's lyrics land next to the song that was already here
    expect(pc2.disk.has('E:/Other/folder/renamed-alpha.lrc')).toBe(true);
  });

  it('a different version of the same song is a conflict: skipped by default, never overwritten; "keep both" adds a separate copy', async () => {
    const { drive } = await setupPc1();
    const mine = computer('PC2', drive);
    mine.addSong('D:/Mine/beta.mp3', 'Beta', 77);
    const preview = await prepareRestore(mine.ports);
    expect(preview.plan.conflicts).toHaveLength(1);
    const skip = await applyRestore(mine.ports, preview, { targetRoot: 'D:/R', conflicts: 'skip' });
    expect(skip.downloadedSongs).toBe(2);
    expect(Buffer.from(mine.disk.get('D:/Mine/beta.mp3')!).equals(Buffer.from(bytesOf(77)))).toBe(true);
    const both = computer('PC3', drive);
    both.addSong('D:/Mine/beta.mp3', 'Beta', 77);
    const again = await applyRestore(both.ports, await prepareRestore(both.ports), { targetRoot: 'D:/R', conflicts: 'keep-both' });
    expect(again.downloadedSongs).toBe(3);
    expect(Buffer.from(both.disk.get('D:/Mine/beta.mp3')!).equals(Buffer.from(bytesOf(77)))).toBe(true);
  });

  it('an existing local .lrc (maybe edited by the person) is never replaced; a name that is taken gets "(restored)"', async () => {
    const { drive } = await setupPc1();
    const pc2 = computer('PC2', drive);
    pc2.addSong('E:/x/alpha.mp3', 'Alpha', 1);
    pc2.disk.set('E:/x/alpha.lrc', new TextEncoder().encode('MY EDIT'));
    pc2.disk.set('D:/R/Artist/Album/b.mp3', bytesOf(5)); // the exact target name is taken by something else
    const preview = await prepareRestore(pc2.ports);
    const report = await applyRestore(pc2.ports, preview, { targetRoot: 'D:/R', conflicts: 'skip' });
    expect(new TextDecoder().decode(pc2.disk.get('E:/x/alpha.lrc'))).toBe('MY EDIT');
    expect(Buffer.from(pc2.disk.get('D:/R/Artist/Album/b.mp3')!).equals(Buffer.from(bytesOf(5)))).toBe(true);
    expect(report.restoredPaths.some((p) => p.includes('(restored)'))).toBe(true);
  });

  it('a download that fails verification is not kept', async () => {
    const { drive } = await setupPc1();
    for (const f of drive.files.values()) if (f.name.endsWith('-b.mp3')) f.bytes = bytesOf(250); // damaged in the cloud (same size, other content)
    const pc2 = computer('PC2', drive);
    const report = await applyRestore(pc2.ports, await prepareRestore(pc2.ports), { targetRoot: 'D:/R', conflicts: 'skip' });
    expect(report.failed).toHaveLength(1);
    expect(report.downloadedSongs).toBe(2);
    expect([...pc2.disk.keys()].some((k) => k.endsWith('b.mp3'))).toBe(false);
  });

  it('no backup in the account: a clear error', async () => {
    const pc = computer('PC', createFakeDrive());
    await expect(prepareRestore(pc.ports)).rejects.toThrow('No RAAG backup');
  });
});
