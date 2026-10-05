'use strict';

/**
 * @fileoverview Tails an NDJSON file and hands each event to a callback as it is appended. Used for the progress
 * stream AriaProgressReporter writes during a Playwright run: by the Agent 07 console to draw the live grid, and by
 * the Test Runner to start healing a test the moment it fails.
 *
 * Polling rather than fs.watch: the file is truncated at the start of every run and lives on a Windows filesystem,
 * where watch semantics around truncation are unreliable.
 */

import * as fs from 'fs';

/** Options of a tailer. */
export interface TailerOptions {
  /** Poll interval in milliseconds. */
  pollMs?: number;
  /** Told about a malformed line or a failed read; tailing continues. */
  onError?: (message: string, detail: Record<string, unknown>) => void;
}

/** A running tail. */
export interface NdjsonTailer {
  /** Starts from the beginning of the file. */
  start(): void;
  /** Reads what is left, then stops. */
  stop(): void;
}

const DEFAULT_POLL_MS = 300;

/**
 * Creates a tailer for one NDJSON file.
 * @param {string} file - Absolute path; it need not exist yet
 * @param {(event: any) => void} onEvent - Called once per complete line, in order
 * @param {TailerOptions} [options]
 * @returns {NdjsonTailer}
 */
export function createNdjsonTailer(file: string, onEvent: (event: any) => void, options: TailerOptions = {}): NdjsonTailer {
  let timer: NodeJS.Timeout | null = null;
  let offset = 0;
  let residual = '';

  const readNew = (): string => {
    if (!fs.existsSync(file)) return '';
    const { size } = fs.statSync(file);
    if (size < offset) { offset = 0; residual = ''; } // truncated by a new run
    if (size === offset) return '';
    const fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(size - offset);
    fs.readSync(fd, buffer, 0, buffer.length, offset);
    fs.closeSync(fd);
    offset = size;
    return buffer.toString('utf-8');
  };

  const drain = (): void => {
    try {
      const lines = (residual + readNew()).split('\n');
      residual = lines.pop() ?? '';
      for (const line of lines.filter((candidate) => candidate.trim())) {
        try {
          onEvent(JSON.parse(line));
        } catch {
          options.onError?.('Skipping malformed progress line', { line: line.slice(0, 120) });
        }
      }
    } catch (err: any) {
      options.onError?.('Progress tail failed', { error: err.message });
    }
  };

  return {
    start(): void {
      offset = 0;
      residual = '';
      if (timer) clearInterval(timer);
      timer = setInterval(drain, options.pollMs ?? DEFAULT_POLL_MS);
    },
    stop(): void {
      drain(); // final flush so the last events are never lost
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
