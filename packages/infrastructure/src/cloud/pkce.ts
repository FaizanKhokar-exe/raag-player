/**
 * Cloud backup core, part 4: OAuth 2.0 for a DESKTOP app (RFC 8252 + RFC 7636 PKCE). Pure helpers - the loopback server, the browser
 * and the token storage are ports the app supplies. Desktop apps cannot keep a secret, so nothing here relies on one: PKCE proves the
 * code belongs to this app. The refresh token is kept by the main process (OS-encrypted); the renderer never sees a token.
 */

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
/** Minimum rights: only files this app created (drive.file), plus its hidden app folder (drive.appdata). Both are non-sensitive scopes. */
export const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/drive.appdata'] as const;

const b64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');

export interface Pkce {
  readonly verifier: string;
  readonly challenge: string;
}

/** `random` gives n secure random bytes; `sha256` hashes bytes (both injected so tests are deterministic). */
export function createPkce(random: (n: number) => Uint8Array, sha256: (data: Uint8Array) => Uint8Array): Pkce {
  const verifier = b64url(random(48)); // 64 chars, within RFC 7636's 43..128
  const challenge = b64url(sha256(new TextEncoder().encode(verifier)));
  return { verifier, challenge };
}

export function buildAuthUrl(input: { clientId: string; redirectUri: string; state: string; challenge: string; scopes?: readonly string[]; loginHint?: string }): string {
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', (input.scopes ?? DRIVE_SCOPES).join(' '));
  url.searchParams.set('state', input.state);
  url.searchParams.set('code_challenge', input.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('access_type', 'offline'); // a refresh token, so the backup keeps working without asking again
  url.searchParams.set('prompt', 'consent');
  if (input.loginHint !== undefined) url.searchParams.set('login_hint', input.loginHint);
  return url.toString();
}

export type CallbackResult = { readonly ok: true; readonly code: string } | { readonly ok: false; readonly reason: 'state-mismatch' | 'denied' | 'no-code' };

/** Reads the loopback redirect (`/?code=..&state=..`). The `state` MUST match what was sent (CSRF); anything else is refused. */
export function parseCallback(requestUrl: string, expectedState: string): CallbackResult {
  let url: URL;
  try {
    url = new URL(requestUrl, 'http://127.0.0.1');
  } catch {
    return { ok: false, reason: 'no-code' };
  }
  if (url.searchParams.get('state') !== expectedState || expectedState === '') return { ok: false, reason: 'state-mismatch' };
  if (url.searchParams.get('error') !== null) return { ok: false, reason: 'denied' };
  const code = url.searchParams.get('code');
  return code === null || code === '' ? { ok: false, reason: 'no-code' } : { ok: true, code };
}

export interface TokenSet {
  readonly accessToken: string;
  readonly refreshToken: string | undefined;
  readonly expiresAtMs: number;
  readonly scope: string;
}

/** Reads Google's token response. Throws on anything that is not a usable token (the caller maps it to "reconnect"). */
export function parseTokenResponse(raw: unknown, nowMs: number): TokenSet {
  if (typeof raw !== 'object' || raw === null) throw new Error('token response is not an object');
  const t = raw as Record<string, unknown>;
  if (typeof t['access_token'] !== 'string' || t['access_token'] === '') throw new Error('token response has no access token');
  const lifetime = typeof t['expires_in'] === 'number' && t['expires_in'] > 0 ? t['expires_in'] : 3600;
  return {
    accessToken: t['access_token'],
    refreshToken: typeof t['refresh_token'] === 'string' && t['refresh_token'] !== '' ? t['refresh_token'] : undefined,
    expiresAtMs: nowMs + lifetime * 1000,
    scope: typeof t['scope'] === 'string' ? t['scope'] : '',
  };
}

/** Both scopes were granted? (A person can untick one on Google's screen.) */
export const hasRequiredScopes = (scope: string): boolean => DRIVE_SCOPES.every((s) => scope.split(' ').includes(s));

/** True when the access token should be refreshed before use (60 s of margin). */
export const needsRefresh = (token: Pick<TokenSet, 'expiresAtMs'>, nowMs: number): boolean => token.expiresAtMs - nowMs < 60_000;
