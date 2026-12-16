// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0

import { ImageDecodeError } from './errors.ts';
import type { DecodeLimits } from './limits.ts';
import { isAborted } from './options.ts';

/**
 * The budget of one call: the limits, the time limit and the abort signal. Every loop over the input calls
 * `checkpoint` at least once per bounded slice of work, so no step runs long unchecked. The counters let the tests
 * show that the work is linear in the size of the input: `steps` counts the bytes the loops visit (for PNG, each
 * byte of the chunk structure once), `checkpoints` the checks made.
 */
export class Work {
  readonly limits: DecodeLimits;
  private readonly signal: AbortSignal | undefined;
  private readonly now: () => number;
  private readonly started: number;
  checkpoints = 0;
  steps = 0;
  /** Blocks of 8 x 8 coefficients decoded (every component). */
  blocks = 0;
  /** PNG: inflated bytes taken from zlib. */
  inflated = 0;
  /** PNG: rows unfiltered. */
  rows = 0;
  /** PNG: checks made by the timer that runs while the call waits on zlib; not in `checkpoints`, as their number depends on timing. */
  watchdogChecks = 0;

  constructor(limits: DecodeLimits, signal: AbortSignal | undefined, now: () => number = () => performance.now()) {
    this.limits = limits;
    this.signal = signal;
    this.now = now;
    this.started = now();
  }

  /** Throws `ABORTED` when the signal is aborted and `TIMEOUT` when the time limit has passed. */
  checkpoint(): void {
    this.checkpoints += 1;
    this.check();
  }

  /** The same check as `checkpoint`, counted in `watchdogChecks`: for the timer that runs while the call waits on zlib. */
  watch(): void {
    this.watchdogChecks += 1;
    this.check();
  }

  private check(): void {
    if (this.signal && isAborted(this.signal)) throw new ImageDecodeError('ABORTED', 'the call was aborted');
    if (this.now() - this.started > this.limits.timeoutMs) {
      const value = this.limits.timeoutMs;
      throw new ImageDecodeError('TIMEOUT', `the call took longer than ${value} ms (limit timeoutMs)`, { limit: 'timeoutMs', value });
    }
  }
}

/** A macrotask, so that timers, I/O and the abort signal's events run before the work continues. */
const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Time the work runs between two turns given to the event loop. */
const SLICE_MS = 8;

/**
 * Runs a generator to the end and returns its result. It yields between small steps; after each slice of
 * `SLICE_MS` it gives the event loop a turn (so an abort can arrive) and checks the budget.
 */
export async function drive<T>(steps: Generator<void, T, void>, work: Work): Promise<T> {
  let slice = performance.now();
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (performance.now() - slice > SLICE_MS) {
      await nextTurn();
      work.checkpoint();
      slice = performance.now();
    }
  }
}

/** Runs a generator to the end without giving the event loop a turn (for tests and synchronous callers). */
export function runSync<T>(steps: Generator<void, T, void>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}
