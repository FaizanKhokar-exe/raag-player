/**
 * Google Drive v3 client (v0.32.0) for the backup: folders, RESUMABLE uploads (chunked, resumed after a dropped connection, verified by
 * md5), downloads and quota. It uses an injected `fetch` and token provider, so it is tested against an in-memory fake Drive and the
 * network code has no hidden globals. Only files this app created are ever touched (scope `drive.file`); nothing is ever deleted except a
 * freshly uploaded file that failed verification.
 */

export interface UploadSource {
  readonly size: number;
  /** `length` bytes from `offset` (fewer at the end of the file). */
  read(offset: number, length: number): Promise<Uint8Array>;
}

export interface DriveFile {
  readonly id: string;
  readonly size: number;
  readonly md5: string | undefined;
}

export class DriveError extends Error {
  constructor(message: string, readonly kind: 'auth' | 'quota' | 'network' | 'verify' | 'other', readonly status?: number) {
    super(message);
    this.name = 'DriveError';
  }
}

export interface DriveClientDependencies {
  readonly fetch: typeof fetch;
  /** A valid access token; `force` asks for a fresh one (after a 401). */
  readonly getToken: (force?: boolean) => Promise<string>;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Bytes per upload request (a multiple of 256 KiB). */
  readonly chunkBytes?: number;
  readonly maxRetries?: number;
  readonly signal?: AbortSignal;
}

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const GRANULE = 256 * 1024;

export interface DriveClient {
  ensurePath(names: readonly string[]): Promise<string>;
  findFile(name: string, parentId: string): Promise<DriveFile | undefined>;
  uploadFile(input: { name: string; parentId: string; mimeType: string; source: UploadSource; md5: string }, onProgress?: (sentBytes: number) => void): Promise<DriveFile>;
  readJson(fileId: string): Promise<unknown>;
  writeJson(input: { name: string; parentId: string; value: unknown; existingId?: string }): Promise<string>;
  download(fileId: string, sink: (chunk: Uint8Array) => Promise<void>, expectedSize?: number): Promise<number>;
  quota(): Promise<{ readonly usedBytes: number; readonly limitBytes: number | undefined; readonly email: string | undefined }>;
}

const escapeQuery = (s: string): string => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

export function createDriveClient(deps: DriveClientDependencies): DriveClient {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const chunk = Math.max(GRANULE, Math.floor((deps.chunkBytes ?? 8 * 1024 * 1024) / GRANULE) * GRANULE);
  const maxRetries = deps.maxRetries ?? 5;

  const aborted = (): never => {
    throw new DriveError('Cancelled', 'other');
  };

  /** One authorised request. Refreshes the token once on 401; retries 429 / 5xx / network errors with backoff. */
  async function call(url: string, init: RequestInit & { headers?: Record<string, string> } = {}, accept: readonly number[] = []): Promise<Response> {
    let refreshed = false;
    for (let attempt = 0; ; attempt += 1) {
      if (deps.signal?.aborted === true) aborted();
      let response: Response | undefined;
      try {
        const token = await deps.getToken(refreshed);
        response = await deps.fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
      } catch (error) {
        if (error instanceof DriveError) throw error;
        if (attempt >= maxRetries) throw new DriveError('Network problem: could not reach Google Drive.', 'network');
        await sleep(Math.min(30_000, 500 * 2 ** attempt));
        continue;
      }
      if (response.ok || accept.includes(response.status)) return response;
      if (response.status === 401 && !refreshed) {
        refreshed = true;
        continue;
      }
      if (response.status === 401) throw new DriveError('Google sign-in expired. Please reconnect.', 'auth', 401);
      const detail = await response.clone().text().catch(() => '');
      if (response.status === 403 && /storageQuotaExceeded|quotaExceeded|dailyLimit/i.test(detail) && !/rateLimit/i.test(detail)) throw new DriveError('Your Google Drive is full.', 'quota', 403);
      if (response.status === 403 || response.status === 429 || response.status >= 500) {
        if (attempt >= maxRetries) throw new DriveError(`Google Drive is busy or refused the request (${response.status}).`, response.status === 403 ? 'other' : 'network', response.status);
        await sleep(Math.min(30_000, 500 * 2 ** attempt));
        continue;
      }
      throw new DriveError(`Google Drive answered ${response.status}.`, 'other', response.status);
    }
  }

  const json = async (response: Response): Promise<Record<string, unknown>> => (await response.json()) as Record<string, unknown>;
  const toFile = (o: Record<string, unknown>): DriveFile => ({ id: String(o['id']), size: Number(o['size'] ?? 0), md5: typeof o['md5Checksum'] === 'string' ? o['md5Checksum'] : undefined });

  async function findFile(name: string, parentId: string): Promise<DriveFile | undefined> {
    const q = `name='${escapeQuery(name)}' and '${escapeQuery(parentId)}' in parents and trashed=false`;
    const r = await json(await call(`${API}/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent('files(id,size,md5Checksum)')}&pageSize=2&spaces=drive`));
    const files = (r['files'] as Record<string, unknown>[] | undefined) ?? [];
    return files[0] === undefined ? undefined : toFile(files[0]);
  }

  async function ensureFolder(name: string, parentId: string | undefined): Promise<string> {
    const q = `name='${escapeQuery(name)}' and mimeType='${FOLDER_MIME}' and trashed=false${parentId === undefined ? ' and \'root\' in parents' : ` and '${escapeQuery(parentId)}' in parents`}`;
    const found = await json(await call(`${API}/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent('files(id)')}&pageSize=1`));
    const existing = (found['files'] as { id: string }[] | undefined)?.[0];
    if (existing !== undefined) return existing.id;
    const created = await json(await call(`${API}/files?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, mimeType: FOLDER_MIME, ...(parentId !== undefined && { parents: [parentId] }) }) }));
    return String(created['id']);
  }

  async function startSession(input: { name: string; parentId: string; mimeType: string; size: number }): Promise<string> {
    const r = await call(`${UPLOAD}/files?uploadType=resumable&fields=${encodeURIComponent('id,size,md5Checksum')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': input.mimeType, 'X-Upload-Content-Length': String(input.size) },
      body: JSON.stringify({ name: input.name, parents: [input.parentId] }),
    });
    const location = r.headers.get('Location');
    if (location === null) throw new DriveError('Google Drive gave no upload address.', 'other');
    return location;
  }

  /** Asks the session how much it has: `done` with the file, or the next offset. */
  async function probe(location: string, total: number): Promise<{ done: DriveFile } | { next: number } | 'gone'> {
    const r = await call(location, { method: 'PUT', headers: { 'Content-Range': `bytes */${total}` } }, [308, 404, 410]);
    if (r.status === 404 || r.status === 410) return 'gone';
    if (r.status === 308) {
      const range = r.headers.get('Range');
      const m = range === null ? null : /bytes=0-(\d+)/.exec(range);
      return { next: m === null ? 0 : Number(m[1]) + 1 };
    }
    return { done: toFile(await json(r)) };
  }

  return {
    async ensurePath(names) {
      let parent: string | undefined;
      for (const name of names) parent = await ensureFolder(name, parent);
      if (parent === undefined) throw new DriveError('Empty folder path.', 'other');
      return parent;
    },
    findFile,

    async uploadFile(input, onProgress) {
      const { source } = input;
      let sessionRestarts = 0;
      let location = await startSession({ ...input, size: source.size });
      let offset = 0;
      for (;;) {
        if (deps.signal?.aborted === true) aborted();
        const end = Math.min(source.size, offset + chunk);
        const bytes = source.size === 0 ? new Uint8Array(0) : await source.read(offset, end - offset);
        if (bytes.byteLength !== end - offset) throw new DriveError('The file changed while it was being uploaded.', 'other');
        let response: Response | undefined;
        try {
          response = await call(location, { method: 'PUT', headers: { 'Content-Range': source.size === 0 ? 'bytes */0' : `bytes ${offset}-${end - 1}/${source.size}`, 'Content-Length': String(bytes.byteLength) }, body: bytes as unknown as NonNullable<RequestInit["body"]> }, [308, 404, 410]);
        } catch (error) {
          if (!(error instanceof DriveError) || error.kind !== 'network') throw error;
          response = undefined; // the connection broke mid-chunk: ask the session where it stands
        }
        if (response === undefined || response.status === 404 || response.status === 410) {
          const state = await probe(location, source.size);
          if (state === 'gone') {
            if (sessionRestarts >= 2) throw new DriveError('Upload session expired repeatedly.', 'network');
            sessionRestarts += 1;
            location = await startSession({ ...input, size: source.size });
            offset = 0;
            continue;
          }
          if ('done' in state) return verified(state.done, input.md5, source.size);
          offset = state.next;
          onProgress?.(offset);
          continue;
        }
        if (response.status === 308) {
          const range = response.headers.get('Range');
          const m = range === null ? null : /bytes=0-(\d+)/.exec(range);
          offset = m === null ? 0 : Number(m[1]) + 1;
          onProgress?.(offset);
          continue;
        }
        onProgress?.(source.size);
        return verified(toFile(await json(response)), input.md5, source.size);
      }
    },

    async readJson(fileId) {
      const r = await call(`${API}/files/${encodeURIComponent(fileId)}?alt=media`);
      return (await r.json()) as unknown;
    },

    async writeJson({ name, parentId, value, existingId }) {
      const body = JSON.stringify(value);
      if (existingId !== undefined) {
        // one PATCH replaces the content atomically on Google's side: a failed request leaves the old manifest as it was
        const r = await json(await call(`${UPLOAD}/files/${encodeURIComponent(existingId)}?uploadType=media&fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body }));
        return String(r['id']);
      }
      const boundary = `raag${Math.random().toString(36).slice(2)}`;
      const multipart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [parentId] })}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
      const r = await json(await call(`${UPLOAD}/files?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body: multipart }));
      return String(r['id']);
    },

    async download(fileId, sink, expectedSize) {
      const r = await call(`${API}/files/${encodeURIComponent(fileId)}?alt=media`);
      if (r.body === null) throw new DriveError('Empty download.', 'other');
      const reader = r.body.getReader();
      let total = 0;
      for (;;) {
        if (deps.signal?.aborted === true) aborted();
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        await sink(value);
      }
      if (expectedSize !== undefined && total !== expectedSize) throw new DriveError('The downloaded file is incomplete.', 'verify');
      return total;
    },

    async quota() {
      const r = await json(await call(`${API}/about?fields=${encodeURIComponent('storageQuota,user(emailAddress)')}`));
      const q = (r['storageQuota'] ?? {}) as Record<string, unknown>;
      const email = (r['user'] as Record<string, unknown> | undefined)?.['emailAddress'];
      return { usedBytes: Number(q['usage'] ?? 0), limitBytes: q['limit'] === undefined ? undefined : Number(q['limit']), email: typeof email === 'string' ? email : undefined };
    },
  };

  /** A finished upload counts only when Google's md5 and size equal ours. */
  async function verified(file: DriveFile, md5: string, size: number): Promise<DriveFile> {
    if (file.size !== size || (file.md5 !== undefined && file.md5.toLowerCase() !== md5.toLowerCase())) {
      await call(`${API}/files/${encodeURIComponent(file.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) }).catch(() => undefined); // never leave a bad copy looking valid
      throw new DriveError('Uploaded file failed verification.', 'verify');
    }
    return file;
  }
}
