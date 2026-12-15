---
'@inkvero/image-decode': minor
---

New `decodePngLuma()` decodes an 8-bit, non-interlaced PNG file (grey, RGB, palette, grey with alpha or RGBA) to its luma, one byte per pixel, under the same limits, options and errors as `decodeJpegLuma()`. Alpha is composited over white, gamma and colour-profile chunks are ignored, and there is no format sniffing: a JPEG given to `decodePngLuma()` is refused as the new error code `NOT_PNG`. New `UNSUPPORTED` reasons: `bit-depth`, `interlace`, `critical-chunk`. New `DAMAGED` reasons: `chunk-length`, `chunk-type`, `crc`, `chunk-order`, `image-header`, `palette`, `transparency`, `no-image-data`, `zlib-header`, `image-data`, `image-underrun`, `image-overrun`, `image-data-after-end`, `filter-type`, `palette-index` (`truncated` and `trailing-data` are shared with JPEG). `maxChunks` joins the limit names. `decodeJpegLuma()` is unchanged.
