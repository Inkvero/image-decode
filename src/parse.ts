// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The marker parser: one forward pass over a JPEG file, from SOI to EOI, without recursion. It accepts the markers
// of a baseline file (T.81 Annex B) and nothing else, checks every length against the bytes that remain and the
// caps before it is used, and allocates only tables of fixed size. The scan data is walked once to find its end
// and to check the restart markers; it is not decoded here. What may follow the EOI is checked in `trailing.ts`.

import { damaged, ImageDecodeError, limitError, unsupported, type UnsupportedReason } from './errors.ts';
import { MAX_BLOCKS_PER_MCU, MAX_HEADER_BYTES, MAX_HUFFMAN_SYMBOLS, MAX_SEGMENTS, MAX_TABLE_ID, MAX_TRAILING_BYTES, SCAN_CHUNK } from './limits.ts';
import { walkFurtherImages } from './trailing.ts';
import type { Work } from './work.ts';

/** A Huffman table as the file defines it. */
export interface HuffmanTable {
  /** `counts[k]` is the number of codes of `k + 1` bits (16 numbers). */
  readonly counts: Uint8Array;
  /** The symbols, in the order of their codes. */
  readonly symbols: Uint8Array;
}

/** A component of the frame, with the tables the scan gives it. */
export interface FrameComponent {
  readonly id: number;
  /** Horizontal sampling factor, 1 or 2. */
  readonly h: number;
  /** Vertical sampling factor, 1 or 2. */
  readonly v: number;
  /** The quantisation table: 64 values in zigzag order, as stored. */
  readonly quant: Uint16Array;
  readonly dc: HuffmanTable;
  readonly ac: HuffmanTable;
  /** Blocks across the component's own width, `ceil(ceil(width * h / hMax) / 8)`, without MCU padding. */
  readonly blocksPerLine: number;
  /** Blocks down the component's own height, `ceil(ceil(height * v / vMax) / 8)`, without MCU padding. */
  readonly blocksPerColumn: number;
}

/** What the parser found: the frame, its single scan and where the scan data lies. */
export interface JpegFrame {
  readonly width: number;
  readonly height: number;
  readonly hMax: number;
  readonly vMax: number;
  /** In frame order, which is also the scan's order. 1 component (grey) or 3 (YCbCr, luma first). */
  readonly components: readonly FrameComponent[];
  /** Whether the scan interleaves components (3 components). A single component is coded one block per MCU. */
  readonly interleaved: boolean;
  readonly mcusPerLine: number;
  readonly mcuRows: number;
  readonly mcuCount: number;
  /** MCUs per restart interval; 0 when there are no restart markers. */
  readonly restartInterval: number;
  /** The restart markers in the scan data, `ceil(mcuCount / restartInterval) - 1` (checked, in order). */
  readonly restartMarkers: number;
  /** The first byte of the scan data. */
  readonly entropyStart: number;
  /** The byte after the scan data: the `FF` of EOI, or the first of the fill bytes before it. */
  readonly entropyEnd: number;
}

interface FrameHeader {
  width: number;
  height: number;
  ids: number[];
  h: number[];
  v: number[];
  tq: number[];
}

/** The reason a marker that is not on the accepted list is refused; `null` for the markers handled by the parser. */
function refusedMarker(m: number): UnsupportedReason | null {
  switch (m) {
    case 0xc1:
      return 'extended';
    case 0xc2:
      return 'progressive';
    case 0xc3:
      return 'lossless';
    case 0xc5:
    case 0xc6:
    case 0xc7:
    case 0xcd:
    case 0xce:
    case 0xcf:
    case 0xde:
    case 0xdf:
      return 'hierarchical';
    case 0xc9:
    case 0xca:
    case 0xcb:
    case 0xcc:
      return 'arithmetic';
    default:
      // TEM, the reserved markers, JPG, DNL and JPG0 to JPG13.
      if (m === 0x01 || (m >= 0x02 && m <= 0xbf) || m === 0xc8 || m === 0xdc || (m >= 0xf0 && m <= 0xfd)) return 'marker';
      return null;
  }
}

const u16 = (bytes: Uint8Array, at: number): number => (bytes[at]! << 8) | bytes[at + 1]!;

/** Reads the tables of a DQT segment `[at, end)` into `tables`. */
function readQuantTables(bytes: Uint8Array, at: number, end: number, tables: (Uint16Array | undefined)[]): void {
  if (at === end) throw damaged('segment-length', at - 2);
  while (at < end) {
    const pq = bytes[at]! >> 4;
    const tq = bytes[at]! & 15;
    if (pq === 1) throw unsupported('precision', at);
    if (pq !== 0) throw damaged('quantization-table', at);
    if (tq > MAX_TABLE_ID) throw damaged('table-id', at);
    if (end - at - 1 < 64) throw damaged('segment-length', at);
    const table = new Uint16Array(64);
    for (let k = 0; k < 64; k += 1) {
      const value = bytes[at + 1 + k]!;
      if (value === 0) throw damaged('quantization-table', at + 1 + k);
      table[k] = value;
    }
    tables[tq] = table;
    at += 65;
  }
}

/** Whether `symbol` can stand in a baseline table of class `cls` (0 DC: categories 0 to 11; 1 AC: EOB, ZRL, run/size 1 to 10). */
const validSymbol = (cls: number, symbol: number): boolean => {
  if (cls === 0) return symbol <= 11;
  const size = symbol & 15;
  return size === 0 ? symbol === 0x00 || symbol === 0xf0 : size <= 10;
};

/** Reads the tables of a DHT segment `[at, end)` into `dc` and `ac`. */
function readHuffmanTables(bytes: Uint8Array, at: number, end: number, dc: (HuffmanTable | undefined)[], ac: (HuffmanTable | undefined)[]): void {
  if (at === end) throw damaged('segment-length', at - 2);
  while (at < end) {
    const start = at;
    const cls = bytes[at]! >> 4;
    const th = bytes[at]! & 15;
    if (cls > 1 || th > MAX_TABLE_ID) throw damaged('table-id', start);
    if (end - at - 1 < 16) throw damaged('segment-length', start);
    const counts = new Uint8Array(16);
    let total = 0;
    // The canonical codes (T.81 C.2) must fit their lengths, and none may be all ones: after the codes of each
    // length, the next free code must still be below 2^length.
    let code = 0;
    for (let k = 0; k < 16; k += 1) {
      const n = bytes[at + 1 + k]!;
      counts[k] = n;
      total += n;
      code += n;
      if (code >= 2 ** (k + 1)) throw damaged('huffman-table', start);
      code *= 2;
    }
    if (total === 0 || total > MAX_HUFFMAN_SYMBOLS) throw damaged('huffman-table', start);
    at += 17;
    if (end - at < total) throw damaged('segment-length', start);
    const symbols = new Uint8Array(total);
    for (let k = 0; k < total; k += 1) {
      const symbol = bytes[at + k]!;
      if (!validSymbol(cls, symbol)) throw damaged('huffman-table', start);
      symbols[k] = symbol;
    }
    at += total;
    (cls === 0 ? dc : ac)[th] = { counts, symbols };
  }
}

/** Reads an SOF0 segment whose body is `[at, end)`, and checks it against the limits. */
function readFrame(bytes: Uint8Array, at: number, end: number, work: Work): FrameHeader {
  const n = end - at;
  if (n < 6) throw damaged('segment-length', at - 2);
  const precision = bytes[at]!;
  const height = u16(bytes, at + 1);
  const width = u16(bytes, at + 3);
  const count = bytes[at + 5]!;
  if (n !== 6 + 3 * count) throw damaged('segment-length', at - 2);
  if (precision !== 8) throw unsupported('precision', at);
  if (width === 0 || height === 0) throw damaged('frame-header', at + 1);
  const { maxSide, maxPixels } = work.limits;
  if (width > maxSide || height > maxSide) throw limitError('maxSide', maxSide, `the image is ${width} x ${height} pixels`);
  if (width * height > maxPixels) throw limitError('maxPixels', maxPixels, `the image is ${width} x ${height} pixels`);
  if (count === 0) throw damaged('frame-header', at + 5);
  if (count !== 1 && count !== 3) throw unsupported('components', at + 5);
  const frame: FrameHeader = { width, height, ids: [], h: [], v: [], tq: [] };
  let blocks = 0;
  for (let k = 0; k < count; k += 1) {
    const c = at + 6 + 3 * k;
    const id = bytes[c]!;
    const h = bytes[c + 1]! >> 4;
    const v = bytes[c + 1]! & 15;
    const tq = bytes[c + 2]!;
    if (frame.ids.includes(id)) throw damaged('frame-header', c);
    if (h < 1 || h > 2 || v < 1 || v > 2) throw unsupported('sampling', c + 1);
    if (tq > MAX_TABLE_ID) throw damaged('table-id', c + 2);
    frame.ids.push(id);
    frame.h.push(h);
    frame.v.push(v);
    frame.tq.push(tq);
    blocks += h * v;
  }
  if (count > 1 && blocks > MAX_BLOCKS_PER_MCU) throw unsupported('sampling', at);
  // Only the first component (luma) is reconstructed, at full size: no other component may be sampled more densely.
  if (frame.h.some((h) => h > frame.h[0]!) || frame.v.some((v) => v > frame.v[0]!)) throw unsupported('sampling', at);
  return frame;
}

/** The state of the segments before the scan. */
interface Tables {
  quant: (Uint16Array | undefined)[];
  dc: (HuffmanTable | undefined)[];
  ac: (HuffmanTable | undefined)[];
  restartInterval: number;
  jfif: boolean;
  adobe: boolean;
}

const isAscii = (bytes: Uint8Array, at: number, text: string): boolean => {
  for (let k = 0; k < text.length; k += 1) if (bytes[at + k] !== text.charCodeAt(k)) return false;
  return true;
};

/**
 * Reads an SOS segment whose body is `[at, end)` (the marker at `markerAt`) against the frame and the tables, and
 * works out the layout of the scan.
 */
function readScan(bytes: Uint8Array, markerAt: number, at: number, end: number, frame: FrameHeader, tables: Tables): Omit<JpegFrame, 'restartMarkers' | 'entropyStart' | 'entropyEnd'> {
  const n = end - at;
  if (n < 1) throw damaged('segment-length', at - 2);
  const count = bytes[at]!;
  if (n !== 4 + 2 * count) throw damaged('segment-length', at - 2);
  if (count === 0) throw damaged('scan-components', at);
  if (count !== frame.ids.length) throw unsupported('scans', markerAt);
  const { width, height } = frame;
  const hMax = Math.max(...frame.h);
  const vMax = Math.max(...frame.v);
  const components: FrameComponent[] = [];
  for (let k = 0; k < count; k += 1) {
    const c = at + 1 + 2 * k;
    if (bytes[c] !== frame.ids[k]) throw damaged('scan-components', c);
    const td = bytes[c + 1]! >> 4;
    const ta = bytes[c + 1]! & 15;
    if (td > MAX_TABLE_ID || ta > MAX_TABLE_ID) throw damaged('table-id', c + 1);
    const quant = tables.quant[frame.tq[k]!];
    const dc = tables.dc[td];
    const ac = tables.ac[ta];
    if (!quant || !dc || !ac) throw damaged('missing-table', c);
    const h = frame.h[k]!;
    const v = frame.v[k]!;
    components.push({
      id: frame.ids[k]!,
      h,
      v,
      // A copy, so that the frame does not share a table with a later definition or with another call.
      quant: quant.slice(),
      dc,
      ac,
      blocksPerLine: Math.ceil(Math.ceil((width * h) / hMax) / 8),
      blocksPerColumn: Math.ceil(Math.ceil((height * v) / vMax) / 8),
    });
  }
  const p = at + 1 + 2 * count;
  if (bytes[p] !== 0 || bytes[p + 1] !== 63 || bytes[p + 2] !== 0) throw damaged('scan-parameters', p);
  if (count === 3) {
    // Read as YCbCr only when the file says so (JFIF) or its component ids do (1, 2, 3), and no Adobe segment or
    // R, G, B ids say anything else.
    const [a, b, c] = frame.ids;
    const rgb = a === 0x52 && b === 0x47 && c === 0x42;
    const ycc = a === 1 && b === 2 && c === 3;
    if (tables.adobe || rgb || !(tables.jfif || ycc)) throw unsupported('color-transform', markerAt);
  }
  const interleaved = count > 1;
  const mcusPerLine = interleaved ? Math.ceil(width / (8 * hMax)) : components[0]!.blocksPerLine;
  const mcuRows = interleaved ? Math.ceil(height / (8 * vMax)) : components[0]!.blocksPerColumn;
  return { width, height, hMax, vMax, components, interleaved, mcusPerLine, mcuRows, mcuCount: mcusPerLine * mcuRows, restartInterval: tables.restartInterval };
}

/**
 * Parses a JPEG file. A generator: it yields after each checkpoint so that `drive` can give the event loop a turn.
 * Reads the input only by index and `length`.
 */
export function* parseJpeg(bytes: Uint8Array, work: Work): Generator<void, JpegFrame, void> {
  const length = bytes.length;
  if (length < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new ImageDecodeError('NOT_JPEG', 'the input is not a JPEG file: it does not start with a start-of-image marker');
  const tables: Tables = { quant: [], dc: [], ac: [], restartInterval: 0, jfif: false, adobe: false };
  let frame: FrameHeader | undefined;
  let segments = 0;
  let pos = 2;
  work.steps += 2;
  for (;;) {
    work.checkpoint();
    yield;
    if (pos >= length) throw damaged('truncated', pos);
    if (bytes[pos] !== 0xff) throw damaged('expected-marker', pos);
    const markerAt = pos;
    // Fill bytes before the marker count against the header bytes, so their run is bounded too.
    const fillStop = Math.min(length, MAX_HEADER_BYTES + 1);
    pos += 1;
    while (pos < fillStop && bytes[pos] === 0xff) pos += 1;
    work.steps += pos - markerAt;
    if (pos > MAX_HEADER_BYTES) throw limitError('maxHeaderBytes', MAX_HEADER_BYTES, 'too many bytes before the scan data');
    if (pos >= length) throw damaged('truncated', pos);
    const m = bytes[pos]!;
    pos += 1;
    work.steps += 1;
    segments += 1;
    if (segments > MAX_SEGMENTS) throw limitError('maxSegments', MAX_SEGMENTS, 'too many marker segments before the scan');

    if (m === 0xd9) throw damaged('no-scan', markerAt);
    if (m === 0xd8 || m === 0x00 || (m >= 0xd0 && m <= 0xd7)) throw damaged('unexpected-marker', markerAt);
    const refused = refusedMarker(m);
    if (refused !== null) {
      // SOF1 with samples of more than 8 bits is the 12-bit process: name it by its precision.
      const precise = m === 0xc1 && pos + 2 < length && bytes[pos + 2] !== 8;
      throw unsupported(precise ? 'precision' : refused, markerAt);
    }

    if (length - pos < 2) throw damaged('truncated', pos);
    const segmentLength = u16(bytes, pos);
    if (segmentLength < 2) throw damaged('segment-length', pos);
    const body = pos + 2;
    const end = pos + segmentLength;
    if (end > length) throw damaged('truncated', length);
    if (end > MAX_HEADER_BYTES) throw limitError('maxHeaderBytes', MAX_HEADER_BYTES, 'too many bytes before the scan data');
    work.steps += 2;

    if (m === 0xdb) {
      readQuantTables(bytes, body, end, tables.quant);
      work.steps += end - body;
    } else if (m === 0xc4) {
      readHuffmanTables(bytes, body, end, tables.dc, tables.ac);
      work.steps += end - body;
    } else if (m === 0xdd) {
      if (segmentLength !== 4) throw damaged('segment-length', pos);
      tables.restartInterval = u16(bytes, body);
      work.steps += 2;
    } else if (m === 0xc0) {
      if (frame) throw damaged('second-frame', markerAt);
      frame = readFrame(bytes, body, end, work);
      work.steps += end - body;
    } else if (m === 0xda) {
      if (!frame) throw damaged('scan-before-frame', markerAt);
      const scan = readScan(bytes, markerAt, body, end, frame, tables);
      work.steps += end - body;
      pos = end;
      const found = yield* readScanData(bytes, pos, scan.mcuCount, scan.restartInterval, work);
      return { ...scan, restartMarkers: found.restartMarkers, entropyStart: pos, entropyEnd: found.end };
    } else if (m >= 0xe0 && m <= 0xef) {
      // APPn: skipped by length. Only what decides the colour space is looked at.
      if (m === 0xe0 && segmentLength - 2 >= 14 && isAscii(bytes, body, 'JFIF\0')) {
        const major = bytes[body + 5]!;
        if (major !== 1) throw unsupported('jfif-version', markerAt);
        tables.jfif = true;
      }
      if (m === 0xee && segmentLength - 2 >= 5 && isAscii(bytes, body, 'Adobe')) tables.adobe = true;
      work.steps += Math.min(segmentLength - 2, 6);
    } else if (m !== 0xfe) {
      // Every marker is handled above: one that is not is a defect here.
      throw new ImageDecodeError('INTERNAL', 'an internal error occurred; please report it', { reason: 'unhandled-marker' });
    }
    pos = end;
  }
}

/**
 * Walks the scan data from `start` to the end-of-image marker: checks the restart markers (in order, as many as
 * the interval needs, none empty) and what follows the data. Returns where the data ends.
 */
function* readScanData(bytes: Uint8Array, start: number, mcuCount: number, interval: number, work: Work): Generator<void, { end: number; restartMarkers: number }, void> {
  const length = bytes.length;
  const expected = interval > 0 ? Math.ceil(mcuCount / interval) - 1 : 0;
  let restarts = 0;
  let intervalStart = start;
  let i = start;
  let nextCheck = start + SCAN_CHUNK;
  for (;;) {
    if (i >= nextCheck) {
      work.checkpoint();
      yield;
      nextCheck = i + SCAN_CHUNK;
    }
    const stop = Math.min(length, nextCheck);
    const from = i;
    while (i < stop && bytes[i] !== 0xff) i += 1;
    work.steps += i - from;
    if (i >= length) throw damaged('truncated', length);
    if (i === stop) continue;
    // An FF: a stuffed zero, or a marker after any number of fill bytes.
    let j = i + 1;
    while (j < length && bytes[j] === 0xff) {
      j += 1;
      if (j >= nextCheck) {
        work.checkpoint();
        yield;
        nextCheck = j + SCAN_CHUNK;
      }
    }
    work.steps += j - i + 1;
    if (j >= length) throw damaged('truncated', length);
    const m = bytes[j]!;
    if (m === 0x00) {
      if (j !== i + 1) throw damaged('entropy-data', i);
      i = j + 1;
      continue;
    }
    if (i === intervalStart) throw damaged('entropy-data', i);
    if (m >= 0xd0 && m <= 0xd7) {
      if (restarts >= expected) throw damaged('restart-count', i);
      if (m !== 0xd0 + (restarts & 7)) throw damaged('restart-order', i);
      restarts += 1;
      i = j + 1;
      intervalStart = i;
      continue;
    }
    if (m === 0xda) throw unsupported('scans', i);
    if (m !== 0xd9) throw damaged('marker-after-scan', i);
    if (restarts !== expected) throw damaged('restart-count', i);
    // More than 16 bytes after EOI must be further complete images, walked by their markers and never decoded.
    if (length - (j + 1) > MAX_TRAILING_BYTES) yield* walkFurtherImages(bytes, j + 1, work);
    return { end: i, restartMarkers: restarts };
  }
}
