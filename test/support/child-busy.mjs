// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Run in its own process by png-busy.test.ts, with UV_THREADPOOL_SIZE=1: a blocking job holds the one thread of the
// pool while a decode waits on zlib. Prints one line of JSON: how each call ended and how long it took, and whether
// any uncaught exception or unhandled rejection happened.

import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const [, , file] = process.argv;
const { decodePngLuma } = await import(join(import.meta.dirname, '..', '..', 'src', 'index.ts'));
const stray = [];
process.on('unhandledRejection', (e) => stray.push(`unhandledRejection ${e}`));
process.on('uncaughtException', (e) => stray.push(`uncaughtException ${e}`));
const bytes = new Uint8Array(readFileSync(file));
const busy = () => new Promise((resolve) => crypto.pbkdf2('x', 'y', 6_000_000, 32, 'sha256', resolve));
const out = { timeouts: [], aborts: [], free: null, stray };
for (const timeoutMs of [50, 100]) {
  const job = busy();
  const started = performance.now();
  let code = 'resolved';
  try {
    await decodePngLuma(bytes, { limits: { timeoutMs } });
  } catch (e) {
    code = e.code;
  }
  out.timeouts.push({ timeoutMs, code, ms: performance.now() - started });
  await job;
}
for (const delay of [10, 60]) {
  const job = busy();
  const controller = new AbortController();
  let firedAt = 0;
  setTimeout(() => {
    firedAt = performance.now();
    controller.abort();
  }, delay);
  let code = 'resolved';
  try {
    await decodePngLuma(bytes, { signal: controller.signal });
  } catch (e) {
    code = e.code;
  }
  out.aborts.push({ delay, code, after: performance.now() - firedAt });
  await job;
}
{
  const job = busy();
  const started = performance.now();
  const image = await decodePngLuma(bytes);
  out.free = { width: image.width, height: image.height, length: image.data.length, ms: performance.now() - started };
  await job;
}
await new Promise((resolve) => setTimeout(resolve, 200));
console.log(JSON.stringify(out));
