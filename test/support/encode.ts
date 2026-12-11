// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Writes scan data bit by bit with the tables of jpeg.ts (`dcTable`, `acTable`): DC category c is the 4-bit code c,
// and an AC symbol is the 8-bit code of its index in AC_SYMBOLS. Enough to make exact blocks, and exact damage.

import { ZIGZAG } from '../../src/idct.ts';
import { AC_SYMBOLS, jpeg, mcuCount, YCC_420, type JpegOptions } from './jpeg.ts';

/** The category (bit size) of a coefficient value (T.81 F.1.2.1). */
export const category = (value: number): number => (value === 0 ? 0 : Math.floor(Math.log2(Math.abs(value))) + 1);

export class BitWriter {
  private readonly bits: number[] = [];

  /** Appends `n` bits of `value`, most significant first. */
  write(value: number, n: number): this {
    for (let k = n - 1; k >= 0; k -= 1) this.bits.push((value >> k) & 1);
    return this;
  }

  /** Appends a coefficient value in `size` bits (negative values as T.81 F.1.2.1 codes them). */
  value(value: number, size: number): this {
    return this.write(value < 0 ? value + (1 << size) - 1 : value, size);
  }

  /** A DC difference: its category's code, then its bits. */
  dc(diff: number): this {
    const size = category(diff);
    this.write(size, 4);
    return size > 0 ? this.value(diff, size) : this;
  }

  /** An AC symbol (run << 4 | size) by its code. */
  ac(symbol: number): this {
    const index = AC_SYMBOLS.indexOf(symbol);
    if (index < 0) throw new Error(`no code for AC symbol ${symbol}`);
    return this.write(index, 8);
  }

  /** A coefficient after `run` zeros. */
  coefficient(run: number, value: number): this {
    const size = category(value);
    return this.ac((run << 4) | size).value(value, size);
  }

  eob(): this {
    return this.ac(0x00);
  }

  zrl(): this {
    return this.ac(0xf0);
  }

  /** A block: DC difference, then [run, value] pairs, then EOB unless the last coefficient is number 63. */
  block(diff: number, ac: [number, number][] = []): this {
    this.dc(diff);
    let k = 1;
    for (const [run, value] of ac) {
      let r = run;
      while (r > 15) {
        this.zrl();
        r -= 16;
      }
      this.coefficient(r, value);
      k += run + 1;
    }
    return k <= 63 ? this.eob() : this;
  }

  get length(): number {
    return this.bits.length;
  }

  /** The bytes, the last one padded with `pad` bits (1 by default), every FF followed by a stuffed 00. */
  bytes(pad: 0 | 1 = 1): number[] {
    const bits = [...this.bits];
    while (bits.length % 8 !== 0) bits.push(pad);
    const out: number[] = [];
    for (let k = 0; k < bits.length; k += 8) {
      let byte = 0;
      for (let b = 0; b < 8; b += 1) byte = (byte << 1) | bits[k + b]!;
      out.push(byte);
      if (byte === 0xff) out.push(0x00);
    }
    return out;
  }
}

/** Scan data of several restart intervals, each written by its own writer, with RST markers between. */
export function intervals(...writers: BitWriter[]): number[] {
  const out: number[] = [];
  writers.forEach((w, k) => {
    if (k > 0) out.push(0xff, 0xd0 + ((k - 1) % 8));
    out.push(...w.bytes());
  });
  return out;
}

/**
 * A complete file in the accepted form whose scan data decodes: every block gets a DC step and a few AC terms from a
 * small seeded generator, and each restart interval is written on its own.
 */
export function decodableJpeg(options: Omit<JpegOptions, 'data'> & { seed?: number } = {}): Uint8Array {
  const width = options.width ?? 16;
  const height = options.height ?? 16;
  const components = options.components ?? YCC_420;
  const interval = options.restartInterval ?? 0;
  const mcus = mcuCount(width, height, components);
  const perMcu = components.length === 1 ? 1 : components.reduce((n, c) => n + c.h * c.v, 0);
  let seed = options.seed ?? 1;
  const next = (n: number): number => {
    seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
    return seed % n;
  };
  const writers: BitWriter[] = [];
  let w = new BitWriter();
  for (let m = 0; m < mcus; m += 1) {
    if (interval > 0 && m > 0 && m % interval === 0) {
      writers.push(w);
      w = new BitWriter();
    }
    for (let b = 0; b < perMcu; b += 1) {
      const ac: [number, number][] = [];
      for (let k = next(4); k > 0; k -= 1) ac.push([next(6), next(61) - 30 || 1]);
      w.block(next(81) - 40, ac);
    }
  }
  writers.push(w);
  return jpeg({ ...options, width, height, components, restartInterval: interval, data: intervals(...writers) });
}

/** The [run, value] pairs of 63 AC coefficients given in natural (row-major) order, read in zigzag order. */
export function acRuns(natural: readonly number[]): [number, number][] {
  const pairs: [number, number][] = [];
  let run = 0;
  for (let k = 1; k < 64; k += 1) {
    const value = natural[ZIGZAG[k]!]!;
    if (value === 0) run += 1;
    else {
      pairs.push([run, value]);
      run = 0;
    }
  }
  return pairs;
}

/**
 * A block whose dequantised coefficients (natural order, `scale` times the quantised values) are concentrated in
 * two columns (or, `transposed`, two rows) `a` and `b`, shaped so that the first pass of the inverse DCT puts its
 * largest value at `at` in both: the case that drives the sum of two values in the second pass to its largest.
 * `norm` is the square root of the energy wanted before rounding.
 */
export function twoLineBlock(norm: number, a: number, b: number, at: number, transposed = false): number[] {
  const out = new Array<number>(64).fill(0);
  const amplitude = norm / Math.SQRT2;
  for (const line of [a, b]) {
    for (let v = 0; v < 8; v += 1) {
      const value = Math.round(amplitude * 0.5 * (v === 0 ? Math.SQRT1_2 : 1) * Math.cos(((2 * at + 1) * v * Math.PI) / 16));
      out[transposed ? line * 8 + v : v * 8 + line] = value;
    }
  }
  return out;
}

/** The energy (sum of squares) of a block. */
export const energyOf = (block: readonly number[]): number => block.reduce((sum, x) => sum + x * x, 0);
