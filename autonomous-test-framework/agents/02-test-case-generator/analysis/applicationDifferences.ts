'use strict';

/**
 * @fileoverview The difference list: names a requirement quotes that the surveyed pages do not show as written.
 * The requirement decides what is tested, so a difference never changes a test case — it is reported to the human at
 * the gate, who knows whether the requirement or the application is behind. Deterministic; no model is asked.
 *
 * The survey sees only the pages it opened, so the wording is always "not found on the surveyed pages".
 */

import {
  APPLICATION_DIFFERENCE_STATUS, ApplicationDifference, ApplicationSurvey, SurveySummary, TestCase,
} from '../../../core/types';
import {
  SURVEY_ENTRY_KIND, SurveyEntry, surveyEntries, surveyPageLabel,
} from '../../../core/aut/applicationSurvey';
import { quotedTexts } from '../../../core/requirements/groundedText';
import { DIFFERENCE_MATCH } from '../constants';
import { NormalizedFeature, NormalizedStory, RequirementItem } from './normalizeAnalysis';

/**
 * A word, at most two words before a quoted text, that says the text is something else than a name on a page: a
 * message the application shows after an action (which a read-only survey never sees) or a value the user types.
 */
const NOT_A_NAME_BEFORE = new RegExp(
  '\\b(?:messages?|errors?|toast|notification|alert|warning|tooltip|validation|says|saying|reads|reading|stating|states|'
  + 'values?|enters?|entering|entered|types?|typing|typed|inputs?)\\b(?:\\s+[\\w-]+){0,2}\\s*[:,]?\\s*$', 'i',
);

/** The same, directly after the quoted text ("'Saved' message"). */
const NOT_A_NAME_AFTER = /^\s*(?:messages?|errors?|toast|notification|alert|warning|tooltip)\b/i;

/** Text that is an address, an account or a number rather than a name. */
const NOT_NAME_SHAPED = /^(?:https?:|\/)|:\/\/|@|\{\{|^[\d\s.,%:-]+$|[.!?]$/;

/** One whitespace, straight quotes, case kept: how two names are compared as written. */
const tidy = (text: string): string => String(text || '').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();

const nameWords = (text: string): Set<string> => new Set((tidy(text).toLowerCase().match(/[a-z0-9]+/g) || [])
  .map((word) => (word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word)));

/** Share of words two names have in common: shared words over all distinct words of both. */
function wordOverlap(a: string, b: string): number {
  const left = nameWords(a);
  const right = nameWords(b);
  const union = new Set([...left, ...right]);
  return union.size === 0 ? 0 : [...left].filter((word) => right.has(word)).length / union.size;
}

/** Whether the words around a quoted text say it is a message or a typed value rather than a name on a page. */
function readsAsMessageOrValue(text: string, quoted: string): boolean {
  const at = text.indexOf(quoted);
  if (at < 0) return false;
  const before = text.slice(0, at).replace(/["'“”‘’]\s*$/, '');
  const after = text.slice(at + quoted.length).replace(/^["'“”‘’]/, '');
  return NOT_A_NAME_BEFORE.test(before) || NOT_A_NAME_AFTER.test(after);
}

/**
 * The names a criterion quotes that a page could show: quoted text short enough to be a control's name, a label or a
 * heading. Left out: a sentence, an address, a number, a value of the story's test data, and text the criterion
 * introduces as a message or as something the user types.
 * @param {string} text - A criterion or business rule
 * @param {NormalizedStory} story
 * @returns {string[]}
 */
export function quotedNames(text: string, story: NormalizedStory): string[] {
  const values = new Set((story.testData || []).map((item) => tidy(item.value || '')).filter(Boolean));
  return quotedTexts(text).filter((quoted) => quoted.length <= DIFFERENCE_MATCH.MAX_NAME_LENGTH
    && quoted.split(/\s+/).length <= DIFFERENCE_MATCH.MAX_NAME_WORDS
    && !NOT_NAME_SHAPED.test(quoted)
    && !values.has(tidy(quoted))
    && !readsAsMessageOrValue(text, quoted));
}

/** Every name of a survey, the titles of the dialogs and menus it opened included. */
function namedEntries(survey: ApplicationSurvey): SurveyEntry[] {
  const overlays: SurveyEntry[] = survey.pages.flatMap((page, pageIndex) => (page.overlay?.name
    ? [{ name: page.overlay.name, kind: page.overlay.role, pageIndex }] : []));
  return [...surveyEntries(survey), ...overlays];
}

/** Copy holds a name when it contains it; a control, a field or a title has to be that name. */
const isCopy = (entry: SurveyEntry): boolean => entry.kind === SURVEY_ENTRY_KIND.TEXT || entry.kind === SURVEY_ENTRY_KIND.HEADING;

/** A count a control carries after its name — "New 17", "Filters (1)" — which changes with the data. */
const COUNT_SUFFIX = /\s*\(?\d[\d,.]*\)?$/;

/** A requirement writes a number it cannot know as N or [N]: "Showing 1–24 of N items". */
const NUMBER_PLACEHOLDER = /\[N\]|\bN\b/;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The name as a pattern in which each number placeholder stands for any number; undefined when it has none. */
function numberPattern(name: string): RegExp | undefined {
  if (!NUMBER_PLACEHOLDER.test(name)) return undefined;
  const source = name.split(/(\[N\]|\bN\b)/).map((part) => (NUMBER_PLACEHOLDER.test(part) ? '\\d[\\d,.]*' : escapeRegExp(part))).join('');
  return new RegExp(`^${source}$`);
}

/** Whether copy holds the name as whole words: "New" is not shown by "renewal" or by a longer name in other capitals. */
function holdsWords(shown: string, wanted: string): boolean {
  return new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(wanted)}([^A-Za-z0-9]|$)`).test(shown);
}

/** Whether an entry is the name: equal to it, equal but for a trailing count, or matching its number placeholders. */
function isName(entry: SurveyEntry, name: string, fold: (text: string) => string): boolean {
  const shown = fold(tidy(entry.name));
  const wanted = fold(tidy(name));
  return shown === wanted || shown.replace(COUNT_SUFFIX, '') === wanted;
}

function shows(entry: SurveyEntry, name: string): boolean {
  if (isName(entry, name, (text) => text) || numberPattern(tidy(name))?.test(tidy(entry.name))) return true;
  return isCopy(entry) && holdsWords(tidy(entry.name), tidy(name));
}

function whereSeen(entry: SurveyEntry, survey: ApplicationSurvey): string {
  const page = survey.pages[entry.pageIndex];
  // The title of a dialog is seen where the dialog is: "dialog "Add item" on /items" says both.
  if (page.overlay?.name === entry.name && entry.kind === page.overlay.role) return surveyPageLabel(page);
  return `${entry.kind} ${page.overlay ? 'in' : 'on'} ${surveyPageLabel(page)}`;
}

/** Where the surveyed pages show a name, or the nearest name they show instead. */
export interface NameSighting {
  /** SHOWN when the pages show the name as written; otherwise the status a difference would carry. */
  status: 'SHOWN' | 'DIFFERENT_CASE' | 'CLOSEST' | 'NOT_FOUND';
  /** The name as the pages write it, when it is not the name as asked. */
  shownAs?: string;
  /** Every place it was seen, e.g. `button in dialog "Filters" on /items`. */
  places: string[];
}

/**
 * Looks a name up in a survey: every place the surveyed pages show it, or the name they show in its place.
 * @param {string} name
 * @param {ApplicationSurvey} survey
 * @returns {NameSighting}
 */
export function locateName(name: string, survey: ApplicationSurvey): NameSighting {
  const entries = namedEntries(survey);
  const shown = entries.filter((entry) => shows(entry, name));
  if (shown.length > 0) return { status: 'SHOWN', places: [...new Set(shown.map((entry) => whereSeen(entry, survey)))] };
  // eslint-disable-next-line no-use-before-define -- compare is declared just below and shares these helpers
  const other = compare(name, entries, survey);
  if (!other || !other.closest) return { status: 'NOT_FOUND', places: [] };
  return { status: other.status as NameSighting['status'], shownAs: other.closest, places: other.page ? [other.page] : [] };
}

/** How one quoted name relates to the survey; undefined when the surveyed pages show it as written. */
function compare(name: string, entries: SurveyEntry[], survey: ApplicationSurvey): Pick<ApplicationDifference, 'status' | 'closest' | 'page'> | undefined {
  if (entries.some((entry) => shows(entry, name))) return undefined;
  // Other capitals count only when the whole name is the same: a longer text that happens to hold the word is not it
  const otherCase = entries.find((entry) => isName(entry, name, (text) => text.toLowerCase()));
  if (otherCase) return { status: APPLICATION_DIFFERENCE_STATUS.DIFFERENT_CASE, closest: otherCase.name, page: whereSeen(otherCase, survey) };
  let best: { entry: SurveyEntry; overlap: number } | undefined;
  for (const entry of entries) {
    const overlap = wordOverlap(name, entry.name);
    if (overlap >= DIFFERENCE_MATCH.CLOSEST_MIN_OVERLAP && (!best || overlap > best.overlap)) best = { entry, overlap };
  }
  if (best) return { status: APPLICATION_DIFFERENCE_STATUS.CLOSEST, closest: best.entry.name, page: whereSeen(best.entry, survey) };
  return { status: APPLICATION_DIFFERENCE_STATUS.NOT_FOUND };
}

/**
 * Lists every name the requirement quotes that the surveyed pages do not show as written, in feature, story and
 * criterion order.
 * @param {NormalizedFeature[]} features
 * @param {ApplicationSurvey} survey
 * @returns {ApplicationDifference[]}
 */
export function findApplicationDifferences(features: NormalizedFeature[], survey: ApplicationSurvey): ApplicationDifference[] {
  const entries = namedEntries(survey);
  const differences: ApplicationDifference[] = [];
  const forItem = (feature: NormalizedFeature, story: NormalizedStory, item: RequirementItem) => {
    for (const requirementText of quotedNames(item.text, story)) {
      const found = compare(requirementText, entries, survey);
      if (found) {
        differences.push({
          featureId: feature.id, userStoryId: story.id, criterionRef: item.id, criterionText: item.text, requirementText, ...found,
        });
      }
    }
  };
  features.forEach((feature) => feature.userStories.forEach((story) => [...story.acceptanceCriteria, ...story.businessRules]
    .forEach((item) => forItem(feature, story, item))));
  return differences;
}

/**
 * Attaches to each test case the differences of the criteria and rules it covers, so the reviewer sees them on the
 * test case they affect. A test case with none is left without the field.
 * @param {TestCase[]} testCases - Changed in place
 * @param {ApplicationDifference[]} differences
 */
export function attachDifferences(testCases: TestCase[], differences: ApplicationDifference[]): void {
  for (const testCase of testCases) {
    const own = differences.filter((difference) => difference.featureId === testCase.featureId
      && difference.userStoryId === testCase.userStoryId && testCase.requirementRefs.includes(difference.criterionRef));
    if (own.length > 0) testCase.applicationDifferences = own;
  }
}

/**
 * One difference as a sentence for the gate.
 * @param {ApplicationDifference} difference
 * @returns {string}
 */
export function describeDifference(difference: ApplicationDifference): string {
  const where = `[${difference.featureId}/${difference.userStoryId} ${difference.criterionRef}]`;
  const seen = difference.closest ? `"${difference.closest}"${difference.page ? ` (${difference.page})` : ''}` : '';
  const finding = {
    [APPLICATION_DIFFERENCE_STATUS.NOT_FOUND]: 'not found on the surveyed pages',
    [APPLICATION_DIFFERENCE_STATUS.DIFFERENT_CASE]: `the surveyed pages write it ${seen}`,
    [APPLICATION_DIFFERENCE_STATUS.CLOSEST]: `not found on the surveyed pages; the closest name there is ${seen}`,
  }[difference.status];
  return `Application difference ${where}: the requirement names "${difference.requirementText}" — ${finding}`;
}

/**
 * The warnings a survey adds at the gate: one per difference, and one per listed control that was not opened.
 * @param {ApplicationDifference[]} differences
 * @param {SurveySummary} summary
 * @returns {string[]}
 */
export function differenceWarnings(differences: ApplicationDifference[], summary: SurveySummary): string[] {
  return [
    ...differences.map(describeDifference),
    // The list is the project's pool of safe controls, so most of it belongs to pages another requirement is about
    ...(summary.notOpened.length > 0
      ? [`Application survey: ${summary.notOpened.length} control(s) of discovery.survey.open are not on the pages this requirement `
        + `names and were not opened: ${summary.notOpened.map((name) => `"${name}"`).join(', ')}`]
      : []),
  ];
}
