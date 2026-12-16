// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { types } from 'node:util';
import { ImageDecodeError } from './errors.ts';
import { DEFAULT_LIMITS, HARD_LIMITS, type DecodeLimits } from './limits.ts';

/** The options of `decodeJpegLuma` and `decodePngLuma`. */
export interface DecodeOptions {
  /** Lower limits than the defaults; a limit left out keeps its default. */
  limits?: Partial<DecodeLimits>;
  /** Ends the call with `ABORTED` when it fires. */
  signal?: AbortSignal;
}

/** Everything a call takes from its arguments, each read once. Nothing in it is the caller's, except the signal. */
export interface OptionsSnapshot {
  bytes: Uint8Array;
  limits: DecodeLimits;
  signal: AbortSignal | undefined;
}

const invalid = (path: string, message: string): ImageDecodeError =>
  new ImageDecodeError('INVALID_ARGUMENT', `${path}: ${message}`, { path });

/** Runs `get`; whatever it throws that is not an `ImageDecodeError` (a getter, a proxy trap) is `INVALID_ARGUMENT` at `path`. */
function read<T>(path: string, get: () => T): T {
  try {
    return get();
  } catch (error) {
    if (error instanceof ImageDecodeError) throw error;
    throw invalid(path, 'cannot be read');
  }
}

/** A plain object: not an array, with `Object.prototype` or no prototype. */
const isPlain = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

// The built-in accessors of typed arrays, taken once, so that an object cannot override them with its own
// properties: they read the internal slots, and refuse anything that is not a typed array.
const TypedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const builtIn = (name: string | symbol): PropertyDescriptor => Object.getOwnPropertyDescriptor(TypedArrayPrototype, name)!;
const kindOf = builtIn(Symbol.toStringTag).get! as (this: unknown) => string | undefined;
const lengthOf = builtIn('byteLength').get! as (this: unknown) => number;
const copyInto = builtIn('set').value as (this: Uint8Array, source: unknown) => void;

/**
 * A private copy of the input (a `Uint8Array`, a `Buffer` or another subclass), after its length is checked
 * against `maxBytes`. The length is read with the built-in accessor, so an own `byteLength` cannot hide bytes.
 */
function copyBytes(value: unknown, maxBytes: number): Uint8Array {
  let kind: string | undefined;
  try {
    kind = kindOf.call(value);
  } catch {
    kind = undefined;
  }
  if (kind !== 'Uint8Array') throw invalid('bytes', 'must be a Uint8Array');
  const length = lengthOf.call(value);
  if (length > maxBytes) {
    throw new ImageDecodeError('LIMIT_EXCEEDED', `the input is larger than ${maxBytes} bytes (limit maxBytes)`, { limit: 'maxBytes', value: maxBytes });
  }
  const copy = new Uint8Array(length);
  try {
    copyInto.call(copy, value);
  } catch {
    throw invalid('bytes', 'cannot be read');
  }
  return copy;
}

// The built-in accessor of AbortSignal's state, taken once, so that an own `aborted` property cannot hide the state.
// In Node it reads a private symbol property of the signal, not an internal slot: it does not tell a real signal from
// an object made with the signal as its prototype, nor from a proxy of one. `readSignal` refuses those itself.
const abortedOf = Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'aborted')!.get! as (this: unknown) => boolean;

/** Whether a signal is aborted. A signal whose state cannot be read counts as aborted. */
export function isAborted(signal: AbortSignal): boolean {
  try {
    return abortedOf.call(signal);
  } catch {
    return true;
  }
}

/**
 * Only an AbortSignal itself is accepted: one made by an AbortController, `AbortSignal.abort()`, `.timeout()` or
 * `.any()`, whose prototype is `AbortSignal.prototype`. A proxy (which could report a fired signal as not fired) and
 * an object made with a signal as its prototype are refused.
 */
function readSignal(value: unknown): AbortSignal | undefined {
  if (value === undefined) return undefined;
  let aborted: boolean;
  try {
    if (types.isProxy(value) || typeof value !== 'object' || value === null || Object.getPrototypeOf(value) !== AbortSignal.prototype) {
      throw new TypeError('not an AbortSignal');
    }
    aborted = abortedOf.call(value);
  } catch {
    throw invalid('options.signal', 'must be an AbortSignal');
  }
  if (aborted) throw new ImageDecodeError('ABORTED', 'the call was aborted');
  return value as AbortSignal;
}

function readLimits(value: unknown): DecodeLimits {
  const limits: DecodeLimits = { ...DEFAULT_LIMITS };
  if (value === undefined) return limits;
  const keys = read('options.limits', () => (isPlain(value) ? Object.keys(value) : undefined));
  if (keys === undefined) throw invalid('options.limits', 'must be a plain object');
  for (const key of keys) {
    if (!Object.hasOwn(DEFAULT_LIMITS, key)) throw invalid(`options.limits.${key}`, 'unknown limit');
    const name = key as keyof DecodeLimits;
    const limit = read(`options.limits.${key}`, () => (value as Record<string, unknown>)[key]);
    if (limit === undefined) continue;
    const most = HARD_LIMITS[name];
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > most) {
      throw invalid(`options.limits.${key}`, `must be a whole number from 1 to ${most}`);
    }
    limits[name] = limit;
  }
  return limits;
}

const OPTION_KEYS = ['limits', 'signal'];

/** Reads and checks the arguments of `decodeJpegLuma`, and copies the input. */
export function readArguments(bytes: unknown, options: unknown): OptionsSnapshot {
  let limits: DecodeLimits = { ...DEFAULT_LIMITS };
  let signal: AbortSignal | undefined;
  if (options !== undefined) {
    const keys = read('options', () => (isPlain(options) ? Object.keys(options) : undefined));
    if (keys === undefined) throw invalid('options', 'must be a plain object');
    for (const key of keys) if (!OPTION_KEYS.includes(key)) throw invalid(`options.${key}`, 'unknown option');
    const o = options as Record<string, unknown>;
    limits = readLimits(read('options.limits', () => o.limits));
    signal = readSignal(read('options.signal', () => o.signal));
  }
  return { bytes: copyBytes(bytes, limits.maxBytes), limits, signal };
}
