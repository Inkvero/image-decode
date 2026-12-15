// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The time limit, the abort signal, the checkpoints and the memory of the walk over further images, on the shapes
// that cost the most: files at the input limit made of further images. These tests measure time, so they run alone,
// after the others.

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { decodeJpegLuma } from '../src/index.ts';
import { DEFAULT_LIMITS, SCAN_CHUNK } from '../src/limits.ts';
import { parseJpeg } from '../src/parse.ts';
import { runSync, Work } from '../src/work.ts';
import { decodableJpeg } from './support/encode.ts';
import { fillRun, furtherSegments, furtherSized, furtherWith, plain, restarts, stuffed, withFurther } from './support/further.ts';
import { concat, dqt, EOI, GREY, jpeg, SOI, sof, sos } from './support/jpeg.ts';
import { expectCode } from './support/tools.ts';

const FIRST = decodableJpeg({ width: 40, height: 24, seed: 11 });
/** A first image that parses (its scan data is filler), of `size` bytes at most. */
const parsable = (size: number): Uint8Array => jpeg({ components: GREY, data: plain(size - jpeg({ components: GREY, data: [1] }).length + 1) });
const LIMIT = DEFAULT_LIMITS.maxBytes;

/** The scan data of a further image, built to be about `size` bytes, and the first image: a file of 19.9 MB. */
const SHAPES: [name: string, build: () => Uint8Array][] = [
  ['FF 00 every second byte', () => withFurther(FIRST, [furtherWith(stuffed(19_900_000))])],
  ['FF D0 every second byte', () => withFurther(FIRST, [furtherWith(restarts(19_900_000))])],
  ['plain bytes', () => withFurther(FIRST, [furtherWith(plain(19_900_000))])],
  ['fill runs', () => withFurther(FIRST, [furtherWith(fillRun(19_900_000))])],
  ['16 images of 256 markers', () => withFurther(FIRST, Array.from({ length: 15 }, () => furtherSegments(256, 5_000)))],
];

/** The checkpoints a parse makes, with the time between them, over the whole input. */
function trace(bytes: Uint8Array): { work: Work; longestStep: number } {
  const work = new Work({ ...DEFAULT_LIMITS, timeoutMs: 60_000 }, undefined);
  let last = performance.now();
  let longestStep = 0;
  const checkpoint = work.checkpoint.bind(work);
  work.checkpoint = () => {
    const at = performance.now();
    longestStep = Math.max(longestStep, at - last);
    last = at;
    checkpoint();
  };
  const started = performance.now();
  last = started;
  runSync(parseJpeg(bytes, work));
  longestStep = Math.max(longestStep, performance.now() - last);
  return { work, longestStep };
}

/** A further image whose marker loop holds a run of `size` fill bytes (not scan data). */
const furtherWithMarkerFill = (size: number): Uint8Array =>
  concat(SOI, dqt(0), new Uint8Array(size).fill(0xff), sof(8, 8, GREY), sos([{ id: 1, td: 0, ta: 0 }]), plain(10), EOI);

describe('the walk is checked often enough', () => {
  const countOf = (bytes: Uint8Array): number => trace(bytes).work.checkpoints;
  const base = countOf(FIRST);

  it('makes at least one checkpoint per 64 kB of further scan data', () => {
    for (const [name, scan] of [['plain', plain], ['stuffed', stuffed], ['restart markers', restarts], ['fill', fillRun]] as const) {
      const size = 3_000_000;
      const checkpoints = countOf(withFurther(FIRST, [furtherWith(scan(size))])) - base;
      expect(checkpoints, name).toBeGreaterThanOrEqual(Math.floor(size / SCAN_CHUNK));
    }
  });

  it('makes at least one checkpoint per 64 kB of a run of fill bytes in the marker loop', () => {
    const size = 3_000_000;
    const checkpoints = countOf(withFurther(FIRST, [furtherWithMarkerFill(size)])) - base;
    expect(checkpoints).toBeGreaterThanOrEqual(Math.floor(size / SCAN_CHUNK));
  });

  it('makes at least one checkpoint per marker', () => {
    const checkpoints = countOf(withFurther(FIRST, [furtherSegments(256)])) - base;
    expect(checkpoints).toBeGreaterThanOrEqual(256);
    expect(countOf(withFurther(FIRST, Array.from({ length: 15 }, () => furtherSegments(256)))) - base).toBeGreaterThanOrEqual(15 * 256);
  });

  it('makes steps equal to the bytes it visits: linear in the input', () => {
    const file = withFurther(FIRST, [furtherWith(stuffed(2_000_000)), furtherWith(plain(1_000_000))]);
    const { work } = trace(file);
    expect(work.steps).toBeLessThanOrEqual(file.length);
    expect(work.steps).toBeGreaterThan(file.length - 2_000);
  });
});

describe('TIMEOUT inside the walk, with a fake clock', () => {
  // The clock is the number of checkpoints made so far, in milliseconds: the limit passes inside the walk.
  const LIMIT_MS = 40;
  const clockOf = (work: Work | undefined): number => work?.checkpoints ?? 0;

  function expectTimeoutInWalk(bytes: Uint8Array): void {
    let alone: Work | undefined;
    const baseline = new Work({ ...DEFAULT_LIMITS, timeoutMs: LIMIT_MS }, undefined, () => clockOf(alone));
    alone = baseline;
    runSync(parseJpeg(FIRST, baseline));
    expect(baseline.checkpoints, 'the first image alone stays inside the limit').toBeLessThan(LIMIT_MS);
    let work: Work | undefined;
    work = new Work({ ...DEFAULT_LIMITS, timeoutMs: LIMIT_MS }, undefined, () => clockOf(work));
    let caught: unknown;
    try {
      runSync(parseJpeg(bytes, work));
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: 'TIMEOUT', details: { limit: 'timeoutMs', value: LIMIT_MS } });
    expect(work.checkpoints).toBeGreaterThan(baseline.checkpoints);
    // It ends at the first checkpoint after the limit: not a long walk later.
    expect(work.checkpoints).toBeLessThanOrEqual(LIMIT_MS + 2);
  }

  it('is raised in scan data', () => {
    expectTimeoutInWalk(withFurther(FIRST, [furtherWith(plain(8_000_000))]));
    expectTimeoutInWalk(withFurther(FIRST, [furtherWith(stuffed(8_000_000))]));
  });

  it('is raised in a run of fill bytes', () => {
    expectTimeoutInWalk(withFurther(FIRST, [furtherWith(fillRun(8_000_000))]));
  });

  it('is raised in a run of fill bytes in the marker loop', () => {
    expectTimeoutInWalk(withFurther(FIRST, [furtherWithMarkerFill(8_000_000)]));
  });

  it('is raised among the markers', () => {
    expectTimeoutInWalk(withFurther(FIRST, [furtherSegments(256), furtherSegments(256)]));
  });

  it('is raised in a later image', () => {
    expectTimeoutInWalk(withFurther(FIRST, [furtherSized(400), furtherSized(400), furtherWith(plain(8_000_000))]));
  });
});

describe('time limit and abort during the walk', () => {
  const bytes = SHAPES[0]![1]();

  it('fits the shapes in the input limit', () => {
    for (const [name, build] of SHAPES) expect(build().length, name).toBeLessThanOrEqual(LIMIT);
  });

  it('ends with TIMEOUT no later than 100 ms after the time limit', async () => {
    for (const timeoutMs of [1, 5, 20]) {
      const started = performance.now();
      const error = await expectCode(decodeJpegLuma(bytes, { limits: { timeoutMs } }), 'TIMEOUT');
      expect(error.details).toEqual({ limit: 'timeoutMs', value: timeoutMs });
      expect(performance.now() - started).toBeLessThan(timeoutMs + 100);
    }
  });

  it('ends with ABORTED no later than 50 ms after the signal fires', async () => {
    for (const delay of [0, 2, 5]) {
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
});

describe.each(SHAPES)('a file of 19.9 MB of further images: %s', (_name, build) => {
  const bytes = build();

  // 250 ms: about 45 ms on the machine this was written on and 95 to 121 ms on a shared CI runner (Node 22), the
  // same rate as the first image's own scan walk. The bound catches work that is not linear; test/linear.test.ts
  // counts it exactly.
  it('is accepted within 250 ms of work (best of 3 runs)', async () => {
    const times: number[] = [];
    for (let run = 0; run < 3; run += 1) {
      const started = performance.now();
      const image = await decodeJpegLuma(bytes);
      times.push(performance.now() - started);
      expect(image.width).toBe(40);
    }
    expect(Math.min(...times)).toBeLessThan(250);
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

describe('a further image that never ends, at 19.9 MB', () => {
  it.each([
    ['plain bytes', plain],
    ['FF 00 every second byte', stuffed],
    ['FF D0 every second byte', restarts],
  ] as const)('is refused within 250 ms of work, with no gap over 50 ms: %s', async (_name, scan) => {
    const body = scan(19_900_000);
    const bytes = withFurther(FIRST, [furtherWith(body).subarray(0, -2)]);
    const times: number[] = [];
    const gaps: number[] = [];
    for (let run = 0; run < 3; run += 1) {
      let longest = 0;
      let last = performance.now();
      const timer = setInterval(() => {
        const now = performance.now();
        longest = Math.max(longest, now - last);
        last = now;
      }, 1);
      const started = performance.now();
      try {
        const error = await expectCode(decodeJpegLuma(bytes), 'DAMAGED');
        expect(error.details).toEqual({ reason: 'trailing-data', offset: FIRST.length });
      } finally {
        clearInterval(timer);
      }
      times.push(performance.now() - started);
      gaps.push(longest);
    }
    expect(Math.min(...times)).toBeLessThan(250);
    expect(Math.min(...gaps)).toBeLessThan(50);
  });
});

describe('the input limit, with a small time limit', () => {
  /** 16 images that together fill the input limit exactly. */
  const sixteenImages = (): Uint8Array => {
    const each = Math.floor(LIMIT / 16);
    const first = parsable(each);
    const rest = Array.from({ length: 14 }, () => furtherSized(each));
    const last = furtherSized(LIMIT - first.length - 14 * each);
    return withFurther(first, [...rest, last]);
  };
  /** A first image and a further image that is the largest the limit allows. */
  const largestFurther = (): Uint8Array => {
    const first = decodableJpeg({ width: 40, height: 24, seed: 11 });
    return withFurther(first, [furtherSized(LIMIT - first.length)]);
  };

  it.each([
    ['16 images that fill the input limit', sixteenImages],
    ['a further image as large as the limit allows', largestFurther],
  ] as const)('%s: TIMEOUT within the limit plus 100 ms, and the longest step is printed', async (name, build) => {
    const bytes = build();
    expect(bytes.length).toBe(LIMIT);
    for (const timeoutMs of [1, 5]) {
      const started = performance.now();
      const error = await expectCode(decodeJpegLuma(bytes, { limits: { timeoutMs } }), 'TIMEOUT');
      expect(error.details).toEqual({ limit: 'timeoutMs', value: timeoutMs });
      expect(performance.now() - started).toBeLessThan(timeoutMs + 100);
    }
    // Without a limit that bites: the checkpoints of the whole parse, and the longest time between two of them.
    const steps: number[] = [];
    let checkpoints = 0;
    for (let run = 0; run < 3; run += 1) {
      const { work, longestStep } = trace(bytes);
      steps.push(longestStep);
      checkpoints = work.checkpoints;
    }
    console.log(`${name}: ${bytes.length} bytes, ${checkpoints} checkpoints, longest step between checkpoints ${Math.min(...steps).toFixed(2)} ms (best of 3; runs ${steps.map((s) => s.toFixed(2)).join(', ')})`);
    expect(Math.min(...steps)).toBeLessThan(50);
  });
});

describe('memory', () => {
  const child = join(import.meta.dirname, 'support', 'memory-child.ts');
  const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  const modes = ['cut', 'whole', 'large'] as const;
  type Mode = (typeof modes)[number];
  type Line = { rss: number; arrayBuffers: number; heapUsed: number; external: number; pixels: number; input: number };

  // What the walk over the further images could allocate is measured, not the resident memory of the process, which
  // on a shared runner swings by 5 MB from run to run. In a child process (5 runs per mode, medians):
  //  - arrayBuffers, the memory of every Uint8Array the call allocates, is exact: the call keeps a private copy of its
  //    input and the pixels it returns, so a longer input must add its extra bytes and nothing more. Measured over 30
  //    runs on Node 24 and 26 the difference between two modes was the input difference to the byte, every run. The
  //    tolerance of 64 kB is under 4% of the smallest difference (1.8 MB) and allows for a small buffer of some
  //    other part of the runtime appearing during the call.
  //  - heapUsed, the JavaScript objects of the call, is the same to within about 0.1 MB between modes (a single run
  //    reached 0.75 MB above the value before the call, of which almost all is the call's own bookkeeping). The bound
  //    of 1 MB on the difference is more than ten times the observed difference and under a tenth of the smallest
  //    input difference, so an object per byte of input would be seen.
  //  - rss is printed. The loose bound of 64 MB on every run (twice the 32 MB a `large` run takes here) only catches
  //    a gross blow-up; it is not the check.
  // What it does not see: the counters are sampled when the decoder gives the event loop a turn (at every row of
  // blocks) and once after the call, so a buffer allocated and collected again between two turns is not counted.
  const ARRAY_BUFFER_TOLERANCE = 64 * 1024;
  const HEAP_BOUND = 1_000_000;
  const RSS_SANITY = 64_000_000;

  it('allocates nothing in proportion to the input in the walk over further images: Uint8Array memory grows by exactly the input difference, JavaScript heap by at most 1 MB (child process, 5 runs per mode)', () => {
    const runs: Record<Mode, Line[]> = { cut: [], whole: [], large: [] };
    for (let run = 0; run < 5; run += 1) {
      for (const mode of modes) {
        const result = spawnSync(process.execPath, ['--expose-gc', child, mode], { encoding: 'utf8' });
        expect(result.status, result.stderr).toBe(0);
        const line = JSON.parse(result.stdout.trim().split('\n').pop()!) as Line;
        expect(line.pixels).toBe(16_000_000);
        runs[mode].push(line);
      }
    }
    const of = (mode: Mode, key: 'rss' | 'arrayBuffers' | 'heapUsed' | 'external'): number => median(runs[mode].map((line) => line[key]));
    const input = (mode: Mode): number => runs[mode][0]!.input;
    const mb = (value: number): string => (value / 1e6).toFixed(2);
    for (const mode of modes) {
      console.log(
        `${mode}: input ${input(mode)} bytes; peak growth over the call, median of 5 (MB): arrayBuffers ${mb(of(mode, 'arrayBuffers'))}, heapUsed ${mb(of(mode, 'heapUsed'))}, external ${mb(of(mode, 'external'))}, rss ${mb(of(mode, 'rss'))} (runs ${runs[mode].map((line) => mb(line.rss)).join(' ')})`,
      );
      for (const line of runs[mode]) expect(line.input).toBe(input(mode));
      for (const line of runs[mode]) expect(line.rss).toBeLessThan(RSS_SANITY);
    }
    expect(input('whole') - input('cut')).toBe(1_800_000);
    expect(input('large') - input('whole')).toBe(10_200_000);

    // `whole` against `cut`, then `large` against `whole`: the further image's bytes are the only difference.
    for (const [smaller, larger] of [['cut', 'whole'], ['whole', 'large']] as const) {
      const extra = input(larger) - input(smaller);
      expect(of(larger, 'arrayBuffers') - of(smaller, 'arrayBuffers'), `${larger} against ${smaller}: Uint8Array memory beyond the input difference`).toBeGreaterThanOrEqual(extra - ARRAY_BUFFER_TOLERANCE);
      expect(of(larger, 'arrayBuffers') - of(smaller, 'arrayBuffers'), `${larger} against ${smaller}: Uint8Array memory beyond the input difference`).toBeLessThanOrEqual(extra + ARRAY_BUFFER_TOLERANCE);
      expect(of(larger, 'heapUsed') - of(smaller, 'heapUsed'), `${larger} against ${smaller}: JavaScript heap`).toBeLessThanOrEqual(HEAP_BOUND);
    }
  });
});
