import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSupportReport, createErrorLog, scrub } from './crash-log.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raag-log-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('error log', () => {
  it('records errors with a time, keeps the newest lines, and never throws', () => {
    const log = createErrorLog({ folder: dir, homeDirectory: 'C:\\Users\\Faizan', now: () => 1_700_000_000_000 });
    log.write('uncaught', new Error('boom'));
    log.write('render-process-gone', 'crashed (exit code 1)');
    const lines = log.tail(50);
    expect(lines.some((line) => line.includes('uncaught: Error: boom'))).toBe(true);
    expect(lines.at(-1)).toContain('render-process-gone: crashed (exit code 1)');
    expect(log.tail(1)).toHaveLength(1);
    expect(() => createErrorLog({ folder: path.join(dir, 'a\0b'), homeDirectory: '' }).write('x', 'y')).not.toThrow();
  });
  it('removes the Windows user name (the home folder) from what it shows', () => {
    const log = createErrorLog({ folder: dir, homeDirectory: 'C:\\Users\\Faizan' });
    log.write('uncaught', new Error('cannot read C:\\Users\\Faizan\\Music\\a.mp3 and C:/Users/Faizan/x'));
    const shown = log.tail(100).join('\n');
    expect(shown).not.toContain('Faizan');
    expect(shown).toContain('~');
    expect(scrub('/home/ali/doc', '/home/ali')).toBe('~/doc');
  });
  it('rotates once the file is large, keeping one older copy', () => {
    const log = createErrorLog({ folder: dir, homeDirectory: '', maxBytes: 300 });
    for (let i = 0; i < 20; i += 1) log.write('e', `error number ${i} ${'x'.repeat(40)}`);
    expect(fs.existsSync(path.join(dir, 'raag-errors.log.1'))).toBe(true);
    expect(fs.statSync(path.join(dir, 'raag-errors.log')).size).toBeLessThan(2000);
  });
});

describe('support report', () => {
  const facts = { appVersion: '0.28.0', electron: '44', chrome: '140', platform: 'win32', arch: 'x64', osRelease: '10.0.19045', locale: 'en-US', packaged: true, logLines: [] as string[] };
  it('has the versions and a place to describe the problem; no errors is said plainly', () => {
    const text = buildSupportReport(facts);
    expect(text).toContain('App version: 0.28.0');
    expect(text).toContain('What happened');
    expect(text).toContain('Recent errors: none recorded.');
  });
  it('lists recent errors and marks a development run', () => {
    const text = buildSupportReport({ ...facts, packaged: false, logLines: ['[t] uncaught: Error: boom'] });
    expect(text).toContain('(development run)');
    expect(text).toContain('[t] uncaught: Error: boom');
  });
});
