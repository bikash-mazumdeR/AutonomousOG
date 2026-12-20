'use strict';

/**
 * @fileoverview Rule-based heals. Each takes the body of the failing test and returns a replacement body, or null
 * when it has nothing to change. None reads or writes a file, and none guesses: a selector is replaced only by one an
 * earlier heal confirmed. Everything else is left to the model.
 */

import { ERROR_TO_STRATEGY, HEAL_STRATEGY, HealStrategy } from './constants';
import { HealCandidate } from './types';

/**
 * A Playwright locator as an error message prints it: one call, or a chain of them (a locator inside a container),
 * each with one level of nested parentheses.
 */
const LOCATOR_STEP = '(?:getByTestId|getByRole|getByLabel|getByText|getByPlaceholder|getByTitle|getByAltText|locator)\\((?:[^()]|\\([^()]*\\))*\\)';
const LOCATOR_CALL = new RegExp(`${LOCATOR_STEP}(?:\\.${LOCATOR_STEP})*`);
const UNGUARDED_DATA = /(\btcData\[[^\]]+\])\.value\b/g;

/**
 * The locator a failure message names, e.g. `getByRole('button', { name: 'Save' })`.
 * @param {string} errorMessage
 * @returns {string | null}
 */
export function failingLocator(errorMessage: string): string | null {
  return String(errorMessage || '').match(LOCATOR_CALL)?.[0] ?? null;
}

/** Swaps the failing locator for the one an earlier, confirmed heal replaced it with. */
function healSelector(body: string, errorMessage: string, knownSelectors: Record<string, string>): HealCandidate | null {
  const broken = failingLocator(errorMessage);
  const healed = broken ? knownSelectors[broken] : undefined;
  if (!broken || !healed || !body.includes(broken)) return null;
  return {
    after: body.split(broken).join(healed),
    strategyUsed: HEAL_STRATEGY.SELECTOR_HEAL,
    description: `Replaced ${broken} with ${healed}, which an earlier heal confirmed`,
    selectorFixed: { broken, healed },
  };
}

/** Guards a read of test data that may be missing. */
function healData(body: string): HealCandidate | null {
  const after = body.replace(UNGUARDED_DATA, '$1?.value');
  if (after === body) return null;
  return {
    after,
    strategyUsed: HEAL_STRATEGY.DATA_FIX,
    description: 'Guarded a test data read that may be undefined',
  };
}

const RULES: Readonly<Record<string, (body: string, errorMessage: string, knownSelectors: Record<string, string>) => HealCandidate | null>> = Object.freeze({
  [HEAL_STRATEGY.SELECTOR_HEAL]: healSelector,
  [HEAL_STRATEGY.DATA_FIX]: (body: string) => healData(body),
});

/**
 * Rule strategies that apply to a failure message, in order.
 * @param {string} errorMessage
 * @returns {HealStrategy[]}
 */
export function strategiesFor(errorMessage: string): HealStrategy[] {
  return ERROR_TO_STRATEGY.filter(({ pattern }) => pattern.test(errorMessage)).map(({ strategy }) => strategy);
}

/**
 * The first rule-based heal that changes the test body.
 * @param {string} body - Body of the failing test
 * @param {string} errorMessage
 * @param {Record<string, string>} knownSelectors - Broken selector → confirmed replacement
 * @returns {HealCandidate | null}
 */
export function proposeByRules(body: string, errorMessage: string, knownSelectors: Record<string, string>): HealCandidate | null {
  for (const strategy of strategiesFor(errorMessage)) {
    const candidate = RULES[strategy]?.(body, errorMessage, knownSelectors);
    if (candidate && candidate.after !== body) return candidate;
  }
  return null;
}
