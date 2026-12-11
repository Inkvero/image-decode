// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { DEFAULT_LIMITS, type DecodeLimits } from '../../src/limits.ts';
import { parseJpeg, type JpegFrame } from '../../src/parse.ts';
import { runSync, Work } from '../../src/work.ts';

/** Parses `bytes` synchronously under the default limits (or lower ones) and returns the frame and the work done. */
export function parseWith(bytes: Uint8Array, limits: Partial<DecodeLimits> = {}): { frame: JpegFrame; work: Work } {
  const work = new Work({ ...DEFAULT_LIMITS, ...limits }, undefined);
  return { frame: runSync(parseJpeg(bytes, work)), work };
}

/** Parses `bytes` synchronously under the default limits (or lower ones). */
export const parse = (bytes: Uint8Array, limits: Partial<DecodeLimits> = {}): JpegFrame => parseWith(bytes, limits).frame;

/** Thrown by `guarded` on a read outside the bytes. */
export class OutOfBounds extends Error {}

/**
 * The bytes behind a proxy that throws `OutOfBounds` on a read of an index outside them, so a test sees a read past
 * the end (which a typed array would answer with `undefined`). The parser reads only indexes and `length`.
 */
export function guarded(bytes: Uint8Array): Uint8Array {
  return new Proxy(bytes, {
    get(target, key) {
      if (typeof key === 'string' && key !== 'length') {
        const index = Number(key);
        if (!Number.isInteger(index) || index < 0 || index >= target.length) throw new OutOfBounds(`read of ${key} in ${target.length} bytes`);
        return target[index];
      }
      if (key === 'length') return target.length;
      throw new OutOfBounds(`use of ${String(key)}`);
    },
  });
}
