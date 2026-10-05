'use strict';

/**
 * @fileoverview Tells a discovery failure that says something about the test case from one that only says the run was
 * interrupted. An interruption is retried, and when it persists it is reported to the environment — never to the
 * reviewer of a test case that has nothing wrong with it.
 */

import { MissingItem } from '../../../core/readiness/readinessTypes';
import { READINESS_RULE } from '../../../core/readiness/readinessConstants';

/**
 * Error messages of failures that do not depend on the test case. An element action that times out
 * (`locator.click: Timeout`) is deliberately absent: the element the step needs is not there, which is a finding.
 */
const TRANSIENT_FAILURES: readonly RegExp[] = Object.freeze([
  // The browser could not load a page: network errors and navigation timeouts
  /\bnet::ERR_[A-Z_]+/,
  /\bNS_ERROR_[A-Z_]+/,
  /\bpage\.(?:goto|reload|goBack|goForward|waitForLoadState|waitForURL): Timeout\b/,
  // The model service did not answer
  /exceeded the maximum allowed duration/i,
  /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|EPIPE)\b|socket hang up/i,
  /\bthrottl|rate.?limit|too many requests|overloaded|service unavailable|bad gateway|gateway time-?out/i,
]);

/**
 * Whether an error thrown during discovery is an interruption rather than a finding about the test case.
 * @param {unknown} err
 * @returns {boolean}
 */
export function isTransientFailure(err: unknown): boolean {
  const message = String((err as any)?.message ?? err ?? '');
  return TRANSIENT_FAILURES.some((pattern) => pattern.test(message));
}

/** First line of an error message: Playwright appends a multi-line call log that says nothing a reader can act on. */
function firstLine(message: string): string {
  return String(message || '').split('\n')[0].trim();
}

/**
 * The gap reported when an interruption outlasted every attempt. It carries no test case facts and one subject, so a
 * run that was interrupted for ten test cases raises one environment question, not ten review questions.
 * @param {string} reason - What interrupted discovery
 * @param {number} attempts - Attempts made
 * @returns {MissingItem}
 */
export function interruptedItem(reason: string, attempts: number): MissingItem {
  return {
    kind: 'AUT_UNREACHABLE',
    ruleId: READINESS_RULE.DISCOVERY_INTERRUPTED,
    subject: READINESS_RULE.DISCOVERY_INTERRUPTED,
    detail: `Discovery was interrupted and gave up after ${attempts} attempt(s): ${firstLine(reason)}`,
  };
}
