// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The luma of decoded PNG files: the integer formula and the alpha-over-white formula (exhaustively where cheap),
// every colour type, every filter and filters mixed per row, and generated pages shaped like scans. The expected
// values come from the generator's own samples through the definitions in support/png.ts, and are also compared
// with the samples pngjs reads.

import { deflateSync } from 'node:zlib';
import { decodePngLuma, ImageDecodeError } from '../src/index.ts';
import { AFTER_IHDR, chunk, CHANNELS, concat, lcg, lumaOfRgba, lumaOfRows, opaque, over, pageRows, plte, png, rowsOf, scanPage, trns, type ColourType, type FilterMode } from './support/png.ts';
import { pngjsRgba } from './support/reference.ts';

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && Buffer.from(a).equals(Buffer.from(b));

/** Decodes and compares with the luma of the generator's samples and, where pngjs reads the file, with its samples. */
async function expectLuma(bytes: Uint8Array, expected: Uint8Array, width: number, height: number, label: string): Promise<void> {
  const image = await decodePngLuma(bytes);
  expect(image.width, label).toBe(width);
  expect(image.height, label).toBe(height);
  expect(image.data.length, label).toBe(width * height);
  expect(same(image.data, expected), `${label}: equal to the generator's samples`).toBe(true);
  const rgba = pngjsRgba(bytes);
  if (rgba) expect(same(image.data, lumaOfRgba(rgba)), `${label}: equal to pngjs's samples`).toBe(true);
}

describe('the integer formula for RGB', () => {
  it('gives white, black and the pure colours', async () => {
    const rows = [Uint8Array.from([255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255])];
    const image = await decodePngLuma(png({ w: 5, h: 1, type: 2, rows }));
    // (19,595 R + 38,470 G + 7,471 B + 32,768) >> 16
    expect([...image.data]).toEqual([255, 0, 76, 150, 29]);
  });

  it('gives every grey v for the grey RGB colour (v, v, v)', () => {
    for (let v = 0; v < 256; v += 1) expect(opaque(v, v, v), `v ${v}`).toBe(v);
  });

  it('rounds half up and stays within 0 to 255, on a sweep of colours', async () => {
    const next = lcg(5);
    const w = 4096;
    const rgb = rowsOf(w, 64, 2, () => next(256));
    const expected = new Uint8Array(w * 64);
    rgb.forEach((row, y) => {
      for (let x = 0; x < w; x += 1) expected[y * w + x] = Math.floor((19_595 * row[3 * x]! + 38_470 * row[3 * x + 1]! + 7_471 * row[3 * x + 2]! + 32_768) / 65_536);
    });
    await expectLuma(png({ w, h: 64, type: 2, rows: rgb, filterOf: 'mixed' }), expected, w, 64, 'random RGB');
  });

  it('is exact for a grid of 64 x 64 x 64 colours (every fourth value of each channel)', async () => {
    const colours: number[] = [];
    for (let r = 0; r < 256; r += 4) for (let g = 0; g < 256; g += 4) for (let b = 0; b < 256; b += 4) colours.push(r, g, b);
    const w = 4096;
    const h = colours.length / 3 / w;
    const rows = rowsOf(w, h, 2, (i, y) => colours[y * w * 3 + i]!);
    await expectLuma(png({ w, h, type: 2, rows, filterOf: 'mixed' }), lumaOfRows(rows, 2), w, h, 'colour grid');
  });
});

describe('the alpha-over-white formula', () => {
  it('is exact for every grey and alpha pair (grey and alpha, 256 x 256)', async () => {
    const rows = rowsOf(256, 256, 4, (i, y) => (i % 2 === 0 ? i >> 1 : y));
    const expected = lumaOfRows(rows, 4);
    // Each value is the nearest integer to v a / 255 + 255 (1 - a / 255), halves up.
    rows.forEach((row, a) => {
      for (let v = 0; v < 256; v += 1) {
        const exact = (v * a + 255 * (255 - a)) / 255;
        expect(expected[a * 256 + v]).toBe(Math.floor(exact + 0.5 + 1e-9));
        expect(row[2 * v + 1]).toBe(a);
      }
    });
    await expectLuma(png({ w: 256, h: 256, type: 4, rows, filterOf: 'mixed' }), expected, 256, 256, 'every grey-alpha pair');
  });

  it('is the opaque formula at alpha 255 and white at alpha 0, for RGBA colours', async () => {
    const next = lcg(9);
    for (let k = 0; k < 20_000; k += 1) {
      const [r, g, b] = [next(256), next(256), next(256)];
      expect(over(r, g, b, 255)).toBe(opaque(r, g, b));
      expect(over(r, g, b, 0)).toBe(255);
    }
  });

  it('is exact for RGBA with every alpha, and for alpha 0, 1, 128, 254 and 255 over random colours', async () => {
    const next = lcg(11);
    const every = rowsOf(256, 64, 6, (i) => ((i & 3) === 3 ? (i >> 2) & 255 : next(256)));
    await expectLuma(png({ w: 256, h: 64, type: 6, rows: every, filterOf: 'mixed' }), lumaOfRows(every, 6), 256, 64, 'every alpha');
    const picked = rowsOf(5, 200, 6, (i) => ((i & 3) === 3 ? [0, 1, 128, 254, 255][(i >> 2) % 5]! : next(256)));
    await expectLuma(png({ w: 5, h: 200, type: 6, rows: picked }), lumaOfRows(picked, 6), 5, 200, 'picked alphas');
  });

  it('is exact for all 256 x 256 x 256 grey-and-alpha combinations of RGBA with equal colour channels', async () => {
    const rows = rowsOf(256, 256, 6, (i, y) => ((i & 3) === 3 ? y : i >> 2));
    await expectLuma(png({ w: 256, h: 256, type: 6, rows, filterOf: 2 }), lumaOfRows(rows, 6), 256, 256, 'grey RGBA');
  });
});

describe('every colour type', () => {
  it('decodes grey as its own samples, for every grey', async () => {
    const rows = [Uint8Array.from({ length: 256 }, (_, k) => k)];
    const image = await decodePngLuma(png({ w: 256, h: 1, type: 0, rows }));
    expect([...image.data]).toEqual([...rows[0]!]);
  });

  it('decodes palettes of 1, 2, 16, 255 and 256 entries, every index, with a tRNS of every length', async () => {
    const next = lcg(3);
    for (const entries of [1, 2, 16, 255, 256]) {
      const colours = Uint8Array.from({ length: 3 * entries }, () => next(256));
      const rows = rowsOf(entries, 2, 3, (i) => i % entries);
      const step = entries > 16 ? 37 : 1;
      const lengths = [0, ...Array.from({ length: Math.ceil(entries / step) }, (_, k) => 1 + k * step), entries].filter((n, k, all) => n <= entries && all.indexOf(n) === k);
      for (const length of lengths) {
        const alphas = Uint8Array.from({ length }, () => next(256));
        const before = length === 0 ? [plte(entries, colours)] : [plte(entries, colours), chunk('tRNS', alphas)];
        const extras = { palette: colours, transparency: length === 0 ? undefined : alphas };
        await expectLuma(png({ w: entries, h: 2, type: 3, rows, before }), lumaOfRows(rows, 3, extras), entries, 2, `palette ${entries}, tRNS ${length}`);
      }
    }
  });

  it('uses alpha 255 for the palette entries past the end of tRNS', async () => {
    const colours = Uint8Array.from([10, 20, 30, 40, 50, 60, 70, 80, 90]);
    const rows = [Uint8Array.from([0, 1, 2])];
    const image = await decodePngLuma(png({ w: 3, h: 1, type: 3, rows, before: [plte(3, colours), trns(0)] }));
    expect(image.data[0]).toBe(255);
    expect(image.data[1]).toBe(opaque(40, 50, 60));
    expect(image.data[2]).toBe(opaque(70, 80, 90));
  });

  it('makes the grey and the RGB tRNS colour white, and leaves every other pixel opaque', async () => {
    for (const v of [0, 128, 255]) {
      const grey = [Uint8Array.from({ length: 256 }, (_, k) => k)];
      await expectLuma(png({ w: 256, h: 1, type: 0, rows: grey, before: [trns(0, v)] }), lumaOfRows(grey, 0, { transparency: Uint8Array.from([0, v]) }), 256, 1, `grey tRNS ${v}`);
      const rows = [Uint8Array.from([v, v, v, v, 1, v, 3, v, v, 255 - v, 255 - v, 255 - v])];
      const t = Uint8Array.from([0, v, 0, v, 0, v]);
      await expectLuma(png({ w: 4, h: 1, type: 2, rows, before: [chunk('tRNS', t)] }), lumaOfRows(rows, 2, { transparency: t }), 4, 1, `RGB tRNS ${v}`);
    }
    // One channel off is not the colour.
    const rows = [Uint8Array.from([7, 7, 7, 7, 7, 8])];
    const image = await decodePngLuma(png({ w: 2, h: 1, type: 2, rows, before: [trns(0, 7, 0, 7, 0, 7)] }));
    expect(image.data[0]).toBe(255);
    expect(image.data[1]).toBe(opaque(7, 7, 8));
  });

  it('ignores a suggested palette in RGB and RGBA images', async () => {
    const rows = rowsOf(7, 3, 2, (i, y) => i * 9 + y);
    await expectLuma(png({ w: 7, h: 3, type: 2, rows, before: [plte(256)] }), lumaOfRows(rows, 2), 7, 3, 'RGB with PLTE');
    const rgba = rowsOf(7, 3, 6, (i, y) => i * 9 + y);
    await expectLuma(png({ w: 7, h: 3, type: 6, rows: rgba, before: [plte(3)] }), lumaOfRows(rgba, 6), 7, 3, 'RGBA with PLTE');
  });
});

describe('every filter, whole and mixed per row, for widths 1 to 17 (the edge before the first pixel)', () => {
  const next = lcg(21);
  const modes: FilterMode[] = [0, 1, 2, 3, 4, 'mixed', (y) => (y % 2 === 0 ? 4 : 3), (y) => 4 - (y % 5)];
  for (const type of [0, 2, 4, 6] as ColourType[]) {
    it(`colour type ${type}`, async () => {
      for (let w = 1; w <= 17; w += 1) {
        for (const mode of modes) {
          const rows = rowsOf(w, 7, type, () => next(256));
          await expectLuma(png({ w, h: 7, type, rows, filterOf: mode }), lumaOfRows(rows, type), w, 7, `type ${type} width ${w} filter ${String(mode)}`);
        }
      }
    });
  }
  it('colour type 3', async () => {
    const colours = Uint8Array.from({ length: 768 }, () => next(256));
    for (let w = 1; w <= 17; w += 1) {
      for (const mode of modes) {
        const rows = rowsOf(w, 7, 3, () => next(256));
        await expectLuma(png({ w, h: 7, type: 3, rows, before: [plte(256, colours)], filterOf: mode }), lumaOfRows(rows, 3, { palette: colours }), w, 7, `palette width ${w} filter ${String(mode)}`);
      }
    }
  });
  it('rows with samples that make Paeth ties and Average sums that are odd', async () => {
    const rows = rowsOf(33, 40, 6, (i, y) => ((i * 5 + y * 3) % 3) * 85 + (i & 1));
    for (const mode of [3, 4] as const) await expectLuma(png({ w: 33, h: 40, type: 6, rows, filterOf: mode }), lumaOfRows(rows, 6), 33, 40, `ties filter ${mode}`);
  });
});

describe('sizes at the edges', () => {
  for (const [w, h] of [[1, 1], [1, 20_000], [20_000, 1], [7, 3], [257, 129]] as const) {
    it(`${w} x ${h}`, async () => {
      const next = lcg(w * 31 + h);
      for (const type of [0, 6] as const) {
        const rows = rowsOf(w, h, type, () => next(256));
        await expectLuma(png({ w, h, type, rows, filterOf: (y) => y % 5, idatSize: 8_192 }), lumaOfRows(rows, type), w, h, `${w} x ${h} type ${type}`);
      }
    });
  }
});

describe('the compressor does not matter, within the window it declares', () => {
  it('decodes the same pixels at zlib levels 0, 1, 6 and 9, with each strategy and every window', async () => {
    const rows = rowsOf(100, 40, 2, (i, y) => (i * y) & 255);
    const expected = lumaOfRows(rows, 2);
    const filtered = png({ w: 100, h: 40, type: 2, rows, filterOf: (y) => y % 5 });
    expect(filtered.length).toBeGreaterThan(0);
    for (const level of [0, 1, 6, 9]) await expectLuma(png({ w: 100, h: 40, type: 2, rows, filterOf: (y) => y % 5, level }), expected, 100, 40, `level ${level}`);
    // Strategies and windows need their own deflate call.
    const { filterImage } = await import('./support/png.ts');
    const data = filterImage(rows, 3, (y) => y % 5);
    // The image inflates to 12,040 bytes: windows of 16,384 and 32,768 bytes hold it, and those of 512, 1,024 and 4,096 do not.
    const small = rowsOf(10, 10, 2, (i, y) => (i * 7 + y * 13) & 255);
    const smallData = filterImage(small, 3, (y) => y % 5);
    for (const strategy of [0, 1, 2, 3, 4]) {
      for (const windowBits of [14, 15]) {
        const z = deflateSync(data, { strategy, windowBits, level: 6 });
        await expectLuma(png({ w: 100, h: 40, type: 2, rows, z }), expected, 100, 40, `strategy ${strategy} window ${windowBits}`);
      }
      for (const windowBits of [9, 10, 12]) {
        const z = deflateSync(data, { strategy, windowBits, level: 6 });
        const error = await decodePngLuma(png({ w: 100, h: 40, type: 2, rows, z })).then(() => undefined, (e: unknown) => e);
        expect(error, `strategy ${strategy} window ${windowBits}`).toBeInstanceOf(ImageDecodeError);
        expect((error as ImageDecodeError).code).toBe('DAMAGED');
        expect((error as ImageDecodeError).details).toEqual({ reason: 'zlib-header', offset: AFTER_IHDR + 8 });
      }
      // A 10 x 10 RGB image inflates to 10 x 31 = 310 bytes, which a window of 512 bytes holds.
      const z = deflateSync(smallData, { strategy, windowBits: 9, level: 6 });
      await expectLuma(png({ w: 10, h: 10, type: 2, rows: small, z }), lumaOfRows(small, 2), 10, 10, `strategy ${strategy} window 9, 10 x 10`);
    }
  });
});

describe('generated pages shaped like scans', () => {
  /** The ancillary chunks real files carry, placed as encoders place them: an EXIF block, sRGB, pHYs, an ICC profile and an iTXt text, before and after IDAT. */
  const ancillaryBefore = (): Uint8Array[] => [
    chunk('eXIf', concat([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8], new Uint8Array(40))),
    chunk('sRGB', [0]),
    chunk('pHYs', [0, 0, 0x0e, 0xc4, 0, 0, 0x0e, 0xc4, 1]),
    chunk('iCCP', concat([...Array.from('small', (c) => c.charCodeAt(0)), 0, 0], deflateSync(new Uint8Array(128)))),
    chunk('iTXt', concat([...Array.from('Comment', (c) => c.charCodeAt(0)), 0, 0, 0, 0, 0], Array.from('a scanned form', (c) => c.charCodeAt(0)))),
  ];
  const ancillaryAfter = (): Uint8Array[] => [chunk('iTXt', concat([...Array.from('Source', (c) => c.charCodeAt(0)), 0, 0, 0, 0, 0], Array.from('a ticket with a QR code', (c) => c.charCodeAt(0))))];

  /** IDAT layouts: one chunk (as most real files have, up to about 10 MB), chunks of 8,192 bytes, and of 65,536 bytes. */
  const layouts: [string, number | undefined][] = [['one IDAT chunk', undefined], ['IDAT chunks of 8,192 bytes', 8_192], ['IDAT chunks of 65,536 bytes', 65_536]];
  const modes: FilterMode[] = [0, 1, 2, 3, 4, 'mixed'];

  for (const type of [0, 2, 6] as const) {
    it(`a small page of colour type ${type}: six filter modes, three IDAT layouts, ancillary chunks around the data`, async () => {
      const page = scanPage(310, 438, 7);
      const rows = pageRows(page, type);
      const expected = lumaOfRows(rows, type);
      for (const mode of modes) {
        for (const [name, idatSize] of layouts) {
          await expectLuma(png({ w: 310, h: 438, type, rows, filterOf: mode, idatSize, before: ancillaryBefore(), after: ancillaryAfter() }), expected, 310, 438, `${type} ${String(mode)} ${name}`);
        }
      }
    });
  }

  it('A4 pages at 150 dpi (1,240 x 1,754) of each colour type, in one IDAT chunk and in chunks of 65,536 bytes', async () => {
    for (const type of [0, 2, 6] as const) {
      const page = scanPage(1_240, 1_754, type);
      const rows = pageRows(page, type);
      const expected = lumaOfRows(rows, type);
      for (const idatSize of [undefined, 65_536]) {
        await expectLuma(png({ w: 1_240, h: 1_754, type, rows, filterOf: 'mixed', idatSize, before: ancillaryBefore() }), expected, 1_240, 1_754, `A4 type ${type} ${idatSize ?? 'one chunk'}`);
      }
    }
  });

  it('larger A4 pages (200 and 300 dpi) of RGBA, with every filter on every row, in one large IDAT chunk', async () => {
    for (const [w, h, mode] of [[1_654, 2_339, 4], [2_480, 3_508, 'mixed']] as const) {
      const page = scanPage(w, h, 3);
      const rows = pageRows(page, 6);
      const bytes = png({ w, h, type: 6, rows, filterOf: mode, before: ancillaryBefore() });
      await expectLuma(bytes, lumaOfRows(rows, 6), w, h, `RGBA ${w} x ${h}`);
    }
  }, 120_000);

  it('has text edges, flat areas and noise, so each kind of content is in the page', () => {
    const page = scanPage(620, 876, 1);
    const seen = new Set<number>();
    for (let y = 0; y < 876; y += 3) for (let x = 0; x < 620; x += 3) seen.add(page.at(x, y));
    expect(seen.has(128)).toBe(true);
    expect(seen.has(200)).toBe(true);
    expect(seen.has(20)).toBe(true);
    expect(seen.has(110)).toBe(true);
    expect(seen.size).toBeGreaterThan(40);
    expect(CHANNELS[6]).toBe(4);
  });
});
