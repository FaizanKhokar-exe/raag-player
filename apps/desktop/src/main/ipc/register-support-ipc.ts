import type { BackupSummary, InspectResult } from '@raag/infrastructure';
import type { BackupFolderStatusDto, SupportIpcContract } from '@raag/shared';
import { ForbiddenSenderError, toIpcError } from './ipc-errors.js';
import type { IpcRegistrar } from './register-library-ipc.js';
import { InvalidRequestError, isRecord, rejectUnknownKeys, validateNoRequest } from './validation.js';

export interface SupportIpcDependencies {
  readonly registrar: IpcRegistrar;
  readonly isTrustedSender: (event: unknown) => boolean;
  /** Writes a verified snapshot of the open library to the given file. */
  readonly backupTo: (destination: string) => Promise<BackupSummary>;
  /** The native "save as" dialog: the chosen path, or `undefined` when cancelled. The window never supplies a path. */
  readonly pickBackupSavePath: () => Promise<string | undefined>;
  readonly pickBackupOpenPath: () => Promise<string | undefined>;
  /** Checks the file and stages it for the next start. */
  readonly stageRestore: (file: string) => InspectResult;
  /** Asks the listener to confirm (it replaces the library on restart; the current one is kept aside). `true` = go ahead. */
  readonly confirmRestore: (summary: BackupSummary) => Promise<boolean>;
  /** Removes a staged restore the listener declined. */
  readonly discardStaged: () => void;
  readonly relaunch: () => void;
  /** The folder dialog (a directory chosen by the listener), or `undefined` when cancelled. */
  readonly pickBackupFolder: () => Promise<string | undefined>;
  readonly folderBackup: {
    status(): BackupFolderStatusDto;
    chooseFolder(folder: string): BackupFolderStatusDto;
    setAuto(auto: boolean): BackupFolderStatusDto;
    runNow(): Promise<{ readonly fileName: string; readonly summary: BackupSummary } | undefined>;
  };
  readonly report: () => { readonly text: string; readonly logFolder: string };
  readonly openFolder: (folder: string) => Promise<boolean>;
  readonly fileName: (file: string) => string;
  readonly log: (message: string, error: unknown) => void;
}

type Channel = keyof SupportIpcContract;
type Value<K extends Channel> = Extract<SupportIpcContract[K]['response'], { ok: true }>['value'];

/** Backup / restore and "report a problem". Same shape as the other registrars: check the sender, validate (no request), do ONE thing, map errors. */
export function registerSupportIpc(dependencies: SupportIpcDependencies): void {
  const { registrar, isTrustedSender, log } = dependencies;
  function register<K extends Channel>(channel: K, run: () => Promise<Value<K>> | Value<K>): void {
    registrar.handle(channel, async (event, raw) => {
      try {
        if (!isTrustedSender(event)) throw new ForbiddenSenderError();
        validateNoRequest(raw);
        return { ok: true as const, value: await run() };
      } catch (error) {
        return { ok: false as const, error: toIpcError(error, channel, log) };
      }
    });
  }
  const dto = (summary: BackupSummary) => ({ tracks: summary.tracks, playlists: summary.playlists, favorites: summary.favorites });

  register('backup:export', async () => {
    const destination = await dependencies.pickBackupSavePath();
    if (destination === undefined) return { outcome: 'cancelled' as const };
    const summary = await dependencies.backupTo(destination);
    return { outcome: 'saved' as const, fileName: dependencies.fileName(destination), summary: dto(summary) };
  });

  register('backup:import', async () => {
    const source = await dependencies.pickBackupOpenPath();
    if (source === undefined) return { outcome: 'cancelled' as const };
    const staged = dependencies.stageRestore(source);
    if (!staged.ok) return { outcome: 'rejected' as const, reason: staged.reason };
    if (!(await dependencies.confirmRestore(staged.summary))) {
      dependencies.discardStaged();
      return { outcome: 'cancelled' as const };
    }
    dependencies.relaunch();
    return { outcome: 'restarting' as const, summary: dto(staged.summary) };
  });

  register('backup:folderStatus', () => dependencies.folderBackup.status());
  register('backup:chooseFolder', async () => {
    const folder = await dependencies.pickBackupFolder();
    return folder === undefined ? dependencies.folderBackup.status() : dependencies.folderBackup.chooseFolder(folder);
  });
  registrar.handle('backup:setAuto', async (event, raw) => {
    try {
      if (!isTrustedSender(event)) throw new ForbiddenSenderError();
      if (!isRecord(raw)) throw new InvalidRequestError('The request must be an object.');
      rejectUnknownKeys(raw, ['auto']);
      if (typeof raw.auto !== 'boolean') throw new InvalidRequestError('"auto" must be true or false.');
      return { ok: true as const, value: dependencies.folderBackup.setAuto(raw.auto) };
    } catch (error) {
      return { ok: false as const, error: toIpcError(error, 'backup:setAuto', log) };
    }
  });
  register('backup:runNow', async () => {
    const result = await dependencies.folderBackup.runNow();
    return result === undefined ? { outcome: 'no-folder' as const } : { outcome: 'saved' as const, fileName: result.fileName, summary: dto(result.summary) };
  });
  register('support:report', () => dependencies.report());
  register('support:openLogFolder', async () => ({ opened: await dependencies.openFolder(dependencies.report().logFolder) }));
}
