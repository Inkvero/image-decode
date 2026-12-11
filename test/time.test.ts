// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The time limit and the abort signal on the slowest input the parser has: 20 MB of scan data that is all stuffed
// bytes (FF 00), the most work per byte. These tests measure time, so they run alone, after the others.

import { decodeJpegLuma } from '../src/index.ts';
import { concat, countsAt, dht, dqt, EOI, GREY, huffmanTable, jfif, jpeg, sof, SOI, sos, YCC_444 } from './support/jpeg.ts';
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

/**
 * The most blocks the limits allow, in a small file: 40 million pixels of 4:4:4 YCbCr (3 blocks per 8 x 8 pixels) where
 * every block is 2 bits (one 1-bit code for DC category 0, one for EOB): 1,875,000 blocks from 468,750 bytes.
 */
const largest = (): Uint8Array => {
  const dc = huffmanTable(0, 0, countsAt(1, 1), [0]);
  const ac = huffmanTable(1, 0, countsAt(1, 1), [0x00]);
  const blocks = 2_500 * 250 * 3;
  return concat(SOI, jfif(), dqt(0), dht(dc, ac), sof(20_000, 2_000, YCC_444.map((c) => ({ ...c, tq: 0 }))), sos(YCC_444.map((c) => ({ id: c.id, td: 0, ta: 0 }))), new Uint8Array(blocks / 4), EOI);
};

describe('time limit and abort while decoding', () => {
  const bytes = largest();

  it('decodes the largest image within the default time limit, taking long enough for the tests below', async () => {
    const started = performance.now();
    const image = await decodeJpegLuma(bytes);
    expect(image.data.length).toBe(40_000_000);
    expect(performance.now() - started).toBeGreaterThan(200);
  });

  it('ends with TIMEOUT no later than 100 ms after the time limit', async () => {
    for (const timeoutMs of [50, 150]) {
      const started = performance.now();
      const error = await expectCode(decodeJpegLuma(bytes, { limits: { timeoutMs } }), 'TIMEOUT');
      expect(error.details).toEqual({ limit: 'timeoutMs', value: timeoutMs });
      expect(performance.now() - started).toBeLessThan(timeoutMs + 100);
    }
  });

  it('ends with ABORTED no later than 50 ms after the signal fires', async () => {
    for (const delay of [20, 60, 120]) {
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

  it('gives the event loop a turn at least every 50 ms (best of 3 runs)', async () => {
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
        await decodeJpegLuma(bytes);
      } finally {
        clearInterval(timer);
      }
      gaps.push(longest);
    }
    expect(Math.min(...gaps)).toBeLessThan(50);
  });
});

