// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The parser's work is linear in the size of the input. Shown by counting, not by timing: `steps` counts the bytes
// its loops visit and `checkpoints` the checks of the time limit and the abort signal. Each shape is built at three
// sizes, each twice the last.

import { DEFAULT_LIMITS, MAX_SEGMENTS, SCAN_CHUNK } from '../src/limits.ts';
import { parseJpeg } from '../src/parse.ts';
import { runSync, Work } from '../src/work.ts';
import { decodeLuma } from '../src/decode.ts';
import { app, concat, countsAt, dht, dqt, EOI, GREY, huffmanTable, jfif, jpeg, scanData, scanOf, sof, SOI, sos, YCC_420, YCC_422, YCC_444, type Component } from './support/jpeg.ts';
import { furtherSegments, furtherWith, plain, stuffed, withFurther } from './support/further.ts';
import { parseWith } from './support/parse.ts';
import { expectThrows } from './support/tools.ts';

type Shape = [name: string, make: (n: number) => Uint8Array];

const shapes: Shape[] = [
  ['plain scan data', (n) => jpeg({ components: GREY, data: new Uint8Array(n).fill(0x2a) })],
  ['scan data of stuffed bytes', (n) => jpeg({ components: GREY, data: Uint8Array.from({ length: n }, (_, k) => (k % 2 === 0 ? 0xff : 0x00)) })],
  ['fill bytes before EOI', (n) => jpeg({ components: GREY, data: concat([1], new Uint8Array(n).fill(0xff)) })],
  ['a restart marker after every byte', (n) => jpeg({ width: 8_192, height: 8 * (n / 4_096), components: GREY, restartInterval: 1, data: scanData(n / 4, 2) })],
  ['APP segments of 60 kB', (n) => jpeg({ before: Array.from({ length: n / 65_536 }, () => app(1, 60_000)) })],
];

/** The work of one parse (every shape is a file the parser accepts). */
function workOf(bytes: Uint8Array): { steps: number; checkpoints: number } {
  const work = new Work(DEFAULT_LIMITS, undefined);
  runSync(parseJpeg(bytes, work));
  return { steps: work.steps, checkpoints: work.checkpoints };
}

/** Runs `make` at three sizes, each twice the last, and checks `steps <= length`, the bound on checkpoints and the growth. */
function expectLinear(make: (n: number) => Uint8Array, bound: (length: number, n: number) => number): void {
  const sizes = [262_144, 524_288, 1_048_576];
  const runs = sizes.map((n) => {
    const bytes = make(n);
    return { n, length: bytes.length, ...workOf(bytes) };
  });
  for (const run of runs) {
    expect(run.steps).toBeLessThanOrEqual(run.length);
    expect(run.checkpoints).toBeLessThanOrEqual(bound(run.length, run.n));
  }
  for (let k = 1; k < runs.length; k += 1) {
    expect(runs[k]!.steps / runs[k - 1]!.steps).toBeLessThan(2.2);
    expect(runs[k]!.checkpoints / runs[k - 1]!.checkpoints).toBeLessThan(2.2);
  }
}

describe('the work is linear in the size of the input', () => {
  it.each(shapes)('%s', (_name, make) => {
    expectLinear(make, (length) => MAX_SEGMENTS + 2 + 2 * Math.ceil(length / SCAN_CHUNK));
  });

  // With further images the walk adds checkpoints (src/trailing.ts): one per further image, one per marker of a
  // further image (at most MAX_SEGMENTS each), and one per SCAN_CHUNK bytes of its scan data and of its runs of fill
  // bytes. The last two are inside the existing term 2 * ceil(length / SCAN_CHUNK), which already counts every byte of
  // the file twice over, so the bound is the existing one plus `further * (1 + MAX_SEGMENTS)`.
  const firstImage = (): Uint8Array => jpeg({ components: GREY, data: [1] });
  const furtherShapes: [name: string, make: (n: number) => Uint8Array, further: (n: number) => number][] = [
    ['one further image of stuffed bytes', (n) => withFurther(firstImage(), [furtherWith(stuffed(n))]), () => 1],
    ['one further image of plain scan data', (n) => withFurther(firstImage(), [furtherWith(plain(n))]), () => 1],
    ['a number of further images that grows with the size, each of 200 markers', (n) => withFurther(firstImage(), Array.from({ length: n / 87_381 }, () => furtherSegments(200, 400))), (n) => n / 87_381],
  ];
  it.each(furtherShapes)('%s', (_name, make, further) => {
    expect(further(1_048_576)).toBeLessThanOrEqual(15);
    expectLinear(make, (length, n) => MAX_SEGMENTS + 2 + 2 * Math.ceil(length / SCAN_CHUNK) + further(n) * (1 + MAX_SEGMENTS));
  });

  it('checks the time limit at least once per 64 kB of scan data, even in a run of fill bytes or stuffed bytes', () => {
    for (const data of [new Uint8Array(4_000_000).fill(0x2a), concat([1], new Uint8Array(4_000_000).fill(0xff)), Uint8Array.from({ length: 4_000_000 }, (_, k) => (k % 2 === 0 ? 0xff : 0))]) {
      const { work } = parseWith(jpeg({ components: GREY, data }));
      expect(work.checkpoints).toBeGreaterThanOrEqual(Math.floor(4_000_000 / SCAN_CHUNK));
    }
  });

  it('allocates nothing from a length before checking it: a frame header of 65,535 x 65,535 with 20 bytes of data is refused at the header', () => {
    const bomb = jpeg({ width: 65_535, height: 65_535, components: GREY, data: new Uint8Array(20).fill(1) });
    const before = process.memoryUsage().arrayBuffers;
    expect(expectThrows(() => parseWith(bomb), 'LIMIT_EXCEEDED').details.limit).toBe('maxSide');
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(1_000_000);
  });
});

describe('the work per megapixel, pinned as counts', () => {
  // A 1024 x 1024 image (one megapixel, 2^20 pixels) in each sampling, every block 2 bits (one 1-bit code for DC
  // category 0, one for EOB). The decoder decodes each block once and checks the budget once per MCU row; these
  // numbers change only when the work does.
  const dc = huffmanTable(0, 0, countsAt(1, 1), [0]);
  const ac = huffmanTable(1, 0, countsAt(1, 1), [0x00]);
  const cases: [string, Component[], number, number][] = [
    ['grey', GREY, 16_384, 128],
    ['4:2:0', YCC_420, 24_576, 64],
    ['4:2:2', YCC_422, 32_768, 128],
    ['4:4:0', [{ id: 1, h: 1, v: 2, tq: 0 }, { id: 2, h: 1, v: 1, tq: 0 }, { id: 3, h: 1, v: 1, tq: 0 }], 32_768, 64],
    ['4:4:4', YCC_444, 49_152, 128],
  ];
  it.each(cases)('%s: %i blocks and %i checks while decoding', (_name, components, blocks, rows) => {
    const bytes = concat(SOI, jfif(), dqt(0), dqt(1), dht(dc, ac, huffmanTable(0, 1, countsAt(1, 1), [0]), huffmanTable(1, 1, countsAt(1, 1), [0x00])), sof(1_024, 1_024, components), sos(scanOf(components)), new Uint8Array(blocks / 4), EOI);
    const { frame, work } = parseWith(bytes);
    const parsed = work.checkpoints;
    const luma = runSync(decodeLuma(bytes, frame, work));
    expect(luma.length).toBe(1_048_576);
    expect(work.blocks).toBe(blocks);
    expect(work.checkpoints - parsed).toBe(rows);
    expect(parsed).toBe(6);
  });
});
