import { ABOUT_TEXT, BRAND_NAME, PRODUCT_NAME, TAGLINE } from '../../brand/brand.js';
import { RaagEmblem } from '../../brand/RaagEmblem.js';
import { CUSTOMIZABLE, SHORTCUT_HELP, conflictFor, isAssignableKey, keyLabel, type CustomizableId } from '../shortcuts.js';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { useStore } from 'zustand';
import type { BackupFolderStatusDto, CloudRestorePreviewDto, CloudStatusDto } from '@raag/shared';
import { EqualizerPanel } from '../EqualizerPanel.js';
import { baseName, formatBytes, plural } from '../../library/format.js';
import { useLibraryStore } from '../../library/LibraryStoreProvider.js';
import { BEAT_OFFSET_RANGE, SPEEDS, WALLPAPER_BLUR_RANGE, WALLPAPER_DIM_RANGE, type PerformanceMode, type VisualizerStyle, type LyricsAnimation, type SungLines, type LyricsAlign, type LyricsCase, type LyricsFont, type ParticleLevel } from '../../prefs/prefs-store.js';
import { Icon, type IconName } from '../../theme/Icon.js';
import { LYRICS_SIZE_RANGE, SWATCHES } from '../../theme/theme-store.js';
import type { MoodMode } from '../../theme/mood.js';
import type { OnAccentMode } from '../../theme/palette.js';
import type { IconStyle } from '../../theme/theme-store.js';
import { useCollections } from '../../collections/CollectionsStoreProvider.js';
import { useActions, addFolderAndScan } from '../actions.js';
import { PageBanner } from '../parts.js';
import { usePrefs, useServices, useUpdates } from '../services.js';

function Setting({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="nx-setting">
      <div className="nx-setting-text">
        <span className="nx-h3">{title}</span>
        {hint !== undefined && <span className="nx-muted" style={{ fontSize: 13 }}>{hint}</span>}
      </div>
      <div className="nx-setting-control">{children}</div>
    </div>
  );
}

/** Who this is: the emblem, the name, the line and what the app believes in; and a way to watch the intro again. */
function AboutSection() {
  const { updates, intro } = useServices();
  const version = useUpdates((u) => u.status.currentVersion);
  useEffect(() => { void updates.getState().refresh(); }, [updates]);
  return (
    <section className="nx-card raag-about" aria-labelledby="set-about" data-testid="about">
      <div className="raag-about-mark"><RaagEmblem size={84} tone="accent" title={BRAND_NAME} /></div>
      <h2 className="raag-about-name" id="set-about">{PRODUCT_NAME}</h2>
      <p className="raag-about-tagline">{TAGLINE}</p>
      <p className="nx-muted raag-about-text">{ABOUT_TEXT}</p>
      <p className="raag-about-version" data-testid="about-version">{version === '' ? 'Version unknown' : `Version ${version}`}</p>
      <ul className="raag-about-facts" aria-label="What RAAG Player stands for">
        <li><Icon name="lock" size={15} /> Private: no accounts, no ads, no tracking</li>
        <li><Icon name="folder" size={15} /> Plays your own files and never changes them</li>
        <li><Icon name="headphones" size={15} /> Live lyrics, equalizer and 8D audio</li>
      </ul>
      <div className="raag-about-actions"><button type="button" className="nx-btn" data-testid="replay-intro" onClick={() => intro.getState().replay()}>Watch the intro again</button></div>
      <details className="raag-about-licences">
        <summary>Open-source licences</summary>
        <p>Typefaces: Cormorant Garamond (SIL Open Font License 1.1), Sora and Inter. RAAG Player is built on Electron, React and other open-source software and is grateful to their authors.</p>
      </details>
    </section>
  );
}

/**
 * v0.30.0: backups into a folder the listener picks. If that folder is one a cloud app keeps in sync (Google Drive for desktop,
 * OneDrive, Dropbox), the backups reach the cloud too; RAAG Player itself never connects to them and holds no sign-in.
 */
function FolderBackupCard() {
  const { bridge } = useServices();
  const [status, setStatus] = useState<BackupFolderStatusDto | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    void bridge.invoke('backup:folderStatus', undefined).then((result) => {
      if (!cancelled && result.ok) setStatus(result.value);
    });
    return () => {
      cancelled = true;
    };
  }, [bridge]);
  const task = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setNote(undefined);
    try {
      await work();
    } catch {
      setNote('Something went wrong. Nothing was changed.');
    } finally {
      setBusy(false);
    }
  };
  const choose = (): Promise<void> => task(async () => {
    const result = await bridge.invoke('backup:chooseFolder', undefined);
    if (result.ok) setStatus(result.value);
    else setNote(result.error.message);
  });
  const toggle = (auto: boolean): Promise<void> => task(async () => {
    const result = await bridge.invoke('backup:setAuto', { auto });
    if (result.ok) setStatus(result.value);
    else setNote(result.error.message);
  });
  const now = (): Promise<void> => task(async () => {
    const result = await bridge.invoke('backup:runNow', undefined);
    if (!result.ok) setNote(result.error.message);
    else if (result.value.outcome === 'no-folder') setNote('Choose a folder first.');
    else setNote(`Saved ${result.value.fileName}.`);
    const fresh = await bridge.invoke('backup:folderStatus', undefined);
    if (fresh.ok) setStatus(fresh.value);
  });
  const last = status?.lastBackupAt === undefined ? 'No backup made here yet.' : `Last backup: ${new Date(status.lastBackupAt).toLocaleString()}.`;
  return (
    <section className="nx-card" aria-labelledby="set-backup-folder" data-testid="backup-folder-card">
      <h2 className="nx-h2" id="set-backup-folder">Backup folder</h2>
      <p className="nx-muted" style={{ margin: 0 }}>Pick a folder and RAAG Player keeps your latest 7 daily backups there. Pick a folder that Google Drive for desktop, OneDrive or Dropbox keeps in sync, and your backups are in the cloud too. RAAG Player itself never connects to them and stores no password or sign-in.</p>
      <p style={{ margin: 0 }} data-testid="backup-folder-path">{status?.folder ?? 'No folder chosen.'}</p>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <button type="button" className="nx-btn" disabled={busy} data-testid="backup-folder-choose" onClick={() => void choose()}>{status?.folder === undefined ? 'Choose a folder…' : 'Change folder…'}</button>
        <button type="button" className="nx-btn nx-btn--primary" disabled={busy || status?.folder === undefined} data-testid="backup-folder-now" onClick={() => void now()}>Back up to this folder now</button>
      </div>
      <Setting title="Back up automatically" hint="When RAAG Player starts and the last backup is about a day old.">
        <Switch label="Back up automatically" checked={status?.auto === true} disabled={busy || status?.folder === undefined} onChange={(value) => void toggle(value)} />
      </Setting>
      <p className="nx-muted" style={{ margin: 0 }} data-testid="backup-folder-last">{last}</p>
      {(note ?? status?.lastError) !== undefined && <p className="nx-banner" role="status" data-testid="backup-folder-note" style={{ margin: 0 }}><span>{note ?? status?.lastError}</span></p>}
    </section>
  );
}


function sizeText(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024 * 1024 * 1024) return formatBytes(bytes) || '0 MB';
  return `${(bytes / 1024 ** 3).toFixed(bytes < 10 * 1024 ** 3 ? 1 : 0)} GB`;
}

/**
 * v0.32.0: Google Drive backup. The sign-in happens in the browser and the token stays in the main process; this card only shows
 * a summary and sends button presses. Files go to the listener's OWN Drive (a "RaagPlayer-Backup" folder only this app can see).
 */
function CloudBackupCard() {
  const { bridge, prefs } = useServices();
  const [status, setStatus] = useState<CloudStatusDto | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | undefined>(undefined);
  const [preview, setPreview] = useState<CloudRestorePreviewDto | undefined>(undefined);
  const [conflicts, setConflicts] = useState<'skip' | 'keep-both'>('skip');
  const [withSettings, setWithSettings] = useState(true);
  const take = (result: { ok: true; value: CloudStatusDto } | { ok: false; error: { message: string } }): void => {
    if (result.ok) setStatus(result.value);
    else setNote(result.error.message);
  };
  const refresh = useCallback(async (): Promise<void> => {
    const result = await bridge.invoke('cloud:status', undefined);
    if (result.ok) setStatus(result.value);
  }, [bridge]);
  useEffect(() => {
    let cancelled = false;
    void bridge.invoke('cloud:status', undefined).then((result) => {
      if (!cancelled && result.ok) setStatus(result.value);
    });
    return () => {
      cancelled = true;
    };
  }, [bridge]);
  const active = busy || status?.running !== undefined;
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => { void refresh(); }, 1000);
    return () => clearInterval(timer);
  }, [active, refresh]);
  const call = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setNote(undefined);
    try {
      await work();
    } catch {
      setNote('Something went wrong. Nothing was changed.');
    } finally {
      setBusy(false);
    }
  };
  const connect = (): Promise<void> => call(async () => take(await bridge.invoke('cloud:connect', undefined)));
  const disconnect = (): Promise<void> => call(async () => { setPreview(undefined); take(await bridge.invoke('cloud:disconnect', undefined)); });
  const setAuto = (value: boolean): Promise<void> => call(async () => take(await bridge.invoke('cloud:setAuto', { value })));
  const setPaused = (value: boolean): Promise<void> => call(async () => take(await bridge.invoke('cloud:setPaused', { value })));
  const backupNow = (): Promise<void> => call(async () => {
    await bridge.invoke('cloud:pushSettings', { json: prefs.getState().exportPortable() });
    take(await bridge.invoke('cloud:backupNow', undefined));
  });
  const cancel = (): Promise<void> => call(async () => take(await bridge.invoke('cloud:cancel', undefined)));
  const startRestore = (): Promise<void> => call(async () => {
    const result = await bridge.invoke('cloud:restorePreview', undefined);
    if (!result.ok) return setNote(result.error.message);
    if (result.value.outcome === 'failed') return setNote(result.value.message);
    setPreview(result.value.preview);
  });
  const applyRestore = (): Promise<void> => call(async () => {
    const result = await bridge.invoke('cloud:restoreApply', { conflicts, settings: withSettings });
    if (!result.ok) return setNote(result.error.message);
    const value = result.value;
    if (value.outcome === 'failed') return setNote(value.message);
    setPreview(undefined);
    if (value.outcome === 'cancelled') return setNote('Nothing was restored.');
    if (value.settingsJson !== undefined && !prefs.getState().importPortable(value.settingsJson)) setNote(`${value.summary} The saved settings could not be read.`);
    else setNote(value.settingsJson === undefined ? value.summary : `${value.summary} Settings restored.`);
    await refresh();
  });
  const progress = status?.progress;
  const percent = progress === undefined || progress.bytesTotal <= 0 ? undefined : Math.min(100, Math.round((progress.bytesDone / progress.bytesTotal) * 100));
  const last = status?.lastBackupAt === undefined ? 'No Drive backup made yet.' : `Last backup: ${new Date(status.lastBackupAt).toLocaleString()}. ${status.lastSummary ?? ''}`.trim();
  const runningWord = status?.running === 'restore' ? 'Restoring' : 'Backing up';
  return (
    <section className="nx-card" aria-labelledby="set-cloud" data-testid="cloud-card">
      <h2 className="nx-h2" id="set-cloud">Google Drive backup</h2>
      <p className="nx-muted" style={{ margin: 0 }}>Keeps a copy of your songs, lyrics, playlists, favorites and settings in your own Google Drive, in a folder only RAAG Player can see. It goes nowhere else, and nothing is uploaded until you connect. Your music files are never changed or deleted, here or on restore.</p>
      {status === undefined ? <p className="nx-muted" style={{ margin: 0 }}>Loading…</p> : !status.available ? (
        <p className="nx-banner" role="status" data-testid="cloud-unavailable" style={{ margin: 0 }}><span>Google Drive backup is not included in this build of RAAG Player.</span></p>
      ) : !status.secureStorage && !status.connected ? (
        <p className="nx-banner" role="status" data-testid="cloud-insecure" style={{ margin: 0 }}><span>This computer cannot store a sign-in safely, so Google Drive backup is switched off.</span></p>
      ) : !status.connected ? (
        <>
          <p className="nx-muted" style={{ margin: 0 }}>Press Connect. Your browser opens Google&apos;s own sign-in page; RAAG Player never sees your password.</p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" className="nx-btn nx-btn--primary" disabled={active} data-testid="cloud-connect" onClick={() => void connect()}>{status.running === 'connect' ? 'Waiting for the browser…' : 'Connect Google Drive'}</button>
            {status.running === 'connect' && <button type="button" className="nx-btn" data-testid="cloud-cancel-connect" onClick={() => void bridge.invoke('cloud:cancelConnect', undefined).then(take)}>Cancel</button>}
          </div>
        </>
      ) : (
        <>
          <p style={{ margin: 0 }} data-testid="cloud-account">Connected{status.account === undefined ? '' : ` as ${status.account}`}.{status.storage === undefined ? '' : ` Drive used: ${sizeText(status.storage.usedBytes)}${status.storage.limitBytes === undefined ? '' : ` of ${sizeText(status.storage.limitBytes)}`}.`}</p>
          <p className="nx-muted" style={{ margin: 0 }}>The first backup uploads your whole library and can take a long time and a lot of space. After that only new or changed files are sent. You can stop it at any time and it continues later.</p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {status.running === 'backup'
              ? <button type="button" className="nx-btn" data-testid="cloud-cancel" onClick={() => void cancel()}>Stop backup</button>
              : <button type="button" className="nx-btn nx-btn--primary" disabled={active} data-testid="cloud-backup-now" onClick={() => void backupNow()}><Icon name="upload" size={16} /> Back up now</button>}
            <button type="button" className="nx-btn" disabled={active} data-testid="cloud-restore" onClick={() => void startRestore()}>Restore from Drive…</button>
            <button type="button" className="nx-btn" disabled={status.running === 'connect'} data-testid="cloud-disconnect" onClick={() => void disconnect()}>Disconnect</button>
          </div>
          <Setting title="Back up automatically" hint="About every 6 hours while RAAG Player is open.">
            <Switch label="Back up to Google Drive automatically" checked={status.auto} disabled={busy} onChange={(value) => void setAuto(value)} />
          </Setting>
          <Setting title="Pause automatic backup" hint="Keeps the setting but uploads nothing until you resume.">
            <Switch label="Pause automatic backup" checked={status.paused} disabled={busy} onChange={(value) => void setPaused(value)} />
          </Setting>
          {status.running !== undefined && status.running !== 'connect' && (
            <div data-testid="cloud-progress" role="status">
              <p style={{ margin: 0 }}>{runningWord}{progress === undefined ? '…' : `: ${progress.filesDone} of ${progress.filesTotal} files${percent === undefined ? '' : ` (${percent}%)`}`}{progress?.current === undefined ? '' : ` — ${progress.current}`}</p>
              {percent !== undefined && <progress max={100} value={percent} style={{ width: '100%' }} aria-label="Backup progress" />}
            </div>
          )}
          <p className="nx-muted" style={{ margin: 0 }} data-testid="cloud-last">{last}</p>
          {preview !== undefined && (
            <div className="nx-card" data-testid="cloud-restore-preview" style={{ margin: 0 }}>
              <h3 className="nx-h3">What a restore would do</h3>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                <li>{plural(preview.download, 'song')} to download{preview.downloadBytes > 0 ? ` (${sizeText(preview.downloadBytes)})` : ''}{preview.lyrics > 0 ? `, ${plural(preview.lyrics, 'lyrics file')}` : ''}</li>
                <li>{preview.alreadyPresent} already on this computer, so skipped</li>
                {preview.conflicts > 0 && <li>{plural(preview.conflicts, 'song')} exist here with different content</li>}
                <li>{plural(preview.playlists, 'playlist')} and {plural(preview.favorites, 'favorite')} to add (nothing is removed)</li>
              </ul>
              {preview.conflicts > 0 && (
                <Setting title="Songs that differ" hint="Your local file is never replaced.">
                  <select className="nx-input" value={conflicts} onChange={(e) => setConflicts(e.target.value === 'keep-both' ? 'keep-both' : 'skip')} aria-label="Songs that differ" data-testid="cloud-conflicts">
                    <option value="skip">Keep mine, skip the backup copy</option>
                    <option value="keep-both">Keep both (backup copy gets a new name)</option>
                  </select>
                </Setting>
              )}
              {preview.hasSettings && (
                <Setting title="Restore settings too" hint="Equalizer, SoundLab presets, theme-related and lyrics options.">
                  <Switch label="Restore settings too" checked={withSettings} onChange={setWithSettings} />
                </Setting>
              )}
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button type="button" className="nx-btn nx-btn--primary" disabled={busy} data-testid="cloud-restore-apply" onClick={() => void applyRestore()}>{preview.download + preview.lyrics > 0 ? 'Choose a folder and restore…' : 'Restore'}</button>
                <button type="button" className="nx-btn" disabled={busy} data-testid="cloud-restore-cancel" onClick={() => setPreview(undefined)}>Cancel</button>
              </div>
            </div>
          )}
        </>
      )}
      {(note ?? status?.error) !== undefined && <p className="nx-banner" role="status" data-testid="cloud-note" style={{ margin: 0 }}><span>{note ?? status?.error}</span></p>}
    </section>
  );
}

/** v0.28.0: back up / restore the library, and a plain-text problem report. Nothing here sends anything anywhere. */
function BackupSection() {
  const { bridge } = useServices();
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | undefined>(undefined);
  const [report, setReport] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const run = async (task: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setMessage(undefined);
    try {
      await task();
    } catch {
      setMessage({ tone: 'error', text: 'Something went wrong. Nothing was changed.' });
    } finally {
      setBusy(false);
    }
  };
  const backUp = (): Promise<void> => run(async () => {
    const result = await bridge.invoke('backup:export', undefined);
    if (!result.ok) return setMessage({ tone: 'error', text: result.error.message });
    if (result.value.outcome === 'saved') setMessage({ tone: 'ok', text: `Saved ${result.value.fileName}: ${result.value.summary.playlists} playlists, ${result.value.summary.favorites} favorites, ${result.value.summary.tracks} songs. Keep it somewhere safe, like a USB drive or cloud folder.` });
  });
  const restore = (): Promise<void> => run(async () => {
    const result = await bridge.invoke('backup:import', undefined);
    if (!result.ok) return setMessage({ tone: 'error', text: result.error.message });
    if (result.value.outcome === 'rejected') setMessage({ tone: 'error', text: result.value.reason });
    if (result.value.outcome === 'restarting') setMessage({ tone: 'ok', text: 'Restoring… RAAG Player is restarting.' });
  });
  const showReport = (): Promise<void> => run(async () => {
    const result = await bridge.invoke('support:report', undefined);
    if (!result.ok) return setMessage({ tone: 'error', text: result.error.message });
    setReport(result.value.text);
    try {
      await navigator.clipboard.writeText(result.value.text);
      setMessage({ tone: 'ok', text: 'Copied. Paste it into your message and describe what happened. It contains no music names and nothing is sent automatically.' });
    } catch {
      setMessage({ tone: 'ok', text: 'Select the text below and copy it into your message. Nothing is sent automatically.' });
    }
  });
  const openLogs = (): Promise<void> => run(async () => {
    const result = await bridge.invoke('support:openLogFolder', undefined);
    if (!result.ok || !result.value.opened) setMessage({ tone: 'error', text: 'The folder could not be opened.' });
  });
  return (
    <>
      <CloudBackupCard />
      <FolderBackupCard />
      <section className="nx-card" aria-labelledby="set-backup" data-testid="backup-settings">
        <h2 className="nx-h2" id="set-backup">Back up your library</h2>
        <p className="nx-muted" style={{ margin: 0 }}>Saves your playlists, favorites, play history, edited song names, attached lyrics and covers, and your list of music folders, in one file. It does not contain your music. Restoring puts everything back, and your current library is kept aside, never deleted.</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button type="button" className="nx-btn nx-btn--primary" disabled={busy} data-testid="backup-export" onClick={() => void backUp()}><Icon name="upload" size={16} /> Back up now…</button>
          <button type="button" className="nx-btn" disabled={busy} data-testid="backup-import" onClick={() => void restore()}>Restore from a backup…</button>
        </div>
        {message !== undefined && <p className={message.tone === 'error' ? 'nx-banner' : 'nx-tag'} role={message.tone === 'error' ? 'alert' : 'status'} data-testid="backup-message" style={message.tone === 'ok' ? { color: 'var(--ok)', margin: 0 } : { margin: 0 }}><span>{message.text}</span></p>}
      </section>
      <section className="nx-card" aria-labelledby="set-help" data-testid="help-settings">
        <h2 className="nx-h2" id="set-help">Something not working?</h2>
        <p className="nx-muted" style={{ margin: 0 }}>RAAG Player keeps a small error log on this computer (never uploaded). If you want help, copy the report and send it yourself.</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button type="button" className="nx-btn" disabled={busy} data-testid="support-report" onClick={() => void showReport()}>Copy problem report</button>
          <button type="button" className="nx-btn" disabled={busy} data-testid="support-logs" onClick={() => void openLogs()}>Open the logs folder</button>
        </div>
        {report !== undefined && <textarea className="nx-input nx-report" readOnly value={report} rows={9} aria-label="Problem report" data-testid="support-report-text" />}
      </section>
    </>
  );
}

/** Version, "check for updates" and the switch for the one automatic look after launch. */
function UpdatesSection() {
  const { prefs, updates } = useServices();
  const auto = usePrefs((s) => s.autoUpdateCheck);
  const status = useUpdates((s) => s.status);
  useEffect(() => { void updates.getState().refresh(); }, [updates]);
  useEffect(() => {
    if (status.state !== 'downloading') return undefined;
    const timer = setInterval(() => { void updates.getState().refresh(); }, 700);
    return () => clearInterval(timer);
  }, [status.state, updates]);
  const busy = status.state === 'checking' || status.state === 'downloading' || status.state === 'installing';
  const size = status.sizeKind === 'update' ? formatBytes(status.totalBytes) : '';
  const speed = formatBytes(status.bytesPerSecond);
  const text = ((): string => {
    switch (status.state) {
      case 'unsupported': return 'Updates work in the installed app (not in a development run).';
      case 'checking': return 'Looking for a newer version…';
      case 'none': return 'You have the latest version.';
      case 'available': return `Version ${status.version ?? ''} is available.`;
      case 'downloading': return size === '' ? `Preparing version ${status.version ?? ''}…` : `Downloading version ${status.version ?? ''}… ${Math.round(status.percent ?? 0)}% of ${size} (this update only)${speed === '' ? '' : ` · ${speed}/s`}`;
      case 'ready': return `Version ${status.version ?? ''} is ready${status.sizeKind === 'update' && size !== '' ? ` (${size} downloaded)` : ''}. Restart to finish.`;
      case 'installing': return `Restarting to install version ${status.version ?? ''}…`;
      case 'error': return status.message ?? 'Could not check for updates right now.';
      default: return 'Not checked yet.';
    }
  })();
  const retryable = status.state === 'error' && status.version !== undefined;
  return (
    <section className="nx-card" aria-labelledby="set-updates">
      <h2 className="nx-h2" id="set-updates">Updates</h2>
      <Setting title={`RAAG Player ${status.currentVersion}`} hint={text}>
        <span data-testid="update-status" data-state={status.state} data-size-kind={status.sizeKind} style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap' }}>
          {status.state === 'available' && <button type="button" className="nx-btn nx-btn--small nx-btn--primary" data-testid="update-download" onClick={() => void updates.getState().download()}>Download</button>}
          {status.state === 'ready' && <button type="button" className="nx-btn nx-btn--small nx-btn--primary" data-testid="update-install" onClick={() => void updates.getState().install()}>Restart &amp; update</button>}
          {retryable && <button type="button" className="nx-btn nx-btn--small nx-btn--primary" data-testid="update-retry" onClick={() => void updates.getState().download()}>Retry download</button>}
          {status.state !== 'available' && status.state !== 'ready' && (
            <button type="button" className="nx-btn nx-btn--small" disabled={busy || status.state === 'unsupported'} data-testid="update-check" onClick={() => void updates.getState().checkAndDownload()}>Check &amp; download update</button>
          )}
        </span>
      </Setting>
      {status.state === 'downloading' && (
        <div className="nx-progress" role="progressbar" aria-label="Downloading the update" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(status.percent ?? 0)} data-testid="update-progress"><i style={{ width: `${status.percent ?? 0}%` }} /></div>
      )}
      {status.notes !== undefined && ['available', 'downloading', 'ready', 'installing'].includes(status.state) && (
        <div data-testid="update-notes" style={{ margin: '4px 0 12px' }}>
          <h3 className="nx-h3" style={{ margin: '0 0 4px' }}>What’s new in {status.version ?? 'this version'}</h3>
          <p className="nx-muted" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{status.notes}</p>
        </div>
      )}
      <Setting title="Check automatically" hint="Once after launch, RAAG Player asks GitHub if a newer version exists. Nothing else is sent. Updates are never installed without your click.">
        <Switch label="Check for updates automatically" checked={auto} onChange={(v) => prefs.getState().setAutoUpdateCheck(v)} />
      </Setting>
    </section>
  );
}

/** Click a key, press the new one. Space and every shortcut work even when a button has focus. */
function ShortcutEditor() {
  const { prefs } = useServices();
  const overrides = usePrefs((s) => s.shortcutOverrides);
  const [editing, setEditing] = useState<CustomizableId | undefined>(undefined);
  const [message, setMessage] = useState<string | undefined>(undefined);
  const capture = (id: CustomizableId, event: React.KeyboardEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') { setEditing(undefined); setMessage(undefined); return; }
    if (!isAssignableKey(event.key)) { setMessage('Use a single letter, symbol or Space (digits and ? are reserved).'); return; }
    const clash = conflictFor(event.key, id, overrides);
    if (clash !== undefined) { setMessage(`"${keyLabel(event.key)}" is already used by "${CUSTOMIZABLE.find((e) => e.id === clash)?.label ?? clash}".`); return; }
    const builtIn = CUSTOMIZABLE.find((e) => e.id === id)?.key;
    prefs.getState().setShortcut(id, event.key.toLowerCase() === builtIn?.toLowerCase() ? undefined : event.key);
    setEditing(undefined);
    setMessage(undefined);
  };
  return (
    <div data-testid="shortcut-editor" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '10px 28px', marginBottom: 14 }}>
      {CUSTOMIZABLE.map((entry) => (
        <div key={entry.id} className="nx-setting" style={{ minHeight: 34 }}>
          <span className="nx-muted">{entry.label}</span>
          <span style={{ display: 'inline-flex', gap: 6 }}>
            <button type="button" className="nx-kbd nx-kbd-btn" data-testid={`shortcut-${entry.id}`} data-keep-focus aria-label={`Change the key for ${entry.label}`} data-editing={editing === entry.id} onClick={() => { setEditing(entry.id); setMessage(undefined); }} onKeyDown={(e) => editing === entry.id && capture(entry.id, e)} onBlur={() => editing === entry.id && setEditing(undefined)}>
              {editing === entry.id ? 'Press a key…' : keyLabel(overrides[entry.id] ?? entry.key)}
            </button>
            {overrides[entry.id] !== undefined && <button type="button" className="nx-kbd nx-kbd-btn" aria-label={`Reset ${entry.label} to ${keyLabel(entry.key)}`} onClick={() => prefs.getState().setShortcut(entry.id, undefined)}>↺</button>}
          </span>
        </div>
      ))}
      {message !== undefined && <p className="nx-muted" role="status" style={{ gridColumn: '1 / -1', margin: 0, color: 'var(--warn)' }}>{message}</p>}
    </div>
  );
}

function Switch({ checked, onChange, label, disabled = false }: { checked: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className="nx-switch" onClick={() => onChange(!checked)} />;
}

function Chips<T extends string>({ value, options, onChange, label }: { value: T; options: ReadonlyArray<{ id: T; label: string }>; onChange: (value: T) => void; label: string }) {
  return (
    <div className="nx-chips" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.id} type="button" className="nx-pill" aria-pressed={value === option.id} onClick={() => onChange(option.id)}>{option.label}</button>
      ))}
    </div>
  );
}

/** One line saying how the beat of the playing song is being followed. */
const LEVELS: ReadonlyArray<{ id: ParticleLevel; label: string }> = [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }];

function BeatStatusText() {
  const { beats } = useServices();
  const status = useSyncExternalStore(beats.subscribe, () => JSON.stringify(beats.status()));
  const info = JSON.parse(status) as ReturnType<typeof beats.status>;
  const text = ((): string => {
    switch (info.state) {
      case 'analysing': return 'Studying this song…';
      case 'ready': return info.grid ? `Exact beat map · ${Math.round(info.bpm ?? 0)} BPM` : 'Exact hit map (free tempo)';
      case 'unavailable': return 'Listening live (this song could not be studied)';
      default: return 'Studied while Lyrics Mode shows particles';
    }
  })();
  return <span className="nx-muted" data-testid="beat-status" data-state={info.state}>{text}</span>;
}

function Slider({ value, min, max, step = 1, onChange, label, format }: { value: number; min: number; max: number; step?: number; onChange: (value: number) => void; label: string; format?: (value: number) => string }) {
  return (
    <>
      <input type="range" className="nx-range" style={{ width: 170, ['--fill' as string]: `${((value - min) / (max - min)) * 100}%` }} min={min} max={max} step={step} value={value} aria-label={label} onChange={(event) => onChange(Number(event.currentTarget.value))} />
      <span className="nx-time" style={{ minWidth: 44 }}>{format === undefined ? value : format(value)}</span>
    </>
  );
}

interface SettingsSection { readonly id: SectionId; readonly label: string; readonly icon: IconName; readonly content: ReactNode }
type SectionId = 'appearance' | 'playback' | 'lyrics' | 'performance' | 'library' | 'backup' | 'shortcuts' | 'updates' | 'about';
/** Remembered while the app runs, so coming back to Settings lands on the section you were in. */
const SECTION_IDS: readonly SectionId[] = ['appearance', 'playback', 'lyrics', 'performance', 'library', 'backup', 'shortcuts', 'updates', 'about'];
/** Remembered while the app runs, so coming back to Settings lands on the section you were in. */
const lastSection = new Map<'current', SectionId>();
const rememberedSection = (): SectionId => SECTION_IDS.find((id) => id === lastSection.get('current')) ?? 'appearance';
const rememberSection = (id: SectionId): void => void lastSection.set('current', id);

export function SettingsView() {
  const [active, setActiveState] = useState<SectionId>(rememberedSection);
  const setActive = (id: SectionId): void => { rememberSection(id); setActiveState(id); };
  const updateReady = useUpdates((u) => u.status.state === 'available' || u.status.state === 'ready');
  const { theme, prefs, wallpaper: wallpaperStore, library, collections } = useServices();
  const actions = useActions();
  const mode = useStore(theme, (s) => s.mode);
  const accent = useStore(theme, (s) => s.accent);
  const customColor = useStore(theme, (s) => s.customColor);
  const reduceMotion = useStore(theme, (s) => s.reduceMotion);
  const lyricsSize = useStore(theme, (s) => s.lyricsSize);
  const mood = useStore(theme, (s) => s.mood);
  const onAccent = useStore(theme, (s) => s.onAccent);
  const iconStyle = useStore(theme, (s) => s.iconStyle);
  const p = usePrefs((s) => s);
  const wallpaper = useStore(wallpaperStore, (s) => s.wallpaper);
  const wallpaperBusy = useStore(wallpaperStore, (s) => s.busy);
  const wallpaperMessage = useStore(wallpaperStore, (s) => s.message);
  const roots = useLibraryStore((s) => s.roots);
  const scanPhase = useLibraryStore((s) => s.scan.phase);
  const lastScan = useLibraryStore((s) => s.scan.last);
  const watching = useLibraryStore((s) => s.watcher.status);
  const historyCount = useCollections((s) => s.history.items.length);
  const hasWallpaper = wallpaper?.status === 'set';

  const sections: readonly SettingsSection[] = [
    { id: 'appearance', label: 'Appearance', icon: 'image', content: (
      <>
      <section className="nx-card" aria-labelledby="set-appearance">
        <h2 className="nx-h2" id="set-appearance">Appearance</h2>
        <Setting title="Theme" hint="Dark is easiest on the eyes at night; Light suits a bright room.">
          <Chips label="Theme" value={mode} options={[{ id: 'dark', label: 'Dark' }, { id: 'light', label: 'Light' }]} onChange={(value) => theme.getState().setMode(value)} />
        </Setting>
        <Setting title="Mood theme" hint="How far the cover's colour reaches into the app. Off: only the accent. Tinted: quiet tint on backgrounds and panels. Immersive: deep colour everywhere. Text stays readable on every cover.">
          <Chips<MoodMode> label="Mood theme" value={mood} options={[{ id: 'off', label: 'Off' }, { id: 'tinted', label: 'Tinted' }, { id: 'immersive', label: 'Immersive' }]} onChange={(value) => theme.getState().setMood(value)} />
          <Chips<OnAccentMode> label="Icons on accent colour" value={onAccent} options={[{ id: 'auto', label: 'Auto (best contrast)' }, { id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }]} onChange={(value) => theme.getState().setOnAccent(value)} />
        </Setting>
        <Setting title="Icon style" hint="Classic: the flat icons you have now. Material: rounded tonal buttons tinted with the accent colour, with the icon colour chosen for contrast.">
          <Chips<IconStyle> label="Icon style" value={iconStyle} options={[{ id: 'classic', label: 'Classic' }, { id: 'material', label: 'Material' }]} onChange={(value) => theme.getState().setIconStyle(value)} />
        </Setting>
        <Setting title="Accent colour" hint="Dynamic follows the cover art of the song that is playing.">
          <div className="nx-swatches" role="group" aria-label="Accent colour">
            <button type="button" className="nx-swatch nx-swatch--dynamic" aria-label="Dynamic (from cover art)" title="Dynamic (from cover art)" data-testid="accent-dynamic" aria-pressed={accent === 'dynamic'} onClick={() => theme.getState().setAccent('dynamic')} />
            {SWATCHES.map((swatch) => (
              <button key={swatch.id} type="button" className="nx-swatch" style={{ background: swatch.color }} aria-label={swatch.label} title={swatch.label} aria-pressed={accent === swatch.id} onClick={() => theme.getState().setAccent(swatch.id)} />
            ))}
            <label className="nx-swatch" style={{ background: customColor, position: 'relative', overflow: 'hidden', cursor: 'pointer' }} aria-pressed={accent === 'custom'} title="Custom colour">
              <input type="color" aria-label="Custom accent colour" value={customColor} onChange={(event) => theme.getState().setCustomColor(event.currentTarget.value)} style={{ opacity: 0, position: 'absolute', inset: 0, width: '100%', height: '100%', cursor: 'pointer' }} />
            </label>
          </div>
        </Setting>
        <Setting title="Lyrics size" hint="How large the lyrics are in Now Playing.">
          <Slider label="Lyrics size" value={lyricsSize} min={LYRICS_SIZE_RANGE.min} max={LYRICS_SIZE_RANGE.max} onChange={(value) => theme.getState().setLyricsSize(value)} format={(v) => `${v}px`} />
        </Setting>
        <Setting title="Reduce motion" hint="Turns off animations and the beat-reactive effects.">
          <Switch label="Reduce motion" checked={reduceMotion} onChange={(value) => theme.getState().setReduceMotion(value)} />
        </Setting>
      </section>

      <section className="nx-card" aria-labelledby="set-wallpaper" data-testid="wallpaper-settings">
        <h2 className="nx-h2" id="set-wallpaper">Wallpaper</h2>
        <div className="nx-wall-preview" data-testid="wallpaper-preview">
          {hasWallpaper && p.wallpaperEnabled ? (
            <>
              <div className="nx-wall-img" style={{ backgroundImage: `url("${wallpaper.dataUrl}")`, filter: `blur(${p.wallpaperBlur / 2}px)` }} />
              <div className="nx-wall-dim" style={{ opacity: p.wallpaperDim / 100 }} />
              <span style={{ color: '#fff', textShadow: '0 1px 8px rgba(0,0,0,.6)' }}>Preview</span>
            </>
          ) : (
            <span>{hasWallpaper ? 'Wallpaper is switched off' : 'No wallpaper chosen'}</span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button type="button" className="nx-btn nx-btn--primary" disabled={wallpaperBusy} data-testid="wallpaper-choose" onClick={() => void wallpaperStore.getState().choose()}>
            <Icon name="image" size={16} /> {hasWallpaper ? 'Change picture…' : 'Choose a picture…'}
          </button>
          <button type="button" className="nx-btn" disabled={!hasWallpaper} data-testid="wallpaper-remove" onClick={() => void wallpaperStore.getState().clear()}>Remove</button>
        </div>
        {wallpaperMessage !== undefined && (
          <div className={wallpaperMessage.tone === 'error' ? 'nx-banner' : 'nx-tag'} role={wallpaperMessage.tone === 'error' ? 'alert' : 'status'} data-testid="wallpaper-message" style={wallpaperMessage.tone === 'ok' ? { color: 'var(--ok)' } : undefined}>
            <span>{wallpaperMessage.text}</span>
          </div>
        )}
        <Setting title="Show wallpaper"><Switch label="Show wallpaper" checked={p.wallpaperEnabled} onChange={(value) => prefs.getState().setWallpaperEnabled(value)} /></Setting>
        <Setting title="Darken" hint="Keeps text readable on bright pictures.">
          <Slider label="Wallpaper darkening" value={p.wallpaperDim} min={WALLPAPER_DIM_RANGE.min} max={WALLPAPER_DIM_RANGE.max} onChange={(value) => prefs.getState().setWallpaperDim(value)} format={(v) => `${v}%`} />
        </Setting>
        <Setting title="Blur">
          <Slider label="Wallpaper blur" value={p.wallpaperBlur} min={WALLPAPER_BLUR_RANGE.min} max={WALLPAPER_BLUR_RANGE.max} onChange={(value) => prefs.getState().setWallpaperBlur(value)} format={(v) => `${v}px`} />
        </Setting>
        <p className="nx-faint" style={{ margin: 0, fontSize: 12.5 }} data-testid="wallpaper-limits">
          Limits: PNG or JPEG, up to 12 MB, at least 800 × 450 and at most 10,000 pixels on a side. The picture is copied into RAAG Player at a reduced size; your original file is never changed.
        </p>
      </section>
      </>
    ) },
    { id: 'playback', label: 'Playback', icon: 'play', content: (
      <>
      <section className="nx-card" aria-labelledby="set-audio" data-testid="audio-settings">
        <h2 className="nx-h2" id="set-audio">Audio</h2>
        <h3 className="nx-h3" style={{ margin: '4px 0 8px' }}>Equalizer</h3>
        <EqualizerPanel />
        <p className="nx-faint" style={{ margin: '14px 0 4px' }}>8D sound is a preset inside SoundLab (Spatial group; button in the player bar, or press X).</p>
        <Setting title="Playback speed" hint="Pitch stays natural.">
          <Chips label="Playback speed" value={String(p.speed)} options={SPEEDS.map((s) => ({ id: String(s), label: s === 1 ? 'Normal' : `${s}×` }))} onChange={(value) => prefs.getState().setSpeed(Number(value))} />
        </Setting>

        <Setting title="Fade between songs" hint="Fades out at the end of a song and in at the start of the next (songs under about 20 s are left alone).">
          <Chips<string> label="Fade between songs" value={String(p.trackFadeSec)} onChange={(v) => prefs.getState().setTrackFadeSec(Number(v))} options={[{ id: '0', label: 'Off' }, { id: '2', label: '2 s' }, { id: '4', label: '4 s' }, { id: '6', label: '6 s' }]} />
        </Setting>
        <Setting title="Warn before going above 100%" hint="The volume goes up to 200% with the arrow keys or the slider. A short hearing warning comes first."><Switch label="Warn before going above 100%" checked={p.boostWarningOff !== true} onChange={(value) => prefs.getState().setBoostWarningOff(!value)} /></Setting>
        <Setting title="Gentle sleep timer" hint="Lowers the volume over the last 20 seconds before the sleep timer stops the music."><Switch label="Gentle sleep timer" checked={p.sleepFade} onChange={(v) => prefs.getState().setSleepFade(v)} /></Setting>
      </section>
      </>
    ) },
    { id: 'lyrics', label: 'Lyrics', icon: 'lyrics', content: (
      <>
      <section className="nx-card" data-testid="visual-settings" aria-labelledby="set-lyrics">
        <h2 className="nx-h2" id="set-lyrics">Lyrics</h2>
        
        <Setting title="Blur lines not being sung" hint="Soft depth effect on the surrounding lyrics."><Switch label="Blur lines not being sung" checked={p.lyricsDepthBlur} onChange={(value) => prefs.getState().setLyricsDepthBlur(value)} /></Setting>
        <Setting title="Line animation" hint="How the next line arrives. Apple glides; Karaoke lifts and wipes colour.">
          <Chips<LyricsAnimation> label="Line animation" value={p.lyricsAnimation} onChange={(v) => prefs.getState().setLyricsAnimation(v)} options={[{ id: 'apple', label: 'Apple' }, { id: 'karaoke', label: 'Karaoke' }]} />
        </Setting>
        <Setting title="Sung lines" hint="What happens to lines already sung. Dim keeps them faint above; Fade lets them melt away over two lines; Hide removes them at once.">
          <Chips<SungLines> label="Sung lines" value={p.sungLines} onChange={(v) => prefs.getState().setSungLines(v)} options={[{ id: 'dim', label: 'Dim' }, { id: 'fade', label: 'Fade away' }, { id: 'hide', label: 'Hide' }]} />
        </Setting>
        <Setting title="Alignment"><Chips<LyricsAlign> label="Lyrics alignment" value={p.lyricsAlign} onChange={(v) => prefs.getState().setLyricsAlign(v)} options={[{ id: 'left', label: 'Left' }, { id: 'center', label: 'Centre' }]} /></Setting>
        <Setting title="Letter case" hint="Capitals or small text, whatever you like.">
          <Chips<LyricsCase> label="Letter case" value={p.lyricsCase} onChange={(v) => prefs.getState().setLyricsCase(v)} options={[{ id: 'normal', label: 'Normal' }, { id: 'upper', label: 'CAPS' }, { id: 'lower', label: 'small' }, { id: 'small-caps', label: 'Small caps' }, { id: 'capitalize', label: 'Title Case' }]} />
        </Setting>
        <Setting title="Lyrics font"><Chips<LyricsFont> label="Lyrics font" value={p.lyricsFont} onChange={(v) => prefs.getState().setLyricsFont(v)} options={[{ id: 'default', label: 'Default' }, { id: 'serif', label: 'Serif' }, { id: 'rounded', label: 'Rounded' }, { id: 'mono', label: 'Mono' }]} /></Setting>
      </section>
      </>
    ) },
    { id: 'performance', label: 'Performance', icon: 'speed', content: (
      <>
      <section className="nx-card" aria-labelledby="set-perf">
        <h2 className="nx-h2" id="set-perf">Visuals &amp; performance</h2>
        <Setting title="Spectrum style">
          <Chips<VisualizerStyle> label="Spectrum style" value={p.visualizer} options={[{ id: 'bars', label: 'Bars' }, { id: 'wave', label: 'Wave' }]} onChange={(value) => prefs.getState().setVisualizer(value)} />
        </Setting>
        <Setting title="Spectrum in the player bar"><Switch label="Spectrum in the player bar" checked={p.dockSpectrum} onChange={(value) => prefs.getState().setDockSpectrum(value)} /></Setting>
        <Setting title="Beat timing" hint="Wireless speakers and Bluetooth headphones play the sound a little late. If the Lyrics Mode particles seem early, raise this until they land with the sound.">
          <Slider label="Beat timing" value={p.beatOffsetMs} min={BEAT_OFFSET_RANGE.min} max={BEAT_OFFSET_RANGE.max} step={10} onChange={(value) => prefs.getState().setBeatOffsetMs(value)} format={(v) => `${v > 0 ? '+' : ''}${v} ms`} />
        </Setting>
        <Setting title="How the beat is followed" hint="RAAG Player studies each song once, in the background, to know exactly when the hits land. Until then it listens live. Nothing leaves your computer.">
          <BeatStatusText />
        </Setting>
        <Setting title="Lyrics Mode particles" hint="Glowing particles behind the lyrics that drift with the music and burst outward on every beat, with a soft glow that swells behind the lyrics. They always stay on screen. Only in Lyrics Mode: nothing else in the app reacts to the beat. Changes show at once. Off keeps Lyrics Mode plain and stops the music analysis it needed.">
          <Switch label="Lyrics Particle Effects" checked={p.lyricsParticles} onChange={(value) => prefs.getState().setLyricsParticles(value)} />
        </Setting>
        {p.lyricsParticles && (
          <>
            <Setting title="Particle intensity" hint="How lively the particles move.">
              <Chips<ParticleLevel> label="Particle Intensity" value={p.lyricsParticleIntensity} onChange={(v) => prefs.getState().setLyricsParticleIntensity(v)} options={LEVELS} />
            </Setting>
            <Setting title="Beat reaction strength" hint="How strongly the particles shake and glow on beats. 0 keeps them drifting calmly.">
              <Slider label="Beat Reaction Strength" value={p.lyricsBeatStrength} min={0} max={100} step={5} onChange={(v) => prefs.getState().setLyricsBeatStrength(v)} format={(v) => `${v}%`} />
            </Setting>
            <Setting title="Particle density" hint="How many particles there are. Low is lightest.">
              <Chips<ParticleLevel> label="Particle Density" value={p.lyricsParticleDensity} onChange={(v) => prefs.getState().setLyricsParticleDensity(v)} options={LEVELS} />
            </Setting>
            <Setting title="Glow strength" hint="The everyday brightness of the particles and the glow that bursts on a beat.">
              <Slider label="Glow Strength" value={p.lyricsGlowStrength} min={0} max={100} step={5} onChange={(v) => prefs.getState().setLyricsGlowStrength(v)} format={(v) => `${v}%`} />
            </Setting>
          </>
        )}
        <Setting title="Performance" hint="Auto lowers effects by itself on slower computers. Low is the lightest.">
          <Chips<PerformanceMode> label="Performance" value={p.performance} options={[{ id: 'auto', label: 'Auto' }, { id: 'high', label: 'High' }, { id: 'balanced', label: 'Balanced' }, { id: 'low', label: 'Low' }]} onChange={(value) => prefs.getState().setPerformance(value)} />
        </Setting>
      </section>
      </>
    ) },
    { id: 'library', label: 'Library', icon: 'folder', content: (
      <>
      <section className="nx-card" aria-labelledby="set-library" data-testid="library-settings">
        <h2 className="nx-h2" id="set-library">Library</h2>
        {roots.length === 0 && <p className="nx-muted" style={{ margin: 0 }}>No music folders yet.</p>}
        {roots.map((root) => (
          <div key={root.id} className="nx-setting" data-testid="root-row">
            <div className="nx-setting-text">
              <span className="nx-h3 nx-ellipsis nx-text" title={root.path}>{baseName(root.path)}</span>
              <span className="nx-muted nx-ellipsis" style={{ fontSize: 12.5 }}>{root.path} · {plural(root.trackCount, 'song')}{root.available ? '' : ' · folder not available'}</span>
            </div>
            <div className="nx-setting-control">
              <button type="button" className="nx-btn nx-btn--small" disabled={scanPhase !== 'idle'} onClick={() => void library.getState().startScan(root.id)}>Scan</button>
              <button type="button" className="nx-btn nx-btn--small nx-btn--danger" aria-label={`Remove ${baseName(root.path)}`} onClick={() => actions.confirmRemoveRoot(root.id, baseName(root.path))}>Remove</button>
            </div>
          </div>
        ))}
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button type="button" className="nx-btn nx-btn--primary" data-testid="settings-add-folder" onClick={() => void addFolderAndScan(library)}><Icon name="folder" size={16} /> Add folder</button>
          <button type="button" className="nx-btn" disabled={roots.length === 0 || scanPhase !== 'idle'} onClick={() => void library.getState().startScan()}>Scan all</button>
          {scanPhase === 'running' && <button type="button" className="nx-btn nx-btn--danger" onClick={() => void library.getState().cancelScan()}>Cancel scan</button>}
        </div>
        <Setting title="Watch folders for changes" hint="New songs appear automatically while RAAG Player is open.">
          <Switch label="Watch folders for changes" checked={watching?.running === true} onChange={(value) => void (value ? library.getState().startWatching() : library.getState().stopWatching())} />
        </Setting>
        {lastScan !== undefined && <span className="nx-faint" style={{ fontSize: 12.5 }}>Last scan: {lastScan.status}.</span>}
      </section>

      <section className="nx-card" aria-labelledby="set-data">
        <h2 className="nx-h2" id="set-data">Data</h2>
        <Setting title="Recently played" hint={`${plural(historyCount, 'song')} remembered on this computer.`}>
          <button type="button" className="nx-btn nx-btn--small" onClick={() => actions.askClear()}>Clear history</button>
        </Setting>
        <Setting title="Reset preferences" hint="Restores the default look, audio and visual choices. Your library and playlists are not touched.">
          <button type="button" className="nx-btn nx-btn--small" data-testid="reset-prefs" onClick={() => { prefs.getState().resetAll(); theme.getState().setMode('dark'); theme.getState().setAccent('dynamic'); theme.getState().setReduceMotion(false); theme.getState().setLyricsSize(34); void collections; }}>Reset</button>
        </Setting>
      </section>
      </>
    ) },
    { id: 'backup', label: 'Backup & help', icon: 'upload', content: <BackupSection /> },
    { id: 'shortcuts', label: 'Shortcuts', icon: 'bars', content: (
      <>
      <section className="nx-card" aria-labelledby="set-keys">
        <h2 className="nx-h2" id="set-keys">Keyboard shortcuts</h2>
        <ShortcutEditor />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '10px 28px' }}>
          {SHORTCUT_HELP.map(([name, keys]) => (
            <div key={name} className="nx-setting" style={{ minHeight: 28 }}><span className="nx-muted">{name}</span><kbd className="nx-kbd">{keys}</kbd></div>
          ))}
        </div>
      </section>
      </>
    ) },
    { id: 'updates', label: 'Updates', icon: 'refresh', content: <UpdatesSection /> },
    { id: 'about', label: 'About', icon: 'disc', content: <AboutSection /> },
  ];
  const current = sections.find((section) => section.id === active) ?? sections[0];

  return (
    <div className="nx-page nx-settings" data-testid="view-settings">
      <PageBanner icon="settings" title="Settings" summary="Make RAAG Player yours" testId="settings-banner" />
      <div className="nx-settings-layout">
        <nav className="nx-settings-nav" aria-label="Settings sections" data-testid="settings-nav">
          {sections.map((section) => (
            <button key={section.id} type="button" className="nx-settings-tab" aria-current={section.id === current?.id ? 'page' : undefined} data-testid={`settings-tab-${section.id}`} onClick={() => setActive(section.id)}>
              <Icon name={section.icon} size={18} />
              <span>{section.label}</span>
              {section.id === 'updates' && updateReady && <span className="nx-nav-dot" aria-label="An update is available" role="img" />}
            </button>
          ))}
        </nav>
        <div className="nx-settings-pane" key={current?.id} data-testid={`settings-pane-${current?.id}`}>
          {current?.content}
        </div>
      </div>
    </div>
  );
}
