'use strict';

/**
 * @fileoverview Where the framework keeps its mutable state. One place decides it, so a test run (or a second
 * installation) can be pointed at another directory and never touches the state of a pipeline in progress.
 */

import * as path from 'path';

/** Directory that holds the pipeline database, the vector store and the caches. */
export const STATE_DIR_ENV = 'ARIA_STATE_DIR';
/** File that holds the project memory. */
export const MEMORY_FILE_ENV = 'ARIA_MEMORY_FILE';

const FRAMEWORK_ROOT = path.resolve(__dirname, '../..');
const DEFAULT_STATE_DIR = path.join(FRAMEWORK_ROOT, '.state');
const DEFAULT_MEMORY_FILE = path.join(FRAMEWORK_ROOT, 'core', 'project-memory', 'memory.json');

/**
 * The state directory: ARIA_STATE_DIR when set, else `.state` under the framework root.
 * @returns {string} Absolute path
 */
export function stateDir(): string {
  const configured = (process.env[STATE_DIR_ENV] || '').trim();
  return configured ? path.resolve(configured) : DEFAULT_STATE_DIR;
}

/**
 * A file or directory inside the state directory.
 * @param {...string} segments - Path below the state directory
 * @returns {string} Absolute path
 */
export function statePath(...segments: string[]): string {
  return path.join(stateDir(), ...segments);
}

/**
 * The project memory file: ARIA_MEMORY_FILE when set, else the file beside the memory engine.
 * @returns {string} Absolute path
 */
export function memoryFilePath(): string {
  const configured = (process.env[MEMORY_FILE_ENV] || '').trim();
  return configured ? path.resolve(configured) : DEFAULT_MEMORY_FILE;
}
