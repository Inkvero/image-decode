// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A fixed corpus of JPEG files, the tool-free part of the JPEG tests' own corpus: the two committed files, the files
// the fuzz and mutation tests start from (written by hand here, never by cjpeg, so that the bytes do not depend on a
// tool's version), 10,000 seeded mutations of them, and 1,000 files of extreme blocks. `digestOf` runs a decoder over
// it and folds every result (the luma bytes, or the code, reason, offset, limit and value of the error) into one
// SHA-256, so that two builds of the decoder can be compared by one string.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acRuns, BitWriter, decodableJpeg, energyOf, twoLineBlock } from './encode.ts';
import { acTable, adobe, app, concat, dcTable, dht, dqt, EOI, GREY, jfif, sof, SOI, sos, YCC_420, YCC_422, YCC_444, jpeg } from './jpeg.ts';
import { mutate, random } from './mutate.ts';

export const MUTATIONS = 10_000;
export const EXTREMES = 1_000;

/** The files of extreme blocks, as the mutation test writes them. */
function extremeFile(next: () => number): Uint8Array {
  const pick = (n: number): number => Math.floor(next() * n);
  const q = 1 + pick(2);
  const blocks: number[][] = [];
  const count = 1 + pick(3);
  for (let k = 0; k < count; k += 1) {
    const norm = 1_800 + next() * 320;
    let block: number[];
    if (next() < 0.7) {
      const a = pick(8);
      const b = (a + 1 + pick(7)) % 8;
      block = twoLineBlock(norm, a, b, pick(8), next() < 0.5);
      if (next() < 0.3) block = block.map((x, i) => (i % 8 === b || Math.floor(i / 8) === b ? -x : x));
    } else {
      const raw = Array.from({ length: 64 }, () => (next() < 0.4 ? (next() - 0.5) * 2 : 0));
      const scale = norm / Math.sqrt(energyOf(raw) || 1);
      block = raw.map((x) => Math.round(x * scale));
    }
    blocks.push(block.map((x) => Math.max(-1_023, Math.min(1_023, Math.round(x / q)))));
  }
  const w = new BitWriter();
  let previous = 0;
  for (const block of blocks) {
    w.block(Math.max(-2_047, Math.min(2_047, block[0]! - previous)), acRuns(block));
    previous += Math.max(-2_047, Math.min(2_047, block[0]! - previous));
  }
  return concat(SOI, jfif(), dqt(0, q), dht(dcTable(0), acTable(0)), sof(8, 8 * blocks.length, GREY), sos([{ id: 1, td: 0, ta: 0 }]), w.bytes(), EOI);
}

/** Every file of the corpus, in order. */
export function jpegCorpus(): Uint8Array[] {
  const fixtures = ['lossless-1.jpg', 'precision-12.jpg'].map((f) => new Uint8Array(readFileSync(join(import.meta.dirname, '..', 'fixtures', 'cjpeg-3', f))));
  const seeds = [
    decodableJpeg({ width: 17, height: 9, components: GREY, seed: 1 }),
    decodableJpeg({ width: 64, height: 48, components: YCC_420, restartInterval: 3, seed: 2 }),
    decodableJpeg({ width: 40, height: 24, components: YCC_422, restartInterval: 1, seed: 3 }),
    decodableJpeg({ width: 33, height: 17, components: YCC_444, before: [app(1, 30), app('COM', 5)], trailing: [0x51, 0x40], seed: 4 }),
    decodableJpeg({ width: 24, height: 24, components: [{ id: 1, h: 2, v: 2, tq: 0 }], before: [adobe(0)], seed: 5 }),
    decodableJpeg({ width: 32, height: 32, components: YCC_420, restartInterval: 2, before: [app(1, 20), app('COM', 3)], seed: 6 }),
    decodableJpeg({ width: 24, height: 16, components: YCC_444, trailing: [0x51, 0x40], seed: 7 }),
    jpeg({ components: GREY }),
    jpeg({ width: 40, height: 40, components: YCC_420 }),
  ];
  const next = random(1);
  const mutations = Array.from({ length: MUTATIONS }, (_, n) => mutate(seeds[n % seeds.length]!, next));
  const extremeNext = random(2);
  const extremes = Array.from({ length: EXTREMES }, () => extremeFile(extremeNext));
  return [...fixtures, ...seeds, ...mutations, ...extremes];
}

/** A decoder of the public form: bytes in, `{ width, height, data }` or a rejection with `code` and `details`. */
export type Decoder = (bytes: Uint8Array) => Promise<{ width: number; height: number; data: Uint8Array }>;

/** The digest of what a decoder returns for every file of the corpus, and the number of files decoded and refused. */
export async function digestOf(decode: Decoder, files: Uint8Array[] = jpegCorpus()): Promise<{ digest: string; decoded: number; refused: number }> {
  const hash = createHash('sha256');
  let decoded = 0;
  let refused = 0;
  for (const bytes of files) {
    try {
      const image = await decode(bytes);
      hash.update(`ok ${image.width}x${image.height} `).update(createHash('sha256').update(image.data).digest());
      decoded += 1;
    } catch (error) {
      const e = error as { code?: string; details?: Record<string, unknown> };
      const d = e.details ?? {};
      hash.update(`err ${e.code} ${d.reason ?? ''} ${d.offset ?? ''} ${d.limit ?? ''} ${d.value ?? ''}`);
      refused += 1;
    }
    hash.update('\n');
  }
  return { digest: hash.digest('hex'), decoded, refused };
}
