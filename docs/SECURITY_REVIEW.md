# RAAG Player - security review (v0.30.0)

An honest snapshot, not a certification. No third-party penetration test or code audit has been done.

## What was checked (2026-12-24)
- `pnpm audit` (the registry's published advisories), before and after updating.
- Electron hardening already in the code (read from source): `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`; new windows denied and navigation kept on the app page (`window-policy.ts`); a strict content-security policy (tested); a typed preload bridge with an allow-list of IPC channels; every IPC request validated in the main process and every sender checked; the renderer never supplies file paths (they come from system dialogs); the media protocol only serves files inside registered music folders (links resolved).
- Privacy: no telemetry, no accounts, no background network. The only network features are the one-click update check/download (GitHub Releases) and the optional lyrics search (LRCLIB, pinned host, HTTPS only).

## Findings
| | Before | After this update |
|---|---|---|
| Shipped dependencies (`pnpm audit --prod`) | 3: electron-updater's `builder-util-runtime` (high), `semver` (moderate), and `pnpm` (critical; a build tool, not shipped) | `pnpm` only |
| Electron itself | 44.4.5 with 2 advisories (high: certificate mitigation, moderate: pointer-lock frame attribution) | 44.13.3, none reported |
| Whole tree (`pnpm audit`) | 79 (4 critical, 43 high) | 78; **all remaining are build/test tools** (vite, vitest, eslint, electron-builder's `tar`, `undici`, ...) that run on a developer machine or in CI and are not inside the installer |

Not changed on purpose: the dev-tool advisories (upgrading vite/vitest/eslint majors is a separate, riskier change; they never process untrusted input in the shipped app). The pnpm advisory concerns installing dependencies on a developer machine (upgrade pnpm to >= 12.10.0 when convenient).

## New code in v0.28-0.30 that handles untrusted input
- WebP covers are decoded by libwebp compiled to WebAssembly (`@jsquash/webp`, Apache-2.0). The declared size is read from the header and anything over 36 megapixels is refused before decoding; failures return "no picture", never an exception.
- Backup files: validated as SQLite with the expected tables before they can be restored; restore only happens at next start; the current library is kept aside.
- Backup folder: the path comes only from the system folder dialog; only RAAG's own file name pattern is ever deleted; writes go to a `.partial` file and are renamed.

## Known gaps
- The installer is **not code-signed** (Windows SmartScreen will warn).
- No automated dependency-update bot, no SBOM, and CI does not run `pnpm audit`.
- Not tested on Windows by a person yet.
