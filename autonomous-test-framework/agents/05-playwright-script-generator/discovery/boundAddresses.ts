'use strict';

/**
 * @fileoverview Addresses of the application under test that the approved test data names.
 * A step such as "the user navigates to {{somePageUrl}}" asks for an address directly. Discovery reaches states by
 * entry path or by acting on verified elements, so a page that is only ever addressed by its URL would never be
 * discovered: these are the addresses it opens itself, once it holds the session the test cases start from.
 */

import { AutomationTestCase } from '../contracts/automationTestCase';

/** A data token whose value is an address of the application under test. */
export interface BoundAddress {
  token: string;
  /** Path of the address, as a page state records it. */
  urlPath: string;
}

function originOf(value: string): string | undefined {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The tokens the test cases bind to an absolute address on the application's own origin, in first-use order.
 * Addresses on another origin are not the application under test, and a value read from the environment is never
 * inspected — it may be a secret.
 * @param {AutomationTestCase[]} testCases
 * @param {Record<string, unknown>} fixtureValues
 * @param {string | null} baseURL - Base URL of the application under test
 * @returns {BoundAddress[]}
 */
export function boundAddresses(testCases: AutomationTestCase[], fixtureValues: Record<string, unknown>, baseURL: string | null): BoundAddress[] {
  const origin = baseURL ? originOf(baseURL) : undefined;
  if (!origin) return [];
  const found = new Map<string, BoundAddress>();
  for (const binding of testCases.flatMap((tc) => tc.steps.flatMap((step) => step.data))) {
    const value = binding.fixtureKey ? fixtureValues[binding.fixtureKey] : undefined;
    if (typeof value !== 'string' || originOf(value) !== origin || found.has(binding.token)) continue;
    found.set(binding.token, { token: binding.token, urlPath: new URL(value).pathname });
  }
  return [...found.values()];
}
