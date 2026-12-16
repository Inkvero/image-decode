// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A busy thread pool: with UV_THREADPOOL_SIZE=1 and a blocking job (a key derivation) holding the pool's one thread,
// a decode waits on zlib. The time limit and the abort signal must still be kept, by the timer that runs while the
// call waits on zlib (the watchdog). This is the one check only a timed test makes of it, so it runs alone and in
// its own process.

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { png, rowsOf, lcg } from './support/png.ts';
import { cacheDirectory } from './support/tools.ts';

interface Report {
  timeouts: { timeoutMs: number; code: string; ms: number }[];
  aborts: { delay: number; code: string; after: number }[];
  free: { width: number; height: number; length: number; ms: number };
  stray: string[];
}

describe('a busy thread pool', () => {
  it('keeps the time limit (limit + 100 ms) and the abort (50 ms), decodes when nothing is hit, and leaves no stray event', () => {
    // A 9 MP RGBA page of noise-free rows: large enough that its first output waits behind the busy job.
    const next = lcg(2);
    const file = join(cacheDirectory, 'busy-9mp.png');
    const rows = rowsOf(3_000, 3_000, 6, (i, y) => (((i >> 2) + y) % 97 < 60 ? 240 : 20 + next(4)));
    writeFileSync(file, png({ w: 3_000, h: 3_000, type: 6, rows, filterOf: 'mixed', idatSize: 65_536 }));
    const flags = process.features.typescript ? [] : ['--experimental-strip-types'];
    const run = spawnSync(process.execPath, [...flags, '--no-warnings', join(import.meta.dirname, 'support', 'child-busy.mjs'), file], {
      encoding: 'utf8',
      env: { ...process.env, UV_THREADPOOL_SIZE: '1' },
      maxBuffer: 1 << 24,
      timeout: 120_000,
    });
    expect(run.status, run.stderr).toBe(0);
    const report = JSON.parse(run.stdout.trim().split('\n').at(-1)!) as Report;
    console.log(`busy pool: ${JSON.stringify(report)}`);
    for (const t of report.timeouts) {
      expect(t.code, `timeoutMs ${t.timeoutMs}`).toBe('TIMEOUT');
      expect(t.ms, `timeoutMs ${t.timeoutMs}`).toBeLessThan(t.timeoutMs + 100);
    }
    for (const a of report.aborts) {
      expect(a.code, `delay ${a.delay}`).toBe('ABORTED');
      expect(a.after, `delay ${a.delay}`).toBeLessThan(50);
    }
    expect(report.free.length).toBe(9_000_000);
    expect(report.stray).toEqual([]);
  }, 180_000);
});
