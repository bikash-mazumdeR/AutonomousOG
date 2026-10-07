'use strict';

/**
 * @fileoverview Answers the application survey can suggest for an open question about a test case.
 *
 * The survey knows what the application looks like on the pages it opened: what a control is called and where it is.
 * So it can suggest an answer to a question about a name or a place — never to a question about what should happen,
 * which only the requirement and the human reviewer can answer. A suggestion is evidence put in front of the
 * reviewer, who accepts, edits or ignores it: nothing here answers a question by itself.
 */

import { ApplicationSurvey } from '../../../core/types';
import { quotedTexts } from '../../../core/requirements/groundedText';
import { SURVEY_SUGGESTION } from '../constants';
import { NameSighting, locateName } from './applicationDifferences';

/** The part of an open question a suggestion is built from. */
export interface SuggestibleQuestion {
  kind?: string;
  question?: string;
  detail?: string;
  subject?: string;
  /** The names the question's source gave for what it could not find, exactly as the test case writes them. */
  names?: string[];
  surveySuggestion?: SurveySuggestion;
}

/** What the survey suggests for one question. */
export interface SurveySuggestion {
  /** The suggestion as a sentence the reviewer can submit as the answer. */
  answer: string;
  /** Every name the question quotes is on the surveyed pages exactly as written. */
  exact: boolean;
  /** When the survey was taken: the application may have changed since. */
  capturedAt: string;
  names: Array<{ name: string } & NameSighting>;
}

/** Text that is a sentence, an address, a data token or a code identifier rather than a name on a page. */
const NOT_A_NAME = /^(?:https?:|\/)|\{\{|[.!?]$|^[a-z]+(?:[A-Z][a-z0-9]*)+$/;

/** The names a question quotes that a page could show. */
function namesAsked(question: SuggestibleQuestion): string[] {
  const quoted = quotedTexts([question.detail || question.question, question.subject].filter(Boolean).join('\n'));
  // The names the source stated come first: they are the test case's own wording, where a quote in prose may not be
  const names = [...new Set([...(question.names || []), ...quoted])];
  return names.filter((name) => name.length <= SURVEY_SUGGESTION.MAX_NAME_LENGTH
    && name.split(/\s+/).length <= SURVEY_SUGGESTION.MAX_NAME_WORDS && !NOT_A_NAME.test(name)).slice(0, SURVEY_SUGGESTION.MAX_NAMES);
}

function sentenceFor(name: string, sighting: NameSighting): string {
  const places = sighting.places.slice(0, SURVEY_SUGGESTION.MAX_PLACES).join('; ');
  if (sighting.status === 'SHOWN') return `"${name}" is shown as ${places}.`;
  return `"${name}" is written "${sighting.shownAs}" (${places}).`;
}

/**
 * The survey's suggestion for an open question, when the question is about a name or a place and the surveyed pages
 * show at least one of the names it quotes, as written or in other capitals.
 * @param {SuggestibleQuestion} question
 * @param {ApplicationSurvey | null | undefined} survey
 * @returns {SurveySuggestion | undefined}
 */
export function suggestFromSurvey(question: SuggestibleQuestion, survey: ApplicationSurvey | null | undefined): SurveySuggestion | undefined {
  if (!survey || !SURVEY_SUGGESTION.KINDS.includes(String(question.kind || ''))) return undefined;
  // Only a name the pages show, as written or in other capitals. A merely similar name is a hint for the difference
  // list, not an answer: on a page that was not opened, the nearest name belongs to something else.
  const names = namesAsked(question).map((name) => ({ name, ...locateName(name, survey) }))
    .filter((found) => found.status === 'SHOWN' || found.status === 'DIFFERENT_CASE');
  if (names.length === 0) return undefined;
  return {
    answer: `Application survey: ${names.map((found) => sentenceFor(found.name, found)).join(' ')}`,
    exact: names.every((found) => found.status === 'SHOWN'),
    capturedAt: survey.capturedAt,
    names,
  };
}

/**
 * Puts the survey's suggestion on every open question of the reviewed test cases, replacing any earlier one. The
 * questions themselves are left as they are.
 * @param {any} reviewedTestCases - reviewedTestCases artifact (changed in place)
 * @param {ApplicationSurvey | null | undefined} survey
 * @returns {number} Questions that received a suggestion
 */
export function attachSurveySuggestions(reviewedTestCases: any, survey: ApplicationSurvey | null | undefined): number {
  const testCases: any[] = reviewedTestCases?.reviewedZephyrExport?.testCases || [];
  const questions: SuggestibleQuestion[] = [
    ...testCases.flatMap((tc) => (Array.isArray(tc?.openClarifications) ? tc.openClarifications : [])),
    ...(Array.isArray(reviewedTestCases?.openClarifications) ? reviewedTestCases.openClarifications : []),
  ];
  let suggested = 0;
  for (const question of questions) {
    const suggestion = suggestFromSurvey(question, survey);
    if (suggestion) {
      question.surveySuggestion = suggestion;
      suggested += 1;
    } else {
      delete question.surveySuggestion;
    }
  }
  return suggested;
}
