'use strict';

/**
 * @fileoverview Checks an answer to a requirement question (Agent 01) before it is recorded. An agreement is no
 * address, element or value; an address of the application is recorded as its path; and a page said to require
 * authentication cannot be the sign-in page itself — recording it once made every "protected page" test open the
 * login form and call it protected.
 */

import { toAutPath } from '../aut/autBaseUrl';
import { ANSWER_CLASS, classifyAnswer } from './answerQuality';

/** Ambiguity categories whose answer is a concrete address, element or value, never "yes". */
export const VALUE_CATEGORIES: ReadonlySet<string> = new Set(['PAGE_URL', 'ELEMENT_IDENTIFICATION', 'TEST_VALUE']);

const PAGE_URL_CATEGORY = 'PAGE_URL';
const PROTECTED_QUESTION = /\b(?:requires? authentication|protected|signed-in only|private)\b/i;
const SIGN_IN_PATH = /\/(?:login|sign-?in|auth)\b/i;

/** What the guard is told. */
export interface RequirementAnswerCheck {
  question: string;
  category?: string;
  answer: string;
  /** The application's origin, when known. */
  baseURL?: string | null;
  /** The profile's discovery entry paths (the pages the application is entered at, typically the sign-in page). */
  entryPaths?: string[];
}

/** The answer as it is recorded, or why it is refused. */
export type RequirementAnswerVerdict = { ok: true; answer: string } | { ok: false; error: string };

function normalizePath(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

function isEntryPath(path: string, entryPaths: string[]): boolean {
  return entryPaths.some((entry) => normalizePath(entry).toLowerCase() === normalizePath(path).toLowerCase());
}

/**
 * Checks one answer: refuses an agreement for a value question, writes an address of the application as its path,
 * and refuses the sign-in page as the answer to a question about a page that requires authentication.
 * @param {RequirementAnswerCheck} check
 * @returns {RequirementAnswerVerdict}
 */
export function checkRequirementAnswer(check: RequirementAnswerCheck): RequirementAnswerVerdict {
  const answer = String(check.answer || '').trim();
  const category = String(check.category || '').toUpperCase();
  if (VALUE_CATEGORIES.has(category) && classifyAnswer(answer) === ANSWER_CLASS.AFFIRMATION) {
    return { ok: false, error: `"${answer}" is not an answer to this question: give the ${category === PAGE_URL_CATEGORY ? 'URL path' : category === 'TEST_VALUE' ? 'value' : 'exact text, label or name'} itself.` };
  }
  const aut = toAutPath(answer, check.baseURL);
  if (category === PAGE_URL_CATEGORY && aut.reason === 'different origin') {
    return { ok: false, error: `"${answer}" is not an address of the application under test${check.baseURL ? ` (${check.baseURL})` : ''}; give the page's path, e.g. /dashboard.` };
  }
  const path = aut.path;
  if (path && PROTECTED_QUESTION.test(check.question) && (SIGN_IN_PATH.test(path) || isEntryPath(path, check.entryPaths || []))) {
    return { ok: false, error: `${answer} is the sign-in page itself; give a page that only a signed-in user can open (e.g. /dashboard).` };
  }
  return { ok: true, answer: category === PAGE_URL_CATEGORY && path ? path : answer };
}
