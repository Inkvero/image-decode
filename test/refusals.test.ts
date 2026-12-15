// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { decodeJpegLuma, type ImageDecodeErrorCode } from '../src/index.ts';
import { decodableJpeg } from './support/encode.ts';
import {
  acTable,
  adobe,
  AC_SYMBOLS,
  concat,
  countsAt,
  dcTable,
  dht,
  dqt,
  dri,
  EOI,
  GREY,
  huffmanTable,
  jfif,
  jpeg,
  scanData,
  segment,
  sof,
  SOI,
  sos,
  YCC_420,
  type Bytes,
} from './support/jpeg.ts';
import { guarded, parse } from './support/parse.ts';
import { expectThrows } from './support/tools.ts';

const TABLES = [dqt(0), dqt(1), dht(dcTable(0), acTable(0), dcTable(1), acTable(1))];
const GREY_SCAN = sos([{ id: 1, td: 0, ta: 0 }]);

/** A grey 8 x 8 file with `segments` between SOI and the tables. */
const greyWith = (...segments: Bytes[]): Uint8Array => concat(SOI, ...segments, ...TABLES, sof(8, 8, GREY), GREY_SCAN, [0x2a], EOI);

/** The bytes of SOI followed by `rest`. */
const after = (...rest: Bytes[]): Uint8Array => concat(SOI, ...rest);

type Case = [name: string, bytes: Uint8Array, code: ImageDecodeErrorCode, reason: string | undefined, offset?: number];

const cases: Case[] = [
  ['empty input', new Uint8Array(0), 'NOT_JPEG', undefined],
  ['one byte', new Uint8Array([0xff]), 'NOT_JPEG', undefined],
  ['no SOI', new Uint8Array([0xff, 0xd9, 0xff, 0xd8]), 'NOT_JPEG', undefined],
  ['a PNG signature', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'NOT_JPEG', undefined],
  ['bytes before SOI', concat([0], jpeg()), 'NOT_JPEG', undefined],

  // Processes other than baseline, refused by name at their marker.
  ['SOF1 (extended, 8-bit)', after(sof(8, 8, GREY, 8, 0xc1)), 'UNSUPPORTED', 'extended', 2],
  ['SOF1 with 12-bit samples', after(sof(8, 8, GREY, 12, 0xc1)), 'UNSUPPORTED', 'precision', 2],
  ['SOF2 (progressive)', after(jfif(), sof(8, 8, GREY, 8, 0xc2)), 'UNSUPPORTED', 'progressive', 20],
  ['SOF3 (lossless)', after(sof(8, 8, GREY, 8, 0xc3)), 'UNSUPPORTED', 'lossless', 2],
  ['SOF5 (hierarchical)', after(sof(8, 8, GREY, 8, 0xc5)), 'UNSUPPORTED', 'hierarchical', 2],
  ['SOF6', after(sof(8, 8, GREY, 8, 0xc6)), 'UNSUPPORTED', 'hierarchical', 2],
  ['SOF7', after(sof(8, 8, GREY, 8, 0xc7)), 'UNSUPPORTED', 'hierarchical', 2],
  ['JPG', after(segment(0xc8, [])), 'UNSUPPORTED', 'marker', 2],
  ['SOF9 (arithmetic)', after(sof(8, 8, GREY, 8, 0xc9)), 'UNSUPPORTED', 'arithmetic', 2],
  ['SOF10', after(sof(8, 8, GREY, 8, 0xca)), 'UNSUPPORTED', 'arithmetic', 2],
  ['SOF11', after(sof(8, 8, GREY, 8, 0xcb)), 'UNSUPPORTED', 'arithmetic', 2],
  ['DAC', after(segment(0xcc, [0, 0x10])), 'UNSUPPORTED', 'arithmetic', 2],
  ['SOF13', after(sof(8, 8, GREY, 8, 0xcd)), 'UNSUPPORTED', 'hierarchical', 2],
  ['SOF14', after(sof(8, 8, GREY, 8, 0xce)), 'UNSUPPORTED', 'hierarchical', 2],
  ['SOF15', after(sof(8, 8, GREY, 8, 0xcf)), 'UNSUPPORTED', 'hierarchical', 2],
  ['DNL', after(segment(0xdc, [0, 8])), 'UNSUPPORTED', 'marker', 2],
  ['DHP', after(segment(0xde, [8, 0, 8, 0, 8, 1, 1, 0x11, 0])), 'UNSUPPORTED', 'hierarchical', 2],
  ['EXP', after(segment(0xdf, [0x11])), 'UNSUPPORTED', 'hierarchical', 2],
  ['JPG0', after(segment(0xf0, [])), 'UNSUPPORTED', 'marker', 2],
  ['JPG13', after(segment(0xfd, [])), 'UNSUPPORTED', 'marker', 2],
  ['TEM', after([0xff, 0x01]), 'UNSUPPORTED', 'marker', 2],
  ['a reserved marker', after(segment(0x02, [])), 'UNSUPPORTED', 'marker', 2],
  ['a reserved marker (BF)', after(segment(0xbf, [])), 'UNSUPPORTED', 'marker', 2],
  ['a 16-bit quantisation table', greyWith(dqt(2, 1, 1)), 'UNSUPPORTED', 'precision', 6],
  ['12-bit samples in SOF0', after(sof(8, 8, GREY, 12)), 'UNSUPPORTED', 'precision', 6],

  // Components and sampling.
  ['2 components', after(sof(8, 8, [{ id: 1, h: 1, v: 1, tq: 0 }, { id: 2, h: 1, v: 1, tq: 0 }])), 'UNSUPPORTED', 'components', 11],
  ['4 components (CMYK)', after(sof(8, 8, [1, 2, 3, 4].map((id) => ({ id, h: 1, v: 1, tq: 0 })))), 'UNSUPPORTED', 'components', 11],
  ['sampling factor 3', after(sof(8, 8, [{ id: 1, h: 3, v: 1, tq: 0 }])), 'UNSUPPORTED', 'sampling', 13],
  ['sampling factor 4', after(sof(8, 8, [{ id: 1, h: 1, v: 4, tq: 0 }])), 'UNSUPPORTED', 'sampling', 13],
  ['sampling factor 0', after(sof(8, 8, [{ id: 1, h: 0, v: 1, tq: 0 }])), 'UNSUPPORTED', 'sampling', 13],
  ['chroma sampled more densely than luma (horizontally)', after(sof(8, 8, [{ id: 1, h: 1, v: 1, tq: 0 }, { id: 2, h: 2, v: 1, tq: 0 }, { id: 3, h: 1, v: 1, tq: 0 }])), 'UNSUPPORTED', 'sampling', 6],
  ['chroma sampled more densely than luma (vertically)', after(sof(8, 8, [{ id: 1, h: 2, v: 1, tq: 0 }, { id: 2, h: 1, v: 2, tq: 0 }, { id: 3, h: 1, v: 1, tq: 0 }])), 'UNSUPPORTED', 'sampling', 6],
  ['a JFIF segment of major version 3', after(segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 3, 1, 0, 0, 1, 0, 1, 0, 0])), 'UNSUPPORTED', 'jfif-version', 2],
  ['a JFIF segment of major version 2', after(segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 2, 1, 0, 0, 1, 0, 1, 0, 0])), 'UNSUPPORTED', 'jfif-version', 2],
  ['a JFIF segment of major version 0', greyWith(segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0])), 'UNSUPPORTED', 'jfif-version', 2],
  ['12 blocks in one MCU', after(sof(8, 8, [1, 2, 3].map((id) => ({ id, h: 2, v: 2, tq: 0 })))), 'UNSUPPORTED', 'sampling', 6],
  ['an Adobe segment with 3 components (transform 1)', jpeg({ before: [adobe(1)] }), 'UNSUPPORTED', 'color-transform'],
  ['an Adobe segment with 3 components (transform 0)', jpeg({ before: [adobe(0)], jfif: false }), 'UNSUPPORTED', 'color-transform'],
  ['an Adobe segment after the frame header', jpeg({ after: [adobe(1)] }), 'UNSUPPORTED', 'color-transform'],
  ['component ids R, G, B', jpeg({ components: YCC_420.map((c, k) => ({ ...c, id: [0x52, 0x47, 0x42][k]! })) }), 'UNSUPPORTED', 'color-transform'],
  ['ids other than 1, 2, 3 without JFIF', jpeg({ components: YCC_420.map((c, k) => ({ ...c, id: k })), jfif: false }), 'UNSUPPORTED', 'color-transform'],
  ['a short JFIF segment does not count as JFIF', jpeg({ components: YCC_420.map((c, k) => ({ ...c, id: k })), jfif: false, before: [segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0])] }), 'UNSUPPORTED', 'color-transform'],

  // Scans.
  ['a scan that holds only some components', concat(SOI, jfif(), ...TABLES, sof(16, 16, YCC_420), sos([{ id: 1, td: 0, ta: 0 }]), [0x2a], EOI), 'UNSUPPORTED', 'scans'],
  ['a second scan', concat(SOI, ...TABLES, sof(8, 8, GREY), GREY_SCAN, [0x2a], GREY_SCAN, [0x2a], EOI), 'UNSUPPORTED', 'scans'],

  // The structure of the file.
  ['SOI only', after(), 'DAMAGED', 'truncated', 2],
  ['a cut marker', after([0xff]), 'DAMAGED', 'truncated', 3],
  ['a cut segment length', after([0xff, 0xdb, 0x00]), 'DAMAGED', 'truncated', 4],
  ['a segment longer than the file', after([0xff, 0xe0, 0x00, 0x10, 1, 2]), 'DAMAGED', 'truncated', 8],
  ['a segment length below 2', after([0xff, 0xe0, 0x00, 0x01]), 'DAMAGED', 'segment-length', 4],
  ['a segment length of 0', after([0xff, 0xfe, 0x00, 0x00]), 'DAMAGED', 'segment-length', 4],
  ['a byte where a marker must start', after([0x00, 0xff, 0xd9]), 'DAMAGED', 'expected-marker', 2],
  ['garbage between segments', concat(SOI, jfif(), [0x12], dqt(0)), 'DAMAGED', 'expected-marker', 20],
  ['a second SOI', after(SOI), 'DAMAGED', 'unexpected-marker', 2],
  ['RST outside the scan data', after([0xff, 0xd3]), 'DAMAGED', 'unexpected-marker', 2],
  ['FF 00 outside the scan data', after([0xff, 0x00]), 'DAMAGED', 'unexpected-marker', 2],
  ['EOI before any scan', after(jfif(), EOI), 'DAMAGED', 'no-scan', 20],
  ['a second SOF0', concat(SOI, sof(8, 8, GREY), sof(8, 8, GREY)), 'DAMAGED', 'second-frame', 15],
  ['SOS before SOF0', concat(SOI, ...TABLES, GREY_SCAN), 'DAMAGED', 'scan-before-frame'],
  ['a DRI segment of the wrong length', after(segment(0xdd, [0, 1, 0])), 'DAMAGED', 'segment-length', 4],
  ['a DQT segment without a table', after(segment(0xdb, [])), 'DAMAGED', 'segment-length', 4],
  ['a DQT table cut short', after(segment(0xdb, [0, ...new Array<number>(63).fill(1)])), 'DAMAGED', 'segment-length', 6],
  ['a DQT table number 4', after(dqt(4)), 'DAMAGED', 'table-id', 6],
  ['a DQT precision of 2', after(dqt(0, 1, 2)), 'DAMAGED', 'quantization-table', 6],
  ['a quantisation value of 0', after(dqt(0, 0)), 'DAMAGED', 'quantization-table', 7],
  ['a DHT segment without a table', after(segment(0xc4, [])), 'DAMAGED', 'segment-length', 4],
  ['a DHT table cut in its counts', after(segment(0xc4, [0x00, 0, 1])), 'DAMAGED', 'segment-length', 6],
  ['a DHT table cut in its symbols', after(segment(0xc4, huffmanTable(0, 0, countsAt(4, 12), [0, 1, 2]))), 'DAMAGED', 'segment-length', 6],
  ['a DHT table of class 2', after(dht(huffmanTable(2, 0, countsAt(4, 1), [0]))), 'DAMAGED', 'table-id', 6],
  ['a DHT table number 4', after(dht(huffmanTable(0, 4, countsAt(4, 1), [0]))), 'DAMAGED', 'table-id', 6],
  ['a Huffman table without codes', after(dht(huffmanTable(0, 0, countsAt(4, 0), []))), 'DAMAGED', 'huffman-table', 6],
  ['more than 256 codes', after(dht(huffmanTable(1, 0, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 2], new Array<number>(257).fill(1)))), 'DAMAGED', 'huffman-table', 6],
  ['an over-full code (3 codes of 1 bit)', after(dht(huffmanTable(0, 0, countsAt(1, 3), [0, 1, 2]))), 'DAMAGED', 'huffman-table', 6],
  ['a full code that uses the all-ones code (2 codes of 1 bit)', after(dht(huffmanTable(0, 0, countsAt(1, 2), [0, 1]))), 'DAMAGED', 'huffman-table', 6],
  ['codes that use the all-ones code only at 16 bits', after(dht(huffmanTable(1, 0, [...new Array<number>(15).fill(1), 2], AC_SYMBOLS.slice(0, 17)))), 'DAMAGED', 'huffman-table', 6],
  ['a DC symbol above 11', after(dht(huffmanTable(0, 0, countsAt(4, 1), [12]))), 'DAMAGED', 'huffman-table', 6],
  ['an AC symbol of size 11', after(dht(huffmanTable(1, 0, countsAt(4, 1), [0x0b]))), 'DAMAGED', 'huffman-table', 6],
  ['an AC symbol of size 0 that is neither EOB nor ZRL', after(dht(huffmanTable(1, 0, countsAt(4, 1), [0x10]))), 'DAMAGED', 'huffman-table', 6],
  ['an SOF0 segment too short for its header', after(segment(0xc0, [8, 0, 8, 0, 8])), 'DAMAGED', 'segment-length', 4],
  ['an SOF0 length that does not fit its components', after(segment(0xc0, [8, 0, 8, 0, 8, 1, 1, 0x11])), 'DAMAGED', 'segment-length', 4],
  ['width 0', after(sof(0, 8, GREY)), 'DAMAGED', 'frame-header', 7],
  ['height 0 (a height given later by DNL)', after(sof(8, 0, GREY)), 'DAMAGED', 'frame-header', 7],
  ['no components', after(segment(0xc0, [8, 0, 8, 0, 8, 0])), 'DAMAGED', 'frame-header', 11],
  ['a component id used twice', after(sof(8, 8, YCC_420.map((c) => ({ ...c, id: 1 })))), 'DAMAGED', 'frame-header', 15],
  ['a component quantisation table number 4', after(sof(8, 8, [{ id: 1, h: 1, v: 1, tq: 4 }])), 'DAMAGED', 'table-id', 14],
  ['an SOS length that does not fit its components', concat(SOI, ...TABLES, sof(8, 8, GREY), segment(0xda, [1, 1, 0, 0, 63])), 'DAMAGED', 'segment-length'],
  ['an SOS without components', concat(SOI, ...TABLES, sof(8, 8, GREY), segment(0xda, [0, 0, 63, 0])), 'DAMAGED', 'scan-components'],
  ['a scan component the frame does not have', concat(SOI, ...TABLES, sof(8, 8, GREY), sos([{ id: 2, td: 0, ta: 0 }]), [0x2a], EOI), 'DAMAGED', 'scan-components'],
  ['scan components out of frame order', concat(SOI, jfif(), ...TABLES, sof(16, 16, YCC_420), sos([{ id: 2, td: 1, ta: 1 }, { id: 1, td: 0, ta: 0 }, { id: 3, td: 1, ta: 1 }]), [0x2a], EOI), 'DAMAGED', 'scan-components'],
  ['a scan Huffman table number 4', concat(SOI, ...TABLES, sof(8, 8, GREY), sos([{ id: 1, td: 4, ta: 0 }]), [0x2a], EOI), 'DAMAGED', 'table-id'],
  ['a missing DC table', concat(SOI, ...TABLES, sof(8, 8, GREY), sos([{ id: 1, td: 2, ta: 0 }]), [0x2a], EOI), 'DAMAGED', 'missing-table'],
  ['a missing AC table', concat(SOI, ...TABLES, sof(8, 8, GREY), sos([{ id: 1, td: 0, ta: 3 }]), [0x2a], EOI), 'DAMAGED', 'missing-table'],
  ['a missing quantisation table', concat(SOI, ...TABLES, sof(8, 8, [{ id: 1, h: 1, v: 1, tq: 2 }]), GREY_SCAN, [0x2a], EOI), 'DAMAGED', 'missing-table'],
  ['a progressive spectral selection in a baseline scan', concat(SOI, ...TABLES, sof(8, 8, GREY), sos([{ id: 1, td: 0, ta: 0 }], 0, 0), [0x2a], EOI), 'DAMAGED', 'scan-parameters'],
  ['a successive approximation in a baseline scan', concat(SOI, ...TABLES, sof(8, 8, GREY), sos([{ id: 1, td: 0, ta: 0 }], 0, 63, 0x01), [0x2a], EOI), 'DAMAGED', 'scan-parameters'],

  // The scan data.
  ['no scan data', concat(SOI, ...TABLES, sof(8, 8, GREY), GREY_SCAN, EOI), 'DAMAGED', 'entropy-data'],
  ['scan data cut off (no EOI)', concat(SOI, ...TABLES, sof(8, 8, GREY), GREY_SCAN, [1, 2, 3]), 'DAMAGED', 'truncated'],
  ['scan data cut off after FF', concat(SOI, ...TABLES, sof(8, 8, GREY), GREY_SCAN, [1, 2, 0xff]), 'DAMAGED', 'truncated'],
  ['scan data cut off in fill bytes', concat(SOI, ...TABLES, sof(8, 8, GREY), GREY_SCAN, [1, 0xff, 0xff, 0xff]), 'DAMAGED', 'truncated'],
  ['fill bytes before a stuffed zero', jpeg({ data: [1, 0xff, 0xff, 0x00, 2] }), 'DAMAGED', 'entropy-data'],
  ['a marker other than EOI after the scan data', concat(SOI, ...TABLES, sof(8, 8, GREY), GREY_SCAN, [0x2a], dqt(0), EOI), 'DAMAGED', 'marker-after-scan'],
  ['an APP segment after the scan data', concat(SOI, ...TABLES, sof(8, 8, GREY), GREY_SCAN, [0x2a], segment(0xe1, []), EOI), 'DAMAGED', 'marker-after-scan'],
  ['SOI inside the scan data', concat(SOI, ...TABLES, sof(8, 8, GREY), GREY_SCAN, [0x2a], SOI), 'DAMAGED', 'marker-after-scan'],
  ['restart markers out of order', jpeg({ width: 64, height: 48, restartInterval: 1, data: scanData(12, 1, (k) => (k === 3 ? 0xd5 : 0xd0 + (k % 8))) }), 'DAMAGED', 'restart-order'],
  ['restart markers that start at RST1', jpeg({ width: 64, height: 48, restartInterval: 1, data: scanData(12, 1, (k) => 0xd1 + (k % 7)) }), 'DAMAGED', 'restart-order'],
  ['a restart marker too few', jpeg({ width: 64, height: 48, restartInterval: 1, data: scanData(11, 1) }), 'DAMAGED', 'restart-count'],
  ['a restart marker too many', jpeg({ width: 64, height: 48, restartInterval: 1, data: scanData(13, 1) }), 'DAMAGED', 'restart-count'],
  ['a restart marker without a restart interval', jpeg({ data: [1, 0xff, 0xd0, 2] }), 'DAMAGED', 'restart-count'],
  ['an empty restart interval', jpeg({ width: 64, height: 48, restartInterval: 6, data: [1, 0xff, 0xd0] }), 'DAMAGED', 'entropy-data'],
  ['an empty first restart interval', jpeg({ width: 64, height: 48, restartInterval: 6, data: [0xff, 0xd0, 1] }), 'DAMAGED', 'entropy-data'],
  ['an interval set by DRI 0 after a DRI 5', jpeg({ width: 64, height: 48, restartInterval: 5, after: [dri(0)] }), 'DAMAGED', 'restart-count'],
  ['17 bytes after EOI', jpeg({ trailing: new Array<number>(17).fill(0) }), 'DAMAGED', 'trailing-data'],
  ['an appended payload that is not a JPEG', concat(jpeg(), new Array<number>(100).fill(0x51)), 'DAMAGED', 'trailing-data', jpeg().length],
];

describe('the marker parser refuses, by name', () => {
  it.each(cases)('%s', (_name, bytes, code, reason, offset) => {
    const error = expectThrows(() => parse(guarded(bytes)), code);
    if (reason === undefined) expect(error.details.reason).toBeUndefined();
    else expect(error.details.reason).toBe(reason);
    if (offset !== undefined) expect(error.details.offset).toBe(offset);
    // Details hold fixed words and numbers only.
    for (const value of Object.values(error.details)) expect(['string', 'number']).toContain(typeof value);
  });

  it('names a reason for every marker that is not on the accepted list', () => {
    const accepted = new Set([0xc0, 0xc4, 0xda, 0xdb, 0xdd, 0xfe, ...Array.from({ length: 16 }, (_, k) => 0xe0 + k)]);
    const standalone = new Set([0x00, 0xd8, 0xd9, 0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xff]);
    for (let m = 0; m < 0x100; m += 1) {
      if (accepted.has(m) || standalone.has(m)) continue;
      const error = expectThrows(() => parse(after(segment(m, [8, 0, 8, 0, 8, 1, 1, 0x11, 0]))), 'UNSUPPORTED');
      expect(error.details.offset, m.toString(16)).toBe(2);
    }
  });
});

describe('a second image after EOI', () => {
  it('is accepted by the parser, which ends the first image at its own EOI', () => {
    const first = jpeg();
    expect(parse(guarded(concat(first, jpeg()))).entropyEnd).toBe(first.length - 2);
  });

  it('gives the luma of the file cut at the first EOI', async () => {
    const first = decodableJpeg({ seed: 5 });
    const cut = await decodeJpegLuma(first);
    expect(await decodeJpegLuma(concat(first, decodableJpeg({ seed: 6 })))).toEqual(cut);
  });
});
