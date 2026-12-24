import { describe, expect, it, vi } from 'vitest';
import { registerSupportIpc, type SupportIpcDependencies } from './register-support-ipc.js';

const summary = { tracks: 10, playlists: 2, favorites: 3, schemaVersion: 9 };

function setup(overrides: Partial<SupportIpcDependencies> = {}) {
  const handlers = new Map<string, (event: unknown, raw: unknown) => Promise<unknown>>();
  const calls: string[] = [];
  const dependencies: SupportIpcDependencies = {
    registrar: { handle: (channel, listener) => { handlers.set(channel, async (event, raw) => listener(event, raw) as never); } },
    isTrustedSender: (event) => event === 'ok',
    backupTo: async (file) => { calls.push(`backup:${file}`); return summary; },
    pickBackupSavePath: async () => 'C:\\x\\mine.raagbackup',
    pickBackupOpenPath: async () => 'C:\\x\\mine.raagbackup',
    stageRestore: () => ({ ok: true, summary }),
    confirmRestore: async () => true,
    discardStaged: () => { calls.push('discard'); },
    relaunch: () => { calls.push('relaunch'); },
    pickBackupFolder: async () => 'D:\\Drive\\Backups',
    folderBackup: {
      status: () => ({ folder: 'D:\\Drive\\Backups', auto: false, lastBackupAt: undefined, lastError: undefined }),
      chooseFolder: (folder) => { calls.push(`folder:${folder}`); return { folder, auto: false, lastBackupAt: undefined, lastError: undefined }; },
      setAuto: (auto) => { calls.push(`auto:${String(auto)}`); return { folder: 'D:\\Drive\\Backups', auto, lastBackupAt: undefined, lastError: undefined }; },
      runNow: async () => ({ fileName: 'RAAG-library-2026-12-24-1200.raagbackup', summary }),
    },
    report: () => ({ text: 'report', logFolder: 'C:\\logs' }),
    openFolder: async () => true,
    fileName: (file) => file.split('\\').pop() ?? file,
    log: vi.fn(),
    ...overrides,
  };
  registerSupportIpc(dependencies);
  const call = (channel: string, event: unknown = 'ok', raw: unknown = undefined) => handlers.get(channel)!(event, raw) as Promise<{ ok: boolean; value?: Record<string, unknown>; error?: unknown }>;
  return { call, calls };
}

describe('support IPC', () => {
  it('refuses every call that does not come from the app window', async () => {
    const { call } = setup();
    for (const channel of ['backup:export', 'backup:import', 'backup:folderStatus', 'backup:chooseFolder', 'backup:runNow', 'support:report', 'support:openLogFolder']) expect((await call(channel, 'other')).ok).toBe(false);
  });
  it('exports to the file the listener picked, and cancelling does nothing', async () => {
    const { call, calls } = setup();
    expect((await call('backup:export')).value).toMatchObject({ outcome: 'saved', fileName: 'mine.raagbackup', summary: { tracks: 10, playlists: 2, favorites: 3 } });
    expect(calls).toEqual(['backup:C:\\x\\mine.raagbackup']);
    const none = setup({ pickBackupSavePath: async () => undefined });
    expect((await none.call('backup:export')).value).toEqual({ outcome: 'cancelled' });
    expect(none.calls).toEqual([]);
  });
  it('restore: stages, asks, then restarts; a "no" removes the staged file and does not restart', async () => {
    const yes = setup();
    expect((await yes.call('backup:import')).value).toMatchObject({ outcome: 'restarting' });
    expect(yes.calls).toEqual(['relaunch']);
    const no = setup({ confirmRestore: async () => false });
    expect((await no.call('backup:import')).value).toEqual({ outcome: 'cancelled' });
    expect(no.calls).toEqual(['discard']);
  });
  it('restore: a file that is not a backup is rejected with the reason and nothing restarts', async () => {
    const bad = setup({ stageRestore: () => ({ ok: false, reason: 'That is not a RAAG Player backup.' }) });
    expect((await bad.call('backup:import')).value).toEqual({ outcome: 'rejected', reason: 'That is not a RAAG Player backup.' });
    expect(bad.calls).toEqual([]);
  });
  it('rejects a request that carries anything', async () => {
    const { call } = setup();
    expect((await call('backup:export', 'ok', { path: 'C:\\evil' })).ok).toBe(false);
  });
  it('gives the report and opens the log folder', async () => {
    const { call } = setup();
    expect((await call('support:report')).value).toEqual({ text: 'report', logFolder: 'C:\\logs' });
    expect((await call('support:openLogFolder')).value).toEqual({ opened: true });
  });

  it('backup folder: only the system dialog supplies the path; auto-backup takes a strict boolean; strangers are refused', async () => {
    const { call, calls } = setup();
    expect((await call('backup:chooseFolder')).value).toMatchObject({ folder: 'D:\\Drive\\Backups' });
    expect(calls).toContain('folder:D:\\Drive\\Backups');
    expect((await call('backup:chooseFolder', 'ok', { folder: 'C:\\Windows' })).ok).toBe(false);
    expect((await call('backup:setAuto', 'ok', { auto: true })).value).toMatchObject({ auto: true });
    for (const bad of [undefined, null, 'yes', { auto: 'true' }, { auto: true, extra: 1 }, { auto: 1 }]) expect((await call('backup:setAuto', 'ok', bad)).ok).toBe(false);
    expect((await call('backup:setAuto', 'stranger', { auto: true })).ok).toBe(false);
    expect((await call('backup:runNow')).value).toMatchObject({ outcome: 'saved', fileName: 'RAAG-library-2026-12-24-1200.raagbackup' });
    expect((await call('backup:folderStatus', 'stranger')).ok).toBe(false);
  });
});
