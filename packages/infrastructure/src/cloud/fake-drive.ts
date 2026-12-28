import { createHash } from 'node:crypto';

/**
 * An in-memory Google Drive for the tests: folders, resumable uploads with Content-Range (308 / 200), multipart + media JSON, downloads,
 * about, and fault injection (a dropped connection, a 5xx, an expired session, a 401, a full drive). Test-only.
 */
export interface FakeFile { id: string; name: string; parents: string[]; mimeType: string; bytes: Uint8Array; trashed: boolean }
export interface Faults { failChunk?: number; dropAfterChunk?: number; expireSessionOnce?: boolean; unauthorizedOnce?: boolean; storageFull?: boolean; corruptMd5?: boolean }

export function createFakeDrive(faults: Faults = {}) {
  const files = new Map<string, FakeFile>();
  const sessions = new Map<string, { name: string; parents: string[]; mimeType: string; size: number; received: Uint8Array[]; got: number }>();
  let n = 0;
  const requests: string[] = [];
  const state = { chunks: 0, unauthorized: faults.unauthorizedOnce === true, expired: faults.expireSessionOnce === true };
  const md5 = (b: Uint8Array): string => createHash('md5').update(b).digest('hex');
  const meta = (f: FakeFile) => ({ id: f.id, size: String(f.bytes.byteLength), md5Checksum: faults.corruptMd5 === true ? 'deadbeef' : md5(f.bytes), name: f.name });
  const reply = (status: number, body?: unknown, headers: Record<string, string> = {}): Response => new Response(body === undefined ? null : typeof body === 'string' || body instanceof Uint8Array ? (body as NonNullable<ConstructorParameters<typeof Response>[0]>) : JSON.stringify(body), { status, headers });
  const bytesOf = (init: RequestInit | undefined): Uint8Array => (init?.body instanceof Uint8Array ? init.body : new TextEncoder().encode(typeof init?.body === 'string' ? init.body : ''));

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? 'GET';
    requests.push(`${method} ${url.pathname}`);
    if (state.unauthorized) { state.unauthorized = false; return reply(401); }
    const path = url.pathname;
    if (path === '/drive/v3/about') return reply(200, { storageQuota: { usage: '1234', limit: '16106127360' }, user: { emailAddress: 'me@example.com' } });
    if (path === '/drive/v3/files' && method === 'GET') {
      const q = url.searchParams.get('q') ?? '';
      const name = /name='((?:\\'|[^'])*)'/.exec(q)?.[1]?.replace(/\\'/g, "'");
      const parent = /'([^']+)' in parents/.exec(q)?.[1];
      const folder = q.includes('google-apps.folder');
      const list = [...files.values()].filter((f) => !f.trashed && f.name === name && (parent === undefined || parent === 'root' || f.parents.includes(parent)) && (folder ? f.mimeType.includes('folder') : true));
      return reply(200, { files: list.map(meta) });
    }
    if (path === '/drive/v3/files' && method === 'POST') {
      const b = JSON.parse(new TextDecoder().decode(bytesOf(init))) as { name: string; mimeType: string; parents?: string[] };
      const f: FakeFile = { id: `id${(n += 1)}`, name: b.name, parents: b.parents ?? ['root'], mimeType: b.mimeType, bytes: new Uint8Array(0), trashed: false };
      files.set(f.id, f);
      return reply(200, { id: f.id });
    }
    if (path.startsWith('/drive/v3/files/') && method === 'PATCH') {
      const f = files.get(decodeURIComponent(path.split('/').pop() ?? ''));
      if (f === undefined) return reply(404);
      if ((JSON.parse(new TextDecoder().decode(bytesOf(init))) as { trashed?: boolean }).trashed === true) f.trashed = true;
      return reply(200, { id: f.id });
    }
    if (path.startsWith('/drive/v3/files/') && method === 'GET') {
      const f = files.get(decodeURIComponent(path.split('/').pop() ?? ''));
      if (f === undefined || f.trashed) return reply(404);
      return reply(200, f.bytes);
    }
    if (path === '/upload/drive/v3/files' && method === 'POST') {
      const type = url.searchParams.get('uploadType');
      if (type === 'resumable') {
        if (faults.storageFull === true) return reply(403, { error: { errors: [{ reason: 'storageQuotaExceeded' }] } });
        const b = JSON.parse(new TextDecoder().decode(bytesOf(init))) as { name: string; parents: string[] };
        const id = `sess${(n += 1)}`;
        const headers = init?.headers as Record<string, string>;
        sessions.set(id, { name: b.name, parents: b.parents, mimeType: headers['X-Upload-Content-Type'] ?? '', size: Number(headers['X-Upload-Content-Length']), received: [], got: 0 });
        return reply(200, undefined, { Location: `https://upload.fake/session/${id}` });
      }
      const text = new TextDecoder().decode(bytesOf(init));
      const parts = text.split(/--raag\w+/).filter((p) => p.includes('Content-Type'));
      const metaPart = JSON.parse(parts[0]!.split('\r\n\r\n')[1]!.trim()) as { name: string; parents: string[] };
      const content = parts[1]!.split('\r\n\r\n')[1]!.replace(/\r\n$/, '');
      const f: FakeFile = { id: `id${(n += 1)}`, name: metaPart.name, parents: metaPart.parents, mimeType: 'application/json', bytes: new TextEncoder().encode(content), trashed: false };
      files.set(f.id, f);
      return reply(200, { id: f.id });
    }
    if (path.startsWith('/upload/drive/v3/files/') && method === 'PATCH') {
      const f = files.get(decodeURIComponent(path.split('/').pop() ?? ''));
      if (f === undefined) return reply(404);
      f.bytes = bytesOf(init);
      return reply(200, { id: f.id });
    }
    if (url.host === 'upload.fake') {
      const id = path.split('/').pop() ?? '';
      const s = sessions.get(id);
      if (s === undefined || state.expired) { state.expired = false; sessions.delete(id); return reply(404); }
      const range = (init?.headers as Record<string, string>)['Content-Range'] ?? '';
      const body = bytesOf(init);
      if (range.startsWith('bytes */')) {
        if (s.got >= s.size) return finish(id, s); // also the empty file: "bytes */0" completes it
        return reply(308, undefined, s.got === 0 ? {} : { Range: `bytes=0-${s.got - 1}` });
      }
      state.chunks += 1;
      if (faults.failChunk === state.chunks) return reply(503);
      if (faults.dropAfterChunk === state.chunks) { s.received.push(body); s.got += body.byteLength; throw new TypeError('connection reset'); }
      s.received.push(body);
      s.got += body.byteLength;
      if (s.got >= s.size) return finish(id, s);
      return reply(308, undefined, { Range: `bytes=0-${s.got - 1}` });
    }
    return reply(404);
  }) as typeof fetch;

  function finish(id: string, s: NonNullable<ReturnType<typeof sessions.get>>): Response {
    const total = new Uint8Array(s.got);
    let at = 0;
    for (const part of s.received) { total.set(part, at); at += part.byteLength; }
    const f: FakeFile = { id: `id${(n += 1)}`, name: s.name, parents: s.parents, mimeType: s.mimeType, bytes: total, trashed: false };
    files.set(f.id, f);
    sessions.delete(id);
    return reply(200, meta(f));
  }
  return { fetch: fetchImpl, files, requests, state };
}
