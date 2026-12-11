import { defineConfig, type UserConfig } from 'tsdown';

// One ES module entry for Node. Declarations are emitted with Oxc and bundled into one index.d.ts.
// The package has no runtime dependencies: everything is in the one file.
const config: UserConfig = defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  dts: { generator: 'oxc' },
  sourcemap: false,
  // Comments are not kept in the build, so the licence banner is written here: see NOTICE and README.ijg.
  banner: {
    js: `/*!
 * @inkvero/image-decode. Copyright 2026 The Inkvero Authors. Apache-2.0 AND IJG:
 * this file is licensed under the Apache License 2.0, except for the inverse DCT, which follows the Independent
 * JPEG Group's software and is covered by its licence. This software is based in part on the work of the
 * Independent JPEG Group. See LICENSE, NOTICE and README.ijg in this package.
 */`,
  },
  clean: true,
});

export default config;
