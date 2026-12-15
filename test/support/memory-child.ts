// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Run by test/further-images-time.test.ts in a child process (`node --expose-gc memory-child.ts cut|whole|large`):
// decodes a 16-megapixel image, alone (`cut`) or followed by a further image of 1.8 MB (`whole`) or of 12 MB
// (`large`), and prints as a JSON line how far four memory counters of the process rose above their value just
// before the call, at their peak over the call (sampled every millisecond):
//   arrayBuffers  every Uint8Array the call allocates: its private copy of the input and the pixels it returns;
//   heapUsed      the JavaScript objects of the call;
//   external      the memory of those buffers and of other native objects, as the engine counts it;
//   rss           the resident memory of the whole process, which moves with the operating system and is only printed.

import { decodeJpegLuma } from '../../src/index.ts';
import { furtherSized, mpfIndex, withFurther } from './further.ts';
import { GREY, jpeg } from './jpeg.ts';

declare const gc: () => void;

// 4000 x 4000 grey: 250,000 blocks, each a DC difference of 0 (4 zero bits) and EOB (8 zero bits).
const first = jpeg({ width: 4000, height: 4000, components: GREY, data: new Uint8Array(375_000), before: [mpfIndex([{ size: 1, offset: 0 }])] });
const mode = process.argv[2];
const bytes = mode === 'whole' ? withFurther(first, [furtherSized(1_800_000)]) : mode === 'large' ? withFurther(first, [furtherSized(12_000_000)]) : first;

// The memory of a buffer the program no longer holds is given back some time after a collection, not during it: settle
// first, so that what was built above (and is garbage now) is not given back during the call and taken for a saving.
gc();
await new Promise((resolve) => setImmediate(resolve));
gc();
await new Promise((resolve) => setTimeout(resolve, 20));
gc();

const before = process.memoryUsage();
const peak = { rss: 0, arrayBuffers: 0, heapUsed: 0, external: 0 };
const sample = (): void => {
  const now = process.memoryUsage();
  for (const key of Object.keys(peak) as (keyof typeof peak)[]) peak[key] = Math.max(peak[key], now[key] - before[key]);
};
const timer = setInterval(sample, 1);
const image = await decodeJpegLuma(bytes);
clearInterval(timer);
sample();
console.log(JSON.stringify({ ...peak, pixels: image.data.length, input: bytes.length }));
