// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The parser's work is linear in the size of the input. Shown by counting, not by timing: `steps` counts the bytes
// its loops visit and `checkpoints` the checks of the time limit and the abort signal. Each shape is built at three
// sizes, each twice the last.

import { DEFAULT_LIMITS, MAX_SEGMENTS, SCAN_CHUNK } from '../src/limits.ts';
import { parseJpeg } from '../src/parse.ts';
import { runSync, Work } from '../src/work.ts';
import { app, concat, GREY, jpeg, scanData } from './support/jpeg.ts';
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

describe('the work is linear in the size of the input', () => {
  it.each(shapes)('%s', (_name, make) => {
    const sizes = [262_144, 524_288, 1_048_576];
    const runs = sizes.map((n) => {
      const bytes = make(n);
      return { length: bytes.length, ...workOf(bytes) };
    });
    for (const run of runs) {
      expect(run.steps).toBeLessThanOrEqual(run.length);
      expect(run.checkpoints).toBeLessThanOrEqual(MAX_SEGMENTS + 2 + 2 * Math.ceil(run.length / SCAN_CHUNK));
    }
    for (let k = 1; k < runs.length; k += 1) {
      expect(runs[k]!.steps / runs[k - 1]!.steps).toBeLessThan(2.2);
      expect(runs[k]!.checkpoints / runs[k - 1]!.checkpoints).toBeLessThan(2.2);
    }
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
