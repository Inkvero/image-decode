// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// What may follow the end of the first image: at most 16 bytes of any value, or up to 15 further complete JPEG
// images back to back, each from its SOI to its own EOI, with at most 16 bytes of any value after the last. A
// further image is walked by its markers only and never decoded: its tables and its frame header are skipped by
// length, and its scan data is walked only to find where it ends. Every way out of that form is refused as
// `trailing-data` at the byte after the first image's EOI, the error a file with nothing but bytes after its first
// image gets. Reads the input only by index and `length`.

import { damaged } from './errors.ts';
import { MAX_SEGMENTS, MAX_TRAILING_BYTES, SCAN_CHUNK } from './limits.ts';
import type { Work } from './work.ts';

/** The most complete JPEG images that may follow the first one (16 images in all). */
export const MAX_FURTHER_IMAGES = 15;

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;

/** The markers a further image may hold that are skipped by length: APPn, COM, DQT, DHT, DRI and DAC. */
const isSkipped = (m: number): boolean => (m >= 0xe0 && m <= 0xef) || m === 0xfe || m === 0xdb || m === 0xc4 || m === 0xdd || m === 0xcc;

/** The frame headers of the non-hierarchical processes: SOF0 to SOF3 (Huffman coding) and SOF9 to SOF11 (arithmetic). */
const isFrameHeader = (m: number): boolean => (m >= 0xc0 && m <= 0xc3) || (m >= 0xc9 && m <= 0xcb);

/**
 * Checks the bytes from `firstEnd`, the byte after the first image's EOI, to the end of the input. Returns when they
 * are in the accepted form; throws `DAMAGED` `trailing-data` at `firstEnd` when they are not. A generator, like the
 * parser: it yields after each checkpoint.
 */
export function* walkFurtherImages(bytes: Uint8Array, firstEnd: number, work: Work): Generator<void, void, void> {
  const length = bytes.length;
  let further = 0;
  let pos = firstEnd;
  // After every image's EOI: 16 bytes or fewer end the input, or the next image starts there. Nothing is searched for.
  while (length - pos > MAX_TRAILING_BYTES) {
    work.checkpoint();
    yield;
    if (further === MAX_FURTHER_IMAGES) throw damaged('trailing-data', firstEnd);
    if (bytes[pos] !== 0xff || bytes[pos + 1] !== SOI) throw damaged('trailing-data', firstEnd);
    work.steps += 2;
    further += 1;
    pos = yield* walkImage(bytes, pos + 2, work, firstEnd);
  }
}

/**
 * Walks one further image by its markers, from the byte after its SOI, and returns the byte after its EOI. `origin`
 * is the offset every refusal names.
 */
function* walkImage(bytes: Uint8Array, start: number, work: Work, origin: number): Generator<void, number, void> {
  const length = bytes.length;
  let markers = 0;
  let frame = false;
  // `pos` is always the byte after a marker's code: the code is `bytes[pos - 1]`.
  let pos = yield* readMarker(bytes, start, work, origin);
  for (;;) {
    work.checkpoint();
    yield;
    const m = bytes[pos - 1]!;
    markers += 1;
    if (markers > MAX_SEGMENTS) throw damaged('trailing-data', origin);
    // Every other marker is refused here, EOI too: it may only end scan data, which the walk below finds.
    const frameHeader = isFrameHeader(m);
    if (!frameHeader && m !== SOS && !isSkipped(m)) throw damaged('trailing-data', origin);
    if (length - pos < 2) throw damaged('trailing-data', origin);
    const segmentLength = (bytes[pos]! << 8) | bytes[pos + 1]!;
    work.steps += 2;
    if (segmentLength < 2) throw damaged('trailing-data', origin);
    const end = pos + segmentLength;
    if (end > length) throw damaged('trailing-data', origin);
    if (frameHeader) {
      // Exactly one frame header, before the first scan; its contents are not read.
      if (frame) throw damaged('trailing-data', origin);
      frame = true;
    } else if (m === SOS) {
      if (!frame) throw damaged('trailing-data', origin);
      pos = yield* walkScanData(bytes, end, work, origin);
      if (bytes[pos - 1] === EOI) return pos;
      // Another marker ended the scan data (tables, or the next scan of a progressive image): its code is read.
      continue;
    }
    pos = yield* readMarker(bytes, end, work, origin);
  }
}

/**
 * Reads the marker at `at`: an `FF`, any number of fill `FF` bytes, then its code. Returns the byte after the code.
 * A run of fill bytes is checked once per `SCAN_CHUNK` bytes, as in scan data.
 */
function* readMarker(bytes: Uint8Array, at: number, work: Work, origin: number): Generator<void, number, void> {
  const length = bytes.length;
  if (at >= length || bytes[at] !== 0xff) throw damaged('trailing-data', origin);
  let pos = at + 1;
  let nextCheck = pos + SCAN_CHUNK;
  while (pos < length && bytes[pos] === 0xff) {
    pos += 1;
    if (pos >= nextCheck) {
      work.checkpoint();
      yield;
      nextCheck = pos + SCAN_CHUNK;
    }
  }
  work.steps += pos - at;
  if (pos >= length) throw damaged('trailing-data', origin);
  work.steps += 1;
  return pos + 1;
}

/**
 * Walks the scan data of a further image from `start`, as the parser walks the first image's: bytes other than `FF`,
 * stuffed zeros (`FF 00`, not after fill bytes), restart markers (their order and count are not checked), and fill
 * bytes before a marker. Returns the byte after the code of the first other marker, which ends the scan data.
 */
function* walkScanData(bytes: Uint8Array, start: number, work: Work, origin: number): Generator<void, number, void> {
  const length = bytes.length;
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
    if (i >= length) throw damaged('trailing-data', origin);
    if (i === stop) continue;
    // An FF: a stuffed zero, a restart marker, or another marker after any number of fill bytes.
    let j = i + 1;
    while (j < length && bytes[j] === 0xff) {
      j += 1;
      if (j >= nextCheck) {
        work.checkpoint();
        yield;
        nextCheck = j + SCAN_CHUNK;
      }
    }
    work.steps += j - i;
    if (j >= length) throw damaged('trailing-data', origin);
    work.steps += 1;
    const m = bytes[j]!;
    if (m === 0x00) {
      if (j !== i + 1) throw damaged('trailing-data', origin);
      i = j + 1;
      continue;
    }
    if (m >= 0xd0 && m <= 0xd7) {
      i = j + 1;
      continue;
    }
    return j + 1;
  }
}
