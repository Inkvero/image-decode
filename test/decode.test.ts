// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { decodeLuma } from '../src/decode.ts';
import { inverseDct, ZIGZAG } from '../src/idct.ts';
import { decodeJpegLuma, type LumaImage } from '../src/index.ts';
import { DEFAULT_LIMITS, MAX_BLOCK_ENERGY } from '../src/limits.ts';
import { runSync, Work } from '../src/work.ts';
import { BitWriter, intervals } from './support/encode.ts';
import { acTable, concat, countsAt, dcTable, dht, dqt, dri, EOI, GREY, huffmanTable, jfif, jpeg, segment, sof, SOI, sos, scanOf, type Component, YCC_420, YCC_422 } from './support/jpeg.ts';
import { guarded, OutOfBounds, parse } from './support/parse.ts';
import { expectCode } from './support/tools.ts';

const decode = (bytes: Uint8Array): Promise<LumaImage> => decodeJpegLuma(bytes);

/** The value of a flat block whose dequantised DC is `dc`, as the integer transform rounds it. */
const flat = (dc: number): number => Math.min(255, Math.max(0, ((dc + 4) >> 3) + 128));

/** The samples of a block by the defining formula of the inverse DCT (T.81 A.3.3), in floating point. */
function reference(coefficients: number[]): number[] {
  const out: number[] = [];
  const cu = (u: number): number => (u === 0 ? Math.SQRT1_2 : 1);
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      let sum = 0;
      for (let v = 0; v < 8; v += 1) {
        for (let u = 0; u < 8; u += 1) {
          sum += cu(u) * cu(v) * coefficients[v * 8 + u]! * Math.cos(((2 * x + 1) * u * Math.PI) / 16) * Math.cos(((2 * y + 1) * v * Math.PI) / 16);
        }
      }
      out.push(Math.min(255, Math.max(0, Math.round(sum / 4 + 128))));
    }
  }
  return out;
}

/** A grey file with quantisation value `q` everywhere and the given scan data. */
const greyFile = (width: number, height: number, data: number[], q = 1, restartInterval = 0): Uint8Array =>
  concat(SOI, jfif(), dqt(0, q), dht(dcTable(0), acTable(0)), ...(restartInterval > 0 ? [dri(restartInterval)] : []), sof(width, height, GREY), sos([{ id: 1, td: 0, ta: 0 }]), data, EOI);

describe('the inverse DCT', () => {
  it('agrees with the defining formula within 1 on random blocks', () => {
    let seed = 7;
    const next = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const block = new Int32Array(64);
    const ws = new Int32Array(64);
    const out = new Uint8Array(64);
    for (let n = 0; n < 2_000; n += 1) {
      block.fill(0);
      const used = 1 + Math.floor(next() * 20);
      for (let k = 0; k < used; k += 1) block[ZIGZAG[Math.floor(next() * (k === 0 ? 1 : 64))]!] = Math.round((next() - 0.5) * (k === 0 ? 1600 : 300));
      inverseDct(block, ws, out, 0, 8, 8, 8);
      const expected = reference([...block]);
      for (let i = 0; i < 64; i += 1) expect(Math.abs(out[i]! - expected[i]!), `block ${n} sample ${i}`).toBeLessThanOrEqual(1);
    }
  });

  it('writes only the top-left part of a block when asked', () => {
    const block = new Int32Array(64);
    block[0] = 80;
    const out = new Uint8Array(64).fill(7);
    inverseDct(block, new Int32Array(64), out, 0, 8, 3, 2);
    expect([...out.subarray(0, 3)]).toEqual([138, 138, 138]);
    expect(out[3]).toBe(7);
    expect([...out.subarray(8, 11)]).toEqual([138, 138, 138]);
    expect(out[16]).toBe(7);
  });
});

describe('decoding', () => {
  it('decodes flat blocks from their DC terms, rounded and clamped', async () => {
    for (const [diff, value] of [
      [0, 128],
      [80, 138],
      [-80, 118],
      [3, 128],
      [4, 129],
      [-1024, 0],
      [1016, 255],
      [2047, 255],
    ] as const) {
      const image = await decode(greyFile(8, 8, new BitWriter().block(diff).bytes()));
      expect(image.width).toBe(8);
      expect(image.data).toEqual(new Uint8Array(64).fill(value));
      expect(flat(diff)).toBe(value);
    }
  });

  it('predicts each DC term from the one before it', async () => {
    const image = await decode(greyFile(24, 8, new BitWriter().block(80).block(80).block(-200).bytes()));
    expect([image.data[0], image.data[8], image.data[16]]).toEqual([flat(80), flat(160), flat(-40)]);
  });

  it('dequantises with the table, in zigzag order', async () => {
    const quant = segment(0xdb, [0, 5, 3, ...new Array<number>(62).fill(1)]);
    const data = new BitWriter().block(16, [[0, 10]]).bytes();
    const bytes = concat(SOI, jfif(), quant, dht(dcTable(0), acTable(0)), sof(8, 8, GREY), sos([{ id: 1, td: 0, ta: 0 }]), data, EOI);
    const coefficients = new Array<number>(64).fill(0);
    coefficients[0] = 80;
    coefficients[1] = 30;
    const expected = reference(coefficients);
    const image = await decode(bytes);
    for (let i = 0; i < 64; i += 1) expect(Math.abs(image.data[i]! - expected[i]!)).toBeLessThanOrEqual(1);
    expect(image.data[0]).toBeGreaterThan(image.data[7]!);
  });

  it('places a coefficient after a run of zeros, after ZRL, and at position 63 without EOB', async () => {
    for (const ac of [
      [[4, -7]],
      [[20, 9]],
      [[3, 2], [40, -3]],
      [[62, 11]],
    ] as [number, number][][]) {
      const image = await decode(greyFile(8, 8, new BitWriter().block(40, ac).bytes()));
      const coefficients = new Array<number>(64).fill(0);
      coefficients[0] = 40;
      let k = 0;
      for (const [run, value] of ac) {
        k += run + 1;
        coefficients[ZIGZAG[k]!] = value;
      }
      const expected = reference(coefficients);
      for (let i = 0; i < 64; i += 1) expect(Math.abs(image.data[i]! - expected[i]!), `${JSON.stringify(ac)} ${i}`).toBeLessThanOrEqual(1);
    }
  });

  it('accepts a ZRL that ends exactly at the 64th coefficient', async () => {
    const data = new BitWriter().dc(8).zrl().zrl().coefficient(14, 1).zrl().bytes();
    const image = await decode(greyFile(8, 8, data));
    expect(image.data.length).toBe(64);
  });

  it('crops the block grid to the image size, rows top to bottom', async () => {
    const w = new BitWriter();
    for (let k = 0; k < 6; k += 1) w.block(k === 0 ? 8 : 8);
    const image = await decode(greyFile(17, 9, w.bytes()));
    expect(image.width).toBe(17);
    expect(image.height).toBe(9);
    expect(image.data.length).toBe(17 * 9);
    const at = (x: number, y: number): number => image.data[y * 17 + x]!;
    // Block k has DC 8 * (k + 1): blocks 0 to 2 on the first row, 3 to 5 on the second.
    expect([at(0, 0), at(8, 0), at(16, 0), at(0, 8), at(8, 8), at(16, 8)]).toEqual([1, 2, 3, 4, 5, 6].map((k) => flat(8 * k)));
  });

  it('reads luma at its place in each MCU, and drops the chroma blocks (4:2:0, 4:2:2, 4:4:0)', async () => {
    const cases: [Component[], number, number, [number, number][]][] = [
      [YCC_420, 16, 16, [[0, 0], [8, 0], [0, 8], [8, 8]]],
      [YCC_422, 16, 8, [[0, 0], [8, 0]]],
      [[{ id: 1, h: 1, v: 2, tq: 0 }, { id: 2, h: 1, v: 1, tq: 1 }, { id: 3, h: 1, v: 1, tq: 1 }], 8, 16, [[0, 0], [0, 8]]],
    ];
    for (const [components, width, height, places] of cases) {
      const w = new BitWriter();
      places.forEach(() => w.block(80));
      // Chroma blocks with AC terms and large DC steps: decoded, then dropped.
      w.block(500, [[0, 99], [5, -40]]).block(-700, [[62, 1]]);
      const image = await decode(jpeg({ width, height, components, data: w.bytes() }));
      places.forEach(([x, y], k) => expect(image.data[y * width + x], `${width}x${height} block ${k}`).toBe(flat(80 * (k + 1))));
    }
  });

  it('decodes a single component sampled 2 x 2 one block per MCU, in raster order', async () => {
    const w = new BitWriter();
    for (let k = 0; k < 4; k += 1) w.block(16);
    const bytes = jpeg({ width: 16, height: 16, components: [{ id: 1, h: 2, v: 2, tq: 0 }], data: w.bytes() });
    const image = await decode(bytes);
    expect([image.data[0], image.data[8], image.data[8 * 16], image.data[8 * 16 + 8]]).toEqual([flat(16), flat(32), flat(48), flat(64)]);
  });

  it('resets the DC prediction at each restart marker, and accepts fill bytes before it', async () => {
    const part = (): number[] => new BitWriter().block(80).bytes();
    const data = [...part(), 0xff, 0xff, 0xd0, ...part(), 0xff, 0xd1, ...part(), 0xff, 0xff, 0xff, 0xd2, ...part()];
    const image = await decode(greyFile(32, 8, data, 1, 1));
    expect([image.data[0], image.data[8], image.data[16], image.data[24]]).toEqual([flat(80), flat(80), flat(80), flat(80)]);
    // Interval 2 (two blocks per interval): the fourth block continues from the third.
    const two = await decode(greyFile(32, 8, intervals(new BitWriter().block(80).block(80), new BitWriter().block(80).block(80)), 1, 2));
    expect([two.data[0], two.data[8], two.data[16], two.data[24]]).toEqual([flat(80), flat(160), flat(80), flat(160)]);
  });

  it('ignores the value of the padding bits', async () => {
    for (const pad of [0, 1] as const) {
      const image = await decode(greyFile(8, 8, new BitWriter().block(80).bytes(pad)));
      expect(image.data[0]).toBe(flat(80));
    }
  });

  it('reads a stuffed FF 00 as the data byte FF', async () => {
    // 12 bits of an empty block, then DC category 8 (1000) and the value 255 (11111111): the third byte is FF.
    const w = new BitWriter().block(0).dc(255).eob();
    const data = w.bytes();
    expect(data.indexOf(0xff)).toBe(2);
    expect(data[3]).toBe(0x00);
    const image = await decode(greyFile(16, 8, data));
    expect(image.data[8]).toBe(flat(255));
  });

  it('decodes Huffman codes longer than the 9-bit lookup', async () => {
    const dc = huffmanTable(0, 0, [...new Array<number>(11).fill(1), 1, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const ac = huffmanTable(1, 0, countsAt(16, 2), [0x00, 0x01]);
    // DC category 11 is the 12-bit code 111111111110, then 11 value bits; EOB is the 16-bit code of all zeros.
    const w = new BitWriter().write(0b111111111110, 12).value(1100, 11).write(0, 16).write(0b111111111110, 12).value(-1100, 11).write(0, 16);
    const bytes = concat(SOI, dqt(0), dht(dc, ac), sof(16, 8, GREY), sos([{ id: 1, td: 0, ta: 0 }]), w.bytes(), EOI);
    const image = await decode(bytes);
    expect([image.data[0], image.data[8]]).toEqual([flat(1100), flat(0)]);
  });
});

describe('damaged scan data ends in DAMAGED, with a name', () => {
  type Case = [name: string, bytes: Uint8Array, reason: string];
  const oneCode = huffmanTable(0, 0, countsAt(1, 1), [0]);
  const eobOnly = huffmanTable(1, 0, countsAt(1, 1), [0x00]);
  const incomplete = (data: number[]): Uint8Array => concat(SOI, dqt(0), dht(oneCode, eobOnly), sof(8, 8, GREY), sos([{ id: 1, td: 0, ta: 0 }]), data, EOI);
  const cases: Case[] = [
    ['a code that is not in the table', incomplete([0xff, 0x00, 0xff, 0x00, 0xff, 0x00]), 'huffman-code'],
    ['a code cut off by the end of the data', incomplete([0x80]), 'scan-underrun'],
    ['a block cut off by the end of the data', greyFile(8, 8, new BitWriter().dc(80).coefficient(0, 5).bytes()), 'scan-underrun'],
    ['the last block missing', greyFile(16, 8, new BitWriter().block(8).bytes()), 'scan-underrun'],
    ['a coefficient past the 64th', greyFile(8, 8, new BitWriter().dc(8).zrl().zrl().zrl().coefficient(15, 1).bytes()), 'coefficient-overrun'],
    ['a ZRL past the 64th coefficient', greyFile(8, 8, new BitWriter().dc(8).zrl().zrl().zrl().zrl().bytes()), 'coefficient-overrun'],
    ['a coefficient past the 64th in a chroma block', jpeg({ data: new BitWriter().block(1).block(1).block(1).block(1).dc(0).zrl().zrl().zrl().zrl().bytes() }), 'coefficient-overrun'],
    ['a whole byte left after the last block', greyFile(8, 8, [...new BitWriter().block(8).bytes(), 0x12]), 'scan-overrun'],
    ['a stuffed FF left after the last block', greyFile(8, 8, [...new BitWriter().block(8).bytes(), 0xff, 0x00]), 'scan-overrun'],
    ['a whole byte left before a restart marker', greyFile(16, 8, [...new BitWriter().block(8).bytes(), 0x00, 0xff, 0xd0, ...new BitWriter().block(8).bytes()], 1, 1), 'scan-overrun'],
    ['a restart marker before its interval is complete', greyFile(24, 8, intervals(new BitWriter().block(8), new BitWriter().block(8)), 1, 2), 'scan-underrun'],
    ['too much energy in a luma block (DC)', greyFile(8, 8, new BitWriter().block(12).bytes(), 255), 'coefficient-range'],
    ['too much energy in a luma block (AC)', greyFile(8, 8, new BitWriter().block(0, [[0, 1000], [0, 1000], [0, 1000]]).bytes(), 2), 'coefficient-range'],
  ];
  it.each(cases)('%s', async (_name, bytes, reason) => {
    const error = await expectCode(decode(bytes), 'DAMAGED');
    expect(error.details.reason).toBe(reason);
    expect(typeof error.details.offset).toBe('number');
  });

  it(`accepts a luma block at the energy bound (${MAX_BLOCK_ENERGY}) and refuses one past it`, async () => {
    expect(MAX_BLOCK_ENERGY).toBe(2896 * 2896);
    const at = await decode(greyFile(16, 8, new BitWriter().block(2047).block(849).bytes()));
    expect(at.data[8]).toBe(255);
    const over = await expectCode(decode(greyFile(16, 8, new BitWriter().block(2047).block(850).bytes())), 'DAMAGED');
    expect(over.details.reason).toBe('coefficient-range');
    const negative = await expectCode(decode(greyFile(16, 8, new BitWriter().block(-2047).block(-850).bytes())), 'DAMAGED');
    expect(negative.details.reason).toBe('coefficient-range');
  });

  it('does not bound the energy of chroma blocks, which are not reconstructed', async () => {
    const w = new BitWriter().block(1).block(1).block(1).block(1).block(2047, [[0, 1000]]).block(2047, [[0, -1000]]);
    const bytes = concat(SOI, jfif(), dqt(0), dqt(1, 255), dht(dcTable(0), acTable(0), dcTable(1), acTable(1)), sof(16, 16, YCC_420), sos(scanOf(YCC_420)), w.bytes(), EOI);
    expect((await decode(bytes)).data[0]).toBe(flat(1));
  });
});

describe('the decoder reads only the scan data', () => {
  it('never reads outside [entropyStart, entropyEnd)', () => {
    const files = [
      greyFile(17, 9, (() => {
        const w = new BitWriter();
        for (let k = 0; k < 6; k += 1) w.block(k * 3, [[k, 5]]);
        return w.bytes();
      })()),
      greyFile(32, 8, [...new BitWriter().block(80).bytes(), 0xff, 0xff, 0xd0, ...new BitWriter().block(255).bytes(), 0xff, 0xd1, ...new BitWriter().block(80).bytes(), 0xff, 0xd2, ...new BitWriter().block(-3, [[2, 7]]).bytes()], 1, 1),
      jpeg({ data: new BitWriter().block(1).block(1).block(1).block(1).block(2, [[0, 3]]).block(2).bytes() }),
    ];
    for (const bytes of files) {
      const frame = parse(bytes);
      const window = new Proxy(bytes, {
        get(target, key) {
          if (key === 'length') return target.length;
          const index = Number(key);
          if (typeof key !== 'string' || !Number.isInteger(index) || index < frame.entropyStart || index >= frame.entropyEnd) throw new OutOfBounds(`read of ${String(key)}`);
          return target[index];
        },
      });
      const work = new Work(DEFAULT_LIMITS, undefined);
      expect(runSync(decodeLuma(window, frame, work)).length).toBe(frame.width * frame.height);
    }
    expect(guarded).toBeTypeOf('function');
  });
});

describe('the bounds of the work', () => {
  it('decodes every block once and checks the budget at every MCU row', () => {
    for (const [components, width, height] of [
      [GREY, 100, 60],
      [YCC_420, 100, 60],
      [YCC_422, 100, 60],
    ] as const) {
      const frame = parse(jpeg({ width, height, components }));
      const w = new BitWriter();
      const perMcu = components.reduce((n, c) => n + (components.length > 1 ? c.h * c.v : 1), 0);
      for (let k = 0; k < frame.mcuCount * perMcu; k += 1) w.block(0);
      const bytes = jpeg({ width, height, components, data: w.bytes() });
      const work = new Work(DEFAULT_LIMITS, undefined);
      const parsed = parse(bytes);
      runSync(decodeLuma(bytes, parsed, work));
      expect(work.blocks).toBe(parsed.mcuCount * perMcu);
      expect(work.checkpoints).toBe(parsed.mcuRows);
    }
  });

  it('decodes 40 million pixels with no full-size allocation but the output', async () => {
    // One 1-bit code for DC category 0 and one for EOB: every block is 2 bits, 625,000 blocks in 156,250 bytes.
    const dc = huffmanTable(0, 0, countsAt(1, 1), [0]);
    const ac = huffmanTable(1, 0, countsAt(1, 1), [0x00]);
    const bytes = concat(SOI, dqt(0), dht(dc, ac), sof(20_000, 2_000, GREY), sos([{ id: 1, td: 0, ta: 0 }]), new Uint8Array(156_250), EOI);
    const start = process.memoryUsage().arrayBuffers;
    let peak = 0;
    const timer = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().arrayBuffers - start);
    }, 1);
    let image: LumaImage;
    try {
      image = await decodeJpegLuma(bytes);
    } finally {
      clearInterval(timer);
    }
    peak = Math.max(peak, process.memoryUsage().arrayBuffers - start);
    expect(image.data.length).toBe(40_000_000);
    expect(image.data[0]).toBe(128);
    expect(image.data[39_999_999]).toBe(128);
    // The output (40 MB), the copy of the input (0.16 MB) and small tables: never a second image.
    expect(peak).toBeLessThan(40_000_000 + 2_000_000);
  });
});

describe('the public function', () => {
  it('returns width, height and width x height bytes', async () => {
    const image = await decode(greyFile(8, 8, new BitWriter().block(80).bytes()));
    expect(Object.keys(image).sort()).toEqual(['data', 'height', 'width']);
    expect(image.data).toBeInstanceOf(Uint8Array);
  });

  it('applies the limits before decoding', async () => {
    const error = await expectCode(decodeJpegLuma(greyFile(8, 8, new BitWriter().block(80).bytes()), { limits: { maxPixels: 63 } }), 'LIMIT_EXCEEDED');
    expect(error.details.limit).toBe('maxPixels');
  });
});
