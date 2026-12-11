// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { decodeJpegLuma } from '../src/index.ts';
import {
  AC_SYMBOLS,
  acTable,
  adobe,
  app,
  concat,
  countsAt,
  dcTable,
  dht,
  dqt,
  EOI,
  GREY,
  huffmanTable,
  jfif,
  jpeg,
  scanData,
  scanStart,
  segment,
  sof,
  SOI,
  sos,
  YCC_420,
  YCC_422,
  YCC_444,
} from './support/jpeg.ts';
import { decodableJpeg } from './support/encode.ts';
import { guarded, parse } from './support/parse.ts';
import { expectCode, expectThrows } from './support/tools.ts';

describe('the marker parser accepts the baseline form', () => {
  it('describes a grey image', () => {
    const bytes = jpeg({ width: 17, height: 9, components: GREY });
    const frame = parse(guarded(bytes));
    expect(frame.width).toBe(17);
    expect(frame.height).toBe(9);
    expect(frame.hMax).toBe(1);
    expect(frame.vMax).toBe(1);
    expect(frame.interleaved).toBe(false);
    expect(frame.mcusPerLine).toBe(3);
    expect(frame.mcuRows).toBe(2);
    expect(frame.mcuCount).toBe(6);
    expect(frame.restartInterval).toBe(0);
    expect(frame.restartMarkers).toBe(0);
    expect(frame.components).toHaveLength(1);
    const [y] = frame.components;
    expect(y).toMatchObject({ id: 1, h: 1, v: 1, blocksPerLine: 3, blocksPerColumn: 2 });
    expect(y!.quant).toEqual(new Uint16Array(64).fill(1));
    expect([...y!.dc.counts]).toEqual(countsAt(4, 12));
    expect([...y!.dc.symbols]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect([...y!.ac.symbols]).toEqual(AC_SYMBOLS);
    expect(frame.entropyStart).toBe(scanStart(bytes));
    expect(frame.entropyEnd).toBe(bytes.length - 2);
  });

  it('describes 4:2:0, 4:2:2 and 4:4:4 YCbCr images, interleaved', () => {
    const f420 = parse(jpeg({ width: 33, height: 17, components: YCC_420 }));
    expect(f420).toMatchObject({ hMax: 2, vMax: 2, interleaved: true, mcusPerLine: 3, mcuRows: 2, mcuCount: 6 });
    expect(f420.components.map((c) => [c.id, c.h, c.v, c.blocksPerLine, c.blocksPerColumn])).toEqual([
      [1, 2, 2, 5, 3],
      [2, 1, 1, 3, 2],
      [3, 1, 1, 3, 2],
    ]);
    const f422 = parse(jpeg({ width: 33, height: 17, components: YCC_422 }));
    expect(f422).toMatchObject({ hMax: 2, vMax: 1, mcusPerLine: 3, mcuRows: 3, mcuCount: 9 });
    const f444 = parse(jpeg({ width: 33, height: 17, components: YCC_444 }));
    expect(f444).toMatchObject({ hMax: 1, vMax: 1, mcusPerLine: 5, mcuRows: 3, mcuCount: 15 });
  });

  it('describes a single component with sampling factors 2 as one block per MCU', () => {
    const frame = parse(jpeg({ width: 20, height: 20, components: [{ id: 1, h: 2, v: 2, tq: 0 }] }));
    expect(frame).toMatchObject({ interleaved: false, mcusPerLine: 3, mcuRows: 3, mcuCount: 9 });
  });

  it('reads 1 x 1 and the largest side', () => {
    expect(parse(jpeg({ width: 1, height: 1, components: GREY })).mcuCount).toBe(1);
    expect(parse(jpeg({ width: 20_000, height: 1, components: GREY })).mcusPerLine).toBe(2500);
  });

  it('keeps the restart interval and counts the restart markers', () => {
    // 4:2:0 at 64 x 48: 4 x 3 = 12 MCUs; interval 5 means 3 intervals and 2 markers.
    const frame = parse(guarded(jpeg({ width: 64, height: 48, restartInterval: 5 })));
    expect(frame.mcuCount).toBe(12);
    expect(frame.restartInterval).toBe(5);
    expect(frame.restartMarkers).toBe(2);
    // Interval 1: a marker between every two MCUs, wrapping past RST7.
    expect(parse(jpeg({ width: 64, height: 48, restartInterval: 1 })).restartMarkers).toBe(11);
    // An interval larger than the image: no marker at all.
    expect(parse(jpeg({ width: 64, height: 48, restartInterval: 1000 })).restartMarkers).toBe(0);
    // An interval of 0 in a DRI segment switches restarts off.
    const off = jpeg({ width: 64, height: 48, after: [segment(0xdd, [0, 0])] });
    expect(parse(off).restartInterval).toBe(0);
  });

  it('skips APPn and COM segments by their length, before and after the frame header', () => {
    const bytes = jpeg({ before: [app(1, 70), app(13, 50), app('COM', 10), app(2, 0)], after: [app(15, 3), app('COM', 0)] });
    expect(parse(guarded(bytes)).width).toBe(16);
  });

  it('accepts an APPn segment that holds FF bytes and marker-like bytes', () => {
    const tricky = segment(0xe1, [0xff, 0xd9, 0xff, 0xda, 0xff, 0x00, 0xff]);
    expect(parse(jpeg({ before: [tricky] })).width).toBe(16);
  });

  it('accepts fill bytes (FF) before a marker, also inside the scan data before RST and EOI', () => {
    const header = concat(SOI, [0xff, 0xff], jfif(), dqt(0), [0xff], dqt(1), dht(dcTable(0), acTable(0), dcTable(1), acTable(1)));
    const frame = sof(16, 16, YCC_420);
    const scan = sos([
      { id: 1, td: 0, ta: 0 },
      { id: 2, td: 1, ta: 1 },
      { id: 3, td: 1, ta: 1 },
    ]);
    const bytes = concat(header, segment(0xdd, [0, 1]), [0xff, 0xff, 0xff], frame, scan, [1, 2], [0xff, 0xff, 0xff, 0xd0], [1], [0xff, 0xff], EOI);
    // 16 x 16 in 4:2:0 is one MCU, so interval 1 needs no marker and this one is one too many; 32 x 16 needs it.
    expect(expectThrows(() => parse(bytes), 'DAMAGED').details.reason).toBe('restart-count');
    const wide = concat(header, segment(0xdd, [0, 1]), [0xff, 0xff, 0xff], sof(32, 16, YCC_420), scan, [1, 2], [0xff, 0xff, 0xff, 0xd0], [1], [0xff, 0xff], EOI);
    const parsed = parse(guarded(wide));
    expect(parsed.restartMarkers).toBe(1);
    expect(parsed.entropyEnd).toBe(wide.length - 4);
  });

  it('reads stuffed bytes (FF 00) as scan data', () => {
    const bytes = jpeg({ data: [0xff, 0x00, 0x12, 0xff, 0x00] });
    const frame = parse(guarded(bytes));
    expect(frame.entropyEnd - frame.entropyStart).toBe(5);
  });

  it('accepts tables defined after the frame header, and the last definition of a table', () => {
    const bytes = concat(
      SOI,
      jfif(),
      dqt(0, 7),
      sof(8, 8, GREY),
      dqt(0, 3),
      dht(dcTable(0)),
      dht(acTable(0)),
      sos([{ id: 1, td: 0, ta: 0 }]),
      [0x2a],
      EOI,
    );
    expect(parse(bytes).components[0]!.quant[0]).toBe(3);
  });

  it('accepts several tables in one DQT or DHT segment, and tables 0 to 3', () => {
    const bytes = concat(
      SOI,
      segment(0xdb, [0x03, ...new Array<number>(64).fill(9), 0x02, ...new Array<number>(64).fill(8)]),
      dht(dcTable(3), acTable(2)),
      sof(8, 8, [{ id: 7, h: 1, v: 1, tq: 3 }]),
      sos([{ id: 7, td: 3, ta: 2 }]),
      [0x2a],
      EOI,
    );
    const [c] = parse(bytes).components;
    expect(c!.id).toBe(7);
    expect(c!.quant[63]).toBe(9);
  });

  it('accepts a Huffman table whose codes leave only the all-ones code of 16 bits free', () => {
    const ac = huffmanTable(1, 0, [...new Array<number>(15).fill(1), 1], AC_SYMBOLS.slice(0, 16));
    const bytes = concat(SOI, dqt(0), dht(dcTable(0), ac), sof(8, 8, GREY), sos([{ id: 1, td: 0, ta: 0 }]), [0x2a], EOI);
    expect(parse(bytes).components[0]!.ac.symbols.length).toBe(16);
  });

  it('accepts a Huffman table whose codes fill all but the all-ones code, up to 16 bits', () => {
    // 255 codes of 8 bits leave only 11111111; 2 codes of 1 bit would be full (refused below).
    const dc = huffmanTable(0, 0, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const ac = huffmanTable(1, 0, countsAt(16, 162), AC_SYMBOLS);
    const bytes = concat(SOI, dqt(0), dht(dc, ac), sof(8, 8, GREY), sos([{ id: 1, td: 0, ta: 0 }]), [0x2a], EOI);
    expect(parse(bytes).components[0]!.dc.symbols.length).toBe(12);
  });

  it('accepts up to 16 bytes after EOI, of any value', () => {
    for (const trailing of [[0], [0x51, 0x40], [0xff, 0xd9, 0x14], [0xff, 0xd8, 0xff, 0xe0, ...new Array<number>(12).fill(0xff)]]) {
      expect(parse(jpeg({ trailing })).width).toBe(16);
    }
  });

  it('reads YCbCr from JFIF, or from component ids 1, 2, 3 without JFIF', () => {
    expect(parse(jpeg({ components: YCC_420 })).components).toHaveLength(3);
    expect(parse(jpeg({ components: YCC_420, jfif: false })).components).toHaveLength(3);
    const otherIds = YCC_420.map((c, k) => ({ ...c, id: k + 10 }));
    expect(parse(jpeg({ components: otherIds })).components.map((c) => c.id)).toEqual([10, 11, 12]);
  });

  it('accepts JFIF major versions 1 and 2, and an APP0 that is not JFIF', () => {
    for (const major of [1, 2]) expect(parse(jpeg({ before: [segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, major, 2, 0, 0, 1, 0, 1, 0, 0])] })).width).toBe(16);
    expect(parse(jpeg({ components: GREY, before: [segment(0xe0, [0x4a, 0x46, 0x58, 0x58, 0, 9])] })).width).toBe(16);
  });

  it('accepts chroma sampled as densely as luma or less, in each direction', () => {
    const shapes = [
      [2, 2, 2, 1, 1, 2],
      [2, 1, 2, 1, 1, 1],
      [1, 2, 1, 2, 1, 1],
      [2, 2, 2, 2, 1, 1],
    ];
    for (const [yh, yv, bh, bv, rh, rv] of shapes) {
      const components = [
        { id: 1, h: yh!, v: yv!, tq: 0 },
        { id: 2, h: bh!, v: bv!, tq: 1 },
        { id: 3, h: rh!, v: rv!, tq: 1 },
      ];
      expect(parse(jpeg({ components })).components).toHaveLength(3);
    }
  });

  it('accepts a grey image with an Adobe segment (the transform does not apply to one component)', () => {
    expect(parse(jpeg({ components: GREY, before: [adobe(1)] })).components).toHaveLength(1);
  });

  it('returns tables the caller cannot change for the next call', () => {
    const bytes = jpeg({ components: GREY });
    const a = parse(bytes);
    a.components[0]!.quant[0] = 99;
    expect(parse(bytes).components[0]!.quant[0]).toBe(1);
  });
});

describe('decodeJpegLuma', () => {
  it('parses the file, then decodes its scan data', async () => {
    expect((await decodeJpegLuma(decodableJpeg())).data.length).toBe(256);
    // Filler scan data passes the parser and fails in the decoder.
    expect((await expectCode(decodeJpegLuma(jpeg()), 'DAMAGED')).details.reason).toMatch(/^(scan-|huffman-|coefficient-)/);
  });

  it('reports what the parser finds first', async () => {
    expect((await expectCode(decodeJpegLuma(new Uint8Array([1, 2, 3])), 'NOT_JPEG')).details).toEqual({});
    const progressive = concat(SOI, sof(8, 8, GREY, 8, 0xc2));
    expect((await expectCode(decodeJpegLuma(progressive), 'UNSUPPORTED')).details).toEqual({ reason: 'progressive', offset: 2 });
  });

  it('applies lowered limits to the frame header', async () => {
    const error = await expectCode(decodeJpegLuma(jpeg({ width: 100, height: 100 }), { limits: { maxSide: 99 } }), 'LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxSide', value: 99 });
  });

  it('builds a file of filler scan data the parser accepts', () => {
    expect(scanData(3).length).toBe(3 * 3 + 2 * 2);
  });
});
