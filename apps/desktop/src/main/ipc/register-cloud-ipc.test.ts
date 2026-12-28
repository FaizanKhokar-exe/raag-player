import { describe, expect, it, vi } from 'vitest';
import type { CloudService } from '../cloud/cloud-service.js';
import { registerCloudIpc } from './register-cloud-ipc.js';

function setup() {
  const handlers = new Map<string, (event: unknown, raw: unknown) => Promise<unknown>>();
  const calls: unknown[][] = [];
  const status = { available: true };
  const rec = (name: string) => async (...args: unknown[]) => { calls.push([name, ...args]); return status; };
  const cloud = {
    status: rec('status'), connect: rec('connect'), cancelConnect: rec('cancelConnect'), disconnect: rec('disconnect'),
    setAuto: rec('setAuto'), setPaused: rec('setPaused'), backupNow: rec('backupNow'), cancel: rec('cancel'),
    pushSettings: (json: string) => { calls.push(['push', json]); },
    restorePreview: async () => ({ outcome: 'failed', message: 'x' }),
    restoreApply: async (r: unknown) => { calls.push(['apply', r]); return { outcome: 'cancelled' }; },
  } as unknown as CloudService;
  registerCloudIpc({ registrar: { handle: (c, l) => { handlers.set(c, async (e, r) => l(e, r) as never); } }, isTrustedSender: (e) => e === 'ok', cloud, log: vi.fn() });
  const call = (channel: string, raw: unknown = undefined, event: unknown = 'ok') => handlers.get(channel)!(event, raw) as Promise<{ ok: boolean; value?: unknown }>;
  return { call, calls, handlers };
}

describe('cloud IPC', () => {
  it('registers every cloud channel and refuses untrusted senders', async () => {
    const { call, handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual(['cloud:backupNow', 'cloud:cancel', 'cloud:cancelConnect', 'cloud:connect', 'cloud:disconnect', 'cloud:pushSettings', 'cloud:restoreApply', 'cloud:restorePreview', 'cloud:setAuto', 'cloud:setPaused', 'cloud:status']);
    for (const channel of handlers.keys()) expect((await call(channel, undefined, 'evil')).ok).toBe(false);
  });
  it('no-argument channels reject a request body', async () => {
    const { call } = setup();
    expect((await call('cloud:connect', { path: 'C:\\x' })).ok).toBe(false);
    expect((await call('cloud:connect')).ok).toBe(true);
  });
  it('validates booleans, settings size and restore options', async () => {
    const { call, calls } = setup();
    expect((await call('cloud:setAuto', { value: 'yes' })).ok).toBe(false);
    expect((await call('cloud:setAuto', { value: true, extra: 1 })).ok).toBe(false);
    expect((await call('cloud:setAuto', { value: true })).ok).toBe(true);
    expect((await call('cloud:pushSettings', { json: 'x'.repeat(300_000) })).ok).toBe(false);
    expect((await call('cloud:pushSettings', { json: '{}' })).ok).toBe(true);
    expect((await call('cloud:restoreApply', { conflicts: 'overwrite', settings: true })).ok).toBe(false);
    expect((await call('cloud:restoreApply', { conflicts: 'skip', settings: true, targetPath: 'C:\\' })).ok).toBe(false);
    expect((await call('cloud:restoreApply', { conflicts: 'keep-both', settings: false })).ok).toBe(true);
    expect(calls).toContainEqual(['apply', { conflicts: 'keep-both', settings: false }]);
  });
});
