# @inkvero/image-decode

A Node library that will decode untrusted baseline JPEG images to 8-bit luma (one byte per pixel) under fixed
limits, and refuse every other form by name.

**Status: under construction. Nothing is implemented yet; the package is not published.**

## What version 1 will accept and refuse

Version 1 accepts baseline JPEG only (`SOF0`, Huffman coding, 8-bit samples, one scan), with one component (grey) or
three components coded as YCbCr. Everything else is refused with a named reason: progressive, arithmetic-coded,
12-bit, lossless and hierarchical JPEG, CMYK and Adobe-transform files, and files with more than one scan.

## Security stance

The input is treated as hostile. Every limit is fixed before any work starts and checked before anything is
allocated from a value in the file; anything outside the accepted form, or beyond a limit, ends in an error, never
in a partial image.

## Licence

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
