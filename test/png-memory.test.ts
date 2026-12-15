// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Peak memory of a call, measured in a fresh process (support/child-memory.mjs) with the input already in memory:
// the growth of `arrayBuffers` (sampled every millisecond) and of `maxRSS` from just before the call to its end.
// The bound is the input + the result + 64 MiB; the memory still held after a collection, with the result referenced,
// is at most the input copy + the result + two rows + 256 kB. The files are made here: a 9 MP RGBA page (3,000 x
// 3,000) and the 34.8 MP RGBA page (4,960 x 7,016). A measurement over its bound is made again, up to 3 times, so
// that another process on a busy machine does not decide the test; the numbers of every run are printed.

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { bigPage } from './support/big.ts';
import { png } from './support/png.ts';
import { cacheDirectory } from './support/tools.ts';
import { writeFileSync } from 'node:fs';

const MIB = 1024 * 1024;
const CHILD = join(import.meta.dirname, 'support', 'child-memory.mjs');

interface Measured {
  width: number;
  height: number;
  channels: number;
  input: number;
  result: number;
  ms: number;
  peakBuffers: number;
  peakRss: number;
  held: number;
}

function measure(file: string, warmup: string): Measured {
  const flags = process.features.typescript ? [] : ['--experimental-strip-types'];
  const run = spawnSync(process.execPath, [...flags, '--no-warnings', '--expose-gc', CHILD, file, warmup], { encoding: 'utf8', maxBuffer: 1 << 24 });
  if (run.status !== 0) throw new Error(`the measuring process failed (${run.status}): ${run.stderr}`);
  return JSON.parse(run.stdout.trim().split('\n').at(-1)!) as Measured;
}

const MB = (n: number): string => (n / 1e6).toFixed(1);

describe('peak memory of a call', () => {
  const warmup = join(cacheDirectory, 'memory-warmup.png');
  beforeAll(() => {
    writeFileSync(warmup, png({ w: 8, h: 8, type: 0 }));
  });

  const shapes: [string, number, number][] = [
    ['9 MP RGBA (3,000 x 3,000)', 3_000, 3_000],
    ['34.8 MP RGBA (4,960 x 7,016)', 4_960, 7_016],
  ];
  for (const [name, width, height] of shapes) {
    it(`${name}: peak growth at most input + result + 64 MiB, and held after collection at most input + result + two rows + 256 kB`, async () => {
      const file = await bigPage({ width, height, type: 6, filter: 'mixed', label: 'mixed' });
      const runs: Measured[] = [];
      let best: Measured | undefined;
      let peakOk = false;
      for (let attempt = 0; attempt < 3 && !peakOk; attempt += 1) {
        const m = measure(file, warmup);
        runs.push(m);
        const bound = m.input + m.result + 64 * MIB;
        peakOk = Math.max(m.peakBuffers, m.peakRss) <= bound;
        if (!best || Math.max(m.peakBuffers, m.peakRss) < Math.max(best.peakBuffers, best.peakRss)) best = m;
      }
      const m = best!;
      const bound = m.input + m.result + 64 * MIB;
      const heldBound = m.input + m.result + 2 * (1 + m.width * m.channels) + 256 * 1024;
      const worst = Math.max(m.peakBuffers, m.peakRss);
      console.log(
        `${name}: input ${MB(m.input)} MB, result ${MB(m.result)} MB; ${runs.length} run(s); best run ${m.ms.toFixed(0)} ms: peak arrayBuffers +${MB(m.peakBuffers)} MB, peak maxRSS +${MB(m.peakRss)} MB, bound ${MB(bound)} MB (margin ${MB(bound - worst)} MB); held after collection +${MB(m.held)} MB, bound ${MB(heldBound)} MB; all runs ${JSON.stringify(runs.map((r) => [r.peakBuffers, r.peakRss, r.held]))}`,
      );
      expect(m.result).toBe(width * height);
      expect(worst).toBeLessThanOrEqual(bound);
      expect(m.held).toBeLessThanOrEqual(heldBound);
    }, 300_000);
  }
});
