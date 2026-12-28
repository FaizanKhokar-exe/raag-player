import type { CloudIpcContract, CloudRestoreApplyRequest } from '@raag/shared';
import type { CloudService } from '../cloud/cloud-service.js';
import { MAX_SETTINGS_BYTES } from '../cloud/cloud-service.js';
import { ForbiddenSenderError, toIpcError } from './ipc-errors.js';
import type { IpcRegistrar } from './register-library-ipc.js';
import { InvalidRequestError, isRecord, rejectUnknownKeys, validateNoRequest } from './validation.js';

export interface CloudIpcDependencies {
  readonly registrar: IpcRegistrar;
  readonly isTrustedSender: (event: unknown) => boolean;
  readonly cloud: CloudService;
  readonly log: (message: string, error: unknown) => void;
}

type Channel = keyof CloudIpcContract;

export function validateBoolean(raw: unknown): boolean {
  if (!isRecord(raw)) throw new InvalidRequestError('The request must be an object.');
  rejectUnknownKeys(raw, ['value']);
  if (typeof raw.value !== 'boolean') throw new InvalidRequestError('"value" must be true or false.');
  return raw.value;
}
export function validatePushSettings(raw: unknown): string {
  if (!isRecord(raw)) throw new InvalidRequestError('The request must be an object.');
  rejectUnknownKeys(raw, ['json']);
  if (typeof raw.json !== 'string' || raw.json.length > MAX_SETTINGS_BYTES) throw new InvalidRequestError('"json" must be text of at most 256 KB.');
  return raw.json;
}
export function validateRestoreApply(raw: unknown): CloudRestoreApplyRequest {
  if (!isRecord(raw)) throw new InvalidRequestError('The request must be an object.');
  rejectUnknownKeys(raw, ['conflicts', 'settings']);
  if (raw.conflicts !== 'skip' && raw.conflicts !== 'keep-both') throw new InvalidRequestError('"conflicts" must be "skip" or "keep-both".');
  if (typeof raw.settings !== 'boolean') throw new InvalidRequestError('"settings" must be true or false.');
  return { conflicts: raw.conflicts, settings: raw.settings };
}

/** Google Drive backup. Same shape as the other registrars; the window never supplies a path, a token or a URL. */
export function registerCloudIpc(dependencies: CloudIpcDependencies): void {
  const { registrar, isTrustedSender, cloud, log } = dependencies;
  function handle<K extends Channel>(channel: K, run: (raw: unknown) => Promise<unknown> | unknown): void {
    registrar.handle(channel, async (event, raw) => {
      try {
        if (!isTrustedSender(event)) throw new ForbiddenSenderError();
        return { ok: true as const, value: await run(raw) };
      } catch (error) {
        return { ok: false as const, error: toIpcError(error, channel, log) };
      }
    });
  }
  const none = (fn: () => Promise<unknown>) => (raw: unknown) => {
    validateNoRequest(raw);
    return fn();
  };
  handle('cloud:status', none(() => cloud.status()));
  handle('cloud:connect', none(() => cloud.connect()));
  handle('cloud:cancelConnect', none(() => cloud.cancelConnect()));
  handle('cloud:disconnect', none(() => cloud.disconnect()));
  handle('cloud:backupNow', none(() => cloud.backupNow()));
  handle('cloud:cancel', none(() => cloud.cancel()));
  handle('cloud:restorePreview', none(() => cloud.restorePreview()));
  handle('cloud:setAuto', (raw) => cloud.setAuto(validateBoolean(raw)));
  handle('cloud:setPaused', (raw) => cloud.setPaused(validateBoolean(raw)));
  handle('cloud:pushSettings', (raw) => {
    cloud.pushSettings(validatePushSettings(raw));
  });
  handle('cloud:restoreApply', (raw) => cloud.restoreApply(validateRestoreApply(raw)));
}
