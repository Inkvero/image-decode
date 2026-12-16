// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

/** The limits of one call. Each can be lowered; none can be raised above its hard maximum. */
export interface DecodeLimits {
  /** The most bytes the input may have. Default and hard maximum 20,000,000. */
  maxBytes: number;
  /** The most pixels (width x height) the image may have, checked before anything is allocated for it. Default and hard maximum 40,000,000. */
  maxPixels: number;
  /** The most pixels the width or the height may have. Default and hard maximum 20,000. */
  maxSide: number;
  /** The time limit of the call, in milliseconds. Default 10,000; hard maximum 60,000. */
  timeoutMs: number;
}

/** The default limits, for one page scanned at up to 600 dpi, in a file of up to 20 MB. */
export const DEFAULT_LIMITS: Readonly<DecodeLimits> = Object.freeze({
  maxBytes: 20_000_000,
  maxPixels: 40_000_000,
  maxSide: 20_000,
  timeoutMs: 10_000,
});

/** The highest value each limit can be given. */
export const HARD_LIMITS: Readonly<DecodeLimits> = Object.freeze({
  maxBytes: 20_000_000,
  maxPixels: 40_000_000,
  maxSide: 20_000,
  timeoutMs: 60_000,
});

// Fixed caps on the structure of the file. They are not options: every file this version accepts is far inside them.

/** The most marker segments from the start of the image to the scan header, both counted (`maxSegments`). */
export const MAX_SEGMENTS = 256;

/** The most bytes from the start of the image to the end of the scan header, fill bytes included (`maxHeaderBytes`). */
export const MAX_HEADER_BYTES = 1_000_000;

/**
 * The most bytes allowed after the end-of-image marker (or after the `IEND` chunk of a PNG file), of any value; they
 * are ignored. Some scanners pad the image to a multiple of 4 bytes; an appended payload is longer and refused, unless
 * it is further complete JPEG images (`trailing.ts`), after the last of which the same 16 bytes are allowed. A PNG
 * file has no such exception.
 */
export const MAX_TRAILING_BYTES = 16;

/** The highest table number (quantisation and Huffman tables are numbered 0 to 3). */
export const MAX_TABLE_ID = 3;

/** The most symbols one Huffman table may hold. */
export const MAX_HUFFMAN_SYMBOLS = 256;

/** The most blocks one MCU of an interleaved scan may hold (T.81 B.2.3). */
export const MAX_BLOCKS_PER_MCU = 10;

/**
 * The most energy a luma block may have: the sum of the squares of its dequantised coefficients, at most 2,047
 * squared. Within it, the integer inverse DCT gives the same samples as the SIMD versions of the same method, which
 * keep some intermediate values in 16 bits (libjpeg-turbo's NEON, SSE2 and AVX2 code):
 *
 * - Write N for the square root of the energy (the norm of the block). The first pass maps each column x of the
 *   block to 8 values, each a fixed linear form in x divided by 2^11 and rounded. The largest of the eight forms,
 *   with the 13-bit constants used here, has a norm of 11.31382 x 2^11 (the exact transform has 4 x sqrt(8), about
 *   11.31371), so each first-pass value is at most 11.31382 x |x| + 1/2 in size.
 * - A first-pass value is at most 11.31382 x N + 1/2: within 16 bits while N <= 2,896.
 * - The second pass adds or subtracts two first-pass values of one row, from two columns x and y: at most
 *   11.31382 x (|x| + |y|) + 1 <= 11.31382 x sqrt(2) x N + 1 = 16.00011 x N + 1. Within 16 bits (32,767) while
 *   N <= 2,047.85. That is the tightest step, so the bound is 2,047.
 * - In the first pass, a sum of two dequantised coefficients is at most sqrt(2) x N, about 2,895: far inside 16 bits.
 *
 * Real images stay far below it: the coefficients of 8-bit samples (-128 to 127 after the level shift) have a norm
 * of at most 8 x 128 = 1,024, and quantisation moves each coefficient by at most half its quantisation value, so by
 * at most half the norm of the table (at most 4 x 255 = 1,020, for a table of 255 everywhere). Scans and harsh test
 * patterns written by encoders measure up to about 1,140.
 */
export const MAX_BLOCK_ENERGY: number = 2_047 * 2_047;

/** The bytes the scan data is read in between two checks of the time limit and the abort signal. */
export const SCAN_CHUNK = 65_536;

// PNG.

/** The most chunks a PNG file may have, `IHDR` and `IEND` included (`maxChunks`). */
export const MAX_CHUNKS = 4_096;

/** The largest chunk length, width and height the PNG format allows: 2^31 - 1. */
export const MAX_PNG_NUMBER = 0x7fff_ffff;

/** The bytes a chunk's CRC is computed over between two checks of the time limit and the abort signal. */
export const CRC_SLICE = 65_536;

/** The most image data given to zlib at once; each piece comes after a check of the time limit and the abort signal. */
export const INFLATE_PIECE = 65_536;

/** The size of zlib's output chunks: the most inflated bytes taken between two checks, and past the expected size. */
export const INFLATE_CHUNK = 16_384;

/** How often the time limit and the abort signal are checked while a call waits on zlib, in milliseconds. */
export const WATCHDOG_MS = 10;

/**
 * The most bytes the image data of an accepted PNG file inflates to: a filter byte for each of at most 20,000 rows
 * (`maxSide`) and 4 bytes for each of at most 40,000,000 pixels (`maxPixels`, RGBA).
 */
export const MAX_INFLATED_BYTES = 160_020_000;
