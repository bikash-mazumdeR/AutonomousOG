'use strict';

/**
 * @fileoverview Turns verified page states into the application survey: the names a user sees, grouped by what
 * carries them. Pure — no browser. Locators, member names and anything addressed through an environment variable
 * stay behind in the page state; the survey holds visible names only.
 */

import { ApplicationSurvey, SurveyControl, SurveyField, SurveyPage } from '../../../core/types';
import { KnownSecret, secretsIn } from '../../../core/aut/knownSecrets';
import { surveyFingerprint } from '../../../core/aut/applicationSurvey';
import { SURVEY_SETTINGS } from '../constants';
import { PageElement, PageState } from '../discovery/pageMap';

/** Selector discovery writes for a field named by the unassociated label before it. */
const BESIDE_LABEL = /^label:text-is\(("(?:[^"\\]|\\.)*")\) \+ /;

const isStaticText = (element: PageElement): boolean => !element.role && (element.strategy === 'text' || element.strategy === 'textContains');

const isField = (element: PageElement): boolean => SURVEY_SETTINGS.FIELD_TAGS.includes(element.tag)
  || SURVEY_SETTINGS.FIELD_ROLES.includes(element.role || '');

/** The label before a field that takes no accessible name from it. */
function besideLabelOf(element: PageElement): string | undefined {
  const match = element.strategy === 'css' ? BESIDE_LABEL.exec(element.args[0] || '') : null;
  try {
    return match ? String(JSON.parse(match[1])) : undefined;
  } catch {
    return undefined;
  }
}

/** The name a user knows a field by: its label, then its accessible name or placeholder. */
function fieldName(element: PageElement): string | undefined {
  const byLocator = ['label', 'placeholder'].includes(element.strategy) ? element.args[0] : undefined;
  return besideLabelOf(element) || element.accessibleName || byLocator;
}

function unique<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (!key(item).trim() || seen.has(key(item))) return false;
    seen.add(key(item));
    return true;
  });
}

/**
 * The survey's view of one captured state.
 * @param {PageState} state
 * @param {string} [openedBy] - Name of the control whose click produced the state
 * @returns {SurveyPage}
 */
export function surveyPageOf(state: PageState, openedBy?: string): SurveyPage {
  // An `env` locator addresses the signed-in account; neither it nor its variable belongs in a survey.
  const elements = state.elements.filter((element) => element.strategy !== 'env');
  const fields: SurveyField[] = elements.filter(isField)
    .map((element) => ({ name: fieldName(element) || '', kind: element.inputType || element.role || element.tag }));
  const named = elements.filter((element) => !isField(element) && element.role && element.accessibleName);
  const controls: SurveyControl[] = named
    .filter((element) => element.role !== 'heading' && !SURVEY_SETTINGS.IGNORED_ROLES.includes(element.role as string))
    .map((element) => ({ role: element.role as string, name: element.accessibleName as string }));
  return {
    urlPath: state.urlPath,
    ...(state.overlay ? { overlay: { role: state.overlay.role, ...(state.overlay.name ? { name: state.overlay.name } : {}) } } : {}),
    ...(openedBy ? { openedBy } : {}),
    headings: unique(named.filter((element) => element.role === 'heading').map((element) => element.accessibleName as string), (name) => name),
    controls: unique(controls, (control) => `${control.role}|${control.name}`),
    fields: unique(fields, (field) => `${field.kind}|${field.name}`),
    texts: unique(elements.filter(isStaticText).map((element) => element.args[0] || ''), (text) => text),
  };
}

/**
 * What a capture shows that the page it was opened from does not: for a panel or a dialog that leaves the page
 * visible behind it, only what the click added is the opened view.
 * @param {SurveyPage} opened
 * @param {SurveyPage} base - The page the control was clicked on
 * @returns {SurveyPage}
 */
export function withoutBase(opened: SurveyPage, base: SurveyPage): SurveyPage {
  const headings = new Set(base.headings);
  const controls = new Set(base.controls.map((control) => `${control.role}|${control.name}`));
  const fields = new Set(base.fields.map((field) => `${field.kind}|${field.name}`));
  const texts = new Set(base.texts);
  return {
    ...opened,
    headings: opened.headings.filter((name) => !headings.has(name)),
    controls: opened.controls.filter((control) => !controls.has(`${control.role}|${control.name}`)),
    fields: opened.fields.filter((field) => !fields.has(`${field.kind}|${field.name}`)),
    texts: opened.texts.filter((text) => !texts.has(text)),
  };
}

/**
 * Number of names a survey page holds.
 * @param {SurveyPage} page
 * @returns {number}
 */
export function surveyPageSize(page: SurveyPage): number {
  return page.headings.length + page.controls.length + page.fields.length + page.texts.length;
}

/** A survey page without the names that hold a secret value. */
function withoutSecrets(page: SurveyPage, secrets: KnownSecret[]): SurveyPage {
  const clean = (name: string | undefined) => secretsIn(String(name || ''), secrets).length === 0;
  const overlay = page.overlay && !clean(page.overlay.name) ? { role: page.overlay.role } : page.overlay;
  return {
    ...page,
    ...(overlay ? { overlay } : {}),
    headings: page.headings.filter(clean),
    controls: page.controls.filter((control) => clean(control.name)),
    fields: page.fields.filter((field) => clean(field.name)),
    texts: page.texts.filter(clean),
  };
}

/**
 * Builds the survey from its captured pages. Every name holding a secret value — the signed-in account's identifier
 * is one — is dropped before the fingerprint is taken, so nothing saved, sent to a model or shown carries one.
 * @param {{ baseOrigin: string, pages: SurveyPage[], notOpened: string[] }} parts
 * @param {KnownSecret[]} secrets - The profile's secrets, credentials included
 * @param {Date} [now]
 * @returns {ApplicationSurvey}
 */
export function buildSurvey(
  parts: { baseOrigin: string; pages: SurveyPage[]; notOpened: string[] },
  secrets: KnownSecret[],
  now: Date = new Date(),
): ApplicationSurvey {
  const content = {
    baseOrigin: parts.baseOrigin,
    pages: parts.pages.map((page) => withoutSecrets(page, secrets)),
    notOpened: [...parts.notOpened],
  };
  return { capturedAt: now.toISOString(), ...content, fingerprint: surveyFingerprint(content) };
}

function originOf(value: string): string | undefined {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

const ADDRESS = /https?:\/\/[^\s'"`)<>\]]+/g;

const textOf = (value: any): string => String(typeof value === 'string' ? value : value?.text ?? value?.description ?? '');

/** Every text a value holds, whatever its shape: the analysis of another requirement keeps its addresses elsewhere. */
function textsIn(value: any): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(textsIn);
  return value && typeof value === 'object' ? Object.values(value).flatMap(textsIn) : [];
}

/**
 * The words a requirement uses, lower case, three letters or more. A control whose whole name is made of them is one
 * the requirement talks about.
 * @param {any} analysis - analyzedRequirements artifact
 * @returns {Set<string>}
 */
export function requirementWords(analysis: any): Set<string> {
  const text = [...textsIn(analysis?.features), ...textsIn(analysis?.businessRules), ...textsIn(analysis?.stateTransitions)].join('\n');
  return new Set(text.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) || []);
}

/** An address written with a placeholder for a record — /items/{itemId}, /items/:id — names no page that can be opened. */
const TEMPLATED = /[{}<>]|%7B|\/:[A-Za-z]/;

/**
 * Paths of the application under test that a requirement names: absolute addresses on the application's own origin,
 * wherever the analysis holds them — the extracted test data values and the acceptance criteria first, then every
 * other text of its features (descriptions, business rules, state transitions, integration points) — in first-use
 * order. The survey therefore follows the requirement it is given and knows no page of its own. An address on another
 * origin is not the application under test, and an address with a placeholder in it cannot be opened.
 * @param {any} analysis - analyzedRequirements artifact
 * @param {string | null} baseURL - Base URL of the application under test
 * @returns {string[]}
 */
export function requirementPaths(analysis: any, baseURL: string | null): string[] {
  const origin = baseURL ? originOf(baseURL) : undefined;
  if (!origin) return [];
  const stories = (analysis?.features || []).flatMap((feature: any) => feature?.userStories || []);
  const texts: string[] = [
    ...stories.flatMap((story: any) => [
      ...(story?.testDataValues || []).map((item: any) => String(item?.value ?? '')),
      ...(story?.acceptanceCriteria || []).map(textOf),
    ]),
    ...textsIn(analysis?.features), ...textsIn(analysis?.businessRules), ...textsIn(analysis?.stateTransitions),
    ...textsIn(analysis?.integrationPoints),
    // The answer a human gave to an open question is part of the requirement. The question is not: it may quote an
    // address the analyzer only guessed.
    ...(Array.isArray(analysis?.ambiguities) ? analysis.ambiguities : []).map((item: any) => String(item?.resolution ?? '')),
  ];
  const addresses = texts.flatMap((text) => text.match(ADDRESS) || []).map((address) => address.replace(/[.,;:\\]+$/, ''));
  return [...new Set(addresses
    .filter((address) => !TEMPLATED.test(address) && originOf(address) === origin)
    .map((address) => new URL(address).pathname))];
}
