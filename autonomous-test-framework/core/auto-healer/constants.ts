'use strict';

/**
 * @fileoverview Constants of the healing engine. Application-agnostic: nothing here knows an application under test.
 */

/** @enum {string} How a heal was produced. */
export const HEAL_STRATEGY = Object.freeze({
  SELECTOR_HEAL: 'SELECTOR_HEAL',
  DATA_FIX: 'DATA_FIX',
  /** A page-object locator that finds nothing is replaced by the one the page showed when the test failed. */
  PAGE_OBJECT_LOCATOR: 'PAGE_OBJECT_LOCATOR',
  AGENTIC_RAG_LLM: 'AGENTIC_RAG_LLM',
} as const);

export type HealStrategy = typeof HEAL_STRATEGY[keyof typeof HEAL_STRATEGY];

/** @enum {string} Where a heal stands. Only VERIFIED heals stay in a spec file. */
export const HEAL_STATUS = Object.freeze({
  /** A replacement body exists in memory; nothing has been written. */
  PROPOSED: 'PROPOSED',
  /** Written to the spec file, not yet re-run. */
  APPLIED: 'APPLIED',
  /** Written, re-run, and the test passed. */
  VERIFIED: 'VERIFIED',
  /** Written, re-run, and the test still failed; the file was put back. */
  VERIFY_FAILED: 'VERIFY_FAILED',
  /** The replacement asserts less than the original; never written. */
  WEAKENS_ASSERTION: 'WEAKENS_ASSERTION',
  /** The replacement asserts something else — another subject, matcher or expected value, or an assertion that may not run; never written. */
  CHANGES_ASSERTION: 'CHANGES_ASSERTION',
  /** The replacement brings in something the review rules forbid in a test (forced click, direct locator, sleep…); never written. */
  BREAKS_RULE: 'BREAKS_RULE',
  /** The unchanged test passed when run on its own: the failure came from load, shared state or timing, so nothing is healed. */
  PASSES_UNCHANGED: 'PASSES_UNCHANGED',
  /** No strategy produced a change. */
  NO_FIX: 'NO_FIX',
  /** Nothing in a test body can fix this failure (environment error, no test case key, failure outside the body). */
  NOT_HEALABLE: 'NOT_HEALABLE',
  /** Analysis was still running when the wait for it ended. */
  BUDGET_EXCEEDED: 'BUDGET_EXCEEDED',
  /** More tests failed than one run heals. */
  CAP_REACHED: 'CAP_REACHED',
  /** The spec file changed between analysis and writing, so the heal was not written. */
  STALE: 'STALE',
} as const);

export type HealStatus = typeof HEAL_STATUS[keyof typeof HEAL_STATUS];

/** Rule strategies tried, in order, for a failure message. The model is the fallback for everything else. */
export const ERROR_TO_STRATEGY: ReadonlyArray<{ pattern: RegExp; strategy: HealStrategy }> = Object.freeze([
  { pattern: /locator|getBy|element not found|resolved to \d+ elements/i, strategy: HEAL_STRATEGY.SELECTOR_HEAL },
  { pattern: /cannot read propert|of undefined|of null/i, strategy: HEAL_STRATEGY.DATA_FIX },
]);

/**
 * Failures of the environment, not of the test: the application or the network did not answer. Playwright has
 * already retried them, and no change to a test body makes them pass.
 */
export const ENVIRONMENT_ERROR = /\bnet::ERR_[A-Z_]+|\bNS_ERROR_[A-Z_]+|\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN)\b|page\.goto: Timeout/;

/** Limits of one healing session. */
export const HEAL_LIMITS = Object.freeze({
  /**
   * Distinct failures one run tries to heal. Tests that fail on the same locator are one failure, healed once; a run
   * with more distinct failures than this has a cause no heal fixes.
   */
  MAX_TESTS: 10,
  /** Model calls in flight at once. */
  LLM_CONCURRENCY: 2,
  /** Time analysis still in flight is given once the test run has ended. */
  SETTLE_BUDGET_MS: 120000,
  /** Output budget of one model call: a test body, not a file. */
  LLM_MAX_TOKENS: 4096,
  LLM_TEMPERATURE: 0.2,
  /** Characters of a page object given to the model as read-only context. */
  MAX_CONTEXT_CHARS: 24000,
  /** Remembered heals of similar failures shown to the model. */
  MAX_HISTORICAL_FIXES: 3,
  /** Characters of the failed page's element list given to the model. */
  MAX_SNAPSHOT_CHARS: 12000,
  /** Characters of one element's name or text in that list; a longer one is cut and cannot be chosen. */
  MAX_ELEMENT_LABEL_CHARS: 120,
  /**
   * Re-runs of the healed tests. A test whose first stale locator is healed can stop at the next one; each further
   * re-run heals that one too.
   */
  MAX_ROUNDS: 3,
});

/** @enum {string} What a healing session may change. */
export const HEAL_SCOPE = Object.freeze({
  /** A test body or a page-object locator. */
  ALL: 'ALL',
  /** Page-object locators only: the later rounds, where the test body has already been looked at. */
  PAGE_OBJECTS: 'PAGE_OBJECTS',
} as const);

export type HealScope = typeof HEAL_SCOPE[keyof typeof HEAL_SCOPE];

/** Name of the attachment Playwright adds to a failed test: the page as it stood, as an accessibility snapshot. */
export const ERROR_CONTEXT_ATTACHMENT = 'error-context';
