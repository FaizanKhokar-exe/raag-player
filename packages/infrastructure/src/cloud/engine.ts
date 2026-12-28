import { DriveError, type DriveClient, type UploadSource } from './drive-client.js';
import { EMPTY_MANIFEST, parseManifest, withUploaded, type BackupItem, type Manifest, type SongIdentity } from './manifest.js';
import { planIncremental, type IncrementalPlan } from './incremental.js';
import { parseCollections, type PortableCollections } from './portable-collections.js';
import { identityKey, planRestore, restoreTarget, type LocalSong, type RestorePlan } from './restore.js';

/**
 * The cloud backup ENGINE (v0.32.0): runs one backup or one restore against a DriveClient, through ports for everything on this
 * computer (library, files, hashing). No Electron, no network code of its own - tested end to end against a fake Drive.
 */
export const BACKUP_FOLDER = 'RaagPlayer-Backup';

export interface LocalFileRef {
  readonly path: string;
  readonly size: number;
  readonly song: SongIdentity;
  /** The song's .lrc / attached lyrics file, when it has one on disk. */
  readonly lyricsPath?: string;
  readonly lyricsSize?: number;
}

export interface HashedFile {
  readonly sha256: string;
  readonly md5: string;
}

export interface DownloadTarget {
  write(chunk: Uint8Array): Promise<void>;
  /** Closes the temporary file and reports what was written. */
  finish(): Promise<{ readonly sha256: string; readonly size: number }>;
  /** Moves the verified temporary file to its final name (never over an existing file). */
  commit(): Promise<void>;
  abort(): Promise<void>;
}

export interface EnginePorts {
  readonly drive: DriveClient;
  readonly deviceName: string;
  readonly now: () => number;
  listLocalFiles(): Promise<readonly LocalFileRef[]>;
  hashFile(path: string): Promise<HashedFile>;
  openSource(path: string): Promise<UploadSource>;
  fileName(path: string): string;
  /** Playlists + favorites in portable form (backup), and the settings JSON the app last reported. */
  collectCollections(): PortableCollections;
  collectSettings(): string | undefined;
  /** Restore side. */
  pathExists(path: string): Promise<boolean>;
  createDownloadTarget(path: string): Promise<DownloadTarget>;
}

export interface Progress {
  readonly phase: 'scanning' | 'uploading' | 'finishing' | 'downloading';
  readonly filesDone: number;
  readonly filesTotal: number;
  readonly bytesDone: number;
  readonly bytesTotal: number;
  readonly current: string | undefined;
}

export interface BackupReport {
  readonly uploaded: number;
  readonly alreadyBacked: number;
  readonly failed: readonly { readonly file: string; readonly reason: string }[];
  readonly bytesUploaded: number;
  readonly cancelled: boolean;
}

interface Folders {
  readonly root: string;
  readonly music: string;
  readonly lyrics: string;
  readonly settings: string;
  readonly playlists: string;
  readonly manifest: string;
}

async function folders(drive: DriveClient): Promise<Folders> {
  const root = await drive.ensurePath([BACKUP_FOLDER]);
  const sub = (name: string): Promise<string> => drive.ensurePath([BACKUP_FOLDER, name]);
  const [music, lyrics, settings, playlists, manifest] = await Promise.all(['music', 'lyrics', 'settings', 'playlists', 'manifest'].map(sub));
  return { root, music: music as string, lyrics: lyrics as string, settings: settings as string, playlists: playlists as string, manifest: manifest as string };
}

const MANIFEST_NAME = 'manifest.json';

async function loadManifest(drive: DriveClient, f: Folders, ports: Pick<EnginePorts, 'deviceName' | 'now'>): Promise<{ manifest: Manifest; fileId: string | undefined }> {
  const file = await drive.findFile(MANIFEST_NAME, f.manifest);
  if (file === undefined) return { manifest: EMPTY_MANIFEST(ports.deviceName, ports.now()), fileId: undefined };
  const parsed = parseManifest(await drive.readJson(file.id));
  if (parsed === undefined) throw new DriveError('The backup manifest in Google Drive is unreadable. Nothing was changed.', 'other');
  return { manifest: parsed, fileId: file.id };
}

/** Local files -> backup items. Audio is hashed (cached by the port); lyrics belong to their song by the song's hash. */
async function localItems(ports: EnginePorts, files: readonly LocalFileRef[], onHashed: (n: number) => void): Promise<{ items: BackupItem[]; paths: Map<string, string> }> {
  const items: BackupItem[] = [];
  const paths = new Map<string, string>(); // `${kind}:${hash}:${forSong}` -> local path
  let n = 0;
  for (const file of files) {
    let hash: HashedFile;
    try {
      hash = await ports.hashFile(file.path);
    } catch {
      continue; // unreadable now: skipped, it will be seen next time
    }
    const audio: BackupItem = { id: hash.sha256, kind: 'audio', hash: hash.sha256, size: file.size, fileName: ports.fileName(file.path), song: file.song };
    items.push(audio);
    paths.set(`audio:${audio.hash}:`, file.path);
    if (file.lyricsPath !== undefined) {
      try {
        const lh = await ports.hashFile(file.lyricsPath);
        items.push({ id: lh.sha256, kind: 'lyrics', hash: lh.sha256, size: file.lyricsSize ?? 0, fileName: ports.fileName(file.lyricsPath), forSong: hash.sha256 });
        paths.set(`lyrics:${lh.sha256}:${hash.sha256}`, file.lyricsPath);
      } catch {
        /* no lyrics file this time */
      }
    }
    onHashed((n += 1));
  }
  return { items, paths };
}

export interface BackupOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (p: Progress) => void;
  /** Save the manifest after this many uploads (so an interruption loses little). */
  readonly saveEvery?: number;
}

export async function runBackup(ports: EnginePorts, options: BackupOptions = {}): Promise<BackupReport> {
  const { drive } = ports;
  const progress = (p: Partial<Progress> & Pick<Progress, 'phase'>, base: Progress): Progress => ({ ...base, ...p });
  let current: Progress = { phase: 'scanning', filesDone: 0, filesTotal: 0, bytesDone: 0, bytesTotal: 0, current: undefined };
  const emit = (p: Partial<Progress> & Pick<Progress, 'phase'>): void => {
    current = progress(p, current);
    options.onProgress?.(current);
  };
  emit({ phase: 'scanning' });
  const f = await folders(drive);
  let { manifest, fileId } = await loadManifest(drive, f, ports);
  const local = await ports.listLocalFiles();
  const { items, paths } = await localItems(ports, local, (n) => emit({ phase: 'scanning', filesDone: n, filesTotal: local.length }));
  const plan: IncrementalPlan = planIncremental(items, manifest);
  emit({ phase: 'uploading', filesDone: 0, filesTotal: plan.upload.length, bytesDone: 0, bytesTotal: plan.uploadBytes });

  const failed: { file: string; reason: string }[] = [];
  let uploaded = 0;
  let bytesUploaded = 0;
  let sinceSave = 0;
  const save = async (): Promise<void> => {
    fileId = await drive.writeJson({ name: MANIFEST_NAME, parentId: f.manifest, value: manifest, ...(fileId !== undefined && { existingId: fileId }) });
  };
  let cancelled = false;
  for (const item of plan.upload) {
    if (options.signal?.aborted === true) { cancelled = true; break; }
    const path = paths.get(`${item.kind}:${item.hash}:${item.forSong ?? ''}`);
    if (path === undefined) continue;
    const hashed = await ports.hashFile(path).catch(() => undefined);
    if (hashed === undefined || hashed.sha256 !== item.hash) { failed.push({ file: item.fileName, reason: 'The file changed while backing up; it will be tried again next time.' }); continue; }
    try {
      const source = await ports.openSource(path);
      const baseBytes = bytesUploaded;
      const file = await drive.uploadFile({ name: `${item.hash.slice(0, 12)}-${item.fileName}`, parentId: item.kind === 'audio' ? f.music : f.lyrics, mimeType: item.kind === 'audio' ? 'application/octet-stream' : 'text/plain', source, md5: hashed.md5 },
        (sent) => emit({ phase: 'uploading', bytesDone: baseBytes + sent, current: item.fileName }));
      manifest = withUploaded(manifest, item, file.id, ports.now());
      uploaded += 1;
      bytesUploaded += item.size;
      emit({ phase: 'uploading', filesDone: uploaded + failed.length, bytesDone: bytesUploaded, current: item.fileName });
      if ((sinceSave += 1) >= (options.saveEvery ?? 10)) { sinceSave = 0; await save(); }
    } catch (error) {
      if (error instanceof DriveError && (error.kind === 'auth' || error.kind === 'quota' || error.kind === 'network')) {
        await save().catch(() => undefined); // keep what was verified so far
        throw error;
      }
      if (error instanceof DriveError && error.message === 'Cancelled') { cancelled = true; break; }
      failed.push({ file: item.fileName, reason: error instanceof Error ? error.message : 'Upload failed.' });
    }
  }

  if (!cancelled) {
    emit({ phase: 'finishing', current: undefined });
    const collections = JSON.stringify(ports.collectCollections());
    const settings = ports.collectSettings();
    manifest = { ...manifest, deviceName: ports.deviceName, updatedAtMs: ports.now() };
    for (const [name, parent, content, key] of [['collections.json', f.playlists, collections, 'library'], ['settings.json', f.settings, settings, 'settings']] as const) {
      if (content === undefined) continue;
      const existing = await drive.findFile(name, parent);
      const id = await drive.writeJson({ name, parentId: parent, value: JSON.parse(content) as unknown, ...(existing !== undefined && { existingId: existing.id }) });
      manifest = { ...manifest, [key]: { hash: '0'.repeat(64), remoteId: id, uploadedAtMs: ports.now() } };
    }
  }
  await save();
  return { uploaded, alreadyBacked: plan.alreadyBacked, failed, bytesUploaded, cancelled };
}

export interface RestorePreview {
  readonly plan: RestorePlan;
  readonly manifest: Manifest;
  readonly collections: PortableCollections | undefined;
  readonly settingsJson: string | undefined;
  /** Where each remote song would match a local file (for the lyrics step). */
  readonly localPaths: ReadonlyMap<string, string>;
}

export async function prepareRestore(ports: EnginePorts): Promise<RestorePreview> {
  const f = await folders(ports.drive);
  const { manifest, fileId } = await loadManifest(ports.drive, f, ports);
  if (fileId === undefined) throw new DriveError('No RAAG backup was found in this Google account.', 'other');
  const files = await ports.listLocalFiles();
  const wanted = new Set(manifest.items.filter((i) => i.kind === 'audio' && i.song !== undefined).map((i) => identityKey(i.song as SongIdentity)));
  const remoteHashes = new Set(manifest.items.filter((i) => i.kind === 'audio').map((i) => i.hash));
  const local: LocalSong[] = [];
  const localPaths = new Map<string, string>();
  for (const file of files) {
    let hash: string | undefined;
    if (wanted.has(identityKey(file.song))) hash = (await ports.hashFile(file.path).catch(() => undefined))?.sha256; // only candidates are hashed
    local.push({ hash, song: file.song, path: file.path });
    if (hash !== undefined && remoteHashes.has(hash)) localPaths.set(hash, file.path);
  }
  const plan = planRestore(manifest, local);
  const readOptional = async (name: string, parent: string): Promise<unknown> => {
    const file = await ports.drive.findFile(name, parent);
    return file === undefined ? undefined : ports.drive.readJson(file.id);
  };
  const collectionsRaw = await readOptional('collections.json', f.playlists);
  const settingsRaw = await readOptional('settings.json', f.settings);
  return { plan, manifest, collections: parseCollections(collectionsRaw), settingsJson: settingsRaw === undefined ? undefined : JSON.stringify(settingsRaw), localPaths };
}

export interface RestoreOptions {
  readonly targetRoot: string;
  /** What to do with a song whose local version differs: leave the local one (default) or also download the backup's as a separate file. */
  readonly conflicts: 'skip' | 'keep-both';
  readonly signal?: AbortSignal;
  readonly onProgress?: (p: Progress) => void;
}

export interface RestoreReport {
  readonly downloadedSongs: number;
  readonly downloadedLyrics: number;
  readonly failed: readonly { readonly file: string; readonly reason: string }[];
  readonly restoredPaths: readonly string[];
  readonly cancelled: boolean;
}

/** Downloads what the preview listed. Every file is verified (size + sha-256) before it gets its final name; nothing local is overwritten or deleted. */
export async function applyRestore(ports: EnginePorts, preview: RestorePreview, options: RestoreOptions): Promise<RestoreReport> {
  const { plan } = preview;
  const songs = [...plan.download, ...(options.conflicts === 'keep-both' ? plan.conflicts.map((c) => c.remote) : [])];
  const total = songs.length + plan.lyricsToRestore.length;
  const bytesTotal = [...songs, ...plan.lyricsToRestore].reduce((s, i) => s + i.size, 0);
  let filesDone = 0;
  let bytesDone = 0;
  const failed: { file: string; reason: string }[] = [];
  const restoredPaths: string[] = [];
  const songPaths = new Map(preview.localPaths); // song hash -> where it is (or will be) on this computer
  let downloadedSongs = 0;
  let downloadedLyrics = 0;
  let cancelled = false;
  const emit = (current: string | undefined): void => options.onProgress?.({ phase: 'downloading', filesDone, filesTotal: total, bytesDone, bytesTotal, current });

  async function fetchOne(item: BackupItem, destination: string): Promise<boolean> {
    const remoteId = item.remoteId;
    if (remoteId === undefined) { failed.push({ file: item.fileName, reason: 'Not fully uploaded.' }); return false; }
    const target = await ports.createDownloadTarget(destination);
    try {
      await ports.drive.download(remoteId, async (chunk) => { await target.write(chunk); bytesDone += chunk.byteLength; emit(item.fileName); }, item.size);
      const { sha256, size } = await target.finish();
      if (sha256 !== item.hash || size !== item.size) throw new DriveError('The downloaded file does not match the backup.', 'verify');
      await target.commit();
      return true;
    } catch (error) {
      await target.abort().catch(() => undefined);
      if (error instanceof DriveError && (error.kind === 'auth' || error.kind === 'network' || error.kind === 'quota')) throw error;
      failed.push({ file: item.fileName, reason: error instanceof Error ? error.message : 'Download failed.' });
      return false;
    }
  }

  for (const item of songs) {
    if (options.signal?.aborted === true) { cancelled = true; break; }
    const exists = new Set<string>();
    const candidate = restoreTarget(options.targetRoot, item, (p) => exists.has(p));
    // `pathExists` is async: resolve a free name by probing
    let destination = candidate;
    for (let n = 1; await ports.pathExists(destination); n += 1) {
      const dot = candidate.lastIndexOf('.');
      destination = `${dot > 0 ? candidate.slice(0, dot) : candidate} (restored${n > 1 ? ` ${n}` : ''})${dot > 0 ? candidate.slice(dot) : ''}`;
    }
    if (await fetchOne(item, destination)) { downloadedSongs += 1; restoredPaths.push(destination); songPaths.set(item.hash, destination); }
    filesDone += 1;
    emit(item.fileName);
  }
  for (const item of plan.lyricsToRestore) {
    if (cancelled || options.signal?.aborted === true) { cancelled = true; break; }
    const songPath = item.forSong === undefined ? undefined : songPaths.get(item.forSong);
    if (songPath !== undefined) {
      const dot = songPath.lastIndexOf('.');
      const destination = `${dot > 0 ? songPath.slice(0, dot) : songPath}.lrc`;
      if (!(await ports.pathExists(destination)) && (await fetchOne(item, destination))) downloadedLyrics += 1; // an existing .lrc is never touched
    }
    filesDone += 1;
    emit(item.fileName);
  }
  return { downloadedSongs, downloadedLyrics, failed, restoredPaths, cancelled };
}
