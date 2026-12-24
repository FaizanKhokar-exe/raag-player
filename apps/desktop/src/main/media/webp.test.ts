import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { decodeWebp, isWebp, webpDimensions } from './webp.js';

// A real 4x2 lossy WebP, a 3x1 lossless one and an extended (VP8X) 5x5, produced with Pillow when it is available.
function make(kind: 'lossy' | 'lossless' | 'ext'): Uint8Array | undefined {
  const code = `
import io,sys
from PIL import Image
im=Image.new('RGBA' if '${kind}'=='ext' else 'RGB',(${kind === 'lossy' ? '4,2' : kind === 'lossless' ? '3,1' : '5,5'}),(200,40,90,255) if '${kind}'=='ext' else (200,40,90))
b=io.BytesIO(); im.save(b,'WEBP',lossless=${kind === 'lossy' ? 'False' : 'True'}); sys.stdout.buffer.write(b.getvalue())`;
  const run = spawnSync('python3', ['-c', code]);
  return run.status === 0 ? new Uint8Array(run.stdout) : undefined;
}

describe('WebP covers', () => {
  it('reads the declared size of lossy, lossless and extended files and refuses anything else', () => {
    const lossy = make('lossy');
    const lossless = make('lossless');
    const ext = make('ext');
    if (lossy === undefined || lossless === undefined || ext === undefined) return; // Pillow missing: skipped
    expect(isWebp(lossy)).toBe(true);
    expect(webpDimensions(lossy)).toEqual({ width: 4, height: 2 });
    expect(webpDimensions(lossless)).toEqual({ width: 3, height: 1 });
    expect(webpDimensions(ext)).toEqual({ width: 5, height: 5 });
    expect(webpDimensions(new Uint8Array([1, 2, 3]))).toBeUndefined();
  });

  it('decodes to BGRA', async () => {
    const lossless = make('lossless');
    if (lossless === undefined) return;
    const picture = await decodeWebp(lossless);
    expect(picture?.width).toBe(3);
    expect(picture?.height).toBe(1);
    expect([...(picture?.bgra.subarray(0, 4) ?? [])]).toEqual([90, 40, 200, 255]);
  });

  it('refuses a file that declares a huge picture before decoding it, and garbage', async () => {
    const lossy = make('lossy');
    if (lossy === undefined) return;
    const huge = Uint8Array.from(lossy);
    huge[26] = 0xff; huge[27] = 0x3f; huge[28] = 0xff; huge[29] = 0x3f; // 16383 x 16383
    expect(await decodeWebp(huge)).toBeUndefined();
    expect(await decodeWebp(new Uint8Array(40))).toBeUndefined();
  });
});
