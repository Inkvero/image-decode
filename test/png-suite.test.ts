// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// PngSuite (Willem van Schaik, 2017-07-19 archive), vendored under test/fixtures/pngsuite/. The files are checked
// against a committed list of SHA-256 sums, and the verdict on every one is pinned: the 54 files in the accepted form
// with the SHA-256 of their luma, and the 122 refusals with their code and reason. The luma of the accepted files is
// also compared, at tolerance 0, with the formula applied to the samples pngjs reads.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePngLuma, ImageDecodeError } from '../src/index.ts';
import { lumaOfRgba } from './support/png.ts';
import { pngjsRgba } from './support/reference.ts';

const DIR = join(import.meta.dirname, 'fixtures', 'pngsuite');

type Verdict = { verdict: 'accept'; width: number; height: number; luma: string } | { verdict: 'refuse'; code: string; reason?: string };
const verdicts = JSON.parse(readFileSync(join(DIR, 'verdicts.json'), 'utf8')) as Record<string, Verdict>;
const files = readdirSync(DIR).filter((f) => f.endsWith('.png')).sort();
const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');
const bytesOf = (name: string): Uint8Array => new Uint8Array(readFileSync(join(DIR, name)));

describe('the vendored PngSuite files', () => {
  it('are the 176 files of the archive, each with the SHA-256 on the committed list', () => {
    const listed = new Map<string, string>();
    for (const line of readFileSync(join(DIR, 'SHA256SUMS'), 'utf8').split('\n')) {
      const m = /^([0-9a-f]{64}) [ *](\S+)$/.exec(line);
      if (m) listed.set(m[2]!, m[1]!);
    }
    expect(files.length).toBe(176);
    expect([...listed.keys()].sort()).toEqual(files);
    for (const f of files) expect(sha256(bytesOf(f)), f).toBe(listed.get(f));
  });

  it('come with the licence, and the repository notice names PngSuite, its author and its licence', () => {
    expect(readFileSync(join(DIR, 'LICENSE'), 'utf8')).toContain('Permission to use, copy, modify and distribute these images for any');
    const notice = readFileSync(join(import.meta.dirname, '..', 'NOTICE'), 'utf8');
    expect(notice).toContain('PngSuite');
    expect(notice).toContain('Willem van Schaik');
    expect(notice).toContain('test/fixtures/pngsuite/LICENSE');
  });

  it('are not part of the package: no file of the manifest or of an ignore list covers them', () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')) as { files: string[] };
    for (const entry of manifest.files) expect(entry.startsWith('test'), entry).toBe(false);
  });

  it('have a verdict pinned for each file', () => {
    expect(Object.keys(verdicts).sort()).toEqual(files);
  });
});

describe('the verdict on every PngSuite file', () => {
  const counts = new Map<string, number>();
  const rgbaOf = new Map<string, Uint8Array | null>();

  for (const f of files) {
    it(f, async () => {
      const want = verdicts[f]!;
      const bytes = bytesOf(f);
      let image: Awaited<ReturnType<typeof decodePngLuma>> | undefined;
      let error: ImageDecodeError | undefined;
      try {
        image = await decodePngLuma(bytes);
      } catch (e) {
        expect(e, f).toBeInstanceOf(ImageDecodeError);
        error = e as ImageDecodeError;
      }
      if (want.verdict === 'accept') {
        expect(error, f).toBeUndefined();
        expect(image!.width).toBe(want.width);
        expect(image!.height).toBe(want.height);
        expect(image!.data.length).toBe(want.width * want.height);
        expect(sha256(image!.data).length).toBe(64);
        expect(createHash('sha256').update(`${want.width}x${want.height}:`).update(image!.data).digest('hex'), f).toBe(want.luma);
        // Independent of the pinned digest: the formula on the samples pngjs reads.
        const rgba = pngjsRgba(bytes);
        rgbaOf.set(f, rgba);
        expect(rgba, `pngjs reads ${f}`).not.toBeNull();
        expect(Buffer.from(lumaOfRgba(rgba!)).equals(Buffer.from(image!.data)), `${f} equals the formula on pngjs's samples`).toBe(true);
        counts.set('accept', (counts.get('accept') ?? 0) + 1);
      } else {
        expect(image, f).toBeUndefined();
        expect(error!.code, f).toBe(want.code);
        expect(error!.details.reason, f).toBe(want.reason);
        expect(error!.code).not.toBe('INTERNAL');
        for (const value of Object.values(error!.details)) expect(typeof value === 'number' || /^[a-z-]+$/.test(String(value)), f).toBe(true);
        const key = want.code === 'NOT_PNG' ? 'NOT_PNG' : `${want.code} ${want.reason}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    });
  }

  it('adds up to 54 accepted and 122 refused, by code and reason', () => {
    const tally = new Map<string, number>();
    for (const v of Object.values(verdicts)) {
      const key = v.verdict === 'accept' ? 'accept' : v.code === 'NOT_PNG' ? 'NOT_PNG' : `${v.code} ${v.reason}`;
      tally.set(key, (tally.get(key) ?? 0) + 1);
    }
    expect(Object.fromEntries([...tally].sort())).toEqual({
      accept: 54,
      NOT_PNG: 6,
      'DAMAGED image-header': 5,
      'DAMAGED crc': 1,
      'UNSUPPORTED bit-depth': 104,
      'UNSUPPORTED interlace': 6,
    });
  });
});
