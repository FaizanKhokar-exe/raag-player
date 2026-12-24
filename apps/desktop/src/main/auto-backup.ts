import path from 'node:path';
import { AUTO_BACKUP_KEEP, autoBackupDue, autoBackupFileName, backupsToPrune, type BackupSummary } from '@raag/infrastructure';

/**
 * Backups to a folder the listener chose (v0.30.0): "Back up now" and an optional automatic one when the app starts and the last
 * one is old enough. If that folder is one a cloud app keeps in sync (Google Drive for desktop, OneDrive, Dropbox), the backup
 * reaches the cloud too, while RAAG Player itself never connects to anything and holds no account or token.
 *
 * Only files named exactly like RAAG's own automatic backups are ever removed, and only the oldest beyond the newest seven.
 */

export interface AutoBackupSettings {
  /** An absolute path chosen in the system folder dialog. */
  readonly folder: string | undefined;
  readonly auto: boolean;
  readonly lastBackupAt: number | undefined;
  readonly lastError: string | undefined;
}

export interface AutoBackupPorts {
  readonly settingsFile: string;
  readonly readText: (file: string) => string | undefined;
  readonly writeText: (file: string, text: string) => void;
  readonly listFolder: (folder: string) => string[];
  readonly rename: (from: string, to: string) => void;
  readonly remove: (file: string) => void;
  readonly backupTo: (destination: string) => Promise<BackupSummary>;
  readonly now: () => number;
  readonly log: (message: string, error: unknown) => void;
}

export interface AutoBackupResult {
  readonly fileName: string;
  readonly summary: BackupSummary;
}

const NONE: AutoBackupSettings = { folder: undefined, auto: false, lastBackupAt: undefined, lastError: undefined };

/** Whatever is on disk becomes a safe value: a settings file edited by hand or damaged never breaks anything. */
export function sanitizeSettings(raw: unknown): AutoBackupSettings {
  if (typeof raw !== 'object' || raw === null) return NONE;
  const value = raw as Record<string, unknown>;
  const folder = typeof value.folder === 'string' && path.isAbsolute(value.folder) && value.folder.length < 1024 ? value.folder : undefined;
  const last = typeof value.lastBackupAt === 'number' && Number.isFinite(value.lastBackupAt) && value.lastBackupAt > 0 ? value.lastBackupAt : undefined;
  return { folder, auto: folder !== undefined && value.auto === true, lastBackupAt: last, lastError: typeof value.lastError === 'string' ? value.lastError.slice(0, 200) : undefined };
}

export function createAutoBackup(ports: AutoBackupPorts) {
  let settings: AutoBackupSettings = (() => {
    try {
      const text = ports.readText(ports.settingsFile);
      return text === undefined ? NONE : sanitizeSettings(JSON.parse(text));
    } catch {
      return NONE;
    }
  })();
  let running: Promise<AutoBackupResult> | undefined;

  function save(next: AutoBackupSettings): void {
    settings = next;
    try {
      ports.writeText(ports.settingsFile, JSON.stringify({ folder: next.folder, auto: next.auto, lastBackupAt: next.lastBackupAt, lastError: next.lastError }));
    } catch (error) {
      ports.log('Could not save the backup settings', error);
    }
  }

  async function write(folder: string): Promise<AutoBackupResult> {
    let names: string[];
    try {
      names = ports.listFolder(folder);
    } catch {
      throw new Error('The backup folder is not available. Is the drive connected?');
    }
    const fileName = autoBackupFileName(new Date(ports.now()));
    const target = path.join(folder, fileName);
    const partial = path.join(folder, `${fileName}.partial`); // a sync app never picks up a half-written backup under its final name
    try {
      const summary = await ports.backupTo(partial);
      ports.rename(partial, target);
      for (const old of backupsToPrune([...names, fileName], AUTO_BACKUP_KEEP)) {
        try {
          ports.remove(path.join(folder, old));
        } catch (error) {
          ports.log('Could not remove an old backup', error);
        }
      }
      return { fileName, summary };
    } catch (error) {
      try {
        ports.remove(partial);
      } catch {
        /* nothing was written */
      }
      throw error;
    }
  }

  return {
    status: (): AutoBackupSettings => settings,
    chooseFolder(folder: string): AutoBackupSettings {
      if (!path.isAbsolute(folder)) throw new Error('The backup folder must be a full path.');
      save({ ...settings, folder, lastError: undefined });
      return settings;
    },
    setAuto(auto: boolean): AutoBackupSettings {
      save({ ...settings, auto: auto && settings.folder !== undefined });
      return settings;
    },
    /** "Back up now". Rejects with a sentence the listener can read; one backup runs at a time. */
    async runNow(): Promise<AutoBackupResult | undefined> {
      const folder = settings.folder;
      if (folder === undefined) return undefined;
      running ??= write(folder).finally(() => { running = undefined; });
      try {
        const result = await running;
        save({ ...settings, lastBackupAt: ports.now(), lastError: undefined });
        return result;
      } catch (error) {
        save({ ...settings, lastError: error instanceof Error ? error.message.slice(0, 200) : 'The backup failed.' });
        throw error;
      }
    },
    /** At start-up: makes the automatic backup when it is switched on and due. Never throws. */
    async runIfDue(): Promise<void> {
      if (!settings.auto || settings.folder === undefined || !autoBackupDue(settings.lastBackupAt, ports.now())) return;
      try {
        await this.runNow();
      } catch (error) {
        ports.log('The automatic backup failed', error);
      }
    },
  };
}

export type AutoBackup = ReturnType<typeof createAutoBackup>;
