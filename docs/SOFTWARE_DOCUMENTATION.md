# RAAG Player — Software Documentation

Version 0.32.2 · for the owner / future contributors · written so we can sit down and decide **what to build next**.

> Honesty box: the app has been built and tested on **Linux (automated tests, a virtual display, synthetic audio)**. It has **not been run on a real Windows machine by a person**, the installer is **unsigned**, and **timing/beat quality on real music has never been measured** — only on synthetic signals. Sections marked ⚠ say where that matters.

---

## 1. What the product is

A local-first Windows desktop music player: you add folders, it builds a library, plays music, shows synced lyrics, draws live visuals, and (new) helps you **create** lyric timing yourself (Lyric Studio). Nothing leaves the computer except two optional things: lyrics search (lrclib.net, asks consent first). No accounts, no telemetry.

Design goals: premium look (Spotify layout + Apple-Music lyrics + Lark-style lyric mode), never freeze on big libraries, never modify the user's music, keyboard-first.

## 2. Feature inventory

| Area | What exists |
|---|---|
| Library | Add/remove folders, read-only scan, tag reading, watch for changes, rescan at launch, virtualized lists, Songs/Albums/Artists/Genres |
| Collections | Favorites (heart), Recently played, Playlists (create/rename/delete/add/reorder by drag) |
| Search | Ctrl+K over songs/albums/artists |
| Playback | Play/pause, next/prev, seek, volume, repeat (off/all/one), shuffle, speed 0.5–2× (pitch kept), sleep timer (minutes / end of track) with optional gentle fade, track-to-track fade |
| Audio | 10-band EQ + 10 presets, automatic headroom (preamp), master fade node |
| Queue | Drawer: played / now / next, drag + arrows, remove, clear |
| Lyrics | `.lrc` beside the song or attached; Now Playing panel; full-screen **Lyrics Mode** with beat-reactive glowing particles (Settings -> Performance); smooth glide scroll + steady *Jump to now*; click a line to seek |
| Lyric styles | Animation Apple / Karaoke · sung lines Dim / Fade away / Hide · align left/center · case normal/UPPER/lower/Small-caps/Capitalize · font default/serif/rounded/mono · beat intensity Off/Subtle/Normal/Strong · depth blur |
| Lyric Studio | Find lyrics online (LRCLIB, consent) or paste; offline timing estimate; live editor (stamp with Enter, nudge, lock, audition, undo, shift all); "singing starts/ends here" markers; add / replace / remove lines; save `.lrc` next to the song (backup `.lrc.bak`) |
| Visuals | Spectrum bars/wave/ring from real audio, Visualizer layout, particles, performance modes Auto/High/Balanced/Low |
| Theme | Dark/light; colours from the playing cover; **Mood themes** Off / Tinted (default) / Immersive; wallpaper (PNG/JPEG ≤12 MB) with dim + blur |
| On-screen display (HUD) | Reactive volume pill (speaker waves follow level, glowing bar, number) and confirmations for play/pause, mute, shuffle, repeat, speed; respects Reduce motion |
| Song info | Edit title/artist/album (stored beside the library, file untouched): Tidy up, Find the right name (online), Reset |
| Equalizer | Also in the player bar (popover), same settings as Settings |
| RTL lyrics | Urdu/Arabic/Persian/Hebrew lines align and wipe right-to-left automatically |
| Updates | Settings → Updates: version, check (45 s timeout), update size (only the update's own real size, known once the download starts; never the whole installer), one-click Check & download, What's new (release notes as plain text), progress + speed, retry download, restart & update with an on-screen *Restarting…* overlay; automatic check once after launch (switchable); free via GitHub Releases |
| Shortcuts | Customizable keys for 12 actions; fixed: arrows, digits, F11, `?`, Ctrl combos |
| Desktop | Tray, media keys, notification on new track, remembered window, single instance, resume queue/position (paused) |

## 3. Architecture

```
apps/desktop            Electron shell
  src/main              main process: windows, tray, media keys, IPC registrars, lyrics provider wiring
  src/preload           narrow bridge: invoke(channel, payload) / subscribe(channel)
  src/renderer          Vite entry + theme.css (all styling)
packages/domain         pure rules: track identity, queue, shuffle, search, LRC parsing, sorting (no I/O)
packages/shared         typed IPC contracts (DTOs, channel list) — the only thing main and UI both import
packages/infrastructure SQLite (better-sqlite3) repositories + migrations, scanning, watching, metadata, media protocol, lyrics provider (LRCLIB), sidecar read/write
packages/ui             React 19 UI + zustand stores (playback, library, collections, prefs, theme, studio, ui)
tests/e2e               Playwright driving the real Electron app under xvfb
```

Rules enforced by tests (so they cannot rot):
- Renderer never touches the file system/Node; only the bridge. No paths in IPC DTOs (field-name test).
- **Renderer boundary test**: no LRC parsing words in UI code, no `.sort(`, `.splice(`, `localeCompare`, `Math.random`, `fetch(` in UI sources (one allowed file: `energy-profile.ts`). Sorting/parsing live in domain/main.
- `IPC_INVOKE_CHANNELS` is pinned by a test; every channel is validated in main before use.

### Audio graph
`<audio>` → 10 EQ filters → preamp gain → analyser → fade gain → destination. Visuals read the analyser; they never alter sound.

### Visual bus
One shared animation loop; beat analyzer turns FFT bins into `bass/mid/treble/level/beat/pulse`. Beat rule (v0.15): auto-gain (quiet tracks lifted up to ≈+18 dB, loud ones untouched) + bass kick + mid snare + **spectral flux** (broadband jumps, so bass-less phone-speaker mixes still pulse).

### Data
- SQLite `library/raag.db` in `%APPDATA%\RAAG Player` (kept from before the RAAG rename) (8 migrations: tracks, roots, scan state, playback session, collections, attached lyrics, custom media, track edits).
- `shell-state.json` window bounds.
- Preferences in the window's localStorage `raag.prefs.v1`; theme `raag.theme.v1`.
- Lyrics: sidecar `<song>.lrc` (user-visible), or inside the DB when the folder is not writable.

### IPC (≈60 channels, grouped)
`app:` · `diagnostics:` · `library:` (roots, scan, list, search, groups, watcher) · `playback:` (state, play, next/prev, repeat, shuffle, queue ops, playList) · `track:` (lyrics, artwork, thumbnail attach/detach, editInfo/resetInfo) · `lyrics:search`, `lyrics:save` · `favorites:` · `history:` · `playlists:` · `wallpaper:`.

## 4. Lyric Studio — how timing works (and its limits)

1. Audio is decoded offline to 16 kHz mono (+ side channel for stereo).
2. Voice band filter 250–3500 Hz; stereo **centre emphasis** (instruments only in the sides are turned down); level normalised both globally and over a ~10 s local window (so dense, loud songs still show dips between lines).
3. Onsets + phrases (hysteresis gate) are found.
4. Each line gets a weight from its syllables (script-aware; Roman Urdu supported). A Viterbi dynamic programme picks one start per line so each line's share of *voiced* time matches its weight, preferring starts on onsets / after pauses.
5. Lines you locked, or your **singing starts / ends** markers, constrain the solution. Found-online timing for another recording is shifted/stretched onto yours (calibration).
6. Starts snap to the nearest onset (with ≈120 ms tap-lag compensation when you stamp live).

⚠ **Limit:** this finds "loud in the voice band", not "a voice". On real songs with loud instruments the first estimate can be off; that is why every line has a confidence, low ones are flagged, and the markers + live stamping exist. Real accuracy needs either a vocal-separation model (large download) or more user hints. Measuring needs a set of real songs with hand-timed `.lrc` files — we have none yet.

## 5. Settings reference

Settings is two panes (v0.17.0): a section list (Appearance, Playback, Lyrics, Performance, Library, Shortcuts, Updates) and the chosen section; it becomes a tab strip below 900 px. Library holds Add folder / Scan / Watch / data tools; the sidebar no longer has them (Songs header has Add folder + Scan too). The last section is remembered for the session.

Appearance: theme, colour source, **mood** · Wallpaper: enable, dim, blur · Playback: speed, EQ, track fade, gentle sleep timer · Lyrics: backdrop, depth blur, line animation, sung lines, align, case, font, beat intensity, online search consent · Performance mode · Shortcuts editor · Library folders.

## 6. Keyboard

Space play/pause · N/P next/previous · M mute · S shuffle · R repeat · H favorite · Q queue · L lyrics mode · F fullscreen · [ ] speed · ←/→ seek 5 s (Ctrl 15 s) · ↑/↓ volume · 0–9 jump to % · Ctrl+K search · Ctrl+, settings · Alt+←/→ back/forward · Esc close. Letter keys are re-mappable in Settings. In Lyric Studio: Enter stamp, ↑↓ select, ←→ nudge, A audition, L lock, Ctrl+Z undo.

## 7. Build, test, release

- Dev stack: Electron 44, React 19, TypeScript 6 (strict), electron-vite, Vitest, Playwright, electron-builder (NSIS), pnpm workspace.
- Checks: `pnpm exec tsc -b`, eslint, vitest per package, Playwright e2e (needs a rebuild of the renderer first, runs under `xvfb-run`).
- Windows installer: copy the project into the GitHub repo → Actions → **Windows installer** → artifact `RAAG-Player-Setup` (unsigned; see RELEASING.md).

## 8. Privacy

Local only. Network: (1) lyrics search to `lrclib.net` (host-pinned, HTTPS, no redirects, 8 s timeout, 4 MiB cap) **only after consent**; nothing else. Window is sandboxed, context-isolated, CSP restricted. (2) the update check: after launch (switchable in Settings → Updates) the app asks GitHub Releases for `latest.yml`; nothing about you or your library is sent. Downloads happen only on click.

## 9. Known gaps / honest list

1. Not verified on real Windows; unsigned (SmartScreen warning). 2. Audible output never confirmed by a human. 3. Lyric timing and beat quality only validated on synthetic signals. 4. Auto-update is built but untested against a real release; no Help/FAQ/About, no first-run welcome. 5. No mood-from-music (energy/tempo) — mood comes from cover colours only. 6. Lyrics only from `.lrc`/online search, not embedded tags. 7. Single window, English UI only. 8. Moving/renaming a file makes a new track identity. 9. Closing the window quits (tray-hide is opt-in, no UI).

## 10. Options for the future (to discuss)

| Idea | Value | Effort | Notes |
|---|---|---|---|
| Help / FAQ / About / welcome | production feel | S | plan in `docs/NEXT_PHASE_PLAN.md` |
| Auto-update via GitHub Releases | everyone gets new versions | M | public repo; disclose network use; switchable |
| Licence + brand + donations (Ko-fi/Sponsors) | free earning path | S | supporter perks = cosmetic only |
| Measured timing quality | the biggest open risk | M | collect ~10 songs + hand-made LRC, score error in ms, tune |
| Vocal separation model (local, optional download) | much better timing | L | big download, CPU heavy |
| Word-by-word karaoke (enhanced LRC) | premium lyrics | M–L | needs per-word timing |
| Mood from music (energy/tempo → theme motion) | unique | M | uses existing energy profile |
| Gapless playback, crossfade between songs | polish | M | needs second audio element |
| ReplayGain / loudness normalisation | consistency | M | |
| Mini-player / always-on-top, Windows media overlay | desktop feel | M | |
| Playlist import/export (M3U), smart playlists | library power | M | |
| Cover/artist art lookup (online) | nicer library | M | second network use |
| Multi-language UI (Urdu/Hindi/Arabic RTL) | reach | L | |
| Microsoft Store package | no SmartScreen | M | small one-time fee |
| Code signing | trust | $ | free only via open-source programmes |
| Last.fm scrobbling | social | S–M | needs account/keys |

## 11. Version history (short)

0.27.0 Fixes: a song already in a playlist is not added twice by accident (asks "Add again anyway"); lyrics go back to the top when a song repeats and show at once when added later (stale scroll-glide bug); lighter lyric rendering; list/grid/press animations.
0.28.0: 8D orbit is live (drawn from the real audio pan); `D` toggles 8D, `E` the equalizer, both with a player-bar button; volume booster (the volume slider goes 0-200%; above 100% a short hearing warning is asked once per run; limiter; badge in the bar); Settings > Backup & help: export/restore the library (`.raagbackup`, restore applies on restart, current library kept aside; settings/theme not included), error log + copyable problem report (no song names); playlist cover = fanned stack of up to 3 distinct-album covers; shared cover glide (View Transitions) and track-change animations; banners on Albums/Artists/Genres/Playlists/Settings; tidier About; "Jump to now" press fix. The v0.27 script fonts were removed on request.
0.28.1: player-bar controls keep fixed positions (fixed slots for the spectrum, lyrics buttons and booster badge); the previous cover stays until the next song's is ready (no placeholder flash); 8D is levelled up (+5.6 dB make-up, limiter on); Esc closes Now Playing but never leaves fullscreen (F / F11 only); booster moved from Settings onto the volume slider and is never restored at startup; Jump-to-now press fix completed (CSS specificity).
0.28.2: volume is one VLC-style scale 0-200% (`app/volume-level.ts`): arrow keys / slider stop at 100%; the next step up asks (short hearing warning, optional "Don't show this again", also a switch in Settings > Playback) and then continues to 200% behind the limiter; the on-screen display shows the level above 100%.
0.28.3: pressing up at 200% stays at 200% (it used to show 100%: setting the element volume to 1 again counted as hitting the limit).
0.29.0: the Now Playing top bar hides after 2.5 s (was 4 s) and a status strip fades in at the same spot: time, battery (only when the computer reports a real battery; read locally via the Battery Status API) and state chips (Playing/Paused, 8D, EQ, volume above 100%); the on-screen volume display shows the 100-200% range (orange fill, orange number); the lyrics list now eases to where the first line will sit during the 2.4 s before it is sung, instead of jumping when it starts.
0.29.1: the Now Playing status strip moved to the top-right corner and appears only after the top bar has finished fading out (380 ms delay; it leaves at once when the bar returns), so they never overlap.
0.30.0: WebP cover pictures (embedded or `cover.webp` in the folder) now appear in lists and thumbnails, not only in Now Playing (Electron's image decoder cannot read WebP; they are decoded with libwebp/WebAssembly with a 36-megapixel limit). Settings > Backup & help > Backup folder: pick a folder, "Back up now", optional automatic backup at start-up when the last is about a day old; the newest 7 `RAAG-library-*.raagbackup` files are kept; a folder synced by Google Drive for desktop / OneDrive / Dropbox puts them in the cloud (the app itself never connects to those services). Dependencies updated for security (see docs/SECURITY_REVIEW.md).
0.31.0: SoundLab (button in the player bar and a round button at the edge of every Now Playing / lyrics screen; slide-out panel, search, 45 presets in 6 groups, Advanced sliders, your own saved presets kept with the preferences, Reset to Original). Real Web Audio processing: pitch shifter (independent of tempo), reverb (generated room), echo, bass/treble/vocal EQ, band limits, stereo width, auto-pan, distortion, vinyl noise, chopping, wet/dry, final limiter + hard clip; speed uses the element's rate with keep-pitch on/off; 8D presets use the existing 8D engine. Nothing is built while the sound is Original. Files are never changed; the active effect is not restored at start. Songs: select (Ctrl/Shift) and press Delete or use the menu -> Move to Recycle Bin (native confirmation, song ids only cross IPC, only files inside library folders). Large libraries: off-screen album/artist cards and queue rows are skipped by the renderer, grid entry animation limited to the first 24. Cloud backup: docs/CLOUD_BACKUP_PLAN.md + tested core in infrastructure/src/cloud (manifest, incremental plan, Smart Merge restore plan, safe restore paths, OAuth PKCE helpers); Drive client and sign-in not built.
0.32.0: Google Drive backup & restore (opt-in; browser sign-in with PKCE, token encrypted by the OS, own-Drive `RaagPlayer-Backup` folder via the `drive.file` scope; incremental, resumable, verified uploads; restore preview with Smart Merge that never deletes or overwrites local files; playlists, favorites, lyrics and preferences travel too), SoundLab shortcut X + 8D controls moved into it + smoother slide animation, thumbnail disk cache for big libraries.
0.32.1: 8D is a plain on/off in SoundLab only (no D key / player-bar button / manual settings / room), SoundLab slide no longer exposes the page underneath, icons on accent fills choose dark or light by contrast (Auto / Light / Dark setting), background thumbnail warm-up and docs/CACHE_PLAN.md.
0.32.2: volume HUD stays at 200 / 0 at the limits; the 8D switch is removed from SoundLab (8D remains a preset); Settings > Appearance > Icon style (Classic / Material, `data-icon-style`); Retro Radio distortion loudness-matched and the analyser tapped before SoundLab (no more visual glitch).
0.26.0 Equalizer + 8D: live frequency-response curve, 7 more presets, your own saved presets (up to 12), headroom note; 8D audio (HRTF panner orbiting the head, speed/width/room/direction, realtime, no file touched) in Settings > Playback and the player-bar popover tab.
0.25.0 Rename + redesign: everything inside is RAAG now (`@raag/*`, `raag-media`, `raag.db`, `raag.*` keys, `RAAG Player.exe`, profile folder `RAAG Player`); an old `Nova Player` profile is copied once (nothing deleted) and `nova.db` renamed; app id `com.novaplayer.desktop` kept so updates replace the old install. New Home (spotlight, quick tiles), Songs banner, tonal dynamic theming (`--accent-tint/-shade/-text`), sidebar footer back to its original look.

0.24.0 Fixes: gradient-dot on buttons, Open-with for a song outside the library shows a how-to message (no folder added), lyrics follow a live clock and the seek thumb while dragging + drift between lines + closing fade, Now Playing top bar reacts to the mouse only, spectrum Ring removed (Bars/Wave) and redraws at once on a style change while paused, queue polish, sidebar fits short windows, Recently played refreshes in real time.

0.23.0 Polish: beat particles stay spread (home columns + leash, middle never empty), Now Playing top bar hides when idle and returns on hovering the top edge, no native × in search, cover is not beat-driven, no spectrum flash switching to Visualizer, lyrics letter case works on any source case (`app/lyrics-case.ts`), Lyric Studio rewrites the SAME `.lrc` (no `.bak`/second file), opening a song from the system retries until the player plays it.

0.22.0 RAAG rebrand: new name, emblem, wordmark, icons, installer sidebar, About page, once-per-version intro animation (`brand/`, `packages/ui/src/brand/`, `@raag/shared` `brand.ts`); the profile folder `%APPDATA%\\RAAG Player`, app id, `raag.db`, storage keys and the update channel are deliberately unchanged (`main/legacy-profile.ts`). Also: one-click Check & download, differential-size-only display, What's new, lazy Settings / Lyric Studio, sideways-scroll fix.

0.21.1 Lyrics Mode particles are the only beat-reactive visual: `visuals/LyricsParticles.tsx` (canvas, sprite-stamped glow, shake + flare on beat), `floaters.ts` (model), `colour-ease.ts`, `artwork-colours.ts`; prefs `lyricsParticles`, `lyricsParticleIntensity`, `lyricsBeatStrength`, `lyricsParticleDensity`, `lyricsGlowStrength` (old `lyricsBackdrop`, `beatIntensity`, `nowPlayingVisual` removed; "Still" backdrop migrates to particles off). The beat map is analysed only while Lyrics Mode is open with particles on.

0.18.0 Beat engine v2: `audio/beat-map.ts` (STFT 1024 / 10 ms hop at 16 kHz mono -> per-band super-flux -> tempo by autocorrelation with prior -> beat grid by dynamic programming -> per-band hits, energy curve, drops), `audio/beat-timeline.ts` (plays the map against the heard clock, dt-based kick/snare/hat/pulse/impact envelopes, seek-safe), `audio/beat-service.ts` (background analysis of the playing song in 6 ms slices, in-memory LRU of 12 maps, cancel on track change), live detector now dt-based, tempo-aware and per-voice; visual bus merges map over live; particles per voice (kick burst, snare ring, hat sparkle, drop ring); Now Playing cover scale + snare ring + drop flash; subtle player-bar pulse; Settings: Beat effect (Off/Subtle/Balanced/Punchy), Beat timing (-150..+300 ms), status line.

0.17.0 Smoother app (sliding sidebar indicator, staggered entrances, press states, Settings pane fade), sidebar without duplicate playlist list/Add/Scan (moved to Songs header + Settings → Library), Songs header (count + total time, Play, Shuffle, Add folder, Scan), Settings redesigned as two panes (Appearance · Playback · Lyrics · Performance · Library · Shortcuts · Updates; tabs when narrow), responsive down to ~640 px, beat-born particles (Aurora removed), custom smooth lyric scroll + steady Jump to now, stronger Tidy up rules, update size + retry + restart overlay.

0.16.1 HUD reliability (a song ending / repeat-one no longer flashes Pause or Play; volume HUD in both directions and at the limits, also while the slider has focus), softer beat (pulse follows hit strength, slower release, gentler cover/glow), Lyric Studio: edit words in place (double-click / F2), duplicate, merge, shift-from-here, lock all, next-to-check, 0.75× speed. · 0.16 online updates (electron-updater + GitHub Releases), HUD no longer flashes “pause” when a song changes.

0.11 spectrum/beat · 0.12 Lyric Studio · 0.13 styles, shortcuts, fades · 0.14 mood themes · **0.15** magnet removed + "Sung lines", reactive volume/action HUD, premium Karaoke wipe, beat detector for quiet/phone tracks, Studio markers + stereo-centre analysis, this document.
