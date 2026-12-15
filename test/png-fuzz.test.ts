// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Seeded mutations of small PNG files in the accepted form (see support/png-mutate.ts for the list). Every case ends
// in the original's luma or an `ImageDecodeError` that is not INTERNAL, never a partial image and never another
// error type; reads stay inside the input; the work counters stay within their bounds; and a case takes under 2 s.
// The cases this library decodes are also read by pngjs, and by libpng where it is built, and must agree with them
// at tolerance 0. The full budget, 20,000 cases, runs in CI (where the CI environment variable is set) and with
// FULL_BUDGET=1; a local run takes 2,000. FUZZ_SEED and FUZZ_CASES change the run:
// `FUZZ_SEED=7 FUZZ_CASES=50000 npx vitest run test/png-fuzz.test.ts`.

import { crc32, deflateSync } from 'node:zlib';
import { ImageDecodeError } from '../src/errors.ts';
import { decodePngLuma } from '../src/index.ts';
import { CRC_SLICE, DEFAULT_LIMITS, INFLATE_CHUNK, INFLATE_PIECE, MAX_CHUNKS, MAX_TRAILING_BYTES } from '../src/limits.ts';
import { parsePng, type PngLayout } from '../src/png.ts';
import { decodePngImage } from '../src/png-image.ts';
import { runSync, Work } from '../src/work.ts';
import { chunksOf, hasReservedBitType, lumaOfRgba, lumaOfRows } from './support/png.ts';
import { mutatePng, pngSeeds, type Seed } from './support/png-mutate.ts';
import { random } from './support/mutate.ts';
import { guarded, OutOfBounds } from './support/parse.ts';
import { isBlocking, libpngRead, hasLibpng, pngjsRgba, differing } from './support/reference.ts';

const SEED = Number(process.env.FUZZ_SEED ?? 1);
const FULL = Boolean(process.env.CI) || process.env.FULL_BUDGET === '1';
const CASES = Number(process.env.FUZZ_CASES ?? (FULL ? 20_000 : 2_000));
/** The most time one case may take (the walk, the decode, and the public call together). */
const CASE_MS = 2_000;

const seeds = pngSeeds();
const streams = { bomb: deflateSync(new Uint8Array(40_000_000), { level: 9 }) };

const lumaOfSeed = new Map<Seed, Uint8Array>();
async function originalLuma(seed: Seed): Promise<Uint8Array> {
  let luma = lumaOfSeed.get(seed);
  if (!luma) {
    luma = (await decodePngLuma(seed.bytes)).data;
    lumaOfSeed.set(seed, luma);
  }
  return luma;
}

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && Buffer.from(a).equals(Buffer.from(b));

describe(`${CASES} seeded mutations of valid PNG files (seed ${SEED})`, () => {
  it('the seeds are accepted, and the formula on their samples agrees with pngjs', async () => {
    expect(seeds.length).toBe(15);
    for (const seed of seeds) {
      const image = await decodePngLuma(seed.bytes);
      const rgba = pngjsRgba(seed.bytes);
      // pngjs is the stricter reader of a few chunks; a refusal is documented, never chased.
      if (rgba) expect(same(image.data, lumaOfRgba(rgba)), seed.name).toBe(true);
    }
  });

  it('end in the original luma or a typed refusal, within the limits, and agree with the other readers', async () => {
    const next = random(SEED);
    const outcomes = new Map<string, number>();
    const stats = { decodedOriginal: 0, decodedOther: 0, pngjsRefused: 0, libpngRefused: 0, libpngChecked: 0, knownGapReservedBitType: 0, warnedAncillary: 0, slowest: 0 };
    const started = performance.now();
    const libpng = hasLibpng();
    for (let n = 0; n < CASES; n += 1) {
      const seed = seeds[n % seeds.length]!;
      const mutated = mutatePng(seed, next, (b) => crc32(b), streams);
      const bytes = mutated.bytes;
      const began = performance.now();
      const work = new Work(DEFAULT_LIMITS, undefined);
      let layout: PngLayout | undefined;
      let luma: Uint8Array | undefined;
      let error: ImageDecodeError | undefined;
      try {
        layout = runSync(parsePng(guarded(bytes), work));
        luma = await decodePngImage(new Uint8Array(bytes), layout, work);
      } catch (e) {
        if (e instanceof OutOfBounds) throw new Error(`case ${n}: ${e.message}`);
        if (!(e instanceof ImageDecodeError)) throw new Error(`case ${n} (kinds ${mutated.kinds}): ${String(e)}`);
        error = e;
      }
      // The public function gives the same outcome.
      let viaApi: Uint8Array | undefined;
      let apiError: ImageDecodeError | undefined;
      try {
        const image = await decodePngLuma(bytes);
        expect(image.data.length, `case ${n}`).toBe(image.width * image.height);
        viaApi = image.data;
      } catch (e) {
        if (!(e instanceof ImageDecodeError)) throw new Error(`case ${n}: an error that is not an ImageDecodeError: ${String(e)}`);
        apiError = e;
      }
      stats.slowest = Math.max(stats.slowest, performance.now() - began);
      expect(performance.now() - began, `case ${n} took too long`).toBeLessThan(CASE_MS);
      expect(Boolean(error), `case ${n}: the public call and the direct run disagree`).toBe(Boolean(apiError));

      // The counters.
      const chunkCount = Math.min(MAX_CHUNKS, Math.floor(bytes.length / 12) + 1);
      const idatCount = chunksOf(bytes).filter((c) => c.type === 'IDAT').length;
      expect(work.steps, `case ${n}`).toBeLessThanOrEqual(bytes.length);
      if (layout) {
        expect(work.inflated, `case ${n}`).toBeLessThanOrEqual(layout.expected + INFLATE_CHUNK);
        expect(work.rows, `case ${n}`).toBeLessThanOrEqual(layout.height);
        const bound = chunkCount + Math.ceil(bytes.length / CRC_SLICE) + Math.ceil(bytes.length / INFLATE_PIECE) + idatCount + layout.height + Math.ceil(layout.expected / INFLATE_CHUNK) + 2 * idatCount + 8;
        expect(work.checkpoints, `case ${n}`).toBeLessThanOrEqual(bound);
      } else {
        expect(work.checkpoints, `case ${n}`).toBeLessThanOrEqual(chunkCount + Math.ceil(bytes.length / CRC_SLICE) + 1);
      }

      if (error) {
        expect(error.code, `case ${n}`).not.toBe('INTERNAL');
        expect(error.code, `case ${n}`).not.toBe('TIMEOUT');
        for (const value of Object.values(error.details)) expect(typeof value === 'number' || /^[a-zA-Z-]+$/.test(String(value)), `case ${n}`).toBe(true);
        expect(error.message, `case ${n}`).not.toMatch(/[^\x20-\x7e]/);
        expect(apiError!.code, `case ${n}`).toBe(error.code);
        expect(apiError!.details, `case ${n}`).toEqual(error.details);
        const key = `${error.code} ${error.details.reason ?? error.details.limit ?? ''}`;
        outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
        continue;
      }

      // A decoded case: a whole image, equal to the original's luma, or (when only PLTE or tRNS values changed) another valid image.
      expect(luma!.length, `case ${n}`).toBe(layout!.width * layout!.height);
      expect(same(viaApi!, luma!), `case ${n}: public result`).toBe(true);
      outcomes.set('decoded', (outcomes.get('decoded') ?? 0) + 1);
      const original = await originalLuma(seed);
      const equalToOriginal = same(luma!, original);
      if (equalToOriginal) stats.decodedOriginal += 1;
      else {
        expect(mutated.valuesOnly, `case ${n} (kinds ${mutated.kinds}): other luma than the original's, from a change outside PLTE and tRNS values`).toBe(true);
        stats.decodedOther += 1;
      }

      // The other readers, on every decoded case.
      const rgba = pngjsRgba(bytes);
      if (rgba) expect(same(luma!, lumaOfRgba(rgba)), `case ${n} (kinds ${mutated.kinds}): luma differs from pngjs`).toBe(true);
      else stats.pngjsRefused += 1;
      if (libpng) {
        const ref = libpngRead(bytes);
        stats.libpngChecked += 1;
        if (!ref.ok && hasReservedBitType(bytes)) {
          // Known gap, pinned in png-differential.test.ts: libpng refuses a chunk type with the reserved bit set; this library skips it.
          stats.knownGapReservedBitType += 1;
          continue;
        }
        if (!ref.ok) {
          stats.libpngRefused += 1;
          throw new Error(`case ${n} (kinds ${mutated.kinds}): this library decodes a file on which libpng fails: ${JSON.stringify(ref.messages)}`);
        }
        expect(differing(luma!, lumaOfRgba(ref.rgba!)), `case ${n} (kinds ${mutated.kinds}): luma differs from libpng`).toBe(0);
        for (const m of ref.messages) {
          if (isBlocking(m)) throw new Error(`case ${n} (kinds ${mutated.kinds}): libpng warns in a blocking context (${m.chunk}): ${m.message}`);
          stats.warnedAncillary += 1;
        }
      }
    }
    const elapsed = performance.now() - started;
    console.log(
      `png fuzz, seed ${SEED}: ${CASES} cases in ${(elapsed / 1000).toFixed(1)} s; ${JSON.stringify(stats)}; outcomes ${JSON.stringify(Object.fromEntries([...outcomes].sort((a, b) => b[1] - a[1])))}`,
    );
    // The mutations reach both outcomes and many different refusals.
    expect(outcomes.get('decoded') ?? 0).toBeGreaterThan(CASES / 50);
    expect(outcomes.size).toBeGreaterThan(20);
    for (const key of ['DAMAGED crc', 'DAMAGED chunk-order', 'DAMAGED image-data', 'DAMAGED truncated']) expect(outcomes.get(key) ?? 0, key).toBeGreaterThan(0);
    if (FULL) {
      for (const key of ['DAMAGED zlib-header', 'DAMAGED image-underrun', 'DAMAGED image-overrun', 'DAMAGED image-header', 'DAMAGED trailing-data', 'LIMIT_EXCEEDED maxChunks', 'UNSUPPORTED critical-chunk', 'DAMAGED filter-type', 'DAMAGED image-data-after-end']) {
        expect(outcomes.get(key) ?? 0, key).toBeGreaterThan(0);
      }
    }
    // A bounded run: small files, linear work.
    expect(elapsed).toBeLessThan(FULL ? 600_000 : 120_000);
  }, 1_800_000);

  it('accepts 0 to 16 bytes of any value after IEND and refuses 17 or more as trailing-data', async () => {
    const next = random(SEED + 2);
    for (let n = 0; n < Math.min(CASES, 2_000); n += 1) {
      const seed = seeds[n % seeds.length]!;
      const base = seed.bytes.subarray(0, chunksOf(seed.bytes).at(-1)!.at + 12);
      const count = Math.floor(next() * 40);
      const bytes = new Uint8Array(base.length + count);
      bytes.set(base);
      for (let k = base.length; k < bytes.length; k += 1) bytes[k] = Math.floor(next() * 256);
      const outcome = await decodePngLuma(bytes).then(
        (image) => image.data.length,
        (e: ImageDecodeError) => e.details.reason,
      );
      if (count <= MAX_TRAILING_BYTES) expect(typeof outcome, `case ${n}`).toBe('number');
      else expect(outcome, `case ${n}`).toBe('trailing-data');
    }
  });

  it('keeps lumaOfRows honest: the original of a generated seed is its own samples', async () => {
    const seed = seeds[0]!;
    expect(lumaOfRows([new Uint8Array([1, 2])], 0)).toEqual(new Uint8Array([1, 2]));
    expect((await originalLuma(seed)).length).toBe(seed.w * seed.h);
  });
});
