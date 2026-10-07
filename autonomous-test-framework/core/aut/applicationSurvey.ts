'use strict';

/**
 * @fileoverview The application survey as data: what it names, where each name was seen, its fingerprint and its file.
 * Pure — the browser side lives with discovery; everything here is shared by the agents and evals that read a survey.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { ApplicationSurvey, SurveyPage, SurveySummary } from '../types';
import { projectPaths } from './projectPaths';
import { featureStemsOf, requirementScope } from './requirementScope';

/** @enum {string} What a surveyed name is, when it is not a control with a role of its own. */
export const SURVEY_ENTRY_KIND = Object.freeze({
  HEADING: 'heading',
  FIELD: 'field',
  TEXT: 'text',
} as const);

/** One name the survey saw, with what carries it and the page it was seen on. */
export interface SurveyEntry {
  name: string;
  /** Role of the control ("button", "link"), or a SURVEY_ENTRY_KIND. */
  kind: string;
  /** Kind of input, for a field ("email", "combobox"). */
  detail?: string;
  /** Index of the page in `survey.pages`. */
  pageIndex: number;
}

const FINGERPRINT_LENGTH = 12;

/**
 * Label of a surveyed page or of what was opened on it, e.g. `/items` or `dialog "Add item" on /items`.
 * @param {SurveyPage} page
 * @returns {string}
 */
export function surveyPageLabel(page: SurveyPage): string {
  if (page.overlay) return `${page.overlay.role}${page.overlay.name ? ` "${page.overlay.name}"` : ''} on ${page.urlPath}`;
  return page.openedBy ? `${page.urlPath} after opening "${page.openedBy}"` : page.urlPath;
}

/**
 * Every name a survey holds, in page order then headings, controls, fields and texts — the order they are listed in.
 * @param {ApplicationSurvey} survey
 * @returns {SurveyEntry[]}
 */
export function surveyEntries(survey: ApplicationSurvey): SurveyEntry[] {
  return (survey.pages || []).flatMap((page, pageIndex) => [
    ...(page.headings || []).map((name) => ({ name, kind: SURVEY_ENTRY_KIND.HEADING, pageIndex })),
    ...(page.controls || []).map((control) => ({ name: control.name, kind: control.role, pageIndex })),
    ...(page.fields || []).map((field) => ({ name: field.name, kind: SURVEY_ENTRY_KIND.FIELD, detail: field.kind, pageIndex })),
    ...(page.texts || []).map((name) => ({ name, kind: SURVEY_ENTRY_KIND.TEXT, pageIndex })),
  ]);
}

/**
 * Every name a survey shows a user: its entries plus the titles of the dialogs and menus it opened.
 * @param {ApplicationSurvey} survey
 * @returns {string[]}
 */
export function surveyNames(survey: ApplicationSurvey): string[] {
  const overlays = (survey.pages || []).flatMap((page) => (page.overlay?.name ? [page.overlay.name] : []));
  return [...new Set([...surveyEntries(survey).map((entry) => entry.name), ...overlays])];
}

/**
 * Hash of a survey's content. The capture time is left out, so two surveys of an unchanged application match.
 * @param {Pick<ApplicationSurvey, 'baseOrigin' | 'pages' | 'notOpened'>} survey
 * @returns {string}
 */
export function surveyFingerprint(survey: Pick<ApplicationSurvey, 'baseOrigin' | 'pages' | 'notOpened'>): string {
  const content = JSON.stringify({ baseOrigin: survey.baseOrigin, pages: survey.pages, notOpened: survey.notOpened });
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, FINGERPRINT_LENGTH);
}

/**
 * What the gate and the review page say about a survey.
 * @param {ApplicationSurvey} survey
 * @returns {SurveySummary}
 */
export function summarizeSurvey(survey: ApplicationSurvey): SurveySummary {
  return {
    capturedAt: survey.capturedAt,
    pages: survey.pages.map(surveyPageLabel),
    notOpened: [...survey.notOpened],
    fingerprint: survey.fingerprint,
  };
}

/**
 * File a requirement's survey is saved to: the standard stem of its first feature, or the requirement scope when no
 * feature has one.
 * @param {string} projectId
 * @param {any} analysis - analyzedRequirements artifact
 * @param {string} [surveyDir] - Defaults to the project's survey directory
 * @returns {string}
 */
export function surveyFileFor(projectId: string, analysis: any, surveyDir: string = projectPaths(projectId).surveyDir): string {
  const [stem] = [...featureStemsOf(analysis).values()];
  return path.join(surveyDir, `${stem || requirementScope(analysis)}.json`);
}

/**
 * Reads a survey from its file.
 * @param {string} file
 * @returns {ApplicationSurvey | null} null when the file does not exist or does not hold a survey
 */
export function loadSurvey(file: string): ApplicationSurvey | null {
  try {
    const survey = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return Array.isArray(survey?.pages) ? survey : null;
  } catch {
    return null;
  }
}

/**
 * Writes a survey to its file.
 * @param {string} file
 * @param {ApplicationSurvey} survey
 */
export function saveSurvey(file: string, survey: ApplicationSurvey): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(survey, null, 2)}\n`, 'utf-8');
}
