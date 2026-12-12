// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// Files written by libjpeg-turbo's cjpeg: the baseline forms it writes are accepted, every other process it can
// write is refused by name. The images are made here (a pattern in a PGM or PPM file).

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from './support/parse.ts';
import { cjpegMajor, expectThrows, hasTool, withTempDir } from './support/tools.ts';

/** A PGM (grey) or PPM (colour) image of a pattern with edges and gradients. */
function pattern(width: number, height: number, colour: boolean): Uint8Array {
  const channels = colour ? 3 : 1;
  const header = new TextEncoder().encode(`${colour ? 'P6' : 'P5'}\n${width} ${height}\n255\n`);
  const out = new Uint8Array(header.length + width * height * channels);
  out.set(header);
  let at = header.length;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const square = ((x >> 3) + (y >> 3)) % 2 === 0 ? 30 : 220;
      for (let c = 0; c < channels; c += 1) out[at++] = (square + x * (c + 1) + y * 3) & 0xff;
    }
  }
  return out;
}

/** Runs cjpeg with `args` on a pattern image and returns the JPEG file. */
function cjpeg(args: string[], width = 37, height = 21, colour = true): Uint8Array {
  return withTempDir((dir) => {
    const input = join(dir, colour ? 'in.ppm' : 'in.pgm');
    const output = join(dir, 'out.jpg');
    writeFileSync(input, pattern(width, height, colour));
    execFileSync('cjpeg', [...args, '-outfile', output, input], { stdio: ['ignore', 'ignore', 'pipe'] });
    return new Uint8Array(readFileSync(output));
  });
}

const available = hasTool('cjpeg');

/**
 * A file that only libjpeg-turbo 3 or later can write (12-bit samples, lossless). With an older cjpeg (Ubuntu's
 * package is 2.1) the test reads the copy in test/fixtures/cjpeg-3, written by cjpeg 3.2.1 with the same arguments
 * from the same pattern.
 */
function cjpeg3(args: string[], fixture: string): Uint8Array {
  if (cjpegMajor() >= 3) return cjpeg(args);
  return new Uint8Array(readFileSync(join(import.meta.dirname, 'fixtures', 'cjpeg-3', fixture)));
}

describe.skipIf(!available)('files written by cjpeg', () => {
  const accepted: [string, string[], number, number, boolean, number][] = [
    ['grey', ['-grayscale'], 37, 21, true, 1],
    ['grey from a grey image', [], 37, 21, false, 1],
    ['4:2:0 (the default)', [], 37, 21, true, 3],
    ['4:2:2', ['-sample', '2x1'], 37, 21, true, 3],
    ['4:4:0', ['-sample', '1x2'], 37, 21, true, 3],
    ['4:4:4', ['-sample', '1x1'], 37, 21, true, 3],
    ['restart every MCU', ['-restart', '1B'], 37, 21, true, 3],
    ['restart every 3 MCUs', ['-restart', '3B'], 64, 48, true, 3],
    ['restart every row', ['-restart', '1'], 64, 48, true, 3],
    ['restart interval larger than the image', ['-restart', '500B'], 37, 21, true, 3],
    ['optimised Huffman tables', ['-optimize'], 37, 21, true, 3],
    ['quality 100', ['-quality', '100'], 37, 21, true, 3],
    ['quality 5, baseline tables', ['-quality', '5', '-baseline'], 37, 21, true, 3],
    ['1 x 1', [], 1, 1, true, 3],
    ['1 x 1 grey', ['-grayscale'], 1, 1, true, 1],
    ['a size that is not a multiple of 8 or 16', ['-sample', '2x2', '-restart', '2B'], 333, 101, true, 3],
  ];

  it.each(accepted)('accepts %s', (_name, args, width, height, colour, components) => {
    const frame = parse(cjpeg(args, width, height, colour));
    expect(frame.width).toBe(width);
    expect(frame.height).toBe(height);
    expect(frame.components).toHaveLength(components);
  });

  const refused: [string, string[], string, string, string?][] = [
    ['progressive', ['-progressive'], 'UNSUPPORTED', 'progressive'],
    ['progressive grey', ['-progressive', '-grayscale'], 'UNSUPPORTED', 'progressive'],
    ['arithmetic coding', ['-arithmetic'], 'UNSUPPORTED', 'arithmetic'],
    ['arithmetic and progressive', ['-arithmetic', '-progressive'], 'UNSUPPORTED', 'arithmetic'],
    ['12-bit samples', ['-precision', '12'], 'UNSUPPORTED', 'precision', 'precision-12.jpg'],
    ['lossless', ['-lossless', '1'], 'UNSUPPORTED', 'lossless', 'lossless-1.jpg'],
    ['RGB without colour transform', ['-rgb'], 'UNSUPPORTED', 'color-transform'],
    ['quality 5 without baseline tables (16-bit quantisation values)', ['-quality', '5'], 'UNSUPPORTED', 'precision'],
  ];

  it.each(refused)('refuses %s', (_name, args, code, reason, fixture) => {
    const file = fixture ? cjpeg3(args, fixture) : cjpeg(args);
    const error = expectThrows(() => parse(file), code as 'UNSUPPORTED');
    expect(error.details.reason).toBe(reason);
  });

  it.skipIf(cjpegMajor() < 3)('the copies in test/fixtures/cjpeg-3 are what this cjpeg writes', () => {
    for (const [, args, , , fixture] of refused) {
      if (!fixture) continue;
      const kept = new Uint8Array(readFileSync(join(import.meta.dirname, 'fixtures', 'cjpeg-3', fixture)));
      expect(cjpeg(args), fixture).toEqual(kept);
    }
  });

  it('refuses a sequential file of three scans', () => {
    const script = withTempDir((dir) => {
      const file = join(dir, 'scans.txt');
      writeFileSync(file, '0: 0 63 0 0;\n1: 0 63 0 0;\n2: 0 63 0 0;\n');
      return cjpeg(['-scans', file]);
    });
    expect(expectThrows(() => parse(script), 'UNSUPPORTED').details.reason).toBe('scans');
  });
});
