'use strict';

/**
 * @fileoverview Values of the approved test data that a page may show as text.
 * A record a test case works on — the entry it opens, the row it checks — is named by its test data, and the page
 * often shows that name in an element with no role or label (a card, a table cell). Discovery leaves record content
 * out of the page map, so these values are the one exception it is told about: the record the test data names is
 * addressable, every other record stays out.
 */

import { AutomationTestCase } from '../contracts/automationTestCase';
import { DISCOVERY_SETTINGS } from '../constants';
import { KnownSecret, secretsIn } from '../../../core/aut/knownSecrets';

function isAbsoluteUrl(value: string): boolean {
  try {
    return /^[a-z][a-z0-9+.-]*:\/\//i.test(value) && !!new URL(value);
  } catch {
    return false;
  }
}

/**
 * The fixture values the test cases bind that could be shown as a line of text, in first-use order. A value read
 * from the environment is never inspected, a value that holds a secret is left out, and an address or a text too long
 * for one line is not something a page shows as an element's text.
 * @param {AutomationTestCase[]} testCases
 * @param {Record<string, unknown>} fixtureValues
 * @param {KnownSecret[]} [secrets] - Secret values no locator may hold
 * @returns {string[]}
 */
export function boundTexts(testCases: AutomationTestCase[], fixtureValues: Record<string, unknown>, secrets: KnownSecret[] = []): string[] {
  const texts = new Set<string>();
  for (const binding of testCases.flatMap((tc) => tc.steps.flatMap((step) => step.data))) {
    const value = binding.fixtureKey ? fixtureValues[binding.fixtureKey] : undefined;
    if (typeof value !== 'string') continue;
    const text = value.replace(/\s+/g, ' ').trim();
    if (!text || text.length > DISCOVERY_SETTINGS.MAX_TEXT_LENGTH || isAbsoluteUrl(text) || secretsIn(text, secrets).length > 0) continue;
    texts.add(text);
  }
  return [...texts];
}
