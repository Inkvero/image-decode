# API

```ts
import { decodeJpegLuma, decodePngLuma, defaultLimits, ImageDecodeError } from '@inkvero/image-decode';
```

The package exports four values (`decodeJpegLuma`, `decodePngLuma`, `defaultLimits`, `ImageDecodeError`) and these types:
`DecodeOptions`, `DecodeLimits`, `LumaImage`, `ImageDecodeErrorCode`, `ImageDecodeErrorDetails`, `UnsupportedReason`,
`DamagedReason`, `LimitName`. A change to any of them, or to the codes and reasons below, is a change of the API.

## `decodeJpegLuma(bytes, options?)`

```ts
function decodeJpegLuma(bytes: Uint8Array, options?: DecodeOptions): Promise<LumaImage>;

interface DecodeOptions {
  limits?: Partial<DecodeLimits>; // lower limits than the defaults; a limit left out keeps its default
  signal?: AbortSignal;           // ends the call with ABORTED when it fires
}

interface LumaImage {
  width: number;
  height: number;
  data: Uint8Array; // width * height bytes, row by row from the top left
}
```

`bytes` is a `Uint8Array` (a `Buffer` is one). It is copied before anything else, after its length is checked
against `maxBytes`, so changing it during the call changes nothing. The call parses the file, checks it against the
accepted form and the limits, and decodes the luma; it resolves to the image or rejects with an
`ImageDecodeError`, never with another error and never with a partial image.

Options are checked strictly: an unknown key, a limit that is not a whole number from 1 to its hard maximum, or a
signal that is not an `AbortSignal` itself (one made by an `AbortController`, `AbortSignal.abort()`, `AbortSignal.timeout()`
or `AbortSignal.any()`, whose prototype is `AbortSignal.prototype`; not an object of the same shape, a proxy of a
signal or an object made with a signal as its prototype) is `INVALID_ARGUMENT`, with `details.path` naming it (for example
`options.limits.maxPixels`). An already aborted signal rejects with `ABORTED` at once.

## `decodePngLuma(bytes, options?)`

```ts
function decodePngLuma(bytes: Uint8Array, options?: DecodeOptions): Promise<LumaImage>;
```

The same arguments, options, result and limits as `decodeJpegLuma`, for a PNG file with 8-bit samples that is not
interlaced (colour types grey, RGB, palette, grey with alpha, RGBA). Alpha is composited over white, and gamma and
colour-profile chunks are ignored. A file that does not start with the PNG signature, a JPEG included, is
`NOT_PNG`. The codes and reasons are listed in the [README](../README.md#png-decodepngluma); `maxChunks` is a
`LimitName` for PNG files with more than 4,096 chunks.

## Limits

```ts
interface DecodeLimits {
  maxBytes: number;  // default and hard maximum 20,000,000
  maxPixels: number; // default and hard maximum 40,000,000
  maxSide: number;   // default and hard maximum 20,000
  timeoutMs: number; // default 10,000; hard maximum 60,000
}

const defaultLimits: Readonly<DecodeLimits>; // frozen
```

Fixed caps, not options (named in `details.limit` when reached): `maxSegments` (256 marker segments from `SOI` to
the scan header) and `maxHeaderBytes` (1,000,000 bytes from `SOI` to the end of the scan header). Fixed rules: at most
256 symbols in a Huffman table, table numbers 0 to 3, at most 16 bytes after `EOI`, or after the last of up to 15
further JPEG images, and the energy bound of luma blocks (2,047 squared, [below](#the-energy-bound)).

## Errors

```ts
class ImageDecodeError extends Error {
  readonly name: 'ImageDecodeError';
  readonly code: ImageDecodeErrorCode;
  readonly details: ImageDecodeErrorDetails;
}

interface ImageDecodeErrorDetails {
  limit?: LimitName;   // LIMIT_EXCEEDED, TIMEOUT
  value?: number;      // the limit in force
  offset?: number;     // a byte offset in the file (DAMAGED, UNSUPPORTED)
  reason?: UnsupportedReason | DamagedReason | string; // INTERNAL: the class name of the unexpected error
  path?: string;       // INVALID_ARGUMENT
}

type LimitName = 'maxBytes' | 'maxPixels' | 'maxSide' | 'timeoutMs' | 'maxSegments' | 'maxHeaderBytes' | 'maxChunks';
```

Details hold numbers and fixed words only, never bytes or text from the file. Messages are fixed text with numbers.

| Code | Meaning |
| --- | --- |
| `NOT_JPEG` | The input does not start with the start-of-image marker `FF D8`. |
| `NOT_PNG` | The input does not start with the PNG signature. |
| `UNSUPPORTED` | A JPEG or PNG form this version does not decode; `details.reason` is an `UnsupportedReason`. |
| `DAMAGED` | The file breaks the format or the accepted form; `details.reason` is a `DamagedReason`, `details.offset` where. |
| `LIMIT_EXCEEDED` | A limit or a fixed cap was reached. |
| `TIMEOUT` | `timeoutMs` passed. |
| `ABORTED` | The signal fired. |
| `INVALID_ARGUMENT` | An argument is not valid. |
| `INTERNAL` | A defect in this library: please report it. |

The reasons, with what each means, are listed in the [README](../README.md#what-it-refuses). The first fault met in
the file, in file order, is the one reported.

### The scan data and libjpeg-turbo

A file whose scan data libjpeg-turbo's `djpeg` warns about is always refused, so whenever this library returns an
image, `djpeg` decodes the same file without a warning and gives the same luma. This library is stricter in places
where `djpeg` decodes without a warning:

| Refusal | `djpeg` on the same file |
| --- | --- |
| `huffman-code` | "Corrupt JPEG data: bad Huffman code" |
| `scan-underrun` | "Corrupt JPEG data: premature end of data segment" |
| `scan-overrun` | "Corrupt JPEG data: N extraneous bytes before marker", or no warning when the extra bytes were already in its read-ahead buffer |
| `coefficient-overrun` | no warning: it writes the coefficient to the last place of the block |
| `coefficient-range` | no warning |
| `restart-order`, `restart-count` | "Corrupt JPEG data: found marker 0x… instead of RSTn", or "N extraneous bytes before marker" |
| `jfif-version` | "Warning: unknown JFIF revision number" (also for major version 2) |
| `color-transform` (an Adobe segment) | "Unknown Adobe color transform code" for transforms other than 0 to 2; no warning otherwise |
| `entropy-data` (fill bytes before a stuffed zero) | no warning: it reads them as a stuffed `FF` |

The mutation test checks the first sentence on 20,000 mutated files for every change.

## The energy bound

A luma block is decoded only when the energy of its dequantised coefficients (the sum of their squares) is at most
2,047 squared; past it the file is `DAMAGED` (`coefficient-range`). Write N for the norm of the block (the square
root of its energy). The bound is the largest N for which the 16-bit steps of libjpeg-turbo's SIMD accurate-integer
inverse DCT (NEON, SSE2, AVX2) provably stay in range, so that its samples equal these:

1. The first pass turns each column x of the block into 8 values, each a fixed linear form in x (with the 13-bit
   constants of the method) divided by 2^11 and rounded. The largest of the 8 forms has a norm of 11.31382 x 2^11
   (the exact transform: 4 x sqrt(8), about 11.31371), so each value is at most 11.31382 x |x| + 1/2 in size, and at
   most 11.31382 x N + 1/2: within 16 bits (32,767) while N <= 2,896.
2. The second pass adds or subtracts two first-pass values of one row, from two columns x and y. That is at most
   11.31382 x (|x| + |y|) + 1 <= 11.31382 x sqrt(2) x N + 1 = 16.00011 x N + 1, within 16 bits while
   N <= 2,047.85. This is the tightest step.
3. In the first pass, a sum of two dequantised coefficients is at most sqrt(2) x N, about 2,895; each dequantised
   coefficient alone is at most N. Both far inside 16 bits.

So the bound is 2,047 squared (N <= 2,047). The worst case of step 2 is two columns (or, after the first pass, two
rows) whose first-pass values peak at the same place: the tests decode such blocks just inside the bound, for every
pair of columns and of rows and every place of the peak, and require the samples to equal `djpeg`'s; and they
refuse such blocks from 2,048 up. With the earlier bound of 2,896, blocks of this shape from a norm of about 2,048.4
gave samples that differ from `djpeg`'s on arm64, where its second pass adds two values in 16 bits.

An 8-bit image never comes near: its coefficients have a norm of at most 8 x 128 = 1,024 (the samples are -128 to 127
after the level shift, and the transform keeps the norm), and quantisation moves each coefficient by at most half its
quantisation value, so the norm by at most half the norm of the table: at most 1,020, for a table of 255 everywhere.

