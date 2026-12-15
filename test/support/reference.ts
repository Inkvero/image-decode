// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The other readers the tests compare with: pngjs (a development dependency, read in this process) and libpng
// (through a small tool, `png-reference.c`, built here when a C compiler and libpng's development files exist).
// Both are used only for RGBA samples; the luma is computed from them by the formula in `png.ts`. When libpng or
// the compiler is missing the tests that need them are skipped; in CI (the `CI` environment variable is set) that
// fails them.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { cacheDirectory } from './tools.ts';

interface PngjsModule {
  PNG: { sync: { read(bytes: Uint8Array): { width: number; height: number; data: Uint8Array } } };
}

const pngjs = createRequire(import.meta.url)('pngjs') as PngjsModule;

/** The RGBA samples pngjs reads (alpha kept), or null when pngjs refuses the file. */
export function pngjsRgba(bytes: Uint8Array): Uint8Array | null {
  try {
    return new Uint8Array(pngjs.PNG.sync.read(Buffer.from(bytes)).data);
  } catch {
    return null;
  }
}

/** The RGBA samples pngjs reads, with the alpha channel ignored (set to 255), or null. */
export function pngjsRgbaOpaque(bytes: Uint8Array): Uint8Array | null {
  const rgba = pngjsRgba(bytes);
  if (rgba) for (let k = 3; k < rgba.length; k += 4) rgba[k] = 255;
  return rgba;
}

export interface LibpngMessage {
  kind: 'warning' | 'error';
  /** libpng's own state at the time: the type of the chunk it was reading, as four letters. */
  chunk: string;
  message: string;
}

export interface LibpngResult {
  ok: boolean;
  rgba: Uint8Array | null;
  messages: LibpngMessage[];
}

const SOURCE = join(import.meta.dirname, 'png-reference.c');
let tool: string | null | undefined;

/** The path of the built reader, or null when it cannot be built. In CI a failure to build throws. */
export function libpngTool(): string | null {
  if (tool !== undefined) return tool;
  mkdirSync(cacheDirectory, { recursive: true });
  // One build for each process: test files run in parallel workers, and none may rewrite a tool another is running.
  const out = join(cacheDirectory, `png-reference-${process.pid}`);
  const flags = spawnSync('pkg-config', ['--cflags', '--libs', 'libpng16'], { encoding: 'utf8' });
  const args = flags.status === 0 ? flags.stdout.trim().split(/\s+/) : ['-lpng16'];
  const built = spawnSync(process.env.CC ?? 'cc', ['-O2', '-o', out, SOURCE, ...args], { encoding: 'utf8' });
  tool = built.status === 0 && existsSync(out) ? out : null;
  process.on('exit', () => rmSync(out, { force: true }));
  if (tool === null && process.env.CI) throw new Error(`libpng's reader could not be built in CI: ${built.stderr ?? built.error}`);
  return tool;
}

/** Whether libpng's reader is available. */
export const hasLibpng = (): boolean => libpngTool() !== null;

/** Reads a file with libpng. */
export function libpngRead(bytes: Uint8Array): LibpngResult {
  const dir = mkdtempSync(join(cacheDirectory, 'ref-'));
  try {
    const file = join(dir, 'case.png');
    writeFileSync(file, bytes);
    const run = spawnSync(libpngTool()!, [file], { maxBuffer: 1 << 30 });
    const messages: LibpngMessage[] = run.stderr
      .toString('latin1')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const m = /^(warning|error) ([0-9a-f]{8}) (.*)$/.exec(line);
        const hex = m ? m[2]! : '00000000';
        const chunk = String.fromCharCode(...[0, 2, 4, 6].map((i) => parseInt(hex.slice(i, i + 2), 16)));
        return { kind: (m ? m[1] : 'error') as 'warning' | 'error', chunk, message: m ? m[3]! : line };
      });
    const newline = run.stdout.indexOf(10);
    const ok = run.status === 0;
    return { ok, rgba: ok ? new Uint8Array(run.stdout.subarray(newline + 1)) : null, messages };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const CRITICAL_OR_READ = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS']);

/**
 * Whether a libpng message is blocking. The context is libpng's own chunk state, never the text of the message: an
 * error is always blocking, and so is a warning in the context of a chunk this library reads (`IHDR`, `PLTE`,
 * `IDAT`, `IEND`, `tRNS`) or of a critical chunk. A warning in the context of an ancillary chunk this library skips
 * is documented, not blocking.
 */
export const isBlocking = (m: LibpngMessage): boolean => m.kind === 'error' || CRITICAL_OR_READ.has(m.chunk) || /^[A-Z]/.test(m.chunk);

/** Whether `a` and `b` have the same length and bytes; the number of differing pixels, or -1 when the lengths differ. */
export function differing(a: Uint8Array, b: Uint8Array | null): number {
  if (!b || a.length !== b.length) return -1;
  let n = 0;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) n += 1;
  return n;
}
