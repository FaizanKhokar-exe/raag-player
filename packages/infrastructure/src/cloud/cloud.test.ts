import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { EMPTY_MANIFEST, parseManifest, totalBytes, withUploaded, type BackupItem, type Manifest } from './manifest.js';
import { LARGE_UPLOAD_BYTES, planIncremental } from './incremental.js';
import { planRestore, restoreTarget, safeSegment, type LocalSong } from './restore.js';
import { buildAuthUrl, createPkce, hasRequiredScopes, needsRefresh, parseCallback, parseTokenResponse, DRIVE_SCOPES } from './pkce.js';

const h = (s: string): string => createHash('sha256').update(s).digest('hex');
const audio = (name: string, title = name, artist = 'A', album = 'Al', size = 1000, dur = 200): BackupItem => ({ id: h(name), kind: 'audio', hash: h(name), size, fileName: `${name}.mp3`, song: { title, artist, album, durationSec: dur } });
const lyrics = (song: string, text = 'l'): BackupItem => ({ id: h(song + text), kind: 'lyrics', hash: h(song + text), size: 10, fileName: `${song}.lrc`, forSong: h(song) });
const done = (items: BackupItem[]): Manifest => items.reduce((m, i) => withUploaded(m, i, `r-${i.hash.slice(0, 6)}`, 5), EMPTY_MANIFEST('PC1', 1));

describe('manifest', () => {
  it('round-trips through JSON and drops malformed entries', () => {
    const m = done([audio('a'), lyrics('a')]);
    expect(parseManifest(JSON.parse(JSON.stringify(m)))).toEqual(m);
    const dirty = { version: 1, items: [{ kind: 'audio', hash: 'nothex', size: 1, fileName: 'x' }, { kind: 'evil', hash: h('z'), size: 1, fileName: 'x' }, null, audio('ok')], deviceName: 5 };
    const parsed = parseManifest(dirty)!;
    expect(parsed.items).toHaveLength(1);
    expect(parsed.deviceName).toBe('Unknown device');
    expect(parseManifest({ version: 2, items: [] })).toBeUndefined();
    expect(parseManifest('x')).toBeUndefined();
  });
  it('withUploaded returns a new manifest and never mutates the old one', () => {
    const base = EMPTY_MANIFEST('PC', 1);
    const next = withUploaded(base, audio('a'), 'rid', 9);
    expect(base.items).toHaveLength(0);
    expect(next.items[0]).toMatchObject({ remoteId: 'rid', uploadedAtMs: 9 });
    expect(withUploaded(next, audio('a'), 'rid2', 10).items).toHaveLength(1);
  });
});

describe('incremental backup', () => {
  it('first run uploads everything, audio before lyrics; second run uploads nothing', () => {
    const local = [lyrics('a'), audio('b'), audio('a')];
    const first = planIncremental(local, undefined);
    expect(first.upload.map((i) => i.kind)).toEqual(['audio', 'audio', 'lyrics']);
    const again = planIncremental(local, done(local));
    expect(again.upload).toEqual([]);
    expect(again.alreadyBacked).toBe(3);
  });
  it('uploads only what is new or modified; a renamed/moved file (same content) is not uploaded again', () => {
    const a = audio('a');
    const m = done([a]);
    expect(planIncremental([{ ...a, fileName: 'renamed.mp3' }], m).upload).toEqual([]);
    const edited = audio('a-edited', 'a');
    const plan = planIncremental([edited, audio('new')], m);
    expect(plan.upload.map((i) => i.hash).sort()).toEqual([edited.hash, h('new')].sort());
    expect(plan.keptOnly).toBe(1); // the old copy is kept, never overwritten
  });
  it('an edited lyrics file is a new item; the same content twice locally is uploaded once', () => {
    const m = done([audio('a'), lyrics('a', 'v1')]);
    expect(planIncremental([audio('a'), lyrics('a', 'v2')], m).upload).toHaveLength(1);
    expect(planIncremental([audio('x'), audio('x')], undefined).upload).toHaveLength(1);
  });
  it('a file deleted locally is never deleted from the cloud', () => {
    const m = done([audio('a'), audio('b')]);
    const plan = planIncremental([audio('a')], m);
    expect(plan.keptOnly).toBe(1);
    expect(plan.upload).toEqual([]);
  });
  it('interrupted upload: only VERIFIED uploads count, so the rest is planned again', () => {
    const items = [audio('a'), audio('b'), audio('c')];
    let m = EMPTY_MANIFEST('PC', 1);
    m = withUploaded(m, items[0]!, 'r1', 2); // the run died after the first one
    const resume = planIncremental(items, m);
    expect(resume.upload.map((i) => i.fileName)).toEqual(['b.mp3', 'c.mp3']);
    const unverified: Manifest = { ...m, items: [...m.items, { ...items[1]! }] }; // listed without a remoteId = not uploaded
    expect(planIncremental(items, unverified).upload).toHaveLength(2);
  });
  it('warns before a large upload', () => {
    expect(planIncremental([audio('big', 'b', 'a', 'a', LARGE_UPLOAD_BYTES)], undefined).largeUpload).toBe(true);
    expect(planIncremental([audio('small')], undefined).largeUpload).toBe(false);
    expect(totalBytes([{ size: 2 }, { size: 3 }])).toBe(5);
  });
});

describe('Smart Merge restore', () => {
  const song = (name: string, extra: Partial<LocalSong> = {}): LocalSong => ({ hash: h(name), song: { title: name, artist: 'A', album: 'Al', durationSec: 200 }, path: `/x/${name}.mp3`, ...extra });
  it('PC1 -> PC2 with an empty library: everything downloads, with its lyrics', () => {
    const remote = done([audio('a'), audio('b'), lyrics('a')]);
    const plan = planRestore(remote, []);
    expect(plan.download).toHaveLength(2);
    expect(plan.lyricsToRestore).toHaveLength(1);
    expect(plan.downloadBytes).toBe(2010);
  });
  it('matches by content, not by path: the same song in a different folder is already present', () => {
    const plan = planRestore(done([audio('a')]), [song('a', { path: 'D:\\Other\\Place\\whatever.mp3' })]);
    expect(plan.alreadyPresent).toHaveLength(1);
    expect(plan.download).toEqual([]);
  });
  it('same song, different file (other bitrate): a conflict, never an overwrite or a second silent copy', () => {
    const plan = planRestore(done([audio('a')]), [{ hash: h('other-encode'), song: { title: 'a', artist: 'A', album: 'Al', durationSec: 201 }, path: '/m/a.mp3' }]);
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0]!.localPath).toBe('/m/a.mp3');
    expect(plan.download).toEqual([]);
  });
  it('identity match is case/space-insensitive; a clearly different length is a different song', () => {
    const remote = done([audio('a', 'Hello  World')]);
    expect(planRestore(remote, [{ hash: undefined, song: { title: 'hello world', artist: 'a', album: 'AL', durationSec: 200 }, path: 'p' }]).conflicts).toHaveLength(1);
    expect(planRestore(remote, [{ hash: undefined, song: { title: 'hello world', artist: 'a', album: 'AL', durationSec: 320 }, path: 'p' }]).download).toHaveLength(1);
  });
  it('duplicates in the cloud are used once', () => {
    const a = audio('a');
    const remote: Manifest = { ...done([a]), items: [a, { ...a, fileName: 'copy.mp3' }] };
    const plan = planRestore(remote, []);
    expect(plan.download).toHaveLength(1);
    expect(plan.duplicates).toBe(1);
  });
  it('lyrics: restored when missing, a local edit is a conflict (never replaced), orphan lyrics are skipped', () => {
    const remote = done([audio('a'), lyrics('a', 'cloud'), audio('b'), lyrics('b', 'cloud'), lyrics('ghost', 'x')]);
    const local = [song('a', { lyricsHash: h('a' + 'mine') }), song('b')];
    const plan = planRestore(remote, local);
    expect(plan.lyricsConflicts.map((c) => c.remote.fileName)).toEqual(['a.lrc']);
    expect(plan.lyricsToRestore.map((i) => i.fileName)).toEqual(['b.lrc']);
    expect(planRestore(done([lyrics('a', 'same')]).items.length ? done([audio('a'), lyrics('a', 'same')]) : remote, [song('a', { lyricsHash: h('asame') })]).lyricsConflicts).toEqual([]); // identical lyrics: nothing to do
  });
  it('never plans to delete anything local: local-only songs do not appear in the plan', () => {
    const plan = planRestore(done([audio('a')]), [song('a'), song('only-here')]);
    expect(JSON.stringify(plan)).not.toContain('only-here');
  });
  it('reports settings / library presence for the preview', () => {
    const remote: Manifest = { ...done([]), library: { hash: h('l'), remoteId: 'r', uploadedAtMs: 1 }, settings: { hash: h('s'), remoteId: 'r2', uploadedAtMs: 1 } };
    expect(planRestore(remote, [])).toMatchObject({ hasLibrary: true, hasSettings: true });
  });
});

describe('restore paths', () => {
  it('stays inside the chosen folder whatever the names say', () => {
    for (const bad of ['../../Windows/evil.dll', '..\\..\\x', 'C:\\x.mp3', 'a/b/c.mp3', 'CON', 'nul.mp3', '...', '']) {
      const p = restoreTarget('/music', { fileName: bad, song: { title: 't', artist: '../..', album: 'C:\\', durationSec: 1 } }, () => false);
      expect(p.startsWith('/music/')).toBe(true);
      expect(p.split('/').slice(2).every((seg) => seg !== '..' && !seg.includes('\\') && !seg.includes(':'))).toBe(true);
    }
    expect(safeSegment('CON', 'x')).toBe('x');
  });
  it('never overwrites an existing file', () => {
    const taken = new Set(['/m/A/Al/s.mp3', '/m/A/Al/s (restored).mp3']);
    expect(restoreTarget('/m/', { fileName: 's.mp3', song: { title: 's', artist: 'A', album: 'Al', durationSec: 1 } }, (p) => taken.has(p))).toBe('/m/A/Al/s (restored 2).mp3');
  });
});

describe('OAuth (PKCE, desktop)', () => {
  const pkce = createPkce((n) => randomBytes(n), (d) => createHash('sha256').update(d).digest());
  it('creates a valid RFC 7636 verifier and the matching S256 challenge', () => {
    expect(pkce.verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(pkce.challenge).toBe(createHash('sha256').update(pkce.verifier).digest('base64url'));
    expect(createPkce((n) => randomBytes(n), (d) => createHash('sha256').update(d).digest()).verifier).not.toBe(pkce.verifier);
  });
  it('builds the consent URL: minimum scopes, S256, offline, state; no client secret anywhere', () => {
    const url = new URL(buildAuthUrl({ clientId: 'cid.apps.googleusercontent.com', redirectUri: 'http://127.0.0.1:5123/', state: 'st', challenge: pkce.challenge }));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('scope')).toBe(DRIVE_SCOPES.join(' '));
    expect(url.searchParams.get('scope')).not.toContain('auth/drive ');
    expect(url.search).not.toContain('secret');
  });
  it('the callback must carry the same state; denial and missing code are refused', () => {
    expect(parseCallback('/?code=abc&state=st', 'st')).toEqual({ ok: true, code: 'abc' });
    expect(parseCallback('/?code=abc&state=other', 'st')).toEqual({ ok: false, reason: 'state-mismatch' });
    expect(parseCallback('/?code=abc', 'st')).toEqual({ ok: false, reason: 'state-mismatch' });
    expect(parseCallback('/?error=access_denied&state=st', 'st')).toEqual({ ok: false, reason: 'denied' });
    expect(parseCallback('/?state=st', 'st')).toEqual({ ok: false, reason: 'no-code' });
    expect(parseCallback('/?code=abc&state=', '')).toEqual({ ok: false, reason: 'state-mismatch' });
  });
  it('token responses: parsed, expiry computed, junk rejected, scopes checked, refresh margin', () => {
    const t = parseTokenResponse({ access_token: 'at', refresh_token: 'rt', expires_in: 3599, scope: DRIVE_SCOPES.join(' ') }, 1000);
    expect(t).toMatchObject({ accessToken: 'at', refreshToken: 'rt', expiresAtMs: 1000 + 3_599_000 });
    expect(hasRequiredScopes(t.scope)).toBe(true);
    expect(hasRequiredScopes(DRIVE_SCOPES[0])).toBe(false);
    expect(() => parseTokenResponse({}, 0)).toThrow();
    expect(() => parseTokenResponse(null, 0)).toThrow();
    expect(needsRefresh(t, 1000)).toBe(false);
    expect(needsRefresh(t, t.expiresAtMs - 30_000)).toBe(true);
  });
});
