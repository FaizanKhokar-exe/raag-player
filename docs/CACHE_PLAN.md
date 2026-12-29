# Cache plan (v0.32.1) — what is cached today, what is next, and what we should decide together

Goal: a big library (300+ songs, later thousands) should feel instant, on every start, without ever risking stale or wrong data and without touching the user's music files.

## 1. What is cached today
| Layer | What | Where | Lifetime / limit | Safe against stale data? |
|---|---|---|---|---|
| Cover thumbnails (renderer) | received JPEGs (LRU), one shared request per cover, newest-first, at most a few in flight | renderer memory (`thumbnail-cache.ts`) | per run; cleared when the library changes | yes (cleared on change) |
| Cover thumbnails (main, memory) | decoded + resized JPEGs | main memory LRU (600 entries / 24 MB) | per run | keyed by picture content |
| Cover thumbnails (main, DISK, v0.31.1) | `<sha1 of picture>-<sm|md>` JPEG files | `<userData>/thumbnails` | 200 MB budget, oldest trimmed at start | yes: a changed picture is a different key |
| **Thumbnail warm-up (v0.32.1)** | the small covers are pre-built in the background into the disk cache, one at a time with pauses, 20 s after start and 3 s after each scan | same disk cache | skips what already exists; a newer run cancels an older one | same keys |
| Library page rendering | `content-visibility: auto` on grid tiles and queue rows; grid entrance animation limited to the first 24 tiles | CSS | n/a | n/a |
| Accent palette of a cover | palette per picture | renderer memory (small LRU) | per run | keyed by picture |
| Seek-hover energy profile | loudness per slice | renderer memory per track | per run | per track |
| Drive backup: file hashes | sha-256 + md5 by `path|size|mtime` | `<userData>/cloud-hash-cache.json` | until the file changes | yes (size + mtime in the key) |

## 2. Where the time still goes (measured/estimated, to confirm on your 300-song library with the perf harness `RAAG_PERF=1`)
1. First start after install: every cover is decoded once (now spread out by the warm-up instead of happening while you scroll).
2. Renderer start: the whole track list is sent to the window and every row is created. Fine up to a few thousand; the real cost is image work, not the list.
3. Seek-hover preview decodes the whole song the first time you hover it (a few hundred ms for big files).
4. Accent extraction decodes the full-size cover for every song change.

## 3. Proposed next layers (each is independent; none changes music files)
A. **Persist accent palettes** (tiny JSON, keyed by picture hash) so the first play after a restart already has its colours. Needs one small IPC pair or main-side computation.
B. **Persist the energy profile** per track (key: track id + size + modified time, ~160 numbers each) in a single JSON file; invalidated when size/mtime change.
C. **Startup snapshot of the library list** (small file) so the window can draw the list before SQLite answers; replaced as soon as the real answer arrives. Only worth it if start-up is measurably slow with thousands of songs.
D. **Cache-size controls** in Settings: show size, "Clear cache" button (it only deletes derived files, never music), choose budget (100 MB / 200 MB / 500 MB / unlimited).
E. **Warm-up policy**: pause the warm-up while a song is being scanned or on battery; cap CPU use.

## 4. Rules every cache must follow (already followed above)
- A cache can always be deleted and rebuilt; nothing is stored there that cannot be derived from the music files.
- Keys contain what makes the data valid (content hash, or size + modified time). No "time to live" guessing.
- A failing cache (full disk, corrupt file) is never fatal: the app just does the work again.
- Nothing leaves the computer. Caches are not part of the Drive backup.

## 5. Questions for our discussion
1. How many songs should we design for: 1,000? 10,000? (decides whether C is needed).
2. Should the cache be visible in Settings (D), and should there be a "low disk space" mode?
3. Is a one-time "Preparing your library…" progress line on the first start acceptable, or should it stay invisible?
4. Anything specific that feels slow to you (which screen, which action)? A concrete example is worth more than any guess.
