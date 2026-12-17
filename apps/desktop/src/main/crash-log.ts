import fs from 'node:fs';
import path from 'node:path';

/**
 * v0.28.0: a small local error log, so a problem can be looked at (and reported by the listener, by hand) afterwards. It lives in the profile
 * folder, is capped (one rotated copy), and nothing in it ever leaves the computer on its own. Home-folder names are replaced by `~`
 * when the text is shown or copied, so a report does not carry the Windows user name.
 */
export interface ErrorLog {
  write(kind: string, error: unknown): void;
  /** The last `lines` lines of the log (oldest first), already privacy-cleaned. */
  tail(lines: number): string[];
  readonly folder: string;
}

export interface ErrorLogOptions {
  readonly folder: string;
  readonly homeDirectory: string;
  readonly now?: () => number;
  readonly maxBytes?: number;
}

const FILE = 'raag-errors.log';
const STACK_LINES = 10;

/** Removes the user's home folder (and so their account name) from text. Pure. */
export function scrub(text: string, homeDirectory: string): string {
  let result = text;
  const variants = new Set([homeDirectory, homeDirectory.replace(/\\/g, '/'), homeDirectory.replace(/\//g, '\\')]);
  for (const variant of variants) if (variant.length > 3) result = result.split(variant).join('~');
  return result;
}

export function createErrorLog(options: ErrorLogOptions): ErrorLog {
  const now = options.now ?? Date.now;
  const maxBytes = options.maxBytes ?? 256 * 1024;
  const file = path.join(options.folder, FILE);
  return {
    folder: options.folder,
    write(kind, error) {
      try {
        fs.mkdirSync(options.folder, { recursive: true });
        try {
          if (fs.statSync(file).size > maxBytes) fs.renameSync(file, `${file}.1`);
        } catch {
          /* no log yet */
        }
        const detail = error instanceof Error ? `${error.name}: ${error.message}\n${(error.stack ?? '').split('\n').slice(1, 1 + STACK_LINES).join('\n')}` : String(error);
        fs.appendFileSync(file, `[${new Date(now()).toISOString()}] ${kind}: ${detail}\n`);
      } catch {
        /* logging must never be the thing that fails */
      }
    },
    tail(lines) {
      try {
        const all = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== '');
        return all.slice(-lines).map((line) => scrub(line, options.homeDirectory));
      } catch {
        return [];
      }
    },
  };
}

export interface ReportFacts {
  readonly appVersion: string;
  readonly electron: string;
  readonly chrome: string;
  readonly platform: string;
  readonly arch: string;
  readonly osRelease: string;
  readonly locale: string;
  readonly packaged: boolean;
  readonly logLines: readonly string[];
}

/** The text of "Report a problem": facts only, no file names of the listener's music, no paths. Pure. */
export function buildSupportReport(facts: ReportFacts): string {
  return [
    'RAAG Player problem report',
    `App version: ${facts.appVersion}${facts.packaged ? '' : ' (development run)'}`,
    `Electron ${facts.electron} / Chromium ${facts.chrome}`,
    `System: ${facts.platform} ${facts.osRelease} (${facts.arch}), language ${facts.locale}`,
    '',
    'What happened (please describe it here):',
    '',
    '',
    facts.logLines.length === 0 ? 'Recent errors: none recorded.' : `Recent errors (newest last):\n${facts.logLines.join('\n')}`,
  ].join('\n');
}
