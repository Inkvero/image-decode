// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

// The CRC-32 of PNG chunks (the PNG specification, Annex D): the reflected polynomial EDB88320, with the initial
// value and the final XOR all ones. It is the same CRC as `zlib.crc32`, which Node has only from version 22.2.

/** The CRC of each byte value. */
const TABLE: Int32Array = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

/**
 * The CRC-32 of `bytes[start, end)`, continued from `crc` (the CRC of the bytes before them; 0 when there are none),
 * as an unsigned 32-bit number. Reads `bytes` only by index.
 */
export function crc32(bytes: Uint8Array, start: number, end: number, crc = 0): number {
  let c = ~crc;
  for (let i = start; i < end; i += 1) c = TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}
