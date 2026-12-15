// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { decodeLuma } from './decode.ts';
import { ImageDecodeError } from './errors.ts';
import { DEFAULT_LIMITS, type DecodeLimits } from './limits.ts';
import { readArguments, type DecodeOptions } from './options.ts';
import type { LumaImage } from './types.ts';
import { parseJpeg } from './parse.ts';
import { parsePng } from './png.ts';
import { decodePngImage } from './png-image.ts';
import { drive, Work } from './work.ts';

export { ImageDecodeError } from './errors.ts';
export type { DamagedReason, ImageDecodeErrorCode, ImageDecodeErrorDetails, LimitName, UnsupportedReason } from './errors.ts';
export type { DecodeLimits } from './limits.ts';
export type { DecodeOptions } from './options.ts';
export type { LumaImage } from './types.ts';

/** The default limits: 20 MB of input, 40 million pixels, 20,000 pixels a side, 10 seconds. */
export const defaultLimits: Readonly<DecodeLimits> = DEFAULT_LIMITS;

/**
 * Decodes a baseline JPEG file to its luma (the Y of YCbCr, or the one component of a grey image): `width * height`
 * bytes, row by row from the top left. Rejects with `ImageDecodeError` for every problem; anything outside the
 * accepted form or the limits is an error, never a partial image.
 */
export async function decodeJpegLuma(bytes: Uint8Array, options?: DecodeOptions): Promise<LumaImage> {
  const snapshot = readArguments(bytes, options);
  const work = new Work(snapshot.limits, snapshot.signal);
  try {
    work.checkpoint();
    const frame = await drive(parseJpeg(snapshot.bytes, work), work);
    const data = await drive(decodeLuma(snapshot.bytes, frame, work), work);
    return { width: frame.width, height: frame.height, data };
  } catch (error) {
    if (error instanceof ImageDecodeError) throw error;
    // The message of an unexpected error is not passed on; only its class name is kept.
    const reason = error instanceof Error ? error.constructor.name : typeof error;
    throw new ImageDecodeError('INTERNAL', 'an internal error occurred; please report it', { reason });
  }
}

/**
 * Decodes a PNG file of 8-bit samples, not interlaced, to luma: `width * height` bytes, row by row from the top left.
 * Grey samples are the luma; RGB is weighted with the BT.601 weights in integers (19,595, 38,470 and 7,471 over
 * 65,536, rounded); alpha, and the transparency a `tRNS` chunk gives, is composited over white. Rejects with
 * `ImageDecodeError` for every problem; anything outside the accepted form or the limits is an error, never a partial
 * image. The image data is inflated by Node's zlib, on libuv's thread pool.
 */
export async function decodePngLuma(bytes: Uint8Array, options?: DecodeOptions): Promise<LumaImage> {
  const snapshot = readArguments(bytes, options);
  const work = new Work(snapshot.limits, snapshot.signal);
  try {
    work.checkpoint();
    const layout = await drive(parsePng(snapshot.bytes, work), work);
    const data = await decodePngImage(snapshot.bytes, layout, work);
    return { width: layout.width, height: layout.height, data };
  } catch (error) {
    if (error instanceof ImageDecodeError) throw error;
    // The message of an unexpected error is not passed on; only its class name is kept.
    const reason = error instanceof Error ? error.constructor.name : typeof error;
    throw new ImageDecodeError('INTERNAL', 'an internal error occurred; please report it', { reason });
  }
}
