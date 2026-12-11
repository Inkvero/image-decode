# @inkvero/image-decode

A Node library that will decode untrusted baseline JPEG images to 8-bit luma (one byte per pixel) under fixed
limits, and refuse every other form by name.

**Status: under construction; the package is not published. Decoding is not implemented yet.** What exists is the
public API, the limits, the error model and the marker parser: `decodeJpegLuma` reads and checks a file from its
start-of-image marker to its end-of-image marker, refuses everything outside the accepted form with a named reason,
and then rejects every file it would accept with `INTERNAL` (`details.reason` `not-implemented`). It returns no
pixels yet.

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

## What version 1 accepts

Baseline JPEG only, as one forward pass from `SOI` to `EOI`:

- `SOI`, then any of: `APPn` and `COM` segments (skipped by their length), `DQT` (8-bit tables, numbers 0 to 3),
  `DHT` (classes DC and AC, numbers 0 to 3), `DRI`, one `SOF0`; then one `SOS`, the scan data with its restart
  markers, and `EOI`. Fill bytes (`FF`) before a marker are allowed.
- 8-bit samples; 1 component (grey), or 3 components read as YCbCr: a JFIF segment, or component ids 1, 2 and 3,
  and no Adobe segment.
- Sampling factors 1 or 2, at most 10 blocks in one MCU (4:4:4, 4:2:2, 4:4:0, 4:2:0 and the like).
- Exactly one scan, holding every component in frame order.
- Restart markers, when a restart interval is set, in order (`RST0` to `RST7` and around again), exactly as many as
  the interval needs, none of them empty.
- At most 16 bytes of any value after `EOI`, which are ignored (some scanners pad the image to a multiple of 4
  bytes); more is refused as `trailing-data`, so a second image or an appended payload is never passed over.

## What it refuses

Every other form is an `ImageDecodeError`, never a partial image:

| Code | When |
| --- | --- |
| `NOT_JPEG` | The input does not start with `FF D8`. |
| `UNSUPPORTED` | A form version 1 does not decode. `details.reason`: `progressive`, `arithmetic`, `precision` (12-bit samples, 16-bit quantisation tables), `lossless`, `extended` (`SOF1` with 8-bit samples), `hierarchical`, `components` (not 1 or 3, CMYK included), `sampling`, `color-transform` (an Adobe segment, `R`, `G`, `B` ids, or no sign of YCbCr), `scans` (more than one scan, or one that leaves out a component), `marker` (`DNL`, `TEM`, `JPG`, `JPGn`, reserved markers). |
| `DAMAGED` | The file breaks the format or the accepted form. `details.reason` names what (for example `truncated`, `segment-length`, `huffman-table`, `restart-order`, `restart-count`, `trailing-data`) and `details.offset` where. |
| `LIMIT_EXCEEDED` | A limit was reached; `details.limit` names it and `details.value` is the limit in force. |
| `TIMEOUT` | The time limit passed. |
| `ABORTED` | The abort signal fired. |
| `INVALID_ARGUMENT` | An argument is not valid (an unknown option, a limit out of range); `details.path` names it. |
| `INTERNAL` | A defect in this library (and, until decoding is written, `not-implemented`). |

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
is checked. Every loop over the input checks the time limit and the abort signal at least once per 64 kB, and the
work gives the event loop a turn every few milliseconds. Anything outside the accepted form, or beyond a limit,
ends in an error. See [SECURITY.md](SECURITY.md) for how to report a problem.

## Licence

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
