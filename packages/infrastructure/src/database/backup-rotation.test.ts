import { describe, expect, it } from 'vitest';
import { autoBackupDue, autoBackupFileName, backupsToPrune, isAutoBackupFileName, AUTO_BACKUP_INTERVAL_MS } from './backup-rotation.js';

describe('automatic backup names and rotation', () => {
  it('names a backup by local date and time and recognises only its own names', () => {
    const name = autoBackupFileName(new Date(2026, 11, 24, 9, 5));
    expect(name).toBe('RAAG-library-2026-12-24-0905.raagbackup');
    expect(isAutoBackupFileName(name)).toBe(true);
    for (const other of ['holiday.raagbackup', 'RAAG-library-2026-12-24.raagbackup', 'RAAG-library-2026-12-24-0905.raagbackup.tmp', '../RAAG-library-2026-12-24-0905.raagbackup', 'notes.txt']) expect(isAutoBackupFileName(other)).toBe(false);
  });

  it('keeps the newest N of its own files and never lists anything else', () => {
    const names = ['RAAG-library-2026-12-01-0900.raagbackup', 'RAAG-library-2026-12-03-0900.raagbackup', 'RAAG-library-2026-12-02-0900.raagbackup', 'my-own.raagbackup', 'photo.jpg', 'RAAG-library-2026-12-04-0900.raagbackup'];
    expect(backupsToPrune(names, 2)).toEqual(['RAAG-library-2026-12-01-0900.raagbackup', 'RAAG-library-2026-12-02-0900.raagbackup']);
    expect(backupsToPrune(names, 10)).toEqual([]);
    expect(backupsToPrune(names, 0)).toEqual(backupsToPrune(names, 1)); // at least one is always kept
  });

  it('is due when there is none, when it is old enough, or when the clock moved back', () => {
    expect(autoBackupDue(undefined, 1000)).toBe(true);
    expect(autoBackupDue(1000, 1000 + AUTO_BACKUP_INTERVAL_MS - 1)).toBe(false);
    expect(autoBackupDue(1000, 1000 + AUTO_BACKUP_INTERVAL_MS)).toBe(true);
    expect(autoBackupDue(5000, 1000)).toBe(true);
  });
});
