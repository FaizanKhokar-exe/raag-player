import { ensureDatabaseName, migrateLegacyProfile } from './legacy-profile.js';
import { app, BrowserWindow, dialog, ipcMain, net, safeStorage, shell, type IpcMainInvokeEvent, type MessageBoxOptions, type OpenDialogOptions } from 'electron';
import os from 'node:os';
import nodeCrypto from 'node:crypto';
import { createErrorLog, buildSupportReport, type ErrorLog } from './crash-log.js';
import { registerSupportIpc } from './ipc/register-support-ipc.js';
import { createAutoBackup } from './auto-backup.js';
import { registerCloudIpc } from './ipc/register-cloud-ipc.js';
import { createCloudService } from './cloud/cloud-service.js';
import { createGoogleAuth, GOOGLE_CLIENT_ID } from './cloud/google-auth.js';
import { createDownloadTarget, createFileHasher, createTokenFile, listLocalFiles, openSource, pathExists, secureStoreOf } from './cloud/cloud-adapters.js';
import { applyPendingRestore, stageRestore, PENDING_RESTORE_FILE } from '@raag/infrastructure';
import path from 'node:path';
import fsPromises from 'node:fs/promises';
import { parseTrackId } from '@raag/domain';
import electronUpdater from 'electron-updater';
import { createUpdateService, type UpdaterPort } from './updater/update-service.js';
import fsSync from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PLAYLIST_LIMITS, WALLPAPER_LIMITS } from '@raag/shared';
import {
  registerRaagMediaSchemeAsPrivileged,
  registerRaagMediaProtocolHandler,
  createLibraryApplication,
  createLibraryServices,
  createMediaAccess,
  createTrackSidecars,
  createLrclibProvider,
  createFixtureProvider,
  readEmbeddedPicture,
  readFileBounded,
  createPlaybackApplication,
  createDriveClient,
  LibraryApplicationError,
  createCollectionsApplication,
  createHistoryRecorder,
  createTrackThumbnails,
  createWallpaperStore,
  runDatabaseDiagnostics,
  SUPPORTED_AUDIO_EXTENSIONS,
  type LibraryServicesDiagnostic,
  type LibraryApplication,
  type LibraryServices,
  type PlaybackApplication,
  buildRaagMediaUrl,
  type RaagMediaRequestInfo,
} from '@raag/infrastructure';
import { is } from '@electron-toolkit/utils';
import { createFatalErrorHandler, createShutdownCoordinator, installProcessErrorPolicy } from './lifecycle.js';
import { registerDiagnosticsIpc } from './ipc/register-diagnostics-ipc.js';
import { isTrustedSenderFacts } from './ipc/trusted-sender.js';
import { resolveAppLocation } from './shell/app-location.js';
import { bridgeApplicationEvents, registerLibraryIpc, type PublishEvent } from './ipc/register-library-ipc.js';
import { bridgePlaybackEvents, registerPlaybackIpc } from './ipc/register-playback-ipc.js';
import { registerCollectionsIpc } from './ipc/register-collections-ipc.js';
import { trimCoverBars, createNativeImageResizer, createWallpaperPorts, wallpaperDirectory } from './media/electron-images.js';
import { createThumbnailDisk } from './media/thumbnail-disk.js';
import type { AppShell } from './shell/app-shell.js';
import { createElectronShell } from './shell/electron-shell.js';
import { createPinnedFetchText, writeLrcAtomic } from './lyrics/lyrics-ports.js';
import { audioPathFromArgs, createFileOpener } from './shell/open-file.js';

// Set at build time from the RAAG_GOOGLE_CLIENT_SECRET environment variable (see electron.vite.config.ts); never in the source.
declare const __RAAG_GOOGLE_CLIENT_SECRET__: string | undefined;
const googleClientSecret = typeof __RAAG_GOOGLE_CLIENT_SECRET__ === 'string' ? __RAAG_GOOGLE_CLIENT_SECRET__ : '';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Phase 0 spike only (the `diagnostics:getSeekSpikeMediaUrl` channel and its
// `raag-media://local/<path>` URL shape): the test fixtures directory, and
// only in an unpackaged development run - a packaged app serves no path-based
// URL at all. Library playback does NOT use this: it goes through opaque
// `raag-media://track/<TrackId>` URLs authorized against the registered roots.
const fixturesRoot = path.resolve(__dirname, '../../../../tests/fixtures');

/**
 * Phase 2G: the library infrastructure (SQLite database, metadata reader,
 * scanner, watchers) is owned by this - the main - process. It is created
 * once at startup and closed on quit. The renderer never touches it: it can
 * only call the typed `library:*` IPC channels, whose handlers go through the
 * single `LibraryApplication` built over these services (Phase 3 half 1).
 */
let libraryServices: LibraryServices | undefined;
let libraryApplication: LibraryApplication | undefined;
let playbackApplication: PlaybackApplication | undefined;
let stopHistoryRecorder: (() => void) | undefined;
/** Phase 7: the desktop shell (the one window, tray, media keys). Created once at startup; disposed on quit. */
let appShell: AppShell | undefined;

// v0.11.3: "Open with RAAG Player" / double-click on an audio file. Requests that arrive before the app has started wait here.
const isAudioPath = (filePath: string): boolean => SUPPORTED_AUDIO_EXTENSIONS.has(path.extname(filePath).toLowerCase());
let openHandler: ((filePath: string) => void) | undefined;
const waitingOpens: string[] = [];
function requestOpen(filePath: string): void {
  if (openHandler === undefined) waitingOpens.push(filePath);
  else openHandler(filePath);
}
const launchFile = audioPathFromArgs(process.argv.slice(1), isAudioPath);
if (launchFile !== undefined) waitingOpens.push(launchFile);

/** The persistent library database lives in the per-user app data folder -
 *  never in the project/install directory. */
function libraryDatabasePath(): string {
  return ensureDatabaseName(path.join(app.getPath('userData'), 'library')); // a pre-0.25 `nova.db` is renamed once
}

/**
 * Must run before app.whenReady() - see raag-media-protocol.ts for why.
 */
registerRaagMediaSchemeAsPrivileged();

// v0.25.0: the profile folder is "RAAG Player"; an install made as "Nova Player" is copied over once (see legacy-profile.ts) BEFORE anything reads `userData`.
migrateLegacyProfile({
  hasUserDataSwitch: () => app.commandLine.hasSwitch('user-data-dir'),
  appData: () => app.getPath('appData'),
  setUserData: (folder) => app.setPath('userData', folder),
  log: (message, error) => console.error(message, error),
});

// Phase 7: one running RAAG Player per user-data folder. A second launch must not open a second
// window / database connection / tray icon / set of media keys: it hands over to the running one
// (which shows its window) and exits. The lock is per `userData`, so it never couples separate profiles.
const isPrimaryInstance = app.requestSingleInstanceLock();
if (!isPrimaryInstance) app.quit();
else {
  app.on('second-instance', (_event, argv) => {
    appShell?.show();
    const file = audioPathFromArgs(argv.slice(1), isAudioPath);
    if (file !== undefined) requestOpen(file);
  });
  // macOS hands files over with an event instead of an argument.
  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    requestOpen(filePath);
  });
}

// Windows taskbar / notification identity (matches `appId` in electron-builder.yml).
if (process.platform === 'win32') app.setAppUserModelId('com.novaplayer.desktop');

/**
 * The three Phase 0 channels (`app:ping`, `diagnostics:*`). Phase 8: they follow the same rules as every later
 * channel (trusted sender, validated request), and the seek-spike channel - which names a path in the source
 * checkout - exists only in an unpackaged run.
 */
function registerIpcHandlers(): void {
  registerDiagnosticsIpc({
    registrar: { handle: (channel, listener) => ipcMain.handle(channel, (event, request: unknown) => listener(event, request)) },
    isTrustedSender,
    checkDatabase: () => runDatabaseDiagnostics(),
    seekSpikeMediaUrl: app.isPackaged
      ? undefined
      : () => {
          const absolutePath = path.join(fixturesRoot, 'seek-spike.mp3');
          return { url: buildRaagMediaUrl(absolutePath), absolutePath };
        },
  });
}

/** The OS folder picker. The renderer never supplies a path: it asks main to
 *  add a library folder, and main asks the user. */
async function pickLibraryFolder(): Promise<string | undefined> {
  const options: OpenDialogOptions = { title: 'Add a music folder', properties: ['openDirectory'] };
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  return result.canceled ? undefined : result.filePaths[0];
}

/** v0.31.0: the native confirmation before song files go to the recycle bin. The default button is Cancel. */
async function confirmTrashSongs(request: { readonly count: number; readonly names: readonly string[] }): Promise<boolean> {
  const more = request.count - request.names.length;
  const list = request.names.map((name) => `  \u2022 ${name}`).join('\n') + (more > 0 ? `\n  \u2022 \u2026and ${more} more` : '');
  const options: MessageBoxOptions = {
    type: 'warning',
    title: 'Move to Recycle Bin',
    message: request.count === 1 ? 'Move this song to the Recycle Bin?' : `Move ${request.count} songs to the Recycle Bin?`,
    detail: `${list}\n\nThe files leave your music folder (you can restore them from the Recycle Bin) and disappear from RAAG, including from playlists and favorites.`,
    buttons: ['Cancel', 'Move to Recycle Bin'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return result.response === 1;
}

/** The native "choose a lyrics file" dialog (Phase 10): the renderer asks main to attach lyrics to a track, and main asks the user. */
async function pickLyricsFile(): Promise<string | undefined> {
  const options: OpenDialogOptions = {
    title: 'Choose a lyrics file (.lrc)',
    properties: ['openFile'],
    filters: [
      { name: 'Lyrics (.lrc, .txt)', extensions: ['lrc', 'txt'] },
      { name: 'All files', extensions: ['*'] },
    ],
  };
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  return result.canceled ? undefined : result.filePaths[0];
}

/**
 * The online lyrics-text provider (v0.12.0). A test hook (`RAAG_LYRICS_FIXTURE` = a JSON file in LRCLIB's shape) swaps in
 * a canned answer, but never in a packaged app: a shipped build can only ever talk to lrclib.net.
 */
function lyricsProvider() {
  const fixture = process.env.RAAG_LYRICS_FIXTURE;
  if (!app.isPackaged && fixture !== undefined && fixture !== '') return createFixtureProvider(fsSync.readFileSync(fixture, 'utf8'));
  return createLrclibProvider(
    createPinnedFetchText((url, init) => net.fetch(url, init)),
    `RAAGPlayer/${app.getVersion()} (local desktop player)`,
  );
}

/** The native "choose a cover picture" dialog for one track (v0.11.3). Only the type filter; the real judgement (type by content, size) is the sidecars'. */
async function pickArtworkFile(): Promise<string | undefined> {
  const options: OpenDialogOptions = {
    title: 'Choose a cover picture',
    properties: ['openFile'],
    filters: [
      { name: 'Pictures (.jpg, .png, .webp)', extensions: ['jpg', 'jpeg', 'png', 'webp'] },
      { name: 'All files', extensions: ['*'] },
    ],
  };
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  return result.canceled ? undefined : result.filePaths[0];
}

/** The native "choose a wallpaper picture" dialog (Phase 11). Only the type filter; the real judgement (type by content, size, dimensions) is `createWallpaperStore`'s. */
async function pickWallpaperFile(): Promise<string | undefined> {
  const options: OpenDialogOptions = {
    title: 'Choose a wallpaper picture',
    properties: ['openFile'],
    filters: [
      { name: 'Pictures', extensions: [...WALLPAPER_LIMITS.extensions] },
      { name: 'All files', extensions: ['*'] },
    ],
  };
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  return result.canceled ? undefined : result.filePaths[0];
}

/** Where the one application page is loaded from (also what a window may navigate to, and what a caller must be showing). */
const appLocation = resolveAppLocation(__dirname, is.dev ? process.env.ELECTRON_RENDERER_URL : undefined);

/** Only calls from the top-level frame of one of our own windows, showing the application's own page, are served. */
function isTrustedSender(event: unknown): boolean {
  try {
    const { sender, senderFrame } = event as IpcMainInvokeEvent;
    if (senderFrame === null || senderFrame === undefined) return false;
    return isTrustedSenderFacts(
      { knownWindow: BrowserWindow.fromWebContents(sender) !== null, isMainFrame: senderFrame === sender.mainFrame, frameUrl: senderFrame.url },
      appLocation.url,
    );
  } catch {
    return false; // a destroyed frame or contents is not a caller to serve
  }
}

const publishToRenderers: PublishEvent = (channel, payload) => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, payload);
  }
};

/** The local error log (v0.28.0): created on first use, after the profile folder is settled. Nothing in it is ever sent anywhere. */
let errorLogInstance: ErrorLog | undefined;
function errorLog(): ErrorLog {
  errorLogInstance ??= createErrorLog({ folder: path.join(app.getPath('userData'), 'logs'), homeDirectory: os.homedir() });
  return errorLogInstance;
}

function logError(message: string, error: unknown): void {
  console.error(message, error);
  errorLog().write(message, error);
}

process.on('uncaughtException', (error) => { logError('[raag] uncaught exception:', error); });
process.on('unhandledRejection', (reason) => { logError('[raag] unhandled rejection:', reason); });

/** The native "save a backup" and "choose a backup" dialogs (v0.28.0). The window never names a path: main asks the listener. */
async function pickBackupSavePath(): Promise<string | undefined> {
  const stamp = new Date().toISOString().slice(0, 10);
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const options = { title: 'Back up your RAAG Player library', defaultPath: path.join(app.getPath('documents'), `RAAG-library-${stamp}.raagbackup`), filters: [{ name: 'RAAG library backup', extensions: ['raagbackup'] }] };
  const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
  return result.canceled ? undefined : result.filePath;
}
async function pickBackupFolder(): Promise<string | undefined> {
  const options: OpenDialogOptions = { title: 'Choose a folder for library backups', properties: ['openDirectory', 'createDirectory'] };
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  return result.canceled ? undefined : result.filePaths[0];
}

async function pickBackupOpenPath(): Promise<string | undefined> {
  const options: OpenDialogOptions = { title: 'Choose a RAAG Player library backup', properties: ['openFile'], filters: [{ name: 'RAAG library backup', extensions: ['raagbackup', 'sqlite', 'db'] }, { name: 'All files', extensions: ['*'] }] };
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  return result.canceled ? undefined : result.filePaths[0];
}

/**
 * Phase 8: stops everything the main process started, in the one safe order (see `lifecycle.ts` for the policy).
 * Safe to call more than once and from any state - including a start that failed half way, when only some of
 * these exist. The database is closed last, after the application layer has stopped writing.
 */
/**
 * Closes the windows and waits until they are gone. A quit request reaches `before-quit` while the windows are
 * still open, and the renderer saves its last playback position as its page goes away (`pagehide`); that write
 * must reach the database BEFORE the database is closed, or the position is lost (found by the real-Electron
 * "quit while playing" spec). Bounded, so a window that refuses to close cannot hold the quit.
 */
async function closeWindows(timeoutMs = 3_000): Promise<void> {
  const open = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed());
  await Promise.all(
    open.map(
      (window) =>
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
          window.once('closed', () => {
            clearTimeout(timer);
            resolve();
          });
          window.close();
        }),
    ),
  );
}

async function cleanup(): Promise<void> {
  const services = libraryServices;
  const application = libraryApplication;
  const playback = playbackApplication;
  libraryServices = undefined;
  libraryApplication = undefined;
  stopHistoryRecorder?.();
  stopHistoryRecorder = undefined;
  playbackApplication = undefined;
  // From here a window close really closes; release the media keys, tray icon and window state (idempotent).
  appShell?.beginQuit();
  await closeWindows(); // the renderer's final position save arrives now, while the database is still open
  appShell?.dispose();
  playback?.dispose(); // every playback write is already committed; this just stops its events
  await application?.dispose(); // aborts the running scan, stops the watcher
  await services?.close();
  if (services !== undefined) console.log('[raag] library closed cleanly');
}

const shutdownCoordinator = createShutdownCoordinator({ cleanup, quit: () => app.quit(), log: logError });
const fatalErrors = createFatalErrorHandler({
  log: logError,
  shutdown: () => shutdownCoordinator.shutdown(),
  showError: (title, detail) => dialog.showErrorBox(title, detail),
  exit: (code) => app.exit(code),
});
// An uncaught exception or an unhandled rejection leaves the process in an unknown state: end it in a controlled way
// (library closed, user told, exit code 1) instead of Electron's default of carrying on.
installProcessErrorPolicy(process, fatalErrors);

/** Describes what the library repaired while opening; the user's files are never touched by it. */
function logLibraryDiagnostic(event: LibraryServicesDiagnostic): void {
  if (event.kind === 'unreadable-tracks-removed') {
    console.warn(`[raag] ${event.rows.length} stored track record(s) could not be read and were removed; the next scan re-adds them from their files:`, event.rows);
  } else {
    logError('[raag] stored track records could not be read and the automatic repair failed:', event.error);
  }
}

function startApplication(): void {
  if (!isPrimaryInstance) return;
  try {
    // A backup the listener chose to restore is applied now, before the database is opened (the old library is kept beside it, never deleted).
    const restore = applyPendingRestore(path.join(app.getPath('userData'), 'library'), libraryDatabasePath(), Date.now, (message, error) => logError(message, error));
    if (restore === 'restored') console.warn('[raag] restored the library from a backup; the previous library was kept next to it.');
    libraryServices = createLibraryServices({ databasePath: libraryDatabasePath(), onDiagnostic: logLibraryDiagnostic });
  } catch (error) {
    // A library that cannot be opened (corrupt file, newer-version database,
    // unwritable folder) must be reported, not silently ignored or half-run.
    const detail = error instanceof Error ? error.message : String(error);
    logError('[raag] could not open the library database:', error);
    dialog.showErrorBox('RAAG Player cannot open its library', `${detail}\n\nThe database is at:\n${libraryDatabasePath()}`);
    app.exit(1);
    return;
  }

  registerIpcHandlers();
  // Test hook only (like `RAAG_STARTUP_SYNC`): fails the start AFTER the database is open and the first handlers are
  // registered, so the real-Electron specs can prove that a half-started app is closed cleanly and exits non-zero.
  if (process.env.RAAG_E2E_FAIL_STARTUP === '1') throw new Error('induced startup failure (RAAG_E2E_FAIL_STARTUP)');

  // The one application service over the Phase 2 services; the IPC handlers
  // (and nothing else) call it. Its events reach the renderer as DTOs.
  libraryApplication = createLibraryApplication({
    services: libraryServices,
    onInternalError: (error) => logError('[raag] contained internal error:', error),
  });

  // Phase 4. Media access is decided here, per request, against the roots
  // that are registered at that moment; the protocol holds no allowlist of its own.
  const mediaAccess = createMediaAccess({
    trackRepository: libraryServices.trackRepository,
    libraryRootRepository: libraryServices.libraryRootRepository,
    fileSystem: libraryServices.fileSystem,
  });
  registerRaagMediaProtocolHandler({
    mediaAccess,
    allowedRoots: app.isPackaged ? [] : [fixturesRoot],
    onError: (error) => logError('[raag-media] unexpected failure while serving a request:', error),
    onRequest: ({ requestedPath, rangeHeader, allowed, responseStatus, denial }: RaagMediaRequestInfo) => {
      // Refusals only (never a per-range chatter line); `requestedPath` is an opaque id for library tracks.
      if (!allowed) console.warn(`[raag-media] refused ${requestedPath || '(invalid request)'} status=${responseStatus} reason=${denial} range=${rangeHeader ?? '(none)'}`);
    },
  });

  // Phase 11: favourites, recently played and playlists (one service), the cover thumbnails and the wallpaper.
  const collectionsApplication = createCollectionsApplication({
    trackRepository: libraryServices.trackRepository,
    favorites: libraryServices.favoritesRepository,
    history: libraryServices.historyRepository,
    playlists: libraryServices.playlistRepository,
    limits: PLAYLIST_LIMITS,
  });
  const trackSidecars = createTrackSidecars({
    mediaAccess,
    libraryRootRepository: libraryServices.libraryRootRepository,
    fileSystem: libraryServices.fileSystem,
    readFile: readFileBounded,
    readEmbeddedArtwork: readEmbeddedPicture,
    attachedLyrics: libraryServices.attachedLyricsRepository,
    customCovers: libraryServices.customCoverRepository,
    writeFile: writeLrcAtomic,
  });
  const thumbnailDisk = createThumbnailDisk(path.join(app.getPath('userData'), 'thumbnails'));
  void thumbnailDisk.prune().catch((error: unknown) => logError('[raag] thumbnail cache trim failed:', error));
  const trackThumbnails = createTrackThumbnails({
    disk: thumbnailDisk,
    sidecars: trackSidecars,
    resizer: createNativeImageResizer(),
    onError: (error) => logError('[raag] thumbnail failure:', error),
  });
  const wallpaperStore = createWallpaperStore(createWallpaperPorts(wallpaperDirectory(app.getPath('userData')), (error) => logError('[raag] wallpaper failure:', error)));

  playbackApplication = createPlaybackApplication({
    trackRepository: libraryServices.trackRepository,
    playbackSessionRepository: libraryServices.playbackSessionRepository,
    library: libraryApplication,
    mediaAccess,
    collections: collectionsApplication,
    onInternalError: (error) => logError('[raag] contained playback error:', error),
  });

  registerLibraryIpc({
    registrar: { handle: (channel, listener) => ipcMain.handle(channel, (event, request: unknown) => listener(event, request)) },
    application: libraryApplication,
    pickFolder: pickLibraryFolder,
    trashItem: (filePath) => shell.trashItem(filePath),
    confirmTrash: confirmTrashSongs,
    isTrustedSender,
    log: logError,
  });
  bridgeApplicationEvents(libraryApplication, publishToRenderers);

  // v0.15.2: updates come from GitHub Releases through electron-updater, and only for an INSTALLED app (never in development).
  const updateService = createUpdateService({ updater: app.isPackaged ? installedUpdater() : undefined, currentVersion: app.getVersion() });
  registerPlaybackIpc({
    registrar: { handle: (channel, listener) => ipcMain.handle(channel, (event, request: unknown) => listener(event, request)) },
    application: playbackApplication,
    sidecars: trackSidecars,
    trimCover: trimCoverBars,
    pickLyricsFile,
    pickArtworkFile,
    onArtworkChanged: () => trackThumbnails.invalidate(),
    updates: updateService,
    editTrackInfo: (trackId, edit) => {
      const edits = libraryServices?.trackEdits;
      const id = parseTrackId(trackId);
      if (edits === undefined || id === undefined) return 'unknown';
      if (edit === undefined) {
        if (libraryServices?.trackRepository.getById(id) === undefined) return 'unknown';
        const removed = edits.clearEdit(id);
        if (removed) publishToRenderers('library:changed', { reason: 'tags-edited' });
        return removed ? 'done' : 'nothing';
      }
      if (!edits.setEdit(id, edit)) return 'unknown';
      publishToRenderers('library:changed', { reason: 'tags-edited' });
      return 'done';
    },
    describeTrack: (trackId) => {
      const track = libraryServices?.trackRepository.getById(trackId as never);
      if (track === undefined) return undefined;
      return { title: track.title, artist: track.artist, ...(track.album !== undefined && { album: track.album }), ...(track.durationSeconds !== undefined && { durationSec: Math.round(track.durationSeconds) }) };
    },
    lyricsProvider: lyricsProvider(),
    isTrustedSender,
    log: logError,
  });
  bridgePlaybackEvents(playbackApplication, publishToRenderers);

  registerCollectionsIpc({
    registrar: { handle: (channel, listener) => ipcMain.handle(channel, (event, request: unknown) => listener(event, request)) },
    collections: collectionsApplication,
    playback: playbackApplication,
    thumbnails: trackThumbnails,
    wallpaper: wallpaperStore,
    pickWallpaperFile,
    isTrustedSender,
    log: logError,
  });
  const services = libraryServices;
  const folderBackup = createAutoBackup({
    settingsFile: path.join(app.getPath('userData'), 'backup-settings.json'),
    readText: (file) => { try { return fsSync.readFileSync(file, 'utf8'); } catch { return undefined; } },
    writeText: (file, text) => fsSync.writeFileSync(file, text, 'utf8'),
    listFolder: (folder) => fsSync.readdirSync(folder),
    rename: (from, to) => fsSync.renameSync(from, to),
    remove: (file) => fsSync.rmSync(file, { force: true }),
    backupTo: (destination) => services.backupTo(destination),
    now: () => Date.now(),
    log: logError,
  });
  // The automatic backup (when switched on) runs shortly after start-up, once the window is up and the library is quiet.
  setTimeout(() => { void folderBackup.runIfDue(); }, 45_000).unref();
  registerSupportIpc({
    pickBackupFolder,
    folderBackup,
    registrar: { handle: (channel, listener) => ipcMain.handle(channel, (event, request: unknown) => listener(event, request)) },
    isTrustedSender,
    backupTo: (destination) => services.backupTo(destination),
    pickBackupSavePath,
    pickBackupOpenPath,
    stageRestore: (file) => stageRestore(path.join(app.getPath('userData'), 'library'), file),
    confirmRestore: async (summary) => {
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      const options = {
        type: 'warning' as const,
        buttons: ['Restore and restart', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        title: 'Restore this backup?',
        message: `Restore ${summary.playlists} playlists, ${summary.favorites} favorites and ${summary.tracks} songs from this backup?`,
        detail: 'RAAG Player will restart. Your current library is not deleted: it is kept next to the restored one. Your music files are never touched.',
      };
      const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
      return result.response === 0;
    },
    discardStaged: () => { try { fsSync.rmSync(path.join(app.getPath('userData'), 'library', PENDING_RESTORE_FILE), { force: true }); } catch { /* nothing staged */ } },
    relaunch: () => { app.relaunch(); app.quit(); },
    report: () => ({
      text: buildSupportReport({
        appVersion: app.getVersion(), electron: process.versions.electron ?? '', chrome: process.versions.chrome ?? '', platform: process.platform, arch: process.arch,
        osRelease: os.release(), locale: app.getLocale(), packaged: app.isPackaged, logLines: errorLog().tail(25),
      }),
      logFolder: errorLog().folder,
    }),
    openFolder: async (folder) => { fsSync.mkdirSync(folder, { recursive: true }); return (await shell.openPath(folder)) === ''; },
    fileName: (file) => path.basename(file),
    log: logError,
  });
  // v0.32.0: Google Drive backup. Tokens live only here (safeStorage); the window gets summaries through `cloud:*`.
  {
    const userData = app.getPath('userData');
    const cloudAuth = createGoogleAuth({
      clientId: GOOGLE_CLIENT_ID,
      clientSecret: googleClientSecret,
      fetch: (input, init) => fetch(input, init),
      openExternal: (url) => shell.openExternal(url),
      secure: secureStoreOf(safeStorage),
      file: createTokenFile(path.join(userData, 'cloud-token.bin')),
      random: (n) => new Uint8Array(nodeCrypto.randomBytes(n)),
      sha256: (data) => new Uint8Array(nodeCrypto.createHash('sha256').update(data).digest()),
      now: () => Date.now(),
      log: (message, error) => logError(message, error),
    });
    const drive = createDriveClient({ fetch: (input, init) => fetch(input, init), getToken: (force) => cloudAuth.getAccessToken(force) });
    const hasher = createFileHasher(path.join(userData, 'cloud-hash-cache.json'), logError);
    const lib = libraryApplication;
    const collections = collectionsApplication;
    const settingsFile = path.join(userData, 'cloud-settings.json');
    const cloud = createCloudService({
      auth: cloudAuth,
      available: googleClientSecret !== '',
      secureStorage: () => safeStorage.isEncryptionAvailable(),
      drive,
      enginePorts: () => ({
        drive,
        deviceName: os.hostname().slice(0, 60),
        now: () => Date.now(),
        listLocalFiles: () => listLocalFiles(lib.listTracks()),
        hashFile: (file) => hasher.hashFile(file),
        openSource,
        fileName: (file) => path.basename(file),
        collectCollections: () => {
          const tracks = new Map(lib.listTracks().map((t) => [t.id as string, t]));
          const identity = (id: string) => {
            const t = tracks.get(id);
            return t === undefined ? undefined : { title: t.title, artist: t.artist, album: t.album ?? '', durationSec: t.durationSeconds === undefined ? undefined : Math.round(t.durationSeconds) };
          };
          const songs = (ids: readonly string[]) => ids.flatMap((id) => identity(id) ?? []);
          return {
            version: 1 as const,
            playlists: collections.listPlaylists().map((p) => ({ name: p.name, songs: songs(collections.getPlaylist(p.id).entries.map((e) => e.track.id as string)) })),
            favorites: songs(collections.listFavoriteIds()),
          };
        },
        collectSettings: () => cloud.savedSettings(),
        pathExists,
        createDownloadTarget,
      }),
      library: {
        tracks: () => lib.listTracks().map((t) => ({ id: t.id as string, title: t.title, artist: t.artist, album: t.album, durationSec: t.durationSeconds === undefined ? undefined : Math.round(t.durationSeconds) })),
        playlists: () => collections.listPlaylists().map((p) => ({ id: p.id, name: p.name, trackIds: collections.getPlaylist(p.id).entries.map((e) => e.track.id as string) })),
        favoriteIds: () => collections.listFavoriteIds(),
        createPlaylist: (name, trackIds) => { collections.createPlaylist(name, trackIds); },
        addToPlaylist: (id, trackIds) => { collections.addToPlaylist(id, trackIds); },
        setFavorite: (id) => { collections.setFavorite(id, true); },
        includeFolder: async (folder) => {
          const finished = (): Promise<void> => new Promise<void>((resolve) => { const off = lib.subscribe((event) => { if (event.type === 'scan-finished') { off(); resolve(); } }); });
          if (lib.getScanState().active !== undefined) await finished();
          try { await lib.addRoot(folder); } catch (error) { if (!(error instanceof LibraryApplicationError)) throw error; /* already in the library, or inside a folder that is */ }
          const done = finished();
          try { lib.startScan(); } catch { return; }
          await done;
        },
      },
      pickFolder: pickBackupFolder,
      store: {
        read: () => { try { return fsSync.readFileSync(settingsFile, 'utf8'); } catch { return undefined; } },
        write: (text) => fsSync.writeFileSync(settingsFile, text, 'utf8'),
      },
      now: () => Date.now(),
      log: (message, error) => logError(message, error),
      busy: () => lib.getScanState().active !== undefined,
    });
    registerCloudIpc({
      registrar: { handle: (channel, listener) => ipcMain.handle(channel, (event, request: unknown) => listener(event, request)) },
      isTrustedSender,
      cloud,
      log: logError,
    });
    // The automatic backup (when switched on) is checked a couple of minutes after start-up and then hourly; it is spaced 6 h apart.
    setTimeout(() => { void cloud.runIfDue(); }, 120_000).unref();
    setInterval(() => { void cloud.runIfDue(); }, 60 * 60_000).unref();
  }
  // "Recently played" is recorded here in main, from the playback traffic the renderer already sends - no channel of its own.
  stopHistoryRecorder = createHistoryRecorder({
    playback: playbackApplication,
    record: (trackId) => collectionsApplication.recordPlay(trackId),
    onError: (error) => logError('[raag] could not record a play:', error),
  });

  // Playback follows the library, never the other way round: whenever the
  // track list changes (a scan, the watcher, a removed folder), the queue is
  // re-checked so it can never keep pointing at a track that is gone.
  const playback = playbackApplication;
  // v0.32.1: after start-up and after every scan, the small covers are made ahead of time (one at a time, with pauses, only into the
  // disk cache), so the first scroll through a big library is already instant. A newer run supersedes an older one.
  let warmRun = 0;
  const warmSource = libraryApplication;
  const warmThumbnails = (): void => {
    const run = (warmRun += 1);
    void (async () => {
      const ids = warmSource.listTracks().map((t) => t.id as string);
      for (const id of ids) {
        if (run !== warmRun) return;
        await trackThumbnails.warm(id, 'sm');
        await new Promise((resolve) => setTimeout(resolve, 12));
      }
    })().catch((error: unknown) => logError('[raag] thumbnail warm-up failed:', error));
  };
  setTimeout(warmThumbnails, 20_000).unref();
  libraryApplication.subscribe((event) => {
    if (event.type === 'library-changed') {
      playback.reconcileLibrary();
      trackThumbnails.invalidate();
    }
    if (event.type === 'scan-finished') setTimeout(warmThumbnails, 3000).unref();
  });

  // Phase 7: the shell creates the one main window, the tray and the media keys. Every shell command
  // reaches the player through the typed `shell:command` event - never by touching the audio directly.
  appShell = createElectronShell({ mainDir: __dirname, log: logError, playbackEvents: playbackApplication });
  appShell.start();
  if (process.env.RAAG_E2E_SHELL_HOOKS === '1') {
    // Test hook only (main-process globals, unreachable from the renderer): the shell, and a promise that settles
    // when the window has really been shown for the first time (`isVisible()` alone is true before that on some platforms).
    const hooks = globalThis as { __raagShell?: AppShell; __raagWindowReady?: Promise<void> };
    hooks.__raagShell = appShell;
    const first = appShell.windows.current() as BrowserWindow | undefined;
    hooks.__raagWindowReady = new Promise<void>((resolve) => (first === undefined ? resolve() : void first.once('ready-to-show', () => resolve())));
  }

  // Phase 5 launch policy (see `LibraryApplication.startup`): watch the registered folders and run
  // one incremental reconciliation scan over the ones that are reachable. It starts AFTER the window
  // exists and runs in the background, so the UI is usable immediately; progress arrives as events.
  // `RAAG_STARTUP_SYNC=off` is a test hook only (it keeps the older E2E specs, which drive scanning by
  // hand, deterministic); there is no user-facing setting - the settings system is later work.
  if (process.env.RAAG_STARTUP_SYNC !== 'off') {
    const library = libraryApplication;
    void library
      .startup()
      .then((report) => console.log(`[raag] startup sync: roots=${report.rootCount} available=${report.availableRoots} watching=${report.watching} scan=${report.scanStarted}`))
      .catch((error: unknown) => logError('[raag] startup sync failed:', error));
  }

  // Opening an audio file from the OS: find it in the library (or add its folder), then tell the player to play it.
  const library2 = libraryApplication;
  const fileOpener = createFileOpener({
    library: {
      listTracks: () => library2.listTracks(),
      listRoots: () => library2.listRoots(),
      addRoot: (folder) => library2.addRoot(folder),
      startScan: (request) => library2.startScan(request),
      scanning: () => library2.getScanState().active !== undefined,
      onceScanFinished: (listener) => {
        const off = library2.subscribe((event) => {
          if (event.type !== 'scan-finished') return;
          off();
          listener();
        });
        return off;
      },
    },
    isAudioFile: isAudioPath,
    resolveFile: async (filePath) => {
      try {
        const real = await fsPromises.realpath(filePath);
        return (await fsPromises.stat(real)).isFile() ? real : undefined;
      } catch {
        return undefined;
      }
    },
    notInLibrary: (name) => {
      // The page may still be starting: say it once now and once more a little later (the same text shows only once).
      appShell?.notInLibrary(name);
      setTimeout(() => appShell?.notInLibrary(name), 3_000).unref();
    },
    play: (trackId) => {
      const delivered = appShell?.openTrack(trackId) ?? false;
      // The window may still be starting (a cold launch, the intro, the lazy-loaded screens), and a message sent before the player
      // is listening is lost. So: say it again every ~0.8 s until the player has actually made this song the current one (or ~20 s pass).
      const wanted = trackId;
      let attempts = 0;
      const timer = setInterval(() => {
        attempts += 1;
        const current = playbackApplication?.getState().current?.track.id;
        if (current === wanted || attempts >= 25 || playbackApplication === undefined) {
          clearInterval(timer);
          return;
        }
        appShell?.openTrack(wanted);
      }, 800);
      timer.unref();
      return delivered;
    },
    show: () => appShell?.show(),
    caseInsensitive: process.platform === 'win32' || process.platform === 'darwin',
    log: logError,
  });
  const firstWindow = appShell.windows.current() as BrowserWindow | undefined;
  const rendererReady =
    firstWindow === undefined || !firstWindow.webContents.isLoading()
      ? Promise.resolve()
      : new Promise<void>((resolve) => firstWindow.webContents.once('did-finish-load', () => setTimeout(resolve, 900)));
  void rendererReady.then(() => {
    openHandler = (filePath) =>
      void fileOpener.open(filePath).then((outcome) => {
        if (outcome !== 'playing' && outcome !== 'not-in-library') logError(`[raag] opening a file from the system: ${outcome}`, new Error(outcome));
      });
    for (const filePath of waitingOpens.splice(0)) openHandler(filePath);
  });

  app.on('activate', () => appShell?.show());
}

// A failure while starting - after the database is open, so some services already exist - is fatal, not "carry on".
void app.whenReady().then(startApplication).catch((error: unknown) => void fatalErrors.handle('startup', error));

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Orderly shutdown (Phase 8: `createShutdownCoordinator`): EVERY quit request is held until the one cleanup has
// finished - stop the application layer (aborts the running scan, stops the watcher), then close the services
// (database last) - and only then does the quit proceed. A cleanup that hangs is cut off after a bounded time.
app.on('before-quit', (event) => {
  // Phase 7: from here a window close really closes; release the media keys, tray icon and window state.
  // Both calls are idempotent (this event fires more than once - see above).
  appShell?.beginQuit();
  appShell?.dispose();
  shutdownCoordinator.onBeforeQuit(event);
});

/** `electron-updater` set up the careful way: nothing downloads by itself, and the finished download installs when the app is quit. */
function installedUpdater(): UpdaterPort {
  const { autoUpdater } = electronUpdater;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.logger = null;
  return autoUpdater as unknown as UpdaterPort;
}
