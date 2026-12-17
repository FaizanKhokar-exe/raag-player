import type { IpcResult } from './library-ipc.js';

/** v0.28.0: library backup / restore and "report a problem". Everything stays on the computer; nothing is sent anywhere. */
export interface BackupSummaryDto {
  readonly tracks: number;
  readonly playlists: number;
  readonly favorites: number;
}

/** `saved`: written to `fileName`. `cancelled`: the listener closed the dialog. */
export type ExportBackupResponse =
  | { readonly outcome: 'saved'; readonly fileName: string; readonly summary: BackupSummaryDto }
  | { readonly outcome: 'cancelled' };

/**
 * `restarting`: the backup is checked and staged and the app is restarting to apply it (the current library is kept aside).
 * `rejected`: the file is not a usable backup (`reason` says why, in a sentence). `cancelled`: no file chosen, or the listener said no.
 */
export type ImportBackupResponse =
  | { readonly outcome: 'restarting'; readonly summary: BackupSummaryDto }
  | { readonly outcome: 'rejected'; readonly reason: string }
  | { readonly outcome: 'cancelled' };

/** A plain-text report the listener can read, copy and send themselves: versions, system, and the last lines of the local error log. */
export interface SupportReportResponse {
  readonly text: string;
  readonly logFolder: string;
}

export interface OpenLogFolderResponse {
  readonly opened: boolean;
}

export interface SupportIpcContract {
  'backup:export': { request: void; response: IpcResult<ExportBackupResponse> };
  'backup:import': { request: void; response: IpcResult<ImportBackupResponse> };
  'support:report': { request: void; response: IpcResult<SupportReportResponse> };
  'support:openLogFolder': { request: void; response: IpcResult<OpenLogFolderResponse> };
}
