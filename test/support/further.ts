// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Builds files that hold further JPEG images after the first, the way a phone camera stores a gain map after the
// photo. A further image is never decoded, so it has structure (markers, lengths, scan data) and no valid pixels.

import { acTable, concat, dcTable, dht, dqt, dri, EOI, GREY, jfif, scanData, scanOf, segment, sof, SOI, sos, YCC_420, type Bytes } from './jpeg.ts';

export type FurtherKind =
  | 'grey'
  | 'colour'
  | 'restart'
  | 'restart-out-of-order'
  | 'progressive'
  | 'arithmetic'
  | 'arithmetic-progressive'
  | 'arithmetic-lossless'
  | 'twelve-bit'
  | 'lossless'
  | 'damaged-tables'
  | 'index';

/** A scan header for a one-component frame. */
const GREY_SCAN = sos([{ id: 1, td: 0, ta: 0 }]);

const ascii = (text: string): number[] => [...text].map((c) => c.charCodeAt(0));

/** Bytes of one value, none of them FF. */
export const plain = (size: number, value = 0x2a): Uint8Array => new Uint8Array(size).fill(value);

/** Scan data of `size` bytes (rounded down to an even number) made of stuffed zeros: `FF 00` repeated. */
export function stuffed(size: number): Uint8Array {
  const out = new Uint8Array(size - (size % 2));
  for (let k = 0; k < out.length; k += 2) out[k] = 0xff;
  return out;
}

/** Scan data of `size` bytes (rounded down to an even number) made of restart markers: `FF D0` repeated. */
export function restarts(size: number): Uint8Array {
  const out = new Uint8Array(size - (size % 2));
  for (let k = 0; k < out.length; k += 2) {
    out[k] = 0xff;
    out[k + 1] = 0xd0 + ((k / 2) % 8);
  }
  return out;
}

/** Scan data that ends in `size` fill bytes (`FF`), which the end-of-image marker that follows ends. */
export const fillRun = (size: number): Uint8Array => concat([0x2a], new Uint8Array(size).fill(0xff));

/** A further image: tables, a baseline frame header of one component, one scan with `scan` as its data, `EOI`. */
export const furtherWith = (scan: Bytes): Uint8Array => concat(SOI, dqt(0), dht(dcTable(0), acTable(0)), sof(8, 8, GREY), GREY_SCAN, scan, EOI);

/** A further image of `markers` markers (the frame header, the scan header and comments between), in all. At least 2. */
export function furtherSegments(markers: number, commentSize = 0): Uint8Array {
  const comments = Array.from({ length: markers - 2 }, () => segment(0xfe, new Uint8Array(commentSize).fill(0x41)));
  return concat(SOI, sof(8, 8, GREY), ...comments, GREY_SCAN, [0x2a], EOI);
}

/** A further image of exactly `total` bytes, the rest plain scan data. */
export function furtherSized(total: number): Uint8Array {
  const overhead = furtherWith([]).length;
  if (total <= overhead) throw new Error(`a further image needs more than ${overhead} bytes`);
  return furtherWith(plain(total - overhead));
}

/** One entry of an `MPF` index: an image the index announces. */
export interface MpfEntry {
  size: number;
  offset: number;
}

/**
 * An APP2 segment holding a multi-picture index (`MPF`, big-endian) that announces `entries`: the version, the
 * number of images and one 16-byte entry each. Nothing reads it; it can announce images that are not in the file.
 */
export function mpfIndex(entries: readonly MpfEntry[]): Uint8Array {
  const u32 = (n: number): number[] => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
  const u16 = (n: number): number[] => [(n >> 8) & 0xff, n & 0xff];
  const tag = (id: number, type: number, count: number, value: number[]): number[] => [...u16(id), ...u16(type), ...u32(count), ...value];
  const listAt = 8 + 2 + 3 * 12 + 4;
  const body = [
    ...ascii('MPF'),
    0,
    ...ascii('MM'),
    0,
    0x2a,
    ...u32(8),
    ...u16(3),
    ...tag(0xb000, 7, 4, ascii('0100')),
    ...tag(0xb001, 4, 1, u32(entries.length)),
    ...tag(0xb002, 7, 16 * entries.length, u32(listAt)),
    ...u32(0),
    ...entries.flatMap((e, k) => [...u32(k === 0 ? 0x20030000 : 0x00020002), ...u32(e.size), ...u32(e.offset), 0, 0, 0, 0]),
  ];
  return segment(0xe2, body);
}

/** A further image of the given kind: of any process, never meant to decode. */
export function furtherImage(kind: FurtherKind): Uint8Array {
  const tables = [dqt(0), dqt(1), dht(dcTable(0), acTable(0), dcTable(1), acTable(1))];
  const colourScan = sos(scanOf(YCC_420));
  switch (kind) {
    case 'grey':
      return furtherWith(plain(40));
    case 'colour':
      return concat(SOI, jfif(), ...tables, sof(16, 16, YCC_420), colourScan, scanData(1, 24), EOI);
    case 'restart':
      return concat(SOI, jfif(), ...tables, dri(1), sof(64, 8, YCC_420), colourScan, scanData(4, 5), EOI);
    case 'restart-out-of-order':
      return concat(SOI, ...tables, dri(1), sof(64, 8, YCC_420), colourScan, scanData(6, 2, (k) => (k === 1 ? 0xd6 : 0xd0)), EOI);
    case 'progressive': {
      const scans = [
        [sos(scanOf(YCC_420), 0, 0, 0x01), plain(30)],
        [dht(acTable(0)), sos([{ id: 1, td: 0, ta: 0 }], 1, 5, 0x01), plain(60)],
        [dht(acTable(1)), sos([{ id: 2, td: 1, ta: 1 }], 1, 63, 0x10), stuffed(20)],
        [dht(acTable(1)), sos([{ id: 3, td: 1, ta: 1 }], 1, 63, 0x00), plain(10)],
      ] as const;
      return concat(SOI, jfif(), ...tables, sof(16, 16, YCC_420, 8, 0xc2), ...scans.flatMap(([header, data]) => [header, data]), EOI);
    }
    case 'arithmetic':
      return concat(SOI, dqt(0), segment(0xcc, [0x00, 0x10, 0x14, 0x05]), sof(8, 8, GREY, 8, 0xc9), GREY_SCAN, plain(30), EOI);
    case 'arithmetic-progressive':
      return concat(SOI, dqt(0), segment(0xcc, [0x00, 0x10]), sof(8, 8, GREY, 8, 0xca), GREY_SCAN, plain(30), segment(0xcc, [0x10, 0x03]), GREY_SCAN, plain(30), EOI);
    case 'arithmetic-lossless':
      return concat(SOI, segment(0xcc, [0x00, 0x10]), sof(8, 8, GREY, 8, 0xcb), sos([{ id: 1, td: 0, ta: 0 }], 1, 0, 0), plain(30), EOI);
    case 'twelve-bit':
      return concat(SOI, dqt(0, 1, 1), dht(dcTable(0), acTable(0)), sof(8, 8, GREY, 12, 0xc1), GREY_SCAN, plain(30), EOI);
    case 'lossless':
      return concat(SOI, dht(dcTable(0)), sof(8, 8, GREY, 16, 0xc3), sos([{ id: 1, td: 0, ta: 0 }], 1, 0, 0), plain(30), EOI);
    case 'damaged-tables':
      // Lengths are right, contents are nonsense: tables with the wrong sizes, a frame header of 255 components.
      return concat(SOI, segment(0xdb, plain(65, 0xee)), segment(0xc4, plain(30, 0xfe)), segment(0xc0, plain(8, 0x99)), segment(0xda, plain(6, 0x77)), plain(25), EOI);
    case 'index':
      return concat(SOI, mpfIndex([{ size: 10, offset: 20 }, { size: 4_000_000_000, offset: 0xffffffff }]), sof(8, 8, GREY), GREY_SCAN, plain(30), EOI);
  }
}

/** The kinds, for tests that run over all of them. */
export const FURTHER_KINDS: readonly FurtherKind[] = [
  'grey',
  'colour',
  'restart',
  'restart-out-of-order',
  'progressive',
  'arithmetic',
  'arithmetic-progressive',
  'arithmetic-lossless',
  'twelve-bit',
  'lossless',
  'damaged-tables',
  'index',
];

export interface AppendOptions {
  /** Bytes before each further image: one number for all, or one per image (default 0). Never FF. */
  gap?: number | readonly number[];
  /** Bytes after the last image: a count (varied values) or the bytes themselves (default none). */
  after?: number | Bytes;
}

/** `count` bytes of mixed values with no FF in them. */
export const filler = (count: number): Uint8Array => Uint8Array.from({ length: count }, (_, k) => (k * 37 + 0x51) % 0xfe);

/**
 * `first` followed by the further images, each after its gap, and then the bytes after the last. The image starts
 * at the byte after the end of the one before it.
 */
export function withFurther(first: Uint8Array, further: readonly Bytes[], options: AppendOptions = {}): Uint8Array {
  const gaps = (k: number): number => (typeof options.gap === 'number' ? options.gap : (options.gap?.[k] ?? 0));
  const after = typeof options.after === 'number' ? filler(options.after) : (options.after ?? []);
  return concat(first, ...further.flatMap((image, k) => [filler(gaps(k)), image]), after);
}
