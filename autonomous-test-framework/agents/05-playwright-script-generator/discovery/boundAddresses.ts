'use strict';

/**
 * @fileoverview Addresses of the application under test that the approved test data names.
 * A step such as "the user navigates to {{somePageUrl}}" asks for an address directly. Discovery reaches states by
 * entry path or by acting on verified elements, so a page that is only ever addressed by its URL would never be
 * discovered: these are the addresses it opens itself, once it holds the session the test cases start from.
 * A test case may also write the address out — the user opens "/some/page" — instead of binding a token to it. Such
 * a path is opened the same way, but it is no binding: nothing that reasons about tokens ever sees it.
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

/** A path of the application written out in quotes: "/section/page". A lone "/" and a protocol-relative "//host" are not one. */
const QUOTED_PATH = /["'“‘](\/[A-Za-z0-9][^\s"'“”‘’]*)["'”’]/g;

/** A path with a placeholder for a record — /items/{itemId}, /items/:id, /items/<id> — names no page that can be opened. */
const TEMPLATED_PATH = /[{}<>]|%7B|\/:[A-Za-z]/i;

/** Every text of a UI test case that may name a page: its precondition and each step's action, data and expected results. */
function pageTexts(tc: AutomationTestCase): string[] {
  return [tc.precondition, ...tc.steps.flatMap((step) => [step.action, step.testData, ...step.expected])].map((text) => String(text ?? ''));
}

/** The path without its query, fragment or trailing punctuation, or undefined when it cannot be opened as written. */
function openablePath(quoted: string): string | undefined {
  if (TEMPLATED_PATH.test(quoted)) return undefined;
  const urlPath = quoted.split(/[?#]/)[0].replace(/[.,;:]+$/, '');
  return urlPath.length > 1 ? urlPath : undefined;
}

/**
 * The paths of the application that the test cases write out in quotes, in first-use order: `the user opens
 * "/section/page"`. Discovery opens them like a bound address, so a step that names one has a known state to request.
 * A test case of an API or a performance lane names endpoints, not pages, and is left out; so is a path with a
 * placeholder in it, which names no single page.
 * @param {AutomationTestCase[]} testCases
 * @returns {string[]} Path names, without query or fragment
 */
export function namedPaths(testCases: AutomationTestCase[]): string[] {
  const texts = testCases.filter((tc) => !tc.api && !tc.performance).flatMap(pageTexts);
  const paths = texts.flatMap((text) => [...text.matchAll(QUOTED_PATH)].map((match) => openablePath(match[1])));
  return [...new Set(paths.filter((urlPath): urlPath is string => Boolean(urlPath)))];
}
