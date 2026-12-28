import { createHash } from 'node:crypto';
import { constants, createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import type { DownloadTarget, HashedFile, LocalFileRef, UploadSource } from '@raag/infrastructure';
import type { FilePort, SecureStore } from './google-auth.js';

/** Everything the backup engine needs from THIS computer's disk (v0.32.0). Read-only on music; the only writes are the restore's new files. */

/** SHA-256 + MD5 of a file in one streaming pass, remembered by path + size + modified time so a second backup does not re-read the library. */
export function createFileHasher(cacheFile: string, onError: (message: string, error: unknown) => void) {
  let cache: Record<string, HashedFile> | undefined;
  let timer: NodeJS.Timeout | undefined;
  const load = async (): Promise<Record<string, HashedFile>> => {
    if (cache !== undefined) return cache;
    try {
      const raw = JSON.parse(await fs.readFile(cacheFile, 'utf8')) as Record<string, HashedFile>;
      cache = typeof raw === 'object' && raw !== null ? raw : {};
    } catch {
      cache = {};
    }
    return cache;
  };
  const flush = async (): Promise<void> => {
    timer = undefined;
    if (cache === undefined) return;
    try {
      const tmp = `${cacheFile}.partial`;
      await fs.writeFile(tmp, JSON.stringify(cache), 'utf8');
      await fs.rename(tmp, cacheFile);
    } catch (error) {
      onError('[raag-cloud] could not save the hash cache:', error);
    }
  };
  return {
    async hashFile(file: string): Promise<HashedFile> {
      const entries = await load();
      const stat = await fs.stat(file);
      const key = `${file}|${stat.size}|${Math.round(stat.mtimeMs)}`;
      const hit = entries[key];
      if (hit !== undefined && /^[0-9a-f]{64}$/.test(hit.sha256) && /^[0-9a-f]{32}$/.test(hit.md5)) return hit;
      const sha = createHash('sha256');
      const md5 = createHash('md5');
      for await (const chunk of createReadStream(file)) {
        sha.update(chunk as Buffer);
        md5.update(chunk as Buffer);
      }
      const result = { sha256: sha.digest('hex'), md5: md5.digest('hex') };
      entries[key] = result;
      timer ??= setTimeout(() => void flush(), 3000).unref();
      return result;
    },
    flush,
  };
}

export interface TrackForBackup {
  readonly sourcePath: string;
  readonly title: string;
  readonly artist: string;
  readonly album: string | undefined;
  readonly durationSeconds: number | undefined;
}

/** The library as backup candidates: file size, tag identity and the song's own `.lrc` next to it (when there is one). */
export async function listLocalFiles(tracks: readonly TrackForBackup[]): Promise<LocalFileRef[]> {
  const out: LocalFileRef[] = [];
  for (const t of tracks) {
    let size: number;
    try {
      const st = await fs.stat(t.sourcePath);
      if (!st.isFile()) continue;
      size = st.size;
    } catch {
      continue; // moved or on an unplugged drive: not part of this backup
    }
    const lrc = `${t.sourcePath.slice(0, t.sourcePath.length - path.extname(t.sourcePath).length)}.lrc`;
    let lyrics: { path: string; size: number } | undefined;
    try {
      const st = await fs.stat(lrc);
      if (st.isFile() && st.size <= 2 * 1024 * 1024) lyrics = { path: lrc, size: st.size };
    } catch {
      /* no lyrics file */
    }
    out.push({
      path: t.sourcePath,
      size,
      song: { title: t.title, artist: t.artist, album: t.album ?? '', durationSec: t.durationSeconds === undefined ? undefined : Math.round(t.durationSeconds) },
      ...(lyrics !== undefined && { lyricsPath: lyrics.path, lyricsSize: lyrics.size }),
    });
  }
  return out;
}

export async function openSource(file: string): Promise<UploadSource> {
  const size = (await fs.stat(file)).size;
  return {
    size,
    async read(offset, length) {
      const handle = await fs.open(file, 'r');
      try {
        const buffer = Buffer.alloc(Math.min(length, Math.max(0, size - offset)));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
        return buffer.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    },
  };
}

export async function pathExists(file: string): Promise<boolean> {
  try {
    await fs.lstat(file);
    return true;
  } catch {
    return false;
  }
}

/** Writes `<name>.partial`, then commits by COPYING to the final name with COPYFILE_EXCL: an existing file can never be replaced. */
export async function createDownloadTarget(destination: string): Promise<DownloadTarget> {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  const partial = `${destination}.partial`;
  const handle = await fs.open(partial, 'w');
  const sha = createHash('sha256');
  let size = 0;
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await handle.close();
  };
  return {
    async write(chunk) {
      await handle.write(chunk);
      sha.update(chunk);
      size += chunk.byteLength;
    },
    async finish() {
      await close();
      return { sha256: sha.digest('hex'), size };
    },
    async commit() {
      await close();
      await fs.copyFile(partial, destination, constants.COPYFILE_EXCL);
      await fs.rm(partial, { force: true });
    },
    async abort() {
      await close().catch(() => undefined);
      await fs.rm(partial, { force: true });
    },
  };
}

/** The refresh token's file: encrypted by the OS (safeStorage) before it is written. */
export function createTokenFile(file: string): FilePort {
  return {
    async read() {
      try {
        return new Uint8Array(await fs.readFile(file));
      } catch {
        return undefined;
      }
    },
    async write(data) {
      const tmp = `${file}.partial`;
      await fs.writeFile(tmp, data, { mode: 0o600 });
      await fs.rename(tmp, file);
    },
    async remove() {
      await fs.rm(file, { force: true });
    },
  };
}

/** Adapts Electron's safeStorage (passed in, so this file stays free of Electron imports). */
export function secureStoreOf(storage: { isEncryptionAvailable(): boolean; encryptString(s: string): Buffer; decryptString(b: Buffer): string }): SecureStore {
  return { isAvailable: () => storage.isEncryptionAvailable(), encrypt: (s) => storage.encryptString(s), decrypt: (d) => storage.decryptString(Buffer.from(d)) };
}
