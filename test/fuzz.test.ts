// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Seeded mutations of valid files. Every mutated file must end in a frame description or an `ImageDecodeError`
// (never INTERNAL), the parser must never read outside the input, and its work must stay within the size of the
// input. FUZZ_SEED and FUZZ_CASES change the run: `FUZZ_SEED=7 FUZZ_CASES=50000 npx vitest run test/fuzz.test.ts`.

import { ImageDecodeError } from '../src/errors.ts';
import { decodeJpegLuma } from '../src/index.ts';
import { DEFAULT_LIMITS, MAX_SEGMENTS, MAX_TRAILING_BYTES, SCAN_CHUNK } from '../src/limits.ts';
import { parseJpeg } from '../src/parse.ts';
import { runSync, Work } from '../src/work.ts';
import { decodeLuma } from '../src/decode.ts';
import { decodableJpeg } from './support/encode.ts';
import { adobe, app, concat, GREY, YCC_420, YCC_422, YCC_444 } from './support/jpeg.ts';
import { guarded, OutOfBounds } from './support/parse.ts';

const SEED = Number(process.env.FUZZ_SEED ?? 1);
const CASES = Number(process.env.FUZZ_CASES ?? 5_000);

/** mulberry32: a small seeded generator, so a failing case can be made again. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const SEEDS: Uint8Array[] = [
  decodableJpeg({ width: 17, height: 9, components: GREY, seed: 1 }),
  decodableJpeg({ width: 64, height: 48, components: YCC_420, restartInterval: 3, seed: 2 }),
  decodableJpeg({ width: 40, height: 24, components: YCC_422, restartInterval: 1, seed: 3 }),
  decodableJpeg({ width: 33, height: 17, components: YCC_444, before: [app(1, 30), app('COM', 5)], trailing: [0x51, 0x40], seed: 4 }),
  decodableJpeg({ width: 24, height: 24, components: [{ id: 1, h: 2, v: 2, tq: 0 }], before: [adobe(0)], seed: 5 }),
];

const MARKERISH = [0x00, 0x01, 0xff, 0xd0, 0xd7, 0xd8, 0xd9, 0xda, 0xdb, 0xdc, 0xdd, 0xc0, 0xc1, 0xc2, 0xc4, 0xcc, 0xe0, 0xee, 0xfe];
const LENGTHS = [0, 1, 2, 3, 4, 0x7f, 0x80, 0xff, 0x100, 0xfffe, 0xffff];

/** The offsets of the marker segments with a length field (the `FF` of each), before the scan data. */
function segmentStarts(bytes: Uint8Array): number[] {
  const starts: number[] = [];
  for (let i = 2; i + 3 < bytes.length && bytes[i] === 0xff; ) {
    starts.push(i);
    if (bytes[i + 1] === 0xda) break;
    i += 4 + ((bytes[i + 2]! << 8) | bytes[i + 3]!) - 2;
  }
  return starts;
}

/** One to three mutations of a seed file. */
function mutate(source: Uint8Array, next: () => number): Uint8Array {
  let bytes = source;
  const pick = (n: number): number => Math.floor(next() * n);
  for (let round = 1 + pick(3); round > 0; round -= 1) {
    const at = pick(bytes.length);
    const starts = segmentStarts(bytes);
    const segmentAt = starts.length > 0 ? starts[pick(starts.length)]! : 2;
    switch (pick(10)) {
      case 0: // a random byte
        bytes = bytes.slice();
        bytes[at] = pick(256);
        break;
      case 1: // a byte that matters to markers
        bytes = bytes.slice();
        bytes[at] = MARKERISH[pick(MARKERISH.length)]!;
        break;
      case 2: // cut off
        bytes = bytes.slice(0, at);
        break;
      case 3: // inserted bytes
        bytes = concat(bytes.subarray(0, at), Array.from({ length: 1 + pick(8) }, () => (next() < 0.3 ? 0xff : pick(256))), bytes.subarray(at));
        break;
      case 4: // a range removed
        bytes = concat(bytes.subarray(0, at), bytes.subarray(Math.min(bytes.length, at + 1 + pick(40))));
        break;
      case 5: {
        // a segment length set to an extreme
        bytes = bytes.slice();
        const length = next() < 0.5 ? LENGTHS[pick(LENGTHS.length)]! : pick(0x10000);
        if (segmentAt + 3 < bytes.length) {
          bytes[segmentAt + 2] = length >> 8;
          bytes[segmentAt + 3] = length & 0xff;
        }
        break;
      }
      case 6: {
        // a segment repeated
        const length = segmentAt + 3 < bytes.length ? 2 + ((bytes[segmentAt + 2]! << 8) | bytes[segmentAt + 3]!) : 0;
        bytes = concat(bytes.subarray(0, segmentAt), bytes.subarray(segmentAt, segmentAt + length), bytes.subarray(segmentAt));
        break;
      }
      case 7: // trailing data
        bytes = concat(bytes, Array.from({ length: 1 + pick(6) }, () => pick(256)));
        break;
      case 8: {
        // a byte of a segment body (tables, frame and scan headers) set to an edge value
        const start = starts.length > 0 ? segmentAt + 4 : 2;
        const where = start + pick(Math.max(1, Math.min(70, bytes.length - start)));
        if (where < bytes.length) {
          bytes = bytes.slice();
          bytes[where] = [0, 1, 2, 3, 4, 8, 12, 15, 16, 17, 0x11, 0x22, 0x33, 63, 64, 0x7f, 0x80, 0xff][pick(18)]!;
        }
        break;
      }
      default: {
        // a restart marker or EOI moved, swapped or removed in the scan data
        bytes = bytes.slice();
        for (let i = bytes.length - 1; i > 0; i -= 1) {
          if (bytes[i - 1] === 0xff && bytes[i]! >= 0xd0 && bytes[i]! <= 0xd9 && next() < 0.3) {
            bytes[i] = 0xd0 + pick(10);
            break;
          }
        }
      }
    }
  }
  return bytes;
}

describe(`${CASES} seeded mutations of valid files (seed ${SEED})`, () => {
  it('end in a description or a typed refusal, read only inside the input, and do work within its size', () => {
    const next = random(SEED);
    const outcomes = new Map<string, number>();
    const started = performance.now();
    for (let n = 0; n < CASES; n += 1) {
      const bytes = mutate(SEEDS[n % SEEDS.length]!, next);
      const work = new Work(DEFAULT_LIMITS, undefined);
      let outcome: string;
      try {
        const frame = runSync(parseJpeg(guarded(bytes), work));
        expect(frame.width * frame.height).toBeLessThanOrEqual(DEFAULT_LIMITS.maxPixels);
        expect([1, 3]).toContain(frame.components.length);
        expect(frame.entropyStart).toBeLessThan(frame.entropyEnd);
        expect(frame.entropyEnd).toBeLessThanOrEqual(bytes.length - 2);
        // The decoder reads only the scan data.
        const window = new Proxy(bytes, {
          get(target, key) {
            if (key === 'length') return target.length;
            const index = Number(key);
            if (typeof key !== 'string' || !Number.isInteger(index) || index < frame.entropyStart || index >= frame.entropyEnd) throw new OutOfBounds(`decoder read of ${String(key)}`);
            return target[index];
          },
        });
        outcome = 'parsed';
        const blocksBefore = work.blocks;
        const luma = runSync(decodeLuma(window, frame, work));
        expect(luma.length).toBe(frame.width * frame.height);
        const perMcu = frame.interleaved ? frame.components.reduce((n, c) => n + c.h * c.v, 0) : 1;
        expect(work.blocks - blocksBefore).toBe(frame.mcuCount * perMcu);
        outcome = 'decoded';
      } catch (error) {
        if (error instanceof OutOfBounds) throw new Error(`case ${n}: ${error.message}`);
        if (!(error instanceof ImageDecodeError)) throw new Error(`case ${n}: ${String(error)}`);
        expect(error.code, `case ${n}`).not.toBe('INTERNAL');
        for (const value of Object.values(error.details)) expect(['string', 'number']).toContain(typeof value);
        outcome = `${error.code} ${error.details.reason ?? error.details.limit ?? ''}`;
      }
      expect(work.steps, `case ${n}`).toBeLessThanOrEqual(bytes.length);
      expect(work.checkpoints, `case ${n}`).toBeLessThanOrEqual(MAX_SEGMENTS + 2 + 2 * Math.ceil(bytes.length / SCAN_CHUNK));
      outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
    }
    // The mutations reach both outcomes and many different refusals.
    expect(outcomes.get('decoded') ?? 0).toBeGreaterThan(CASES / 50);
    expect(outcomes.size).toBeGreaterThan(20);
    // A bounded run: small files, linear work.
    expect(performance.now() - started).toBeLessThan(30_000);
  });

  it('accept 0 to 16 bytes of any value after EOI, and refuse 17 or more as trailing-data', () => {
    const next = random(SEED + 2);
    for (let n = 0; n < Math.min(CASES, 2_000); n += 1) {
      const count = Math.floor(next() * 40);
      const bytes = concat(SEEDS[n % SEEDS.length]!.subarray(0, n % SEEDS.length === 3 ? -2 : undefined), Array.from({ length: count }, () => Math.floor(next() * 256)));
      // The fourth seed already ends in 2 bytes after EOI; they are taken off above, so `count` is all there is.
      if (count <= MAX_TRAILING_BYTES) expect(runSync(parseJpeg(guarded(bytes), new Work(DEFAULT_LIMITS, undefined))).width, `case ${n}`).toBeGreaterThan(0);
      else {
        let reason: unknown;
        try {
          runSync(parseJpeg(guarded(bytes), new Work(DEFAULT_LIMITS, undefined)));
        } catch (error) {
          reason = (error as ImageDecodeError).details.reason;
        }
        expect(reason, `case ${n}`).toBe('trailing-data');
      }
    }
  });

  it('end through the public function in luma or an ImageDecodeError, never INTERNAL', async () => {
    const next = random(SEED + 1);
    for (let n = 0; n < Math.min(CASES, 1_000); n += 1) {
      const bytes = mutate(SEEDS[n % SEEDS.length]!, next);
      try {
        const image = await decodeJpegLuma(bytes);
        expect(image.data.length).toBe(image.width * image.height);
      } catch (error) {
        expect(error, `case ${n}`).toBeInstanceOf(ImageDecodeError);
        const e = error as ImageDecodeError;
        expect(e.code, `case ${n}`).not.toBe('INTERNAL');
      }
    }
  });
});
