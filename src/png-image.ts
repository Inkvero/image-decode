// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The PNG image data: inflated by Node's streaming zlib, unfiltered one row at a time, and turned into luma. It
// reads only the `IDAT` data the chunk walk delimited, and holds the output (width x height bytes), two rows and
// fixed-size tables. The inflated bytes are counted as they are taken, and the stream is stopped at the first piece
// past the size the image header gives, so a stream that inflates to more is refused by its size, never by time.
//
// How zlib is driven:
// - The output is read through the stream's async iterator, in this function, so every check throws normally; no
//   code that can throw runs in a stream event handler (a throw there would be an uncaught exception).
// - A feeder writes the data in pieces of at most `INFLATE_PIECE` bytes, after a check before each, waiting for
//   `drain` or `close` (after a zlib error, the callback of the write that met it is never called). It ends the
//   stream only once the last piece has been processed, so that how the data is split never changes the result.
// - zlib works on libuv's thread pool, where a call can wait behind other work. While it waits, a timer checks the
//   time limit and the abort signal every `WATCHDOG_MS` and ends the stream with their error.
// - At the end the stream is destroyed and its `close` awaited, whatever happened.

import { createInflate, type Inflate } from 'node:zlib';
import { damaged, ImageDecodeError } from './errors.ts';
import { INFLATE_CHUNK, INFLATE_PIECE, WATCHDOG_MS } from './limits.ts';
import type { PngLayout } from './png.ts';
import type { Work } from './work.ts';

// BT.601 weights in 16-bit fixed point (libjpeg's FIX(0.299), FIX(0.587), FIX(0.114)); they sum to 65,536.
const R = 19_595;
const G = 38_470;
const B = 7_471;

/** 255 in the scale of `R * r + G * g + B * b`: 255 x 65,536. */
const WHITE = 16_711_680;

/** Half of `WHITE`, for rounding halves up. */
const HALF = 8_355_840;

/**
 * The luma of an RGB colour of weighted sum `y` (`R * r + G * g + B * b`, 0 to `WHITE`) with alpha `a` (0 to 255)
 * over white: the nearest integer, halves up, to `(y / 65,536) * (a / 255) + 255 * (1 - a / 255)`, rounded once.
 * With `a` 255 it is `(y + 32,768) >> 16`, and with `a` 0 it is 255. The numerator reaches 4,269,834,240, above 2^31,
 * so it is computed in doubles (exact below 2^53), not with bitwise operators.
 */
const over = (y: number, a: number): number => Math.floor((y * a + WHITE * (255 - a) + HALF) / WHITE);

/** Turns one unfiltered row (filter byte at 0, samples from 1) into `width` bytes of luma at `out[o]`. */
type RowLuma = (row: Uint8Array, out: Uint8Array, o: number) => void;

/** The luma of a row for the layout's colour type, with its palette and transparency. */
function rowLuma(layout: PngLayout): RowLuma {
  const { width, colourType, palette, transparency, firstIdat } = layout;
  switch (colourType) {
    case 0: {
      if (!transparency) return (row, out, o) => out.set(row.subarray(1, 1 + width), o);
      // The one transparent grey (its high byte is 0) is white; every other pixel is opaque.
      const t = transparency[1]!;
      return (row, out, o) => {
        for (let x = 0; x < width; x += 1) {
          const v = row[1 + x]!;
          out[o + x] = v === t ? 255 : v;
        }
      };
    }
    case 2: {
      // Without tRNS no pixel can match: the samples are at most 255.
      const tr = transparency ? transparency[1]! : -1;
      const tg = transparency ? transparency[3]! : -1;
      const tb = transparency ? transparency[5]! : -1;
      return (row, out, o) => {
        for (let x = 0, i = 1; x < width; x += 1, i += 3) {
          const r = row[i]!;
          const g = row[i + 1]!;
          const b = row[i + 2]!;
          out[o + x] = r === tr && g === tg && b === tb ? 255 : (R * r + G * g + B * b + 32_768) >> 16;
        }
      };
    }
    case 3: {
      // A table of the palette's luma, with the alpha of tRNS for its first entries and 255 past them.
      const entries = palette!.length / 3;
      const table = new Uint8Array(256);
      for (let k = 0; k < entries; k += 1) {
        const y = R * palette![3 * k]! + G * palette![3 * k + 1]! + B * palette![3 * k + 2]!;
        table[k] = over(y, transparency && k < transparency.length ? transparency[k]! : 255);
      }
      return (row, out, o) => {
        for (let x = 0; x < width; x += 1) {
          const k = row[1 + x]!;
          if (k >= entries) throw damaged('palette-index', firstIdat);
          out[o + x] = table[k]!;
        }
      };
    }
    case 4:
      return (row, out, o) => {
        for (let x = 0, i = 1; x < width; x += 1, i += 2) {
          const v = row[i]!;
          const a = row[i + 1]!;
          out[o + x] = a === 255 ? v : a === 0 ? 255 : over(v * 65_536, a);
        }
      };
    case 6:
      return (row, out, o) => {
        for (let x = 0, i = 1; x < width; x += 1, i += 4) {
          const y = R * row[i]! + G * row[i + 1]! + B * row[i + 2]!;
          const a = row[i + 3]!;
          out[o + x] = a === 255 ? (y + 32_768) >> 16 : a === 0 ? 255 : over(y, a);
        }
      };
  }
}

/**
 * Rebuilds a row in place from its filtered bytes and the row above (all zeros above the first), with `bpp` bytes
 * per pixel. `a`, `b` and `c` are the bytes to the left, above and above-left (0 before the row starts); sums wrap
 * modulo 256 as they are stored. The filter type (the first byte) is 0 to 4: it was checked when it arrived.
 */
function unfilter(row: Uint8Array, above: Uint8Array, bpp: number): void {
  const n = row.length;
  const first = 1 + bpp;
  switch (row[0]) {
    case 1: // Sub: x + a.
      for (let i = first; i < n; i += 1) row[i] = row[i]! + row[i - bpp]!;
      break;
    case 2: // Up: x + b.
      for (let i = 1; i < n; i += 1) row[i] = row[i]! + above[i]!;
      break;
    case 3: // Average: x + floor((a + b) / 2).
      for (let i = 1; i < first; i += 1) row[i] = row[i]! + (above[i]! >> 1);
      for (let i = first; i < n; i += 1) row[i] = row[i]! + ((row[i - bpp]! + above[i]!) >> 1);
      break;
    case 4: // Paeth: x + the one of a, b, c nearest to a + b - c, ties to a, then b.
      // With a and c 0 the predictor is b.
      for (let i = 1; i < first; i += 1) row[i] = row[i]! + above[i]!;
      for (let i = first; i < n; i += 1) {
        const a = row[i - bpp]!;
        const b = above[i]!;
        const c = above[i - bpp]!;
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        row[i] = row[i]! + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      break;
    default: // None: x.
  }
}

const ignore = (): void => {};

/** Resolves when the stream can take more input, or has closed. Its listeners only resolve. */
const drained = (stream: Inflate): Promise<void> =>
  new Promise((resolve) => {
    if (stream.closed) return resolve();
    const done = (): void => {
      stream.off('drain', done);
      stream.off('close', done);
      resolve();
    };
    stream.on('drain', done);
    stream.on('close', done);
  });

/**
 * Writes `piece` and resolves once the stream has processed it, or has closed (after a zlib error, the callback of
 * the write that met it is never called). Its listeners only resolve.
 */
const written = (stream: Inflate, piece: Uint8Array): Promise<void> =>
  new Promise((resolve) => {
    const done = (): void => {
      stream.off('close', done);
      resolve();
    };
    stream.on('close', done);
    stream.write(piece, done);
  });

/**
 * Writes the image data to the stream in pieces of at most `INFLATE_PIECE` bytes (views of the input, no copies),
 * after a check of the time limit and the abort signal before each, then ends it. Never rejects: an error ends the
 * stream with that error, which the stream's reader then throws.
 *
 * The stream is ended only once the last piece has been processed. Node's zlib applies the finishing flush to a
 * write that is still queued when the stream is ended, and when that flush fails (the data does not reach the end
 * of the zlib stream) the output of that write is never handed out. The bytes inflated before the failure would
 * then depend on how the data is split into `IDAT` chunks. Ended after the last write, the finishing flush runs on
 * no input of its own, and every byte the data inflates to is handed out first.
 */
async function feed(stream: Inflate, bytes: Uint8Array, idat: readonly number[], work: Work): Promise<void> {
  try {
    for (let k = 0; k < idat.length; k += 2) {
      const end = idat[k + 1]!;
      const last = k + 2 === idat.length;
      for (let at = idat[k]!; at < end; at += INFLATE_PIECE) {
        if (stream.destroyed) return;
        work.checkpoint();
        const stop = Math.min(end, at + INFLATE_PIECE);
        const piece = bytes.subarray(at, stop);
        if (last && stop === end) await written(stream, piece);
        else if (!stream.write(piece)) await drained(stream);
      }
    }
    if (!stream.destroyed) stream.end();
  } catch (error) {
    stream.destroy(error instanceof Error ? error : new Error('feed'));
  }
}

/** The error for a failure of the stream, by zlib's error code (never its message). Other errors are returned as they are. */
function inflateError(error: unknown, produced: number, expected: number, at: number): unknown {
  if (error instanceof ImageDecodeError) return error;
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  if (code === 'Z_DATA_ERROR' || code === 'Z_NEED_DICT') return damaged('image-data', at);
  // The stream does not end: the image data is cut short, or only its checksum is missing.
  if (code === 'Z_BUF_ERROR') return damaged(produced < expected ? 'image-underrun' : 'image-data', at);
  if (typeof code === 'string' && code.startsWith('Z_')) return new ImageDecodeError('INTERNAL', 'an internal error occurred; please report it', { reason: 'inflate' });
  return error;
}

/** The offset in the file of byte `index` of the image data (the data of the `IDAT` chunks, one after another). */
function offsetOf(idat: readonly number[], index: number): number {
  let before = 0;
  for (let k = 0; k < idat.length; k += 2) {
    const size = idat[k + 1]! - idat[k]!;
    if (index < before + size) return idat[k]! + index - before;
    before += size;
  }
  return idat[idat.length - 1]!;
}

/**
 * Inflates and decodes the image data the chunk walk delimited, to `width * height` bytes of luma. Faults are reported
 * in the order of the data, at the first `IDAT` chunk, except bytes after the end of the zlib stream, which are
 * reported at the first of them.
 */
export async function decodePngImage(bytes: Uint8Array, layout: PngLayout, work: Work): Promise<Uint8Array> {
  const { width, height, channels, expected, firstIdat } = layout;
  const rowBytes = 1 + width * channels;
  const luma = rowLuma(layout);
  const out = new Uint8Array(width * height);
  let row = new Uint8Array(rowBytes);
  let above = new Uint8Array(rowBytes);
  let fill = 0;
  let y = 0;

  /** Takes the first `n` bytes of `piece` into the rows, and decodes each row as it is completed. */
  const take = (piece: Uint8Array, n: number): void => {
    for (let i = 0; i < n; ) {
      if (fill === 0 && piece[i]! > 4) throw damaged('filter-type', firstIdat);
      const k = Math.min(rowBytes - fill, n - i);
      row.set(piece.subarray(i, i + k), fill);
      fill += k;
      i += k;
      if (fill === rowBytes) {
        work.checkpoint();
        unfilter(row, above, channels);
        luma(row, out, y * width);
        work.rows += 1;
        const done = row;
        row = above;
        above = done;
        fill = 0;
        y += 1;
      }
    }
  };

  const stream = createInflate({ chunkSize: INFLATE_CHUNK });
  // Errors reach the reader through the iterator; this listener only keeps an error after the end from being uncaught.
  stream.on('error', ignore);
  const closed = new Promise<void>((resolve) => stream.once('close', () => resolve()));
  const watchdog = setInterval(() => {
    try {
      work.watch();
    } catch (error) {
      stream.destroy(error as Error);
    }
  }, WATCHDOG_MS);
  const feeding = feed(stream, bytes, layout.idat, work);
  let produced = 0;
  try {
    for await (const received of stream as AsyncIterable<Uint8Array>) {
      // zlib hands out chunks of at most INFLATE_CHUNK bytes; anything larger is still counted in such pieces.
      for (let at = 0; at < received.length; at += INFLATE_CHUNK) {
        const piece = received.subarray(at, Math.min(received.length, at + INFLATE_CHUNK));
        // The hard stop: the count is checked before the piece is used, and nothing past `expected` is ever used.
        produced += piece.length;
        work.inflated += piece.length;
        work.checkpoint();
        const over = produced - expected;
        take(piece, over > 0 ? piece.length - over : piece.length);
        if (over > 0) throw damaged('image-overrun', firstIdat);
      }
    }
  } catch (error) {
    throw inflateError(error, produced, expected, firstIdat);
  } finally {
    clearInterval(watchdog);
    stream.destroy();
    await closed;
    await feeding;
  }
  if (produced < expected) throw damaged('image-underrun', firstIdat);
  // zlib stops counting the input at the end of the stream: any byte it did not take is after the end.
  if (stream.bytesWritten < layout.idatBytes) throw damaged('image-data-after-end', offsetOf(layout.idat, stream.bytesWritten));
  return out;
}
