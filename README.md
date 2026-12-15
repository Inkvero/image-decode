# @inkvero/image-decode

A Node library that decodes untrusted baseline JPEG images to 8-bit luma (one byte per pixel) under fixed limits,
and refuses every other form by name.

It is made for reading what is printed on a scanned page, such as a QR code or a barcode, from images that anyone
may upload: it reads one strict, common form of JPEG, checks every value before using it, and fails closed.

```ts
import { decodeJpegLuma, ImageDecodeError } from '@inkvero/image-decode';

async function lumaOfScan(bytes: Uint8Array, signal: AbortSignal) {
  try {
    // width * height bytes of luma, row by row from the top left: ready for a code reader.
    return await decodeJpegLuma(bytes, { limits: { timeoutMs: 5_000 }, signal });
  } catch (error) {
    // Not a JPEG, a form this version does not read, damaged, over a limit, too slow: no image.
    if (error instanceof ImageDecodeError) return null;
    throw error;
  }
}
```

Node 22 or later. ES modules only. No runtime dependencies.

```sh
npm install @inkvero/image-decode
```

## What you get: luma only

`decodeJpegLuma(bytes, options?)` resolves to `{ width, height, data }`, where `data` holds `width * height` bytes,
row by row from the top left: the one component of a grey image, or the Y (luma) of a YCbCr image.

Luma is what a code reader needs: printed black on white is carried by luma, and chroma adds nothing to it. So only
the luma blocks are dequantised and inverse-transformed; the chroma blocks are Huffman-decoded to keep the place in
the data and then dropped: no chroma transform, no upsampling, no colour conversion. That also keeps the memory to
the output itself, one byte per pixel (40 MB for 40 million pixels), besides a copy of the input.

**Exact.** For every file in the accepted form the luma is the one libjpeg-turbo's `djpeg -grayscale` gives in its
default build, pixel for pixel. The inverse DCT is a TypeScript translation of the accurate-integer method of the
Independent JPEG Group's software (`jidctint.c`, which libjpeg-turbo carries and uses by default), rounded and
clamped the same way: that is why the samples are the same (see [NOTICE](NOTICE)). "Default build"
means with its SIMD code, which is what it runs unless told otherwise: the accurate-integer inverse DCT in NEON
(arm64) or SSE2 and AVX2 (x86-64). With SIMD switched off (`JSIMD_FORCENONE=1`), libjpeg-turbo's C code wraps
samples around where an extreme block takes them past about 512 before clamping, while its SIMD code and this
library clamp them; such blocks are far from anything an encoder writes from an image, but they are within the
accepted form, so this library matches the SIMD builds. The equality is tested with these SIMD builds: arm64 NEON
(libjpeg-turbo 3.2.1, on the machine the library was written on), and in CI on x86-64 with the libjpeg-turbo that
Ubuntu ships, once with the SIMD code it picks itself (AVX2 on runners that have it) and once with SSE2 forced
(`JSIMD_FORCESSE2=1`); the CI log prints the version and the setting of each run, and any difference fails the
build. The C code without SIMD is not part of the claim.

The tests require equality, not a tolerance: 2,000 files written by `cjpeg` (grey and colour; sampling 1x1, 2x1,
1x2 and 2x2; quality 5 to 100 with baseline tables; restart intervals in rows and in MCUs; standard and optimised
Huffman tables; sizes from 1 x 1 to 20,000 x 3, 5 x 1,200 and 640 x 480, most not multiples of 8 or 16); 20,000
mutated files (bytes changed, inserted and deleted, segments cut, swapped and changed inside, length fields, Huffman
tables, restart markers, bytes after `EOI`); 3,000 files of extreme blocks written directly, around the energy bound
below; and blocks just inside the bound for every pair of columns and of rows. Each is compared with what `djpeg`
decodes: a file is either refused here, or decodes to the same luma while `djpeg` decodes it without a warning.

## What version 1 accepts

Baseline JPEG only, read in one forward pass from `SOI` to `EOI`:

- `SOI`, then any of: `APPn` and `COM` segments (skipped by their length), `DQT` (8-bit tables, numbers 0 to 3),
  `DHT` (DC and AC tables, numbers 0 to 3), `DRI`, one `SOF0`; then one `SOS`, its scan data and `EOI`. Fill bytes
  (`FF`) before a marker are allowed; a table defined again replaces the earlier one.
- 8-bit samples; 1 component (grey), or 3 components read as YCbCr: a JFIF segment, or component ids 1, 2 and 3,
  and no Adobe segment.
- A JFIF segment, when there is one, of major version 1 (libjpeg-turbo warns about any other).
- Sampling factors 1 or 2, at most 10 blocks in one MCU, with luma (the first component) sampled at least as densely
  as the others in each direction (4:4:4, 4:2:2, 4:4:0, 4:2:0 and the like), so luma is never upsampled.
- Exactly one scan, holding every component in frame order.
- Restart markers, when a restart interval is set, in order (`RST0` to `RST7` and around again), exactly as many as
  the interval needs, none of them empty.
- Scan data that holds exactly the blocks of each restart interval and of the image: every Huffman code in its
  table, no run past the 64 coefficients of a block, no interval that ends early, and no whole byte left over before
  the next marker (the padding bits of the last byte are ignored, whatever their value).
- Luma blocks whose dequantised coefficients have an energy (the sum of their squares) of at most 2,047 squared.
  This is the largest bound under which every value that libjpeg-turbo's SIMD inverse DCT keeps in 16 bits provably
  stays in range, so its samples and these agree ([docs/api.md](docs/api.md#the-energy-bound) has the derivation).
  Real images stay far below it: the coefficients of a block of 8-bit samples have a norm (the square root of the
  energy) of at most 8 x 128 = 1,024, and quantisation moves that by at most half the norm of the quantisation
  table (at most 1,020, for a table of 255 everywhere); scanned pages and harsh test patterns (one-pixel
  checkerboards and stripes, noise, at quality 1 to 100) measure up to about 1,140.
- **Bytes after `EOI`:** at most 16, of any value, which are ignored (some scanners pad the image to a multiple of
  4 bytes). Up to 15 further complete JPEG images may follow the first, back to back, as phone cameras store an HDR
  gain map after the photo. Each is checked by its markers up to its own `EOI` and is never decoded, and at most 16
  bytes may follow the last. Anything else is refused as `trailing-data`, so an appended payload that is not a whole
  JPEG is never passed over.

## What it refuses

Everything else is an `ImageDecodeError` with a `code`, never a partial image. `details` never holds bytes from the
file: only the fixed words below and numbers (`offset`, `limit`, `value`).

| Code | `details.reason` | When |
| --- | --- | --- |
| `NOT_JPEG` | | The input does not start with `FF D8`. |
| `UNSUPPORTED` | `progressive` | Progressive coding (`SOF2`). |
| | `arithmetic` | Arithmetic coding (`SOF9` to `SOF11`, `DAC`). |
| | `precision` | 12-bit samples, or a 16-bit quantisation table. |
| | `lossless` | Lossless coding (`SOF3`). |
| | `extended` | Extended sequential coding with 8-bit samples (`SOF1`). |
| | `hierarchical` | Hierarchical coding (`SOF5` to `SOF7`, `SOF13` to `SOF15`, `DHP`, `EXP`). |
| | `components` | Not 1 or 3 components (CMYK has 4). |
| | `sampling` | A sampling factor other than 1 or 2, more than 10 blocks in one MCU, or chroma sampled more densely than luma. |
| | `jfif-version` | A JFIF segment of a major version other than 1. |
| | `color-transform` | Three components not known to be YCbCr: an Adobe segment, ids `R`, `G`, `B`, or neither JFIF nor ids 1, 2, 3. |
| | `scans` | More than one scan, or a scan that leaves out a component. |
| | `marker` | `DNL`, `TEM`, `JPG`, `JPGn` or a reserved marker. |
| `DAMAGED` | `truncated` | The data ends before the file does (also: no `EOI`). |
| | `expected-marker` | A byte other than `FF` where a marker must start. |
| | `unexpected-marker` | A second `SOI`, `RSTn` outside the scan data, `FF 00` between segments. |
| | `segment-length` | A segment length that does not fit what the segment holds. |
| | `table-id` | A table number above 3, or a table class above 1. |
| | `quantization-table` | A quantisation value of 0, or a table precision above 1. |
| | `huffman-table` | A Huffman table without codes, with more than 256, more than its code lengths allow (the all-ones code included), or a symbol a baseline file cannot hold. |
| | `frame-header` | A width or height of 0, no components, or a component id used twice. |
| | `second-frame` | A second `SOF0`. |
| | `scan-before-frame` | `SOS` before `SOF0`. |
| | `scan-components` | Scan components that are not the frame's, in the frame's order. |
| | `scan-parameters` | A spectral selection or successive approximation a baseline scan cannot have. |
| | `missing-table` | A table a component needs, not defined before the scan. |
| | `restart-order` | Restart markers out of order. |
| | `restart-count` | More or fewer restart markers than the interval needs. |
| | `entropy-data` | Empty scan data or restart interval, or fill bytes before a stuffed zero. |
| | `marker-after-scan` | A marker other than `EOI` after the scan data. |
| | `no-scan` | `EOI` before any scan. |
| | `huffman-code` | A code that is not in its Huffman table. |
| | `scan-underrun` | Scan data that ends before the last block of its interval or of the image. |
| | `scan-overrun` | Whole bytes of scan data left after the last block of an interval or of the image. |
| | `coefficient-overrun` | A run of zeros or a coefficient past the 64 of a block. |
| | `coefficient-range` | A luma block past the energy bound above. |
| | `trailing-data` | More than 16 bytes after `EOI` that are not further whole JPEG images, or more than 15 further images. |
| `LIMIT_EXCEEDED` | | `details.limit` names the limit (`maxBytes`, `maxPixels`, `maxSide`, `maxSegments`, `maxHeaderBytes`) and `details.value` its value. |
| `TIMEOUT` | | The time limit passed (`details.limit` `timeoutMs`). |
| `ABORTED` | | The abort signal fired. |
| `INVALID_ARGUMENT` | | An argument is not valid (not a `Uint8Array`, an unknown option, a limit out of range); `details.path` names it. |
| `INTERNAL` | | A defect in this library, not a problem with the input: please report it. |

Every refusal is tested with a file made for it. [docs/api.md](docs/api.md) has the API, and for each refusal of
the scan data the warning libjpeg-turbo gives on the same file.

## Limits

| Limit | Default | Hard maximum |
| --- | --- | --- |
| `maxBytes` | 20,000,000 | 20,000,000 |
| `maxPixels` | 40,000,000 | 40,000,000 |
| `maxSide` | 20,000 | 20,000 |
| `timeoutMs` | 10,000 | 60,000 |

A limit can be lowered, never raised above its hard maximum (`INVALID_ARGUMENT`); `defaultLimits` holds the
defaults. Fixed caps, not options: at most 256 marker segments and 1,000,000 bytes from `SOI` to the end of the scan
header (fill bytes included), at most 256 symbols in a Huffman table, table numbers 0 to 3, at most 16 bytes after
`EOI`, or after the last of up to 15 further JPEG images. The width and height are checked against `maxSide` and
`maxPixels` from the frame header, before anything is allocated for the image.

The limits apply to one call. Calls running at the same time share the process: each holds its own output and
copy of the input, and each takes a slice of about 8 ms between two turns of the event loop, so eight calls at once
can keep the event loop waiting about eight times as long (about 100 ms measured). A caller that decodes several
images at once bounds the number itself, or runs the decodes in a child process with its own memory limit.

## Security stance

The input is treated as hostile, and the library fails closed:

- every limit is fixed before any work starts; the signal must be an `AbortSignal` itself (no proxy, no look-alike); every length is checked against the bytes that remain and the caps
  before it is used; nothing is allocated from a value in the file before that value is checked;
- one forward pass, no recursion; the decoder reads only the scan data the parser delimited;
- the time limit and the abort signal are checked at least once per 64 kB of segments and scan data and at every
  row of MCUs, and the work gives the event loop a turn every few milliseconds;
- anything outside the accepted form or a limit is an error with a fixed reason, never a partial image;
- no runtime dependencies; nothing is executed, fetched or written.

Measured worst cases are in [SECURITY.md](SECURITY.md), which also says how to report a problem.

## What it does not do

- It decodes baseline JPEG only, and only its luma: no colour output, no other JPEG process, no other format.
- It does not read colour profiles, EXIF orientation or thumbnails; the image is returned as stored.
- It does not repair: damaged data is refused, not concealed, even where other decoders show an image.
- It does not isolate itself: the output takes `width * height` bytes and the call runs on the thread that makes
  it. For hard isolation, run untrusted decodes in a child process with its own memory limit.

## Contributing and security

Run `npm run typecheck`, `npm run lint`, `npm test` and `npm run build`. The comparison tests need libjpeg-turbo's
`cjpeg` and `djpeg` (`apt-get install libjpeg-turbo-progs`, `brew install jpeg-turbo`); without them those tests are
skipped locally and fail in CI. A local run takes a fixed subset of the comparison budget; `FULL_BUDGET=1 npm test`
runs all of it, as CI does. Security problems are reported privately: see [SECURITY.md](SECURITY.md).

## Licence

`Apache-2.0 AND IJG` (as an SPDX expression): the package is licensed under the Apache License 2.0
([LICENSE](LICENSE)), except for the inverse DCT in `src/idct.ts`, which derives from the Independent JPEG Group's
software and is covered by its licence ([README.ijg](README.ijg)). This software is based in part on the work of
the Independent JPEG Group. [NOTICE](NOTICE) says which code that is and what was changed. The built
`dist/index.mjs` starts with a banner that says the same.
