// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The scan decoder: Huffman decoding of every block of the single baseline scan (T.81 F.2), the luma blocks
// dequantised and inverse-transformed into the output, the other components' blocks decoded only to keep the bit
// position and then dropped. It reads only the scan data the parser delimited, allocates the output (width x height
// bytes) and a few fixed-size tables, and checks the time limit and the abort signal at every MCU row.

import { damaged } from './errors.ts';
import { inverseDct, ZIGZAG } from './idct.ts';
import { MAX_BLOCK_ENERGY } from './limits.ts';
import type { HuffmanTable, JpegFrame } from './parse.ts';
import type { Work } from './work.ts';

/** Bits looked up at once when decoding a Huffman code. */
const LOOKUP_BITS = 9;

/** A Huffman table ready for decoding: a direct lookup for short codes, and the canonical code ranges (T.81 F.2.2.3). */
interface Decoder {
  /** For each `LOOKUP_BITS`-bit prefix: (length << 8) | symbol of the code it starts with, or 0 for a longer code. */
  fast: Uint16Array;
  /** The largest code of each length (index 1 to 16), or -1 when there is none. */
  maxCode: Int32Array;
  /** For each length: the index in `symbols` of its first code, minus that code. */
  offset: Int32Array;
  symbols: Uint8Array;
}

function decoderOf(table: HuffmanTable): Decoder {
  const fast = new Uint16Array(1 << LOOKUP_BITS);
  const maxCode = new Int32Array(17).fill(-1);
  const offset = new Int32Array(17);
  let code = 0;
  let index = 0;
  for (let length = 1; length <= 16; length += 1) {
    const n = table.counts[length - 1]!;
    offset[length] = index - code;
    for (let k = 0; k < n; k += 1) {
      if (length <= LOOKUP_BITS) {
        const spread = LOOKUP_BITS - length;
        const entry = (length << 8) | table.symbols[index]!;
        fast.fill(entry, code << spread, (code + 1) << spread);
      }
      code += 1;
      index += 1;
    }
    if (n > 0) maxCode[length] = code - 1;
    code *= 2;
  }
  return { fast, maxCode, offset, symbols: table.symbols };
}

/**
 * Reads the bits of the scan data. Past the end of the current restart interval (a marker, or the end of the scan
 * data) it supplies zero bits as padding, and using any of them is `DAMAGED` (`scan-underrun`).
 */
class BitReader {
  private readonly bytes: Uint8Array;
  private readonly end: number;
  pos: number;
  private buf = 0;
  /** Bits in `buf`, padding included. */
  private count = 0;
  /** Padding bits at the end of `buf`. */
  private pad = 0;
  private atMarker = false;

  constructor(bytes: Uint8Array, start: number, end: number) {
    this.bytes = bytes;
    this.pos = start;
    this.end = end;
  }

  private fill(): void {
    while (this.count <= 24) {
      if (!this.atMarker) {
        if (this.pos >= this.end) {
          this.atMarker = true;
        } else {
          const b = this.bytes[this.pos]!;
          if (b !== 0xff) {
            this.pos += 1;
            this.buf = (this.buf << 8) | b;
            this.count += 8;
            continue;
          }
          // Inside the scan data an FF is a stuffed FF 00, or the start of a marker (the parser checked which).
          if (this.bytes[this.pos + 1] === 0x00) {
            this.pos += 2;
            this.buf = (this.buf << 8) | 0xff;
            this.count += 8;
            continue;
          }
          this.atMarker = true;
        }
      }
      this.buf <<= 8;
      this.count += 8;
      this.pad += 8;
    }
  }

  private used(): void {
    if (this.count < this.pad) throw damaged('scan-underrun', this.pos);
  }

  /** Decodes one Huffman symbol. */
  symbol(d: Decoder): number {
    if (this.count < 16) this.fill();
    const entry = d.fast[(this.buf >>> (this.count - LOOKUP_BITS)) & ((1 << LOOKUP_BITS) - 1)]!;
    if (entry !== 0) {
      this.count -= entry >> 8;
      this.used();
      return entry & 0xff;
    }
    for (let length = LOOKUP_BITS + 1; length <= 16; length += 1) {
      const code = (this.buf >>> (this.count - length)) & ((1 << length) - 1);
      if (code <= d.maxCode[length]!) {
        this.count -= length;
        this.used();
        return d.symbols[d.offset[length]! + code]!;
      }
    }
    // No code of up to 16 bits matches: a bad code, or one cut off by the end of the data.
    throw damaged(this.count - this.pad < 16 ? 'scan-underrun' : 'huffman-code', this.pos);
  }

  /** Reads `n` (1 to 11) bits and extends them to a signed value (T.81 F.2.2.1). */
  value(n: number): number {
    if (this.count < n) this.fill();
    const v = (this.buf >>> (this.count - n)) & ((1 << n) - 1);
    this.count -= n;
    this.used();
    return v < 1 << (n - 1) ? v - (1 << n) + 1 : v;
  }

  /**
   * Ends a restart interval or the scan: what is left may only be the padding bits of the last byte, and the next
   * bytes must be the marker. Then steps over the marker when `restart` is set, ready for the next interval.
   */
  finish(restart: boolean): void {
    if (this.count - this.pad >= 8) throw damaged('scan-overrun', this.pos);
    if (!this.atMarker && this.pos < this.end && !(this.bytes[this.pos] === 0xff && this.bytes[this.pos + 1] !== 0x00)) throw damaged('scan-overrun', this.pos);
    if (restart) {
      // The parser checked that a restart marker follows, after any fill bytes, inside the scan data.
      while (this.bytes[this.pos] === 0xff) this.pos += 1;
      this.pos += 1;
    }
    this.buf = 0;
    this.count = 0;
    this.pad = 0;
    this.atMarker = false;
  }
}

interface ComponentPlan {
  dc: Decoder;
  ac: Decoder;
  h: number;
  v: number;
}

/** Decodes the AC coefficients of a block that is not used, only to move past its bits. */
function skipBlock(reader: BitReader, c: ComponentPlan, at: () => number): void {
  const s = reader.symbol(c.dc);
  if (s !== 0) reader.value(s);
  for (let k = 1; k < 64; ) {
    const rs = reader.symbol(c.ac);
    const size = rs & 15;
    const run = rs >> 4;
    if (size !== 0) {
      k += run;
      if (k > 63) throw damaged('coefficient-overrun', at());
      reader.value(size);
      k += 1;
    } else if (run === 15) {
      k += 16;
      if (k > 64) throw damaged('coefficient-overrun', at());
    } else break;
  }
}

/**
 * Decodes the scan of `frame` to luma. A generator: it checks the budget and yields at every MCU row. Reads `bytes`
 * only by index, and only inside `[frame.entropyStart, frame.entropyEnd)`.
 */
export function* decodeLuma(bytes: Uint8Array, frame: JpegFrame, work: Work): Generator<void, Uint8Array, void> {
  const { width, height, components, interleaved, mcusPerLine, mcuRows, restartInterval } = frame;
  const cache = new Map<HuffmanTable, Decoder>();
  const decoder = (t: HuffmanTable): Decoder => {
    let d = cache.get(t);
    if (!d) {
      d = decoderOf(t);
      cache.set(t, d);
    }
    return d;
  };
  const plans: ComponentPlan[] = components.map((c) => ({ dc: decoder(c.dc), ac: decoder(c.ac), h: interleaved ? c.h : 1, v: interleaved ? c.v : 1 }));
  const luma = plans[0]!;
  const quant = components[0]!.quant;
  const out = new Uint8Array(width * height);
  const block = new Int32Array(64);
  const ws = new Int32Array(64);
  const reader = new BitReader(bytes, frame.entropyStart, frame.entropyEnd);
  const at = (): number => reader.pos;
  let prediction = 0;
  let left = restartInterval;

  const lumaBlock = (bx: number, by: number): void => {
    const s = reader.symbol(luma.dc);
    if (s !== 0) prediction += reader.value(s);
    block.fill(0);
    let dc = prediction * quant[0]!;
    block[0] = dc;
    let energy = dc * dc;
    let ac = false;
    for (let k = 1; k < 64; ) {
      const rs = reader.symbol(luma.ac);
      const size = rs & 15;
      const run = rs >> 4;
      if (size !== 0) {
        k += run;
        if (k > 63) throw damaged('coefficient-overrun', at());
        const value = reader.value(size) * quant[k]!;
        block[ZIGZAG[k]!] = value;
        energy += value * value;
        ac = true;
        k += 1;
      } else if (run === 15) {
        k += 16;
        if (k > 64) throw damaged('coefficient-overrun', at());
      } else break;
    }
    if (energy > MAX_BLOCK_ENERGY) throw damaged('coefficient-range', at());
    const x0 = bx * 8;
    const y0 = by * 8;
    if (x0 >= width || y0 >= height) return;
    const cols = Math.min(8, width - x0);
    const rows = Math.min(8, height - y0);
    const o = y0 * width + x0;
    if (!ac) {
      // Only the DC term: the block is flat (the full transform gives the same value).
      dc = (dc + 4) >> 3;
      const value = dc < -128 ? 0 : dc > 127 ? 255 : dc + 128;
      for (let y = 0; y < rows; y += 1) out.fill(value, o + y * width, o + y * width + cols);
      return;
    }
    inverseDct(block, ws, out, o, width, cols, rows);
  };

  for (let row = 0; row < mcuRows; row += 1) {
    work.checkpoint();
    yield;
    for (let col = 0; col < mcusPerLine; col += 1) {
      if (restartInterval > 0) {
        if (left === 0) {
          reader.finish(true);
          prediction = 0;
          left = restartInterval;
        }
        left -= 1;
      }
      if (!interleaved) {
        lumaBlock(col, row);
        work.blocks += 1;
        continue;
      }
      for (let ci = 0; ci < plans.length; ci += 1) {
        const p = plans[ci]!;
        for (let v = 0; v < p.v; v += 1) {
          for (let h = 0; h < p.h; h += 1) {
            if (ci === 0) lumaBlock(col * p.h + h, row * p.v + v);
            else skipBlock(reader, p, at);
          }
        }
        work.blocks += p.h * p.v;
      }
    }
  }
  reader.finish(false);
  return out;
}
