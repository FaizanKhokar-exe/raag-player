import type { IpcResult } from './library-ipc.js';

/** v0.32.0: Google Drive backup. Tokens, paths and Google's answers stay in the main process; the window sees only these summaries. */
export interface CloudProgressDto {
  readonly phase: 'scanning' | 'uploading' | 'finishing' | 'downloading';
  readonly filesDone: number;
  readonly filesTotal: number;
  readonly bytesDone: number;
  readonly bytesTotal: number;
  readonly current: string | undefined;
}

export interface CloudStatusDto {
  /** false: this build has no Google client secret (a development build): connecting is not possible. */
  readonly available: boolean;
  /** The OS cannot encrypt the token (Electron safeStorage): connecting is refused. */
  readonly secureStorage: boolean;
  readonly connected: boolean;
  readonly account: string | undefined;
  readonly auto: boolean;
  readonly paused: boolean;
  readonly running: 'connect' | 'backup' | 'restore' | undefined;
  readonly progress: CloudProgressDto | undefined;
  readonly lastBackupAt: number | undefined;
  /** A sentence about the last problem (sign-in, upload, quota ...), or undefined. */
  readonly error: string | undefined;
  /** What the last run did, in one line. */
  readonly lastSummary: string | undefined;
  readonly storage: { readonly usedBytes: number; readonly limitBytes: number | undefined } | undefined;
}

export interface CloudRestorePreviewDto {
  readonly download: number;
  readonly alreadyPresent: number;
  readonly duplicates: number;
  readonly conflicts: number;
  readonly lyrics: number;
  readonly lyricsConflicts: number;
  readonly downloadBytes: number;
  readonly playlists: number;
  readonly favorites: number;
  readonly hasSettings: boolean;
}

export type CloudRestoreStartResponse =
  | { readonly outcome: 'preview'; readonly preview: CloudRestorePreviewDto }
  | { readonly outcome: 'failed'; readonly message: string };

export interface CloudRestoreApplyRequest {
  readonly conflicts: 'skip' | 'keep-both';
  /** Also hand back the saved preferences (the window applies them through its own validation). */
  readonly settings: boolean;
}
export type CloudRestoreApplyResponse =
  | { readonly outcome: 'done'; readonly summary: string; readonly settingsJson: string | undefined }
  | { readonly outcome: 'cancelled' }
  | { readonly outcome: 'failed'; readonly message: string };

export interface CloudSetBooleanRequest {
  readonly value: boolean;
}
export interface CloudPushSettingsRequest {
  readonly json: string;
}

export interface CloudIpcContract {
  'cloud:status': { request: void; response: IpcResult<CloudStatusDto> };
  'cloud:connect': { request: void; response: IpcResult<CloudStatusDto> };
  'cloud:cancelConnect': { request: void; response: IpcResult<CloudStatusDto> };
  'cloud:disconnect': { request: void; response: IpcResult<CloudStatusDto> };
  'cloud:setAuto': { request: CloudSetBooleanRequest; response: IpcResult<CloudStatusDto> };
  'cloud:setPaused': { request: CloudSetBooleanRequest; response: IpcResult<CloudStatusDto> };
  /** Starts a backup in the background and returns at once; progress is read with `cloud:status`. */
  'cloud:backupNow': { request: void; response: IpcResult<CloudStatusDto> };
  'cloud:cancel': { request: void; response: IpcResult<CloudStatusDto> };
  /** The window reports its preferences (they live in the browser storage); main keeps the latest for the next backup. */
  'cloud:pushSettings': { request: CloudPushSettingsRequest; response: IpcResult<void> };
  /** Reads the backup in Drive and compares it with this library. Changes nothing. */
  'cloud:restorePreview': { request: void; response: IpcResult<CloudRestoreStartResponse> };
  /** Asks for a folder (native dialog), downloads what the preview listed, merges playlists / favorites. */
  'cloud:restoreApply': { request: CloudRestoreApplyRequest; response: IpcResult<CloudRestoreApplyResponse> };
}
