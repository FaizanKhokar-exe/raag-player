/**
 * Cloud backup core (v0.31.0), part 1: the MANIFEST - the list of what a backup holds. Pure data and pure functions: no network,
 * no disk, so every rule here is unit-tested. Items are identified by CONTENT (sha-256), never by path, so the same song is the same
 * item on every computer and a rename or a different folder layout never creates a duplicate.
 */

export type BackupItemKind = 'audio' | 'lyrics' | 'artwork';

export interface SongIdentity {
  readonly title: string;
  readonly artist: string;
  readonly album: string;
  readonly durationSec: number | undefined;
}

export interface BackupItem {
  /** Stable id = the content hash. */
  readonly id: string;
  readonly kind: BackupItemKind;
  /** sha-256 of the file bytes, lowercase hex. */
  readonly hash: string;
  readonly size: number;
  /** File name only (never a full path: the cloud copy must not leak or depend on a folder layout). */
  readonly fileName: string;
  /** Present for audio. */
  readonly song?: SongIdentity;
  /** For lyrics / artwork: the audio item they belong to (its hash). */
  readonly forSong?: string;
  /** Id of the uploaded copy in the cloud, set only AFTER the upload was verified. */
  readonly remoteId?: string;
  readonly uploadedAtMs?: number;
}

export interface Manifest {
  readonly version: 1;
  readonly deviceName: string;
  readonly updatedAtMs: number;
  readonly items: readonly BackupItem[];
  /** The library database / preferences snapshots (hash of the uploaded bytes + cloud id). */
  readonly library?: { readonly hash: string; readonly remoteId: string; readonly uploadedAtMs: number };
  readonly settings?: { readonly hash: string; readonly remoteId: string; readonly uploadedAtMs: number };
}

export const EMPTY_MANIFEST = (deviceName: string, nowMs: number): Manifest => ({ version: 1, deviceName, updatedAtMs: nowMs, items: [] });

const HASH = /^[0-9a-f]{64}$/;
const KINDS: readonly BackupItemKind[] = ['audio', 'lyrics', 'artwork'];

/** Reads a manifest that came from the cloud. Anything malformed is dropped (never trusted); `undefined` when it is not a manifest at all. */
export function parseManifest(raw: unknown): Manifest | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const m = raw as Record<string, unknown>;
  if (m['version'] !== 1 || !Array.isArray(m['items'])) return undefined;
  const items: BackupItem[] = [];
  const seen = new Set<string>();
  for (const entry of m['items'] as unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const kind = e['kind'];
    const hash = e['hash'];
    const size = e['size'];
    const fileName = e['fileName'];
    if (typeof hash !== 'string' || !HASH.test(hash) || typeof size !== 'number' || !(size >= 0) || !Number.isFinite(size)) continue;
    if (typeof kind !== 'string' || !KINDS.includes(kind as BackupItemKind) || typeof fileName !== 'string' || fileName === '') continue;
    const key = `${kind}:${hash}:${typeof e['forSong'] === 'string' ? e['forSong'] : ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const song = e['song'] as Record<string, unknown> | undefined;
    items.push({
      id: hash, kind: kind as BackupItemKind, hash, size, fileName: fileName.slice(0, 255),
      ...(typeof song === 'object' && song !== null && { song: { title: str(song['title']), artist: str(song['artist']), album: str(song['album']), durationSec: typeof song['durationSec'] === 'number' && Number.isFinite(song['durationSec']) ? song['durationSec'] : undefined } }),
      ...(typeof e['forSong'] === 'string' && HASH.test(e['forSong']) && { forSong: e['forSong'] }),
      ...(typeof e['remoteId'] === 'string' && e['remoteId'] !== '' && { remoteId: e['remoteId'] }),
      ...(typeof e['uploadedAtMs'] === 'number' && { uploadedAtMs: e['uploadedAtMs'] }),
    });
  }
  const snap = (v: unknown): Manifest['library'] => {
    if (typeof v !== 'object' || v === null) return undefined;
    const s = v as Record<string, unknown>;
    return typeof s['hash'] === 'string' && HASH.test(s['hash']) && typeof s['remoteId'] === 'string' && s['remoteId'] !== '' && typeof s['uploadedAtMs'] === 'number'
      ? { hash: s['hash'], remoteId: s['remoteId'], uploadedAtMs: s['uploadedAtMs'] }
      : undefined;
  };
  const library = snap(m['library']);
  const settings = snap(m['settings']);
  return {
    version: 1,
    deviceName: str(m['deviceName']).slice(0, 80) || 'Unknown device',
    updatedAtMs: typeof m['updatedAtMs'] === 'number' && Number.isFinite(m['updatedAtMs']) ? m['updatedAtMs'] : 0,
    items,
    ...(library !== undefined && { library }),
    ...(settings !== undefined && { settings }),
  };
}
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Records one VERIFIED upload. Returns a new manifest; the old one is untouched (a failed write must not leave a half-updated manifest behind). */
export function withUploaded(manifest: Manifest, item: BackupItem, remoteId: string, nowMs: number): Manifest {
  const done: BackupItem = { ...item, remoteId, uploadedAtMs: nowMs };
  const others = manifest.items.filter((i) => !(i.kind === item.kind && i.hash === item.hash && i.forSong === item.forSong));
  return { ...manifest, updatedAtMs: nowMs, items: [...others, done] };
}

/** What is already in the cloud, by kind+hash(+song): the set the incremental planner checks. */
export const uploadedKey = (item: Pick<BackupItem, 'kind' | 'hash' | 'forSong'>): string => `${item.kind}:${item.hash}:${item.forSong ?? ''}`;

/** The bytes the cloud copy takes up (for "storage used" and the large-upload warning). */
export const totalBytes = (items: readonly Pick<BackupItem, 'size'>[]): number => items.reduce((sum, i) => sum + i.size, 0);
