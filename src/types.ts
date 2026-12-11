// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

/** A decoded image: one byte of luma (Y, 0 to 255) per pixel, row by row from the top left. */
export interface LumaImage {
  width: number;
  height: number;
  /** `width * height` bytes. */
  data: Uint8Array;
}
