/**
 * @fileoverview Fixture file paths for generated tests.
 * A test data value may name a file a step uploads, written relative to the framework root. A relative path is
 * resolved against the directory the test run was started from, so the same test would find its file when run from
 * the framework directory and miss it from anywhere else. Resolving here makes the run independent of that.
 */

import * as fs from 'fs';
import * as path from 'path';

/** The framework root: this file lives in <root>/tests/helpers. */
const FRAMEWORK_ROOT = path.resolve(__dirname, '..', '..');

function isFixtureFile(value: unknown): value is string {
  if (typeof value !== 'string' || path.isAbsolute(value) || !/[\\/]/.test(value)) return false;
  const candidate = path.resolve(FRAMEWORK_ROOT, value);
  return fs.existsSync(candidate) && fs.statSync(candidate).isFile();
}

/**
 * Returns the test data with every value that names an existing file under the framework root replaced by its
 * absolute path. Every other value is returned as it is.
 * @param {T} data - The project's fixture data
 * @returns {T}
 */
export function withFixtureFiles<T extends Record<string, unknown>>(data: T): T {
  const resolved = Object.entries(data).map(([key, value]) => [key, isFixtureFile(value) ? path.resolve(FRAMEWORK_ROOT, value) : value]);
  return Object.fromEntries(resolved) as T;
}
