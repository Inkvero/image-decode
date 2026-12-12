# @inkvero/image-decode

## 0.1.0

### Minor Changes

- c8789e2: First release: `decodeJpegLuma()` decodes a baseline JPEG file (one scan, Huffman coding, 8-bit samples, grey or YCbCr, sampling factors 1 or 2) to its luma, one byte per pixel, pixel for pixel as libjpeg-turbo's default decoder gives it, under limits (bytes, pixels, side, time, abort signal), and refuses every other form and every damage by a named reason. Every failure is an `ImageDecodeError` with a code.
