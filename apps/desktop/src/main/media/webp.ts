import decode, { init } from '@jsquash/webp/decode.js';
import { WEBP_DECODER_WASM_BASE64 } from './webp-decoder-wasm.js';

/**
 * WebP support for covers. Electron's `nativeImage` decodes only PNG and JPEG, so a WebP picture would show in the big Now Playing
 * cover (the browser decodes it) but never in lists. The picture is decoded here with Google's libwebp (WebAssembly, no native
 * module, no network) and handed to `nativeImage` as a plain bitmap.
 *
 * The decoder source is the `@jsquash/webp` package; `webp-decoder-wasm.ts` embeds its `codec/dec/webp_dec.wasm`
 * (regenerate with: base64 of that file into `WEBP_DECODER_WASM_BASE64`).
 */

/** Biggest picture decoded: 36 megapixels (about 144 MB of bitmap). A crafted file that declares more is refused before decoding. */
export const MAX_WEBP_PIXELS = 36_000_000;

export function isWebp(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
}

/** The size a WebP declares in its header (lossy, lossless or extended), without decoding it. `undefined` when the header is not valid. */
export function webpDimensions(bytes: Uint8Array): { readonly width: number; readonly height: number } | undefined {
  if (!isWebp(bytes) || bytes.length < 30) return undefined;
  const tag = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  const at = (i: number): number => bytes[i] ?? 0;
  if (tag === 'VP8X') return { width: 1 + (at(24) | (at(25) << 8) | (at(26) << 16)), height: 1 + (at(27) | (at(28) << 8) | (at(29) << 16)) };
  if (tag === 'VP8L') {
    if (at(20) !== 0x2f) return undefined;
    const bits = (at(21) | (at(22) << 8) | (at(23) << 16) | (at(24) << 24)) >>> 0;
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) };
  }
  if (tag === 'VP8 ') {
    if (at(23) !== 0x9d || at(24) !== 0x01 || at(25) !== 0x2a) return undefined;
    return { width: (at(26) | (at(27) << 8)) & 0x3fff, height: (at(28) | (at(29) << 8)) & 0x3fff };
  }
  return undefined;
}

export interface DecodedBitmap {
  readonly width: number;
  readonly height: number;
  /** Blue, green, red, alpha - the order `nativeImage.createFromBitmap` expects. */
  readonly bgra: Buffer;
}

// The Node.js global (this project's TypeScript setup has no DOM typings).
declare const WebAssembly: { compile(bytes: Uint8Array): Promise<unknown> };

let ready: Promise<void> | undefined;
function start(): Promise<void> {
  if (ready === undefined) {
    ready = WebAssembly.compile(Buffer.from(WEBP_DECODER_WASM_BASE64, 'base64')).then((module) => init(module as Parameters<typeof init>[0]));
  }
  return ready;
}

/** Decodes a WebP picture, or `undefined` when it is not a valid WebP, declares more than `MAX_WEBP_PIXELS`, or fails to decode. Never throws. */
export async function decodeWebp(bytes: Uint8Array): Promise<DecodedBitmap | undefined> {
  const size = webpDimensions(bytes);
  if (size === undefined || size.width < 1 || size.height < 1 || size.width * size.height > MAX_WEBP_PIXELS) return undefined;
  try {
    await start();
    const image = await decode(bytes.buffer instanceof ArrayBuffer ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : Uint8Array.from(bytes).buffer);
    const rgba = image.data;
    const bgra = Buffer.allocUnsafe(rgba.length);
    for (let i = 0; i + 3 < rgba.length; i += 4) {
      bgra[i] = rgba[i + 2]!;
      bgra[i + 1] = rgba[i + 1]!;
      bgra[i + 2] = rgba[i]!;
      bgra[i + 3] = rgba[i + 3]!;
    }
    return { width: image.width, height: image.height, bgra };
  } catch {
    return undefined;
  }
}
