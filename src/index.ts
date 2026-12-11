// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { ImageDecodeError } from './errors.ts';
import { DEFAULT_LIMITS, type DecodeLimits } from './limits.ts';
import { readArguments, type DecodeOptions } from './options.ts';
import type { LumaImage } from './types.ts';
import { parseJpeg } from './parse.ts';
import { drive, Work } from './work.ts';

export { ImageDecodeError } from './errors.ts';
export type { DamagedReason, ImageDecodeErrorCode, ImageDecodeErrorDetails, LimitName, UnsupportedReason } from './errors.ts';
export type { DecodeLimits } from './limits.ts';
export type { DecodeOptions } from './options.ts';
export type { LumaImage } from './types.ts';

/** The default limits: 20 MB of input, 40 million pixels, 20,000 pixels a side, 10 seconds. */
export const defaultLimits: Readonly<DecodeLimits> = DEFAULT_LIMITS;

/**
 * Decodes a baseline JPEG file to its luma. Rejects with `ImageDecodeError` for every problem; anything outside the
 * accepted form or the limits is an error, never a partial image.
 *
 * Not implemented yet: the file is parsed and checked (every refusal and limit applies), and a file that passes
 * rejects with `INTERNAL` (`not-implemented`).
 */
export async function decodeJpegLuma(bytes: Uint8Array, options?: DecodeOptions): Promise<LumaImage> {
  const snapshot = readArguments(bytes, options);
  const work = new Work(snapshot.limits, snapshot.signal);
  try {
    work.checkpoint();
    await drive(parseJpeg(snapshot.bytes, work), work);
  } catch (error) {
    if (error instanceof ImageDecodeError) throw error;
    // The message of an unexpected error is not passed on; only its class name is kept.
    const reason = error instanceof Error ? error.constructor.name : typeof error;
    throw new ImageDecodeError('INTERNAL', 'an internal error occurred; please report it', { reason });
  }
  throw new ImageDecodeError('INTERNAL', 'decoding is not implemented yet', { reason: 'not-implemented' });
}
