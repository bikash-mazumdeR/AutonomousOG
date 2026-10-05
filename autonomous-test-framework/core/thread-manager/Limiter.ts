'use strict';

/**
 * @fileoverview Bounds how many asynchronous tasks run at once. Unlike Mutex, a waiting task never times out: it is
 * for long work such as model calls, where waiting minutes for a slot is expected.
 */

/** Runs a task when a slot is free and resolves with its result. */
export type Limiter = <T>(task: () => Promise<T>) => Promise<T>;

/**
 * Creates a limiter that runs at most `max` tasks at a time, in the order they were given.
 * @param {number} max - Tasks in flight at once (at least 1)
 * @returns {Limiter}
 */
export function createLimiter(max: number): Limiter {
  const slots = Math.max(1, Math.floor(max));
  const waiting: Array<() => void> = [];
  let active = 0;
  const release = (): void => {
    active -= 1;
    waiting.shift()?.();
  };
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= slots) await new Promise<void>((resolve) => { waiting.push(resolve); });
    active += 1;
    try {
      return await task();
    } finally {
      release();
    }
  };
}
