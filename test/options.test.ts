// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { decodeJpegLuma, defaultLimits } from '../src/index.ts';
import { HARD_LIMITS } from '../src/limits.ts';
import { readArguments } from '../src/options.ts';
import { expectCode, expectThrows } from './support/tools.ts';

const SOME_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

describe('arguments', () => {
  it('takes a Uint8Array or a Buffer', () => {
    expect(readArguments(SOME_BYTES, undefined).bytes).toEqual(SOME_BYTES);
    expect(readArguments(Buffer.from(SOME_BYTES), undefined).bytes).toEqual(SOME_BYTES);
  });

  it('refuses anything else as the input', async () => {
    for (const value of [undefined, null, 'a string', 42, {}, [0xff, 0xd8], new ArrayBuffer(4), new Uint16Array(4), new Uint8ClampedArray(4)]) {
      const error = await expectCode(decodeJpegLuma(value as unknown as Uint8Array), 'INVALID_ARGUMENT');
      expect(error.details.path).toBe('bytes');
    }
  });

  it('refuses an object that only pretends to be a Uint8Array', () => {
    const fake = Object.create(Uint8Array.prototype) as Uint8Array;
    expect(expectThrows(() => readArguments(fake, undefined), 'INVALID_ARGUMENT').details.path).toBe('bytes');
  });

  it('copies the input, so changing it during the call changes nothing', () => {
    const bytes = new Uint8Array(SOME_BYTES);
    const snapshot = readArguments(bytes, undefined);
    bytes.fill(0);
    expect(snapshot.bytes).toEqual(SOME_BYTES);
  });

  it('reads the length with the built-in accessor, not an own property', () => {
    const bytes = new Uint8Array(100);
    Object.defineProperty(bytes, 'byteLength', { value: 1 });
    Object.defineProperty(bytes, 'length', { value: 1 });
    const error = expectThrows(() => readArguments(bytes, { limits: { maxBytes: 50 } }), 'LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxBytes', value: 50 });
  });

  it('refuses options that are not valid, naming the one at fault', async () => {
    const cases: [unknown, string][] = [
      ['x', 'options'],
      [[], 'options'],
      [new (class Options {})(), 'options'],
      [{ limits: 'x' }, 'options.limits'],
      [{ limits: [] }, 'options.limits'],
      [{ limits: { maxPixels: -1 } }, 'options.limits.maxPixels'],
      [{ limits: { maxPixels: 0 } }, 'options.limits.maxPixels'],
      [{ limits: { maxPixels: 1.5 } }, 'options.limits.maxPixels'],
      [{ limits: { maxPixels: Number.NaN } }, 'options.limits.maxPixels'],
      [{ limits: { maxPixels: Number.POSITIVE_INFINITY } }, 'options.limits.maxPixels'],
      [{ limits: { maxPixels: '10' } }, 'options.limits.maxPixels'],
      [{ limits: { timeoutMs: 0 } }, 'options.limits.timeoutMs'],
      [{ limits: { maxPixel: 1 } }, 'options.limits.maxPixel'],
      [{ limits: { toString: 1 } }, 'options.limits.toString'],
      [{ signal: {} }, 'options.signal'],
      [{ signal: { addEventListener() {}, aborted: 'no' } }, 'options.signal'],
      [{ signal: { addEventListener() {}, removeEventListener() {}, aborted: false } }, 'options.signal'],
      [{ signal: Object.create(AbortSignal.prototype) }, 'options.signal'],
      [{ signal: new EventTarget() }, 'options.signal'],
      [{ timeoutMs: 5 }, 'options.timeoutMs'],
      [{ limit: {} }, 'options.limit'],
    ];
    for (const [options, path] of cases) {
      const error = await expectCode(decodeJpegLuma(SOME_BYTES, options as never), 'INVALID_ARGUMENT');
      expect(error.details.path, JSON.stringify(options)).toBe(path);
    }
  });

  it('turns a throwing getter into INVALID_ARGUMENT at its path', async () => {
    const options = {
      get limits(): never {
        throw new Error('boom');
      },
    };
    const error = await expectCode(decodeJpegLuma(SOME_BYTES, options as never), 'INVALID_ARGUMENT');
    expect(error.details.path).toBe('options.limits');
  });

  it('lets every limit be lowered to 1 and raised to its hard maximum, never above', async () => {
    for (const key of Object.keys(HARD_LIMITS) as (keyof typeof HARD_LIMITS)[]) {
      expect(readArguments(new Uint8Array(1), { limits: { [key]: 1 } }).limits[key]).toBe(1);
      expect(readArguments(new Uint8Array(1), { limits: { [key]: HARD_LIMITS[key] } }).limits[key]).toBe(HARD_LIMITS[key]);
      const error = await expectCode(decodeJpegLuma(SOME_BYTES, { limits: { [key]: HARD_LIMITS[key] + 1 } }), 'INVALID_ARGUMENT');
      expect(error.details.path).toBe(`options.limits.${key}`);
    }
  });

  it('keeps the default of a limit that is left out or undefined', () => {
    const { limits } = readArguments(SOME_BYTES, { limits: { maxSide: 100, maxPixels: undefined } });
    expect(limits).toEqual({ ...defaultLimits, maxSide: 100 });
  });

  it('checks the input size against maxBytes before copying it', () => {
    expect(readArguments(new Uint8Array(10), { limits: { maxBytes: 10 } }).bytes.length).toBe(10);
    const error = expectThrows(() => readArguments(new Uint8Array(11), { limits: { maxBytes: 10 } }), 'LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxBytes', value: 10 });
  });

  it('refuses an input over the default maxBytes', async () => {
    const error = await expectCode(decodeJpegLuma(new Uint8Array(defaultLimits.maxBytes + 1)), 'LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxBytes', value: 20_000_000 });
  });

  it('refuses a proxy of a real AbortSignal, and an object made from one, which could hide an abort', async () => {
    const fired = AbortSignal.abort();
    const hiding = new Proxy(fired, { get: (target, key) => (key === 'aborted' ? false : Reflect.get(target, key)) });
    const derived = Object.create(fired) as AbortSignal;
    for (const signal of [hiding, derived, new Proxy(new AbortController().signal, {})]) {
      const error = await expectCode(decodeJpegLuma(SOME_BYTES, { signal }), 'INVALID_ARGUMENT');
      expect(error.details.path).toBe('options.signal');
    }
  });

  it('accepts the signals of AbortController, AbortSignal.timeout() and AbortSignal.any()', () => {
    const controller = new AbortController();
    for (const signal of [controller.signal, AbortSignal.timeout(10_000), AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])]) {
      expect(readArguments(SOME_BYTES, { signal }).signal).toBe(signal);
    }
  });

  it('reads the state of a real AbortSignal, not an own property that hides it', async () => {
    const fired = AbortSignal.abort();
    Object.defineProperty(fired, 'aborted', { value: false });
    await expectCode(decodeJpegLuma(SOME_BYTES, { signal: fired }), 'ABORTED');
    expect(readArguments(SOME_BYTES, { signal: AbortSignal.timeout(10_000) }).signal).toBeInstanceOf(AbortSignal);
  });

  it('rejects with ABORTED when the signal has already fired', async () => {
    await expectCode(decodeJpegLuma(SOME_BYTES, { signal: AbortSignal.abort() }), 'ABORTED');
  });

  it('accepts undefined option fields', () => {
    const snapshot = readArguments(SOME_BYTES, { limits: undefined, signal: undefined });
    expect(snapshot.limits).toEqual(defaultLimits);
    expect(snapshot.signal).toBeUndefined();
  });

  it('exposes the default limits, frozen', () => {
    expect(defaultLimits).toEqual({ maxBytes: 20_000_000, maxPixels: 40_000_000, maxSide: 20_000, timeoutMs: 10_000 });
    expect(Object.isFrozen(defaultLimits)).toBe(true);
  });

  it('has hard maxima no lower than the defaults, frozen', () => {
    expect(HARD_LIMITS).toEqual({ maxBytes: 20_000_000, maxPixels: 40_000_000, maxSide: 20_000, timeoutMs: 60_000 });
    expect(Object.isFrozen(HARD_LIMITS)).toBe(true);
  });
});
