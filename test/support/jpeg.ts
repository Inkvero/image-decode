// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Builds JPEG files byte by byte: the segments of the accepted form, put together as a test needs them. The scan
// data is filler (bytes without FF) of the right shape for the marker parser; it is not meant to decode.

export type Bytes = Uint8Array | readonly number[];

/** The bytes of all parts, in order. */
export function concat(...parts: Bytes[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const ascii = (text: string): number[] => [...text].map((c) => c.charCodeAt(0));

export const SOI = [0xff, 0xd8];
export const EOI = [0xff, 0xd9];

/** A marker segment: `FF m`, the length (two bytes, counting themselves) and the body. */
export function segment(m: number, body: Bytes, length = body.length + 2): Uint8Array {
  return concat([0xff, m, (length >> 8) & 0xff, length & 0xff], body);
}

/** An APP0 JFIF segment (version 1.1, no thumbnail). */
export const jfif = (): Uint8Array => segment(0xe0, [...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);

/** An APP14 Adobe segment with the given transform flag. */
export const adobe = (transform: number): Uint8Array => segment(0xee, [...ascii('Adobe'), 0, 100, 0, 0, 0, 0, transform]);

/** An APPn segment of `size` body bytes (filler), or a COM segment for n = 'COM'. */
export const app = (n: number | 'COM', size: number): Uint8Array => segment(n === 'COM' ? 0xfe : 0xe0 + n, new Uint8Array(size).fill(0x41));

/** A DQT segment holding one 8-bit table of `values` (64 numbers, all `value` by default). */
export const dqt = (id: number, value = 1, precision = 0): Uint8Array =>
  segment(0xdb, [(precision << 4) | id, ...new Array<number>(precision === 0 ? 64 : 128).fill(value)]);

/** Every symbol a baseline AC table may hold: EOB, ZRL, and run/size for size 1 to 10. */
export const AC_SYMBOLS: number[] = [0x00, 0xf0];
for (let run = 0; run < 16; run += 1) for (let size = 1; size <= 10; size += 1) AC_SYMBOLS.push((run << 4) | size);

/** Counts (16 numbers, codes of length 1 to 16) that put `n` codes at length `bits`. */
export const countsAt = (bits: number, n: number): number[] => {
  const counts = new Array<number>(16).fill(0);
  counts[bits - 1] = n;
  return counts;
};

/** One Huffman table inside a DHT segment: class (0 DC, 1 AC), id, counts and symbols. */
export const huffmanTable = (cls: number, id: number, counts: number[], symbols: number[]): number[] => [(cls << 4) | id, ...counts, ...symbols];

/** A valid DC table: the 12 categories as 4-bit codes. */
export const dcTable = (id: number): number[] => huffmanTable(0, id, countsAt(4, 12), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

/** A valid AC table: the 162 baseline symbols as 8-bit codes. */
export const acTable = (id: number): number[] => huffmanTable(1, id, countsAt(8, AC_SYMBOLS.length), AC_SYMBOLS);

/** A DHT segment holding the given tables. */
export const dht = (...tables: number[][]): Uint8Array => segment(0xc4, tables.flat());

export interface Component {
  id: number;
  h: number;
  v: number;
  tq: number;
}

/** An SOF segment (SOF0 unless `sof` says otherwise). */
export const sof = (width: number, height: number, components: Component[], precision = 8, marker = 0xc0): Uint8Array =>
  segment(marker, [precision, height >> 8, height & 0xff, width >> 8, width & 0xff, components.length, ...components.flatMap((c) => [c.id, (c.h << 4) | c.v, c.tq])]);

export interface ScanComponent {
  id: number;
  td: number;
  ta: number;
}

/** An SOS segment. */
export const sos = (components: ScanComponent[], ss = 0, se = 63, ahal = 0): Uint8Array =>
  segment(0xda, [components.length, ...components.flatMap((c) => [c.id, (c.td << 4) | c.ta]), ss, se, ahal]);

/** A DRI segment. */
export const dri = (interval: number): Uint8Array => segment(0xdd, [interval >> 8, interval & 0xff]);

export const GREY: Component[] = [{ id: 1, h: 1, v: 1, tq: 0 }];
export const YCC_420: Component[] = [
  { id: 1, h: 2, v: 2, tq: 0 },
  { id: 2, h: 1, v: 1, tq: 1 },
  { id: 3, h: 1, v: 1, tq: 1 },
];
export const YCC_422: Component[] = [
  { id: 1, h: 2, v: 1, tq: 0 },
  { id: 2, h: 1, v: 1, tq: 1 },
  { id: 3, h: 1, v: 1, tq: 1 },
];
export const YCC_444: Component[] = [
  { id: 1, h: 1, v: 1, tq: 0 },
  { id: 2, h: 1, v: 1, tq: 1 },
  { id: 3, h: 1, v: 1, tq: 1 },
];

/** The scan components for frame components: DC and AC table 0 for the first, 1 for the others. */
export const scanOf = (components: Component[]): ScanComponent[] => components.map((c, k) => ({ id: c.id, td: k === 0 ? 0 : 1, ta: k === 0 ? 0 : 1 }));

/** The number of MCUs of a single scan holding all the components (computed here on its own, from T.81 A.2). */
export function mcuCount(width: number, height: number, components: Component[]): number {
  if (components.length === 1) return Math.ceil(width / 8) * Math.ceil(height / 8);
  const hMax = Math.max(...components.map((c) => c.h));
  const vMax = Math.max(...components.map((c) => c.v));
  return Math.ceil(width / (8 * hMax)) * Math.ceil(height / (8 * vMax));
}

/** Scan data of `intervals` restart intervals with `bytesPerInterval` filler bytes each, RST markers between. */
export function scanData(intervals: number, bytesPerInterval = 3, rst = (k: number): number => 0xd0 + (k % 8)): Uint8Array {
  const out = new Uint8Array(intervals * bytesPerInterval + (intervals - 1) * 2);
  let at = 0;
  for (let k = 0; k < intervals; k += 1) {
    if (k > 0) {
      out[at++] = 0xff;
      out[at++] = rst(k - 1);
    }
    out.fill(0x2a, at, at + bytesPerInterval);
    at += bytesPerInterval;
  }
  return out;
}

export interface JpegOptions {
  width?: number;
  height?: number;
  components?: Component[];
  restartInterval?: number;
  /** Segments put after SOI, before the tables. */
  before?: Bytes[];
  /** Segments put after the frame header, before the scan header. */
  after?: Bytes[];
  /** Whether to add the JFIF segment (default: yes). */
  jfif?: boolean;
  /** The scan data; by default filler with the restart markers the interval needs. */
  data?: Bytes;
  /** Bytes after EOI. */
  trailing?: Bytes;
  /** Bytes per restart interval of the default scan data. */
  bytesPerInterval?: number;
}

/** A complete file in the accepted form. */
export function jpeg(options: JpegOptions = {}): Uint8Array {
  const width = options.width ?? 16;
  const height = options.height ?? 16;
  const components = options.components ?? YCC_420;
  const interval = options.restartInterval ?? 0;
  const mcus = mcuCount(width, height, components);
  const intervals = interval > 0 ? Math.ceil(mcus / interval) : 1;
  return concat(
    SOI,
    ...(options.jfif === false ? [] : [jfif()]),
    ...(options.before ?? []),
    dqt(0),
    dqt(1),
    dht(dcTable(0), acTable(0), dcTable(1), acTable(1)),
    ...(interval > 0 ? [dri(interval)] : []),
    sof(width, height, components),
    ...(options.after ?? []),
    sos(scanOf(components)),
    options.data ?? scanData(intervals, options.bytesPerInterval ?? 3),
    EOI,
    options.trailing ?? [],
  );
}

/** The offset of the first byte of the scan data in a file made by `jpeg` (just after the SOS segment). */
export function scanStart(bytes: Uint8Array): number {
  for (let i = 2; i + 3 < bytes.length; ) {
    const m = bytes[i + 1]!;
    const length = (bytes[i + 2]! << 8) | bytes[i + 3]!;
    if (m === 0xda) return i + 2 + length;
    i += 2 + length;
  }
  throw new Error('no scan header');
}
