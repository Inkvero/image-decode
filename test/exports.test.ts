// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as entry from '../src/index.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

/** Every name the public entry exports, values and types, as the published declaration file has it. */
const PUBLIC = [
  'DamagedReason', 'DecodeLimits', 'DecodeOptions', 'ImageDecodeError', 'ImageDecodeErrorCode', 'ImageDecodeErrorDetails', 'LimitName', 'LumaImage',
  'UnsupportedReason', 'decodeJpegLuma', 'decodePngLuma', 'defaultLimits',
];

/** The exported names of a bundled declaration file; an export of an unknown form fails the test. */
function exportedNames(dts: string): string[] {
  const names: string[] = [];
  for (const statement of dts.split(/\n(?=export\b)/).filter((s) => s.startsWith('export'))) {
    const declared = /^export declare (?:const|function|class) (\w+)/.exec(statement);
    const typed = /^export (?:interface|type) (\w+)\b(?! *\{)/.exec(statement);
    const list = /^export (?:type )?\{([^}]*)\};?/.exec(statement);
    if (declared) names.push(declared[1]!);
    else if (typed) names.push(typed[1]!);
    else if (list) names.push(...list[1]!.split(',').map((part) => part.trim().split(/\s+as\s+/).pop()!).filter(Boolean));
    else throw new Error(`an export of an unknown form: ${statement.split('\n')[0]}`);
  }
  return names;
}

const run = (file: string, args: string[], cwd: string): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { cwd }, (error, stdout, stderr) => (error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve(stdout)));
  });

describe('the public entry', () => {
  let dir: string;
  let dts: string;

  beforeAll(async () => {
    // A build of its own into a directory under node_modules/.cache, so the test does not depend on `dist`.
    const cache = join(root, 'node_modules', '.cache', 'image-decode-test');
    await mkdir(cache, { recursive: true });
    dir = await mkdtemp(join(cache, 'build-'));
    await run(join(root, 'node_modules/.bin/tsdown'), ['--out-dir', dir, '--log-level', 'error'], root);
    dts = await readFile(join(dir, 'index.d.mts'), 'utf8');
  }, 60_000);

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('exports exactly these values at run time', () => {
    expect(Object.keys(entry).sort()).toEqual(['ImageDecodeError', 'decodeJpegLuma', 'decodePngLuma', 'defaultLimits']);
  });

  it('declares exactly these names in the published declarations', () => {
    expect(exportedNames(dts).sort()).toEqual([...PUBLIC].sort());
  });

  it('publishes the error codes', () => {
    for (const code of ['NOT_JPEG', 'NOT_PNG', 'UNSUPPORTED', 'DAMAGED', 'LIMIT_EXCEEDED', 'TIMEOUT', 'ABORTED', 'INVALID_ARGUMENT', 'INTERNAL']) {
      expect(dts).toContain(`"${code}"`);
    }
  });

  it('pins the error codes and every reason, so that a change to them shows as a change of the API', () => {
    const members = (name: string): string[] => {
      const body = new RegExp(`type ${name} =([\\s\\S]*?);\\n`).exec(dts)?.[1];
      expect(body, name).toBeDefined();
      return [...body!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!).sort();
    };
    expect(members('ImageDecodeErrorCode')).toEqual(['ABORTED', 'DAMAGED', 'INTERNAL', 'INVALID_ARGUMENT', 'LIMIT_EXCEEDED', 'NOT_JPEG', 'NOT_PNG', 'TIMEOUT', 'UNSUPPORTED']);
    expect(members('UnsupportedReason')).toEqual(
      [
        'arithmetic', 'color-transform', 'components', 'extended', 'hierarchical', 'jfif-version', 'lossless', 'marker', 'precision', 'progressive', 'sampling', 'scans',
        'bit-depth', 'interlace', 'critical-chunk',
      ].sort(),
    );
    expect(members('DamagedReason')).toEqual(
      [
        'coefficient-overrun', 'coefficient-range', 'entropy-data', 'expected-marker', 'frame-header', 'huffman-code', 'huffman-table', 'marker-after-scan', 'missing-table', 'no-scan',
        'quantization-table', 'restart-count', 'restart-order', 'scan-before-frame', 'scan-components', 'scan-overrun', 'scan-parameters', 'scan-underrun', 'second-frame', 'segment-length',
        'table-id', 'trailing-data', 'truncated', 'unexpected-marker',
        'chunk-length', 'chunk-type', 'crc', 'chunk-order', 'image-header', 'palette', 'transparency', 'no-image-data', 'zlib-header', 'image-data', 'image-underrun',
        'image-overrun', 'image-data-after-end', 'filter-type', 'palette-index',
      ].sort(),
    );
    expect(members('LimitName')).toEqual(['maxChunks', 'maxHeaderBytes', 'maxSegments']);
    expect(dts).toMatch(/type LimitName = keyof DecodeLimits \|/);
    for (const key of ['maxBytes', 'maxPixels', 'maxSide', 'timeoutMs']) expect(dts).toMatch(new RegExp(`\\b${key}: number;`));
  });

  it('imports nothing but Node built-ins, and runs from the built file in a separate Node process', async () => {
    const js = await readFile(join(dir, 'index.mjs'), 'utf8');
    const imports = [...js.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
    for (const i of imports) expect(i, i).toMatch(/^node:/);
    const script = `import { decodeJpegLuma, ImageDecodeError } from ${JSON.stringify(join(dir, 'index.mjs'))};
try {
  await decodeJpegLuma(new Uint8Array(10), { limits: { maxBytes: 5 } });
  console.log('resolved');
} catch (error) {
  console.log(JSON.stringify({ isClass: error instanceof ImageDecodeError, code: error.code, details: error.details }));
}`;
    await writeFile(join(dir, 'run.mjs'), script);
    const out = await run(process.execPath, [join(dir, 'run.mjs')], root);
    expect(JSON.parse(out)).toEqual({ isClass: true, code: 'LIMIT_EXCEEDED', details: { limit: 'maxBytes', value: 5 } });
  });
});
