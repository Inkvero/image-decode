// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import type { DecodeLimits } from './limits.ts';

export type ImageDecodeErrorCode =
  /** The bytes are not a JPEG file: they do not start with the start-of-image marker (`FF D8`). */
  | 'NOT_JPEG'
  /** The bytes are not a PNG file: they do not start with the PNG signature (`89 50 4E 47 0D 0A 1A 0A`). */
  | 'NOT_PNG'
  /** A file in a form this version does not decode; `details.reason` names the form. */
  | 'UNSUPPORTED'
  /** A file that breaks the format or the accepted form; `details.reason` names what, `details.offset` where. */
  | 'DAMAGED'
  /** A limit was reached; `details.limit` names it and `details.value` is the limit in force. */
  | 'LIMIT_EXCEEDED'
  /** The time limit (`limits.timeoutMs`) passed. */
  | 'TIMEOUT'
  /** The abort signal fired. */
  | 'ABORTED'
  /** The arguments are not valid; `details.path` names the one at fault. */
  | 'INVALID_ARGUMENT'
  /** A defect in this library, not a problem with the input: please report it. */
  | 'INTERNAL';

/** Why a file is `UNSUPPORTED`. The JPEG reasons come first, then the PNG ones. */
export type UnsupportedReason =
  /** Progressive coding (`SOF2`). */
  | 'progressive'
  /** Arithmetic coding (`SOF9` to `SOF11`, or a `DAC` segment). */
  | 'arithmetic'
  /** Samples or quantisation values of more than 8 bits (`SOF1` with 12-bit samples, a 16-bit `DQT` table). */
  | 'precision'
  /** Lossless coding (`SOF3`). */
  | 'lossless'
  /** Extended sequential coding with 8-bit samples (`SOF1`). */
  | 'extended'
  /** Hierarchical coding (`SOF5` to `SOF7`, `SOF13` to `SOF15`, `DHP`, `EXP`). */
  | 'hierarchical'
  /** A number of components other than 1 or 3 (CMYK has 4). */
  | 'components'
  /** A sampling factor other than 1 or 2, more than 10 blocks in one MCU, or a first (luma) component sampled less than another. */
  | 'sampling'
  /** Three components that are not known to be YCbCr: an Adobe segment, component ids `R`, `G`, `B`, or neither a JFIF segment nor ids 1, 2, 3. */
  | 'color-transform'
  /** More than one scan, or a scan that does not hold every component. */
  | 'scans'
  /** A JFIF segment with a major version other than 1. */
  | 'jfif-version'
  /** A marker of no other kind in this list (`DNL`, `TEM`, `JPG`, `JPGn`, a reserved marker). */
  | 'marker'
  /** PNG: samples of 1, 2, 4 or 16 bits (only 8 bits are decoded). */
  | 'bit-depth'
  /** PNG: an interlaced image (Adam7). */
  | 'interlace'
  /** PNG: a critical chunk (upper-case first letter) other than `IHDR`, `PLTE`, `IDAT` and `IEND`. */
  | 'critical-chunk';

/** What is broken when a file is `DAMAGED`. The JPEG reasons come first, then the PNG ones; two are shared. */
export type DamagedReason =
  /** The data ends before the file does (JPEG and PNG). */
  | 'truncated'
  /** A byte that is not `FF` where a marker must start. */
  | 'expected-marker'
  /** A marker where it may not stand: a second `SOI`, `RSTn` outside the scan data, `EOI` before the scan. */
  | 'unexpected-marker'
  /** A segment length that does not fit what the segment holds. */
  | 'segment-length'
  /** A table number above 3, or a table class above 1. */
  | 'table-id'
  /** A quantisation value of 0, or a table precision other than 0 and 1. */
  | 'quantization-table'
  /** A Huffman table with no codes, more than 256, more codes than its lengths allow, or a symbol a baseline file cannot hold. */
  | 'huffman-table'
  /** A frame header with a width or height of 0, no components, or a component id used twice. */
  | 'frame-header'
  /** A second `SOF0` segment. */
  | 'second-frame'
  /** A scan header before the frame header. */
  | 'scan-before-frame'
  /** A scan header whose components are not the frame's, in the frame's order. */
  | 'scan-components'
  /** A scan header with a spectral selection or successive approximation that a baseline scan cannot have. */
  | 'scan-parameters'
  /** A component whose quantisation or Huffman table was not defined before the scan. */
  | 'missing-table'
  /** Restart markers that do not count 0 to 7 and around again. */
  | 'restart-order'
  /** A number of restart markers other than the restart interval requires. */
  | 'restart-count'
  /** Scan data that is empty, or holds `FF` fill bytes before a stuffed zero. */
  | 'entropy-data'
  /** A marker other than `EOI` after the scan data. */
  | 'marker-after-scan'
  /** Scan data that ends (at a restart marker or at the end) before the last MCU of its interval is complete. */
  | 'scan-underrun'
  /** Whole bytes of scan data left after the last MCU of a restart interval or of the image. */
  | 'scan-overrun'
  /** A Huffman code that is not in its table. */
  | 'huffman-code'
  /** A run of zeros or a coefficient past the 64 of a block. */
  | 'coefficient-overrun'
  /** A luma block whose dequantised coefficients have more energy than 8-bit samples can give (see the README). */
  | 'coefficient-range'
  /** More than 16 bytes after the end-of-image marker that are not further complete JPEG images, or more than 15 further images; or more than 16 bytes after the `IEND` chunk of a PNG file. */
  | 'trailing-data'
  /** No scan before the end-of-image marker. */
  | 'no-scan'
  /** PNG: a chunk length over 2^31 - 1, or one that does not fit what the chunk holds (`IHDR`, `PLTE`, `tRNS`, `IEND`). */
  | 'chunk-length'
  /** PNG: a chunk type that is not four ASCII letters. */
  | 'chunk-type'
  /** PNG: a chunk whose CRC does not match its type and data, for every chunk, ancillary ones included. */
  | 'crc'
  /** PNG: chunks out of order: not `IHDR` first, a second `IHDR`, `PLTE` or `tRNS`, `PLTE` after `tRNS`, either after `IDAT`, `tRNS` before the palette, or a chunk between two `IDAT` chunks. */
  | 'chunk-order'
  /** PNG: an image header with a width or height of 0 or over 2^31 - 1, a bit depth and colour type the format does not define, or a compression, filter or interlace method it does not define. */
  | 'image-header'
  /** PNG: a palette image without `PLTE` before its image data, or `PLTE` in a grey image. */
  | 'palette'
  /** PNG: `tRNS` in an image with an alpha channel, with more entries than the palette, or with a value over 255. */
  | 'transparency'
  /** PNG: no `IDAT` chunk before `IEND`. */
  | 'no-image-data'
  /** PNG: image data that does not start with a zlib header for deflate with a window of at most 32 kB, a correct check and no preset dictionary, or with a window smaller than 32 kB that the whole inflated image does not fit in. */
  | 'zlib-header'
  /** PNG: image data that zlib does not inflate, or whose checksum (Adler-32) is wrong or missing. */
  | 'image-data'
  /** PNG: image data that ends before the image does. */
  | 'image-underrun'
  /** PNG: image data that inflates to more bytes than the image holds. */
  | 'image-overrun'
  /** PNG: bytes in the `IDAT` chunks after the end of the zlib stream. */
  | 'image-data-after-end'
  /** PNG: a row whose filter type is above 4. */
  | 'filter-type'
  /** PNG: a pixel whose palette index is not below the number of palette entries. */
  | 'palette-index';

/** A limit an error can name: one of the options, or one of the fixed caps on the structure of the file. */
export type LimitName = keyof DecodeLimits | 'maxSegments' | 'maxHeaderBytes' | 'maxChunks';

/**
 * Extra context of an error. Never holds bytes taken from the file: only numbers and the fixed words below.
 */
export interface ImageDecodeErrorDetails {
  /** The limit that was reached (`LIMIT_EXCEEDED`, `TIMEOUT`). */
  limit?: LimitName;
  /** The limit in force (`LIMIT_EXCEEDED`, `TIMEOUT`). */
  value?: number;
  /** A byte offset in the file, where one helps (`DAMAGED`, `UNSUPPORTED`). */
  offset?: number;
  /** What was found (`UNSUPPORTED`, `DAMAGED`), or what failed (`INTERNAL`), from a fixed list of words. */
  reason?: UnsupportedReason | DamagedReason | (string & {});
  /** The option at fault (`INVALID_ARGUMENT`). */
  path?: string;
}

/** The error thrown (as a rejection) for every problem this library reports. */
export class ImageDecodeError extends Error {
  readonly code: ImageDecodeErrorCode;
  readonly details: ImageDecodeErrorDetails;

  constructor(code: ImageDecodeErrorCode, message: string, details: ImageDecodeErrorDetails = {}) {
    super(message);
    this.name = 'ImageDecodeError';
    this.code = code;
    this.details = details;
  }
}

/** A `LIMIT_EXCEEDED` error for `limit`. */
export const limitError = (limit: LimitName, value: number, what: string): ImageDecodeError =>
  new ImageDecodeError('LIMIT_EXCEEDED', `${what} (limit ${limit} = ${value})`, { limit, value });

/** A `DAMAGED` error with a reason from the fixed list, at a byte offset. */
export const damaged = (reason: DamagedReason, offset: number): ImageDecodeError =>
  new ImageDecodeError('DAMAGED', `the file is damaged: ${reason} at byte ${offset}`, { reason, offset });

/** An `UNSUPPORTED` error with a reason from the fixed list, at a byte offset. */
export const unsupported = (reason: UnsupportedReason, offset: number): ImageDecodeError =>
  new ImageDecodeError('UNSUPPORTED', `the file uses a form this version does not decode: ${reason} at byte ${offset}`, { reason, offset });
