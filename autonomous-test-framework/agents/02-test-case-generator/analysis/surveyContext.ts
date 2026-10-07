'use strict';

/**
 * @fileoverview Compacts the application survey into the lines one story's prompt carries. A survey names every
 * control on every page it opened; a story needs the ones its criteria are about, the headings that say where the
 * user is and the navigation that gets them there. Deterministic: the same survey and story give the same lines.
 */

import { ApplicationSurvey, SurveyPage } from '../../../core/types';
import {
  SURVEY_ENTRY_KIND, SurveyEntry, surveyEntries, surveyPageLabel,
} from '../../../core/aut/applicationSurvey';
import { SURVEY_PROMPT } from '../constants';
import { NormalizedStory } from './normalizeAnalysis';

/** Words too common to show that a surveyed name and a story are about the same thing. */
const COMMON_WORDS: ReadonlySet<string> = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'when', 'then', 'user', 'page', 'into', 'are', 'has', 'have',
  'can', 'not', 'its', 'all', 'any', 'you', 'your', 'will', 'must', 'should', 'each', 'only',
]);

/** Roles that take the user somewhere: kept ahead of other controls, since a step has to get to its page. */
const NAVIGATION_ROLES: ReadonlySet<string> = new Set(['link', 'tab', 'menuitem']);

/** @enum {number} Order in which names are kept when the cap is reached; a lower rank is kept first. */
const RANK = Object.freeze({
  SHARES_WORDS: 0, HEADING: 1, NAVIGATION: 2, ON_RELEVANT_PAGE: 3, TEXT_ON_RELEVANT_PAGE: 4, OTHER: 5, OTHER_TEXT: 6,
});

interface Candidate {
  entry: SurveyEntry;
  index: number;
  rank: number;
  score: number;
}

/**
 * The distinct words of a text that can show two texts are about the same thing: lower case, three characters or
 * more, a plural "s" removed.
 * @param {string} text
 * @returns {Set<string>}
 */
export function matchWords(text: string): Set<string> {
  const words = (String(text || '').toLowerCase().match(/[a-z0-9]+/g) || [])
    .filter((word) => word.length >= 3 && !COMMON_WORDS.has(word))
    .map((word) => (word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word));
  return new Set(words);
}

const shared = (words: Set<string>, others: Set<string>): number => [...words].filter((word) => others.has(word)).length;

function storyWords(story: NormalizedStory): Set<string> {
  return matchWords([
    story.title, story.goal, ...story.acceptanceCriteria.map((item) => item.text), ...story.businessRules.map((item) => item.text),
  ].join('\n'));
}

/** Whether a page is one the story is about: its title, the control that opened it or a name on it shares a word. */
function isRelevantPage(page: SurveyPage, scores: number[], words: Set<string>): boolean {
  const title = matchWords([page.overlay?.name, page.openedBy, ...page.headings].filter(Boolean).join(' '));
  return shared(title, words) > 0 || scores.some((score) => score > 0);
}

function rankOf(entry: SurveyEntry, score: number, relevantPage: boolean): number {
  // The survey is for naming controls in step actions. Page copy cannot be acted on and must never become an
  // expected result, so it is kept last however many words it shares with the story.
  if (entry.kind === SURVEY_ENTRY_KIND.TEXT) return relevantPage ? RANK.TEXT_ON_RELEVANT_PAGE : RANK.OTHER_TEXT;
  if (score > 0) return RANK.SHARES_WORDS;
  if (entry.kind === SURVEY_ENTRY_KIND.HEADING) return RANK.HEADING;
  if (NAVIGATION_ROLES.has(entry.kind)) return RANK.NAVIGATION;
  return relevantPage ? RANK.ON_RELEVANT_PAGE : RANK.OTHER;
}

function pageHeader(page: SurveyPage): string {
  if (page.overlay) {
    const label = surveyPageLabel(page);
    return `${label.charAt(0).toUpperCase()}${label.slice(1)}${page.openedBy ? ` (opened by "${page.openedBy}")` : ''}:`;
  }
  return page.openedBy ? `Page ${surveyPageLabel(page)}:` : `Page ${page.urlPath}:`;
}

function entryLine(entry: SurveyEntry): string {
  if (entry.kind === SURVEY_ENTRY_KIND.FIELD) return `- field "${entry.name}"${entry.detail ? ` (${entry.detail})` : ''}`;
  return `- ${entry.kind} "${entry.name}"`;
}

/** The candidates that fit the budget, most relevant first; every page that keeps a name costs one line for its header. */
function select(candidates: Candidate[], budget: number): Set<number> {
  const order = [...candidates].sort((a, b) => a.rank - b.rank || b.score - a.score || a.index - b.index);
  const kept = new Set<number>();
  const pages = new Set<number>();
  let used = 0;
  for (const candidate of order) {
    const cost = pages.has(candidate.entry.pageIndex) ? 1 : 2;
    if (used + cost > budget) continue;
    used += cost;
    pages.add(candidate.entry.pageIndex);
    kept.add(candidate.index);
  }
  return kept;
}

/**
 * The survey lines for one story's prompt: pages in survey order, each with the names kept for it, never more than
 * `maxLines` lines. When names had to be dropped the last line says how many, so the model does not read the list as
 * complete.
 * @param {ApplicationSurvey} survey
 * @param {NormalizedStory} story
 * @param {number} [maxLines]
 * @returns {string[]} Empty when the survey holds no name
 */
export function buildSurveyLines(survey: ApplicationSurvey, story: NormalizedStory, maxLines: number = SURVEY_PROMPT.MAX_LINES): string[] {
  const words = storyWords(story);
  const entries = surveyEntries(survey);
  const scores = entries.map((entry) => shared(matchWords(entry.name), words));
  const relevant = survey.pages.map((page, pageIndex) => isRelevantPage(page, scores.filter((_, idx) => entries[idx].pageIndex === pageIndex), words));
  const candidates: Candidate[] = entries.map((entry, index) => ({
    entry, index, score: scores[index], rank: rankOf(entry, scores[index], relevant[entry.pageIndex]),
  }));
  const total = candidates.length + new Set(entries.map((entry) => entry.pageIndex)).size;
  const kept = total <= maxLines ? new Set(candidates.map((candidate) => candidate.index)) : select(candidates, maxLines - 1);
  const lines = survey.pages.flatMap((page, pageIndex) => {
    const names = candidates.filter((candidate) => candidate.entry.pageIndex === pageIndex && kept.has(candidate.index));
    return names.length === 0 ? [] : [pageHeader(page), ...names.map((candidate) => entryLine(candidate.entry))];
  });
  const dropped = candidates.length - kept.size;
  return dropped > 0 ? [...lines, `(${dropped} more surveyed name(s) are not listed here.)`] : lines;
}
