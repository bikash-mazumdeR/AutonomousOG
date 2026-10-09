'use strict';

/**
 * @fileoverview Address normalisation for the body validator. A test case may quote an address in full
 * ("https://<origin>/login"); a generated test asserts it as the path the configured baseURL resolves
 * (`toHaveURL('/login')`), because an absolute URL ties the test to one environment. The two are the same claim, so the
 * validator compares them in one form: an address on the application's origin — or on a gateway origin discovery
 * observed — is its path; any other address stays as written and may only be asserted as a quoted attribute value.
 */

import { toAutPath } from '../../../core/aut/autBaseUrl';

/** The origins a test case may name without naming an environment. */
export interface KnownOrigins {
  /** The application's own origin (its base URL), when configured. */
  aut?: string | null;
  /** Gateway origins discovery observed requests to. */
  gateways?: string[];
}

const ABSOLUTE_URL = /^https?:\/\//i;

/**
 * The path form of an address when it is on a known origin; `null` for an address on any other origin; the value
 * unchanged when it is not an address at all (a quoted text, a relative path).
 * @param {string} value
 * @param {KnownOrigins} [origins]
 * @returns {string | null}
 */
export function normalizeAddress(value: string, origins: KnownOrigins = {}): string | null {
  const text = String(value || '').trim();
  if (!ABSOLUTE_URL.test(text)) return text;
  for (const origin of [origins.aut, ...(origins.gateways || [])]) {
    const resolved = toAutPath(text, origin);
    if (resolved.path) return resolved.path;
  }
  return null;
}

/**
 * Whether a text is an address on another origin than the known ones — assertable only as a quoted attribute value.
 * @param {string} value
 * @param {KnownOrigins} [origins]
 * @returns {boolean}
 */
export function isOtherOriginAddress(value: string, origins: KnownOrigins = {}): boolean {
  return ABSOLUTE_URL.test(String(value || '').trim()) && normalizeAddress(value, origins) === null;
}

/**
 * Whether a text is an absolute address at all.
 * @param {string} value
 * @returns {boolean}
 */
export function isAbsoluteAddress(value: string): boolean {
  return ABSOLUTE_URL.test(String(value || '').trim());
}

/**
 * Code with the regular-expression escapes of path separators removed, so a path quoted by the test case is found in
 * `toHaveURL(/\/login$/)` as well as in `toHaveURL('/login')`.
 * @param {string} code
 * @returns {string}
 */
export function unescapePaths(code: string): string {
  return String(code).replace(/\\\//g, '/');
}

/**
 * The texts an expected result quotes, with every address on a known origin replaced by its path — the form an
 * assertion must use — and every other address kept as written.
 * @param {string[]} quoted - Raw quoted texts
 * @param {KnownOrigins} [origins]
 * @returns {string[]}
 */
export function normalizeQuotedTexts(quoted: readonly string[], origins: KnownOrigins = {}): string[] {
  const texts = quoted.map((text) => normalizeAddress(text, origins) ?? text);
  return [...new Set(texts)];
}

/**
 * The expected-result text extended with the path form of every known-origin address it names, so a value taken
 * from the text in either form passes the provenance check.
 * @param {string} expected
 * @param {KnownOrigins} [origins]
 * @returns {string}
 */
export function withNormalizedAddresses(expected: string, origins: KnownOrigins = {}): string {
  const addresses = [...String(expected).matchAll(/https?:\/\/[^\s"'“”‘’)]+/gi)].map((match) => match[0]);
  const paths = addresses.map((address) => normalizeAddress(address, origins)).filter((path): path is string => !!path);
  return paths.length > 0 ? `${expected}\n${[...new Set(paths)].join('\n')}` : expected;
}
