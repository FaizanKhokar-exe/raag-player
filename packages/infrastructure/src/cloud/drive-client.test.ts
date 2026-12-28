import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createDriveClient, DriveError, type UploadSource } from './drive-client.js';
import { createFakeDrive, type Faults } from './fake-drive.js';

const md5 = (b: Uint8Array): string => createHash('md5').update(b).digest('hex');
const sourceOf = (bytes: Uint8Array): UploadSource => ({ size: bytes.byteLength, read: async (o, l) => bytes.slice(o, o + l) });
const data = (n: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) & 255);
const setup = (faults: Faults = {}, extra: { token?: () => Promise<string>; signal?: AbortSignal } = {}) => {
  const drive = createFakeDrive(faults);
  const tokens: boolean[] = [];
  const client = createDriveClient({ fetch: drive.fetch, getToken: extra.token ?? (async (force) => { tokens.push(force === true); return 'tok'; }), sleep: async () => undefined, chunkBytes: 256 * 1024, ...(extra.signal !== undefined && { signal: extra.signal }) });
  return { drive, client, tokens };
};
const upload = (client: ReturnType<typeof setup>['client'], parent: string, bytes: Uint8Array, name = 'a.mp3') => client.uploadFile({ name, parentId: parent, mimeType: 'audio/mpeg', source: sourceOf(bytes), md5: md5(bytes) });

describe('Drive client', () => {
  it('creates the folder path once and finds it again', async () => {
    const { client, drive } = setup();
    const a = await client.ensurePath(['RaagPlayer-Backup', 'music']);
    const b = await client.ensurePath(['RaagPlayer-Backup', 'music']);
    expect(a).toBe(b);
    expect([...drive.files.values()].filter((f) => f.mimeType.includes('folder')).map((f) => f.name)).toEqual(['RaagPlayer-Backup', 'music']);
  });
  it('uploads a multi-chunk file in pieces and the copy is byte-identical', async () => {
    const { client, drive } = setup();
    const parent = await client.ensurePath(['B']);
    const bytes = data(700_000); // three 256 KiB requests
    const progress: number[] = [];
    const file = await client.uploadFile({ name: 'a.mp3', parentId: parent, mimeType: 'audio/mpeg', source: sourceOf(bytes), md5: md5(bytes) }, (n) => progress.push(n));
    expect(file.size).toBe(700_000);
    expect(Buffer.from(drive.files.get(file.id)!.bytes).equals(Buffer.from(bytes))).toBe(true);
    expect(drive.state.chunks).toBe(3);
    expect(progress.at(-1)).toBe(700_000);
    expect(await client.findFile('a.mp3', parent)).toMatchObject({ id: file.id });
  });
  it('an empty file uploads too', async () => {
    const { client } = setup();
    const parent = await client.ensurePath(['B']);
    expect((await upload(client, parent, new Uint8Array(0), 'empty.lrc')).size).toBe(0);
  });
  it('resumes after a dropped connection: no restart, nothing sent twice', async () => {
    const { client, drive } = setup({ dropAfterChunk: 2 });
    const parent = await client.ensurePath(['B']);
    const bytes = data(900_000);
    const file = await upload(client, parent, bytes);
    expect(Buffer.from(drive.files.get(file.id)!.bytes).equals(Buffer.from(bytes))).toBe(true);
    expect(drive.state.chunks).toBe(4); // 4 x 256 KiB covers 900 000 bytes exactly once
  });
  it('retries a 5xx on a chunk', async () => {
    const { client } = setup({ failChunk: 1 });
    const parent = await client.ensurePath(['B']);
    expect((await upload(client, parent, data(300_000))).size).toBe(300_000);
  });
  it('an expired session starts over, and the result is still correct', async () => {
    const { client, drive } = setup({ expireSessionOnce: true });
    const parent = await client.ensurePath(['B']);
    const bytes = data(400_000);
    const file = await upload(client, parent, bytes);
    expect(Buffer.from(drive.files.get(file.id)!.bytes).equals(Buffer.from(bytes))).toBe(true);
  });
  it('a 401 refreshes the token once and carries on; a second 401 means "reconnect"', async () => {
    const one = setup({ unauthorizedOnce: true });
    await one.client.ensurePath(['B']);
    expect(one.tokens).toContain(true);
    const always = createDriveClient({ fetch: (async () => new Response(null, { status: 401 })) as typeof fetch, getToken: async () => 't', sleep: async () => undefined });
    await expect(always.ensurePath(['B'])).rejects.toMatchObject({ kind: 'auth' });
  });
  it('a full Drive is reported as such (not as a network problem)', async () => {
    const { client } = setup({ storageFull: true });
    const parent = await client.ensurePath(['B']);
    await expect(upload(client, parent, data(10))).rejects.toMatchObject({ kind: 'quota' });
  });
  it('a copy whose checksum does not match is rejected and trashed, never trusted', async () => {
    const { client, drive } = setup({ corruptMd5: true });
    const parent = await client.ensurePath(['B']);
    await expect(upload(client, parent, data(1000))).rejects.toMatchObject({ kind: 'verify' });
    expect([...drive.files.values()].filter((f) => f.name === 'a.mp3').every((f) => f.trashed)).toBe(true);
  });
  it('the source changing mid-upload is detected', async () => {
    const { client } = setup();
    const parent = await client.ensurePath(['B']);
    const bytes = data(600_000);
    const shrinking: UploadSource = { size: 600_000, read: async (o, l) => bytes.slice(o, o + l - (o > 0 ? 5 : 0)) };
    await expect(client.uploadFile({ name: 'x', parentId: parent, mimeType: 'a/b', source: shrinking, md5: md5(bytes) })).rejects.toBeInstanceOf(DriveError);
  });
  it('JSON: create, read back, replace in place (same id)', async () => {
    const { client } = setup();
    const parent = await client.ensurePath(['B']);
    const id = await client.writeJson({ name: 'manifest.json', parentId: parent, value: { v: 1 } });
    expect(await client.readJson(id)).toEqual({ v: 1 });
    expect(await client.writeJson({ name: 'manifest.json', parentId: parent, value: { v: 2 }, existingId: id })).toBe(id);
    expect(await client.readJson(id)).toEqual({ v: 2 });
  });
  it('downloads in pieces and checks the size', async () => {
    const { client } = setup();
    const parent = await client.ensurePath(['B']);
    const bytes = data(5000);
    const file = await upload(client, parent, bytes);
    const got: number[] = [];
    expect(await client.download(file.id, async (c) => void got.push(...c), 5000)).toBe(5000);
    expect(got).toEqual([...bytes]);
    await expect(client.download(file.id, async () => undefined, 4999)).rejects.toMatchObject({ kind: 'verify' });
  });
  it('quota and cancellation', async () => {
    const { client } = setup();
    expect(await client.quota()).toEqual({ usedBytes: 1234, limitBytes: 16106127360, email: 'me@example.com' });
    const ctl = new AbortController();
    const c = setup({}, { signal: ctl.signal });
    const parent = await c.client.ensurePath(['B']);
    ctl.abort();
    await expect(upload(c.client, parent, data(10))).rejects.toThrow('Cancelled');
  });
});
