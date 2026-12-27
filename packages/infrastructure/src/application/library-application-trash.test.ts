import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLibraryServices, type LibraryServices } from '../composition/library-services.js';
import { createLibraryApplication, type LibraryApplication } from './library-application.js';

/** v0.31.0: "Move to Recycle Bin" - the application layer with REAL files and a real database. */
let dir: string;
let music: string;
let services: LibraryServices;
let app: LibraryApplication;
const fixture = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../../tests/fixtures/metadata/full-tags.mp3');

beforeEach(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'raag-trash-')));
  music = path.join(dir, 'Music');
  fs.mkdirSync(music);
  for (const name of ['a.mp3', 'b.mp3', 'c.mp3']) fs.copyFileSync(fixture, path.join(music, name));
  services = createLibraryServices({ databasePath: path.join(dir, 'data', 'raag.db') });
  app = createLibraryApplication({ services });
  await app.addRoot(music);
  app.startScan();
  for (let i = 0; i < 200 && app.listTracks().length < 3; i += 1) await new Promise((r) => setTimeout(r, 25));
});
afterEach(async () => {
  await app.dispose();
  await services.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const fakeTrash = () => {
  const moved: string[] = [];
  return { moved, trash: (p: string) => { moved.push(p); fs.unlinkSync(p); return Promise.resolve(); } };
};

describe('trashTracks', () => {
  it('moves the files via the port, removes their rows and reports a library change', async () => {
    expect(app.listTracks()).toHaveLength(3);
    const ids = app.listTracks().map((t) => t.id as string);
    const events: string[] = [];
    app.subscribe((e) => e.type === 'library-changed' && events.push(e.reason));
    const { moved, trash } = fakeTrash();
    const out = await app.trashTracks(ids.slice(0, 2), trash);
    expect(out.trashed).toHaveLength(2);
    expect(out.failed).toEqual([]);
    expect(moved).toHaveLength(2);
    expect(app.listTracks()).toHaveLength(1);
    expect(events).toEqual(['tracks-removed']);
    expect(fs.readdirSync(music)).toHaveLength(1);
  });

  it('a failing trash keeps the row and the file; the others still go', async () => {
    const ids = app.listTracks().map((t) => t.id as string);
    const locked = app.listTracks()[0]!;
    const trash = vi.fn((p: string) => (p === locked.sourcePath ? Promise.reject(new Error('EBUSY')) : (fs.unlinkSync(p), Promise.resolve())));
    const out = await app.trashTracks(ids, trash);
    expect(out.failed).toEqual([{ trackId: locked.id, reason: 'trash-failed' }]);
    expect(out.trashed).toHaveLength(2);
    expect(app.listTracks().map((t) => t.id)).toEqual([locked.id]);
    expect(fs.existsSync(locked.sourcePath)).toBe(true);
  });

  it('an unknown id is reported and never reaches the trash port; duplicates count once', async () => {
    const id = app.listTracks()[0]!.id as string;
    const { moved, trash } = fakeTrash();
    const out = await app.trashTracks(['00000000-0000-4000-8000-000000000000', id, id], trash);
    expect(out.failed).toEqual([{ trackId: '00000000-0000-4000-8000-000000000000', reason: 'not-found' }]);
    expect(out.trashed).toEqual([id]);
    expect(moved).toHaveLength(1);
  });

  it('refuses a track whose file sits outside every registered folder', async () => {
    const track = app.listTracks()[0]!;
    const roots = await app.listRoots();
    services.libraryRootRepository.delete(roots[0]!.id); // the folder is unregistered behind the app's back; its rows stay as orphans
    const trash = vi.fn(() => Promise.resolve());
    const out = await app.trashTracks([track.id as string], trash);
    expect(out.failed).toEqual([{ trackId: track.id, reason: 'outside-library' }]);
    expect(trash).not.toHaveBeenCalled();
    expect(fs.existsSync(track.sourcePath)).toBe(true);
  });

  it('emits nothing when nothing was trashed', async () => {
    const events: string[] = [];
    app.subscribe((e) => e.type === 'library-changed' && events.push(e.reason));
    await app.trashTracks(['00000000-0000-4000-8000-000000000000'], () => Promise.resolve());
    expect(events).toEqual([]);
  });
});
