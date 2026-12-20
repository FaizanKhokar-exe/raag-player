import { useEffect, useState } from 'react';

/** The slice of the browser's Battery Status API that is used (Chromium / Electron). */
interface BatteryManagerLike extends EventTarget {
  readonly level: number;
  readonly charging: boolean;
}
type BatteryNavigator = Navigator & { getBattery?: () => Promise<BatteryManagerLike> };

export interface BatteryState {
  /** 0-100. */
  readonly percent: number;
  readonly charging: boolean;
}

/** The current time, refreshed right on the minute. */
export function useClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = (): void => {
      const next = new Date();
      setNow(next);
      timer = setTimeout(tick, 60_000 - (next.getSeconds() * 1000 + next.getMilliseconds()) + 50);
    };
    tick();
    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  }, []);
  return now;
}

/** The battery of this computer, or `undefined` when there is none (a desktop PC) or the system does not report it. Read-only, nothing leaves the device. */
export function useBattery(): BatteryState | undefined {
  const [battery, setBattery] = useState<BatteryState | undefined>(undefined);
  useEffect(() => {
    const getBattery = (navigator as BatteryNavigator).getBattery;
    if (typeof getBattery !== 'function') return;
    let cancelled = false;
    let manager: BatteryManagerLike | undefined;
    const read = (): void => {
      if (manager === undefined || cancelled) return;
      // A desktop reports level 1, charging, and never changes: treated as "no battery" by the caller only if it never leaves that state.
      setBattery({ percent: Math.round(manager.level * 100), charging: manager.charging });
    };
    getBattery.call(navigator).then(
      (result) => {
        if (cancelled) return;
        manager = result;
        read();
        result.addEventListener('levelchange', read);
        result.addEventListener('chargingchange', read);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
      manager?.removeEventListener('levelchange', read);
      manager?.removeEventListener('chargingchange', read);
    };
  }, []);
  return battery;
}
