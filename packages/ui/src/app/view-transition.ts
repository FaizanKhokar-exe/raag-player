import { flushSync } from 'react-dom';

/**
 * Runs a state change inside a browser View Transition, so the cover in the player bar glides into the big cover of Now Playing (and back)
 * instead of the page just switching. Falls back to a plain update where the browser lacks it, and whenever motion is reduced or the
 * performance mode is low. The change itself is never skipped or delayed.
 */
export function withViewTransition(update: () => void): void {
  const doc = document as Document & { startViewTransition?: (callback: () => void) => unknown };
  const root = document.documentElement;
  if (typeof doc.startViewTransition !== 'function' || root.dataset.reduceMotion === 'true' || root.dataset.perf === 'low') {
    update();
    return;
  }
  try {
    doc.startViewTransition(() => {
      flushSync(update);
    });
  } catch {
    update();
  }
}
