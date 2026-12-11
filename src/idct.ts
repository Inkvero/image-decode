// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0 AND IJG
//
// The lines of jidctint.c in libjpeg-turbo 3.2.1, which this file follows:
// This file was part of the Independent JPEG Group's software:
// Copyright (C) 1991-1998, Thomas G. Lane.
// Modification developed 2002-2018 by Guido Vollbeding.
// libjpeg-turbo Modifications:
// Copyright (C) 2015, 2020, 2022, 2026, D. R. Commander.
// For conditions of distribution and use, see the accompanying README.ijg
// file.

// The inverse DCT of one 8 x 8 block, in integers. A TypeScript translation of jpeg_idct_islow in jidctint.c of the
// Independent JPEG Group's software, as carried in libjpeg-turbo: see NOTICE and README.ijg for its origin, its
// licence and what was changed. It is the Loeffler-Ligtenberg-Moschytz factorisation (ICASSP 1989), applied to the
// columns and then to the rows, with 13-bit constants and 2 extra bits of precision between the two passes.

/** Bits of the fixed-point constants. */
const CONST_BITS = 13;
/** Extra bits kept between the column pass and the row pass. */
const PASS1_BITS = 2;

const c = (k: number): number => Math.cos((k * Math.PI) / 16);
const fix = (x: number): number => Math.round(x * (1 << CONST_BITS));

// The rotations of the factorisation, each scaled by sqrt(2) (c(k) = cos(k pi / 16)).
export const FIX_0_298631336: number = fix(Math.SQRT2 * (-c(1) + c(3) + c(5) - c(7)));
export const FIX_0_390180644: number = fix(Math.SQRT2 * (c(3) - c(5)));
export const FIX_0_541196100: number = fix(Math.SQRT2 * c(6));
export const FIX_0_765366865: number = fix(Math.SQRT2 * (c(2) - c(6)));
export const FIX_0_899976223: number = fix(Math.SQRT2 * (c(3) - c(7)));
export const FIX_1_175875602: number = fix(Math.SQRT2 * c(3));
export const FIX_1_501321110: number = fix(Math.SQRT2 * (c(1) + c(3) - c(5) - c(7)));
export const FIX_1_847759065: number = fix(Math.SQRT2 * (c(2) + c(6)));
export const FIX_1_961570560: number = fix(Math.SQRT2 * (c(3) + c(5)));
export const FIX_2_053119869: number = fix(Math.SQRT2 * (c(1) + c(3) - c(5) + c(7)));
export const FIX_2_562915447: number = fix(Math.SQRT2 * (c(1) + c(3)));
export const FIX_3_072711026: number = fix(Math.SQRT2 * (c(1) + c(3) + c(5) - c(7)));

/** The natural (row-major) index of the k-th coefficient in zigzag order (T.81 Figure A.6). */
export const ZIGZAG: Uint8Array = Uint8Array.from([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30,
  37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]);

/**
 * The inverse DCT of `block` (64 dequantised coefficients in natural order; the caller keeps each block's energy,
 * the sum of the squared coefficients, within `MAX_BLOCK_ENERGY`, so every value here stays far inside 2^31).
 * Writes the top-left `cols` x `rows` samples (level-shifted by 128 and clamped to 0..255) into `out` at `at`, rows
 * `stride` bytes apart. `ws` is a work area of 64 numbers.
 */
export function inverseDct(block: Int32Array, ws: Int32Array, out: Uint8Array, at: number, stride: number, cols: number, rows: number): void {
  // Pass 1: the columns, into ws, scaled up by 2^PASS1_BITS.
  for (let col = 0; col < 8; col += 1) {
    const d0 = block[col]!;
    const d1 = block[8 + col]!;
    const d2 = block[16 + col]!;
    const d3 = block[24 + col]!;
    const d4 = block[32 + col]!;
    const d5 = block[40 + col]!;
    const d6 = block[48 + col]!;
    const d7 = block[56 + col]!;
    if ((d1 | d2 | d3 | d4 | d5 | d6 | d7) === 0) {
      // Only the DC term: the column is flat (the full computation gives the same value).
      const dc = d0 * (1 << PASS1_BITS);
      for (let row = 0; row < 8; row += 1) ws[row * 8 + col] = dc;
      continue;
    }
    // Even part.
    const z1 = (d2 + d6) * FIX_0_541196100;
    const t2 = z1 - d6 * FIX_1_847759065;
    const t3 = z1 + d2 * FIX_0_765366865;
    const t0 = (d0 + d4) * (1 << CONST_BITS);
    const t1 = (d0 - d4) * (1 << CONST_BITS);
    const e10 = t0 + t3;
    const e13 = t0 - t3;
    const e11 = t1 + t2;
    const e12 = t1 - t2;
    // Odd part.
    const z5 = (d7 + d3 + d5 + d1) * FIX_1_175875602;
    const z1o = -(d7 + d1) * FIX_0_899976223;
    const z2o = -(d5 + d3) * FIX_2_562915447;
    const z3o = z5 - (d7 + d3) * FIX_1_961570560;
    const z4o = z5 - (d5 + d1) * FIX_0_390180644;
    const o0 = d7 * FIX_0_298631336 + z1o + z3o;
    const o1 = d5 * FIX_2_053119869 + z2o + z4o;
    const o2 = d3 * FIX_3_072711026 + z2o + z3o;
    const o3 = d1 * FIX_1_501321110 + z1o + z4o;
    const shift = CONST_BITS - PASS1_BITS;
    const round = 1 << (shift - 1);
    ws[col] = (e10 + o3 + round) >> shift;
    ws[56 + col] = (e10 - o3 + round) >> shift;
    ws[8 + col] = (e11 + o2 + round) >> shift;
    ws[48 + col] = (e11 - o2 + round) >> shift;
    ws[16 + col] = (e12 + o1 + round) >> shift;
    ws[40 + col] = (e12 - o1 + round) >> shift;
    ws[24 + col] = (e13 + o0 + round) >> shift;
    ws[32 + col] = (e13 - o0 + round) >> shift;
  }
  // Pass 2: the rows, scaled down by 2^(CONST_BITS + PASS1_BITS + 3), level-shifted and clamped.
  const shift = CONST_BITS + PASS1_BITS + 3;
  const round = 1 << (shift - 1);
  for (let row = 0; row < rows; row += 1) {
    const r = row * 8;
    const d0 = ws[r]!;
    const d1 = ws[r + 1]!;
    const d2 = ws[r + 2]!;
    const d3 = ws[r + 3]!;
    const d4 = ws[r + 4]!;
    const d5 = ws[r + 5]!;
    const d6 = ws[r + 6]!;
    const d7 = ws[r + 7]!;
    const z1 = (d2 + d6) * FIX_0_541196100;
    const t2 = z1 - d6 * FIX_1_847759065;
    const t3 = z1 + d2 * FIX_0_765366865;
    const t0 = (d0 + d4) * (1 << CONST_BITS);
    const t1 = (d0 - d4) * (1 << CONST_BITS);
    const e10 = t0 + t3;
    const e13 = t0 - t3;
    const e11 = t1 + t2;
    const e12 = t1 - t2;
    // Odd part.
    const z5 = (d7 + d3 + d5 + d1) * FIX_1_175875602;
    const z1o = -(d7 + d1) * FIX_0_899976223;
    const z2o = -(d5 + d3) * FIX_2_562915447;
    const z3o = z5 - (d7 + d3) * FIX_1_961570560;
    const z4o = z5 - (d5 + d1) * FIX_0_390180644;
    const o0 = d7 * FIX_0_298631336 + z1o + z3o;
    const o1 = d5 * FIX_2_053119869 + z2o + z4o;
    const o2 = d3 * FIX_3_072711026 + z2o + z3o;
    const o3 = d1 * FIX_1_501321110 + z1o + z4o;
    const o = at + row * stride;
    if (cols === 8) {
      out[o] = clamp(((e10 + o3 + round) >> shift) + 128);
      out[o + 1] = clamp(((e11 + o2 + round) >> shift) + 128);
      out[o + 2] = clamp(((e12 + o1 + round) >> shift) + 128);
      out[o + 3] = clamp(((e13 + o0 + round) >> shift) + 128);
      out[o + 4] = clamp(((e13 - o0 + round) >> shift) + 128);
      out[o + 5] = clamp(((e12 - o1 + round) >> shift) + 128);
      out[o + 6] = clamp(((e11 - o2 + round) >> shift) + 128);
      out[o + 7] = clamp(((e10 - o3 + round) >> shift) + 128);
    } else {
      const v = [e10 + o3, e11 + o2, e12 + o1, e13 + o0, e13 - o0, e12 - o1, e11 - o2, e10 - o3];
      for (let x = 0; x < cols; x += 1) out[o + x] = clamp(((v[x]! + round) >> shift) + 128);
    }
  }
}

const clamp = (x: number): number => (x < 0 ? 0 : x > 255 ? 255 : x);
