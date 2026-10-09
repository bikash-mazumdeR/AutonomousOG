'use strict';

/**
 * @fileoverview Environment loading and base-URL resolution for the application under test, independent of the
 * working directory. Tests never fall back to a default URL: a missing base URL would point the browser at whatever
 * happens to run locally (for example the ARIA UI) and every test would fail for the wrong reason.
 */

import * as path from 'path';
import * as dotenv from 'dotenv';
import { FRAMEWORK_ROOT } from './projectPaths';

/** The framework's .env file, resolved from the framework root rather than the current working directory. */
export const FRAMEWORK_ENV_FILE = path.join(FRAMEWORK_ROOT, '.env');

/** Env var holding the base URL when the AUT profile names none. */
export const DEFAULT_BASE_URL_ENV = 'AUT_BASE_URL';

/**
 * Loads the framework .env wherever the process was started from (IDE, workspace root, CI). Variables already set in
 * the environment win.
 */
export function loadFrameworkEnv(): void {
  dotenv.config({ path: FRAMEWORK_ENV_FILE });
}

/** Result of normalising an address against the application's origin. */
export interface AutPath {
  /** Path (with query) when the address is on the application's origin or already relative. */
  path?: string;
  /** Why no path was produced. */
  reason?: 'different origin' | 'not an address';
  /** The origin the address belongs to, when it is absolute. */
  origin?: string;
}

/**
 * Normalises an address: an absolute URL on the application's origin becomes its path (with query), a relative path
 * is returned as is, an address on another origin yields no path. "https://<origin>/login" becomes "/login".
 * @param {string} value - A URL or path as a human or a model wrote it
 * @param {string | null | undefined} baseURL - The application's base URL (origin), when known
 * @returns {AutPath}
 */
export function toAutPath(value: string, baseURL?: string | null): AutPath {
  const text = String(value || '').trim().replace(/^["'“‘]|["'”’]$/g, '');
  if (/^\/(?!\/)/.test(text)) return { path: text };
  if (!/^https?:\/\//i.test(text)) return { reason: 'not an address' };
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { reason: 'not an address' };
  }
  let base: URL | null = null;
  try {
    base = baseURL ? new URL(baseURL) : null;
  } catch {
    base = null;
  }
  if (base && parsed.origin.toLowerCase() === base.origin.toLowerCase()) {
    return { path: `${parsed.pathname}${parsed.search}` || '/', origin: parsed.origin };
  }
  return { reason: 'different origin', origin: parsed.origin };
}

/**
 * Whether a base URL is a bare origin (no path, query or hash), as the AUT profile requires; a path belongs in
 * discovery.entryPaths.
 * @param {string} value
 * @returns {string | null} The problem, or null when the value is an origin
 */
export function baseUrlProblem(value: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(String(value || '').trim());
  } catch {
    return 'is not a valid URL';
  }
  if (!/^https?:$/.test(parsed.protocol)) return 'must use http or https';
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    return `must be an origin (${parsed.origin}); put "${parsed.pathname}${parsed.search}" in discovery.entryPaths instead`;
  }
  return null;
}

/**
 * Base URL of the application under test: the AUT profile's variable first, then AUT_BASE_URL.
 * @param {string} [baseUrlEnv] - Env var named by the AUT profile
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 * @throws {Error} When no base URL is configured
 */
export function resolveAutBaseUrl(baseUrlEnv?: string, env: NodeJS.ProcessEnv = process.env): string {
  const names = [...new Set([baseUrlEnv, DEFAULT_BASE_URL_ENV].filter((name): name is string => Boolean(name)))];
  const value = names.map((name) => String(env[name] || '').trim()).find(Boolean);
  if (value) return value;
  throw new Error(`No base URL for the application under test: set ${names.join(' or ')} in ${FRAMEWORK_ENV_FILE} or in the environment. `
    + 'Tests never fall back to a default URL.');
}
