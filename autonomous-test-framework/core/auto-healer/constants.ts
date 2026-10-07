'use strict';

/**
 * @fileoverview Constants of the healing engine. Application-agnostic: nothing here knows an application under test.
 */

/** @enum {string} How a heal was produced. */
export const HEAL_STRATEGY = Object.freeze({
  SELECTOR_HEAL: 'SELECTOR_HEAL',
  DATA_FIX: 'DATA_FIX',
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
  /** Tests one run tries to heal; a run with more failures than this has a cause no test-body change fixes. */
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
});
