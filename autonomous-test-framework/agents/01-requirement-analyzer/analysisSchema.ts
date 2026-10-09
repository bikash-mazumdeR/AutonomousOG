'use strict';

/**
 * @fileoverview Output schema for Agent 01's LLM analysis, checked on the parsed JSON before it is normalised.
 * The prompt describes this format; this module enforces it, so a story without criteria, a criterion without its
 * category prefix, an unknown ambiguity category or a reference to a story that does not exist is caught and sent back
 * to the model instead of being silently defaulted downstream.
 */

import { z } from 'zod';
import { AMBIGUITY_CATEGORY } from './ambiguities';

/** Category prefixes the prompt requires at the start of every acceptance criterion. */
export const CRITERION_CATEGORIES = ['functional', 'ui', 'performance', 'security', 'accessibility', 'error-handling'] as const;

/** Prefix of every schema issue, so a reader can tell them apart from story-structure issues. */
export const SCHEMA_ISSUE_PREFIX = 'Schema:';

/** Most issues listed in one correction prompt; the rest are counted, so a badly broken answer cannot flood the prompt. */
export const MAX_REPORTED_ISSUES = 20;

const CRITERION = new RegExp(`^\\[@(${CRITERION_CATEGORIES.join('|')})\\]\\s+\\S`);
/** sourceRef of a test data value that comes from a resolved clarification answer rather than the document. */
export const CLARIFICATION_SOURCE_REF = 'CLARIFICATION';

const SOURCE_REF = new RegExp(`^((AC|BR)-\\d+|${CLARIFICATION_SOURCE_REF})$`, 'i');
const AC_REF = /^AC-\d+$/i;
const BR_REF = /^BR-\d+$/i;

const REQUIRED = { required_error: 'is required', invalid_type_error: 'must be a list' };

const text = z.string({ required_error: 'is required', invalid_type_error: 'must be a string' }).trim().min(1, 'must be a non-empty string');

const testDataValue = z.object({
  name: text,
  value: z.string().optional(),
  sourceRef: z.string().regex(SOURCE_REF, `must be "AC-n", "BR-n" or "${CLARIFICATION_SOURCE_REF}"`),
  sensitive: z.boolean({ invalid_type_error: 'must be true or false' }),
}).passthrough();

/** Evidence tags of one acceptance criterion, copied from the document's tagged statements. */
const criterionEvidence = z.object({
  ref: z.string().regex(AC_REF, 'must be "AC-n"'),
  tags: z.array(z.string({ invalid_type_error: 'must be a string' }), { required_error: 'is required', invalid_type_error: 'must be a list of tags' }),
}).passthrough();

/** Evidence tags of one business rule, copied from the document's tagged statements. */
const ruleEvidence = z.object({
  ref: z.string().regex(BR_REF, 'must be "BR-n"'),
  tags: z.array(z.string({ invalid_type_error: 'must be a string' }), { required_error: 'is required', invalid_type_error: 'must be a list of tags' }),
}).passthrough();

const userStory = z.object({
  id: text,
  sourceStoryId: z.string().nullable().optional(),
  title: text,
  acceptanceCriteria: z.array(z.string().regex(CRITERION, 'must start with exactly one category prefix such as [@functional]'), REQUIRED)
    .min(1, 'must list at least one acceptance criterion'),
  testDataValues: z.array(testDataValue, REQUIRED).optional(),
  acceptanceCriteriaEvidence: z.array(criterionEvidence, REQUIRED).optional(),
  businessRulesEvidence: z.array(ruleEvidence, REQUIRED).optional(),
}).passthrough();

const feature = z.object({
  id: text,
  name: text,
  userStories: z.array(userStory, REQUIRED).min(1, 'must contain at least one user story'),
}).passthrough();

const ambiguity = z.object({
  featureId: z.string().optional(),
  userStoryId: z.string().nullable().optional(),
  category: z.enum(Object.values(AMBIGUITY_CATEGORY) as [string, ...string[]], {
    errorMap: () => ({ message: `must be one of ${Object.values(AMBIGUITY_CATEGORY).join(', ')}` }),
  }),
  question: text,
  blockingTestGeneration: z.boolean({ invalid_type_error: 'must be true or false' }).optional(),
}).passthrough();

const analysis = z.object({
  features: z.array(feature, REQUIRED).min(1, 'must contain at least one feature'),
  integrationPoints: z.array(z.object({ id: text, name: text }).passthrough(), REQUIRED).optional(),
  ambiguities: z.array(ambiguity, REQUIRED).optional(),
}).passthrough();

function pathOf(path: Array<string | number>): string {
  return path.reduce<string>((out, part) => (typeof part === 'number' ? `${out}[${part}]` : `${out}${out ? '.' : ''}${part}`), '') || 'analysis';
}

function duplicates(values: string[]): string[] {
  return [...new Set(values.filter((value, idx) => value && values.indexOf(value) !== idx))];
}

/**
 * Evidence references of one story: every entry names a criterion the story has, and — when the document carries an
 * evidence legend — every criterion has an entry, so no criterion's observability is left to be guessed downstream.
 */
function evidenceIssues(story: any, index: number, requireEvidence: boolean): string[] {
  const location = `features[].userStories[${index}]`;
  return [
    ...evidenceListIssues(story, location, requireEvidence, { field: 'acceptanceCriteriaEvidence', items: 'acceptanceCriteria', prefix: 'AC', noun: 'acceptance criteria' }),
    ...evidenceListIssues(story, location, requireEvidence, { field: 'businessRulesEvidence', items: 'businessRules', prefix: 'BR', noun: 'business rules' }),
  ];
}

/** One evidence list (criteria or rules) checked against the items it names. */
function evidenceListIssues(
  story: any, location: string, requireEvidence: boolean,
  list: { field: string; items: string; prefix: string; noun: string },
): string[] {
  const count = Array.isArray(story?.[list.items]) ? story[list.items].length : 0;
  const entries: any[] = Array.isArray(story?.[list.field]) ? story[list.field] : [];
  const pattern = new RegExp(`^${list.prefix}-\\d+$`, 'i');
  const refs = entries.map((entry) => String(entry?.ref || '').toUpperCase());
  const issues = refs
    .filter((ref) => pattern.test(ref) && (Number(ref.split('-')[1]) < 1 || Number(ref.split('-')[1]) > count))
    .map((ref) => `${location}.${list.field} names ${ref}, but the story has ${count} ${list.noun}`);
  issues.push(...duplicates(refs).map((ref) => `${location}.${list.field} lists ${ref} more than once`));
  if (requireEvidence) {
    const missing = Array.from({ length: count }, (_, i) => `${list.prefix}-${i + 1}`).filter((ref) => !refs.includes(ref));
    if (missing.length > 0) {
      issues.push(`${location}.${list.field} has no entry for ${missing.join(', ')}: the document tags its statements with evidence, `
        + `so copy the tags of the statements each ${list.prefix === 'AC' ? 'criterion' : 'rule'} is drawn from`);
    }
  }
  return issues;
}

/** Cross-references zod cannot express: unique ids, evidence refs, and ambiguities pointing at a feature and story that exist. */
function referenceIssues(raw: any, requireEvidence: boolean): string[] {
  const features: any[] = Array.isArray(raw?.features) ? raw.features : [];
  const stories = features.flatMap((f) => (Array.isArray(f?.userStories) ? f.userStories : []));
  const featureIds = features.map((f) => String(f?.id || ''));
  const storyIds = stories.map((s) => String(s?.id || ''));
  const issues = [
    ...duplicates(featureIds).map((id) => `feature id "${id}" is used more than once`),
    ...duplicates(storyIds).map((id) => `user story id "${id}" is used more than once`),
    ...stories.flatMap((story, idx) => evidenceIssues(story, idx, requireEvidence)),
  ];
  (Array.isArray(raw?.ambiguities) ? raw.ambiguities : []).forEach((amb: any, idx: number) => {
    if (amb?.featureId && !featureIds.includes(String(amb.featureId))) issues.push(`ambiguities[${idx}].featureId "${amb.featureId}" is not a feature of the analysis`);
    if (amb?.userStoryId && !storyIds.includes(String(amb.userStoryId))) issues.push(`ambiguities[${idx}].userStoryId "${amb.userStoryId}" is not a user story of the analysis`);
  });
  return issues;
}

/** What the schema check may require beyond the format itself. */
export interface SchemaCheckOptions {
  /** The document carries an evidence legend, so every acceptance criterion must have its evidence tags. */
  requireEvidence?: boolean;
}

/**
 * Checks the parsed analysis against the output format the prompt requires. Read-only.
 * @param {any} raw - The LLM's parsed JSON, before normalisation fills defaults
 * @param {SchemaCheckOptions} [options]
 * @returns {string[]} Issues, each starting with SCHEMA_ISSUE_PREFIX; empty when the analysis conforms
 */
export function validateAnalysisSchema(raw: any, options: SchemaCheckOptions = {}): string[] {
  const parsed = analysis.safeParse(raw);
  const shape = parsed.success ? [] : parsed.error.issues.map((issue) => `${pathOf(issue.path)} ${issue.message}`);
  return [...shape, ...referenceIssues(raw, options.requireEvidence === true)].map((issue) => `${SCHEMA_ISSUE_PREFIX} ${issue}`);
}

/**
 * The issues to put in one correction prompt: at most MAX_REPORTED_ISSUES, with a count of the rest.
 * @param {string[]} issues
 * @returns {string[]}
 */
export function issuesForPrompt(issues: string[]): string[] {
  if (issues.length <= MAX_REPORTED_ISSUES) return issues;
  return [...issues.slice(0, MAX_REPORTED_ISSUES), `… and ${issues.length - MAX_REPORTED_ISSUES} more issue(s) of the same kinds.`];
}
