import { DriveError, type BackupReport, type EnginePorts, type RestorePreview } from '@raag/infrastructure';
import { describe, expect, it, vi } from 'vitest';
import { AUTO_INTERVAL_MS, createCloudService, describeError, type CloudServiceDependencies } from './cloud-service.js';
import type { GoogleAuth } from './google-auth.js';

const report = (o: Partial<BackupReport> = {}): BackupReport => ({ uploaded: 3, alreadyBacked: 0, failed: [], bytesUploaded: 10, cancelled: false, ...o });
const emptyPlan = { download: [], alreadyPresent: [], duplicates: 0, conflicts: [], lyricsToRestore: [], lyricsConflicts: [] };

function setup(o: { connected?: boolean; backup?: CloudServiceDependencies['engine'] extends infer E ? E : never; saved?: string } = {}) {
  let connected = o.connected ?? true;
  let clock = 1_000_000;
  let stored: string | undefined = o.saved;
  const created: string[] = [];
  const added: string[] = [];
  const favs: string[] = [];
  const auth: GoogleAuth = {
    isConnected: async () => connected,
    connect: async () => { connected = true; return { ok: true }; },
    cancelConnect: () => undefined,
    getAccessToken: async () => 't',
    disconnect: async () => { connected = false; },
  };
  const deps: CloudServiceDependencies = {
    auth, available: true, secureStorage: () => true,
    drive: { quota: async () => ({ usedBytes: 5, limitBytes: 100, email: 'me@x.com' }) } as never,
    enginePorts: () => ({}) as EnginePorts,
    engine: (o.backup ?? { runBackup: async () => report(), prepareRestore: async () => ({ plan: emptyPlan, manifest: {}, collections: undefined, settingsJson: undefined, localPaths: new Map() }) as unknown as RestorePreview, applyRestore: async () => ({ downloadedSongs: 0, downloadedLyrics: 0, failed: [], restoredPaths: [], cancelled: false }) }) as never,
    library: {
      tracks: () => [{ id: 't1', title: 'Song', artist: 'A', album: 'B', durationSec: 100 }],
      playlists: () => [], favoriteIds: () => [],
      createPlaylist: (n) => { created.push(n); }, addToPlaylist: (id) => { added.push(id); }, setFavorite: (id) => { favs.push(id); },
      includeFolder: async () => undefined,
    },
    pickFolder: async () => 'D:\\Music',
    store: { read: () => stored, write: (t) => { stored = t; } },
    now: () => clock, log: vi.fn(),
  };
  return { svc: createCloudService(deps), deps, created, favs, tick: (ms: number) => { clock += ms; }, stored: () => stored, setConnected: (v: boolean) => { connected = v; } };
}

describe('cloud service', () => {
  it('backup: runs once, records the summary, quota and account', async () => {
    const { svc, stored } = setup();
    expect((await svc.backupNow()).running).toBe('backup');
    expect((await svc.backupNow()).running).toBe('backup'); // a second press does not start a second job
    await svc.idle();
    const s = await svc.status();
    expect(s).toMatchObject({ running: undefined, lastSummary: '3 files uploaded.', account: 'me@x.com', storage: { usedBytes: 5, limitBytes: 100 }, error: undefined });
    expect(s.lastBackupAt).toBeDefined();
    expect(JSON.parse(stored() as string).lastSummary).toBe('3 files uploaded.');
  });
  it('backup needs a connection', async () => {
    const { svc } = setup({ connected: false });
    expect((await svc.backupNow()).error).toMatch(/Connect/);
  });
  it('a failed backup shows a plain sentence and keeps the app usable', async () => {
    const { svc } = setup({ backup: { runBackup: async () => { throw new DriveError('x', 'quota'); }, prepareRestore: vi.fn(), applyRestore: vi.fn() } as never });
    await svc.backupNow();
    await svc.idle();
    expect((await svc.status()).error).toMatch(/Drive is full/);
    expect((await svc.status()).running).toBeUndefined();
  });
  it('cancel stops the running backup', async () => {
    const { svc } = setup({ backup: { runBackup: (_p: unknown, opts: { signal: AbortSignal }) => new Promise((res) => opts.signal.addEventListener('abort', () => res(report({ cancelled: true, uploaded: 1 })))), prepareRestore: vi.fn(), applyRestore: vi.fn() } as never });
    await svc.backupNow();
    await svc.cancel();
    await svc.idle();
    expect((await svc.status()).lastSummary).toMatch(/stopped/);
  });
  it('auto backup: only when on, connected, not paused, and not more often than every 6 hours', async () => {
    const run = vi.fn(async () => report());
    const { svc, tick } = setup({ backup: { runBackup: run, prepareRestore: vi.fn(), applyRestore: vi.fn() } as never });
    await svc.runIfDue();
    expect(run).not.toHaveBeenCalled();
    await svc.setAuto(true); // starts one right away
    await svc.idle();
    expect(run).toHaveBeenCalledTimes(1);
    await svc.runIfDue();
    expect(run).toHaveBeenCalledTimes(1);
    tick(AUTO_INTERVAL_MS + 1);
    await svc.setPaused(true);
    await svc.runIfDue();
    expect(run).toHaveBeenCalledTimes(1);
    await svc.setPaused(false);
    await svc.runIfDue();
    await svc.idle();
    expect(run).toHaveBeenCalledTimes(2);
  });
  it('disconnect forgets the account and switches auto off', async () => {
    const { svc } = setup();
    await svc.setAuto(true);
    await svc.idle();
    const s = await svc.disconnect();
    expect(s).toMatchObject({ connected: false, auto: false, account: undefined });
  });
  it('pushSettings keeps valid JSON only', async () => {
    const { svc, stored } = setup();
    svc.pushSettings('{not json');
    expect(stored()).toBeUndefined();
    svc.pushSettings('{"a":1}');
    expect(JSON.parse(stored() as string).settingsJson).toBe('{"a":1}');
  });
  it('restore: preview, then apply merges playlists and favorites without asking for a folder when nothing downloads', async () => {
    const collections = { version: 1, playlists: [{ name: 'Road', songs: [{ title: 'Song', artist: 'A', album: 'B', durationSec: 100 }] }], favorites: [{ title: 'Song', artist: 'A', album: 'B', durationSec: 100 }] };
    const pick = vi.fn(async () => 'D:\\Music');
    const { svc, deps, created, favs } = setup({ backup: { runBackup: vi.fn(), applyRestore: vi.fn(), prepareRestore: async () => ({ plan: emptyPlan, manifest: {}, collections, settingsJson: '{"theme":"x"}', localPaths: new Map() }) } as never });
    (deps as { pickFolder: unknown }).pickFolder = pick;
    expect(await svc.restoreApply({ conflicts: 'skip', settings: true })).toMatchObject({ outcome: 'failed' }); // no preview yet
    const p = await svc.restorePreview();
    expect(p).toMatchObject({ outcome: 'preview', preview: { playlists: 1, favorites: 1, hasSettings: true } });
    const done = await svc.restoreApply({ conflicts: 'skip', settings: true });
    expect(done).toMatchObject({ outcome: 'done', settingsJson: '{"theme":"x"}' });
    expect(created).toEqual(['Road']);
    expect(favs).toEqual(['t1']);
    expect(pick).not.toHaveBeenCalled();
  });
  it('restore: cancelling the folder dialog downloads nothing', async () => {
    const apply = vi.fn();
    const item = { id: 'a', kind: 'audio', hash: 'h', size: 1, fileName: 'a.mp3' };
    const { svc, deps } = setup({ backup: { runBackup: vi.fn(), applyRestore: apply, prepareRestore: async () => ({ plan: { ...emptyPlan, download: [item] }, manifest: {}, collections: undefined, settingsJson: undefined, localPaths: new Map() }) } as never });
    (deps as { pickFolder: unknown }).pickFolder = async () => undefined;
    await svc.restorePreview();
    expect(await svc.restoreApply({ conflicts: 'skip', settings: false })).toEqual({ outcome: 'cancelled' });
    expect(apply).not.toHaveBeenCalled();
  });
  it('error wording', () => {
    expect(describeError(new DriveError('x', 'auth'))).toMatch(/sign in again/);
    expect(describeError(new DriveError('x', 'network'))).toMatch(/internet/);
    expect(describeError(new Error('boom'))).toBe('boom');
  });
});
