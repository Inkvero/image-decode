// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Further complete JPEG images after the first (a phone camera stores an HDR gain map after the photo): the form
// that is accepted, the luma that comes back, and every shape outside the form, which is refused as `trailing-data`
// at the byte after the first image's `EOI`.

import { decodeJpegLuma, type LumaImage } from '../src/index.ts';
import { decodableJpeg } from './support/encode.ts';
import {
  filler,
  furtherImage,
  FURTHER_KINDS,
  furtherSegments,
  furtherSized,
  furtherWith,
  mpfIndex,
  plain,
  fillRun,
  restarts,
  stuffed,
  withFurther,
  type FurtherKind,
} from './support/further.ts';
import { app, concat, dqt, EOI, GREY, segment, sof, SOI, sos, YCC_420, type Bytes } from './support/jpeg.ts';
import { expectCode } from './support/tools.ts';

const FIRST = decodableJpeg({ width: 40, height: 24, components: YCC_420, restartInterval: 2, seed: 11 });

/** The luma of the first image alone: what any file that starts with it must give. */
const CUT: Promise<LumaImage> = decodeJpegLuma(FIRST);

async function expectAccepted(file: Uint8Array, first: Uint8Array = FIRST): Promise<void> {
  const cut = first === FIRST ? await CUT : await decodeJpegLuma(first);
  expect(file.subarray(0, first.length)).toEqual(first);
  expect(await decodeJpegLuma(file)).toEqual(cut);
}

async function expectRefused(file: Uint8Array, first: Uint8Array = FIRST): Promise<void> {
  const error = await expectCode(decodeJpegLuma(file), 'DAMAGED');
  expect(error.details.reason).toBe('trailing-data');
  expect(error.details.offset).toBe(first.length);
}

/** A further image that is in form: tables, a frame header, a scan header, `FF`-free data. */
const GOOD = (): Uint8Array => furtherImage('grey');
const FRAME = sof(8, 8, GREY);
const SCAN = sos([{ id: 1, td: 0, ta: 0 }]);
const DATA = plain(30);
const image = (...parts: Bytes[]): Uint8Array => concat(SOI, ...parts);

describe('the first image is the only one decoded', () => {
  it('has a first image that decodes on its own', async () => {
    const cut = await CUT;
    expect(cut.width).toBe(40);
    expect(cut.height).toBe(24);
  });

  it.each([1, 2, 8, 15])('accepts %i further images and returns the luma of the first', async (count) => {
    const kinds = FURTHER_KINDS;
    const further = Array.from({ length: count }, (_, k) => furtherImage(kinds[k % kinds.length]!));
    await expectAccepted(withFurther(FIRST, further));
  });

  it.each(FURTHER_KINDS)('accepts a further image of kind %s', async (kind: FurtherKind) => {
    await expectAccepted(withFurther(FIRST, [furtherImage(kind)]));
    await expectAccepted(withFurther(FIRST, [furtherImage(kind), furtherImage('grey')], { after: 16 }));
  });

  it('accepts further images with scan data of every shape the walk goes through', async () => {
    const scans = [plain(5), stuffed(40), restarts(40), fillRun(25), concat([1], restarts(8), stuffed(6), fillRun(3))];
    await expectAccepted(withFurther(FIRST, scans.map((scan) => furtherWith(scan))));
  });

  it('accepts a further image whose scan header is followed at once by EOI (no scan data)', async () => {
    const empty = image(dqt(0), FRAME, SCAN, EOI);
    await expectAccepted(withFurther(FIRST, [empty]));
    await expectAccepted(withFurther(FIRST, [empty, empty, GOOD()], { after: 16 }));
  });

  it.each([1, 100, 70_000])('accepts a run of %i fill bytes before a table marker and before SOS in a further image', async (run) => {
    const fill = new Uint8Array(run).fill(0xff);
    await expectAccepted(withFurther(FIRST, [image(fill, dqt(0), fill, FRAME, fill, SCAN, DATA, EOI)]));
    await expectAccepted(withFurther(FIRST, [image(dqt(0), FRAME, SCAN, DATA, fill, dqt(1), fill, SCAN, DATA, EOI), GOOD()], { after: 16 }));
  });

  it('accepts a further image of 256 markers and refuses one of 257 (the count of a further image)', async () => {
    await expectAccepted(withFurther(FIRST, [furtherSegments(256)]));
    await expectRefused(withFurther(FIRST, [furtherSegments(257)]));
    await expectAccepted(withFurther(FIRST, Array.from({ length: 15 }, () => furtherSegments(256))));
  });

  it('accepts tables and a next scan between scans, and every skipped segment kind', async () => {
    const skipped = [app(1, 10), app('COM', 3), segment(0xdd, [0, 4]), segment(0xcc, [0, 0x10]), dqt(2), segment(0xc4, plain(5)), segment(0xfe, [])];
    await expectAccepted(withFurther(FIRST, [image(...skipped, FRAME, SCAN, DATA, dqt(1), SCAN, DATA, ...skipped, SCAN, DATA, EOI)]));
  });
});

describe('the bytes after the last image', () => {
  it.each(Array.from({ length: 17 }, (_, n) => n))('accepts %i bytes of any value after the first image alone', async (n) => {
    const values = Uint8Array.from({ length: n }, (_, k) => (k % 2 === 0 ? 0xff : 0xd8 + (k % 3)));
    await expectAccepted(concat(FIRST, values));
    await expectAccepted(concat(FIRST, filler(n)));
  });

  it.each(Array.from({ length: 17 }, (_, n) => n))('accepts %i bytes after the last of two further images', async (n) => {
    await expectAccepted(withFurther(FIRST, [furtherImage('colour'), furtherImage('progressive')], { after: n }));
  });

  it('accepts 16 bytes that start like an image after the last image', async () => {
    const tail = [0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xd9, 1, 2, 3, 4, 5, 6];
    expect(tail).toHaveLength(16);
    await expectAccepted(withFurther(FIRST, [GOOD()], { after: tail }));
    await expectAccepted(concat(FIRST, tail));
  });

  it('accepts 16 bytes after a single image and refuses 17, as before', async () => {
    await expectAccepted(concat(FIRST, filler(16)));
    await expectRefused(concat(FIRST, filler(17)));
    await expectRefused(concat(FIRST, new Uint8Array(17)));
  });
});

describe('an MPF index in a file is ignored', () => {
  const withIndex = (entries: Parameters<typeof mpfIndex>[0]): Uint8Array => decodableJpeg({ width: 40, height: 24, components: YCC_420, restartInterval: 2, seed: 11, before: [mpfIndex(entries)] });

  it('does not matter that it announces more images than follow', async () => {
    const first = withIndex([{ size: FIRST.length, offset: 0 }, { size: 500, offset: 9_000 }, { size: 500, offset: 9_500 }, { size: 500, offset: 10_000 }]);
    await expectAccepted(withFurther(first, [GOOD()]), first);
  });

  it('does not matter that it announces fewer images than follow', async () => {
    const first = withIndex([{ size: FIRST.length, offset: 0 }]);
    await expectAccepted(withFurther(first, [GOOD(), furtherImage('colour'), furtherImage('restart')]), first);
  });

  it('does not matter that it announces other images than follow', async () => {
    const first = withIndex([{ size: 4_000_000_000, offset: 0xffffffff }, { size: 0, offset: 0 }]);
    await expectAccepted(withFurther(first, [furtherImage('index'), GOOD()]), first);
    await expectAccepted(withFurther(first, [GOOD()], { after: 16 }), first);
  });

  it('does not make a file that is out of form accepted', async () => {
    const first = withIndex([{ size: FIRST.length, offset: 0 }, { size: 100, offset: FIRST.length }]);
    await expectRefused(concat(first, filler(100)), first);
    await expectRefused(withFurther(first, [GOOD()], { gap: 1 }), first);
    await expectRefused(withFurther(first, [GOOD()], { after: 17 }), first);
  });

});

describe('each clause of the form', () => {
  it('accepts 15 further images and refuses a 16th', async () => {
    const images = (n: number): Uint8Array[] => Array.from({ length: n }, () => GOOD());
    await expectAccepted(withFurther(FIRST, images(15)));
    await expectAccepted(withFurther(FIRST, images(15), { after: 16 }));
    await expectRefused(withFurther(FIRST, images(16)));
    await expectRefused(withFurther(FIRST, images(17)));
    await expectRefused(withFurther(FIRST, images(16), { after: 16 }));
  });

  it('accepts 16 bytes after the last image and refuses 17', async () => {
    for (const count of [1, 2, 15]) {
      const images = Array.from({ length: count }, () => GOOD());
      await expectAccepted(withFurther(FIRST, images, { after: 16 }));
      await expectRefused(withFurther(FIRST, images, { after: 17 }));
    }
  });

  it('refuses one byte between two images, whatever the byte is', async () => {
    await expectAccepted(withFurther(FIRST, [GOOD(), GOOD()]));
    await expectRefused(withFurther(FIRST, [GOOD(), GOOD()], { gap: [1, 0] }));
    await expectRefused(withFurther(FIRST, [GOOD(), GOOD()], { gap: [0, 1] }));
    await expectRefused(withFurther(FIRST, [GOOD()], { gap: 1 }));
    for (const value of [0x00, 0xff, 0xd8, 0x51]) await expectRefused(concat(FIRST, [value], GOOD()));
  });

  it('refuses a gap of 16 bytes, and a gap of 16 bytes ahead of the last image', async () => {
    await expectRefused(withFurther(FIRST, [GOOD()], { gap: 16 }));
    await expectRefused(withFurther(FIRST, [GOOD(), GOOD(), GOOD()], { gap: [0, 0, 16] }));
    await expectRefused(withFurther(FIRST, [GOOD()], { gap: 2 }));
  });

  it('refuses an appended payload that is not a whole JPEG, at the byte after the first EOI', async () => {
    const payloads: [string, Bytes][] = [
      ['17 bytes of one value', new Uint8Array(17).fill(0x51)],
      ['a thousand varied bytes', filler(1000)],
      ['a PNG signature and some data', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...filler(40)]],
      ['an MP4 box', [0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, ...filler(40)]],
      ['an SOI that opens nothing', concat(SOI, filler(40))],
      ['EOI and padding', concat(EOI, filler(40))],
      ['a JPEG that is cut', GOOD().subarray(0, GOOD().length - 2)],
    ];
    for (const [, payload] of payloads) await expectRefused(concat(FIRST, payload));
  });

  it('refuses at the end of the first image, not at the broken one, when a good further image comes before it', async () => {
    await expectRefused(withFurther(FIRST, [GOOD(), GOOD()], { after: [...filler(40)] }));
    await expectRefused(withFurther(FIRST, [GOOD(), image(dqt(0), [0xff, 0x01], FRAME, SCAN, DATA, EOI)]));
  });
});

/** A refused further image and, where one clause is all that separates them, the same image in form. */
type Refusal = [name: string, refused: Uint8Array, accepted?: Uint8Array];
const ok = (...tables: Bytes[]): Uint8Array => image(dqt(0), ...tables, FRAME, SCAN, DATA, EOI);
const markerCase = (code: number, ...rest: number[]): Uint8Array => image(dqt(0), [0xff, code, ...rest], FRAME, SCAN, DATA, EOI);
const thenGood = (bytes: Uint8Array): Uint8Array => concat(bytes, GOOD());
const hex = (m: number): string => m.toString(16).toUpperCase().padStart(2, '0');

const REFUSALS: Refusal[] = [
  ['an image without EOI (cut after the scan data)', image(dqt(0), FRAME, SCAN, DATA), ok()],
  ['an image without EOI (the scan data runs to the end of the input)', image(dqt(0), FRAME, SCAN, plain(100_000)), ok()],
  ['an image without EOI (cut after a lone FF)', image(dqt(0), FRAME, SCAN, DATA, [0xff]), ok()],
  ['an image without EOI (cut in fill bytes)', image(dqt(0), FRAME, SCAN, DATA, [0xff, 0xff, 0xff]), ok()],
  ['an image without EOI (cut inside the scan header)', image(dqt(0), FRAME, SCAN.subarray(0, 5))],
  ['an image without EOI (cut inside the marker loop)', image(dqt(0), FRAME, SCAN, DATA, dqt(1))],
  ['an image that is only SOI and 17 bytes', image(plain(17))],
  ['a nested SOI as a header marker', image(dqt(0), SOI, FRAME, SCAN, DATA, EOI), ok()],
  ['a nested SOI as the first marker', image(SOI, dqt(0), FRAME, SCAN, DATA, EOI), ok()],
  ['a nested SOI after scan data', image(dqt(0), FRAME, SCAN, DATA, SOI, dqt(0), EOI), image(dqt(0), FRAME, SCAN, DATA, dqt(0), SCAN, DATA, EOI)],
  ['TEM', markerCase(0x01), ok()],
  ['a reserved marker (02)', markerCase(0x02, 0, 4, 0, 0), ok()],
  ['a reserved marker (7F)', markerCase(0x7f, 0, 4, 0, 0), ok()],
  ['a reserved marker (BF)', markerCase(0xbf, 0, 4, 0, 0), ok()],
  ['JPG', markerCase(0xc8, 0, 4, 0, 0), ok()],
  ['JPG0', markerCase(0xf0, 0, 4, 0, 0), ok()],
  ['JPG13', markerCase(0xfd, 0, 4, 0, 0), ok()],
  ['DNL', markerCase(0xdc, 0, 4, 0, 8), ok()],
  ['DNL after the scan data', image(dqt(0), FRAME, SCAN, DATA, segment(0xdc, [0, 8]), EOI), ok()],
  ['SOF5', image(dqt(0), sof(8, 8, GREY, 8, 0xc5), SCAN, DATA, EOI), ok()],
  ['SOF6', image(dqt(0), sof(8, 8, GREY, 8, 0xc6), SCAN, DATA, EOI), ok()],
  ['SOF7', image(dqt(0), sof(8, 8, GREY, 8, 0xc7), SCAN, DATA, EOI), ok()],
  ['SOF13', image(dqt(0), sof(8, 8, GREY, 8, 0xcd), SCAN, DATA, EOI), ok()],
  ['SOF14', image(dqt(0), sof(8, 8, GREY, 8, 0xce), SCAN, DATA, EOI), ok()],
  ['SOF15', image(dqt(0), sof(8, 8, GREY, 8, 0xcf), SCAN, DATA, EOI), ok()],
  ['DHP', image(segment(0xde, [8, 0, 8, 0, 8, 1, 1, 0x11, 0]), FRAME, SCAN, DATA, EOI), ok()],
  ['EXP', image(segment(0xdf, [0x11]), FRAME, SCAN, DATA, EOI), ok()],
  ['a stray RST as a header marker', markerCase(0xd3), ok()],
  ['a stray RST after scan data and a table', image(dqt(0), FRAME, SCAN, DATA, dqt(1), [0xff, 0xd0], SCAN, DATA, EOI), image(dqt(0), FRAME, SCAN, DATA, dqt(1), SCAN, DATA, EOI)],
  ['FF 00 as a header marker', markerCase(0x00), ok()],
  ['FF 00 after a table that follows scan data', image(dqt(0), FRAME, SCAN, DATA, dqt(1), [0xff, 0x00], SCAN, DATA, EOI), image(dqt(0), FRAME, SCAN, DATA, dqt(1), SCAN, DATA, EOI)],
  ['FF 00 after fill bytes in scan data', image(dqt(0), FRAME, SCAN, [0x2a, 0xff, 0xff, 0x00, 0x2a], EOI), image(dqt(0), FRAME, SCAN, [0x2a, 0xff, 0x00, 0x2a], EOI)],
  ['two frame headers', image(dqt(0), FRAME, FRAME, SCAN, DATA, EOI), ok()],
  ['two frame headers of different processes', image(dqt(0), FRAME, sof(8, 8, GREY, 8, 0xc2), SCAN, DATA, EOI), ok()],
  ['SOS before the frame header', image(dqt(0), SCAN, DATA, FRAME, SCAN, DATA, EOI), ok()],
  ['no frame header at all', image(dqt(0), SCAN, DATA, EOI), ok()],
  // Each is followed by a whole image, so that a walk that took the EOI for the end of the image would accept the file.
  ['EOI right after a table segment', thenGood(image(dqt(0), dqt(1), EOI)), ok()],
  ['EOI right after the frame header', thenGood(image(dqt(0), FRAME, EOI)), ok()],
  ['EOI right after SOI', thenGood(image(EOI)), ok()],
  ['a segment length of 0', image(dqt(0), segment(0xfe, [], 0), FRAME, SCAN, DATA, EOI), image(dqt(0), segment(0xfe, []), FRAME, SCAN, DATA, EOI)],
  ['a segment length of 1', image(dqt(0), segment(0xfe, [], 1), FRAME, SCAN, DATA, EOI), image(dqt(0), segment(0xfe, []), FRAME, SCAN, DATA, EOI)],
  ['a frame header with a length of 1', image(dqt(0), segment(0xc0, [], 1), SCAN, DATA, EOI), ok()],
  ['a scan header with a length of 0', image(dqt(0), FRAME, segment(0xda, [], 0), DATA, EOI), ok()],
  ['a table with a length of 1 after scan data', image(dqt(0), FRAME, SCAN, DATA, segment(0xdb, [], 1), SCAN, DATA, EOI), ok()],
  ['a segment that runs one byte past the input', image(dqt(0), segment(0xfe, plain(10), 13)), image(dqt(0), segment(0xfe, plain(10)), FRAME, SCAN, DATA, EOI)],
  ['a segment of length 65,535 that runs past the input', image(dqt(0), segment(0xe1, plain(100), 0xffff)), ok()],
  ['a scan header that runs past the input', image(dqt(0), FRAME, segment(0xda, plain(20), 40)), ok()],
  ['a frame header that runs past the input', image(dqt(0), segment(0xc0, plain(20), 60)), ok()],
  ['a marker that is not followed by a length', image(dqt(0), plain(10), [0xff, 0xfe]), ok()],
  ['a byte where a marker must start', image(dqt(0), [0x12], FRAME, SCAN, DATA, EOI), ok()],
  ['more than 256 markers (257)', furtherSegments(257), furtherSegments(256)],
  ['more than 256 markers, in tables between scans', image(FRAME, SCAN, DATA, ...Array.from({ length: 256 }, () => dqt(1)), SCAN, DATA, EOI), image(FRAME, SCAN, DATA, ...Array.from({ length: 253 }, () => dqt(1)), SCAN, DATA, EOI)],
];

/** Markers that no further image may hold, as a table: the code and what to write after it. */
const BAD_CODES: [string, number][] = [
  0x01, 0x02, 0x03, 0x4f, 0x50, 0x7f, 0x80, 0xbf, 0xc5, 0xc6, 0xc7, 0xc8, 0xcd, 0xce, 0xcf, 0xdc, 0xde, 0xdf, 0xf0, 0xf8, 0xfd,
].map((code) => [hex(code), code]);

describe('every shape outside the form is refused as trailing-data at the end of the first image', () => {
  it.each(REFUSALS)('%s', async (_name, refused, accepted) => {
    // More than 16 bytes, so that the end of the file cannot take it for padding.
    expect(refused.length).toBeGreaterThan(16);
    await expectRefused(withFurther(FIRST, [refused]));
    await expectRefused(withFurther(FIRST, [GOOD(), refused]));
    await expectRefused(withFurther(FIRST, [GOOD(), refused, GOOD()], { after: 16 }));
    if (accepted) await expectAccepted(withFurther(FIRST, [accepted]));
  });

  it.each([100, 70_000])('refuses a run of %i fill bytes in the marker loop that runs to the end of the input', async (run) => {
    const fill = new Uint8Array(run).fill(0xff);
    await expectRefused(withFurther(FIRST, [image(dqt(0), fill)]));
    await expectRefused(withFurther(FIRST, [GOOD(), image(dqt(0), FRAME, SCAN, DATA, dqt(1), fill)]));
  });

  it.each(BAD_CODES)('the marker %s in a further image', async (_name, code) => {
    await expectRefused(withFurther(FIRST, [markerCase(code, 0, 4, 0, 0)]));
    await expectRefused(withFurther(FIRST, [image(dqt(0), FRAME, SCAN, DATA, [0xff, code, 0, 4, 0, 0], SCAN, DATA, EOI)]));
  });

  it('refuses an EOI inside scan data when more than 16 bytes follow it, and accepts 16 or fewer', async () => {
    // The image ends at the first EOI in its scan data; what follows is the bytes after it.
    const early = (junk: number): Uint8Array => image(dqt(0), FRAME, SCAN, plain(10), EOI, filler(junk));
    await expectAccepted(concat(FIRST, early(0)));
    await expectAccepted(concat(FIRST, early(1)));
    await expectAccepted(concat(FIRST, early(16)));
    await expectRefused(concat(FIRST, early(17)));
    await expectRefused(concat(FIRST, early(300)));
    // After a further image that is whole, the same holds.
    await expectAccepted(withFurther(FIRST, [GOOD(), early(16)]));
    await expectRefused(withFurther(FIRST, [GOOD(), early(17)]));
    // Bytes that look like the rest of a longer image, and a second image behind them.
    await expectAccepted(concat(FIRST, image(dqt(0), FRAME, SCAN, plain(10), EOI, GOOD().subarray(0, 14))));
    await expectRefused(concat(FIRST, image(dqt(0), FRAME, SCAN, plain(10), EOI, concat(plain(1), GOOD()))));
    // An image after the early EOI is read as the next image, and its junk is judged in turn.
    await expectAccepted(concat(FIRST, image(dqt(0), FRAME, SCAN, plain(10), EOI), GOOD(), filler(16)));
  });

  it('keeps the offset at the first image for every refusal, however many images came before it', async () => {
    const error = await expectCode(decodeJpegLuma(withFurther(FIRST, [GOOD(), GOOD(), GOOD(), image(dqt(0), SOI)], { after: 16 })), 'DAMAGED');
    expect(error.details).toEqual({ reason: 'trailing-data', offset: FIRST.length });
  });
});

describe('sizes at the limit', () => {
  it('accepts a further image of 1 MB and one that fills a lower maxBytes', async () => {
    const file = withFurther(FIRST, [furtherSized(1_000_000)]);
    await expectAccepted(file);
    expect(await decodeJpegLuma(file, { limits: { maxBytes: file.length } })).toEqual(await CUT);
    const error = await expectCode(decodeJpegLuma(file, { limits: { maxBytes: file.length - 1 } }), 'LIMIT_EXCEEDED');
    expect(error.details).toEqual({ limit: 'maxBytes', value: file.length - 1 });
  });

  it('returns the same luma for a first image of each shape', async () => {
    for (const first of [decodableJpeg({ width: 8, height: 8, components: GREY, seed: 1 }), decodableJpeg({ width: 33, height: 17, seed: 2 }), decodableJpeg({ width: 16, height: 16, seed: 3, before: [mpfIndex([{ size: 1, offset: 0 }])] })]) {
      await expectAccepted(withFurther(first, [furtherImage('progressive'), furtherImage('arithmetic')], { after: 16 }), first);
    }
  });
});
