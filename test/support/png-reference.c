/*
 * Copyright 2026 The Inkvero Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * libpng as a reference reader for the tests.
 * Reads one PNG file with libpng's classic API, no gamma, no colour handling, and writes:
 *   stdout: "W H\n" then W*H*4 bytes of RGBA (palette expanded, tRNS to alpha, grey to RGB, alpha 255 added).
 *   stderr: one line per warning: "warning <chunk-type-hex> <libpng message>"; on error "error <chunk-type-hex> <message>".
 * The chunk type is libpng's own state at the time (png_get_io_chunk_type), not text from the file.
 * Exit 0: decoded (warnings may be on stderr); 1: libpng error; 2: usage or I/O.
 * png_read_end is called, so the zlib stream end, its Adler-32, and the chunks after IDAT are read too.
 */
#include <png.h>
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void on_warning(png_structp png, png_const_charp msg) {
  fprintf(stderr, "warning %08x %s\n", (unsigned)png_get_io_chunk_type(png), msg);
}

static void on_error(png_structp png, png_const_charp msg) {
  fprintf(stderr, "error %08x %s\n", (unsigned)png_get_io_chunk_type(png), msg);
  png_longjmp(png, 1);
}

int main(int argc, char **argv) {
  if (argc != 2) {
    fprintf(stderr, "usage: pngref file.png\n");
    return 2;
  }
  FILE *f = fopen(argv[1], "rb");
  if (!f) return 2;
  png_structp png = png_create_read_struct(PNG_LIBPNG_VER_STRING, NULL, on_error, on_warning);
  png_infop info = png_create_info_struct(png);
  png_infop end = png_create_info_struct(png);
  png_bytep image = NULL;
  png_bytepp rows = NULL;
  if (setjmp(png_jmpbuf(png))) {
    png_destroy_read_struct(&png, &info, &end);
    free(rows);
    free(image);
    fclose(f);
    return 1;
  }
  png_init_io(png, f);
  png_read_info(png, info);
  png_uint_32 w = png_get_image_width(png, info);
  png_uint_32 h = png_get_image_height(png, info);
  int depth = png_get_bit_depth(png, info);
  int type = png_get_color_type(png, info);
  /* Samples as stored: expand palette and low bit depths, tRNS to alpha, grey to RGB, opaque alpha added. */
  if (type == PNG_COLOR_TYPE_PALETTE) png_set_palette_to_rgb(png);
  if (type == PNG_COLOR_TYPE_GRAY && depth < 8) png_set_expand_gray_1_2_4_to_8(png);
  if (png_get_valid(png, info, PNG_INFO_tRNS)) png_set_tRNS_to_alpha(png);
  if (depth == 16) png_set_strip_16(png);
  if (type == PNG_COLOR_TYPE_GRAY || type == PNG_COLOR_TYPE_GRAY_ALPHA) png_set_gray_to_rgb(png);
  png_set_add_alpha(png, 0xff, PNG_FILLER_AFTER);
  png_set_interlace_handling(png);
  png_read_update_info(png, info);
  size_t rowbytes = png_get_rowbytes(png, info);
  if (rowbytes != (size_t)w * 4) png_error(png, "probe: unexpected row size");
  image = malloc(rowbytes * h);
  rows = malloc(sizeof(png_bytep) * h);
  if (!image || !rows) png_error(png, "probe: out of memory");
  for (png_uint_32 y = 0; y < h; y++) rows[y] = image + y * rowbytes;
  png_read_image(png, rows);
  png_read_end(png, end);
  printf("%u %u\n", (unsigned)w, (unsigned)h);
  fwrite(image, 1, rowbytes * h, stdout);
  png_destroy_read_struct(&png, &info, &end);
  free(rows);
  free(image);
  fclose(f);
  return 0;
}
