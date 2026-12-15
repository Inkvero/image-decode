// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Run in a fresh process by png-memory.test.ts: `node --expose-gc child-memory.mjs <file>`. Decodes one PNG file and
// prints, as one line of JSON, the growth of memory from just before the call (the input already in memory) to its
// end: the peak of `arrayBuffers` (sampled every millisecond), the growth of `maxRSS`, and `arrayBuffers` after a
// forced collection with the result still referenced.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const [, , file, warmup] = process.argv;
const { decodePngLuma } = await import(join(import.meta.dirname, '..', '..', 'src', 'index.ts'));
const bytes = new Uint8Array(readFileSync(file));
const u32 = (at) => ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
const width = u32(16);
const height = u32(20);
const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[bytes[25]];
// Warm up the module and zlib on a tiny file, so their one-time costs are not counted.
await decodePngLuma(new Uint8Array(readFileSync(warmup)));
globalThis.gc();
const base = process.memoryUsage();
const baseMaxRss = process.resourceUsage().maxRSS * 1024;
let peakBuffers = 0;
const sample = () => {
  peakBuffers = Math.max(peakBuffers, process.memoryUsage().arrayBuffers - base.arrayBuffers);
};
const timer = setInterval(sample, 1);
const started = performance.now();
const image = await decodePngLuma(bytes);
const ms = performance.now() - started;
clearInterval(timer);
sample();
const peakRss = process.resourceUsage().maxRSS * 1024 - baseMaxRss;
globalThis.gc();
globalThis.gc();
const held = process.memoryUsage().arrayBuffers - base.arrayBuffers;
console.log(JSON.stringify({ width, height, channels, input: bytes.length, result: image.data.length, ms, peakBuffers, peakRss, held }));
