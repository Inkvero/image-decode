# Security policy

## Reporting a vulnerability

**Please do not report security problems in public issues, discussions or pull requests.**

Report them privately through GitHub: go to the repository's [Security tab](https://github.com/Inkvero/image-decode/security) and choose **Report a vulnerability** ([direct link](https://github.com/Inkvero/image-decode/security/advisories/new)). This opens a private security advisory that only the maintainers can see.

Please include:

- the package version, or the commit;
- the Node.js version and operating system;
- what an attacker can achieve, and the steps to reproduce it;
- if possible, a minimal image that demonstrates the problem (made by you, or one you are allowed to share), or code that makes one.

An image that makes the library run past its limits, allocate more than they allow, or return pixels for a file outside the accepted form is a security problem: please report it this way.

We will acknowledge the report within a few working days, keep you informed while we investigate, and credit you in the advisory once a fix is released, unless you prefer not to be named.

## Threat model

The library is meant to run on a server, on images uploaded by anyone. It assumes that every byte of the input is
chosen by an attacker who knows how it works.

**The principle: one strict form, checked before use, and fail closed.** It reads baseline JPEG only, in one forward
pass without recursion, and refuses everything else with a named reason ([README](README.md#what-it-refuses)). Every
length is checked against the bytes that remain and the caps before it is used; nothing is allocated from a value
in the file before that value is checked; the width and height are checked against `maxSide` and `maxPixels` before
the output is allocated. The decoder reads only the scan data the parser delimited.

**PNG.** `decodePngLuma` follows the same principle: one strict form (8-bit, not interlaced), every chunk's length
and CRC checked before its contents are used, the number of chunks and the bytes after `IEND` capped, the size of
the image fixed from the header before anything is allocated, and every refusal named
([README](README.md#png-decodepngluma)).

**What it protects against.**

- *Running out of time.* The time limit (`timeoutMs`, 10 s by default) and the abort signal are checked at least
  once per 64 kB of segments and scan data and at every row of MCUs; the work gives the event loop a turn every
  few milliseconds. The tests end a decode with `TIMEOUT` within the limit plus 100 ms and with `ABORTED` within
  50 ms of the signal, and see no gap of more than 50 ms in the event loop.
- *Running out of memory.* The only allocation in proportion to the image is the output, one byte per pixel (at
  most 40 MB under the default limits), besides one copy of the input (at most 20 MB) and tables of fixed size.
  Chroma is never reconstructed, upsampled or converted.
- *Work out of proportion to the input.* The parser's work is linear in the size of the input and the decoder's in
  the number of blocks (counted by the tests); fill bytes, segments and their bytes are capped.
- *Silent wrong pixels.* Damaged scan data is refused, never concealed: every case for which libjpeg-turbo's
  `djpeg` gives a warning is a refusal here, and the luma that is returned equals `djpeg -grayscale` pixel for
  pixel (libjpeg-turbo's default build, with its SIMD inverse DCT). Luma blocks past an energy bound at which the
  16-bit steps of that SIMD code could overflow are refused (`coefficient-range`): the bound is derived in
  [docs/api.md](docs/api.md#the-energy-bound), and real images stay far below it.
- *Compression bombs (PNG).* The image data is inflated in pieces of 16,384 bytes, and the size the header
  declares is the size that is allowed: the count of inflated bytes is checked before any byte of a piece is used,
  so `decodePngLuma` stops inflating at most 16 KB past the declared size and refuses the file as `DAMAGED`
  `image-overrun`. It is refused by size, not by time. A 512 MiB bomb in a stream of 521,832 bytes, under a header
  of 1,000 x 1,000 grey pixels, was refused in 2 to 5 ms, after taking the expected size plus 14,808 bytes from
  zlib. Under the largest header the limits allow (2,000 x 20,000 RGBA) it was refused in 116 to 190 ms, which
  includes decoding the rows that header declares. The inflated data of an accepted file is at most 160,020,000
  bytes (4 bytes for each of 40,000,000 pixels, and a filter byte for each of 20,000 rows).
- *Leaks of file content.* Errors carry codes, fixed words and numbers only.

Nothing in a file is executed, no file or network access happens, and nothing is written. There are no runtime
dependencies.

**What the tests compare against.** 2,000 files written by libjpeg-turbo's `cjpeg` must decode to exactly the luma
its `djpeg -grayscale` gives. 20,000 seeded mutations of valid files (byte changes, inserts and deletes, cut and
swapped segments, length fields, Huffman tables, restart markers, bytes after `EOI`) are decoded here and by
`djpeg`: each must be a typed refusal, or luma equal to `djpeg`'s on a file `djpeg` decodes without a warning. The
parser and the decoder run behind proxies that fail the test on any read outside the input or the scan data.

**Known limits.**

- *PNG: memory while the call runs.* What a `decodePngLuma` call **keeps** is the copy of the input (at most
  20 MB), the result (one byte per pixel, at most 40 MB) and two rows of the image, besides zlib's state of a few
  hundred kilobytes. Separately, while the call runs, the output pieces of the inflate add to the peak until they
  are collected: each is a new buffer, freed only when the garbage collector runs, so the peak is higher than what
  the call keeps. Measured: input + result + 4 MB of array buffers (11 MB of resident memory) for a 9 MP RGBA
  page, and input + result + 10 MB (13 MB) for a 34.8 MP RGBA page. The bound that the tests check is input +
  result + 64 MiB.
- *Calls at the same time share the process.* The limits apply to one call; a caller that decodes several images at
  once bounds the number itself (eight at once kept the event loop waiting about 100 ms in a measurement).

- *It is not an isolation boundary.* The call runs on the thread that makes it, and its memory is that of the
  process. For hard isolation, run untrusted decodes in a child process with its own memory limit.
- *Data behind the image.* Up to 15 further complete JPEG images after the first are accepted and never decoded.
  They can carry any bytes inside their segments and scan data, and a viewer that shows another image of the file
  shows something this library did not read.
- *Baseline JPEG, 8-bit PNG and luma only.* Other JPEG processes, other PNG forms (1-, 2-, 4- and 16-bit,
  interlaced) and other formats are refused, not decoded; gamma and colour profiles, EXIF orientation and
  thumbnails are not read, and PNG alpha is composited over white.

## Limits for PNG

The same limits as for JPEG apply to each call: 20 MB of input (`maxBytes`), 40 million pixels (`maxPixels`),
20,000 pixels a side (`maxSide`) and 10 s (`timeoutMs`; 60 s at most). Fixed caps besides: at most 4,096 chunks
(`maxChunks`, `IHDR` and `IEND` included) and at most 16 bytes after `IEND`. The time limit and the abort signal
are checked for every 64 kB of chunk data (CRC), before each piece of image data given to zlib, for each piece it
returns, for every row, and every 10 ms while a call waits for zlib.

## Measured worst cases

40-million-pixel images (20,000 x 2,000, the default `maxPixels`) in each sampling, decoded under the default
limits in a fresh Node 26 process on an Apple-silicon computer, with other work running (load average 9 to 11; on an
idle machine the times are lower). "Sparse" files have 2-bit blocks (every block flat: the fewest bytes per
block); "dense" files have every luma block full of 63 coefficients (the most inverse-transform work), in about
10 MB. "Memory" is the growth of the resident memory during the call.

| Sampling | Sparse: input, time (processor) | Dense: input, time (processor) | Memory |
| --- | --- | --- | --- |
| grey | 0.31 MB, 340 ms | 10.0 MB, 1,161 ms | +41 MB |
| 4:2:0 | 0.39 MB, 389 ms | 10.1 MB, 1,221 ms | +41 MB |
| 4:2:2 | 0.47 MB, 397 ms | 10.2 MB, 1,247 ms | +41 MB |
| 4:4:0 | 0.47 MB, 421 ms | 10.2 MB, 1,239 ms | +41 MB |
| 4:4:4 | 0.63 MB, 405 ms | 10.3 MB, 1,247 ms | +42 MB |

Every file decoded to 40,000,000 bytes of luma. The luma blocks of a 40-million-pixel image are at most 625,000,
so the inverse-transform work is at most that of the dense rows; the rest of a 20 MB input can only add Huffman
decoding of chroma blocks, which is cheaper per byte.

PNG files at the default `maxPixels` (20,000 x 2,000) and at the size of an A4 page scanned at 600 dpi (4,960 x
7,016, 34.8 million pixels), decoded under the default limits in a fresh Node 26 process on an Apple-silicon computer
(load average 2 to 3), the median of 3 runs. Paeth on every row is the most filter work per pixel; "mixed" uses all
five filters. The memory the call keeps, and its measured peak, are under "PNG: memory while the call runs" above.

| Image | Input | Time (processor) |
| --- | --- | --- |
| 40 MP grey, Paeth | 0.4 MB | 105 ms |
| 40 MP RGBA, Paeth | 0.9 MB | 456 ms |
| 34.8 MP grey, Paeth | 0.8 MB | 109 ms |
| 34.8 MP RGB, Paeth | 1.9 MB | 319 ms |
| 34.8 MP RGBA, Paeth | 1.9 MB | 435 ms |
| 34.8 MP RGBA, mixed filters | 2.2 MB | 336 ms |

## Supported versions

Until 1.0, security fixes go into the latest published version only. After 1.0, the latest minor release of the current major version receives security fixes.

| Version | Supported |
| --- | --- |
| Latest release | Yes |
| Older releases | No |
