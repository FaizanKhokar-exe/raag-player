import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ThumbnailSizeDto } from '@raag/shared';
import { GeneratedCover } from '../theme/GeneratedCover.js';
import type { ThumbnailState } from '../media/thumbnail-cache.js';
import { useServices } from './services.js';

/**
 * A cover for a track (album / artist / playlist covers are the cover of one of their tracks). The picture is fetched
 * only when the element is about to scroll into view and shared through the thumbnail cache; until it arrives - or when
 * the track has none, or the image fails to decode - a deterministic generated cover fills the space, so a grid never
 * shows empty boxes. `seed` keeps that fallback stable per album / artist.
 */
type CoverProps = { trackId: string | undefined; seed: string; size?: ThumbnailSizeDto; round?: boolean; className?: string; label?: string; hold?: boolean };

export function Cover(props: CoverProps) {
  const { thumbnails } = useServices();
  // A cover attached by hand (or a library change) clears the cache: every cover on screen asks again.
  const revision = useSyncExternalStore(thumbnails.subscribe, thumbnails.revision);
  // Keyed by what is shown, so a recycled row starts fresh instead of resetting state inside an effect.
  // `hold` (the player bar): the picture of the previous song stays until the next one has arrived, so no placeholder flashes between songs.
  const [shown, setShown] = useState<string | undefined>(undefined);
  return <CoverInner key={`${props.trackId ?? ''}|${props.size ?? 'sm'}|${revision}`} {...props} previous={props.hold === true ? shown : undefined} onShown={props.hold === true ? setShown : undefined} />;
}

function CoverInner({ trackId, seed, size = 'sm', round = false, className, label, previous, onShown }: CoverProps & { previous?: string | undefined; onShown?: ((url: string | undefined) => void) | undefined }) {
  const { thumbnails } = useServices();
  const host = useRef<HTMLDivElement | null>(null);
  const [state, setState] = useState<ThumbnailState | undefined>(() => (trackId === undefined ? { status: 'none' } : thumbnails.peek(trackId, size)));
  const [broken, setBroken] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (trackId === undefined || thumbnails.peek(trackId, size) !== undefined) return;
    const element = host.current;
    let stop: (() => void) | undefined;
    const start = (): void => {
      stop ??= thumbnails.want(trackId, size, (result) => setState(result));
    };
    if (element === null || typeof IntersectionObserver === 'undefined') {
      start();
      return () => stop?.();
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          start();
          observer.disconnect();
        }
      },
      { rootMargin: '240px' },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      stop?.();
    };
  }, [thumbnails, trackId, size]);

  const url = state?.status === 'found' && state.url !== broken ? state.url : undefined;
  const loading = state === undefined;
  useEffect(() => {
    if (onShown === undefined) return;
    if (url !== undefined) onShown(url);
    else if (!loading) onShown(undefined);
  }, [onShown, url, loading]);
  const heldUrl = url === undefined && loading ? previous : undefined;
  return (
    <div ref={host} className={`nx-cover${round ? ' nx-cover--round' : ''}${className === undefined ? '' : ` ${className}`}`} data-testid="cover" data-state={url === undefined ? (state === undefined ? 'loading' : 'fallback') : 'image'}>
      {heldUrl !== undefined ? <img src={heldUrl} alt={label ?? ''} draggable={false} decoding="async" /> : url === undefined ? <GeneratedCover seed={seed} rounded={0} /> : <img key={url} src={url} alt={label ?? ''} draggable={false} decoding="async" onError={() => setBroken(url)} />}
    </div>
  );
}

/**
 * A playlist's cover: a small stack of its songs' covers fanned over a gradient that belongs to the playlist (the same playlist always
 * gets the same colours). The first song is the front card, so the cover reads as one picture instead of four fighting for room.
 * One distinct cover fills the space; none shows the gradient with the playlist's first letter.
 */
export function PlaylistCover({ trackIds, seed, name, size = 'sm' }: { trackIds: readonly string[]; seed: string; name: string; size?: ThumbnailSizeDto }) {
  const ids = trackIds.slice(0, 3);
  if (ids.length === 1) return <Cover trackId={ids[0]} seed={seed} size={size} />;
  if (ids.length === 0) {
    const initial = Array.from(name.trim())[0]?.toUpperCase() ?? '♪';
    return (
      <div className="nx-cover nx-pl-cover" data-testid="playlist-cover" data-count="0">
        <GeneratedCover seed={seed} rounded={0} />
        <span className="nx-pl-initial" aria-hidden="true">{initial}</span>
      </div>
    );
  }
  const slots = ids.length === 2 ? (['back', 'front'] as const) : (['back', 'mid', 'front'] as const);
  const ordered = [...ids].reverse(); // the first song is the front card
  return (
    <div className="nx-cover nx-pl-cover" data-testid="playlist-cover" data-count={ids.length}>
      <GeneratedCover seed={seed} rounded={0} />
      {slots.map((slot, index) => {
        const id = ordered[index];
        return id === undefined ? null : (
          <div key={`${slot}-${id}`} className={`nx-pl-card nx-pl-card--${slot}`}>
            <Cover trackId={id} seed={`${seed}${index}`} size="sm" className="nx-pl-card-cover" />
          </div>
        );
      })}
    </div>
  );
}
