# @inkvero/image-decode

## 0.3.0

### Minor Changes

- f8d27a9: New `decodePngLuma()` decodes an 8-bit, non-interlaced PNG file (grey, RGB, palette, grey with alpha or RGBA) to its luma, one byte per pixel, under the same limits, options and errors as `decodeJpegLuma()`. Alpha is composited over white, gamma and colour-profile chunks are ignored, and there is no format sniffing: a JPEG given to `decodePngLuma()` is refused as the new error code `NOT_PNG`. New `UNSUPPORTED` reasons: `bit-depth`, `interlace`, `critical-chunk`. New `DAMAGED` reasons: `chunk-length`, `chunk-type`, `crc`, `chunk-order`, `image-header`, `palette`, `transparency`, `no-image-data`, `zlib-header`, `image-data`, `image-underrun`, `image-overrun`, `image-data-after-end`, `filter-type`, `palette-index` (`truncated` and `trailing-data` are shared with JPEG). A zlib window smaller than 32 kB is accepted only when the whole inflated image fits in it, so whether a file is accepted never depends on how its data falls into inflate calls. `maxChunks` joins the limit names. `decodeJpegLuma()` is unchanged.

## 0.2.0

### Minor Changes

- 6d271cf: `decodeJpegLuma()` now accepts a file in which further complete JPEG images follow the first, as phone cameras store an HDR gain map after the photo (for example a photo of a form, or of a ticket with a QR code). It returns the first image's luma, exactly as for the first image alone. The further images are checked by their markers and never decoded. Other bytes after the first image are refused as before.

## 0.1.0

### Minor Changes

- c8789e2: First release: `decodeJpegLuma()` decodes a baseline JPEG file (one scan, Huffman coding, 8-bit samples, grey or YCbCr, sampling factors 1 or 2) to its luma, one byte per pixel, pixel for pixel as libjpeg-turbo's default decoder gives it, under limits (bytes, pixels, side, time, abort signal), and refuses every other form and every damage by a named reason. Every failure is an `ImageDecodeError` with a code.
