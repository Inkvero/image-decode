// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The time limit and the abort signal on the PNG shapes with the most work per byte: 20 MB of ancillary chunks (the
// CRC loop), 4,096 chunks, the largest inflate (34.8 MP RGBA), Paeth on every row of 40 MP RGBA, an image 1 pixel wide
// and 20,000 rows high, and the zlib bomb behind the largest header. Also the worst cases of the documentation: the
// 34.8 MP and 40 MP pages must decode within 5 s of processor time. These tests measure time, so they run alone,
// after the others.

import { decodePngLuma, type ImageDecodeError } from '../src/index.ts';
import { DEFAULT_LIMITS, INFLATE_CHUNK, MAX_CHUNKS } from '../src/limits.ts';
import { parsePng } from '../src/png.ts';
import { decodePngImage } from '../src/png-image.ts';
import { runSync, Work } from '../src/work.ts';
import { ancillaryHeavy, bigPage, readBytes, zeros } from './support/big.ts';
import { chunk, png } from './support/png.ts';
import { expectCode } from './support/tools.ts';

interface Shape {
  name: string;
  bytes: () => Uint8Array;
  /** What a call with no limit hit ends in: the dimensions, or a refusal. */
  full: 'decoded' | 'image-overrun';
  /** A shape that decodes in a few milliseconds: no limit can be hit while it runs, so it is checked another way. */
  fast: boolean;
}

const page = async (width: number, height: number, type: 0 | 2 | 6, filter: 'mixed' | 4, label: string): Promise<Uint8Array> => readBytes(await bigPage({ width, height, type, filter, label }));

const shapes: Shape[] = [];
const loaded = new Map<string, Uint8Array>();
const add = (name: string, make: () => Uint8Array | Promise<Uint8Array>, full: Shape['full'] = 'decoded', fast = false): void => {
  shapes.push({ name, bytes: () => loaded.get(name)!, full, fast });
  loaders.push(async () => void loaded.set(name, await make()));
};
const loaders: (() => Promise<void>)[] = [];

add('20 MB of ancillary chunks (the CRC loop)', () => ancillaryHeavy(19, 1_040_000));
add('4,096 chunks', () => png({ w: 4, h: 3, type: 0, before: Array.from({ length: MAX_CHUNKS - 3 }, () => chunk('tEXt', [97, 0, 98])) }), 'decoded', true);
add('the largest inflate (34.8 MP RGBA)', () => page(4_960, 7_016, 6, 'mixed', 'mixed'));
add('Paeth on every row of 40 MP RGBA', () => page(20_000, 2_000, 6, 4, 'paeth'));
add('1 pixel wide, 20,000 rows', () => png({ w: 1, h: 20_000, type: 6, filterOf: (y) => y % 5, idatSize: 8_192 }), 'decoded', true);
add('the hard-stop bomb (512 MiB of zeros behind a 160 MB image)', () => png({ w: 2_000, h: 20_000, type: 6, z: zeros(512 * 1024 * 1024), idatSize: 65_536 }), 'image-overrun');

beforeAll(async () => {
  for (const load of loaders) await load();
}, 600_000);

describe('the shapes fit the default limits', () => {
  it('are at most 20 MB', () => {
    for (const s of shapes) expect(s.bytes().length, s.name).toBeLessThanOrEqual(DEFAULT_LIMITS.maxBytes);
  });
});

for (const shape of shapes) {
  describe(`time limit and abort: ${shape.name}`, () => {
    it.skipIf(shape.fast)('ends with TIMEOUT no later than 100 ms after the time limit', async () => {
      for (const timeoutMs of [1, 20]) {
        const started = performance.now();
        const error = await expectCode(decodePngLuma(shape.bytes(), { limits: { timeoutMs } }), 'TIMEOUT').catch((e: unknown) => {
          throw new Error(`timeoutMs ${timeoutMs}: ${String(e)}`);
        });
        expect(error.details).toEqual({ limit: 'timeoutMs', value: timeoutMs });
        expect(performance.now() - started, `timeoutMs ${timeoutMs}`).toBeLessThan(timeoutMs + 100);
      }
    });

    it.skipIf(!shape.fast)('is decoded within 100 ms, and a signal that is already aborted ends it with ABORTED at once', async () => {
      const started = performance.now();
      const image = await decodePngLuma(shape.bytes());
      expect(image.data.length).toBe(image.width * image.height);
      expect(performance.now() - started).toBeLessThan(100);
      const controller = new AbortController();
      controller.abort();
      const aborted = performance.now();
      await expectCode(decodePngLuma(shape.bytes(), { signal: controller.signal }), 'ABORTED');
      expect(performance.now() - aborted).toBeLessThan(50);
      // With a limit of 1 ms the call ends in an image or in TIMEOUT, and in either case within the limit + 100 ms.
      const limited = performance.now();
      await decodePngLuma(shape.bytes(), { limits: { timeoutMs: 1 } }).catch((e: unknown) => expect((e as ImageDecodeError).code).toBe('TIMEOUT'));
      expect(performance.now() - limited).toBeLessThan(101);
    });

    it.skipIf(shape.fast)('ends with ABORTED no later than 50 ms after the signal fires', async () => {
      for (const delay of [0, 10, 30]) {
        const controller = new AbortController();
        let firedAt = 0;
        setTimeout(() => {
          firedAt = performance.now();
          controller.abort();
        }, delay);
        await expectCode(decodePngLuma(shape.bytes(), { signal: controller.signal }), 'ABORTED');
        expect(firedAt).toBeGreaterThan(0);
        expect(performance.now() - firedAt, `delay ${delay}`).toBeLessThan(50);
      }
    });

    it('gives the event loop a turn at least every 50 ms (best of 3 runs, so other work on the machine does not decide it)', async () => {
      const gaps: number[] = [];
      for (let run = 0; run < 3; run += 1) {
        let longest = 0;
        let last = performance.now();
        const timer = setInterval(() => {
          const now = performance.now();
          longest = Math.max(longest, now - last);
          last = now;
        }, 1);
        try {
          await decodePngLuma(shape.bytes()).catch(() => undefined);
        } finally {
          clearInterval(timer);
        }
        gaps.push(longest);
      }
      expect(Math.min(...gaps), `gaps ${gaps.map((g) => g.toFixed(1))}`).toBeLessThan(50);
    });

    it(`ends, with no limit hit, in ${shape.full === 'decoded' ? 'an image' : 'a refusal by size'}`, async () => {
      if (shape.full === 'decoded') {
        const image = await decodePngLuma(shape.bytes());
        expect(image.data.length).toBe(image.width * image.height);
      } else {
        const error = await expectCode(decodePngLuma(shape.bytes()), 'DAMAGED');
        expect(error.details.reason).toBe(shape.full);
      }
    });
  });
}

describe('the bomb is refused by size, with the inflated bytes bounded', () => {
  it('takes at most one output chunk past the expected size from zlib, and does so quickly for a small image', async () => {
    const bomb = png({ w: 1_000, h: 1_000, type: 0, z: zeros(512 * 1024 * 1024), idatSize: 65_536 });
    const work = new Work(DEFAULT_LIMITS, undefined);
    const layout = runSync(parsePng(bomb, work));
    const started = performance.now();
    await expect(decodePngImage(bomb, layout, work)).rejects.toMatchObject({ code: 'DAMAGED', details: { reason: 'image-overrun' } });
    expect(work.inflated).toBeGreaterThan(layout.expected);
    expect(work.inflated).toBeLessThanOrEqual(layout.expected + INFLATE_CHUNK);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('for the largest header the bomb is refused after at most 160,020,000 + 16,384 inflated bytes', async () => {
    const bomb = shapes.find((s) => s.name.includes('bomb'))!.bytes();
    const work = new Work(DEFAULT_LIMITS, undefined);
    const layout = runSync(parsePng(bomb, work));
    expect(layout.expected).toBe(160_020_000);
    await expect(decodePngImage(new Uint8Array(bomb), layout, work)).rejects.toMatchObject({ details: { reason: 'image-overrun' } });
    expect(work.inflated).toBeLessThanOrEqual(layout.expected + INFLATE_CHUNK);
  });
});

describe('worst cases of the documentation: at most 5 s of processor time on a machine of its own', () => {
  const worst: [string, () => Promise<Uint8Array>][] = [
    ['34.8 MP RGBA, mixed filters', () => page(4_960, 7_016, 6, 'mixed', 'mixed')],
    ['34.8 MP RGBA, Paeth', () => page(4_960, 7_016, 6, 4, 'paeth')],
    ['34.8 MP RGB, Paeth', () => page(4_960, 7_016, 2, 4, 'paeth')],
    ['34.8 MP grey, Paeth', () => page(4_960, 7_016, 0, 4, 'paeth')],
    ['40 MP RGBA, Paeth', () => page(20_000, 2_000, 6, 4, 'paeth')],
    ['40 MP grey, Paeth', () => page(20_000, 2_000, 0, 4, 'paeth')],
  ];
  for (const [name, make] of worst) {
    it(name, async () => {
      const bytes = await make();
      expect(bytes.length).toBeLessThanOrEqual(DEFAULT_LIMITS.maxBytes);
      const before = process.cpuUsage();
      const started = performance.now();
      const image = await decodePngLuma(bytes);
      const cpu = process.cpuUsage(before);
      const ms = (cpu.user + cpu.system) / 1000;
      console.log(`${name}: ${(bytes.length / 1e6).toFixed(1)} MB, ${image.width} x ${image.height}, ${(performance.now() - started).toFixed(0)} ms wall, ${ms.toFixed(0)} ms processor time`);
      expect(ms).toBeLessThan(5_000);
    }, 120_000);
  }
});
