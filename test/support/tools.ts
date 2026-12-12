// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Helpers shared by the tests, and the libjpeg-turbo tools some tests use to write images. When a tool is missing
// the tests that need it are skipped; in CI (the `CI` environment variable is set) a missing tool fails them.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { ImageDecodeError, type ImageDecodeErrorCode } from '../../src/index.ts';

/** Expects `promise` to reject with an `ImageDecodeError` of `code`, and returns the error. */
export async function expectCode(promise: Promise<unknown>, code: ImageDecodeErrorCode): Promise<ImageDecodeError> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught, `expected ${code}`).toBeInstanceOf(ImageDecodeError);
  expect((caught as ImageDecodeError).code, (caught as Error).message).toBe(code);
  return caught as ImageDecodeError;
}

/** Expects `run` to throw an `ImageDecodeError` of `code`, and returns the error. */
export function expectThrows(run: () => unknown, code: ImageDecodeErrorCode): ImageDecodeError {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught, `expected ${code}`).toBeInstanceOf(ImageDecodeError);
  expect((caught as ImageDecodeError).code, (caught as Error).message).toBe(code);
  return caught as ImageDecodeError;
}

const found = new Map<string, boolean>();

/** Whether a libjpeg-turbo tool can be run. In CI a missing tool throws. */
export function hasTool(name: 'cjpeg' | 'djpeg' | 'jpegtran'): boolean {
  let ok = found.get(name);
  if (ok === undefined) {
    ok = spawnSync(name, ['-version'], { stdio: 'ignore' }).status === 0;
    found.set(name, ok);
  }
  if (!ok && process.env.CI) throw new Error(`${name} is required in CI but is not installed`);
  return ok;
}

let cjpegMajorFound: number | undefined;

/**
 * The major version of the installed libjpeg-turbo (from `cjpeg -version`, which prints it on stderr), or 0 when
 * it cannot be read. cjpeg writes 12-bit and lossless files only from version 3.
 */
export function cjpegMajor(): number {
  if (cjpegMajorFound === undefined) {
    const run = spawnSync('cjpeg', ['-version'], { encoding: 'utf8' });
    const match = /version (\d+)\./.exec(`${run.stderr ?? ''}${run.stdout ?? ''}`);
    cjpegMajorFound = match ? Number(match[1]) : 0;
  }
  return cjpegMajorFound;
}

const cacheRoot = join(import.meta.dirname, '..', '..', 'node_modules', '.cache', 'image-decode-test');

/** Runs `fn` with a fresh directory under node_modules/.cache, removed afterwards. */
export function withTempDir<T>(fn: (dir: string) => T): T {
  mkdirSync(cacheRoot, { recursive: true });
  const dir = mkdtempSync(join(cacheRoot, 'run-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const cacheDirectory = cacheRoot;
