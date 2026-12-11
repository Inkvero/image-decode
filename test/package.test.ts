// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as Record<string, unknown>;

describe('package.json', () => {
  it('has no runtime dependencies of any kind', () => {
    for (const key of ['dependencies', 'peerDependencies', 'optionalDependencies', 'bundleDependencies', 'bundledDependencies']) {
      expect(manifest[key], key).toBeUndefined();
    }
  });

  it('pins every development dependency to an exact version', () => {
    const dev = manifest.devDependencies as Record<string, string>;
    expect(Object.keys(dev).length).toBeGreaterThan(0);
    for (const [name, version] of Object.entries(dev)) expect(version, name).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('is an ES module for Node 22 or later, with typed exports', () => {
    expect(manifest.name).toBe('@inkvero/image-decode');
    expect(manifest.type).toBe('module');
    expect(manifest.engines).toEqual({ node: '>=22' });
    expect(manifest.exports).toEqual({
      '.': { types: './dist/index.d.mts', default: './dist/index.mjs' },
      './package.json': './package.json',
    });
  });

  it('is private until the first release, which a changeset cuts as 0.1.0', () => {
    expect(manifest.private).toBe(true);
    expect(manifest.version).toBe('0.0.0');
    expect(readFileSync(fileURLToPath(new URL('../.changeset/first-release.md', import.meta.url)), 'utf8')).toMatch(/^---\n"@inkvero\/image-decode": minor\n---\n/);
  });

  it('publishes only the build, the licence, the notice and the IJG README the notice refers to', () => {
    expect(manifest.files).toEqual(['dist', 'LICENSE', 'NOTICE', 'README.ijg']);
    expect(manifest.license).toBe('Apache-2.0 AND IJG');
  });
});
