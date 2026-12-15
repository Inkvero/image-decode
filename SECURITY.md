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
- *Leaks of file content.* Errors carry codes, fixed words and numbers only.

Nothing in a file is executed, no file or network access happens, and nothing is written. There are no runtime
dependencies.

**What the tests compare against.** 2,000 files written by libjpeg-turbo's `cjpeg` must decode to exactly the luma
its `djpeg -grayscale` gives. 20,000 seeded mutations of valid files (byte changes, inserts and deletes, cut and
swapped segments, length fields, Huffman tables, restart markers, bytes after `EOI`) are decoded here and by
`djpeg`: each must be a typed refusal, or luma equal to `djpeg`'s on a file `djpeg` decodes without a warning. The
parser and the decoder run behind proxies that fail the test on any read outside the input or the scan data.

**Known limits.**

- *Calls at the same time share the process.* The limits apply to one call; a caller that decodes several images at
  once bounds the number itself (eight at once kept the event loop waiting about 100 ms in a measurement).

- *It is not an isolation boundary.* The call runs on the thread that makes it, and its memory is that of the
  process. For hard isolation, run untrusted decodes in a child process with its own memory limit.
- *Data behind the image.* Up to 15 further complete JPEG images after the first are accepted and never decoded.
  They can carry any bytes inside their segments and scan data, and a viewer that shows another image of the file
  shows something this library did not read.
- *Baseline JPEG and luma only.* Other JPEG processes and formats are refused, not decoded; colour profiles, EXIF
  orientation and thumbnails are not read.

## Measured worst cases

40-million-pixel images (20,000 x 2,000, the default `maxPixels`) in each sampling, decoded under the default
limits in a fresh Node 26 process on an Apple-silicon laptop, with other work running (load average 9 to 11; on an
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

## Supported versions

Until 1.0, security fixes go into the latest published version only. After 1.0, the latest minor release of the current major version receives security fixes.

| Version | Supported |
| --- | --- |
| Latest release | Yes |
| Older releases | No |
