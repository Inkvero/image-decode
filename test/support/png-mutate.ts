// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Seeded mutations of small PNG files in the accepted form. One to three mutations a case, from the twelve kinds the
// plan lists. Each structural mutation is made both with the CRC left stale (to reach the `crc` refusal) and with the
// CRCs recomputed (to reach the rule behind it). The Adler-32 of the image data is never recomputed, so a change to
// the data ends in an error or in the original's luma.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { chunk, chunksOf, concat, CHANNELS, lcg, plte, png, rowsOf, trns, type ColourType } from './png.ts';

export interface Seed {
  name: string;
  bytes: Uint8Array;
  /** The width, height and colour type, for the streams made to the wrong size. */
  w: number;
  h: number;
  type: ColourType;
}

const pngsuite = (name: string): Uint8Array => new Uint8Array(readFileSync(join(import.meta.dirname, '..', 'fixtures', 'pngsuite', name)));

function seedOf(name: string, bytes: Uint8Array): Seed {
  const head = chunksOf(bytes)[0]!;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  return {
    name,
    bytes,
    w: dv.getUint32(head.at + 8),
    h: dv.getUint32(head.at + 12),
    type: bytes[head.at + 17] as ColourType,
  };
}

/** The seeds: one for each colour type, palette and tRNS variants, a many-IDAT file, a file rich in ancillary chunks, and four PngSuite files. */
export function pngSeeds(): Seed[] {
  const next = lcg(99);
  const sample = () => next(256);
  const file = (type: ColourType, w: number, h: number, extra: Partial<Parameters<typeof png>[0]> = {}) => png({ w, h, type, rows: rowsOf(w, h, type, sample), filterOf: 'mixed', ...extra });
  const colours = Uint8Array.from({ length: 24 }, sample);
  return [
    seedOf('grey', file(0, 19, 11)),
    seedOf('rgb', file(2, 13, 9)),
    seedOf('palette', png({ w: 17, h: 8, type: 3, rows: rowsOf(17, 8, 3, (i) => i % 8), before: [plte(8, colours)], filterOf: 'mixed' })),
    seedOf('palette with tRNS', png({ w: 17, h: 8, type: 3, rows: rowsOf(17, 8, 3, (i) => i % 8), before: [plte(8, colours), trns(0, 128, 255)], filterOf: 'mixed' })),
    seedOf('grey and alpha', file(4, 15, 10)),
    seedOf('rgba', file(6, 12, 10)),
    seedOf('grey with tRNS', file(0, 16, 8, { before: [trns(0, 100)] })),
    seedOf('rgb with tRNS', file(2, 11, 7, { before: [trns(0, 3, 0, 4, 0, 5)] })),
    seedOf('rgb with a suggested palette', file(2, 11, 7, { before: [plte(5)] })),
    seedOf('many IDAT chunks', file(6, 40, 30, { idatSize: 16 })),
    seedOf(
      'ancillary chunks',
      file(2, 21, 14, {
        before: [chunk('sRGB', [0]), chunk('pHYs', new Uint8Array(9)), chunk('gAMA', new Uint8Array(4)), chunk('eXIf', new Uint8Array(30)), chunk('iTXt', new Uint8Array(24))],
        after: [chunk('tEXt', [97, 0, 98]), chunk('tIME', new Uint8Array(7))],
        trailing: [1, 2],
      }),
    ),
    ...['basn0g08.png', 'basn2c08.png', 'basn3p08.png', 'basn6a08.png'].map((f) => seedOf(f, pngsuite(f))),
  ];
}

const LENGTHS = (remaining: number, own: number): number[] => [0, 1, own - 1, own + 1, remaining, remaining + 1, 0x7fff_ffff, 0x8000_0000, 0xffff_ffff];

const be32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** The same bytes with the CRC of every chunk that fits computed again. */
export function fixAllCrcs(bytes: Uint8Array, crc: (b: Uint8Array) => number): Uint8Array {
  const out = bytes.slice();
  for (let at = 8; at + 12 <= out.length; ) {
    const length = ((out[at]! << 24) | (out[at + 1]! << 16) | (out[at + 2]! << 8) | out[at + 3]!) >>> 0;
    if (at + 12 + length > out.length) break;
    out.set(be32(crc(out.subarray(at + 4, at + 8 + length))), at + 8 + length);
    at += 12 + length;
  }
  return out;
}

export interface Mutated {
  bytes: Uint8Array;
  /** Whether the palette or the transparency of the file differ from the seed's: another valid image is then allowed. */
  valuesOnly: boolean;
  kinds: number[];
}

export interface Streams {
  /** A stream of zeros that inflates to far more than any seed holds. */
  bomb: Uint8Array;
}

/** One to three mutations of a seed. `crc` computes a CRC-32 (the tests pass `zlib.crc32`). */
export function mutatePng(seed: Seed, next: () => number, crc: (b: Uint8Array) => number, streams: Streams): Mutated {
  let bytes: Uint8Array = seed.bytes;
  const pick = (n: number): number => Math.floor(next() * n);
  const kinds: number[] = [];
  const recompute = next() < 0.5;
  for (let round = 1 + pick(3); round > 0; round -= 1) {
    const list = chunksOf(bytes);
    if (list.length === 0) break;
    const c = list.length > 0 ? list[pick(list.length)]! : { type: 'IHDR', at: 8, length: 13 };
    const ofType = (type: string) => list.find((x) => x.type === type);
    const kind = pick(12) + 1;
    kinds.push(kind);
    const cut = (from: number, to: number) => concat(bytes.subarray(0, from), bytes.subarray(to));
    switch (kind) {
      case 1: {
        bytes = bytes.slice();
        const target = [c, ofType('IHDR') ?? c, ofType('PLTE') ?? c, ofType('tRNS') ?? c][pick(4)]!;
        const at = pick(3) === 0 ? pick(bytes.length) : target.at + pick(12 + target.length);
        bytes[Math.min(at, bytes.length - 1)] = pick(256);
        break;
      }
      case 2: {
        bytes = bytes.slice();
        const values = LENGTHS(bytes.length - c.at - 8, c.length);
        bytes.set(be32(values[pick(values.length)]! >>> 0), c.at);
        break;
      }
      case 3: {
        bytes = bytes.slice();
        const m = pick(6);
        if (m < 4) bytes[c.at + 4 + m] ^= 0x20;
        else if (m === 4) bytes[c.at + 4 + pick(4)] = [0x30, 0x00, 0x20, 0x7b, 0xe9, 0xff][pick(6)]!;
        else bytes.set(Array.from(['IDAX', 'tRNS', 'PLTE', 'IHDR', 'ABCD', 'IEND', 'IDAT', 'iDAT'][pick(8)]!, (ch) => ch.charCodeAt(0)), c.at + 4);
        break;
      }
      case 4: {
        const m = pick(8);
        const piece = (x: { at: number; length: number }) => bytes.subarray(x.at, x.at + 12 + x.length);
        const rebuild = (parts: Uint8Array[]) => concat(bytes.subarray(0, 8), ...parts, bytes.subarray(list.length > 0 ? list.at(-1)!.at + 12 + list.at(-1)!.length : 8));
        const parts = list.map(piece);
        if (m === 0 && list.length > 1) {
          const a = pick(list.length);
          const b = pick(list.length);
          [parts[a], parts[b]] = [parts[b]!, parts[a]!];
          bytes = rebuild(parts);
        } else if (m === 1 && ofType('PLTE')) {
          const k = list.findIndex((x) => x.type === 'PLTE');
          const [p] = parts.splice(k, 1);
          parts.splice(parts.length - 1, 0, p!);
          bytes = rebuild(parts);
        } else if (m === 2 && ofType('tRNS')) {
          const k = list.findIndex((x) => x.type === 'tRNS');
          const [p] = parts.splice(k, 1);
          parts.splice(1, 0, p!);
          bytes = rebuild(parts);
        } else if (m === 3) {
          const k = pick(list.length);
          parts.splice(k, 0, parts[k]!);
          bytes = rebuild(parts);
        } else if (m === 4) {
          parts.splice(pick(list.length), 1);
          bytes = rebuild(parts);
        } else if (m === 5) {
          const types = ['IHDR', 'PLTE', 'tRNS', 'IEND'];
          const k = list.findIndex((x) => x.type === types[pick(4)]);
          if (k >= 0) parts.splice(k, 0, parts[k]!);
          bytes = rebuild(parts);
        } else if (m === 6) {
          const first = list.findIndex((x) => x.type === 'IDAT');
          if (first >= 0) parts.splice(first + 1, 0, chunk('tEXt', [97, 0, 98]));
          bytes = rebuild(parts);
        } else {
          bytes = bytes.slice(0, pick(bytes.length));
        }
        break;
      }
      case 5: {
        const idats = list.filter((x) => x.type === 'IDAT');
        if (idats.length === 0) break;
        const data = concat(...idats.map((x) => bytes.subarray(x.at + 8, x.at + 8 + x.length)));
        const sizes = [() => 1, () => 1 + pick(64), () => 8_192, () => 65_536, () => 1 + pick(data.length + 1)];
        const size = sizes[pick(sizes.length)]!();
        const pieces: Uint8Array[] = [];
        for (let at = 0; at < data.length; at += size) {
          if (pick(6) === 0) pieces.push(chunk('IDAT'));
          pieces.push(chunk('IDAT', data.subarray(at, at + size)));
        }
        const first = idats[0]!.at;
        const last = idats.at(-1)!;
        bytes = concat(bytes.subarray(0, first), ...pieces, bytes.subarray(last.at + 12 + last.length));
        break;
      }
      case 6: {
        const idats = list.filter((x) => x.type === 'IDAT');
        if (idats.length === 0) break;
        const data = concat(...idats.map((x) => bytes.subarray(x.at + 8, x.at + 8 + x.length)));
        const m = pick(13);
        let z: Uint8Array = data.slice();
        const expected = seed.h * (1 + seed.w * CHANNELS[seed.type]);
        if (m === 0) z[pick(2)] = pick(256);
        else if (m === 1) z[0] = [0x08, 0x88, 0x98, 0xf8, 0x77][pick(5)]!;
        else if (m === 2) z[1] ^= 0x20;
        else if (m === 3) z[2 + pick(Math.max(1, z.length - 2))]! ^= 1 << pick(8);
        else if (m === 4) z[2] = (z[2]! & 0xf8) | 0x07;
        else if (m === 5) z = concat(z.subarray(0, 2), [0x01, 0x05, 0x00, 0xfa, 0xfe, 1, 2, 3, 4, 5]);
        else if (m === 6) z[z.length - 1 - pick(4)] = pick(256);
        else if (m === 7) z = z.subarray(0, z.length - 4 + pick(2));
        else if (m === 8) z = z.subarray(0, pick(z.length + 1));
        else if (m === 9) z = concat(z, pick(2) === 0 ? deflateSync(new Uint8Array([1, 2, 3])) : Array.from({ length: 1 + pick(40) }, () => pick(256)));
        else if (m === 10) z = streams.bomb;
        else if (m === 12 && z.length >= 2) {
          // A smaller window than the data may use: CINFO lowered, with the check bits of FLG computed again.
          z[0] = (pick(7) << 4) | 8;
          const flg = z[1]! & 0xe0;
          z[1] = flg + ((31 - (((z[0]! << 8) | flg) % 31)) % 31);
        }
        else z = deflateSync(new Uint8Array(expected + (pick(2) === 0 ? -1 : 1)));
        // The same IDAT layout: one chunk with the damaged data.
        const first = idats[0]!.at;
        const last = idats.at(-1)!;
        bytes = concat(bytes.subarray(0, first), chunk('IDAT', z), bytes.subarray(last.at + 12 + last.length));
        break;
      }
      case 7: {
        bytes = bytes.slice();
        const at = 16;
        const m = pick(9);
        const sizes = [0, 1, 20_000, 20_001, 2_000, 2_001, 0x7fff_ffff, 0x8000_0000, 4_000];
        if (m < 2) bytes.set(be32(sizes[pick(sizes.length)]!), at + 4 * m);
        else if (m === 2) bytes[at + 8] = [1, 2, 3, 4, 7, 16][pick(6)]!;
        else if (m === 3) bytes[at + 9] = [1, 5, 7, 0, 2, 3, 4, 6][pick(8)]!;
        else if (m === 4) bytes[at + 10] = 1;
        else if (m === 5) bytes[at + 11] = 1;
        else if (m === 6) bytes[at + 12] = 1 + pick(2);
        else bytes.set(be32(sizes[pick(sizes.length)]!), at + 4 * pick(2));
        break;
      }
      case 8: {
        const p = ofType('PLTE');
        const t = ofType('tRNS');
        const m = pick(9);
        const at = (x: { at: number; length: number }, length: number) => concat(bytes.subarray(0, x.at), chunk(m < 4 ? 'PLTE' : 'tRNS', Array.from({ length }, () => pick(256))), bytes.subarray(x.at + 12 + x.length));
        if (m < 4 && p) bytes = at(p, [0, 1 + pick(2) + 3 * pick(5), 769, 3 * pick(257)][m]!);
        else if (m < 4) bytes = concat(bytes.subarray(0, 33), chunk('PLTE', new Uint8Array([0, 3, 9, 12, 24, 100][pick(6)]!)), bytes.subarray(33));
        else if (t) bytes = at(t, [0, 1, 2, 3, 6, 7, 300][pick(7)]!);
        else bytes = concat(bytes.subarray(0, 33), chunk('tRNS', Array.from({ length: [0, 1, 2, 6, 300][pick(5)]! }, () => pick(256))), bytes.subarray(33));
        break;
      }
      case 9: {
        const m = pick(3);
        if (m === 0) bytes = bytes.slice(0, pick(bytes.length));
        else if (m === 1) bytes = bytes.slice(0, list[pick(list.length)]!.at + (pick(2) === 0 ? 0 : 12 + list[0]!.length));
        else {
          const k = list[pick(list.length)]!;
          bytes = bytes.slice(0, k.at + 8 + k.length + pick(4));
        }
        break;
      }
      case 10:
        bytes = concat(bytes, Array.from({ length: pick(41) }, () => pick(256)));
        break;
      case 11: {
        const target = [4_095, 4_096, 4_097][pick(3)]!;
        const idat = list.findIndex((x) => x.type === 'IDAT');
        const before = list.length;
        const fill = Array.from({ length: Math.max(0, target - before) }, () => chunk('tEXt', [97, 0, 98]));
        const at = idat >= 0 ? list[idat]!.at : list.at(-1)!.at;
        bytes = concat(bytes.subarray(0, at), ...fill, bytes.subarray(at));
        break;
      }
      default: {
        const at = pick(bytes.length);
        if (pick(2) === 0) bytes = concat(bytes.subarray(0, at), Array.from({ length: 1 + pick(8) }, () => pick(256)), bytes.subarray(at));
        else bytes = cut(at, Math.min(bytes.length, at + 1 + pick(40)));
      }
    }
  }
  // The chunk CRCs: left stale (as the mutation left them), or computed again.
  if (recompute) bytes = fixAllCrcs(bytes, crc);
  // A change to the palette or the transparency, in its values or by its chunk being renamed or removed, makes the
  // file another valid image: the luma may then differ from the original's (the other readers must still agree).
  const meaning = (b: Uint8Array): string =>
    chunksOf(b)
      .filter((c) => c.type === 'PLTE' || c.type === 'tRNS')
      .map((c) => `${c.type}:${Buffer.from(b.subarray(c.at + 8, c.at + 8 + c.length)).toString('hex')}`)
      .join('|');
  const valuesOnly = meaning(bytes) !== meaning(seed.bytes);
  return { bytes, valuesOnly, kinds };
}
