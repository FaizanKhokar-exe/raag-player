import { identityKey } from './restore.js';
import type { SongIdentity } from './manifest.js';

/**
 * Playlists and favorites in a form that survives a move to another computer: songs are described by WHAT they are (title, artist,
 * album, length), not by this computer's track ids or paths. Restoring MERGES: a playlist with the same name gets only the missing
 * songs, nothing is removed, nothing is duplicated.
 */
export interface PortablePlaylist {
  readonly name: string;
  readonly songs: readonly SongIdentity[];
}
export interface PortableCollections {
  readonly version: 1;
  readonly playlists: readonly PortablePlaylist[];
  readonly favorites: readonly SongIdentity[];
}
export const EMPTY_COLLECTIONS: PortableCollections = { version: 1, playlists: [], favorites: [] };

const str = (v: unknown, max = 300): string => (typeof v === 'string' ? v.slice(0, max) : '');
function song(raw: unknown): SongIdentity | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const s = raw as Record<string, unknown>;
  const title = str(s['title']);
  if (title === '') return undefined;
  return { title, artist: str(s['artist']), album: str(s['album']), durationSec: typeof s['durationSec'] === 'number' && Number.isFinite(s['durationSec']) ? s['durationSec'] : undefined };
}

/** Reads a snapshot that came from the cloud (never trusted): bad entries dropped, sizes bounded. */
export function parseCollections(raw: unknown): PortableCollections | undefined {
  if (typeof raw !== 'object' || raw === null || (raw as Record<string, unknown>)['version'] !== 1) return undefined;
  const r = raw as Record<string, unknown>;
  const songs = (v: unknown, cap: number): SongIdentity[] => (Array.isArray(v) ? v.slice(0, cap).flatMap((x) => song(x) ?? []) : []);
  const playlists = (Array.isArray(r['playlists']) ? (r['playlists'] as unknown[]).slice(0, 500) : []).flatMap((p) => {
    if (typeof p !== 'object' || p === null) return [];
    const name = str((p as Record<string, unknown>)['name'], 120).trim();
    return name === '' ? [] : [{ name, songs: songs((p as Record<string, unknown>)['songs'], 20_000) }];
  });
  return { version: 1, playlists, favorites: songs(r['favorites'], 100_000) };
}

export interface LocalTrackRef extends SongIdentity {
  readonly id: string;
}
export interface LocalPlaylistRef {
  readonly id: string;
  readonly name: string;
  readonly trackIds: readonly string[];
}

export interface CollectionsMergePlan {
  readonly createPlaylists: readonly { readonly name: string; readonly trackIds: readonly string[] }[];
  readonly addToPlaylists: readonly { readonly playlistId: string; readonly name: string; readonly trackIds: readonly string[] }[];
  readonly favoriteIds: readonly string[];
  /** Songs in the backup that are not in this library (yet): skipped, counted. */
  readonly unmatched: number;
}

const LENGTH_TOLERANCE = 2;

export function planCollectionsMerge(snapshot: PortableCollections, tracks: readonly LocalTrackRef[], playlists: readonly LocalPlaylistRef[], favoriteIds: readonly string[]): CollectionsMergePlan {
  const byIdentity = new Map<string, LocalTrackRef[]>();
  for (const t of tracks) byIdentity.set(identityKey(t), [...(byIdentity.get(identityKey(t)) ?? []), t]);
  const find = (s: SongIdentity): string | undefined =>
    (byIdentity.get(identityKey(s)) ?? []).find((t) => t.durationSec === undefined || s.durationSec === undefined || Math.abs(t.durationSec - s.durationSec) <= LENGTH_TOLERANCE)?.id;
  let unmatched = 0;
  const resolve = (songs: readonly SongIdentity[]): string[] => {
    const ids: string[] = [];
    for (const s of songs) {
      const id = find(s);
      if (id === undefined) unmatched += 1;
      else if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  };
  const create: { name: string; trackIds: string[] }[] = [];
  const add: { playlistId: string; name: string; trackIds: string[] }[] = [];
  for (const p of snapshot.playlists) {
    const ids = resolve(p.songs);
    const existing = playlists.find((l) => l.name.trim().toLowerCase() === p.name.trim().toLowerCase());
    if (existing === undefined) {
      if (ids.length > 0 || p.songs.length === 0) create.push({ name: p.name, trackIds: ids });
    } else {
      const missing = ids.filter((id) => !existing.trackIds.includes(id));
      if (missing.length > 0) add.push({ playlistId: existing.id, name: existing.name, trackIds: missing });
    }
  }
  const have = new Set(favoriteIds);
  return { createPlaylists: create, addToPlaylists: add, favoriteIds: resolve(snapshot.favorites).filter((id) => !have.has(id)), unmatched };
}
