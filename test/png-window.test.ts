// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The zlib window and the end of the zlib stream. A header with CINFO 0 to 6 declares a window of 2^(CINFO + 8)
// bytes, and the file is accepted only when the whole inflated image, height x (1 + width x channels) bytes, fits in
// it; otherwise it is refused as `zlib-header` before anything is inflated. CINFO 7 has no size condition. A stream
// without its Adler-32 is refused as damaged image data, however it is split over IDAT chunks.

import { deflateSync } from 'node:zlib';
import { decodePngLuma, ImageDecodeError } from '../src/index.ts';
import { AFTER_IHDR, chunk, concat, filterImage, ihdr, iend, lcg, lumaOfRows, png, rowsOf, SIGNATURE, type Bytes } from './support/png.ts';

/** Rows of a grey image: rows 0 and 1 are pseudo-random, and every later row copies the row `back` rows above. */
function repeatingRows(width: number, height: number, back: number): Uint8Array[] {
  const next = lcg(width * 31 + height);
  const rows = rowsOf(width, height, 0, () => next(256));
  for (let y = back; y < height; y += 1) rows[y] = rows[y - back]!.slice();
  return rows;
}

/** The zlib stream of a grey image (filter None), at level 9. */
const zlibOf = (rows: Uint8Array[]): Uint8Array => deflateSync(filterImage(rows, 1, 0), { level: 9 });

/** The stream with CINFO set to `cinfo` and the FLG check bits computed again. */
function withCinfo(z: Uint8Array, cinfo: number): Uint8Array {
  const out = Uint8Array.from(z);
  out[0] = (cinfo << 4) | 8;
  const flg = out[1]! & 0xe0;
  out[1] = flg + (31 - (((out[0]! << 8) | flg) % 31)) % 31;
  return out;
}

const greyFile = (width: number, height: number, z: Bytes, idatSize?: number): Uint8Array => png({ w: width, h: height, type: 0, z, idatSize });

async function refusal(bytes: Uint8Array): Promise<ImageDecodeError> {
  const error = await decodePngLuma(bytes).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ImageDecodeError);
  return error as ImageDecodeError;
}

/** The first compressed byte of a file with one IDAT straight after IHDR: the offset of every `zlib-header` refusal. */
const FIRST_Z = AFTER_IHDR + 8;

async function expectZlibHeader(bytes: Uint8Array): Promise<void> {
  const error = await refusal(bytes);
  expect(error.code).toBe('DAMAGED');
  expect(error.details).toEqual({ reason: 'zlib-header', offset: FIRST_Z });
}

async function expectGrey(width: number, height: number, z: Bytes, rows: Uint8Array[], idatSize?: number): Promise<void> {
  const image = await decodePngLuma(greyFile(width, height, z, idatSize));
  expect([image.width, image.height]).toEqual([width, height]);
  expect(Buffer.from(image.data).equals(Buffer.from(lumaOfRows(rows, 0)))).toBe(true);
}

/** Rows of an RGB image (colour type 2) from the generator. */
const rgbRows = (width: number, height: number): Uint8Array[] => {
  const next = lcg(width * 17 + height);
  return rowsOf(width, height, 2, () => next(256));
};
const rgbZ = (rows: Uint8Array[]): Uint8Array => deflateSync(filterImage(rows, 3, 0), { level: 9 });

// A zlib header with CINFO 0 to 6 declares a window of 2^(CINFO + 8) bytes, and such a stream is accepted only when
// the whole inflated image, height x (1 + width x channels) bytes, fits in that window. Otherwise it is refused as
// `zlib-header` at the first compressed byte, before anything is inflated, however the data inside is laid out.
describe('a zlib window smaller than the image', () => {
  // Every row after the second repeats the row two above, so the back-references reach 1,202 bytes.
  for (const [width, height] of [
    [600, 20], // 12,020 bytes
    [600, 28], // 16,828 bytes
  ] as const) {
    for (const cinfo of [0, 1, 2]) {
      it(`${width} x ${height}, CINFO ${cinfo}, is refused as zlib-header`, async () => {
        await expectZlibHeader(greyFile(width, height, withCinfo(zlibOf(repeatingRows(width, height, 2)), cinfo)));
      });
    }
  }

  it('600 x 20, CINFO 0, in IDAT chunks of 1,000 bytes, is refused as zlib-header', async () => {
    await expectZlibHeader(greyFile(600, 20, withCinfo(zlibOf(repeatingRows(600, 20, 2)), 0), 1_000));
  });

  for (const [width, height] of [
    [600, 20],
    [600, 28],
    [600, 60], // 36,060 bytes, more than 32 KiB
  ] as const) {
    it(`the same ${width} x ${height} data with CINFO 7 (the 32 kB window, no size condition) is accepted, with the right luma`, async () => {
      const rows = repeatingRows(width, height, 2);
      await expectGrey(width, height, withCinfo(zlibOf(rows), 7), rows);
    });
  }

  it('600 x 20 (12,020 bytes) at CINFO 3, 4 and 5 is refused as zlib-header', async () => {
    const z = zlibOf(repeatingRows(600, 20, 2));
    for (const cinfo of [3, 4, 5]) await expectZlibHeader(greyFile(600, 20, withCinfo(z, cinfo)));
  });

  it('600 x 20 (12,020 bytes) at CINFO 6 (a window of 16,384 bytes) is accepted, with the right luma', async () => {
    const rows = repeatingRows(600, 20, 2);
    await expectGrey(600, 20, withCinfo(zlibOf(rows), 6), rows);
  });

  describe('the edge of the window of CINFO 0 (256 bytes)', () => {
    it('grey 15 x 16, exactly 256 bytes, is accepted, with the right luma', async () => {
      const rows = repeatingRows(15, 16, 2);
      await expectGrey(15, 16, withCinfo(zlibOf(rows), 0), rows);
    });

    it('grey 256 x 1, 257 bytes, is refused as zlib-header', async () => {
      await expectZlibHeader(greyFile(256, 1, withCinfo(zlibOf(repeatingRows(256, 1, 1)), 0)));
    });

    it('grey 20 x 40, 840 bytes with distances under 256, is refused as zlib-header', async () => {
      // Each row copies the row above, so the distances are 21 or a little more and fit the window; the image does not.
      const rows = repeatingRows(20, 40, 1);
      await expectZlibHeader(greyFile(20, 40, withCinfo(deflateSync(filterImage(rows, 1, 0), { level: 9, windowBits: 9 }), 0)));
    });
  });

  describe("zlib's own windowBits 9 (CINFO 1, a window of 512 bytes)", () => {
    it('grey 20 x 20, 420 bytes, is accepted, with the right luma', async () => {
      const rows = repeatingRows(20, 20, 1);
      const z = deflateSync(filterImage(rows, 1, 0), { level: 9, windowBits: 9 });
      expect(z[0]).toBe(0x18);
      await expectGrey(20, 20, z, rows);
    });

    it('grey 200 x 30, 6,030 bytes, is refused as zlib-header', async () => {
      // A writer that uses a small window for data larger than it is refused, though another reader may decode it.
      const z = deflateSync(filterImage(repeatingRows(200, 30, 1), 1, 0), { level: 9, windowBits: 9 });
      expect(z[0]).toBe(0x18);
      await expectZlibHeader(greyFile(200, 30, z));
    });
  });

  describe('the edge of the window of CINFO 6 (16,384 bytes), deflated with windowBits 14', () => {
    it('grey 127 x 128, exactly 16,384 bytes, is accepted, with the right luma', async () => {
      const rows = repeatingRows(127, 128, 2);
      const z = deflateSync(filterImage(rows, 1, 0), { level: 9, windowBits: 14 });
      expect(z[0]).toBe(0x68);
      await expectGrey(127, 128, z, rows);
    });

    it('grey 112 x 145, 16,385 bytes, is refused as zlib-header', async () => {
      const z = deflateSync(filterImage(repeatingRows(112, 145, 2), 1, 0), { level: 9, windowBits: 14 });
      expect(z[0]).toBe(0x68);
      await expectZlibHeader(greyFile(112, 145, z));
    });
  });

  describe('colour type 2 at CINFO 0, where the channels count in the size', () => {
    it('RGB 5 x 16, 16 x (1 + 15) = 256 bytes, is accepted, with the right luma', async () => {
      const rows = rgbRows(5, 16);
      const image = await decodePngLuma(png({ w: 5, h: 16, type: 2, z: withCinfo(rgbZ(rows), 0) }));
      expect(Buffer.from(image.data).equals(Buffer.from(lumaOfRows(rows, 2)))).toBe(true);
    });

    it('RGB 14 x 6, 6 x (1 + 42) = 258 bytes, is refused as zlib-header', async () => {
      await expectZlibHeader(png({ w: 14, h: 6, type: 2, z: withCinfo(rgbZ(rgbRows(14, 6)), 0) }));
    });

    it('the same 14 x 6 as grey, 90 bytes, is accepted', async () => {
      const rows = repeatingRows(14, 6, 2);
      await expectGrey(14, 6, withCinfo(zlibOf(rows), 0), rows);
    });
  });

  it('an interlaced IHDR with a CINFO 0 stream larger than its window is refused as interlace, which comes first', async () => {
    const bytes = png({ w: 600, h: 20, type: 0, z: withCinfo(zlibOf(repeatingRows(600, 20, 2)), 0), header: ihdr(600, 20, 0, { interlace: 1 }) });
    const error = await refusal(bytes);
    expect(error.code).toBe('UNSUPPORTED');
    expect(error.details).toEqual({ reason: 'interlace', offset: 28 });
  });

  it('CINFO 15 is refused as zlib-header', async () => {
    await expectZlibHeader(greyFile(15, 16, withCinfo(zlibOf(repeatingRows(15, 16, 2)), 15)));
  });

  it('an image larger than its CINFO 0 window is refused as zlib-header before the bytes after the header are read', async () => {
    // Not deflate data at all: were it inflated, the refusal would be image-data.
    const z = withCinfo(Uint8Array.from([0x78, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), 0);
    await expectZlibHeader(greyFile(600, 20, z));
  });
});

describe('a missing Adler-32, however the zlib stream is split over IDAT chunks', () => {
  const rows = rowsOf(4, 3, 0, (i, y) => (i * 37 + y * 11) & 255);
  const full = deflateSync(filterImage(rows, 1, 0));
  const cut = full.subarray(0, full.length - 4);
  const file = (parts: Uint8Array[], width = 4, height = 3): Uint8Array => concat(SIGNATURE, ihdr(width, height, 0), ...parts.map((p) => chunk('IDAT', p)), iend());
  const expectMissing = async (bytes: Uint8Array): Promise<void> => {
    const error = await refusal(bytes);
    expect(error.code).toBe('DAMAGED');
    expect(error.details).toEqual({ reason: 'image-data', offset: AFTER_IHDR });
  };

  it('in one IDAT', async () => {
    await expectMissing(file([cut]));
  });
  it('split over two IDAT chunks, after the zlib header', async () => {
    await expectMissing(file([cut.subarray(0, 2), cut.subarray(2)]));
  });
  it('split over two IDAT chunks, in the middle', async () => {
    const half = cut.length >> 1;
    await expectMissing(file([cut.subarray(0, half), cut.subarray(half)]));
  });
  it('split over two IDAT chunks, with the last byte in a chunk of its own', async () => {
    await expectMissing(file([cut.subarray(0, cut.length - 1), cut.subarray(cut.length - 1)]));
  });
  it('split over three IDAT chunks', async () => {
    const a = cut.length / 3;
    await expectMissing(file([cut.subarray(0, Math.floor(a)), cut.subarray(Math.floor(a), Math.floor(2 * a)), cut.subarray(Math.floor(2 * a))]));
  });
  it('split over three IDAT chunks with a zero-length chunk between them', async () => {
    const half = cut.length >> 1;
    await expectMissing(file([cut.subarray(0, half), new Uint8Array(0), cut.subarray(half)]));
  });
  it('a larger image (200 x 50), in one IDAT, over two and over three', async () => {
    const big = rowsOf(200, 50, 0, (i, y) => (i * 7 + y * 13) & 255);
    const z = deflateSync(filterImage(big, 1, 0));
    const c = z.subarray(0, z.length - 4);
    await expectMissing(file([c], 200, 50));
    await expectMissing(file([c.subarray(0, 100), c.subarray(100)], 200, 50));
    await expectMissing(file([c.subarray(0, 50), c.subarray(50, c.length - 10), c.subarray(c.length - 10)], 200, 50));
  });
  it('the same streams with their Adler-32 are accepted, split the same way', async () => {
    for (const parts of [[full], [full.subarray(0, 2), full.subarray(2)], [full.subarray(0, 5), full.subarray(5, 9), full.subarray(9)]]) {
      const image = await decodePngLuma(file(parts));
      expect(Buffer.from(image.data).equals(Buffer.from(lumaOfRows(rows, 0)))).toBe(true);
    }
  });
});
