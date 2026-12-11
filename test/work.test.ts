// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { ImageDecodeError } from '../src/errors.ts';
import { DEFAULT_LIMITS } from '../src/limits.ts';
import { drive, Work } from '../src/work.ts';
import { expectCode, expectThrows } from './support/tools.ts';

describe('the budget of a call', () => {
  it('throws TIMEOUT at the first checkpoint after the time limit', () => {
    let clock = 0;
    const work = new Work({ ...DEFAULT_LIMITS, timeoutMs: 100 }, undefined, () => clock);
    clock = 100;
    work.checkpoint();
    clock = 101;
    const error = expectThrows(() => work.checkpoint(), 'TIMEOUT');
    expect(error.details).toEqual({ limit: 'timeoutMs', value: 100 });
    expect(work.checkpoints).toBe(2);
  });

  it('throws ABORTED at the first checkpoint after the signal fires', () => {
    const controller = new AbortController();
    const work = new Work(DEFAULT_LIMITS, controller.signal);
    work.checkpoint();
    controller.abort();
    expectThrows(() => work.checkpoint(), 'ABORTED');
  });

  it('counts a signal whose aborted flag cannot be read as aborted', () => {
    const signal = {
      addEventListener() {},
      get aborted(): boolean {
        throw new Error('boom');
      },
    };
    const work = new Work(DEFAULT_LIMITS, signal as unknown as AbortSignal);
    expectThrows(() => work.checkpoint(), 'ABORTED');
  });

  it('gives the event loop a turn while a long generator runs, so an abort arrives', async () => {
    const controller = new AbortController();
    const work = new Work(DEFAULT_LIMITS, controller.signal);
    function* forever(): Generator<void, number, void> {
      for (;;) {
        work.checkpoint();
        yield;
      }
    }
    const started = performance.now();
    setTimeout(() => controller.abort(), 20);
    const error = await expectCode(drive(forever(), work), 'ABORTED');
    expect(error).toBeInstanceOf(ImageDecodeError);
    expect(performance.now() - started).toBeLessThan(20 + 50);
  });
});
