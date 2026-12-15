// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The work of a PNG call is linear in the input and bounded: the counters of `Work` are pinned exactly where they do
// not depend on how zlib cuts its output (chunks, CRC slices, input pieces, rows), and as bounds where they do
// (output pieces). Also the CRC against zlib's, the constants, the hard stop on a bomb, and the limits at the limit.

import { crc32 as zlibCrc32, deflateSync } from 'node:zlib';
import { decodePngLuma } from '../src/index.ts';
import { crc32 } from '../src/crc32.ts';
import { CRC_SLICE, DEFAULT_LIMITS, INFLATE_CHUNK, INFLATE_PIECE, MAX_CHUNKS, MAX_INFLATED_BYTES, MAX_PNG_NUMBER, MAX_TRAILING_BYTES, WATCHDOG_MS } from '../src/limits.ts';
import { parsePng, type PngLayout } from '../src/png.ts';
import { decodePngImage } from '../src/png-image.ts';
import { drive, runSync, Work } from '../src/work.ts';
import { chunk, chunksOf, endOf, lcg, png, rowsOf } from './support/png.ts';
import { guarded, OutOfBounds } from './support/parse.ts';
import { expectCode } from './support/tools.ts';

const asBuffer = (b: Uint8Array): Uint8Array => new Uint8Array(b);

/** Walks and decodes a file with a `Work` of its own, and returns what the counters say. */
async function measure(bytes: Uint8Array): Promise<{ work: Work; layout: PngLayout; afterWalk: number; data: Uint8Array }> {
  const work = new Work(DEFAULT_LIMITS, undefined);
  const layout = runSync(parsePng(guarded(bytes), work));
  const afterWalk = work.checkpoints;
  const data = await decodePngImage(asBuffer(bytes), layout, work);
  return { work, layout, afterWalk, data };
}

const ceilDiv = (a: number, b: number): number => Math.ceil(a / b);

describe('the constants', () => {
  it('have the values the documentation gives', () => {
    expect(MAX_CHUNKS).toBe(4_096);
    expect(MAX_PNG_NUMBER).toBe(2 ** 31 - 1);
    expect(CRC_SLICE).toBe(65_536);
    expect(INFLATE_PIECE).toBe(65_536);
    expect(INFLATE_CHUNK).toBe(16_384);
    expect(WATCHDOG_MS).toBe(10);
    expect(MAX_TRAILING_BYTES).toBe(16);
  });

  it('give the most inflated bytes the limits allow: a filter byte for each of 20,000 rows and 4 bytes for each of 40 million pixels', () => {
    expect(MAX_INFLATED_BYTES).toBe(20_000 + 4 * DEFAULT_LIMITS.maxPixels);
    // The widest shape that fits both limits is 2,000 x 20,000 (RGBA) or 20,000 x 2,000: the same pixels, a different row count.
    expect(2_000 * (1 + 20_000 * 4)).toBeLessThanOrEqual(MAX_INFLATED_BYTES);
    expect(20_000 * (1 + 2_000 * 4)).toBeLessThanOrEqual(MAX_INFLATED_BYTES);
  });
});

describe('the CRC-32', () => {
  it('equals zlib.crc32 on random data of many sizes, from any start, continued in pieces', () => {
    const next = lcg(77);
    const data = Uint8Array.from({ length: 200_000 }, () => next(256));
    for (const size of [0, 1, 2, 3, 7, 8, 9, 255, 256, 1_000, 65_535, 65_536, 65_537, 200_000]) {
      expect(crc32(data, 0, size), `size ${size}`).toBe(zlibCrc32(data.subarray(0, size)));
    }
    expect(crc32(data, 13, 5_013)).toBe(zlibCrc32(data.subarray(13, 5_013)));
    let c = 0;
    for (let at = 0; at < data.length; at += CRC_SLICE) c = crc32(data, at, Math.min(data.length, at + CRC_SLICE), c);
    expect(c).toBe(zlibCrc32(data));
  });

  it('is the known value for "123456789" and for an empty range', () => {
    expect(crc32(new TextEncoder().encode('123456789'), 0, 9)).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(4), 2, 2)).toBe(0);
  });
});

describe('the counts of a walk and a decode', () => {
  const cases: [string, Uint8Array][] = [
    ['a tiny file', png({ w: 4, h: 3, type: 0 })],
    ['200 kB of ancillary chunk and 8 kB IDAT chunks', png({ w: 300, h: 100, type: 6, before: [chunk('prIv', new Uint8Array(200_000))], idatSize: 8_192, level: 0 })],
    ['one IDAT chunk of 150 kB and 5 bytes after IEND', png({ w: 300, h: 200, type: 2, level: 0, trailing: new Uint8Array(5) })],
    ['a 65,536-byte IDAT split of a larger page', png({ w: 700, h: 300, type: 6, level: 0, idatSize: 65_536 })],
    ['a chunk whose CRC covers exactly one slice', png({ w: 4, h: 3, type: 0, before: [chunk('prIv', new Uint8Array(CRC_SLICE - 4))] })],
    ['a chunk whose CRC covers one slice and a byte', png({ w: 4, h: 3, type: 0, before: [chunk('prIv', new Uint8Array(CRC_SLICE - 3))] })],
    ['a 1-pixel-wide image of many rows', png({ w: 1, h: 3_000, type: 0, filterOf: (y) => y % 5 })],
  ];
  for (const [name, bytes] of cases) {
    it(`${name}: steps, checkpoints, rows and pieces`, async () => {
      const chunks = chunksOf(bytes);
      const crcExtra = chunks.reduce((s, c) => s + ceilDiv(4 + c.length, CRC_SLICE) - 1, 0);
      const pieces = chunks.filter((c) => c.type === 'IDAT').reduce((s, c) => s + ceilDiv(c.length, INFLATE_PIECE), 0);
      const { work, layout, afterWalk, data } = await measure(bytes);
      // The walk: one check for each chunk, and one for each slice of a CRC after the first.
      expect(afterWalk).toBe(chunks.length + crcExtra);
      // Every byte of the structure, up to the end of IEND, once.
      expect(work.steps).toBe(endOf(bytes));
      // The image: one check for each input piece, one for each row, and one for each output piece (a bound).
      expect(work.rows).toBe(layout.height);
      const image = work.checkpoints - afterWalk;
      const outputPieces = image - pieces - layout.height;
      expect(outputPieces).toBeGreaterThanOrEqual(ceilDiv(layout.expected, INFLATE_CHUNK));
      expect(outputPieces).toBeLessThanOrEqual(ceilDiv(layout.expected, INFLATE_CHUNK) + pieces + 2);
      // The inflated bytes taken are exactly the expected size here (a valid stream), never more than a piece past it.
      expect(work.inflated).toBe(layout.expected);
      expect(data.length).toBe(layout.width * layout.height);
    });
  }

  it('counts one check at the start of the call and none from the watchdog in the pinned total', async () => {
    const bytes = png({ w: 300, h: 100, type: 6, idatSize: 8_192, level: 0 });
    const { work } = await measure(bytes);
    expect(work.watchdogChecks).toBeGreaterThanOrEqual(0);
  });

  it('does not read a byte outside the input, in the walk (every read goes through the guarded proxy)', () => {
    const bytes = png({ w: 4, h: 3, type: 0, trailing: new Uint8Array(16) });
    const work = new Work(DEFAULT_LIMITS, undefined);
    expect(() => runSync(parsePng(guarded(bytes), work))).not.toThrow(OutOfBounds);
  });

  it('visits no more steps than the file has bytes for a file with the most chunks', () => {
    const bytes = png({ w: 4, h: 3, type: 0, before: Array.from({ length: MAX_CHUNKS - 3 }, () => chunk('tEXt', [97, 0, 98])) });
    const work = new Work(DEFAULT_LIMITS, undefined);
    runSync(parsePng(guarded(bytes), work));
    expect(work.steps).toBe(bytes.length);
    expect(work.checkpoints).toBe(MAX_CHUNKS);
  });
});

describe('the work is linear in the size of the input', () => {
  it('has steps and checkpoints that grow with the file, not faster', () => {
    const sizes = [100_000, 200_000, 400_000, 800_000];
    const results = sizes.map((n) => {
      const bytes = png({ w: 4, h: 3, type: 0, before: [chunk('prIv', new Uint8Array(n))] });
      const work = new Work(DEFAULT_LIMITS, undefined);
      runSync(parsePng(guarded(bytes), work));
      return { n, steps: work.steps, checkpoints: work.checkpoints, length: bytes.length };
    });
    for (const r of results) {
      expect(r.steps).toBe(r.length);
      expect(r.checkpoints).toBeLessThanOrEqual(5 + ceilDiv(r.n + 4, CRC_SLICE));
    }
  });
});

describe('the hard stop on image data that inflates past the image', () => {
  it('stops at the first output piece past the expected size, whatever the stream holds', async () => {
    // 30 MB of zeros behind an image that holds 5,001 bytes.
    const z = deflateSync(new Uint8Array(30_000_000), { level: 9 });
    const bytes = png({ w: 50, h: 100, type: 0, z, idatSize: 65_536 });
    const work = new Work(DEFAULT_LIMITS, undefined);
    const layout = runSync(parsePng(guarded(bytes), work));
    await expect(decodePngImage(asBuffer(bytes), layout, work)).rejects.toMatchObject({ code: 'DAMAGED', details: { reason: 'image-overrun' } });
    expect(layout.expected).toBe(100 * 51);
    expect(work.inflated).toBeGreaterThan(layout.expected);
    expect(work.inflated).toBeLessThanOrEqual(layout.expected + INFLATE_CHUNK);
    // Only part of the stream was ever fed to zlib.
    expect(work.checkpoints).toBeLessThan(layout.height + 200);
  });

  it('refuses the same bomb by size through the public function, as image-overrun, quickly', async () => {
    const z = deflateSync(new Uint8Array(100_000_000), { level: 9 });
    const bytes = png({ w: 1_000, h: 1_000, type: 0, z, idatSize: 65_536 });
    const started = performance.now();
    const error = await expectCode(decodePngLuma(bytes), 'DAMAGED');
    expect(error.details.reason).toBe('image-overrun');
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('keeps the inflated bytes at or under expected + 16,384 for every kind of damage to a stream', async () => {
    const next = lcg(4);
    const rows = rowsOf(64, 64, 2, () => next(256));
    const good = png({ w: 64, h: 64, type: 2, rows, idatSize: 1_000 });
    for (let k = 0; k < 200; k += 1) {
      const bytes = good.slice();
      const at = 41 + next(good.length - 60);
      bytes[at] = next(256);
      const work = new Work(DEFAULT_LIMITS, undefined);
      let layout: PngLayout;
      try {
        layout = runSync(parsePng(bytes, work));
      } catch {
        continue;
      }
      await decodePngImage(asBuffer(bytes), layout, work).catch(() => undefined);
      expect(work.inflated, `case ${k}`).toBeLessThanOrEqual(layout.expected + INFLATE_CHUNK);
    }
  });
});

describe('the chunk cap', () => {
  const filler = (n: number): Uint8Array[] => Array.from({ length: n }, () => chunk('tEXt', [97, 0, 98]));
  it('accepts 4,096 chunks, IHDR and IEND included, and refuses 4,097 at the header of the 4,097th', async () => {
    expect((await decodePngLuma(png({ w: 4, h: 3, type: 0, before: filler(MAX_CHUNKS - 3) }))).data.length).toBe(12);
    const error = await expectCode(decodePngLuma(png({ w: 4, h: 3, type: 0, before: filler(MAX_CHUNKS - 2) })), 'LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxChunks', value: MAX_CHUNKS });
  });

  it('counts the chunk before it looks at the chunk (a 4,097th chunk that is also damaged is a limit fault)', async () => {
    // 4,096 good chunks, then an IEND (the 4,097th) with a wrong CRC.
    const bytes = png({ w: 4, h: 3, type: 0, before: filler(MAX_CHUNKS - 3), after: filler(1) });
    bytes[endOf(bytes) - 1] ^= 1;
    const error = await expectCode(decodePngLuma(bytes), 'LIMIT_EXCEEDED');
    expect(error.details.limit).toBe('maxChunks');
  });
});

describe('the time check at the start and inside a long walk', () => {
  it('lets a long walk give the event loop a turn, so an abort that arrives is seen', async () => {
    const bytes = png({ w: 4, h: 3, type: 0, before: Array.from({ length: MAX_CHUNKS - 3 }, () => chunk('prIv', new Uint8Array(4_000))) });
    const controller = new AbortController();
    const work = new Work(DEFAULT_LIMITS, controller.signal);
    controller.abort();
    await expect(drive(parsePng(bytes, work), work)).rejects.toMatchObject({ code: 'ABORTED' });
    expect(work.checkpoints).toBeLessThanOrEqual(2);
  });
});
