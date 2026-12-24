/**
 * Automatic backups: which file name to write and which older ones to remove. Pure and tested without a disk.
 * Only files that match RAAG's own naming pattern are ever considered, so nothing else in the chosen folder can be deleted.
 */

export const AUTO_BACKUP_PREFIX = 'RAAG-library-';
export const AUTO_BACKUP_EXTENSION = '.raagbackup';
/** How many automatic backups are kept (the newest). */
export const AUTO_BACKUP_KEEP = 7;
/** A new automatic backup is made when the last one is older than this. */
export const AUTO_BACKUP_INTERVAL_MS = 20 * 60 * 60 * 1000;

const NAME = /^RAAG-library-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})\.raagbackup$/;

const two = (value: number): string => String(value).padStart(2, '0');

/** `RAAG-library-2026-12-24-1430.raagbackup` for the given local time. */
export function autoBackupFileName(when: Date): string {
  return `${AUTO_BACKUP_PREFIX}${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}-${two(when.getHours())}${two(when.getMinutes())}${AUTO_BACKUP_EXTENSION}`;
}

export function isAutoBackupFileName(name: string): boolean {
  return NAME.test(name);
}

/** The names (from `existing`) to delete so that only the newest `keep` automatic backups remain. Other files are never listed. */
export function backupsToPrune(existing: readonly string[], keep: number = AUTO_BACKUP_KEEP): string[] {
  const ours = existing.filter((name) => NAME.test(name)).sort(); // the name is date-ordered, so oldest first
  return ours.slice(0, Math.max(0, ours.length - Math.max(1, keep)));
}

/** Whether an automatic backup is due: never made one, or the last was long enough ago (or the clock went backwards). */
export function autoBackupDue(lastMs: number | undefined, nowMs: number): boolean {
  if (lastMs === undefined || !Number.isFinite(lastMs)) return true;
  return nowMs < lastMs || nowMs - lastMs >= AUTO_BACKUP_INTERVAL_MS;
}
