# Google Drive cloud backup — audit, architecture and setup (v0.31.0)

Status: **plan + tested pure core. The Google sign-in, the Drive client and the Settings screen are NOT built yet.** They need the OAuth client you create below, and cannot be verified against real Google from the build machine.

## 1. Audit of what exists (v0.30.0)
- `library-backup.ts` / `auto-backup.ts`: one `.raagbackup` SQLite snapshot (playlists, favorites, history, custom names/tags) into a folder, newest 7 kept. Paths inside are **machine-specific** — fine for the same PC, not for a second PC.
- Lyrics: `.lrc` next to the song, or an "attached lyrics" row (DB). Covers: embedded, folder `cover.*`, or a custom cover (DB).
- Preferences (theme/EQ/8D/lyrics display/SoundLab presets): browser `localStorage` (`raag.prefs.v1`) — **not** in the DB snapshot today.
- Electron hardening (sandbox, contextIsolation, CSP, typed IPC, sender checks) is reused; no new renderer privileges are needed.
- Reuse: backup rotation (atomic `.partial` → rename), IPC validators, `toIpcError`.

## 2. Architecture
```
renderer (Settings ▸ Cloud Backup)  ──typed IPC, no tokens──▶  main
main:  CloudBackupService
        ├─ auth      (pkce.ts: PKCE + loopback 127.0.0.1; tokens in Electron safeStorage, never sent to the renderer)
        ├─ planner   (incremental.ts: what to upload)         ← built + tested
        ├─ manifest  (manifest.ts: content-hash identified)   ← built + tested
        ├─ restore   (restore.ts: Smart Merge preview, safe paths) ← built + tested
        └─ drive client (resumable uploads, injected fetch)   ← next
```
Cloud layout (visible in the user's Drive, created by this app): `RaagPlayer-Backup/{music,lyrics,artwork,library,settings,manifest}`. Files are stored under their content hash + original name; `manifest.json` lists them. Old versions are never overwritten or deleted (backup, not sync).

Rules enforced by the core (all unit-tested): content hash decides identity (renames/moves are not re-uploaded); a changed file is a new item; local deletions never delete cloud copies; an upload counts only after it is verified (interrupted runs resume); restore matches by hash, then by title+artist+album+length (never by path); a different version of the same song is a **conflict** (never overwritten); a local lyrics edit is never replaced silently; restored files go to `<chosen folder>/<artist>/<album>/<file>` built from sanitised segments and never overwrite an existing file; nothing local is ever deleted; a preview (download / present / duplicates / conflicts / lyrics / size) precedes any change.

## 3. What YOU must create (Google Cloud) — I cannot do this for you
1. https://console.cloud.google.com → **New project** (e.g. "RAAG Player").
2. **APIs & Services ▸ Library ▸ Google Drive API ▸ Enable**.
3. **OAuth consent screen** (Google Auth Platform ▸ Branding/Audience): User type **External**; app name, support email, developer email; add your privacy-policy URL when you have one (a one-page GitHub Pages text is enough).
4. **Data access ▸ Add scopes**: `…/auth/drive.file` and `…/auth/drive.appdata`. Both are *non-sensitive* scopes (no Google security assessment). Do **not** add the full `drive` scope.
5. **Clients ▸ Create client ▸ Application type: Desktop app** → copy the **Client ID** (a Desktop client's "secret" is not secret; the app uses PKCE and does not depend on it).
6. While the app is in **Testing**: only the Gmail addresses you add as *Test users* can sign in (max 100) and refresh tokens expire after **7 days**. For real users: **Publish app → In production**. With only non-sensitive scopes this needs basic brand verification (name, logo, domain/privacy link), not the paid security audit.
7. Send me the Client ID (it is not a secret) and I wire it in as a build constant.

## 4. Security notes
Tokens only in main, encrypted with `safeStorage` (Windows DPAPI); disconnect deletes them and revokes at `oauth2.googleapis.com/revoke`. No client secret in the renderer. Loopback server binds 127.0.0.1 on a random port, one request, `state` checked. Songs count against the user's own 15 GB; the app never buys storage and warns before large uploads (≥ 2 GiB).

## 5. Known limitations / honest caveats
- Drive and sign-in are untested against real Google. Everything else in §2 marked "built" is unit-tested with fixtures.
- `drive.file` only sees files this app created: a library already copied by hand into Drive is not seen (use Drive for Desktop on the music folder for that).
- Preferences live in `localStorage` today; they must be exported by the renderer into the settings snapshot (small job, part of the next step).
- Tag-based matching can mis-pair two different songs with identical tags and length (they surface as a *conflict*, never an overwrite).

## 6. Two-computer manual test (once the Drive client exists)
1. PC1: connect, pick folders, Backup Now; check Drive ▸ `RaagPlayer-Backup`. 2. PC2 (fresh install, a few of the same songs in another folder): connect the same account ▸ Restore ▸ read the preview ▸ confirm. 3. Expect: no duplicates of songs already there, missing songs downloaded, playlists/favorites/lyrics/settings present, a differing local version listed as a conflict, no local file deleted.
