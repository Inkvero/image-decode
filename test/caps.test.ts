// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { decodeJpegLuma } from '../src/index.ts';
import { MAX_HEADER_BYTES, MAX_SEGMENTS, MAX_TRAILING_BYTES } from '../src/limits.ts';
import { AC_SYMBOLS, app, concat, dcTable, dht, dqt, dri, EOI, GREY, huffmanTable, jpeg, scanStart, segment, sof, SOI, sos, YCC_420 } from './support/jpeg.ts';
import { decodableJpeg } from './support/encode.ts';
import { parse } from './support/parse.ts';
import { expectCode, expectThrows } from './support/tools.ts';

/** APP segments that add exactly `n` bytes (n of 0 or at least 4). */
function padding(n: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  while (n > 0) {
    // Leave a remainder of 0 or at least 4 bytes for the last segment.
    let size = Math.min(n, 65_537);
    if (n - size > 0 && n - size < 4) size -= 4;
    out.push(app(2, size - 4));
    n -= size;
  }
  return out;
}

describe('every cap, at the cap and one over', () => {
  it('maxSide: 20,000 pixels a side by default, lower when asked', () => {
    expect(parse(jpeg({ width: 20_000, height: 8, components: GREY })).width).toBe(20_000);
    expect(parse(jpeg({ width: 8, height: 20_000, components: GREY })).height).toBe(20_000);
    for (const [w, h] of [
      [20_001, 8],
      [8, 20_001],
      [65_535, 65_535],
    ] as const) {
      const error = expectThrows(() => parse(jpeg({ width: w, height: h, components: GREY })), 'LIMIT_EXCEEDED');
      expect(error.details).toEqual({ limit: 'maxSide', value: 20_000 });
    }
    expect(parse(jpeg({ width: 100, height: 8 }), { maxSide: 100 }).width).toBe(100);
    expect(expectThrows(() => parse(jpeg({ width: 101, height: 8 }), { maxSide: 100 }), 'LIMIT_EXCEEDED').details.limit).toBe('maxSide');
  });

  it('maxPixels: 40 million pixels by default, lower when asked', () => {
    expect(parse(jpeg({ width: 20_000, height: 2_000, components: GREY })).mcuCount).toBe(2_500 * 250);
    const error = expectThrows(() => parse(jpeg({ width: 20_000, height: 2_001, components: GREY })), 'LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxPixels', value: 40_000_000 });
    expect(parse(jpeg({ width: 100, height: 100 }), { maxPixels: 10_000 }).width).toBe(100);
    expect(expectThrows(() => parse(jpeg({ width: 100, height: 101 }), { maxPixels: 10_000 }), 'LIMIT_EXCEEDED').details.limit).toBe('maxPixels');
  });

  it('maxBytes: the input size, checked before anything else', async () => {
    const bytes = decodableJpeg();
    expect((await decodeJpegLuma(bytes, { limits: { maxBytes: bytes.length } })).width).toBe(16);
    const error = await expectCode(decodeJpegLuma(bytes, { limits: { maxBytes: bytes.length - 1 } }), 'LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxBytes', value: bytes.length - 1 });
  });

  it(`maxSegments: ${MAX_SEGMENTS} marker segments from SOI to the scan header`, () => {
    // jpeg() writes 6 segments: JFIF, two DQT, DHT, SOF0 and SOS.
    const comments = (n: number): Uint8Array[] => Array.from({ length: n }, () => app('COM', 1));
    expect(parse(jpeg({ before: comments(MAX_SEGMENTS - 6) })).width).toBe(16);
    const error = expectThrows(() => parse(jpeg({ before: comments(MAX_SEGMENTS - 5) })), 'LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxSegments', value: 256 });
  });

  it(`maxHeaderBytes: ${MAX_HEADER_BYTES} bytes from SOI to the end of the scan header`, () => {
    const base = scanStart(jpeg());
    const at = jpeg({ before: padding(MAX_HEADER_BYTES - base) });
    expect(scanStart(at)).toBe(MAX_HEADER_BYTES);
    expect(parse(at).entropyStart).toBe(MAX_HEADER_BYTES);
    const over = jpeg({ before: padding(MAX_HEADER_BYTES - base + 4) });
    expect(expectThrows(() => parse(over), 'LIMIT_EXCEEDED').details).toEqual({ limit: 'maxHeaderBytes', value: 1_000_000 });
  });

  it('maxHeaderBytes also bounds a run of fill bytes before a marker', () => {
    const run = (n: number): Uint8Array => concat(SOI, new Uint8Array(n).fill(0xff), jpeg().subarray(2));
    const fits = MAX_HEADER_BYTES - scanStart(jpeg());
    expect(parse(run(fits)).entropyStart).toBe(MAX_HEADER_BYTES);
    expect(expectThrows(() => parse(run(fits + 1)), 'LIMIT_EXCEEDED').details.limit).toBe('maxHeaderBytes');
    // A run that never ends in a marker stops at the cap, not at the end of the input.
    const endless = concat(SOI, new Uint8Array(5_000_000).fill(0xff));
    expect(expectThrows(() => parse(endless), 'LIMIT_EXCEEDED').details.limit).toBe('maxHeaderBytes');
  });

  it('Huffman tables: 256 symbols, and not one more', () => {
    const table = (n: number): number[] => huffmanTable(1, 0, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, n - 255], new Array<number>(n).fill(AC_SYMBOLS[5]!));
    const file = (n: number): Uint8Array => concat(SOI, dqt(0), dht(dcTable(0), table(n)), sof(8, 8, GREY), sos([{ id: 1, td: 0, ta: 0 }]), [0x2a], EOI);
    expect(parse(file(256)).components[0]!.ac.symbols.length).toBe(256);
    expect(expectThrows(() => parse(file(257)), 'DAMAGED').details.reason).toBe('huffman-table');
  });

  it('table numbers: 0 to 3, and not 4', () => {
    expect(parse(concat(SOI, dqt(3), dht(dcTable(3), huffmanTable(1, 3, [0, 0, 0, 0, 0, 0, 0, 162, 0, 0, 0, 0, 0, 0, 0, 0], AC_SYMBOLS)), sof(8, 8, [{ id: 1, h: 1, v: 1, tq: 3 }]), sos([{ id: 1, td: 3, ta: 3 }]), [1], EOI)).components).toHaveLength(1);
    expect(expectThrows(() => parse(concat(SOI, dqt(4))), 'DAMAGED').details.reason).toBe('table-id');
  });

  it('components: 1 or 3; sampling factors 1 or 2; at most 10 blocks in an MCU', () => {
    expect(parse(jpeg({ components: [{ id: 1, h: 2, v: 2, tq: 0 }, { id: 2, h: 2, v: 1, tq: 1 }, { id: 3, h: 1, v: 2, tq: 1 }] })).components).toHaveLength(3);
    const twelve = jpeg({ components: [{ id: 1, h: 2, v: 2, tq: 0 }, { id: 2, h: 2, v: 2, tq: 1 }, { id: 3, h: 2, v: 2, tq: 1 }] });
    expect(expectThrows(() => parse(twelve), 'UNSUPPORTED').details.reason).toBe('sampling');
  });

  it('the restart interval: any value from 1 to 65,535', () => {
    expect(parse(jpeg({ width: 64, height: 48, restartInterval: 65_535 })).restartMarkers).toBe(0);
    expect(parse(jpeg({ width: 64, height: 48, restartInterval: 11 })).restartMarkers).toBe(1);
    expect(parse(jpeg({ width: 64, height: 48, restartInterval: 12 })).restartMarkers).toBe(0);
    expect(parse(jpeg({ width: 64, height: 48, after: [dri(0)] })).restartInterval).toBe(0);
  });

  it(`trailing bytes: ${MAX_TRAILING_BYTES} after EOI, and not one more`, () => {
    expect(MAX_TRAILING_BYTES).toBe(16);
    for (const n of [0, 3, 16]) {
      const bytes = jpeg({ trailing: Array.from({ length: n }, (_, k) => (k * 37) & 0xff) });
      expect(parse(bytes).entropyEnd).toBe(bytes.length - n - 2);
    }
    const error = expectThrows(() => parse(jpeg({ trailing: new Array<number>(17).fill(0x51) })), 'DAMAGED');
    expect(error.details.reason).toBe('trailing-data');
  });

  it('one SOF0 and one SOS', () => {
    expect(expectThrows(() => parse(jpeg({ after: [sof(16, 16, YCC_420)] })), 'DAMAGED').details.reason).toBe('second-frame');
    const twoScans = concat(jpeg().subarray(0, -2), segment(0xda, [1, 1, 0, 0, 63, 0]), [1], EOI);
    expect(expectThrows(() => parse(twoScans), 'UNSUPPORTED').details.reason).toBe('scans');
  });
});
