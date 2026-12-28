import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { CATEGORIES, LIMITS, ORIGINAL, PRESETS, presetById, type NumericKey, type SoundLabPreset } from '../audio/soundlab.js';
import { Artwork } from '../nowplaying/Artwork.js';
import { usePlaybackStore } from '../playback/PlaybackStoreProvider.js';
import { Icon } from '../theme/Icon.js';
import { SpatialPanel } from './SpatialPanel.js';
import { usePrefs, useServices } from './services.js';

/**
 * SoundLab (v0.31.0): a slide-out panel for real-time audio transformations. It lives above everything (main window, Now Playing,
 * fullscreen lyrics), never navigates, never touches the playback position or the lyrics clock, and pushes the Now Playing stage
 * aside instead of covering it (see `data-soundlab-open` on the root element).
 */

interface SliderSpec {
  readonly key: NumericKey;
  readonly label: string;
  readonly step: number;
  readonly show: (value: number) => string;
}
const pct = (v: number): string => `${Math.round(v * 100)}%`;
const SLIDERS: readonly SliderSpec[] = [
  { key: 'speed', label: 'Speed', step: 0.05, show: (v) => `${v.toFixed(2)}×` },
  { key: 'pitch', label: 'Pitch', step: 0.5, show: (v) => `${v > 0 ? '+' : ''}${v} st` },
  { key: 'reverb', label: 'Reverb', step: 0.05, show: pct },
  { key: 'reverbDecay', label: 'Reverb length', step: 0.1, show: (v) => `${v.toFixed(1)} s` },
  { key: 'echo', label: 'Echo', step: 0.05, show: pct },
  { key: 'echoDelay', label: 'Echo delay', step: 0.01, show: (v) => `${Math.round(v * 1000)} ms` },
  { key: 'echoFeedback', label: 'Echo repeats', step: 0.05, show: pct },
  { key: 'bass', label: 'Bass', step: 1, show: (v) => `${v > 0 ? '+' : ''}${v} dB` },
  { key: 'treble', label: 'Treble', step: 1, show: (v) => `${v > 0 ? '+' : ''}${v} dB` },
  { key: 'vocal', label: 'Vocals', step: 1, show: (v) => `${v > 0 ? '+' : ''}${v} dB` },
  { key: 'lowpass', label: 'Muffle (cut highs above)', step: 100, show: (v) => (v >= 19_999 ? 'off' : `${Math.round(v)} Hz`) },
  { key: 'width', label: 'Stereo width', step: 0.05, show: pct },
  { key: 'panSpeed', label: 'Pan speed', step: 0.05, show: (v) => (v === 0 ? 'off' : `${v.toFixed(2)} Hz`) },
  { key: 'distortion', label: 'Distortion', step: 0.05, show: pct },
  { key: 'vinyl', label: 'Vinyl noise', step: 0.05, show: pct },
  { key: 'wet', label: 'Wet / dry', step: 0.05, show: pct },
];

export function SoundLabPanel() {
  const { soundLab, ui } = useServices();
  const open = useStore(soundLab, (s) => s.open);
  const presetId = useStore(soundLab, (s) => s.presetId);
  const params = useStore(soundLab, (s) => s.params);
  const active = useStore(soundLab, (s) => s.active);
  const custom = usePrefs((s) => s.soundLabCustom);
  const track = usePlaybackStore((s) => s.session?.current?.track);
  const [query, setQuery] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<string | undefined>(undefined);
  const root = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  // The Now Playing stage makes room while the panel is open; the flag lives on <html> so the stylesheet can react to it.
  useEffect(() => {
    document.documentElement.toggleAttribute('data-soundlab-open', open);
    return () => document.documentElement.removeAttribute('data-soundlab-open');
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || ui.getState().modal !== undefined) return;
      event.stopPropagation();
      event.preventDefault();
      soundLab.getState().setOpen(false);
    };
    window.addEventListener('keydown', onKey, true); // before the app's own Escape handling: the panel closes first
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, soundLab, ui]);
  useEffect(() => {
    if (open) {
      scroller.current?.scrollTo({ top: 0 });
      root.current?.focus({ preventScroll: true }); // not the search box: the X shortcut must still close the panel
    }
  }, [open]);

  const current: { name: string; blurb: string } = useMemo(() => {
    const builtIn = presetById(presetId);
    if (builtIn !== undefined) return { name: builtIn.name, blurb: builtIn.blurb };
    const mine = custom.find((p) => p.id === presetId);
    return { name: mine?.name ?? 'Custom mix', blurb: mine === undefined ? 'Your own settings.' : 'Your saved preset.' };
  }, [presetId, custom]);

  const needle = query.trim().toLowerCase();
  const matches = (p: { name: string; blurb?: string }): boolean => needle === '' || p.name.toLowerCase().includes(needle) || (p.blurb ?? '').toLowerCase().includes(needle);
  const grouped = CATEGORIES.map((category) => ({ category, items: PRESETS.filter((p) => p.category === category && matches(p)) })).filter((g) => g.items.length > 0);
  const mine = custom.filter(matches);

  const choose = (preset: SoundLabPreset): void => soundLab.getState().applyPreset(preset.id);
  const save = (): void => {
    if (soundLab.getState().saveCustom(name)) {
      setName('');
      setSaving(false);
    }
  };

  return (
    <aside ref={root} tabIndex={-1} className="nx-soundlab" data-open={open ? 'true' : 'false'} inert={!open || undefined} aria-label="SoundLab" aria-hidden={!open} data-testid="soundlab-panel" role="dialog">
      <header className="nx-soundlab-head">
        <span className="nx-soundlab-title"><Icon name="sparkles" size={18} /> SoundLab</span>
        <span className="nx-soundlab-state" data-on={active ? 'true' : 'false'} data-testid="soundlab-state">{active ? current.name : 'Original'}</span>
        <button type="button" className="nx-icon-btn" aria-label="Close SoundLab" data-testid="soundlab-close" onClick={() => soundLab.getState().setOpen(false)}><Icon name="close" size={18} /></button>
      </header>

      <div className="nx-soundlab-song">
        <div className="nx-soundlab-art"><Artwork size="100%" title={track?.title} seed={track?.album ?? track?.title} /></div>
        <div className="nx-soundlab-song-text">
          <span className="nx-ellipsis nx-text" dir="auto" data-testid="soundlab-song">{track?.title ?? 'Nothing playing'}</span>
          <span className="nx-ellipsis nx-faint" dir="auto">{track?.artist ?? 'Play a song to hear the effect'}</span>
        </div>
      </div>

      <div className="nx-soundlab-bar">
        <input type="search" className="nx-soundlab-search" placeholder="Search effects…" aria-label="Search effects" value={query} data-testid="soundlab-search" onChange={(event) => setQuery(event.target.value)} />
        <button type="button" className="nx-pill" disabled={!active} data-testid="soundlab-reset" onClick={() => soundLab.getState().reset()}>Reset to Original</button>
      </div>

      <div className="nx-soundlab-scroll" ref={scroller}>
        {mine.length > 0 && (
          <section aria-label="My presets" className="nx-soundlab-sec" style={{ ['--i' as string]: 0 }}>
            <h3>My presets</h3>
            <div className="nx-soundlab-grid">
              {mine.map((p) => (
                <div key={p.id} className="nx-soundlab-mine">
                  {renaming === p.id ? (
                    <input className="nx-soundlab-search" autoFocus defaultValue={p.name} aria-label="Preset name" data-testid="soundlab-rename-input" maxLength={28}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') { soundLab.getState().renameCustom(p.id, event.currentTarget.value); setRenaming(undefined); }
                        if (event.key === 'Escape') { event.stopPropagation(); setRenaming(undefined); }
                      }}
                      onBlur={(event) => { soundLab.getState().renameCustom(p.id, event.currentTarget.value); setRenaming(undefined); }} />
                  ) : (
                    <button type="button" className="nx-soundlab-card" aria-pressed={presetId === p.id} data-testid="soundlab-custom" onClick={() => soundLab.getState().applyPreset(p.id)}>{p.name}</button>
                  )}
                  <button type="button" className="nx-icon-btn" aria-label={`Rename ${p.name}`} onClick={() => setRenaming(p.id)}><Icon name="edit" size={15} /></button>
                  <button type="button" className="nx-icon-btn" aria-label={`Delete ${p.name}`} data-testid="soundlab-custom-delete" onClick={() => soundLab.getState().deleteCustom(p.id)}><Icon name="trash" size={15} /></button>
                </div>
              ))}
            </div>
          </section>
        )}
        {grouped.map(({ category, items }, index) => (
          <section key={category} aria-label={category} className="nx-soundlab-sec" style={{ ['--i' as string]: index + 1 }}>
            <h3>{category}</h3>
            <div className="nx-soundlab-grid">
              {items.map((p) => (
                <button key={p.id} type="button" className="nx-soundlab-card" aria-pressed={presetId === p.id} title={p.blurb} data-testid={`soundlab-preset-${p.id}`} onClick={() => choose(p)}>{p.name}</button>
              ))}
            </div>
          </section>
        ))}
        {grouped.length === 0 && mine.length === 0 && <p className="nx-faint" data-testid="soundlab-none">No effect matches “{query}”.</p>}

        <section aria-label="8D audio" className="nx-soundlab-sec" style={{ ['--i' as string]: 8 }} data-testid="soundlab-8d-section">
          <h3>8D audio</h3>
          <SpatialPanel />
        </section>

        <section aria-label="Custom effect" className="nx-soundlab-sec" style={{ ['--i' as string]: 9 }}>
          <button type="button" className="nx-soundlab-adv" aria-expanded={advanced} data-testid="soundlab-advanced" onClick={() => setAdvanced((v) => !v)}>
            <Icon name={advanced ? 'chevronUp' : 'chevronDown'} size={16} /> Advanced settings
          </button>
          {advanced && (
            <div className="nx-soundlab-sliders" data-testid="soundlab-sliders">
              <label className="nx-soundlab-row nx-soundlab-check">
                <span>Keep pitch when speed changes</span>
                <button type="button" role="switch" aria-checked={params.keepPitch} aria-label="Keep pitch when speed changes" className="nx-switch" data-testid="soundlab-keeppitch" onClick={() => soundLab.getState().setParam('keepPitch', !params.keepPitch)} />
              </label>
              {SLIDERS.map((s) => (
                <label key={s.key} className="nx-soundlab-row">
                  <span>{s.label} <output>{s.show(params[s.key])}</output></span>
                  <input type="range" min={LIMITS[s.key].min} max={LIMITS[s.key].max} step={s.step} value={params[s.key]} aria-label={s.label} data-testid={`soundlab-slider-${s.key}`}
                    onChange={(event) => soundLab.getState().setParam(s.key, Number(event.target.value))} />
                </label>
              ))}
              <div className="nx-soundlab-save">
                {saving ? (
                  <>
                    <input className="nx-soundlab-search" autoFocus placeholder="Name this preset" maxLength={28} value={name} aria-label="Preset name" data-testid="soundlab-save-name"
                      onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') save(); if (event.key === 'Escape') { event.stopPropagation(); setSaving(false); } }} />
                    <button type="button" className="nx-pill" data-testid="soundlab-save-ok" disabled={name.trim() === ''} onClick={save}>Save</button>
                  </>
                ) : (
                  <button type="button" className="nx-pill" data-testid="soundlab-save" disabled={!active} onClick={() => setSaving(true)}>Save as my preset…</button>
                )}
                <button type="button" className="nx-pill" data-testid="soundlab-defaults" onClick={() => soundLab.getState().restoreDefaults()}>Restore defaults</button>
              </div>
            </div>
          )}
        </section>
        <p className="nx-faint nx-soundlab-note">Effects are applied while playing. Your music files are never changed. {ORIGINAL.speed === 1 ? '' : ''}</p>
      </div>
    </aside>
  );
}
