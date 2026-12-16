// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The PNG chunk walk: one forward pass over the chunks, from the signature to `IEND`, without recursion and without
// inflating anything. It accepts one form of PNG (8-bit samples, not interlaced, colour types 0, 2, 3, 4 and 6) and
// refuses everything else by name. Every length is checked against the bytes that remain before it is used, every
// chunk's CRC is checked, ancillary chunks other than `tRNS` are passed over by their length without reading what
// they hold, and the image header is checked against the limits before anything is allocated for the image. The
// image data is only delimited here, and its zlib header checked: deflate with a window of 32 kB, or with a smaller
// window only when the whole inflated image fits in it. It is inflated in `png-image.ts`.

import { crc32 } from './crc32.ts';
import { damaged, ImageDecodeError, limitError, unsupported } from './errors.ts';
import { CRC_SLICE, MAX_CHUNKS, MAX_INFLATED_BYTES, MAX_PNG_NUMBER, MAX_TRAILING_BYTES } from './limits.ts';
import type { Work } from './work.ts';

/** The colour types this version decodes: 0 grey, 2 RGB, 3 palette, 4 grey and alpha, 6 RGBA. */
export type ColourType = 0 | 2 | 3 | 4 | 6;

/** What the chunk walk found: the image header, the palette and transparency, and where the image data lies. */
export interface PngLayout {
  readonly width: number;
  readonly height: number;
  readonly colourType: ColourType;
  /** Samples per pixel: 1, 3, 1, 2 or 4 for colour types 0, 2, 3, 4 and 6 (one byte each). */
  readonly channels: number;
  /** The bytes the image data inflates to: `height * (1 + width * channels)`, at most `MAX_INFLATED_BYTES`. */
  readonly expected: number;
  /** The `PLTE` entries (3 bytes each), copied from the file; for colour type 3, and checked but unused for 2 and 6. */
  readonly palette: Uint8Array | undefined;
  /** The `tRNS` data, copied from the file: an alpha for each of the first palette entries, or one grey or RGB colour of 16-bit samples. */
  readonly transparency: Uint8Array | undefined;
  /** The data of each `IDAT` chunk that has any, in file order, as pairs of offsets: start, end (exclusive). */
  readonly idat: readonly number[];
  /** The bytes of image data in all `IDAT` chunks. */
  readonly idatBytes: number;
  /** The offset of the first `IDAT` chunk (its length field): where faults inside the image data are reported. */
  readonly firstIdat: number;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

// The chunk types this version reads, as big-endian numbers of their four letters, matched exactly (case included).
const IHDR = 0x49484452;
const PLTE = 0x504c5445;
const IDAT = 0x49444154;
const IEND = 0x49454e44;
const TRNS = 0x74524e53;
const BKGD = 0x624b4744;

/** The most bytes a `PLTE` chunk may hold: 256 entries of 3 bytes. */
const MAX_PALETTE_BYTES = 768;

const u32 = (bytes: Uint8Array, at: number): number => ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;

const isLetter = (b: number): boolean => (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a);

/** Whether the format defines this bit depth for this colour type (the PNG specification, 11.2.2). */
function definedDepth(colourType: number, depth: number): boolean | undefined {
  switch (colourType) {
    case 0:
      return depth === 1 || depth === 2 || depth === 4 || depth === 8 || depth === 16;
    case 3:
      return depth === 1 || depth === 2 || depth === 4 || depth === 8;
    case 2:
    case 4:
    case 6:
      return depth === 8 || depth === 16;
    default:
      // Colour types 1, 5, 7 and up are not defined.
      return undefined;
  }
}

const CHANNELS: Readonly<Record<ColourType, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

interface Header {
  width: number;
  height: number;
  colourType: ColourType;
  channels: number;
  expected: number;
}

/** Reads an `IHDR` chunk at `pos` (its length field) and checks it: the format's rules, then the accepted form, then the limits. */
function readHeader(bytes: Uint8Array, pos: number, length: number, work: Work): Header {
  if (length !== 13) throw damaged('chunk-length', pos);
  const at = pos + 8;
  const width = u32(bytes, at);
  const height = u32(bytes, at + 4);
  const depth = bytes[at + 8]!;
  const colourType = bytes[at + 9]!;
  if (width === 0 || width > MAX_PNG_NUMBER) throw damaged('image-header', at);
  if (height === 0 || height > MAX_PNG_NUMBER) throw damaged('image-header', at + 4);
  const defined = definedDepth(colourType, depth);
  if (defined === undefined) throw damaged('image-header', at + 9);
  if (!defined) throw damaged('image-header', at + 8);
  if (bytes[at + 10] !== 0) throw damaged('image-header', at + 10);
  if (bytes[at + 11] !== 0) throw damaged('image-header', at + 11);
  const interlace = bytes[at + 12]!;
  if (interlace > 1) throw damaged('image-header', at + 12);
  if (depth !== 8) throw unsupported('bit-depth', at + 8);
  if (interlace !== 0) throw unsupported('interlace', at + 12);
  const { maxSide, maxPixels } = work.limits;
  if (width > maxSide || height > maxSide) throw limitError('maxSide', maxSide, `the image is ${width} x ${height} pixels`);
  if (width * height > maxPixels) throw limitError('maxPixels', maxPixels, `the image is ${width} x ${height} pixels`);
  const type = colourType as ColourType;
  const channels = CHANNELS[type];
  const expected = height * (1 + width * channels);
  // The limits above make this impossible: a larger size would be a defect here, not in the file.
  if (expected > MAX_INFLATED_BYTES) throw new ImageDecodeError('INTERNAL', 'an internal error occurred; please report it', { reason: 'inflated-size' });
  return { width, height, colourType: type, channels, expected };
}

/** Copies `bytes[start, start + length)`, by index. */
function copyOf(bytes: Uint8Array, start: number, length: number): Uint8Array {
  const copy = new Uint8Array(length);
  for (let k = 0; k < length; k += 1) copy[k] = bytes[start + k]!;
  return copy;
}

// Where the walk stands with respect to the image data: before the first `IDAT`, among the `IDAT` chunks, or after them.
const BEFORE = 0;
const INSIDE = 1;
const AFTER = 2;

/**
 * Walks the chunks of a PNG file. A generator: it yields after each checkpoint so that `drive` can give the event
 * loop a turn. Reads the input only by index and `length`. Faults are reported in file order: every chunk to `IEND`,
 * then the bytes after it, then the zlib header of the image data.
 */
export function* parsePng(bytes: Uint8Array, work: Work): Generator<void, PngLayout, void> {
  const length = bytes.length;
  if (length < SIGNATURE.length || SIGNATURE.some((b, k) => bytes[k] !== b)) {
    throw new ImageDecodeError('NOT_PNG', 'the input is not a PNG file: it does not start with the PNG signature');
  }
  work.steps += SIGNATURE.length;
  let header: Header | undefined;
  let palette: Uint8Array | undefined;
  let transparency: Uint8Array | undefined;
  let background = false;
  let phase = BEFORE;
  const idat: number[] = [];
  let idatBytes = 0;
  let firstIdat = -1;
  let chunks = 0;
  let pos = SIGNATURE.length;
  for (;;) {
    work.checkpoint();
    yield;
    // The chunk's length and type.
    if (length - pos < 8) throw damaged('truncated', length);
    chunks += 1;
    if (chunks > MAX_CHUNKS) throw limitError('maxChunks', MAX_CHUNKS, 'too many chunks');
    const chunkLength = u32(bytes, pos);
    work.steps += 8;
    if (chunkLength > MAX_PNG_NUMBER) throw damaged('chunk-length', pos);
    if (!isLetter(bytes[pos + 4]!) || !isLetter(bytes[pos + 5]!) || !isLetter(bytes[pos + 6]!) || !isLetter(bytes[pos + 7]!)) throw damaged('chunk-type', pos);
    // The third letter's case bit is reserved and must be clear (upper case) in every chunk type the specification allows.
    if ((bytes[pos + 6]! & 0x20) !== 0) throw damaged('chunk-type', pos);
    const data = pos + 8;
    const end = data + chunkLength;
    if (length - data < chunkLength + 4) throw damaged('truncated', length);

    // The CRC of the type and the data, in slices with a check between two.
    let crc = 0;
    for (let at = pos + 4; at < end; at += CRC_SLICE) {
      if (at > pos + 4) {
        work.checkpoint();
        yield;
      }
      const stop = Math.min(end, at + CRC_SLICE);
      crc = crc32(bytes, at, stop, crc);
      work.steps += stop - Math.max(at, data);
    }
    work.steps += 4;
    if (crc !== u32(bytes, end)) throw damaged('crc', pos);

    // The order and the type rules.
    const type = u32(bytes, pos + 4);
    if (chunks === 1 && type !== IHDR) throw damaged('chunk-order', pos);
    if (type !== IDAT && phase === INSIDE) phase = AFTER;
    if (type === IHDR) {
      if (chunks !== 1) throw damaged('chunk-order', pos);
      header = readHeader(bytes, pos, chunkLength, work);
    } else if (type === PLTE) {
      // tRNS must follow PLTE: a reader that meets PLTE after it drops the transparency. In colour types 2 and 6 bKGD
      // must follow it too: a reader that meets a suggested palette after bKGD drops the palette with a warning.
      const suggested = header!.colourType === 2 || header!.colourType === 6;
      if (palette || transparency || phase !== BEFORE || (suggested && background)) throw damaged('chunk-order', pos);
      if (chunkLength < 3 || chunkLength > MAX_PALETTE_BYTES || chunkLength % 3 !== 0) throw damaged('chunk-length', pos);
      if (header!.colourType === 0 || header!.colourType === 4) throw damaged('palette', pos);
      palette = copyOf(bytes, data, chunkLength);
    } else if (type === TRNS) {
      if (transparency || phase !== BEFORE) throw damaged('chunk-order', pos);
      const colourType = header!.colourType;
      if (colourType === 4 || colourType === 6) throw damaged('transparency', pos);
      if (colourType === 3) {
        if (!palette) throw damaged('chunk-order', pos);
        if (chunkLength === 0) throw damaged('chunk-length', pos);
        if (chunkLength > palette.length / 3) throw damaged('transparency', pos);
      } else {
        if (chunkLength !== (colourType === 0 ? 2 : 6)) throw damaged('chunk-length', pos);
        // 16-bit samples of an 8-bit image: the high byte must be 0.
        for (let k = 0; k < chunkLength; k += 2) if (bytes[data + k] !== 0) throw damaged('transparency', data + k);
      }
      transparency = copyOf(bytes, data, chunkLength);
    } else if (type === IDAT) {
      if (phase === AFTER) throw damaged('chunk-order', pos);
      if (phase === BEFORE) {
        if (header!.colourType === 3 && !palette) throw damaged('palette', pos);
        firstIdat = pos;
        phase = INSIDE;
      }
      if (chunkLength > 0) idat.push(data, end);
      idatBytes += chunkLength;
    } else if (type === IEND) {
      if (chunkLength !== 0) throw damaged('chunk-length', pos);
      if (phase === BEFORE) throw damaged('no-image-data', pos);
      const after = end + 4;
      if (length - after > MAX_TRAILING_BYTES) throw damaged('trailing-data', after);
      const { width, height, colourType, channels, expected } = header!;
      checkZlibHeader(bytes, idat, idatBytes, firstIdat, expected);
      return { width, height, colourType, channels, expected, palette, transparency, idat, idatBytes, firstIdat };
    } else if (type === BKGD) {
      // Passed over like any other ancillary chunk; only that it came is kept, for the place of a suggested palette.
      background = true;
    } else if ((bytes[pos + 4]! & 0x20) === 0) {
      throw unsupported('critical-chunk', pos);
    }
    // Any other chunk is ancillary: passed over by its length, its data never read.
    pos = end + 4;
  }
}

/**
 * Checks the zlib header, the first two bytes of the image data (which may lie in two `IDAT` chunks), from the raw
 * bytes: deflate (method 8), a window of at most 32 kB (CINFO 0 to 7), a correct check, and no preset dictionary.
 * Then, for a window smaller than 32 kB (CINFO 0 to 6, a window of 2^(CINFO + 8) bytes), that the whole image fits
 * in it: `expected`, the bytes the image data inflates to, known from the image header, is at most the window. This
 * runs before anything is inflated.
 *
 * zlib, and so Node's inflate, checks a back-reference's distance against the window only when the reference
 * reaches before the output of the current `inflate()` call. Whether a reference further back than the declared
 * window is caught therefore depends on how the output falls into calls, and that differs between readers: libpng,
 * for one, inflates one row per call. When the whole inflated image fits in the declared window, no distance can
 * reach past the window without also reaching before the start of the data, which every reader refuses. The verdict
 * then does not depend on how the output is split, and no file accepted here can make another reader report a
 * distance too far back.
 */
function checkZlibHeader(bytes: Uint8Array, idat: readonly number[], idatBytes: number, firstIdat: number, expected: number): void {
  if (idatBytes < 2) throw damaged('image-underrun', firstIdat);
  const first = idat[0]!;
  const cmf = bytes[first]!;
  const flg = first + 1 < idat[1]! ? bytes[first + 1]! : bytes[idat[2]!]!;
  if ((cmf & 0x0f) !== 8 || cmf >> 4 > 7 || ((cmf << 8) | flg) % 31 !== 0 || (flg & 0x20) !== 0) throw damaged('zlib-header', first);
  const cinfo = cmf >> 4;
  if (cinfo < 7 && expected > 2 ** (cinfo + 8)) throw damaged('zlib-header', first);
}
