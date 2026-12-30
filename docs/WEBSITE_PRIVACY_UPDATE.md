# What to change on the website (privacy.html, terms.html, index.html) for v0.32.x

The live privacy page (checked 28 Dec) still says Drive backup is "not available yet / planned" and is dated for 0.31.0. Please update `website/privacy.html`:

1. **Version / date:** "This policy covers version 0.32.2" and a new effective date.
2. **Replace the Google Drive paragraph** with this wording (adapt the HTML tags to the page's style):

> **Google Drive backup (optional).** RAAG Player can back up your library to your own Google Drive. It is off until you press "Connect Google Drive" in Settings. You sign in on Google's own page in your browser; RAAG Player never sees your password. The app asks for two permissions: `drive.file` (access only to files and folders the app itself creates) and `drive.appdata` (a private app-data area). It cannot see your other Drive files. Your songs, lyrics files, playlists, favorites and preferences are uploaded to a folder called "RaagPlayer-Backup" in your Drive; they go from your computer straight to Google and are never sent to the developer or any other server. The sign-in token is stored on your computer, encrypted with the operating system's secure storage (Electron safeStorage), and is never shown to the app's window. "Disconnect" revokes the token and deletes it. Restoring only adds files and playlists; it never deletes or overwrites files on your computer. You can remove the backup at any time by deleting the folder in Google Drive, or revoke access at https://myaccount.google.com/permissions. While the app is in Google's "Testing" mode, the sign-in expires after 7 days and you must connect again.

3. **Data stored on your computer** — add: the sign-in token file (encrypted), a Drive backup settings file, a file-hash cache (so unchanged songs are not read again), and a thumbnail cache (small cover images; it can be deleted at any time and is rebuilt).
4. **Network** — the list should now read: update check (GitHub, can be switched off), lyrics lookup (LRCLIB, only after you agree), Google Drive backup (Google only, only after you connect).
5. **Google API Services User Data Policy:** add one sentence: "RAAG Player's use and transfer of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements."
6. Keep `website/google7f4fba68eecdaaaf.html` (Search Console verification).
