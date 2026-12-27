import { totalBytes, uploadedKey, type BackupItem, type Manifest } from './manifest.js';

/**
 * Cloud backup core, part 2: the INCREMENTAL plan - what must be uploaded to bring the cloud copy up to date.
 *
 * Rules (each one is tested):
 *  - Content decides. A file whose hash is already uploaded is skipped even if it was renamed or moved.
 *  - A changed file has a new hash, so it is a NEW item; the old cloud copy stays (nothing existing is ever overwritten).
 *  - A file that disappeared locally is NEVER deleted from the cloud (this is a backup, not a sync).
 *  - An upload counts only once it was verified (`withUploaded`); an interrupted run simply plans the same item again.
 */

export interface IncrementalPlan {
  readonly upload: readonly BackupItem[];
  readonly alreadyBacked: number;
  readonly uploadBytes: number;
  /** In the cloud but no longer on this computer: kept, reported. */
  readonly keptOnly: number;
  /** True when the upload is big enough to warn first (default 2 GiB). */
  readonly largeUpload: boolean;
}

export const LARGE_UPLOAD_BYTES = 2 * 1024 ** 3;

export function planIncremental(local: readonly BackupItem[], manifest: Manifest | undefined, largeBytes = LARGE_UPLOAD_BYTES): IncrementalPlan {
  const have = new Map<string, BackupItem>();
  for (const item of manifest?.items ?? []) if (item.remoteId !== undefined) have.set(uploadedKey(item), item);
  const seen = new Set<string>();
  const upload: BackupItem[] = [];
  let already = 0;
  for (const item of local) {
    const key = uploadedKey(item);
    if (seen.has(key)) continue; // the same content twice on this computer is uploaded once
    seen.add(key);
    if (have.has(key)) already += 1;
    else upload.push(item);
  }
  // Audio first, then lyrics / artwork: a restore that is cut short still has the songs.
  const order = { audio: 0, lyrics: 1, artwork: 2 } as const;
  upload.sort((a, b) => order[a.kind] - order[b.kind] || a.fileName.localeCompare(b.fileName));
  let keptOnly = 0;
  for (const key of have.keys()) if (!seen.has(key)) keptOnly += 1;
  const uploadBytes = totalBytes(upload);
  return { upload, alreadyBacked: already, uploadBytes, keptOnly, largeUpload: uploadBytes >= largeBytes };
}
