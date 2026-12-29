import { usePrefs, useServices } from './services.js';

/** 8D audio: the song circles around your head, live, on whatever is playing. A plain on/off. Made for headphones and earbuds. */
export function SpatialPanel({ testIdPrefix = 'spatial' }: { testIdPrefix?: string }) {
  const { prefs } = useServices();
  const enabled = usePrefs((s) => s.spatial.enabled);
  return (
    <div className="nx-spatial" data-testid={`${testIdPrefix}-panel`}>
      <div className="nx-eq-head">
        <span className="nx-muted">The song circles around your head, live. Use headphones or earbuds: on speakers it just sounds odd.</span>
        <button type="button" role="switch" aria-checked={enabled} aria-label="8D audio" className="nx-switch" data-testid={`${testIdPrefix}-switch`} onClick={() => prefs.getState().setSpatial({ enabled: !enabled })} />
      </div>
    </div>
  );
}
