// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// `decodeJpegLuma` is unchanged by the PNG decoder: on a fixed corpus of 11,011 JPEG files (the two committed files,
// nine hand-written seeds, 10,000 seeded mutations of them, 1,000 files of extreme blocks) its results, the luma bytes
// or the code, reason, offset, limit and value of the refusal, fold into the SHA-256 below. The digest was computed
// once from the published @inkvero/image-decode 0.1.0 (installed from npm in a folder outside this repository, with
// this file's corpus and `digestOf`), and is pinned here. The package is not a dependency.

import { decodeJpegLuma } from '../src/index.ts';
import { digestOf, EXTREMES, jpegCorpus, MUTATIONS } from './support/jpeg-corpus.ts';

/** The digest of 0.1.0 on the corpus, and how many files it decoded and refused. */
const PUBLISHED_0_1_0 = { digest: 'c4ccc7ab2b307b3656919aacf8dcc9efab4ea3a6a2a45c70820f76b9f34a244a', decoded: 2_036, refused: 8_975 };

describe('decodeJpegLuma against the published 0.1.0', () => {
  it('gives the same result on every file of the corpus (one pinned digest)', async () => {
    const files = jpegCorpus();
    expect(files.length).toBe(2 + 9 + MUTATIONS + EXTREMES);
    expect(await digestOf((bytes) => decodeJpegLuma(bytes), files)).toEqual(PUBLISHED_0_1_0);
  }, 300_000);

  it('does not accept a PNG, and says so as it did: NOT_JPEG', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await expect(decodeJpegLuma(png)).rejects.toMatchObject({ code: 'NOT_JPEG' });
  });
});
