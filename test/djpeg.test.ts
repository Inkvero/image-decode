// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The luma of files written by libjpeg-turbo's cjpeg, compared pixel by pixel with what its djpeg decodes
// (`djpeg -grayscale`, the accurate integer method it uses by default). The images are made here: edges, gradients,
// noise and saturated areas, so that the clamping is reached too. The comparison must be exact.
// The full budget, 2,000 files, runs in CI (where the CI environment variable is set) and with FULL_BUDGET=1; a local
// run without it takes a fixed subset of 500. DIFF_SEED and DIFF_CASES change the run:
// `DIFF_SEED=3 DIFF_CASES=5000 npx vitest run test/djpeg.test.ts`.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeJpegLuma } from '../src/index.ts';
import { hasTool, withTempDir } from './support/tools.ts';

const SEED = Number(process.env.DIFF_SEED ?? 1);
const FULL = Boolean(process.env.CI) || process.env.FULL_BUDGET === '1';
const CASES = Number(process.env.DIFF_CASES ?? (FULL ? 2_000 : 500));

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

/** A PGM or PPM image: squares, a gradient, noise, and black and white areas. */
function image(width: number, height: number, colour: boolean, next: () => number): Uint8Array {
  const channels = colour ? 3 : 1;
  const header = new TextEncoder().encode(`${colour ? 'P6' : 'P5'}\n${width} ${height}\n255\n`);
  const out = new Uint8Array(header.length + width * height * channels);
  out.set(header);
  const cell = 2 + Math.floor(next() * 14);
  const noise = Math.floor(next() * 80);
  let at = header.length;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const square = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 0;
      for (let c = 0; c < channels; c += 1) {
        let v = square ? 20 : 235;
        if ((x + y) % 97 < 10) v = x % 2 === 0 ? 0 : 255;
        v += ((x * (c + 1) + y * 2) % 64) - 32 + Math.floor((next() - 0.5) * noise);
        out[at++] = Math.max(0, Math.min(255, v));
      }
    }
  }
  return out;
}

const SIZES: [number, number][] = [
  [1, 1],
  [7, 9],
  [9, 7],
  [8, 8],
  [16, 16],
  [17, 33],
  [33, 17],
  [31, 47],
  [100, 75],
  [640, 480],
  [20_000, 3],
  [5, 1_200],
];
const SAMPLING = ['1x1', '2x1', '1x2', '2x2'];

interface Case {
  width: number;
  height: number;
  args: string[];
  colour: boolean;
  seed: number;
}

function cases(): Case[] {
  const next = random(SEED);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const out: Case[] = [];
  for (let n = 0; n < CASES; n += 1) {
    // The large sizes now and then, the small ones mostly.
    const [width, height] = n % 50 === 0 ? SIZES[9 + ((n / 50) % 3)]! : pick(SIZES.slice(0, 9));
    const colour = next() < 0.7;
    const args = ['-baseline', '-quality', String(5 + Math.floor(next() * 96))];
    if (colour && next() < 0.2) args.push('-grayscale');
    if (colour && !args.includes('-grayscale')) args.push('-sample', pick(SAMPLING));
    const restart = next();
    if (restart < 0.3) args.push('-restart', `${1 + Math.floor(next() * 20)}B`);
    else if (restart < 0.45) args.push('-restart', String(1 + Math.floor(next() * 3)));
    if (next() < 0.5) args.push('-optimize');
    out.push({ width, height, args, colour, seed: Math.floor(next() * 1e9) });
  }
  return out;
}

const available = hasTool('cjpeg') && hasTool('djpeg');

describe.skipIf(!available)(`${CASES} files written by cjpeg, decoded exactly as djpeg decodes them (seed ${SEED})`, () => {
  it('give the same luma, pixel for pixel', async () => {
    const failures: string[] = [];
    const forms = new Set<string>();
    for (const c of cases()) {
      const { jpeg, reference } = withTempDir((dir) => {
        const input = join(dir, c.colour ? 'in.ppm' : 'in.pgm');
        const output = join(dir, 'out.jpg');
        writeFileSync(input, image(c.width, c.height, c.colour, random(c.seed)));
        execFileSync('cjpeg', [...c.args, '-outfile', output, input], { stdio: ['ignore', 'ignore', 'pipe'] });
        const pgm = execFileSync('djpeg', ['-grayscale', '-pnm', output], { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
        return { jpeg: new Uint8Array(readFileSync(output)), reference: pgm };
      });
      const header = /^P5\s+(\d+)\s+(\d+)\s+255\s/.exec(reference.subarray(0, 40).toString('latin1'))!;
      const expected = reference.subarray(header[0].length);
      const decoded = await decodeJpegLuma(jpeg);
      let different = 0;
      for (let i = 0; i < expected.length; i += 1) if (decoded.data[i] !== expected[i]) different += 1;
      if (decoded.width !== c.width || decoded.height !== c.height || decoded.data.length !== expected.length || different > 0) {
        failures.push(`${c.width}x${c.height} ${c.colour ? 'colour' : 'grey'} ${c.args.join(' ')} seed ${c.seed}: ${different} pixels differ`);
      }
      forms.add(`${c.colour} ${c.args.filter((_, k) => k !== 1 && k !== 2).join(' ')}`);
    }
    expect(failures).toEqual([]);
    expect(forms.size).toBeGreaterThan(20);
  }, 600_000);
});
