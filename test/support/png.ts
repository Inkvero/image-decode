// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// A small PNG writer for the tests, and the luma the tests compare with. None of it uses the library's own code: the
// CRC is `zlib.crc32`, the filters are written out here, and the luma formula is the one the documentation gives,
// written again. Pages are made by code; no real image is used.

import { createDeflate, crc32, deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

export type Bytes = Uint8Array | readonly number[];
export type ColourType = 0 | 2 | 3 | 4 | 6;

export const SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Samples per pixel (8-bit) for each colour type. */
export const CHANNELS: Readonly<Record<ColourType, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export function concat(...parts: Bytes[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const be32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

export interface ChunkOptions {
  /** Flip a bit of the CRC. */
  badCrc?: boolean;
  /** Write this in the length field instead of the data length. */
  length?: number;
}

/** A chunk: length, type, data and CRC (of the type and the data). */
export function chunk(type: string, data: Bytes = [], options: ChunkOptions = {}): Uint8Array {
  const body = concat(Array.from(type, (c) => c.charCodeAt(0)), data);
  const crc = (crc32(body) ^ (options.badCrc ? 1 : 0)) >>> 0;
  return concat(be32(options.length ?? data.length), body, be32(crc));
}

export interface HeaderOptions {
  depth?: number;
  compression?: number;
  filter?: number;
  interlace?: number;
  /** Keep only this many bytes of the 13 of the header. */
  length?: number;
  badCrc?: boolean;
}

/** An `IHDR` chunk. */
export function ihdr(width: number, height: number, type: number, options: HeaderOptions = {}): Uint8Array {
  const data = [...be32(width), ...be32(height), options.depth ?? 8, type, options.compression ?? 0, options.filter ?? 0, options.interlace ?? 0];
  return chunk('IHDR', data.slice(0, options.length ?? 13), { badCrc: options.badCrc });
}

/** A `PLTE` chunk of `entries` entries, from a small generator, or from `colours` (r, g, b, r, g, b, ...). */
export function plte(entries: number, colours?: Bytes): Uint8Array {
  return chunk('PLTE', colours ?? Array.from({ length: 3 * entries }, (_, k) => (k * 29 + 7) & 255));
}

/** A `tRNS` chunk of these bytes. */
export const trns = (...values: number[]): Uint8Array => chunk('tRNS', values);

/** The IEND chunk. */
export const iend = (): Uint8Array => chunk('IEND');

/** The Paeth predictor of the specification: ties go to `a`, then `b`. */
export function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Filters one row of samples, in place into `out` at `at` (the filter byte, then the filtered row). */
export function filterRow(row: Uint8Array, prior: Uint8Array, bpp: number, filter: number, out: Uint8Array, at: number): void {
  out[at] = filter;
  for (let x = 0; x < row.length; x += 1) {
    const a = x >= bpp ? row[x - bpp]! : 0;
    const b = prior[x]!;
    const c = x >= bpp ? prior[x - bpp]! : 0;
    const predicted = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : filter === 4 ? paeth(a, b, c) : 0;
    out[at + 1 + x] = (row[x]! - predicted) & 255;
  }
}

/** A filter for each row: one type for all, `'mixed'` (all five in turn, shifted by the row count) or a function. */
export type FilterMode = number | 'mixed' | ((y: number) => number);

export const filterOfMode = (mode: FilterMode = 0): ((y: number) => number) => (typeof mode === 'function' ? mode : mode === 'mixed' ? (y) => (y * 3 + 1) % 5 : () => mode);

/** The filtered image data (a filter byte and the row, for each row) of rows of samples. */
export function filterImage(rows: readonly Uint8Array[], bpp: number, mode: FilterMode = 0): Uint8Array {
  const n = rows[0]!.length;
  const out = new Uint8Array(rows.length * (n + 1));
  const filterOf = filterOfMode(mode);
  let prior: Uint8Array = new Uint8Array(n);
  rows.forEach((row, y) => {
    filterRow(row, prior, bpp, filterOf(y), out, y * (n + 1));
    prior = row;
  });
  return out;
}

/** Rows of samples from a function of the sample index in the row and the row number. */
export function rowsOf(width: number, height: number, type: ColourType, sample: (i: number, y: number) => number): Uint8Array[] {
  const rows: Uint8Array[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = new Uint8Array(width * CHANNELS[type]);
    for (let i = 0; i < row.length; i += 1) row[i] = sample(i, y) & 255;
    rows.push(row);
  }
  return rows;
}

/** The compressed data as `IDAT` chunks of at most `size` bytes (one chunk without a size; none for no data). */
export function idats(z: Bytes, size = Infinity): Uint8Array[] {
  if (size === Infinity) return [chunk('IDAT', z)];
  const out: Uint8Array[] = [];
  for (let at = 0; at < z.length; at += size) out.push(chunk('IDAT', z instanceof Uint8Array ? z.subarray(at, at + size) : z.slice(at, at + size)));
  return out;
}

export interface PngOptions {
  w: number;
  h: number;
  type: ColourType;
  /** Rows of samples (default: a pattern). */
  rows?: Uint8Array[];
  /** The filter of each row (default: none). */
  filterOf?: FilterMode;
  /** The compressed image data, instead of compressing `rows`. */
  z?: Bytes;
  /** Chunks between `IHDR` and the first `IDAT`, and between the last `IDAT` and `IEND`. */
  before?: Bytes[];
  after?: Bytes[];
  /** The size of the `IDAT` chunks. */
  idatSize?: number;
  level?: number;
  /** Bytes after `IEND`. */
  trailing?: Bytes;
  /** The header chunk, instead of the one the size and type give. */
  header?: Bytes;
}

/** A pattern of samples that every colour type decodes to a mix of values. */
export const pattern = (i: number, y: number): number => (i * 37 + y * 11) & 255;

/** A complete file. */
export function png(options: PngOptions): Uint8Array {
  const { w, h, type } = options;
  const rows = options.rows ?? rowsOf(w, h, type, pattern);
  const z = options.z ?? deflateSync(filterImage(rows, CHANNELS[type], options.filterOf), { level: options.level ?? 6 });
  return concat(SIGNATURE, options.header ?? ihdr(w, h, type), ...(options.before ?? []), ...idats(z, options.idatSize), ...(options.after ?? []), iend(), options.trailing ?? []);
}

/** The offset of the first chunk after `IHDR` in a file made with a plain header (8 + 25). */
export const AFTER_IHDR = 33;

/** The chunks of a file: type, offset of the length field and data length. */
export function chunksOf(bytes: Uint8Array): { type: string; at: number; length: number }[] {
  const out: { type: string; at: number; length: number }[] = [];
  for (let at = 8; at + 12 <= bytes.length; ) {
    const length = ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
    const type = String.fromCharCode(bytes[at + 4]!, bytes[at + 5]!, bytes[at + 6]!, bytes[at + 7]!);
    out.push({ type, at, length });
    at += 12 + length;
    if (type === 'IEND') break;
  }
  return out;
}

/** Whether some chunk of the file has a type whose third letter is lower case (the reserved bit of the type, which the format says must be 0). */
export const hasReservedBitType = (bytes: Uint8Array): boolean => chunksOf(bytes).some((c) => c.type.charCodeAt(2) >= 0x61);

/** The offset where a file made by `png` ends its `IEND` chunk (before any trailing bytes). */
export const endOf = (bytes: Uint8Array): number => {
  const last = chunksOf(bytes).at(-1)!;
  return last.at + 12 + last.length;
};

/** The same file with the CRC of the chunk at `at` computed again (after its bytes were changed). */
export function fixCrc(bytes: Uint8Array, at: number): Uint8Array {
  const out = bytes.slice();
  const length = ((out[at]! << 24) | (out[at + 1]! << 16) | (out[at + 2]! << 8) | out[at + 3]!) >>> 0;
  if (at + 12 + length > out.length) return out;
  out.set(be32(crc32(out.subarray(at + 4, at + 8 + length))), at + 8 + length);
  return out;
}

// The luma, written again from the documentation.

/** `19595 R + 38470 G + 7471 B` over 65,536 is the weighting; the opaque result is rounded half up. */
export const opaque = (r: number, g: number, b: number): number => (19_595 * r + 38_470 * g + 7_471 * b + 32_768) >> 16;

/** The luma of a colour with alpha `a` over white: the nearest integer, halves up, rounded once. */
export const over = (r: number, g: number, b: number, a: number): number => Math.floor(((19_595 * r + 38_470 * g + 7_471 * b) * a + 16_711_680 * (255 - a) + 8_355_840) / 16_711_680);

/** The luma of RGBA samples (4 bytes a pixel), as the documentation defines it. */
export function lumaOfRgba(rgba: Uint8Array): Uint8Array {
  const out = new Uint8Array(rgba.length / 4);
  for (let p = 0; p < out.length; p += 1) out[p] = over(rgba[4 * p]!, rgba[4 * p + 1]!, rgba[4 * p + 2]!, rgba[4 * p + 3]!);
  return out;
}

/** What a decoder needs besides the samples. */
export interface Extras {
  /** `PLTE` data (type 3). */
  palette?: Uint8Array;
  /** `tRNS` data as the file holds it: alphas (type 3), one 16-bit grey (type 0) or three 16-bit samples (type 2). */
  transparency?: Uint8Array;
}

/** The luma of rows of samples (the ground truth of a generated file), from the definitions only. */
export function lumaOfRows(rows: readonly Uint8Array[], type: ColourType, extras: Extras = {}): Uint8Array {
  const width = rows[0]!.length / CHANNELS[type];
  const out = new Uint8Array(width * rows.length);
  const t = extras.transparency;
  rows.forEach((row, y) => {
    for (let x = 0; x < width; x += 1) {
      let value: number;
      switch (type) {
        case 0:
          value = t && row[x] === t[1] ? 255 : row[x]!;
          break;
        case 2: {
          const [r, g, b] = [row[3 * x]!, row[3 * x + 1]!, row[3 * x + 2]!];
          value = t && r === t[1] && g === t[3] && b === t[5] ? 255 : opaque(r, g, b);
          break;
        }
        case 3: {
          const k = row[x]!;
          const p = extras.palette!;
          value = over(p[3 * k]!, p[3 * k + 1]!, p[3 * k + 2]!, t && k < t.length ? t[k]! : 255);
          break;
        }
        case 4:
          value = over(row[2 * x]!, row[2 * x]!, row[2 * x]!, row[2 * x + 1]!);
          break;
        case 6:
          value = over(row[4 * x]!, row[4 * x + 1]!, row[4 * x + 2]!, row[4 * x + 3]!);
          break;
      }
      out[y * width + x] = value;
    }
  });
  return out;
}

// Seeded numbers.

/** A small linear generator: `next(n)` is a whole number from 0 to n - 1. */
export function lcg(seed: number): (n: number) => number {
  let s = seed >>> 0;
  return (n) => {
    s = (Math.imul(s, 1_103_515_245) + 12_345) >>> 0;
    return (s >>> 8) % n;
  };
}

/** Scan-like content, as the grey level (0 to 255) of each pixel of a page, from a seed. */
export interface Page {
  width: number;
  height: number;
  /** The grey level of the pixel at (x, y). */
  at(x: number, y: number): number;
  /** The alpha of the pixel at (x, y) for RGBA pages: transparent margins and a half-transparent stamp. */
  alpha(x: number, y: number): number;
}

/**
 * A page like a scan: paper white with sensor noise, lines of text strokes with antialiased edges, a grid of
 * QR-like modules, flat grey areas and a noisy patch.
 */
export function scanPage(width: number, height: number, seed = 1): Page {
  const noise = (x: number, y: number): number => (Math.imul(x * 73_856_093 + 1, 0x9e37_79b1) ^ Math.imul(y * 19_349_663 + seed, 0x85eb_ca6b)) >>> 24;
  const unit = Math.max(2, Math.round(width / 80));
  const qr = { x: Math.floor(width * 0.65), y: Math.floor(height * 0.05), n: 21 };
  return {
    width,
    height,
    at(x, y) {
      // The QR-like grid.
      const qx = Math.floor((x - qr.x) / unit);
      const qy = Math.floor((y - qr.y) / unit);
      if (qx >= 0 && qy >= 0 && qx < qr.n && qy < qr.n) return (((qx * 7 + qy * 13 + qx * qy) >> 1) & 1) === 1 || qx < 3 && qy < 3 ? 0 : 255;
      // Flat grey areas.
      if (y > height * 0.8 && y < height * 0.9 && x > width * 0.1 && x < width * 0.5) return 128;
      if (y > height * 0.92 && x < width * 0.3) return 200;
      // A noisy patch.
      if (y > height * 0.55 && y < height * 0.7 && x > width * 0.55 && x < width * 0.9) return noise(x, y);
      // Lines of text: strokes with soft edges.
      const line = Math.floor(y / (unit * 5));
      if (line % 2 === 0 && y > height * 0.2 && y < height * 0.5 && x > width * 0.1 && x < width * 0.85) {
        const within = y % (unit * 5);
        const stroke = (x + line * 3) % (unit * 3);
        if (within >= unit && within < unit * 4 && stroke < unit * 2) return stroke === 0 || stroke === unit * 2 - 1 || within === unit || within === unit * 4 - 1 ? 110 : 20;
      }
      return 240 + (noise(x, y) >> 4);
    },
    alpha(x, y) {
      if (x < width * 0.04 || y < height * 0.03 || x > width * 0.96 || y > height * 0.97) return 0;
      if (x > width * 0.2 && x < width * 0.4 && y > height * 0.1 && y < height * 0.16) return 128;
      return 255;
    },
  };
}

/** One row of samples of a page, for a colour type: grey, RGB (a slight tint) or RGBA (with its alpha). */
export function pageRow(page: Page, y: number, type: 0 | 2 | 6, row: Uint8Array): void {
  for (let x = 0; x < page.width; x += 1) {
    const g = page.at(x, y);
    if (type === 0) row[x] = g;
    else if (type === 2) {
      row[3 * x] = g;
      row[3 * x + 1] = Math.max(0, g - 6);
      row[3 * x + 2] = Math.max(0, g - 14);
    } else {
      row[4 * x] = g;
      row[4 * x + 1] = Math.max(0, g - 6);
      row[4 * x + 2] = Math.max(0, g - 14);
      row[4 * x + 3] = page.alpha(x, y);
    }
  }
}

/** The rows of a page. */
export function pageRows(page: Page, type: 0 | 2 | 6): Uint8Array[] {
  const rows: Uint8Array[] = [];
  for (let y = 0; y < page.height; y += 1) {
    const row = new Uint8Array(page.width * CHANNELS[type]);
    pageRow(page, y, type, row);
    rows.push(row);
  }
  return rows;
}

/**
 * Writes a page to a file without holding it: each row is filtered and fed to a deflate stream, and the compressed
 * data is cut into `IDAT` chunks of `idatSize` bytes. For the large shapes (up to 40 million pixels).
 */
export async function writePagePng(
  path: string,
  { width, height, type, filterOf = 'mixed', idatSize = 65_536, level = 6, seed = 1 }: { width: number; height: number; type: 0 | 2 | 6; filterOf?: FilterMode; idatSize?: number; level?: number; seed?: number },
): Promise<number> {
  const page = scanPage(width, height, seed);
  const bpp = CHANNELS[type];
  const n = width * bpp;
  const deflate = createDeflate({ level });
  const parts: Uint8Array[] = [SIGNATURE, ihdr(width, height, type)];
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let size = 8 + 25;
  const flush = (all: boolean): void => {
    while (pendingBytes >= idatSize || (all && pendingBytes > 0)) {
      const joined = concat(...pending);
      const take = Math.min(idatSize, joined.length);
      const c = chunk('IDAT', joined.subarray(0, take));
      parts.push(c);
      size += c.length;
      pending = take < joined.length ? [joined.subarray(take)] : [];
      pendingBytes = joined.length - take;
    }
  };
  deflate.on('data', (data: Uint8Array) => {
    pending.push(new Uint8Array(data));
    pendingBytes += data.length;
    flush(false);
  });
  const done = new Promise<void>((resolve, reject) => {
    deflate.on('end', resolve);
    deflate.on('error', reject);
  });
  const filterFor = filterOfMode(filterOf);
  let prior = new Uint8Array(n);
  let row = new Uint8Array(n);
  const out = new Uint8Array(n + 1);
  for (let y = 0; y < height; y += 1) {
    pageRow(page, y, type, row);
    filterRow(row, prior, bpp, filterFor(y), out, 0);
    if (!deflate.write(Buffer.from(out))) await new Promise((resolve) => deflate.once('drain', resolve));
    [prior, row] = [row, prior];
  }
  deflate.end();
  await done;
  flush(true);
  parts.push(iend());
  size += 12;
  const fd = concat(...parts);
  writeFileSync(path, fd);
  return size;
}
