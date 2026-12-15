// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Run by test/further-images-time.test.ts in a child process (`node --expose-gc memory-child.ts whole|cut`): decodes
// a 16-megapixel image, alone or followed by a further image of 1.8 MB, and prints how much the resident memory of
// the process grew (at most, over the call) as a JSON line.

import { decodeJpegLuma } from '../../src/index.ts';
import { furtherSized, mpfIndex, withFurther } from './further.ts';
import { GREY, jpeg } from './jpeg.ts';

declare const gc: () => void;

// 4000 x 4000 grey: 250,000 blocks, each a DC difference of 0 (4 zero bits) and EOB (8 zero bits).
const first = jpeg({ width: 4000, height: 4000, components: GREY, data: new Uint8Array(375_000), before: [mpfIndex([{ size: 1, offset: 0 }])] });
const bytes = process.argv[2] === 'whole' ? withFurther(first, [furtherSized(1_800_000)]) : first;

gc();
const start = process.memoryUsage.rss();
let peak = 0;
const timer = setInterval(() => {
  peak = Math.max(peak, process.memoryUsage.rss() - start);
}, 1);
const image = await decodeJpegLuma(bytes);
clearInterval(timer);
peak = Math.max(peak, process.memoryUsage.rss() - start);
console.log(JSON.stringify({ growth: peak, pixels: image.data.length, input: bytes.length }));
