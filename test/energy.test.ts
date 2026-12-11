// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The energy bound of luma blocks (MAX_BLOCK_ENERGY, 2,047 squared): blocks past it are refused, and blocks up to it
// decode exactly as libjpeg-turbo's djpeg decodes them, also where its SIMD inverse DCT holds sums of two values in
// 16 bits (the case of two columns, or two rows, whose first-pass values peak at the same place).

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeJpegLuma } from '../src/index.ts';
import { MAX_BLOCK_ENERGY } from '../src/limits.ts';
import { acRuns, BitWriter, energyOf, twoLineBlock } from './support/encode.ts';
import { acTable, concat, dcTable, dht, dqt, EOI, GREY, jfif, sof, SOI, sos } from './support/jpeg.ts';
import { hasTool, withTempDir } from './support/tools.ts';
import { expectCode } from './support/tools.ts';

/** A grey image one block wide holding `blocks` (quantised coefficients, natural order), quantisation value `q`. */
function column(blocks: number[][], q = 1): Uint8Array {
  const w = new BitWriter();
  let previous = 0;
  for (const block of blocks) {
    w.block(block[0]! - previous, acRuns(block));
    previous = block[0]!;
  }
  return concat(SOI, jfif(), dqt(0, q), dht(dcTable(0), acTable(0)), sof(8, 8 * blocks.length, GREY), sos([{ id: 1, td: 0, ta: 0 }]), w.bytes(), EOI);
}

/** `twoLineBlock` scaled down until its energy is at most `energy` (the rounding can push it over). */
function below(energy: number, a: number, b: number, at: number, transposed: boolean): number[] {
  for (let norm = Math.sqrt(energy); ; norm -= 0.25) {
    const block = twoLineBlock(norm, a, b, at, transposed);
    if (energyOf(block) <= energy) return block;
  }
}

const PAIRS: [number, number][] = [];
for (let a = 0; a < 8; a += 1) for (let b = a + 1; b < 8; b += 1) PAIRS.push([a, b]);

describe('the energy bound of luma blocks', () => {
  it('is 2,047 squared', () => {
    expect(MAX_BLOCK_ENERGY).toBe(2_047 * 2_047);
  });

  it('refuses two-column and two-row blocks past the bound, up to the old bound of 2,896', async () => {
    let refused = 0;
    for (const [a, b] of [[0, 4], [1, 5], [3, 7], [2, 6]] as const) {
      for (const transposed of [false, true]) {
        for (const norm of [2_048.5, 2_100, 2_400, 2_700, 2_896]) {
          // Quantisation value 2, so that every quantised value fits the 10 bits of a baseline AC coefficient.
          const block = twoLineBlock(norm, a, b, 0, transposed).map((x) => Math.round(x / 2));
          expect(energyOf(block.map((x) => 2 * x))).toBeGreaterThan(MAX_BLOCK_ENERGY);
          const error = await expectCode(decodeJpegLuma(column([block], 2)), 'DAMAGED');
          expect(error.details.reason).toBe('coefficient-range');
          refused += 1;
        }
      }
    }
    expect(refused).toBe(40);
  });

  it('accepts a block at the bound', async () => {
    const block = below(MAX_BLOCK_ENERGY, 0, 4, 0, false);
    expect(energyOf(block)).toBeGreaterThan(2_040 * 2_040);
    expect((await decodeJpegLuma(column([block]))).data.length).toBe(64);
  });
});

const available = hasTool('djpeg');

describe.skipIf(!available)('blocks just inside the bound, decoded exactly as djpeg decodes them', () => {
  it.each([
    ['two columns', false],
    ['two rows', true],
  ] as const)('%s: every pair, every place of the peak', async (_name, transposed) => {
    const blocks: number[][] = [];
    for (const [a, b] of PAIRS) for (let at = 0; at < 8; at += 1) blocks.push(below(MAX_BLOCK_ENERGY, a, b, at, transposed));
    // And the same blocks with the signs of one line turned, so that the second pass subtracts.
    for (const [a, b] of PAIRS) {
      const block = below(MAX_BLOCK_ENERGY, a, b, 0, transposed);
      blocks.push(block.map((x, i) => ((transposed ? Math.floor(i / 8) : i % 8) === b ? -x : x)));
    }
    expect(blocks.length).toBe(28 * 9);
    for (const block of blocks) expect(energyOf(block)).toBeLessThanOrEqual(MAX_BLOCK_ENERGY);
    const bytes = column(blocks);
    const ours = await decodeJpegLuma(bytes);
    const theirs = withTempDir((dir) => {
      const file = join(dir, 'blocks.jpg');
      writeFileSync(file, bytes);
      const r = spawnSync('djpeg', ['-grayscale', '-pnm', '-outfile', `${file}.pgm`, file], { encoding: 'utf8' });
      return { status: r.status, stderr: r.stderr, pgm: r.status === 0 ? readFileSync(`${file}.pgm`) : null };
    });
    expect(theirs.status).toBe(0);
    expect(theirs.stderr).toBe('');
    const header = /^P5\s+(\d+)\s+(\d+)\s+255\s/.exec(theirs.pgm!.subarray(0, 40).toString('latin1'))!;
    const expected = new Uint8Array(theirs.pgm!.subarray(header[0].length));
    let different = 0;
    for (let i = 0; i < expected.length; i += 1) if (expected[i] !== ours.data[i]) different += 1;
    expect(different).toBe(0);
    // The blocks reach the clamping: the test is not about flat grey.
    expect(ours.data.some((v) => v === 0) && ours.data.some((v) => v === 255)).toBe(true);
  });
});
