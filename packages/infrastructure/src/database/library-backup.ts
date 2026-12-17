import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { MIGRATIONS } from './migrations.js';

/**
 * Library backups (v0.28.0). A backup is a consistent SQLite snapshot of the library database: the library index, favourites,
 * recently played, playlists, attached lyrics and covers, edited song names and the saved queue. It never contains the music
 * files themselves, and nothing here touches them.
 *
 * Restoring is two steps so the live database is never swapped while it is open: `stageRestore` validates the chosen file and
 * copies it next to the database, and `applyPendingRestore` (run at the next start, BEFORE the database is opened) moves the
 * current database aside (it is kept, never deleted) and puts the staged one in its place.
 */
export const PENDING_RESTORE_FILE = 'restore-pending.sqlite';
const SQLITE_HEADER = 'SQLite format 3\u0000';
const LATEST_SCHEMA = Math.max(...MIGRATIONS.map((migration) => migration.version));

export interface BackupSummary {
  readonly tracks: number;
  readonly playlists: number;
  readonly favorites: number;
  readonly schemaVersion: number;
}

export type InspectResult = { readonly ok: true; readonly summary: BackupSummary } | { readonly ok: false; readonly reason: string };

function count(db: Database.Database, table: string): number {
  try {
    return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  } catch {
    return 0; // a table an older schema does not have yet
  }
}

/** Reads a candidate backup without changing it: is it one of our databases, intact, and not from a newer app? */
export function inspectBackup(file: string): InspectResult {
  let header: Buffer;
  try {
    const handle = fs.openSync(file, 'r');
    try {
      header = Buffer.alloc(16);
      fs.readSync(handle, header, 0, 16, 0);
    } finally {
      fs.closeSync(handle);
    }
  } catch {
    return { ok: false, reason: 'That file could not be read.' };
  }
  if (header.toString('latin1') !== SQLITE_HEADER) return { ok: false, reason: 'That is not a RAAG Player backup.' };
  let db: Database.Database | undefined;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name));
    if (!tables.has('schema_migrations') || !tables.has('tracks') || !tables.has('playlists')) return { ok: false, reason: 'That is not a RAAG Player backup.' };
    const schemaVersion = (db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null }).v ?? 0;
    if (schemaVersion > LATEST_SCHEMA) return { ok: false, reason: 'That backup was made by a newer version of RAAG Player. Update the app first.' };
    const check = db.pragma('quick_check', { simple: true });
    if (check !== 'ok') return { ok: false, reason: 'That backup file is damaged.' };
    return { ok: true, summary: { tracks: count(db, 'tracks'), playlists: count(db, 'playlists'), favorites: count(db, 'favorites'), schemaVersion } };
  } catch {
    return { ok: false, reason: 'That file could not be opened as a backup.' };
  } finally {
    db?.close();
  }
}

/** Writes a consistent snapshot of the open database to `destination` (written to a temporary name first, then renamed into place). */
export async function writeBackup(connection: Database.Database, destination: string): Promise<BackupSummary> {
  const temporary = `${destination}.part`;
  try {
    await connection.backup(temporary);
    const inspected = inspectBackup(temporary);
    if (!inspected.ok) throw new Error(`The backup did not verify: ${inspected.reason}`);
    fs.renameSync(temporary, destination);
    return inspected.summary;
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

/** Checks the chosen file and copies it beside the live database for the next start. Returns what is inside it. */
export function stageRestore(libraryDirectory: string, source: string): InspectResult {
  const inspected = inspectBackup(source);
  if (!inspected.ok) return inspected;
  const pending = path.join(libraryDirectory, PENDING_RESTORE_FILE);
  const temporary = `${pending}.part`;
  try {
    fs.mkdirSync(libraryDirectory, { recursive: true });
    fs.copyFileSync(source, temporary);
    fs.renameSync(temporary, pending);
  } catch {
    fs.rmSync(temporary, { force: true });
    return { ok: false, reason: 'The backup could not be copied into place.' };
  }
  return inspected;
}

export type RestoreOutcome = 'none' | 'restored' | 'rejected';

/**
 * Run at start-up before the database is opened. If a staged backup is waiting and still verifies, the current database
 * (and its -wal / -shm) is renamed `<name>.before-restore-<stamp>` and the backup takes its place. Anything going wrong leaves
 * the current database exactly as it was. The staged file is removed either way so it is applied at most once.
 */
export function applyPendingRestore(libraryDirectory: string, databasePath: string, now: () => number = Date.now, log: (message: string, error?: unknown) => void = () => undefined): RestoreOutcome {
  const pending = path.join(libraryDirectory, PENDING_RESTORE_FILE);
  if (!fs.existsSync(pending)) return 'none';
  try {
    const inspected = inspectBackup(pending);
    if (!inspected.ok) {
      log(`[raag] staged restore rejected: ${inspected.reason}`);
      fs.rmSync(pending, { force: true });
      return 'rejected';
    }
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
    const moved: string[] = [];
    try {
      for (const suffix of ['', '-wal', '-shm']) {
        const from = `${databasePath}${suffix}`;
        if (!fs.existsSync(from)) continue;
        const to = `${databasePath}.before-restore-${stamp}${suffix}`;
        fs.renameSync(from, to);
        moved.push(suffix);
      }
      fs.renameSync(pending, databasePath);
    } catch (error) {
      // Put everything back the way it was.
      for (const suffix of moved) {
        try {
          fs.renameSync(`${databasePath}.before-restore-${stamp}${suffix}`, `${databasePath}${suffix}`);
        } catch {
          /* best effort */
        }
      }
      throw error;
    }
    return 'restored';
  } catch (error) {
    log('[raag] could not apply the staged restore; the library is unchanged:', error);
    fs.rmSync(pending, { force: true });
    return 'rejected';
  }
}
