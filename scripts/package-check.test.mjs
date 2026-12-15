// Checks of the package as it would be published. Run with `node --test "scripts/*.test.mjs"` (`npm run test:release`).
//
// - `npm pack` puts exactly the expected files in the tarball;
// - the bundled declarations export exactly the public names;
// - a project that installs the tarball imports the package by its name and decodes an image with it, on every
//   Node version given in NODE_BINARIES (paths separated by the platform's delimiter), or on the running one.
//
// Node built-ins only. The work happens in a directory under node_modules/.cache, removed afterwards.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

/** The files the published tarball holds, under `package/`. */
const FILES = ["LICENSE", "NOTICE", "README.ijg", "README.md", "dist/index.d.mts", "dist/index.mjs", "package.json"];

/** The names the package exports, values and types. */
const EXPORTS = [
  "DamagedReason",
  "DecodeLimits",
  "DecodeOptions",
  "ImageDecodeError",
  "ImageDecodeErrorCode",
  "ImageDecodeErrorDetails",
  "LimitName",
  "LumaImage",
  "UnsupportedReason",
  "decodeJpegLuma",
  "decodePngLuma",
  "defaultLimits",
];

/** The banner the build puts at the top of dist/index.mjs. */
const BANNER = `/*!
 * @inkvero/image-decode. Copyright 2026 The Inkvero Authors. Apache-2.0 AND IJG:
 * this file is licensed under the Apache License 2.0, except for the inverse DCT, which follows the Independent
 * JPEG Group's software and is covered by its licence. This software is based in part on the work of the
 * Independent JPEG Group. See LICENSE, NOTICE and README.ijg in this package.
 */
`;

/** A grey 16 x 8 baseline JPEG of two flat blocks: luma 138 on the left half, 148 on the right. */
const GREY_16x8 =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/xADSAAAAAAwAAAAAAAAAAAAAAAAAAQIDBAUGBwgJCgsQAAAAAAAAAKIAAAAAAAAAAADwAQIDBAUGBwgJChESExQVFhcYGRohIiMkJSYnKCkqMTIzNDU2Nzg5OkFCQ0RFRkdISUpRUlNUVVZXWFlaYWJjZGVmZ2hpanFyc3R1dnd4eXqBgoOEhYaHiImKkZKTlJWWl5iZmqGio6SlpqeoqaqxsrO0tba3uLm6wcLDxMXGx8jJytHS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/AAAsIAAgAEAEBEQD/2gAIAQEAAD8AegAPQAP/2Q==";

let dir;
let tarball;

before(() => {
  const cache = join(root, "node_modules", ".cache", "image-decode-release");
  mkdirSync(cache, { recursive: true });
  dir = mkdtempSync(join(cache, "check-"));
  // The build that `prepack` runs before `npm publish`, then the pack itself (its JSON alone on standard output).
  execFileSync("npm", ["run", "build"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  const out = execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", dir], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const [info] = JSON.parse(out);
  tarball = { file: join(dir, info.filename), files: info.files.map((f) => f.path).sort() };
});

after(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("the packed package", () => {
  it("holds exactly the build, the licence, the notice, the IJG README, the README and package.json", () => {
    assert.deepEqual(tarball.files, [...FILES].sort());
  });

  it("packs no test file and no fixture (PngSuite stays out of the package)", () => {
    for (const file of tarball.files) {
      assert.ok(!/^(test|scripts|plans)\//.test(file), `packed: ${file}`);
      assert.ok(!/pngsuite|fixtures|\.png$/i.test(file), `packed: ${file}`);
    }
  });

  it("starts its built code with the licence banner, which names both licences", () => {
    const unpacked = join(dir, "unpacked");
    mkdirSync(unpacked);
    execFileSync("tar", ["-xzf", tarball.file, "-C", unpacked]);
    const code = readFileSync(join(unpacked, "package", "dist", "index.mjs"), "utf8");
    assert.ok(code.startsWith(BANNER), `dist/index.mjs starts with: ${JSON.stringify(code.slice(0, 200))}`);
  });

  it("declares exactly the public names", () => {
    const dts = readFileSync(join(root, "dist", "index.d.mts"), "utf8");
    const names = [];
    for (const statement of dts.split(/\n(?=export\b)/).filter((s) => s.startsWith("export"))) {
      const declared = /^export declare (?:const|function|class) (\w+)/.exec(statement);
      const list = /^export (?:type )?\{([^}]*)\};?/.exec(statement);
      if (declared) names.push(declared[1]);
      else if (list) names.push(...list[1].split(",").map((part) => part.trim().split(/\s+as\s+/).pop()).filter(Boolean));
      else assert.fail(`an export of an unknown form: ${statement.split("\n")[0]}`);
    }
    assert.deepEqual(names.sort(), [...EXPORTS].sort());
  });

  it("is installed by a project, imported by its name and decodes an image, on each Node version", () => {
    const project = join(dir, "project");
    mkdirSync(project);
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "check", version: "1.0.0", private: true, type: "module" }));
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "--offline", tarball.file], { cwd: project, stdio: ["ignore", "pipe", "pipe"] });
    writeFileSync(
      join(project, "run.mjs"),
      `import { decodeJpegLuma, defaultLimits, ImageDecodeError } from ${JSON.stringify(manifest.name)};
const image = await decodeJpegLuma(Buffer.from(${JSON.stringify(GREY_16x8)}, "base64"));
let refused = null;
try { await decodeJpegLuma(new Uint8Array([1, 2, 3])); } catch (error) { refused = error instanceof ImageDecodeError ? error.code : String(error); }
console.log(JSON.stringify({ node: process.versions.node, width: image.width, height: image.height, left: image.data[0], right: image.data[15], length: image.data.length, refused, frozen: Object.isFrozen(defaultLimits) }));`,
    );
    const nodes = (process.env.NODE_BINARIES ?? process.execPath).split(delimiter).filter(Boolean);
    for (const node of nodes) {
      const result = JSON.parse(execFileSync(node, ["run.mjs"], { cwd: project, encoding: "utf8" }));
      assert.deepEqual({ ...result, node: undefined }, { node: undefined, width: 16, height: 8, left: 138, right: 148, length: 128, refused: "NOT_JPEG", frozen: true }, `Node ${result.node}`);
      console.log(`decoded with the installed package on Node ${result.node}`);
    }
  });
});
