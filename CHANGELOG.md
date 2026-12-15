# @inkvero/image-decode

## 0.2.0

### Minor Changes

- 6d271cf: `decodeJpegLuma()` now accepts a file in which further complete JPEG images follow the first, as phone cameras store an HDR gain map after the photo (for example a photo of a form, or of a ticket with a QR code). It returns the first image's luma, exactly as for the first image alone. The further images are checked by their markers and never decoded. Other bytes after the first image are refused as before.

## 0.1.0

### Minor Changes

- c8789e2: First release: `decodeJpegLuma()` decodes a baseline JPEG file (one scan, Huffman coding, 8-bit samples, grey or YCbCr, sampling factors 1 or 2) to its luma, one byte per pixel, pixel for pixel as libjpeg-turbo's default decoder gives it, under limits (bytes, pixels, side, time, abort signal), and refuses every other form and every damage by a named reason. Every failure is an `ImageDecodeError` with a code.
