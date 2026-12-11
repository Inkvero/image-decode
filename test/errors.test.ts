// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { damaged, limitError, unsupported } from '../src/errors.ts';
import { ImageDecodeError } from '../src/index.ts';

describe('ImageDecodeError', () => {
  it('is an Error with a name, a code and details', () => {
    const error = new ImageDecodeError('NOT_JPEG', 'not a JPEG file');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ImageDecodeError');
    expect(error.code).toBe('NOT_JPEG');
    expect(error.details).toEqual({});
    expect(error.message).toBe('not a JPEG file');
  });

  it('has helpers that hold only fixed words and numbers', () => {
    expect(damaged('truncated', 12).details).toEqual({ reason: 'truncated', offset: 12 });
    expect(damaged('truncated', 12).code).toBe('DAMAGED');
    expect(unsupported('progressive', 2).details).toEqual({ reason: 'progressive', offset: 2 });
    expect(unsupported('progressive', 2).code).toBe('UNSUPPORTED');
    expect(limitError('maxPixels', 40_000_000, 'too many pixels').details).toEqual({ limit: 'maxPixels', value: 40_000_000 });
  });
});
