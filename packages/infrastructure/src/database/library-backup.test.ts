import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { openDatabase } from './open-database.js';
import { applyPendingRestore, inspectBackup, PENDING_RESTORE_FILE, stageRestore, writeBackup } from './library-backup.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raag-backup-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function makeLibrary(name: string, playlists: string[]): string {
  const file = path.join(dir, name);
  const db = openDatabase({ filePath: file });
  const now = Date.now();
  for (const [index, title] of playlists.entries()) db.connection.prepare('INSERT INTO playlists (id, name, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?)').run(`p${index}`, title, now, now);
  db.close();
  return file;
}
const names = (file: string): string[] => {
  const db = new Database(file, { readonly: true });
  try { return (db.prepare('SELECT name FROM playlists ORDER BY name').all() as { name: string }[]).map((row) => row.name); } finally { db.close(); }
};

describe('library backups', () => {
  it('writes a verified snapshot of an open database, and reports what is in it', async () => {
    const live = path.join(dir, 'raag.db');
    const db = openDatabase({ filePath: live });
    db.connection.prepare('INSERT INTO playlists (id, name, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?)').run('a', 'Road trip', 1, 1);
    const target = path.join(dir, 'backup.raagbackup');
    const summary = await writeBackup(db.connection, target);
    db.close();
    expect(summary.playlists).toBe(1);
    expect(fs.existsSync(`${target}.part`)).toBe(false);
    expect(names(target)).toEqual(['Road trip']);
  });
  it('refuses a file that is not one of our databases, a damaged one, and an unreadable one', () => {
    const text = path.join(dir, 'notes.txt');
    fs.writeFileSync(text, 'hello');
    expect(inspectBackup(text)).toMatchObject({ ok: false });
    const other = path.join(dir, 'other.db');
    const o = new Database(other); o.exec('CREATE TABLE x (a)'); o.close();
    expect(inspectBackup(other)).toMatchObject({ ok: false, reason: 'That is not a RAAG Player backup.' });
    expect(inspectBackup(path.join(dir, 'missing'))).toMatchObject({ ok: false });
  });
  it('refuses a backup from a newer version of the app', () => {
    const file = makeLibrary('future.db', []);
    const db = new Database(file);
    db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(9999, 'future', 'now');
    db.close();
    expect(inspectBackup(file)).toMatchObject({ ok: false });
  });
  it('restore is staged first and applied at the next start: the old database is kept aside, never deleted', () => {
    const library = path.join(dir, 'library');
    fs.mkdirSync(library);
    const current = path.join(library, 'raag.db');
    fs.copyFileSync(makeLibrary('current.db', ['Now']), current);
    const backup = makeLibrary('old-backup.db', ['Then', 'Before']);
    expect(stageRestore(library, backup)).toMatchObject({ ok: true });
    expect(fs.existsSync(path.join(library, PENDING_RESTORE_FILE))).toBe(true);
    expect(names(current)).toEqual(['Now']); // nothing changes until the next start
    expect(applyPendingRestore(library, current, () => 1_700_000_000_000)).toBe('restored');
    expect(names(current)).toEqual(['Before', 'Then']);
    const kept = fs.readdirSync(library).filter((file) => file.includes('before-restore') && !file.endsWith('-wal') && !file.endsWith('-shm'));
    expect(kept).toHaveLength(1);
    expect(names(path.join(library, kept[0] as string))).toEqual(['Now']);
    expect(fs.existsSync(path.join(library, PENDING_RESTORE_FILE))).toBe(false);
    expect(applyPendingRestore(library, current)).toBe('none'); // applied at most once
  });
  it('a staged file that no longer verifies is dropped and the library is left alone', () => {
    const library = path.join(dir, 'library');
    fs.mkdirSync(library);
    const current = path.join(library, 'raag.db');
    fs.copyFileSync(makeLibrary('current.db', ['Now']), current);
    fs.writeFileSync(path.join(library, PENDING_RESTORE_FILE), 'garbage');
    expect(applyPendingRestore(library, current)).toBe('rejected');
    expect(names(current)).toEqual(['Now']);
    expect(fs.existsSync(path.join(library, PENDING_RESTORE_FILE))).toBe(false);
  });
  it('staging refuses a bad file without leaving anything behind', () => {
    const library = path.join(dir, 'library');
    const text = path.join(dir, 'x.txt');
    fs.writeFileSync(text, 'no');
    expect(stageRestore(library, text)).toMatchObject({ ok: false });
    expect(fs.existsSync(path.join(library, PENDING_RESTORE_FILE))).toBe(false);
  });
});
