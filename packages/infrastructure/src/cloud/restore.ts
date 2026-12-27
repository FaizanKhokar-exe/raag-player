import { totalBytes, type BackupItem, type Manifest, type SongIdentity } from './manifest.js';

/**
 * Cloud backup core, part 3: SMART MERGE RESTORE - what to do when a backup meets the library that is already on this computer.
 * Songs are matched by CONTENT first (hash) and by identity second (title + artist + album + length), never by path. Nothing is
 * decided silently: the result is a preview the person confirms, differing versions are CONFLICTS (never overwritten), and
 * nothing local is ever deleted.
 */

export interface LocalSong {
  /** Hash of the file when known (null when not computed yet). */
  readonly hash: string | undefined;
  readonly song: SongIdentity;
  /** Hashes of the lyrics / cover this computer already has for the song. */
  readonly lyricsHash?: string;
  readonly path: string;
}

export interface RestoreConflict {
  readonly remote: BackupItem;
  readonly localPath: string;
  readonly reason: 'different-version';
}

export interface RestorePlan {
  /** Songs the cloud has and this computer lacks. */
  readonly download: readonly BackupItem[];
  /** Same file already here (by content, or by identity with the same hash). */
  readonly alreadyPresent: readonly BackupItem[];
  /** The cloud holds the same content more than once; only one is used. */
  readonly duplicates: number;
  /** Same song (identity) but a different file: the person chooses; nothing is replaced automatically. */
  readonly conflicts: readonly RestoreConflict[];
  readonly lyricsToRestore: readonly BackupItem[];
  readonly lyricsConflicts: readonly RestoreConflict[];
  readonly artworkToRestore: readonly BackupItem[];
  readonly downloadBytes: number;
  readonly hasSettings: boolean;
  readonly hasLibrary: boolean;
}

const norm = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const LENGTH_TOLERANCE_SEC = 2;

export const identityKey = (s: SongIdentity): string => `${norm(s.title)}|${norm(s.artist)}|${norm(s.album)}`;

function sameLength(a: number | undefined, b: number | undefined): boolean {
  return a === undefined || b === undefined || Math.abs(a - b) <= LENGTH_TOLERANCE_SEC;
}

export function planRestore(remote: Manifest, local: readonly LocalSong[]): RestorePlan {
  const localByHash = new Map<string, LocalSong>();
  const localByIdentity = new Map<string, LocalSong[]>();
  for (const l of local) {
    if (l.hash !== undefined) localByHash.set(l.hash, l);
    const key = identityKey(l.song);
    localByIdentity.set(key, [...(localByIdentity.get(key) ?? []), l]);
  }

  const download: BackupItem[] = [];
  const alreadyPresent: BackupItem[] = [];
  const conflicts: RestoreConflict[] = [];
  const seenAudio = new Set<string>();
  let duplicates = 0;
  const present = new Set<string>(); // remote audio hashes that will exist locally after the restore

  for (const item of remote.items.filter((i) => i.kind === 'audio')) {
    if (seenAudio.has(item.hash)) {
      duplicates += 1;
      continue;
    }
    seenAudio.add(item.hash);
    if (localByHash.has(item.hash)) {
      alreadyPresent.push(item);
      present.add(item.hash);
      continue;
    }
    const same = item.song === undefined ? undefined : (localByIdentity.get(identityKey(item.song)) ?? []).find((l) => sameLength(l.song.durationSec, item.song?.durationSec));
    if (same !== undefined) {
      conflicts.push({ remote: item, localPath: same.path, reason: 'different-version' });
      continue; // the local one stays; the person decides (keep mine / keep both)
    }
    download.push(item);
    present.add(item.hash);
  }

  const lyricsToRestore: BackupItem[] = [];
  const lyricsConflicts: RestoreConflict[] = [];
  const artworkToRestore: BackupItem[] = [];
  const localLyricsFor = (songHash: string): LocalSong | undefined => {
    const direct = localByHash.get(songHash);
    if (direct !== undefined) return direct;
    const remoteSong = remote.items.find((i) => i.kind === 'audio' && i.hash === songHash);
    const key = remoteSong?.song === undefined ? undefined : identityKey(remoteSong.song);
    return key === undefined ? undefined : localByIdentity.get(key)?.[0];
  };
  for (const item of remote.items) {
    if (item.kind === 'audio' || item.forSong === undefined) continue;
    const owner = localLyricsFor(item.forSong);
    const songWillExist = present.has(item.forSong) || owner !== undefined;
    if (!songWillExist) continue; // a lyrics file for a song that is neither here nor coming: skipped
    if (item.kind === 'artwork') {
      artworkToRestore.push(item);
      continue;
    }
    if (owner?.lyricsHash === undefined) lyricsToRestore.push(item);
    else if (owner.lyricsHash !== item.hash) lyricsConflicts.push({ remote: item, localPath: owner.path, reason: 'different-version' }); // the person's own edit is never replaced silently
  }

  return {
    download, alreadyPresent, duplicates, conflicts, lyricsToRestore, lyricsConflicts, artworkToRestore,
    downloadBytes: totalBytes([...download, ...lyricsToRestore, ...artworkToRestore]),
    hasSettings: remote.settings !== undefined,
    hasLibrary: remote.library !== undefined,
  };
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** One safe path segment: no separators, no `..`, no Windows-reserved names, no trailing dots or spaces, bounded length. */
export function safeSegment(raw: string, fallback: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what must be removed from a file name
  let s = raw.normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').replace(/[. ]+$/, '').trim().slice(0, 100);
  if (s === '' || RESERVED.test(s.split('.')[0] ?? '')) s = fallback;
  return s;
}

/**
 * Where a restored file goes: `<root>/<artist>/<album>/<file>`, built from SEGMENTS (so a hostile name cannot climb out of `root`).
 * `exists` says whether a path is taken; a taken name gets " (restored)", " (restored 2)"... - an existing file is never overwritten.
 */
export function restoreTarget(root: string, item: Pick<BackupItem, 'fileName' | 'song'>, exists: (path: string) => boolean, separator = '/'): string {
  const artist = safeSegment(item.song?.artist ?? '', 'Unknown artist');
  const album = safeSegment(item.song?.album ?? '', 'Unknown album');
  const file = safeSegment(item.fileName, 'song');
  const dot = file.lastIndexOf('.');
  const stem = dot > 0 ? file.slice(0, dot) : file;
  const ext = dot > 0 ? file.slice(dot) : '';
  const base = [root.replace(/[\\/]+$/, ''), artist, album].join(separator);
  let candidate = `${base}${separator}${file}`;
  for (let n = 1; exists(candidate); n += 1) candidate = `${base}${separator}${stem} (restored${n > 1 ? ` ${n}` : ''})${ext}`;
  return candidate;
}
