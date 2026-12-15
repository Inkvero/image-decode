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
import { mutate, random } from './support/mutate.ts';
import { guarded, OutOfBounds } from './support/parse.ts';

const SEED = Number(process.env.FUZZ_SEED ?? 1);
const CASES = Number(process.env.FUZZ_CASES ?? 5_000);

const SEEDS: Uint8Array[] = [
  decodableJpeg({ width: 17, height: 9, components: GREY, seed: 1 }),
  decodableJpeg({ width: 64, height: 48, components: YCC_420, restartInterval: 3, seed: 2 }),
  decodableJpeg({ width: 40, height: 24, components: YCC_422, restartInterval: 1, seed: 3 }),
  decodableJpeg({ width: 33, height: 17, components: YCC_444, before: [app(1, 30), app('COM', 5)], trailing: [0x51, 0x40], seed: 4 }),
  decodableJpeg({ width: 24, height: 24, components: [{ id: 1, h: 2, v: 2, tq: 0 }], before: [adobe(0)], seed: 5 }),
];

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

  it('accept 0 to 16 bytes of any value after EOI, and refuse 17 or more that do not start an image as trailing-data', () => {
    const next = random(SEED + 2);
    for (let n = 0; n < Math.min(CASES, 2_000); n += 1) {
      const count = Math.floor(next() * 40);
      // The first byte is never FF: 17 or more bytes that start with FF D8 can be a further image, which is accepted
      // when it is whole (test/further-images.test.ts holds those cases).
      const bytes = concat(SEEDS[n % SEEDS.length]!.subarray(0, n % SEEDS.length === 3 ? -2 : undefined), Array.from({ length: count }, (_, k) => Math.floor(next() * (k === 0 ? 255 : 256))));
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
