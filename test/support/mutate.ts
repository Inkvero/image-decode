// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Seeded mutations of valid JPEG files, shared by the fuzz test and the mutation differential.

import { concat } from './jpeg.ts';

/** mulberry32: a small seeded generator, so a failing case can be made again. */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const MARKERISH = [0x00, 0x01, 0xff, 0xd0, 0xd7, 0xd8, 0xd9, 0xda, 0xdb, 0xdc, 0xdd, 0xc0, 0xc1, 0xc2, 0xc4, 0xcc, 0xe0, 0xee, 0xfe];
const LENGTHS = [0, 1, 2, 3, 4, 0x7f, 0x80, 0xff, 0x100, 0xfffe, 0xffff];

/** The offsets of the marker segments with a length field (the `FF` of each), before the scan data. */
export function segmentStarts(bytes: Uint8Array): number[] {
  const starts: number[] = [];
  for (let i = 2; i + 3 < bytes.length && bytes[i] === 0xff; ) {
    starts.push(i);
    if (bytes[i + 1] === 0xda) break;
    i += 4 + ((bytes[i + 2]! << 8) | bytes[i + 3]!) - 2;
  }
  return starts;
}

/** One to three mutations of a seed file. */
export function mutate(source: Uint8Array, next: () => number): Uint8Array {
  let bytes = source;
  const pick = (n: number): number => Math.floor(next() * n);
  for (let round = 1 + pick(3); round > 0; round -= 1) {
    const at = pick(bytes.length);
    const starts = segmentStarts(bytes);
    const segmentAt = starts.length > 0 ? starts[pick(starts.length)]! : 2;
    switch (pick(17)) {
      case 0: // a random byte
        bytes = bytes.slice();
        bytes[at] = pick(256);
        break;
      case 1: // a byte that matters to markers
        bytes = bytes.slice();
        bytes[at] = MARKERISH[pick(MARKERISH.length)]!;
        break;
      case 2: // cut off
        bytes = bytes.slice(0, at);
        break;
      case 3: // inserted bytes
        bytes = concat(bytes.subarray(0, at), Array.from({ length: 1 + pick(8) }, () => (next() < 0.3 ? 0xff : pick(256))), bytes.subarray(at));
        break;
      case 4: // a range removed
        bytes = concat(bytes.subarray(0, at), bytes.subarray(Math.min(bytes.length, at + 1 + pick(40))));
        break;
      case 5: {
        // a segment length set to an extreme
        bytes = bytes.slice();
        const length = next() < 0.5 ? LENGTHS[pick(LENGTHS.length)]! : pick(0x10000);
        if (segmentAt + 3 < bytes.length) {
          bytes[segmentAt + 2] = length >> 8;
          bytes[segmentAt + 3] = length & 0xff;
        }
        break;
      }
      case 6: {
        // a segment repeated
        const length = segmentAt + 3 < bytes.length ? 2 + ((bytes[segmentAt + 2]! << 8) | bytes[segmentAt + 3]!) : 0;
        bytes = concat(bytes.subarray(0, segmentAt), bytes.subarray(segmentAt, segmentAt + length), bytes.subarray(segmentAt));
        break;
      }
      case 7: // trailing data
        bytes = concat(bytes, Array.from({ length: 1 + pick(6) }, () => pick(256)));
        break;
      case 8: {
        // a byte of a segment body (tables, frame and scan headers) set to an edge value
        const start = starts.length > 0 ? segmentAt + 4 : 2;
        const where = start + pick(Math.max(1, Math.min(70, bytes.length - start)));
        if (where < bytes.length) {
          bytes = bytes.slice();
          bytes[where] = [0, 1, 2, 3, 4, 8, 12, 15, 16, 17, 0x11, 0x22, 0x33, 63, 64, 0x7f, 0x80, 0xff][pick(18)]!;
        }
        break;
      }
      case 9: {
        // a bit flipped in the scan data
        const from = scanDataStart(bytes);
        if (from < bytes.length - 2) {
          bytes = bytes.slice();
          bytes[from + pick(bytes.length - 2 - from)]! ^= 1 << pick(8);
        }
        break;
      }
      case 10: {
        // two neighbouring segments swapped
        const k = pick(Math.max(1, starts.length - 1));
        if (k + 1 < starts.length) {
          const a = starts[k]!;
          const b = starts[k + 1]!;
          const bEnd = b + 2 + ((bytes[b + 2]! << 8) | bytes[b + 3]!);
          if (bEnd <= bytes.length) bytes = concat(bytes.subarray(0, a), bytes.subarray(b, bEnd), bytes.subarray(a, b), bytes.subarray(bEnd));
        }
        break;
      }
      case 11: {
        // a Huffman table damaged: one of its counts or symbols changed
        const tables = starts.filter((at) => bytes[at + 1] === 0xc4);
        if (tables.length > 0) {
          const at = tables[pick(tables.length)]!;
          const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
          const where = next() < 0.5 ? at + 5 + pick(16) : at + 4 + pick(Math.max(1, length - 2));
          if (where < bytes.length) {
            bytes = bytes.slice();
            bytes[where] = next() < 0.5 ? (bytes[where]! + (next() < 0.5 ? 1 : 255)) & 0xff : pick(256);
          }
        }
        break;
      }
      case 12: {
        // a segment shortened, its length field kept consistent
        const length = segmentAt + 3 < bytes.length ? (bytes[segmentAt + 2]! << 8) | bytes[segmentAt + 3]! : 0;
        if (length > 2) {
          const cut = 1 + pick(Math.min(length - 2, 20));
          const end = segmentAt + 2 + length;
          bytes = concat(bytes.subarray(0, segmentAt + 2), [(length - cut) >> 8, (length - cut) & 0xff], bytes.subarray(segmentAt + 4, end - cut), bytes.subarray(end));
        }
        break;
      }
      case 13: // bytes after EOI around the bound of 16
        bytes = concat(bytes, Array.from({ length: 10 + pick(14) }, () => pick(256)));
        break;
      case 14: {
        // a restart marker removed, or one put in
        const from = scanDataStart(bytes);
        const markers: number[] = [];
        for (let i = from; i + 1 < bytes.length; i += 1) if (bytes[i] === 0xff && bytes[i + 1]! >= 0xd0 && bytes[i + 1]! <= 0xd7) markers.push(i);
        if (markers.length > 0 && next() < 0.5) {
          const at = markers[pick(markers.length)]!;
          bytes = concat(bytes.subarray(0, at), bytes.subarray(at + 2));
        } else if (from < bytes.length - 2) {
          const at = from + pick(bytes.length - 2 - from);
          bytes = concat(bytes.subarray(0, at), [0xff, 0xd0 + pick(8)], bytes.subarray(at));
        }
        break;
      }
      case 15: {
        // a byte inside a segment, the kind of segment chosen first (APPn and COM, DQT, DHT, DRI, SOF, SOS), so that
        // every kind is reached as often as the others: a random value, or one more or one less
        const kinds = new Map<number, number[]>();
        for (const at of starts) {
          const m = bytes[at + 1]!;
          const kind = m >= 0xe0 && m <= 0xef ? 0xe0 : m;
          kinds.set(kind, [...(kinds.get(kind) ?? []), at]);
        }
        const groups = [...kinds.values()];
        if (groups.length > 0) {
          const group = groups[pick(groups.length)]!;
          const at = group[pick(group.length)]!;
          const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
          const where = at + 4 + pick(Math.max(1, Math.min(length - 2, 64)));
          if (where < bytes.length) {
            bytes = bytes.slice();
            bytes[where] = next() < 0.5 ? pick(256) : (bytes[where]! + (next() < 0.5 ? 1 : 255)) & 0xff;
          }
        }
        break;
      }
      default: {
        // a restart marker or EOI moved, swapped or removed in the scan data
        bytes = bytes.slice();
        for (let i = bytes.length - 1; i > 0; i -= 1) {
          if (bytes[i - 1] === 0xff && bytes[i]! >= 0xd0 && bytes[i]! <= 0xd9 && next() < 0.3) {
            bytes[i] = 0xd0 + pick(10);
            break;
          }
        }
      }
    }
  }
  return bytes;
}


/** The offset just after the scan header (the start of the scan data), or the length when there is none. */
export function scanDataStart(bytes: Uint8Array): number {
  const starts = segmentStarts(bytes);
  const last = starts.at(-1);
  if (last === undefined || bytes[last + 1] !== 0xda || last + 3 >= bytes.length) return bytes.length;
  return Math.min(bytes.length, last + 2 + ((bytes[last + 2]! << 8) | bytes[last + 3]!));
}
