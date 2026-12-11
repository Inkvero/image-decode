// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The mutation differential: seeded mutations of valid files (written by cjpeg and by hand), each decoded here and by
// libjpeg-turbo's djpeg. For every case, either this library refuses it with a typed error (never INTERNAL), or it
// returns luma that equals djpeg's pixel for pixel and djpeg decoded the file without any warning. The parser and the
// decoder run behind proxies that throw on a read outside the input (and, for the decoder, outside the scan data).
// The full budget, 20,000 cases, runs in CI (where the CI environment variable is set) and with FULL_BUDGET=1; a
// local run without it takes a fixed subset of 2,000. MUTATION_SEED and MUTATION_CASES change the run:
// `MUTATION_SEED=5 MUTATION_CASES=50000 npx vitest run test/mutation.test.ts`.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeLuma } from '../src/decode.ts';
import { ImageDecodeError } from '../src/errors.ts';
import { decodeJpegLuma } from '../src/index.ts';
import { DEFAULT_LIMITS, MAX_SEGMENTS, SCAN_CHUNK } from '../src/limits.ts';
import { parseJpeg } from '../src/parse.ts';
import { runSync, Work } from '../src/work.ts';
import { decodableJpeg } from './support/encode.ts';
import { app, GREY, YCC_420, YCC_444 } from './support/jpeg.ts';
import { mutate, random } from './support/mutate.ts';
import { guarded, OutOfBounds } from './support/parse.ts';
import { hasTool, withTempDir } from './support/tools.ts';

const SEED = Number(process.env.MUTATION_SEED ?? 1);
const FULL = Boolean(process.env.CI) || process.env.FULL_BUDGET === '1';
const CASES = Number(process.env.MUTATION_CASES ?? (FULL ? 20_000 : 2_000));
/** Files handed to one shell that runs djpeg on each of them. */
const BATCH = 500;
/** The most time one case may take here (both runs of this library together). */
const CASE_MS = 2_000;

/** A small PPM or PGM pattern with edges and noise. */
function pattern(width: number, height: number, colour: boolean, seed: number): Uint8Array {
  const next = random(seed);
  const channels = colour ? 3 : 1;
  const header = new TextEncoder().encode(`${colour ? 'P6' : 'P5'}\n${width} ${height}\n255\n`);
  const out = new Uint8Array(header.length + width * height * channels);
  out.set(header);
  let at = header.length;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      for (let c = 0; c < channels; c += 1) out[at++] = (((x >> 2) + (y >> 2)) % 2 === 0 ? 30 : 220) + Math.floor(next() * 30) + c * 3;
    }
  }
  return out;
}

const FORMS: [number, number, boolean, string[]][] = [
  [48, 40, true, ['-quality', '75']],
  [33, 17, true, ['-sample', '2x2', '-restart', '1B', '-quality', '90']],
  [40, 24, true, ['-sample', '2x1', '-optimize', '-restart', '3B']],
  [24, 40, true, ['-sample', '1x2', '-quality', '50', '-baseline']],
  [17, 23, true, ['-sample', '1x1', '-restart', '1']],
  [48, 32, false, ['-quality', '30', '-baseline', '-optimize']],
  [64, 8, false, ['-restart', '2B', '-quality', '100']],
];

function seeds(): Uint8Array[] {
  const files = withTempDir((dir) =>
    FORMS.map(([width, height, colour, args], k) => {
      const input = join(dir, `in${k}.${colour ? 'ppm' : 'pgm'}`);
      const output = join(dir, `out${k}.jpg`);
      writeFileSync(input, pattern(width, height, colour, k + 1));
      execFileSync('cjpeg', [...args, '-outfile', output, input]);
      return new Uint8Array(readFileSync(output));
    }),
  );
  return [
    ...files,
    decodableJpeg({ width: 17, height: 9, components: GREY, seed: 1 }),
    decodableJpeg({ width: 32, height: 32, components: YCC_420, restartInterval: 2, before: [app(1, 20), app('COM', 3)], seed: 2 }),
    decodableJpeg({ width: 24, height: 16, components: YCC_444, trailing: [0x51, 0x40], seed: 3 }),
  ];
}

interface Ours {
  luma: Uint8Array | null;
  error: ImageDecodeError | null;
}

/** Parses and decodes behind the out-of-bounds proxies, checks the work bounds, and returns the result. */
function guardedRun(bytes: Uint8Array, n: number): Ours {
  const work = new Work(DEFAULT_LIMITS, undefined);
  let rows = 0;
  try {
    const frame = runSync(parseJpeg(guarded(bytes), work));
    rows = frame.mcuRows;
    const window = new Proxy(bytes, {
      get(target, key) {
        if (key === 'length') return target.length;
        const index = Number(key);
        if (typeof key !== 'string' || !Number.isInteger(index) || index < frame.entropyStart || index >= frame.entropyEnd) throw new OutOfBounds(`decoder read of ${String(key)}`);
        return target[index];
      },
    });
    return { luma: runSync(decodeLuma(window, frame, work)), error: null };
  } catch (error) {
    if (error instanceof OutOfBounds) throw new Error(`case ${n}: ${error.message}`);
    if (!(error instanceof ImageDecodeError)) throw new Error(`case ${n}: ${String(error)}`);
    return { luma: null, error };
  } finally {
    expect(work.steps, `case ${n}`).toBeLessThanOrEqual(bytes.length);
    expect(work.checkpoints, `case ${n}`).toBeLessThanOrEqual(MAX_SEGMENTS + 2 + 2 * Math.ceil(bytes.length / SCAN_CHUNK) + rows);
  }
}

interface Theirs {
  status: number;
  warned: boolean;
  luma: Uint8Array | null;
}

/** Runs djpeg on every file, through one shell per batch. */
function djpegAll(files: Uint8Array[]): Theirs[] {
  return withTempDir((dir) => {
    const names = files.map((bytes, k) => {
      const name = join(dir, `m${k}.jpg`);
      writeFileSync(name, bytes);
      return name;
    });
    const script = 'for f in "$@"; do djpeg -grayscale -pnm -outfile "$f.pgm" "$f" 2>"$f.err"; echo $? >"$f.rc"; done';
    execFileSync('sh', ['-c', script, 'sh', ...names]);
    return names.map((name) => {
      const status = Number(readFileSync(`${name}.rc`, 'utf8').trim());
      const warned = readFileSync(`${name}.err`).length > 0;
      let luma: Uint8Array | null = null;
      if (status === 0) {
        const pgm = readFileSync(`${name}.pgm`);
        const header = /^P5\s+(\d+)\s+(\d+)\s+255\s/.exec(pgm.subarray(0, 40).toString('latin1'));
        if (header) luma = new Uint8Array(pgm.subarray(header[0].length));
      }
      return { status, warned, luma };
    });
  });
}

const available = hasTool('cjpeg') && hasTool('djpeg');

describe.skipIf(!available)(`${CASES} seeded mutations, decoded here and by djpeg (seed ${SEED})`, () => {
  it('end in a typed refusal, or in luma equal to djpeg on a file djpeg decodes without a warning', async () => {
    const sources = seeds();
    const next = random(SEED);
    const counts = { decodedExact: 0, refusedDjpegClean: 0, refusedDjpegWarnedOrFailed: 0, failures: 0 };
    const failures: string[] = [];
    const reasons = new Map<string, number>();
    let slowest = 0;
    for (let first = 0; first < CASES; first += BATCH) {
      const files: Uint8Array[] = [];
      for (let n = first; n < Math.min(CASES, first + BATCH); n += 1) files.push(mutate(sources[n % sources.length]!, next));
      const theirs = djpegAll(files);
      for (let k = 0; k < files.length; k += 1) {
        const n = first + k;
        const bytes = files[k]!;
        const started = performance.now();
        const ours = guardedRun(bytes, n);
        let viaApi: Ours;
        try {
          viaApi = { luma: (await decodeJpegLuma(bytes)).data, error: null };
        } catch (error) {
          if (!(error instanceof ImageDecodeError)) throw new Error(`case ${n}: ${String(error)}`);
          viaApi = { luma: null, error };
        }
        slowest = Math.max(slowest, performance.now() - started);
        // The public function and the guarded run agree.
        expect(viaApi.error?.code, `case ${n}`).toBe(ours.error?.code);
        expect(viaApi.error?.details.reason, `case ${n}`).toBe(ours.error?.details.reason);
        const t = theirs[k]!;
        if (ours.error) {
          expect(ours.error.code, `case ${n}`).not.toBe('INTERNAL');
          const key = `${ours.error.code} ${ours.error.details.reason ?? ours.error.details.limit ?? ''}`;
          reasons.set(key, (reasons.get(key) ?? 0) + 1);
          if (t.status === 0 && !t.warned) counts.refusedDjpegClean += 1;
          else counts.refusedDjpegWarnedOrFailed += 1;
          continue;
        }
        expect(viaApi.luma, `case ${n}`).toEqual(ours.luma);
        const exact = t.status === 0 && !t.warned && t.luma !== null && t.luma.length === ours.luma!.length && t.luma.every((v, i) => v === ours.luma![i]);
        if (exact) counts.decodedExact += 1;
        else {
          counts.failures += 1;
          failures.push(`case ${n}: djpeg status ${t.status}, warned ${t.warned}`);
        }
      }
    }
    console.log(`mutation differential, seed ${SEED}: ${JSON.stringify(counts)}; slowest case ${slowest.toFixed(0)} ms; refusals ${JSON.stringify(Object.fromEntries([...reasons].sort((a, b) => b[1] - a[1])))}`);
    expect(failures).toEqual([]);
    expect(counts.failures).toBe(0);
    expect(slowest).toBeLessThan(CASE_MS);
    // The run reaches both outcomes in good numbers.
    expect(counts.decodedExact).toBeGreaterThan(CASES / 20);
    expect(counts.refusedDjpegWarnedOrFailed).toBeGreaterThan(CASES / 20);
  }, 1_800_000);
});
