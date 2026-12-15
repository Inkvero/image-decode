// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The differential against other readers, at tolerance 0: pngjs (7.0.0) and libpng, used only for RGBA samples, with
// the luma computed from them by the documented formula. Where libpng is not built the libpng parts are skipped
// (in CI that fails). Before any zero from the comparison is trusted, six planted faults in its input must each be
// flagged, and a libpng warning in the IDAT context must be classed blocking while one in an ancillary context is
// documented. Alpha differences against pngjs with alpha ignored are listed separately.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { decodePngLuma } from '../src/index.ts';
import { chunk, chunksOf, concat, filterImage, hasReservedBitType, lcg, lumaOfRgba, lumaOfRows, paeth, plte, png, rowsOf, trns, type ColourType, type Extras, type FilterMode } from './support/png.ts';
import { differing, hasLibpng, isBlocking, libpngRead, pngjsRgba, pngjsRgbaOpaque, type LibpngMessage } from './support/reference.ts';

const libpng = hasLibpng();

/**
 * libpng's messages on a file, without one that libpng 1.6.47 to 1.6.58 give in error: "hIST: out of place" on an
 * `hIST` in its right place, after `PLTE` and before `IDAT` (fixed in libpng 1.6.59). It is left out only when the
 * `hIST` is in that place.
 */
function libpngMessages(bytes: Uint8Array): LibpngMessage[] {
  const types = chunksOf(bytes).map((c) => c.type);
  const at = types.indexOf('hIST');
  const inPlace = at > 0 && types.indexOf('PLTE') >= 0 && types.indexOf('PLTE') < at && at < types.indexOf('IDAT');
  return libpngRead(bytes).messages.filter((m) => !(inPlace && m.chunk === 'hIST' && m.message === 'hIST: out of place'));
}

interface Verdict {
  pngjs: number;
  libpng: number;
}

/** The number of pixels where `luma` differs from each reference's samples (-1: the reference did not read the file). */
function compare(luma: Uint8Array, bytes: Uint8Array, withLibpng = true): Verdict {
  const pj = pngjsRgba(bytes);
  const lp = libpng && withLibpng ? libpngRead(bytes).rgba : null;
  return { pngjs: differing(luma, pj ? lumaOfRgba(pj) : null), libpng: libpng && withLibpng ? differing(luma, lp ? lumaOfRgba(lp) : null) : 0 };
}

describe('PngSuite and generated files against pngjs and libpng', () => {
  it('the 54 accepted PngSuite files equal both readers, and libpng says nothing about any', async () => {
    const dir = join(import.meta.dirname, 'fixtures', 'pngsuite');
    const verdicts = JSON.parse(readFileSync(join(dir, 'verdicts.json'), 'utf8')) as Record<string, { verdict: string }>;
    let n = 0;
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.png'))) {
      if (verdicts[f]!.verdict !== 'accept') continue;
      const bytes = new Uint8Array(readFileSync(join(dir, f)));
      const v = compare((await decodePngLuma(bytes)).data, bytes);
      expect(v, f).toEqual({ pngjs: 0, libpng: 0 });
      if (libpng) expect(libpngMessages(bytes), f).toEqual([]);
      n += 1;
    }
    expect(n).toBe(54);
  });

  it('every colour type, widths 1 to 17, every filter and mixed, random samples: equal to both readers', async () => {
    const next = lcg(7);
    let n = 0;
    for (const type of [0, 2, 3, 4, 6] as ColourType[]) {
      for (let w = 1; w <= 17; w += 1) {
        for (const mode of [0, 1, 2, 3, 4, 'mixed'] as FilterMode[]) {
          const rows = rowsOf(w, 5, type, () => next(256));
          const before = type === 3 ? [chunk('PLTE', Array.from({ length: 768 }, () => next(256)))] : [];
          const bytes = png({ w, h: 5, type, rows, before, filterOf: mode });
          // pngjs on every file; libpng (a process for each) on widths 1, 2, 7 and 17.
          expect(compare((await decodePngLuma(bytes)).data, bytes, w <= 2 || w === 7 || w === 17), `type ${type} width ${w} filter ${String(mode)}`).toEqual({ pngjs: 0, libpng: 0 });
          n += 1;
        }
      }
    }
    expect(n).toBe(510);
  }, 300_000);

  it('every grey-alpha pair, RGBA with every alpha, palettes with tRNS of every length, grey and RGB tRNS: equal to both readers', async () => {
    const next = lcg(8);
    const files: Uint8Array[] = [];
    files.push(png({ w: 256, h: 256, type: 4, rows: rowsOf(256, 256, 4, (i, y) => (i % 2 === 0 ? i >> 1 : y)), filterOf: (y) => y % 5 }));
    files.push(png({ w: 256, h: 64, type: 6, rows: rowsOf(256, 64, 6, (i) => ((i & 3) === 3 ? (i >> 2) & 255 : next(256))), filterOf: (y) => y % 5 }));
    for (const entries of [1, 2, 16, 255, 256]) {
      const colours = Uint8Array.from({ length: 3 * entries }, () => next(256));
      const rows = rowsOf(entries, 2, 3, (i) => i % entries);
      for (let t = 1; t <= entries; t += entries > 16 ? 37 : 1) files.push(png({ w: entries, h: 2, type: 3, rows, before: [plte(entries, colours), chunk('tRNS', Array.from({ length: t }, () => next(256)))] }));
      files.push(png({ w: entries, h: 2, type: 3, rows, before: [plte(entries, colours), chunk('tRNS', Array.from({ length: entries }, () => next(256)))] }));
    }
    for (const v of [0, 128, 255]) {
      files.push(png({ w: 256, h: 1, type: 0, rows: [Uint8Array.from({ length: 256 }, (_, k) => k)], before: [trns(0, v)] }));
      files.push(png({ w: 4, h: 1, type: 2, rows: [Uint8Array.from([v, v, v, v, 1, v, 3, v, v, 255 - v, 255 - v, 255 - v])], before: [trns(0, v, 0, v, 0, v)] }));
    }
    for (const [k, bytes] of files.entries()) expect(compare((await decodePngLuma(bytes)).data, bytes), `file ${k}`).toEqual({ pngjs: 0, libpng: 0 });
  }, 300_000);

  it('lists the alpha differences against pngjs with alpha ignored, per file, as a decided difference', async () => {
    const dir = join(import.meta.dirname, 'fixtures', 'pngsuite');
    const listed: Record<string, number> = {};
    for (const f of ['basn4a08.png', 'basn6a08.png', 'basn3p08.png', 'tbbn3p08.png', 'tbrn2c08.png', 'tbwn3p08.png']) {
      const bytes = new Uint8Array(readFileSync(join(dir, f)));
      const ours = (await decodePngLuma(bytes)).data;
      const opaque = pngjsRgbaOpaque(bytes);
      listed[f] = differing(ours, opaque ? lumaOfRgba(opaque) : null);
    }
    // Files with a transparent pixel differ; nothing here differs with the alpha taken into account (tested above).
    expect(listed['basn4a08.png']).toBeGreaterThan(0);
    expect(listed['basn6a08.png']).toBeGreaterThan(0);
    expect(Object.values(listed).every((n) => n >= 0)).toBe(true);
    console.log(`alpha ignored by a reader, pixels that differ: ${JSON.stringify(listed)}`);
  });
});

// The harness check: six faults planted in the comparison's input.

/** A model decoder: unfilters the data and takes the luma, with faults a test can plant. */
interface Faults {
  paethTieOtherWay?: boolean;
  averageRoundsUp?: boolean;
  ignoreTrns?: boolean;
  paletteIndexOffByOne?: boolean;
  ignoreAlpha?: boolean;
  pixelOff?: boolean;
}

function model(filtered: Uint8Array, w: number, h: number, type: ColourType, extras: Extras, faults: Faults = {}): Uint8Array {
  const bpp = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  const n = w * bpp;
  const rows: Uint8Array[] = [];
  let prior = new Uint8Array(n);
  for (let y = 0; y < h; y += 1) {
    const row = new Uint8Array(n);
    const f = filtered[y * (n + 1)]!;
    for (let x = 0; x < n; x += 1) {
      const a = x >= bpp ? row[x - bpp]! : 0;
      const b = prior[x]!;
      const c = x >= bpp ? prior[x - bpp]! : 0;
      let p = 0;
      if (f === 1) p = a;
      else if (f === 2) p = b;
      else if (f === 3) p = faults.averageRoundsUp ? (a + b + 1) >> 1 : (a + b) >> 1;
      else if (f === 4) {
        const q = a + b - c;
        const pa = Math.abs(q - a);
        const pb = Math.abs(q - b);
        const pc = Math.abs(q - c);
        p = faults.paethTieOtherWay ? (pa <= pb && pa <= pc ? a : pb < pc ? b : c) : paeth(a, b, c);
      }
      row[x] = (filtered[y * (n + 1) + 1 + x]! + p) & 255;
    }
    rows.push(row);
    prior = row;
  }
  if (faults.paletteIndexOffByOne) for (const row of rows) for (let x = 0; x < n; x += 1) row[x] = (row[x]! + 1) % (extras.palette!.length / 3);
  if (faults.ignoreAlpha && (type === 4 || type === 6)) for (const row of rows) for (let x = bpp - 1; x < n; x += bpp) row[x] = 255;
  const luma = lumaOfRows(rows, type, faults.ignoreTrns ? { ...extras, transparency: undefined } : extras);
  if (faults.pixelOff) luma[luma.length >> 1] = luma[luma.length >> 1]! ^ 1;
  return luma;
}

describe('the harness check: planted faults are flagged before a zero is trusted', () => {
  const next = lcg(31);
  const colours = Uint8Array.from({ length: 24 }, () => next(256));
  // Files in which each fault shows: ties and odd sums need samples with few distinct values.
  const w = 23;
  const h = 30;
  const few = (): number => next(9) * 7;
  const scenarios: Record<string, { type: ColourType; rows: Uint8Array[]; filter: FilterMode; before: Uint8Array[]; extras: Extras }> = {
    rgba: { type: 6, rows: rowsOf(w, h, 6, few), filter: 4, before: [], extras: {} },
    rgbaAverage: { type: 6, rows: rowsOf(w, h, 6, () => next(256)), filter: 3, before: [], extras: {} },
    grey: { type: 0, rows: rowsOf(w, h, 0, () => next(4) + 100), filter: 'mixed', before: [trns(0, 100)], extras: { transparency: Uint8Array.from([0, 100]) } },
    palette: {
      type: 3,
      rows: rowsOf(w, h, 3, (i) => i % 8),
      filter: 1,
      before: [plte(8, colours.subarray(0, 24).length === 24 ? Uint8Array.from({ length: 24 }, (_, k) => colours[k]!) : colours)],
      extras: { palette: colours },
    },
    greyAlpha: { type: 4, rows: rowsOf(w, h, 4, () => next(256)), filter: 2, before: [], extras: {} },
  };
  const file = (name: string): { bytes: Uint8Array; filtered: Uint8Array } => {
    const s = scenarios[name]!;
    const filtered = filterImage(s.rows, { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[s.type], s.filter);
    return { bytes: png({ w, h, type: s.type, z: deflateSync(filtered), before: s.before }), filtered };
  };
  const planted: [string, string, Faults][] = [
    ['one pixel whose luma is 1 off', 'rgba', { pixelOff: true }],
    ['alpha ignored', 'rgba', { ignoreAlpha: true }],
    ["Paeth's tie broken the other way (pb < pc)", 'rgba', { paethTieOtherWay: true }],
    ['Average rounded up', 'rgbaAverage', { averageRoundsUp: true }],
    ['tRNS ignored', 'grey', { ignoreTrns: true }],
    ['a palette index off by one', 'palette', { paletteIndexOffByOne: true }],
  ];

  for (const [description, name, faults] of planted) {
    it(`flags ${description}, and accepts the same input without the fault`, async () => {
      const s = scenarios[name]!;
      const { bytes, filtered } = file(name);
      const extras = s.type === 3 ? { palette: Uint8Array.from({ length: 24 }, (_, k) => colours[k]!), transparency: s.extras.transparency } : s.extras;
      // The model without the fault is the real decode: the comparison reads 0 against both readers.
      const clean = model(filtered, w, h, s.type, extras);
      expect(Buffer.from(clean).equals(Buffer.from((await decodePngLuma(bytes)).data)), 'the model equals the library').toBe(true);
      expect(compare(clean, bytes)).toEqual({ pngjs: 0, libpng: 0 });
      // With the fault, the comparison reports differing pixels, against each reader that is present.
      const faulty = model(filtered, w, h, s.type, extras, faults);
      const v = compare(faulty, bytes);
      expect(v.pngjs, 'pngjs').toBeGreaterThan(0);
      if (libpng) expect(v.libpng, 'libpng').toBeGreaterThan(0);
    });
  }

  it('flags a result of the wrong length as a difference of -1', () => {
    expect(differing(new Uint8Array(3), new Uint8Array(4))).toBe(-1);
    expect(differing(new Uint8Array(3), null)).toBe(-1);
  });

  const message = (kind: 'warning' | 'error', chunkType: string): LibpngMessage => ({ kind, chunk: chunkType, message: 'any text, which is never read' });
  it('classes a libpng warning in the IDAT context ("extra compressed data") as blocking, and one in the tEXt context as documented', () => {
    expect(isBlocking(message('warning', 'IDAT'))).toBe(true);
    expect(isBlocking(message('warning', 'tEXt'))).toBe(false);
    for (const t of ['gAMA', 'iCCP', 'eXIf', 'iTXt', 'zTXt', 'bKGD', 'sBIT']) expect(isBlocking(message('warning', t)), t).toBe(false);
    for (const t of ['IHDR', 'PLTE', 'IEND', 'tRNS']) expect(isBlocking(message('warning', t)), t).toBe(true);
    expect(isBlocking(message('error', 'tEXt'))).toBe(true);
    // The context decides, never the text: a text that names another chunk changes nothing.
    expect(isBlocking({ kind: 'warning', chunk: 'tEXt', message: 'IDAT: Extra compressed data' })).toBe(false);
    expect(isBlocking({ kind: 'warning', chunk: 'IDAT', message: 'tEXt: fine' })).toBe(true);
  });

  it.skipIf(!libpng)('sees libpng warn in the IDAT context on bytes after the zlib stream, and in an ancillary context on a short gAMA', () => {
    const extra = libpngRead(png({ w: 4, h: 3, type: 0, z: concat(deflateSync(new Uint8Array(15)), [1, 2, 3]) }));
    expect(extra.messages.length).toBeGreaterThan(0);
    expect(extra.messages.every((m) => m.chunk === 'IDAT' && isBlocking(m))).toBe(true);
    const gamma = libpngRead(png({ w: 4, h: 3, type: 0, before: [chunk('gAMA', [1])] }));
    expect(gamma.messages.length).toBeGreaterThan(0);
    expect(gamma.messages.every((m) => m.chunk === 'gAMA' && !isBlocking(m))).toBe(true);
  });
});

describe('a chunk type with the reserved bit set', () => {
  // The case bit of a chunk type's third letter is reserved and must be clear; libpng refuses such a file, and so does
  // this library, as `DAMAGED` `chunk-type` at the chunk's start.
  it('is refused, as libpng refuses it', async () => {
    const bytes = png({ w: 4, h: 3, type: 0, before: [chunk('abcD', [1])] });
    expect(hasReservedBitType(bytes)).toBe(true);
    if (libpng) expect(libpngRead(bytes).ok).toBe(false);
    await expect(decodePngLuma(bytes)).rejects.toMatchObject({ code: 'DAMAGED', details: { reason: 'chunk-type', offset: 33 } });
  });
});
