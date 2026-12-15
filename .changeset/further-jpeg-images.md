---
"@inkvero/image-decode": minor
---

`decodeJpegLuma()` now accepts a file in which further complete JPEG images follow the first, as phone cameras store an HDR gain map after the photo (for example a photo of a form, or of a ticket with a QR code). It returns the first image's luma, exactly as for the first image alone. The further images are checked by their markers and never decoded. Other bytes after the first image are refused as before.
