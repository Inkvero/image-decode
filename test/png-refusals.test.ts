// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// One file for each row of the table of the accepted PNG form. Each differs from an accepted file in that point only,
// and must be refused with the code, the reason and the offset the table gives (or accepted, for the rows at the
// edge of the form).

import { deflateSync } from 'node:zlib';
import { decodePngLuma, ImageDecodeError, type ImageDecodeErrorCode } from '../src/index.ts';
import { AFTER_IHDR, chunk, concat, filterImage, ihdr, iend, idats, plte, png, rowsOf, SIGNATURE, trns, type Bytes, type ColourType } from './support/png.ts';

type Expect = { code: ImageDecodeErrorCode; reason?: string; offset?: number; limit?: string; value?: number } | 'accept';

const D = (reason: string, offset: number): Expect => ({ code: 'DAMAGED', reason, offset });
const U = (reason: string, offset: number): Expect => ({ code: 'UNSUPPORTED', reason, offset });
const L = (limit: string, value: number): Expect => ({ code: 'LIMIT_EXCEEDED', limit, value });
const NOT_PNG: Expect = { code: 'NOT_PNG' };

const base = (options: Partial<Parameters<typeof png>[0]> = {}): Uint8Array => png({ w: 4, h: 3, type: 0, ...options });
const pal = (options: Partial<Parameters<typeof png>[0]> = {}): Uint8Array => png({ w: 4, h: 3, type: 3, rows: rowsOf(4, 3, 3, (i) => i % 4), before: [plte(4)], ...options });
const raw = (w: number, h: number, type: ColourType, filterOf = 0): Uint8Array => filterImage(rowsOf(w, h, type, (i, y) => i * 37 + y * 11), type === 0 || type === 3 ? 1 : type === 2 ? 3 : type === 4 ? 2 : 4, filterOf);
const GOOD_Z = deflateSync(raw(4, 3, 0));
const withZ = (z: Bytes, idatSize?: number): Uint8Array => png({ w: 4, h: 3, type: 0, z, idatSize });
const zWith = (at: number, value: number): Uint8Array => {
  const z = Uint8Array.from(GOOD_Z);
  z[at] = value;
  return z;
};
const tEXt = (): Uint8Array => chunk('tEXt', [97, 0, 98]);
const BKGD6 = chunk('bKGD', [0, 1, 0, 2, 0, 3]);
const rgb = (type: 2 | 6, before: Uint8Array[]): Uint8Array => png({ w: 4, h: 3, type, before });

async function check(name: string, bytes: Uint8Array, expected: Expect, options?: Parameters<typeof decodePngLuma>[1]): Promise<void> {
  let caught: unknown;
  let image: Awaited<ReturnType<typeof decodePngLuma>> | undefined;
  try {
    image = await decodePngLuma(bytes, options);
  } catch (error) {
    caught = error;
  }
  if (expected === 'accept') {
    expect(caught, name).toBeUndefined();
    expect(image!.data.length, name).toBe(image!.width * image!.height);
    return;
  }
  expect(caught, `${name}: expected ${expected.code}`).toBeInstanceOf(ImageDecodeError);
  const error = caught as ImageDecodeError;
  expect(error.code, `${name}: ${error.message}`).toBe(expected.code);
  const details: Record<string, unknown> = {};
  if (expected.reason !== undefined) details.reason = expected.reason;
  if (expected.offset !== undefined) details.offset = expected.offset;
  if (expected.limit !== undefined) details.limit = expected.limit;
  if (expected.value !== undefined) details.value = expected.value;
  expect(error.details, name).toEqual(details);
}

type Case = [name: string, make: () => Uint8Array, expected: Expect, options?: Parameters<typeof decodePngLuma>[1]];

const sections: Record<string, Case[]> = {
  'signature': [
    ['a valid file', () => base(), 'accept'],
    ['empty input', () => new Uint8Array(0), NOT_PNG],
    ['fewer than 8 bytes of the signature', () => SIGNATURE.subarray(0, 7), NOT_PNG],
    ['a JPEG', () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]), NOT_PNG],
    ['a changed signature byte', () => { const b = base(); b[3] ^= 0x20; return b; }, NOT_PNG],
    ['a line-ending byte changed (CRLF conversion)', () => { const b = base(); b[4] = 0x0a; return b; }, NOT_PNG],
  ],
  'chunk header, length, type, data and CRC': [
    ['cut inside a chunk header', () => base().subarray(0, 12), D('truncated', 12)],
    ['cut inside IHDR data', () => base().subarray(0, 30), D('truncated', 30)],
    ['cut inside a CRC', () => base().subarray(0, 36), D('truncated', 36)],
    ['no IEND', () => base().subarray(0, base().length - 12), D('truncated', base().length - 12)],
    ['signature only', () => SIGNATURE, D('truncated', 8)],
    ['chunk length 2^31', () => base({ before: [chunk('tEXt', [97, 0, 98], { length: 0x8000_0000 })] }), D('chunk-length', 33)],
    ['chunk length 0xFFFFFFFF', () => base({ before: [chunk('tEXt', [97, 0, 98], { length: 0xffff_ffff })] }), D('chunk-length', 33)],
    ['chunk length 2^31 - 1 that does not fit', () => { const b = base({ before: [chunk('tEXt', [97, 0, 98], { length: 0x7fff_ffff })] }); return b; }, D('truncated', base({ before: [chunk('tEXt', [97, 0, 98], { length: 0x7fff_ffff })] }).length)],
    ['a chunk length that does not match the chunk (the CRC is read from the wrong place)', () => base({ before: [chunk('tEXt', [97, 0, 98], { length: 4 })] }), D('crc', 33)],
    ['a chunk type with a digit', () => base({ before: [chunk('tE1t', [1])] }), D('chunk-type', 33)],
    ['a chunk type with a zero byte', () => base({ before: [chunk('tE\u0000t', [1])] }), D('chunk-type', 33)],
    ['a chunk type with a byte over 127', () => base({ before: [chunk('tEét', [1])] }), D('chunk-type', 33)],
    ['a chunk type with the reserved bit set (a lower-case third letter)', () => base({ before: [chunk('abcD', [1])] }), D('chunk-type', 33)],
    ['a bad CRC in an ancillary chunk', () => base({ before: [chunk('tEXt', [97, 0, 98], { badCrc: true })] }), D('crc', 33)],
    ['a bad CRC in IHDR', () => concat(SIGNATURE, ihdr(4, 3, 0, { badCrc: true }), ...idats(GOOD_Z), iend()), D('crc', 8)],
    ['a bad CRC in IDAT', () => concat(SIGNATURE, ihdr(4, 3, 0), chunk('IDAT', GOOD_Z, { badCrc: true }), iend()), D('crc', 33)],
    ['a bad CRC in IEND', () => concat(SIGNATURE, ihdr(4, 3, 0), ...idats(GOOD_Z), chunk('IEND', [], { badCrc: true })), D('crc', 33 + 12 + GOOD_Z.length)],
  ],
  'the first chunk and IHDR': [
    ['a first chunk that is not IHDR', () => concat(SIGNATURE, tEXt(), base().subarray(8)), D('chunk-order', 8)],
    ['a second IHDR', () => base({ before: [ihdr(4, 3, 0)] }), D('chunk-order', 33)],
    ['IHDR of 12 bytes', () => base({ header: ihdr(4, 3, 0, { length: 12 }) }), D('chunk-length', 8)],
    ['width 0', () => base({ header: ihdr(0, 3, 0) }), D('image-header', 16)],
    ['height 0', () => base({ header: ihdr(4, 0, 0) }), D('image-header', 20)],
    ['width 2^31', () => base({ header: ihdr(0x8000_0000, 3, 0) }), D('image-header', 16)],
    ['height 2^31', () => base({ header: ihdr(4, 0x8000_0000, 0) }), D('image-header', 20)],
    ...[1, 5, 7, 255].map((t): Case => [`colour type ${t}`, () => base({ header: ihdr(4, 3, t) }), D('image-header', 25)]),
    ['grey with a bit depth of 3', () => base({ header: ihdr(4, 3, 0, { depth: 3 }) }), D('image-header', 24)],
    ['palette with a bit depth of 16', () => base({ header: ihdr(4, 3, 3, { depth: 16 }) }), D('image-header', 24)],
    ['RGB with a bit depth of 4', () => base({ header: ihdr(4, 3, 2, { depth: 4 }) }), D('image-header', 24)],
    ['grey and alpha with a bit depth of 2', () => base({ header: ihdr(4, 3, 4, { depth: 2 }) }), D('image-header', 24)],
    ['a compression method of 1', () => base({ header: ihdr(4, 3, 0, { compression: 1 }) }), D('image-header', 26)],
    ['a filter method of 1', () => base({ header: ihdr(4, 3, 0, { filter: 1 }) }), D('image-header', 27)],
    ['an interlace method of 2', () => base({ header: ihdr(4, 3, 0, { interlace: 2 }) }), D('image-header', 28)],
    ['16 bits with interlace 2 (the format rule comes first)', () => base({ header: ihdr(4, 3, 0, { depth: 16, interlace: 2 }) }), D('image-header', 28)],
    ...[1, 2, 4, 16].map((d): Case => [`grey with ${d} bits`, () => base({ header: ihdr(4, 3, 0, { depth: d }) }), U('bit-depth', 24)]),
    ['palette with 1 bit', () => base({ header: ihdr(4, 3, 3, { depth: 1 }) }), U('bit-depth', 24)],
    ['RGB with 16 bits', () => base({ header: ihdr(4, 3, 2, { depth: 16 }) }), U('bit-depth', 24)],
    ['grey and alpha with 16 bits', () => base({ header: ihdr(4, 3, 4, { depth: 16 }) }), U('bit-depth', 24)],
    ['RGBA with 16 bits', () => base({ header: ihdr(4, 3, 6, { depth: 16 }) }), U('bit-depth', 24)],
    ['interlace method 1 (Adam7)', () => base({ header: ihdr(4, 3, 0, { interlace: 1 }) }), U('interlace', 28)],
    ['16 bits and interlace 1 (the bit depth comes first)', () => base({ header: ihdr(4, 3, 0, { depth: 16, interlace: 1 }) }), U('bit-depth', 24)],
  ],
  'size': [
    ['width 20,001', () => base({ header: ihdr(20_001, 1, 0) }), L('maxSide', 20_000)],
    ['height 20,001', () => base({ header: ihdr(1, 20_001, 0) }), L('maxSide', 20_000)],
    ['20,000 x 2,001 pixels', () => base({ header: ihdr(20_000, 2_001, 0) }), L('maxPixels', 40_000_000)],
    ['width 2^31 - 1 is a size, not a format fault', () => base({ header: ihdr(0x7fff_ffff, 1, 0) }), L('maxSide', 20_000)],
    ['maxSide at the limit', () => png({ w: 4, h: 4, type: 0 }), 'accept', { limits: { maxSide: 4 } }],
    ['maxSide, the width one over', () => png({ w: 5, h: 4, type: 0 }), L('maxSide', 4), { limits: { maxSide: 4 } }],
    ['maxSide, the height one over', () => png({ w: 4, h: 5, type: 0 }), L('maxSide', 4), { limits: { maxSide: 4 } }],
    ['maxPixels at the limit', () => png({ w: 4, h: 3, type: 0 }), 'accept', { limits: { maxPixels: 12 } }],
    ['maxPixels, one more row', () => png({ w: 4, h: 4, type: 0 }), L('maxPixels', 12), { limits: { maxPixels: 12 } }],
  ],
  'PLTE': [
    ['a palette image', () => pal(), 'accept'],
    ['a palette image without PLTE', () => pal({ before: [] }), D('palette', 33)],
    ['PLTE in a grey image', () => base({ before: [plte(4)] }), D('palette', 33)],
    ['PLTE in a grey and alpha image', () => png({ w: 4, h: 3, type: 4, before: [plte(4)] }), D('palette', 33)],
    ['a second PLTE', () => pal({ before: [plte(4), plte(4)] }), D('chunk-order', 33 + 24)],
    ['PLTE after IDAT', () => { const b = pal({ after: [plte(4)] }); return b; }, D('chunk-order', pal({ after: [plte(4)] }).length - 12 - 24)],
    ...[0, 4, 769, 771].map((n): Case => [`PLTE of ${n} bytes`, () => pal({ before: [chunk('PLTE', new Uint8Array(n))] }), D('chunk-length', 33)]),
    ['PLTE of 768 bytes', () => pal({ before: [plte(256)] }), 'accept'],
    ['a suggested PLTE in an RGB image', () => png({ w: 4, h: 3, type: 2, before: [plte(256)] }), 'accept'],
    ['a suggested PLTE in an RGBA image', () => png({ w: 4, h: 3, type: 6, before: [plte(3)] }), 'accept'],
    ['a suggested PLTE of a bad length in an RGB image', () => png({ w: 4, h: 3, type: 2, before: [chunk('PLTE', new Uint8Array(4))] }), D('chunk-length', 33)],
    ['a second PLTE in an RGB image', () => png({ w: 4, h: 3, type: 2, before: [plte(3), plte(3)] }), D('chunk-order', 33 + 21)],
    // Beyond the table: PLTE after tRNS is refused in every colour type.
    ['PLTE after tRNS in an RGB image', () => png({ w: 4, h: 3, type: 2, before: [trns(0, 1, 0, 2, 0, 3), plte(3)] }), D('chunk-order', 33 + 18)],
    ['PLTE after tRNS in a grey image', () => base({ before: [trns(0, 1), plte(3)] }), D('chunk-order', 33 + 14)],
    ['PLTE after tRNS in a palette image', () => png({ w: 4, h: 3, type: 3, rows: rowsOf(4, 3, 3, (i) => i % 4), before: [trns(1), plte(4)] }), D('chunk-order', 33)],
    ['PLTE after tRNS in an RGBA image', () => png({ w: 4, h: 3, type: 6, before: [trns(0, 1, 0, 2, 0, 3), plte(3)] }), D('transparency', 33)],
  ],
  'tRNS': [
    ['tRNS in a grey and alpha image', () => png({ w: 4, h: 3, type: 4, before: [trns(0, 1)] }), D('transparency', 33)],
    ['tRNS in an RGBA image', () => png({ w: 4, h: 3, type: 6, before: [trns(0, 1, 0, 1, 0, 1)] }), D('transparency', 33)],
    ['tRNS longer than the palette', () => pal({ before: [plte(4), chunk('tRNS', new Uint8Array(5))] }), D('transparency', 33 + 24)],
    ['tRNS as long as the palette', () => pal({ before: [plte(4), chunk('tRNS', new Uint8Array(4))] }), 'accept'],
    ['tRNS shorter than the palette', () => pal({ before: [plte(4), chunk('tRNS', new Uint8Array(1))] }), 'accept'],
    ['tRNS of 0 bytes in a palette image', () => pal({ before: [plte(4), chunk('tRNS', [])] }), D('chunk-length', 33 + 24)],
    ['tRNS before PLTE in a palette image', () => pal({ before: [chunk('tRNS', new Uint8Array(2)), plte(4)] }), D('chunk-order', 33)],
    ['a grey tRNS with a value over 255', () => base({ before: [trns(1, 0)] }), D('transparency', 41)],
    ['a grey tRNS of 3 bytes', () => base({ before: [trns(0, 1, 0)] }), D('chunk-length', 33)],
    ['a grey tRNS of 0 bytes', () => base({ before: [trns()] }), D('chunk-length', 33)],
    ['a grey tRNS of 255', () => base({ before: [trns(0, 255)] }), 'accept'],
    ['an RGB tRNS with a green value over 255', () => png({ w: 4, h: 3, type: 2, before: [trns(0, 1, 1, 0, 0, 3)] }), D('transparency', 43)],
    ['an RGB tRNS with a blue value over 255', () => png({ w: 4, h: 3, type: 2, before: [trns(0, 1, 0, 2, 7, 3)] }), D('transparency', 45)],
    ['an RGB tRNS of 4 bytes', () => png({ w: 4, h: 3, type: 2, before: [trns(0, 1, 0, 2)] }), D('chunk-length', 33)],
    ['an RGB tRNS of 6 bytes', () => png({ w: 4, h: 3, type: 2, before: [trns(0, 1, 0, 2, 0, 3)] }), 'accept'],
    ['a second tRNS', () => base({ before: [trns(0, 1), trns(0, 1)] }), D('chunk-order', 33 + 14)],
    ['tRNS after IDAT', () => base({ after: [trns(0, 1)] }), D('chunk-order', base({ after: [trns(0, 1)] }).length - 12 - 14)],
  ],
  'IDAT and IEND': [
    ['no IDAT', () => concat(SIGNATURE, ihdr(4, 3, 0), iend()), D('no-image-data', 33)],
    ['an ancillary chunk between two IDAT chunks', () => concat(SIGNATURE, ihdr(4, 3, 0), chunk('IDAT', GOOD_Z.subarray(0, 5)), tEXt(), chunk('IDAT', GOOD_Z.subarray(5)), iend()), D('chunk-order', 33 + 17 + 15)],
    ['an ancillary chunk after IDAT and before IEND', () => base({ after: [tEXt()] }), 'accept'],
    ['1-byte IDAT chunks', () => concat(SIGNATURE, ihdr(4, 3, 0), ...Array.from(GOOD_Z, (x) => chunk('IDAT', [x])), iend()), 'accept'],
    ['zero-length IDAT chunks between data chunks', () => concat(SIGNATURE, ihdr(4, 3, 0), chunk('IDAT'), ...Array.from(GOOD_Z, (x) => [chunk('IDAT', [x]), chunk('IDAT')]).flat(), iend()), 'accept'],
    ['IEND of 1 byte', () => { const b = concat(SIGNATURE, ihdr(4, 3, 0), ...idats(GOOD_Z), chunk('IEND', [0])); return b; }, D('chunk-length', 33 + 12 + GOOD_Z.length)],
    ['0 bytes after IEND', () => base(), 'accept'],
    ['16 bytes after IEND', () => base({ trailing: new Uint8Array(16).fill(0x55) }), 'accept'],
    ['17 bytes after IEND', () => { const b = base({ trailing: new Uint8Array(17).fill(0x55) }); return b; }, D('trailing-data', base().length)],
    ['a second PNG after IEND', () => concat(base(), base()), D('trailing-data', base().length)],
  ],
  'other chunks': [
    ['iDAT is an unknown ancillary chunk and is skipped', () => base({ before: [chunk('iDAT', [1, 2, 3, 4])] }), 'accept'],
    ['an unknown critical chunk', () => base({ before: [chunk('ABCD', [1])] }), U('critical-chunk', 33)],
    ['IDAt is unknown and critical', () => base({ before: [chunk('IDAt', [1])] }), U('critical-chunk', 33)],
    ['a critical chunk after IDAT', () => base({ after: [chunk('IHDx', [1])] }), U('critical-chunk', base({ after: [chunk('IHDx', [1])] }).length - 12 - 13)],
    ['ancillary chunks before and after IDAT', () => base({ before: [chunk('pHYs', new Uint8Array(9)), chunk('gAMA', new Uint8Array(4)), chunk('prIv', new Uint8Array(3))], after: [tEXt(), chunk('tIME', new Uint8Array(7))] }), 'accept'],
    ['ancillary chunks with bad contents are never read', () => base({ before: [chunk('gAMA', [1]), chunk('iCCP', [255, 255]), chunk('eXIf', []), chunk('acTL', [9])] }), 'accept'],
  ],
  'the zlib header and the image data': [
    ['a compression method of 7', () => withZ(zWith(0, (GOOD_Z[0]! & 0xf0) | 7)), D('zlib-header', 41)],
    ['a window of 64 kB (CINFO 8)', () => withZ(zWith(0, 0x88)), D('zlib-header', 41)],
    ['a wrong header check', () => withZ(zWith(1, GOOD_Z[1]! ^ 1)), D('zlib-header', 41)],
    ['a preset dictionary with a correct check', () => { const flg = 0x20 + (31 - ((0x78 * 256 + 0x20) % 31)); return withZ(concat([0x78, flg], GOOD_Z.subarray(2))); }, D('zlib-header', 41)],
    ['one byte of image data', () => withZ(GOOD_Z.subarray(0, 1)), D('image-underrun', 33)],
    ['a header split over two IDAT chunks', () => withZ(GOOD_Z, 1), 'accept'],
    ['a window of 512 bytes', () => withZ(deflateSync(raw(4, 3, 0), { windowBits: 9 })), 'accept'],
    ['a window of 256 bytes (CINFO 0) and an image of 272 bytes', () => { const z = deflateSync(raw(16, 16, 0)); const flg = z[1]! & 0xe0; return png({ w: 16, h: 16, type: 0, z: concat([0x08, flg + (31 - ((0x08 * 256 + flg) % 31)) % 31], z.subarray(2)) }); }, D('zlib-header', AFTER_IHDR + 8)],
    ['a wrong Adler-32', () => withZ(zWith(GOOD_Z.length - 1, GOOD_Z[GOOD_Z.length - 1]! ^ 1)), D('image-data', 33)],
    ['a missing Adler-32', () => withZ(GOOD_Z.subarray(0, GOOD_Z.length - 4)), D('image-data', 33)],
    ['a reserved block type', () => withZ(concat(GOOD_Z.subarray(0, 2), [0x07], GOOD_Z.subarray(3))), D('image-data', 33)],
    ['a stream cut in half', () => { const z = deflateSync(raw(200, 50, 0)); return png({ w: 200, h: 50, type: 0, z: z.subarray(0, z.length >> 1) }); }, D('image-underrun', 33)],
    ['a row short', () => png({ w: 4, h: 3, type: 0, z: deflateSync(raw(4, 2, 0)) }), D('image-underrun', 33)],
    ['a byte short', () => png({ w: 4, h: 3, type: 0, z: deflateSync(raw(4, 3, 0).subarray(0, 14)) }), D('image-underrun', 33)],
    ['a row more', () => png({ w: 4, h: 3, type: 0, z: deflateSync(raw(4, 4, 0)) }), D('image-overrun', 33)],
    ['a byte more', () => png({ w: 4, h: 3, type: 0, z: deflateSync(concat(raw(4, 3, 0), [0])) }), D('image-overrun', 33)],
    ['stored blocks (level 0)', () => png({ w: 4, h: 3, type: 0, level: 0 }), 'accept'],
    ['junk after the stream', () => withZ(concat(GOOD_Z, [1, 2, 3])), D('image-data-after-end', 41 + GOOD_Z.length)],
    ['one byte after the stream', () => withZ(concat(GOOD_Z, [0])), D('image-data-after-end', 41 + GOOD_Z.length)],
    ['a second IDAT chunk after the stream', () => concat(SIGNATURE, ihdr(4, 3, 0), chunk('IDAT', GOOD_Z), chunk('IDAT', [9]), iend()), D('image-data-after-end', 33 + 12 + GOOD_Z.length + 8)],
    ['a zero-length IDAT chunk after the stream', () => concat(SIGNATURE, ihdr(4, 3, 0), chunk('IDAT', GOOD_Z), chunk('IDAT'), iend()), 'accept'],
    ['a second zlib stream', () => withZ(concat(GOOD_Z, deflateSync(new Uint8Array([1, 2, 3])))), D('image-data-after-end', 41 + GOOD_Z.length)],
    ['70 kB of junk after the stream in 64 kB chunks', () => withZ(concat(GOOD_Z, new Uint8Array(200_000).fill(7)), 65_536), D('image-data-after-end', 41 + GOOD_Z.length)],
    ['junk after the stream, starting in the second chunk', () => withZ(concat(GOOD_Z, [5, 5]), GOOD_Z.length), D('image-data-after-end', 33 + 12 + GOOD_Z.length + 8)],
  ],
  'chunk order of bKGD and PLTE': [
    ['colour type 2, PLTE before bKGD', () => rgb(2, [plte(2), BKGD6]), 'accept'],
    ['colour type 6, PLTE before bKGD', () => rgb(6, [plte(2), BKGD6]), 'accept'],
    ['colour type 2, PLTE after bKGD', () => rgb(2, [BKGD6, plte(2)]), D('chunk-order', AFTER_IHDR + 18)],
    ['colour type 6, PLTE after bKGD', () => rgb(6, [BKGD6, plte(2)]), D('chunk-order', AFTER_IHDR + 18)],
    ['colour type 2, PLTE after bKGD with another chunk between', () => rgb(2, [BKGD6, tEXt(), plte(2)]), D('chunk-order', AFTER_IHDR + 18 + 15)],
    ['colour type 3 (unchanged: bKGD before PLTE is accepted, as an ancillary chunk that is skipped)', () => pal({ before: [chunk('bKGD', [1]), plte(4)] }), 'accept'],
    ['colour type 3 (unchanged: PLTE before bKGD is accepted)', () => pal({ before: [plte(4), chunk('bKGD', [1])] }), 'accept'],
  ],
  'rows and palette indexes': [
    ['filter type 5', () => png({ w: 4, h: 3, type: 0, filterOf: (y) => (y === 1 ? 5 : 0) }), D('filter-type', 33)],
    ['filter type 255', () => png({ w: 4, h: 3, type: 0, filterOf: (y) => (y === 2 ? 255 : 0) }), D('filter-type', 33)],
    ['a bad filter byte, then a stream cut short (the data order decides)', () => { const big = filterImage(rowsOf(50, 20, 0, (i) => i), 1, (y) => (y === 3 ? 6 : 0)); return png({ w: 50, h: 20, type: 0, z: deflateSync(big.subarray(0, 51 * 5)) }); }, D('filter-type', 33)],
    ['a palette index equal to the number of entries', () => pal({ rows: rowsOf(4, 3, 3, (i, y) => (y === 2 && i === 3 ? 4 : i % 4)) }), D('palette-index', 57)],
    ['palette index 255 of 256 entries', () => pal({ before: [plte(256)], rows: rowsOf(4, 3, 3, () => 255) }), 'accept'],
    ['palette index 255 of 255 entries', () => pal({ before: [plte(255)], rows: rowsOf(4, 3, 3, () => 255) }), D('palette-index', 33 + 12 + 765)],
    ['palette index 0 of 1 entry', () => pal({ before: [plte(1)], rows: rowsOf(4, 3, 3, () => 0) }), 'accept'],
  ],
};

for (const [section, cases] of Object.entries(sections)) {
  describe(`refusals: ${section}`, () => {
    for (const [name, make, expected, options] of cases) {
      it(name, async () => {
        await check(name, make(), expected, options);
      });
    }
  });
}

describe('refusals: the argument and the size of the input', () => {
  it('refuses an input over maxBytes before anything else', async () => {
    const bytes = base();
    await check('maxBytes', bytes, L('maxBytes', bytes.length - 1), { limits: { maxBytes: bytes.length - 1 } });
    await check('maxBytes at the size', bytes, 'accept', { limits: { maxBytes: bytes.length } });
  });

  it('refuses an input over maxBytes even when it is not a PNG', async () => {
    await check('maxBytes', new Uint8Array(100), L('maxBytes', 50), { limits: { maxBytes: 50 } });
  });

  it('does not accept a value that is not bytes', async () => {
    await expect(decodePngLuma('not bytes' as unknown as Uint8Array)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });

  it('keeps the offsets of AFTER_IHDR in step with the writer', () => {
    expect(AFTER_IHDR).toBe(8 + 25);
  });
});

describe('refusals: never a chunk name or bytes of the file in the details', () => {
  it('holds only numbers and fixed words, for a chunk of an unknown type with a text in it', async () => {
    const secret = 'secretText';
    const bytes = base({ before: [chunk('zzZZ', Array.from(secret, (c) => c.charCodeAt(0)))] });
    expect((await decodePngLuma(bytes)).data.length).toBe(12);
    const critical = await decodePngLuma(base({ before: [chunk('ZZZZ', Array.from(secret, (c) => c.charCodeAt(0)))] })).catch((e: ImageDecodeError) => e);
    expect(critical).toBeInstanceOf(ImageDecodeError);
    expect(JSON.stringify((critical as ImageDecodeError).details)).not.toContain('ZZZZ');
    expect(JSON.stringify((critical as ImageDecodeError).details)).not.toContain(secret);
    expect((critical as ImageDecodeError).message).not.toContain('ZZZZ');
    expect((critical as ImageDecodeError).message).not.toContain(secret);
  });
});
