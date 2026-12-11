// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The time limit and the abort signal on the slowest input the parser has: 20 MB of scan data that is all stuffed
// bytes (FF 00), the most work per byte. These tests measure time, so they run alone, after the others.

import { decodeJpegLuma } from '../src/index.ts';
import { GREY, jpeg } from './support/jpeg.ts';
import { expectCode } from './support/tools.ts';

const slowest = (): Uint8Array => {
  const data = new Uint8Array(19_990_000);
  for (let k = 0; k < data.length; k += 2) data[k] = 0xff;
  return jpeg({ components: GREY, data });
};

describe('time limit and abort', () => {
  const bytes = slowest();

  it('fits the slowest input in the default limits', () => {
    expect(bytes.length).toBeLessThanOrEqual(20_000_000);
  });

  it('ends with TIMEOUT no later than 100 ms after the time limit', async () => {
    for (const timeoutMs of [1, 20]) {
      const started = performance.now();
      const error = await expectCode(decodeJpegLuma(bytes, { limits: { timeoutMs } }), 'TIMEOUT');
      expect(error.details).toEqual({ limit: 'timeoutMs', value: timeoutMs });
      expect(performance.now() - started).toBeLessThan(timeoutMs + 100);
    }
  });

  it('ends with ABORTED no later than 50 ms after the signal fires', async () => {
    for (const delay of [0, 10, 30]) {
      const controller = new AbortController();
      let firedAt = 0;
      setTimeout(() => {
        firedAt = performance.now();
        controller.abort();
      }, delay);
      await expectCode(decodeJpegLuma(bytes, { signal: controller.signal }), 'ABORTED');
      expect(firedAt).toBeGreaterThan(0);
      expect(performance.now() - firedAt).toBeLessThan(50);
    }
  });

  it('gives the event loop a turn at least every 50 ms (best of 3 runs, so other work on the machine does not decide it)', async () => {
    const gaps: number[] = [];
    for (let run = 0; run < 3; run += 1) {
      let longest = 0;
      let last = performance.now();
      const timer = setInterval(() => {
        const now = performance.now();
        longest = Math.max(longest, now - last);
        last = now;
      }, 1);
      try {
        await decodeJpegLuma(bytes).catch(() => undefined);
      } finally {
        clearInterval(timer);
      }
      gaps.push(longest);
    }
    expect(Math.min(...gaps)).toBeLessThan(50);
  });
});
