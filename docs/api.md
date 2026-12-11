# API

```ts
import { decodeJpegLuma, defaultLimits, ImageDecodeError } from '@inkvero/image-decode';
```

The package exports three values (`decodeJpegLuma`, `defaultLimits`, `ImageDecodeError`) and these types:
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
signal that is not an `AbortSignal` is `INVALID_ARGUMENT`, with `details.path` naming it (for example
`options.limits.maxPixels`). An already aborted signal rejects with `ABORTED` at once.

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
256 symbols in a Huffman table, table numbers 0 to 3, at most 16 bytes after `EOI`, and the energy bound of luma
blocks (2,896 squared).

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

type LimitName = 'maxBytes' | 'maxPixels' | 'maxSide' | 'timeoutMs' | 'maxSegments' | 'maxHeaderBytes';
```

Details hold numbers and fixed words only, never bytes or text from the file. Messages are fixed text with numbers.

| Code | Meaning |
| --- | --- |
| `NOT_JPEG` | The input does not start with the start-of-image marker `FF D8`. |
| `UNSUPPORTED` | A JPEG form this version does not decode; `details.reason` is an `UnsupportedReason`. |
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
| `jfif-version` | "Warning: unknown JFIF revision number" |
| `color-transform` (an Adobe segment) | "Unknown Adobe color transform code" for transforms other than 0 to 2; no warning otherwise |
| `entropy-data` (fill bytes before a stuffed zero) | no warning: it reads them as a stuffed `FF` |

The mutation test checks the first sentence on 20,000 mutated files for every change.
