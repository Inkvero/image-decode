// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The large files of the time and memory tests, made by code and kept in the tests' cache folder (under
// node_modules/.cache, which is not part of the repository) so that a second run does not make them again. The name
// of each file holds its shape and the version of this generator.

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { chunk, ihdr, iend, idats, concat, SIGNATURE, writePagePng, type FilterMode } from './png.ts';
import { cacheDirectory } from './tools.ts';

const VERSION = 'v1';

export interface Shape {
  width: number;
  height: number;
  type: 0 | 2 | 6;
  filter: FilterMode;
  label: string;
}

/** The path of a large page, made when it is not there yet. */
export async function bigPage(shape: Shape): Promise<string> {
  mkdirSync(cacheDirectory, { recursive: true });
  const path = join(cacheDirectory, `page-${VERSION}-${shape.width}x${shape.height}-t${shape.type}-${shape.label}.png`);
  if (!existsSync(path)) await writePagePng(path, { width: shape.width, height: shape.height, type: shape.type, filterOf: shape.filter, idatSize: 65_536 });
  return path;
}

export const readBytes = (path: string): Uint8Array => new Uint8Array(readFileSync(path));

/** A file of `count` ancillary chunks of `size` bytes each, before the image data of a small image: 20 MB of chunks to walk. */
export function ancillaryHeavy(count: number, size: number): Uint8Array {
  const data = new Uint8Array(size).fill(0x5a);
  const one = chunk('prIv', data);
  const z = deflateSync(new Uint8Array(15));
  return concat(SIGNATURE, ihdr(4, 3, 0), ...Array.from({ length: count }, () => one), ...idats(z), iend());
}

/** A zlib stream of `size` bytes of zeros (a bomb: about 1,000 to 1 at level 9). */
export const zeros = (size: number): Uint8Array => deflateSync(new Uint8Array(size), { level: 9 });
