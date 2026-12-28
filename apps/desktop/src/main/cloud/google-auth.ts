import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { DRIVE_SCOPES, DriveError, buildAuthUrl, createPkce, GOOGLE_TOKEN_URL, hasRequiredScopes, needsRefresh, parseCallback, parseTokenResponse, type TokenSet } from '@raag/infrastructure';

/**
 * Google sign-in for the desktop app (v0.32.0): system browser + PKCE + a one-shot loopback server on 127.0.0.1. Runs ONLY in the main
 * process. The refresh token is stored encrypted (Electron safeStorage = Windows DPAPI) and never leaves main; the renderer only ever
 * learns "connected as <email>". Every outside effect is a port, so the whole flow is tested without a browser or Google.
 */
export const GOOGLE_CLIENT_ID = '247932644046-ktbgtfa6mau10m9hcgicikoqmqklpobr.apps.googleusercontent.com';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const SIGN_IN_TIMEOUT_MS = 3 * 60_000;

export interface SecureStore {
  isAvailable(): boolean;
  encrypt(plain: string): Uint8Array;
  decrypt(data: Uint8Array): string;
}
export interface FilePort {
  read(): Promise<Uint8Array | undefined>;
  write(data: Uint8Array): Promise<void>;
  remove(): Promise<void>;
}

export interface GoogleAuthDependencies {
  readonly clientId: string;
  /** A Desktop client's "secret" is not secret (PKCE protects the flow) but Google's token endpoint still asks for it: supplied at build time, never committed. */
  readonly clientSecret: string;
  readonly fetch: typeof fetch;
  readonly openExternal: (url: string) => Promise<void>;
  readonly secure: SecureStore;
  readonly file: FilePort;
  readonly random: (n: number) => Uint8Array;
  readonly sha256: (data: Uint8Array) => Uint8Array;
  readonly now: () => number;
  readonly timeoutMs?: number;
  readonly log: (message: string, error?: unknown) => void;
}

export type ConnectResult = { readonly ok: true } | { readonly ok: false; readonly reason: 'unavailable' | 'denied' | 'timeout' | 'scopes' | 'failed' | 'busy' };

export interface GoogleAuth {
  /** Whether a refresh token is stored. */
  isConnected(): Promise<boolean>;
  connect(): Promise<ConnectResult>;
  /** Cancels a sign-in that is waiting for the browser. */
  cancelConnect(): void;
  /** A valid access token (refreshed when needed). Throws DriveError('auth') when the person must reconnect. */
  getAccessToken(force?: boolean): Promise<string>;
  /** Revokes at Google (best effort) and deletes the stored token. */
  disconnect(): Promise<void>;
}

const SUCCESS_PAGE = '<!doctype html><meta charset="utf-8"><title>RAAG Player</title><body style="font:16px system-ui;background:#111;color:#eee;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h1 style="font-weight:600">You are connected</h1><p>You can close this tab and go back to RAAG Player.</p></div>';
const FAIL_PAGE = '<!doctype html><meta charset="utf-8"><title>RAAG Player</title><body style="font:16px system-ui;background:#111;color:#eee;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h1 style="font-weight:600">Sign-in was not completed</h1><p>Go back to RAAG Player and try again.</p></div>';

export function createGoogleAuth(deps: GoogleAuthDependencies): GoogleAuth {
  let access: TokenSet | undefined;
  let refreshToken: string | undefined;
  let loaded = false;
  let pending: { server: http.Server; cancel: () => void } | undefined;

  async function load(): Promise<void> {
    if (loaded) return;
    loaded = true;
    try {
      const data = await deps.file.read();
      if (data !== undefined && deps.secure.isAvailable()) {
        const parsed = JSON.parse(deps.secure.decrypt(data)) as { refreshToken?: unknown };
        if (typeof parsed.refreshToken === 'string' && parsed.refreshToken !== '') refreshToken = parsed.refreshToken;
      }
    } catch (error) {
      deps.log('[raag] stored Google token unreadable; sign in again', error);
      await deps.file.remove().catch(() => undefined);
    }
  }

  async function tokenRequest(params: Record<string, string>): Promise<{ ok: true; token: TokenSet } | { ok: false; status: number; error: string }> {
    const body = new URLSearchParams({ client_id: deps.clientId, ...(deps.clientSecret !== '' && { client_secret: deps.clientSecret }), ...params });
    let response: Response;
    try {
      response = await deps.fetch(GOOGLE_TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() });
    } catch {
      throw new DriveError('Could not reach Google. Check the internet connection.', 'network');
    }
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) return { ok: false, status: response.status, error: typeof json['error'] === 'string' ? json['error'] : 'unknown' };
    try {
      return { ok: true, token: parseTokenResponse(json, deps.now()) };
    } catch {
      return { ok: false, status: 502, error: 'bad_response' };
    }
  }

  return {
    async isConnected() {
      await load();
      return refreshToken !== undefined;
    },

    async connect() {
      if (pending !== undefined) return { ok: false, reason: 'busy' };
      if (!deps.secure.isAvailable()) return { ok: false, reason: 'unavailable' }; // without OS encryption a token would sit in the clear: refuse
      const pkce = createPkce(deps.random, deps.sha256);
      const state = Buffer.from(deps.random(24)).toString('base64url');
      const outcome = await new Promise<{ code: string; redirectUri: string } | 'denied' | 'timeout' | 'failed'>((resolve) => {
        let done = false;
        const finish = (value: { code: string; redirectUri: string } | 'denied' | 'timeout' | 'failed'): void => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          pending = undefined;
          server.close();
          server.closeAllConnections();
          resolve(value);
        };
        const server = http.createServer((request, response) => {
          if (request.method !== 'GET' || request.url === undefined || !request.url.startsWith('/?')) {
            response.writeHead(404).end(); // favicon and strays: ignored, the sign-in keeps waiting
            return;
          }
          const result = parseCallback(request.url, state);
          response.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(result.ok ? SUCCESS_PAGE : FAIL_PAGE);
          if (result.ok) finish({ code: result.code, redirectUri: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` });
          else if (result.reason === 'denied') finish('denied');
          // a wrong `state` (some other page poking the port) is ignored and the sign-in keeps waiting
        });
        const timer = setTimeout(() => finish('timeout'), deps.timeoutMs ?? SIGN_IN_TIMEOUT_MS);
        pending = { server, cancel: () => finish('denied') };
        server.on('error', () => finish('failed'));
        server.listen(0, '127.0.0.1', () => {
          const port = (server.address() as AddressInfo).port;
          const url = buildAuthUrl({ clientId: deps.clientId, redirectUri: `http://127.0.0.1:${port}/`, state, challenge: pkce.challenge });
          deps.openExternal(url).catch((error: unknown) => {
            deps.log('[raag] could not open the browser', error);
            finish('failed');
          });
        });
      });
      if (outcome === 'denied' || outcome === 'timeout' || outcome === 'failed') return { ok: false, reason: outcome };
      const exchanged = await tokenRequest({ grant_type: 'authorization_code', code: outcome.code, code_verifier: pkce.verifier, redirect_uri: outcome.redirectUri }).catch(() => undefined);
      if (exchanged === undefined || !exchanged.ok) {
        if (exchanged !== undefined) deps.log(`[raag] Google token exchange refused: ${exchanged.error}`);
        return { ok: false, reason: 'failed' };
      }
      if (!hasRequiredScopes(exchanged.token.scope) || exchanged.token.refreshToken === undefined) return { ok: false, reason: 'scopes' }; // a box was unticked on Google's screen
      refreshToken = exchanged.token.refreshToken;
      access = exchanged.token;
      loaded = true;
      await deps.file.write(deps.secure.encrypt(JSON.stringify({ refreshToken, scope: DRIVE_SCOPES.join(' ') })));
      return { ok: true };
    },

    cancelConnect() {
      pending?.cancel();
    },

    async getAccessToken(force = false) {
      await load();
      if (refreshToken === undefined) throw new DriveError('Not connected to Google Drive.', 'auth');
      if (!force && access !== undefined && !needsRefresh(access, deps.now())) return access.accessToken;
      const result = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
      if (!result.ok) {
        if (result.error === 'invalid_grant' || result.status === 400 || result.status === 401) {
          // revoked, or a Testing-mode token that passed its 7 days: the person must sign in again
          refreshToken = undefined;
          access = undefined;
          await deps.file.remove().catch(() => undefined);
          throw new DriveError('Google sign-in expired. Please connect again.', 'auth', 401);
        }
        throw new DriveError('Google is not answering right now.', 'network');
      }
      access = { ...result.token, refreshToken };
      return access.accessToken;
    },

    async disconnect() {
      await load();
      const token = refreshToken;
      refreshToken = undefined;
      access = undefined;
      pending?.cancel();
      await deps.file.remove().catch(() => undefined);
      if (token !== undefined) {
        try {
          await deps.fetch(REVOKE_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }).toString() });
        } catch {
          /* offline: the local token is gone, which is what matters here */
        }
      }
    },
  };
}
