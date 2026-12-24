import { describe, expect, it, vi } from 'vitest';
import { createAutoBackup, sanitizeSettings, type AutoBackupPorts } from './auto-backup.js';

const SUMMARY = { tracks: 3, playlists: 1, favorites: 2, schemaVersion: 9 };

function setup(files: Record<string, string> = {}, folderOnDisk: string[] | undefined = [], failWith?: string) {
  const disk = new Map<string, string>(Object.entries(files));
  let listing: string[] | undefined = folderOnDisk;
  let clock = Date.UTC(2026, 11, 24, 12, 0);
  const written: string[] = [];
  const ports: AutoBackupPorts = {
    settingsFile: '/data/backup-settings.json',
    readText: (file) => disk.get(file),
    writeText: (file, text) => void disk.set(file, text),
    listFolder: () => { if (listing === undefined) throw new Error('gone'); return [...listing]; },
    rename: (from, to) => { written.push(`rename ${from} -> ${to}`); listing = [...(listing ?? []), to.split('/').pop() ?? '']; },
    remove: (file) => { written.push(`remove ${file}`); listing = (listing ?? []).filter((n) => !file.endsWith(n)); },
    backupTo: vi.fn(async (destination: string) => { if (failWith !== undefined) throw new Error(failWith); written.push(`write ${destination}`); return SUMMARY; }),
    now: () => clock,
    log: vi.fn(),
  };
  return { ports, disk, written, advance: (ms: number) => { clock += ms; }, setListing: (names: string[] | undefined) => { listing = names; } };
}

describe('backups to a chosen folder', () => {
  it('has nothing to do until a folder is chosen', async () => {
    const { ports } = setup();
    const backup = createAutoBackup(ports);
    expect(await backup.runNow()).toBeUndefined();
    expect(backup.setAuto(true).auto).toBe(false);
  });

  it('writes under a temporary name, then renames it, and keeps only the newest seven of its own', async () => {
    const old = Array.from({ length: 8 }, (_, i) => `RAAG-library-2026-12-0${i + 1}-0900.raagbackup`);
    const { ports, written } = setup({}, [...old, 'my-own.raagbackup']);
    const backup = createAutoBackup(ports);
    backup.chooseFolder('/cloud/backups');
    const result = await backup.runNow();
    expect(result?.fileName).toMatch(/^RAAG-library-2026-12-24-\d{4}\.raagbackup$/);
    expect(written[0]).toMatch(/write \/cloud\/backups\/RAAG-library-.*\.partial$/);
    expect(written[1]).toMatch(/rename .*\.partial -> \/cloud\/backups\/RAAG-library-/);
    const removed = written.filter((w) => w.startsWith('remove')).map((w) => w.split('/').pop());
    expect(removed).toEqual(['RAAG-library-2026-12-01-0900.raagbackup', 'RAAG-library-2026-12-02-0900.raagbackup']);
    expect(removed).not.toContain('my-own.raagbackup');
  });

  it('runs automatically only when switched on and due, and remembers the time', async () => {
    const { ports, advance } = setup();
    const backup = createAutoBackup(ports);
    backup.chooseFolder('/cloud/backups');
    await backup.runIfDue();
    expect(ports.backupTo).not.toHaveBeenCalled(); // auto is off
    backup.setAuto(true);
    await backup.runIfDue();
    expect(ports.backupTo).toHaveBeenCalledTimes(1);
    advance(60 * 60 * 1000);
    await backup.runIfDue();
    expect(ports.backupTo).toHaveBeenCalledTimes(1); // not due yet
    advance(24 * 60 * 60 * 1000);
    await backup.runIfDue();
    expect(ports.backupTo).toHaveBeenCalledTimes(2);
  });

  it('says so in plain words when the folder is not there, keeps the error, and never throws from the automatic run', async () => {
    const { ports, setListing } = setup({}, undefined);
    const backup = createAutoBackup(ports);
    backup.chooseFolder('/E:/missing');
    setListing(undefined);
    await expect(backup.runNow()).rejects.toThrow(/not available/);
    expect(backup.status().lastError).toMatch(/not available/);
    backup.setAuto(true);
    await expect(backup.runIfDue()).resolves.toBeUndefined();
  });

  it('cleans up the partial file when writing fails, and survives a damaged settings file', async () => {
    const { ports, written } = setup({ '/data/backup-settings.json': '{not json' }, [], 'disk full');
    const backup = createAutoBackup(ports);
    expect(backup.status().folder).toBeUndefined();
    backup.chooseFolder('/cloud/backups');
    await expect(backup.runNow()).rejects.toThrow('disk full');
    expect(written.some((w) => w.startsWith('remove') && w.endsWith('.partial'))).toBe(true);
  });

  it('only accepts absolute folders from disk', () => {
    expect(sanitizeSettings({ folder: 'relative/dir', auto: true }).folder).toBeUndefined();
    expect(sanitizeSettings({ folder: '/ok', auto: true }).auto).toBe(true);
    expect(sanitizeSettings(42)).toEqual({ folder: undefined, auto: false, lastBackupAt: undefined, lastError: undefined });
  });
});
