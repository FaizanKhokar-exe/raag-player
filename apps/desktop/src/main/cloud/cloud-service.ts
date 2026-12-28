import {
  DriveError,
  applyRestore,
  planCollectionsMerge,
  prepareRestore,
  runBackup,
  type BackupReport,
  type DriveClient,
  type EnginePorts,
  type PortableCollections,
  type Progress,
  type RestorePreview,
  type RestoreReport,
} from '@raag/infrastructure';
import type { CloudProgressDto, CloudRestoreApplyRequest, CloudRestoreApplyResponse, CloudRestorePreviewDto, CloudRestoreStartResponse, CloudStatusDto } from '@raag/shared';
import type { GoogleAuth } from './google-auth.js';

/**
 * The Google Drive backup service (v0.32.0), main process only. One state machine over the sign-in, the engine and the library:
 * at most ONE job (connect / backup / restore) runs at a time, auto backup is a timer that never overlaps, and nothing here ever
 * deletes or overwrites a local file (the engine guarantees that; this class adds no file code of its own).
 */
export interface LocalTrack {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly album: string | undefined;
  readonly durationSec: number | undefined;
}
export interface LocalPlaylist {
  readonly id: string;
  readonly name: string;
  readonly trackIds: readonly string[];
}

export interface CloudServiceDependencies {
  readonly auth: GoogleAuth;
  /** False in a build without the Google client secret: the card says so instead of failing at sign-in. */
  readonly available: boolean;
  readonly secureStorage: () => boolean;
  readonly drive: DriveClient;
  readonly enginePorts: () => EnginePorts;
  readonly engine?: {
    readonly runBackup: typeof runBackup;
    readonly prepareRestore: typeof prepareRestore;
    readonly applyRestore: typeof applyRestore;
  };
  readonly library: {
    tracks(): readonly LocalTrack[];
    playlists(): readonly LocalPlaylist[];
    favoriteIds(): readonly string[];
    createPlaylist(name: string, trackIds: readonly string[]): void;
    addToPlaylist(playlistId: string, trackIds: readonly string[]): void;
    setFavorite(trackId: string): void;
    /** Makes sure `folder` is part of the library (adds it when it is not inside a root), then scans and resolves when the scan has finished. */
    includeFolder(folder: string): Promise<void>;
  };
  readonly pickFolder: () => Promise<string | undefined>;
  readonly store: { read(): string | undefined; write(text: string): void };
  readonly now: () => number;
  readonly log: (message: string, error?: unknown) => void;
  /** True while the library is scanning: the automatic backup waits. */
  readonly busy?: () => boolean;
}

export interface CloudService {
  status(): Promise<CloudStatusDto>;
  connect(): Promise<CloudStatusDto>;
  cancelConnect(): Promise<CloudStatusDto>;
  disconnect(): Promise<CloudStatusDto>;
  setAuto(value: boolean): Promise<CloudStatusDto>;
  setPaused(value: boolean): Promise<CloudStatusDto>;
  backupNow(): Promise<CloudStatusDto>;
  cancel(): Promise<CloudStatusDto>;
  pushSettings(json: string): void;
  /** The last preferences the window reported (what the next backup uploads). */
  savedSettings(): string | undefined;
  restorePreview(): Promise<CloudRestoreStartResponse>;
  restoreApply(request: CloudRestoreApplyRequest): Promise<CloudRestoreApplyResponse>;
  /** Runs the automatic backup when it is due (switched on, not paused, connected, idle). Called by a timer. */
  runIfDue(): Promise<void>;
  /** Resolves when the running backup (if any) has finished. For tests and shutdown. */
  idle(): Promise<void>;
}

interface Saved {
  auto: boolean;
  paused: boolean;
  account?: string;
  lastBackupAt?: number;
  lastSummary?: string;
  settingsJson?: string;
}

export const AUTO_INTERVAL_MS = 6 * 60 * 60_000;
export const MAX_SETTINGS_BYTES = 256 * 1024;

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export function describeError(error: unknown): string {
  if (error instanceof DriveError) {
    switch (error.kind) {
      case 'auth':
        return 'Google sign-in has expired. Press Connect to sign in again.';
      case 'quota':
        return 'Your Google Drive is full. Free some space or buy more, then try again.';
      case 'network':
        return 'Could not reach Google Drive. Check the internet connection; the backup will continue where it stopped.';
      case 'verify':
        return 'A file did not match after upload or download, so it was not kept. Try again.';
      default:
        return error.message;
    }
  }
  return error instanceof Error && error.message !== '' ? error.message : 'Something went wrong.';
}

export function createCloudService(deps: CloudServiceDependencies): CloudService {
  const engine = deps.engine ?? { runBackup, prepareRestore, applyRestore };
  let saved: Saved = { auto: false, paused: false };
  try {
    const raw = deps.store.read();
    if (raw !== undefined) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      saved = {
        auto: parsed['auto'] === true,
        paused: parsed['paused'] === true,
        ...(typeof parsed['account'] === 'string' && { account: parsed['account'].slice(0, 200) }),
        ...(typeof parsed['lastBackupAt'] === 'number' && { lastBackupAt: parsed['lastBackupAt'] }),
        ...(typeof parsed['lastSummary'] === 'string' && { lastSummary: parsed['lastSummary'].slice(0, 400) }),
        ...(typeof parsed['settingsJson'] === 'string' && parsed['settingsJson'].length <= MAX_SETTINGS_BYTES && { settingsJson: parsed['settingsJson'] }),
      };
    }
  } catch {
    /* first run, or a damaged file: start from the defaults */
  }
  const persist = (): void => {
    try {
      deps.store.write(JSON.stringify(saved));
    } catch (error) {
      deps.log('[raag-cloud] could not save the cloud settings:', error);
    }
  };

  let running: CloudStatusDto['running'];
  let progress: CloudProgressDto | undefined;
  let error: string | undefined;
  let storage: CloudStatusDto['storage'];
  let abort: AbortController | undefined;
  let job: Promise<void> | undefined;
  let preview: RestorePreview | undefined;
  let lastAutoAt = 0;

  const onProgress = (p: Progress): void => {
    progress = { phase: p.phase, filesDone: p.filesDone, filesTotal: p.filesTotal, bytesDone: p.bytesDone, bytesTotal: p.bytesTotal, current: p.current };
  };

  async function status(): Promise<CloudStatusDto> {
    const connected = deps.available && (await deps.auth.isConnected().catch(() => false));
    return {
      available: deps.available,
      secureStorage: deps.secureStorage(),
      connected,
      account: connected ? saved.account : undefined,
      auto: saved.auto,
      paused: saved.paused,
      running,
      progress: running === undefined ? undefined : progress,
      lastBackupAt: saved.lastBackupAt,
      error,
      lastSummary: saved.lastSummary,
      storage: connected ? storage : undefined,
    };
  }

  async function refreshQuota(): Promise<void> {
    try {
      const q = await deps.drive.quota();
      storage = { usedBytes: q.usedBytes, limitBytes: q.limitBytes };
      if (q.email !== undefined && q.email !== saved.account) {
        saved.account = q.email;
        persist();
      }
    } catch {
      /* the numbers are a courtesy */
    }
  }

  const summarize = (r: BackupReport): string => {
    if (r.cancelled) return `Backup stopped. ${plural(r.uploaded, 'file')} uploaded so far.`;
    const failedPart = r.failed.length > 0 ? `, ${plural(r.failed.length, 'file')} could not be uploaded` : '';
    if (r.uploaded === 0 && r.failed.length === 0) return 'Everything was already backed up.';
    return `${plural(r.uploaded, 'file')} uploaded${failedPart}.`;
  };

  function start(kind: 'backup' | 'restore', body: (signal: AbortSignal) => Promise<void>): void {
    running = kind;
    progress = undefined;
    error = undefined;
    abort = new AbortController();
    const signal = abort.signal;
    job = (async () => {
      try {
        await body(signal);
      } catch (e) {
        error = describeError(e);
        deps.log('[raag-cloud] job failed:', e);
      } finally {
        running = undefined;
        progress = undefined;
        abort = undefined;
      }
    })();
  }

  const svc: CloudService = {
    status,
    async connect() {
      if (!deps.available) return { ...(await status()), error: 'This build was made without Google sign-in.' };
      if (running !== undefined) return status();
      running = 'connect';
      error = undefined;
      try {
        const result = await deps.auth.connect();
        if (!result.ok) {
          const messages: Record<string, string> = {
            unavailable: 'This computer cannot store the sign-in safely, so connecting was refused.',
            denied: 'Sign-in was cancelled in the browser.',
            timeout: 'Sign-in took too long. Press Connect and try again.',
            scopes: 'Please allow RAAG Player to use its own Drive folder, then try again.',
            busy: 'A sign-in is already open in your browser.',
            failed: 'Sign-in did not work. Try again.',
          };
          error = messages[result.reason] ?? 'Sign-in did not work.';
        } else {
          await refreshQuota();
        }
      } catch (e) {
        error = describeError(e);
        deps.log('[raag-cloud] connect failed:', e);
      } finally {
        running = undefined;
      }
      return status();
    },
    async cancelConnect() {
      deps.auth.cancelConnect();
      return status();
    },
    async disconnect() {
      abort?.abort();
      await job?.catch(() => undefined);
      await deps.auth.disconnect();
      saved = { auto: false, paused: false, ...(saved.settingsJson !== undefined && { settingsJson: saved.settingsJson }) };
      persist();
      storage = undefined;
      preview = undefined;
      error = undefined;
      return status();
    },
    async setAuto(value) {
      saved.auto = value;
      persist();
      if (value) void svc.runIfDue();
      return status();
    },
    async setPaused(value) {
      saved.paused = value;
      persist();
      if (value && running === 'backup') abort?.abort();
      return status();
    },
    async backupNow() {
      if (running !== undefined) return status();
      if (!(await deps.auth.isConnected().catch(() => false))) {
        error = 'Connect your Google account first.';
        return status();
      }
      start('backup', async (signal) => {
        const report = await engine.runBackup(deps.enginePorts(), { signal, onProgress });
        saved.lastBackupAt = deps.now();
        saved.lastSummary = summarize(report);
        persist();
        if (report.failed.length > 0) error = `${plural(report.failed.length, 'file')} could not be uploaded: ${report.failed[0]?.reason ?? ''}`.trim();
        await refreshQuota();
      });
      return status();
    },
    async cancel() {
      abort?.abort();
      return status();
    },
    pushSettings(json) {
      if (json.length > MAX_SETTINGS_BYTES) return;
      try {
        JSON.parse(json);
      } catch {
        return;
      }
      if (json === saved.settingsJson) return;
      saved.settingsJson = json;
      persist();
    },
    savedSettings: () => saved.settingsJson,
    async restorePreview() {
      if (running !== undefined) return { outcome: 'failed', message: 'Another cloud job is running. Wait for it to finish.' };
      if (!(await deps.auth.isConnected().catch(() => false))) return { outcome: 'failed', message: 'Connect your Google account first.' };
      running = 'restore';
      progress = { phase: 'scanning', filesDone: 0, filesTotal: 0, bytesDone: 0, bytesTotal: 0, current: undefined };
      error = undefined;
      try {
        preview = await engine.prepareRestore(deps.enginePorts());
        return { outcome: 'preview', preview: toDto(preview, deps.library) };
      } catch (e) {
        preview = undefined;
        deps.log('[raag-cloud] restore preview failed:', e);
        return { outcome: 'failed', message: describeError(e) };
      } finally {
        running = undefined;
        progress = undefined;
      }
    },
    async restoreApply(request) {
      const current = preview;
      if (current === undefined) return { outcome: 'failed', message: 'Look at the preview first.' };
      if (running !== undefined) return { outcome: 'failed', message: 'Another cloud job is running. Wait for it to finish.' };
      const needsDownload = current.plan.download.length + current.plan.lyricsToRestore.length + (request.conflicts === 'keep-both' ? current.plan.conflicts.length : 0) > 0;
      let folder: string | undefined;
      if (needsDownload) {
        folder = await deps.pickFolder();
        if (folder === undefined) return { outcome: 'cancelled' };
      }
      running = 'restore';
      error = undefined;
      abort = new AbortController();
      try {
        let report: RestoreReport | undefined;
        if (folder !== undefined) {
          report = await engine.applyRestore(deps.enginePorts(), current, { targetRoot: folder, conflicts: request.conflicts, signal: abort.signal, onProgress });
          if (report.downloadedSongs + report.downloadedLyrics > 0) await deps.library.includeFolder(folder);
          if (report.cancelled) {
            preview = undefined;
            return { outcome: 'cancelled' };
          }
        }
        const merged = current.collections === undefined ? undefined : mergeCollections(current.collections, deps.library);
        const parts: string[] = [];
        if (report !== undefined) parts.push(`${plural(report.downloadedSongs, 'song')} downloaded`);
        if (report !== undefined && report.downloadedLyrics > 0) parts.push(`${plural(report.downloadedLyrics, 'lyrics file')}`);
        if (merged !== undefined) parts.push(`${plural(merged.playlists, 'playlist')} and ${plural(merged.favorites, 'favorite')} added`);
        if (report !== undefined && report.failed.length > 0) parts.push(`${plural(report.failed.length, 'file')} failed`);
        const summary = parts.length === 0 ? 'Nothing needed restoring.' : `${parts.join(', ')}.`;
        saved.lastSummary = `Restore: ${summary}`;
        persist();
        preview = undefined;
        return { outcome: 'done', summary, settingsJson: request.settings ? current.settingsJson : undefined };
      } catch (e) {
        deps.log('[raag-cloud] restore failed:', e);
        return { outcome: 'failed', message: describeError(e) };
      } finally {
        running = undefined;
        progress = undefined;
        abort = undefined;
      }
    },
    async runIfDue() {
      if (!saved.auto || saved.paused || running !== undefined || deps.busy?.() === true) return;
      if (deps.now() - lastAutoAt < AUTO_INTERVAL_MS && lastAutoAt !== 0) return;
      if (!(await deps.auth.isConnected().catch(() => false))) return;
      lastAutoAt = deps.now();
      await svc.backupNow();
      await job;
    },
    async idle() {
      await job?.catch(() => undefined);
    },
  };

  return svc;
}

function toDto(p: RestorePreview, library: CloudServiceDependencies['library']): CloudRestorePreviewDto {
  const merged = p.collections === undefined ? undefined : planCollectionsMerge(p.collections, library.tracks().map(toRef), library.playlists().map((x) => ({ id: x.id, name: x.name, trackIds: x.trackIds })), library.favoriteIds());
  return {
    download: p.plan.download.length,
    alreadyPresent: p.plan.alreadyPresent.length,
    duplicates: p.plan.duplicates,
    conflicts: p.plan.conflicts.length,
    lyrics: p.plan.lyricsToRestore.length,
    lyricsConflicts: p.plan.lyricsConflicts.length,
    downloadBytes: [...p.plan.download, ...p.plan.lyricsToRestore].reduce((s, i) => s + i.size, 0),
    playlists: merged === undefined ? (p.collections?.playlists.length ?? 0) : merged.createPlaylists.length + merged.addToPlaylists.length,
    favorites: merged === undefined ? 0 : merged.favoriteIds.length,
    hasSettings: p.settingsJson !== undefined,
  };
}

const toRef = (t: LocalTrack) => ({ id: t.id, title: t.title, artist: t.artist, album: t.album ?? '', durationSec: t.durationSec });

function mergeCollections(snapshot: PortableCollections, library: CloudServiceDependencies['library']): { playlists: number; favorites: number } {
  const plan = planCollectionsMerge(snapshot, library.tracks().map(toRef), library.playlists().map((x) => ({ id: x.id, name: x.name, trackIds: x.trackIds })), library.favoriteIds());
  let playlists = 0;
  for (const p of plan.createPlaylists) {
    library.createPlaylist(p.name, p.trackIds);
    playlists += 1;
  }
  for (const p of plan.addToPlaylists) {
    library.addToPlaylist(p.playlistId, p.trackIds);
    playlists += 1;
  }
  for (const id of plan.favoriteIds) library.setFavorite(id);
  return { playlists, favorites: plan.favoriteIds.length };
}

export type { CloudRestorePreviewDto };
