import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { DRIVE_SCOPES } from '@raag/infrastructure';
import { createGoogleAuth, type FilePort, type SecureStore } from './google-auth.js';

/** Fake OS encryption: reversible but NOT readable as plain text, so a test can prove the token is never stored in the clear. */
const secure = (available = true): SecureStore => ({ isAvailable: () => available, encrypt: (s) => Buffer.from(s).reverse(), decrypt: (d) => Buffer.from(d).reverse().toString() });
const memoryFile = () => {
  const box = { data: undefined as Uint8Array | undefined };
  const port: FilePort = { read: async () => box.data, write: async (d) => void (box.data = d), remove: async () => void (box.data = undefined) };
  return { box, port };
};

interface Google { posts: { url: string; body: URLSearchParams }[]; respond: (body: URLSearchParams) => { status: number; json: unknown } }
function setup(opts: { available?: boolean; scope?: string; refresh?: boolean; timeoutMs?: number; clock?: { t: number } } = {}) {
  const file = memoryFile();
  const clock = opts.clock ?? { t: 1_000_000 };
  const google: Google = {
    posts: [],
    respond: (body) => {
      if (body.get('grant_type') === 'authorization_code') return { status: 200, json: { access_token: 'AT1', refresh_token: opts.refresh === false ? undefined : 'RT1', expires_in: 3600, scope: opts.scope ?? DRIVE_SCOPES.join(' ') } };
      return { status: 200, json: { access_token: 'AT2', expires_in: 3600, scope: DRIVE_SCOPES.join(' ') } };
    },
  };
  const opened: string[] = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = new URLSearchParams(String(init?.body ?? ''));
    google.posts.push({ url: String(url), body });
    const r = String(url).includes('revoke') ? { status: 200, json: {} } : google.respond(body);
    return new Response(JSON.stringify(r.json), { status: r.status });
  }) as typeof fetch;
  const logs: string[] = [];
  const auth = createGoogleAuth({
    clientId: 'cid', clientSecret: 'shh', fetch: fakeFetch, secure: secure(opts.available), file: file.port,
    openExternal: async (url) => void opened.push(url), random: (n) => randomBytes(n), sha256: (d) => createHash('sha256').update(d).digest(),
    now: () => clock.t, log: (m) => void logs.push(m), ...(opts.timeoutMs !== undefined && { timeoutMs: opts.timeoutMs }),
  });
  /** Plays the browser: waits for the consent URL, then hits the loopback redirect. */
  const browser = async (mutate: (u: URL) => string = (u) => `${u.searchParams.get('redirect_uri')}?code=THECODE&state=${u.searchParams.get('state')}`) => {
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    const consent = new URL(opened[0]!);
    return fetch(mutate(consent));
  };
  return { auth, file, google, opened, browser, logs, clock };
}

describe('Google sign-in (desktop, PKCE)', () => {
  it('full flow: browser opens with PKCE + minimum scopes, the code is exchanged with the verifier, the token is stored ENCRYPTED', async () => {
    const t = setup();
    const connecting = t.auth.connect();
    const page = await t.browser();
    expect(page.status).toBe(200);
    expect(await connecting).toEqual({ ok: true });
    const consent = new URL(t.opened[0]!);
    expect(consent.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(consent.searchParams.get('scope')).toBe(DRIVE_SCOPES.join(' '));
    const exchange = t.google.posts[0]!.body;
    expect(exchange.get('code')).toBe('THECODE');
    expect(createHash('sha256').update(exchange.get('code_verifier')!).digest('base64url')).toBe(consent.searchParams.get('code_challenge'));
    expect(exchange.get('redirect_uri')).toBe(consent.searchParams.get('redirect_uri'));
    expect(Buffer.from(t.file.box.data!).toString()).not.toContain('RT1');
    expect(Buffer.from(t.file.box.data!).reverse().toString()).toContain('RT1');
    expect(await t.auth.isConnected()).toBe(true);
  });
  it('a wrong state (another page poking the port) is ignored; the real redirect still completes', async () => {
    const t = setup();
    const connecting = t.auth.connect();
    await vi.waitFor(() => expect(t.opened).toHaveLength(1));
    const redirect = new URL(t.opened[0]!).searchParams.get('redirect_uri')!;
    expect((await fetch(`${redirect}?code=EVIL&state=wrong`)).status).toBe(400);
    expect((await fetch(`${redirect}favicon.ico`)).status).toBe(404);
    await t.browser();
    expect(await connecting).toEqual({ ok: true });
    expect(t.google.posts[0]!.body.get('code')).toBe('THECODE');
  });
  it('denying on Google\'s screen ends the sign-in without a token', async () => {
    const t = setup();
    const connecting = t.auth.connect();
    await t.browser((u) => `${u.searchParams.get('redirect_uri')}?error=access_denied&state=${u.searchParams.get('state')}`);
    expect(await connecting).toEqual({ ok: false, reason: 'denied' });
    expect(t.file.box.data).toBeUndefined();
  });
  it('times out when nobody finishes in the browser, and the port is released', async () => {
    const t = setup({ timeoutMs: 50 });
    expect(await t.auth.connect()).toEqual({ ok: false, reason: 'timeout' });
    await expect(fetch(new URL(t.opened[0]!).searchParams.get('redirect_uri')!)).rejects.toThrow();
  });
  it('cancel works; a second connect while one waits is refused', async () => {
    const t = setup();
    const first = t.auth.connect();
    await vi.waitFor(() => expect(t.opened).toHaveLength(1));
    expect(await t.auth.connect()).toEqual({ ok: false, reason: 'busy' });
    t.auth.cancelConnect();
    expect(await first).toEqual({ ok: false, reason: 'denied' });
  });
  it('refuses to sign in when the OS cannot encrypt (no token is ever kept in the clear)', async () => {
    const t = setup({ available: false });
    expect(await t.auth.connect()).toEqual({ ok: false, reason: 'unavailable' });
    expect(t.opened).toEqual([]);
  });
  it('one scope unticked, or no refresh token: refused and nothing stored', async () => {
    for (const o of [{ scope: DRIVE_SCOPES[0] }, { refresh: false }]) {
      const t = setup(o);
      const c = t.auth.connect();
      await t.browser();
      expect(await c).toEqual({ ok: false, reason: 'scopes' });
      expect(t.file.box.data).toBeUndefined();
    }
  });
  it('access token: cached while valid, refreshed with the stored token when near expiry, and a new instance reads the stored token', async () => {
    const clock = { t: 1_000_000 };
    const t = setup({ clock });
    const c = t.auth.connect();
    await t.browser();
    await c;
    expect(await t.auth.getAccessToken()).toBe('AT1');
    expect(t.google.posts).toHaveLength(1); // cached
    clock.t += 3_560_000;
    expect(await t.auth.getAccessToken()).toBe('AT2');
    expect(t.google.posts.at(-1)!.body.get('refresh_token')).toBe('RT1');
    expect(t.google.posts.at(-1)!.body.get('client_secret')).toBe('shh');
    const again = createGoogleAuth({ clientId: 'cid', clientSecret: '', fetch: (async (_u: string | URL | Request, init?: RequestInit) => { t.google.posts.push({ url: '', body: new URLSearchParams(String(init?.body)) }); return new Response(JSON.stringify({ access_token: 'AT3', expires_in: 3600, scope: DRIVE_SCOPES.join(' ') })); }) as typeof fetch, secure: secure(), file: t.file.port, openExternal: async () => undefined, random: (n) => randomBytes(n), sha256: (d) => createHash('sha256').update(d).digest(), now: () => clock.t, log: () => undefined });
    expect(await again.getAccessToken()).toBe('AT3');
    expect(t.google.posts.at(-1)!.body.has('client_secret')).toBe(false);
  });
  it('a revoked or expired refresh token (invalid_grant) deletes the stored token and asks to reconnect', async () => {
    const clock = { t: 1_000_000 };
    const t = setup({ clock });
    const c = t.auth.connect();
    await t.browser();
    await c;
    clock.t += 3_600_000;
    t.google.respond = () => ({ status: 400, json: { error: 'invalid_grant' } });
    await expect(t.auth.getAccessToken()).rejects.toMatchObject({ kind: 'auth' });
    expect(t.file.box.data).toBeUndefined();
    expect(await t.auth.isConnected()).toBe(false);
    await expect(t.auth.getAccessToken()).rejects.toMatchObject({ kind: 'auth' });
  });
  it('a Google outage is a network error, NOT a forced re-login', async () => {
    const clock = { t: 1_000_000 };
    const t = setup({ clock });
    const c = t.auth.connect();
    await t.browser();
    await c;
    clock.t += 3_600_000;
    t.google.respond = () => ({ status: 503, json: {} });
    await expect(t.auth.getAccessToken()).rejects.toMatchObject({ kind: 'network' });
    expect(await t.auth.isConnected()).toBe(true);
  });
  it('disconnect revokes at Google and deletes the stored token', async () => {
    const t = setup();
    const c = t.auth.connect();
    await t.browser();
    await c;
    await t.auth.disconnect();
    expect(t.google.posts.at(-1)!.url).toContain('revoke');
    expect(t.google.posts.at(-1)!.body.get('token')).toBe('RT1');
    expect(t.file.box.data).toBeUndefined();
    expect(await t.auth.isConnected()).toBe(false);
  });
});
