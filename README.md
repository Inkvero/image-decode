# @inkvero/image-decode

A Node library that decodes untrusted baseline JPEG images to 8-bit luma (one byte per pixel) under fixed limits,
and refuses every other form by name.

**Status: under construction; the package is not published yet.**

```ts
import { decodeJpegLuma, ImageDecodeError } from '@inkvero/image-decode';

try {
  const { width, height, data } = await decodeJpegLuma(bytes, { limits: { timeoutMs: 5_000 }, signal });
  // data: width * height bytes of luma, row by row from the top left
} catch (error) {
  if (error instanceof ImageDecodeError) refuse(error.code, error.details.reason);
  else throw error;
}
```

Node 22 or later. ES modules only. No runtime dependencies.

## What you get: luma only

`decodeJpegLuma` returns `{ width, height, data }`, where `data` holds `width * height` bytes, row by row from the
top left: the one component of a grey image, or the Y (luma) of a YCbCr image. It is made for reading what is
printed on a scanned page, such as a barcode or a QR code, where luma is what matters. Only the luma blocks are
dequantised and inverse-transformed; the chroma blocks are Huffman-decoded to keep the place in the data and then
dropped: no chroma transform, no upsampling, no colour conversion. Colour profiles and EXIF orientation are not
read. The output is the only allocation in proportion to the image (a 40 million pixel image takes 40 MB), besides
a copy of the input.

The inverse DCT is the integer method JPEG decoders commonly use by default (the Loeffler-Ligtenberg-Moschytz
factorisation with 13-bit constants), and the samples are rounded and clamped as they round and clamp them. The
tests compare the luma of files written by libjpeg-turbo's `cjpeg` (grey and colour, sampling 1x1, 2x1, 1x2 and 2x2,
quality 5 to 100 with baseline tables, restart intervals in rows and in MCUs, standard and optimised Huffman tables,
sizes from 1 x 1 to 20,000 x 3 and 640 x 480) with what its `djpeg -grayscale` decodes: they must agree on every
pixel.

## What version 1 accepts

Baseline JPEG only, as one forward pass from `SOI` to `EOI`:

- `SOI`, then any of: `APPn` and `COM` segments (skipped by their length), `DQT` (8-bit tables, numbers 0 to 3),
  `DHT` (classes DC and AC, numbers 0 to 3), `DRI`, one `SOF0`; then one `SOS`, the scan data with its restart
  markers, and `EOI`. Fill bytes (`FF`) before a marker are allowed.
- 8-bit samples; 1 component (grey), or 3 components read as YCbCr: a JFIF segment, or component ids 1, 2 and 3,
  and no Adobe segment.
- Sampling factors 1 or 2, at most 10 blocks in one MCU, with luma (the first component) sampled at least as
  densely as the others in each direction: 4:4:4, 4:2:2, 4:4:0, 4:2:0 and the like, so luma is never upsampled.
- A JFIF segment, when there is one, of major version 1 or 2.
- Exactly one scan, holding every component in frame order.
- Restart markers, when a restart interval is set, in order (`RST0` to `RST7` and around again), exactly as many as
  the interval needs, none of them empty.
- Scan data that holds exactly the blocks of its restart interval or of the image: every Huffman code in its table,
  no run past the 64 coefficients of a block, no interval that ends early, and no whole byte left over before the
  next marker (the padding bits of the last byte are ignored, whatever their value).
- Luma blocks whose dequantised coefficients have at most 2,896 squared of energy (the sum of their squares). A
  block of 8-bit samples has at most 1,024 squared, and quantisation adds at most 4 x 255 to the square root, so a
  block an encoder writes stays below about 2,050 squared; the bound keeps every step of the inverse DCT exact.
- At most 16 bytes of any value after `EOI`, which are ignored (some scanners pad the image to a multiple of 4
  bytes); more is refused as `trailing-data`, so a second image or an appended payload is never passed over.

## What it refuses

Every other form is an `ImageDecodeError`, never a partial image:

| Code | When |
| --- | --- |
| `NOT_JPEG` | The input does not start with `FF D8`. |
| `UNSUPPORTED` | A form version 1 does not decode. `details.reason`: `progressive`, `arithmetic`, `precision` (12-bit samples, 16-bit quantisation tables), `lossless`, `extended` (`SOF1` with 8-bit samples), `hierarchical`, `components` (not 1 or 3, CMYK included), `sampling` (also: chroma sampled more densely than luma), `jfif-version`, `color-transform` (an Adobe segment, `R`, `G`, `B` ids, or no sign of YCbCr), `scans` (more than one scan, or one that leaves out a component), `marker` (`DNL`, `TEM`, `JPG`, `JPGn`, reserved markers). |
| `DAMAGED` | The file breaks the format or the accepted form. `details.reason` names what and `details.offset` where: in the segments, for example `truncated`, `segment-length`, `huffman-table`, `restart-order`, `restart-count`, `trailing-data`; in the scan data, `huffman-code` (a code not in its table), `scan-underrun` (data ends before the last block of its interval or of the image), `scan-overrun` (whole bytes left after it), `coefficient-overrun` (past the 64 coefficients of a block), `coefficient-range` (a luma block past the energy bound). |
| `LIMIT_EXCEEDED` | A limit was reached; `details.limit` names it and `details.value` is the limit in force. |
| `TIMEOUT` | The time limit passed. |
| `ABORTED` | The abort signal fired. |
| `INVALID_ARGUMENT` | An argument is not valid (an unknown option, a limit out of range); `details.path` names it. |
| `INTERNAL` | A defect in this library, not a problem with the input: please report it. |

Details never hold bytes from the file: only fixed words and numbers.

## Limits

| Limit | Default | Hard maximum |
| --- | --- | --- |
| `maxBytes` | 20,000,000 | 20,000,000 |
| `maxPixels` | 40,000,000 | 40,000,000 |
| `maxSide` | 20,000 | 20,000 |
| `timeoutMs` | 10,000 | 60,000 |

A limit can be lowered, never raised above its hard maximum (`INVALID_ARGUMENT`). Fixed caps, not options: at most
256 marker segments and 1,000,000 bytes from `SOI` to the end of the scan header (fill bytes included), at most 256
symbols per Huffman table, table numbers 0 to 3. The width and height are checked against `maxSide` and
`maxPixels` from the frame header, before anything is allocated for the image.

## Security stance

The input is treated as hostile. Every limit is fixed before any work starts; every length is checked against the
bytes that remain and the caps before it is used; nothing is allocated from a value in the file before that value
is checked. Every loop over the input checks the time limit and the abort signal at least once per 64 kB of the
segments and scan data, and the decoder at every row of MCUs; the work gives the event loop a turn every few
milliseconds. The decoder reads only the scan data the parser delimited. Anything outside the accepted form, or beyond a limit,
ends in an error. See [SECURITY.md](SECURITY.md) for how to report a problem.

## Licence

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
