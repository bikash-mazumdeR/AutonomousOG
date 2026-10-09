'use strict';

/**
 * @fileoverview Deterministic output guardrails for Agent 01's LLM analysis. The prompt asks the model to keep secrets
 * out and to state only what the document says; these checks enforce both on the parsed analysis instead of trusting it.
 *  - secrets: sensitive test data values are dropped, and every known secret value is replaced by its placeholder
 *    wherever else it appears in the analysis
 *  - grounding: quoted text, URLs and multi-digit numbers in criteria, business rules and endpoints must appear in the
 *    requirement document; any that do not are reported at the approval gate
 */

import {
  KnownSecret, MIN_SECRET_LENGTH, profileSecrets, replaceSecrets,
} from '../../core/aut/knownSecrets';

export { KnownSecret, profileSecrets };

import { concreteClaims, normalizeForMatch as normalize } from '../../core/requirements/groundedText';
import { toAutPath } from '../../core/aut/autBaseUrl';
import {
  ARBITRARY_WORDS, CASE_WORDS, DIFFERENT_WORDS, NEGATIVE_WORDS, SHORT_WORDS, splitPlaceholderWords,
} from '../04-test-data-generator/placeholderIntent';
import { CLARIFICATION_SOURCE_REF } from './analysisSchema';

export { concreteClaims };

/** Prefix of every warning about an absolute application URL rewritten to a path. */
export const URL_WARNING_PREFIX = 'URLs:';

/** Prefix of every grounding warning, so a reused analysis can replace the warnings of an earlier check. */
export const UNGROUNDED_WARNING_PREFIX = 'Ungrounded:';
/** Prefix of every secret-redaction warning. */
export const SECRET_WARNING_PREFIX = 'Secrets:';

/** Test data names that always hold a secret, whatever the model set `sensitive` to. */
const SECRET_NAME = /pass(word|phrase)?|secret|token|api[-_]?key|credential/i;
/** A deliberately wrong value the requirement states for a negative case, which the tests need as written. */
const NEGATIVE_VALUE_NAME = /^(invalid|wrong|incorrect|bad|mismatch(ed)?|different)/i;

/** Whether a test data entry holds a secret: the model said so, or its name says so and it is not a negative value. */
function holdsSecret(data: any): boolean {
  if (data?.sensitive === true) return true;
  const name = String(data?.name || '');
  return SECRET_NAME.test(name) && !NEGATIVE_VALUE_NAME.test(name);
}
const PLACEHOLDER = (name: string) => `{{${name}}}`;

const storiesOf = (report: any): any[] => (report?.features || []).flatMap((f: any) => f?.userStories || []);
const textOf = (item: any): string => String(typeof item === 'string' ? item : item?.description ?? item?.text ?? '');

function replaceAll(text: string, secrets: KnownSecret[]): string {
  return replaceSecrets(text, secrets);
}

function redactDeep(node: any, secrets: KnownSecret[], counter: { replaced: number }): any {
  if (typeof node === 'string') {
    const redacted = replaceAll(node, secrets);
    if (redacted !== node) counter.replaced += 1;
    return redacted;
  }
  if (Array.isArray(node)) return node.map((item) => redactDeep(item, secrets, counter));
  if (node && typeof node === 'object') {
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, redactDeep(value, secrets, counter)]));
  }
  return node;
}

/**
 * Drops the value of every sensitive test data entry (and marks entries whose name says they hold a secret as
 * sensitive), then replaces those values and the known secrets wherever else they appear in the analysis.
 * @param {any} report - Parsed analysis; its features, rules and ambiguities are replaced by redacted copies
 * @param {KnownSecret[]} knownSecrets - Secrets named by the AUT profile
 * @returns {{ secrets: KnownSecret[], warnings: string[] }} Every secret applied (to redact the requirement text the
 *   same way) and warnings that never contain a secret value
 */
export function redactSecrets(report: any, knownSecrets: KnownSecret[]): { secrets: KnownSecret[]; warnings: string[] } {
  const found: KnownSecret[] = [];
  let dropped = 0;
  for (const story of storiesOf(report)) {
    for (const data of story?.testDataValues || []) {
      if (!data || !holdsSecret(data)) continue;
      data.sensitive = true;
      const value = typeof data.value === 'string' ? data.value : '';
      if (value.length >= MIN_SECRET_LENGTH) found.push({ value, placeholder: PLACEHOLDER(String(data.name)) });
      if ('value' in data) {
        delete data.value;
        dropped += 1;
      }
    }
  }
  // Longest first, so a secret that contains another is replaced whole.
  const secrets = [...knownSecrets, ...found]
    .filter((secret, idx, all) => all.findIndex((other) => other.value === secret.value) === idx)
    .sort((a, b) => b.value.length - a.value.length);
  const counter = { replaced: 0 };
  for (const key of Object.keys(report || {})) report[key] = redactDeep(report[key], secrets, counter);
  const warnings = [
    ...(dropped > 0 ? [`${SECRET_WARNING_PREFIX} removed the value of ${dropped} sensitive test data entr${dropped === 1 ? 'y' : 'ies'}.`] : []),
    ...(counter.replaced > 0 ? [`${SECRET_WARNING_PREFIX} replaced secret values with placeholders in ${counter.replaced} place(s) of the analysis.`] : []),
  ];
  return { secrets, warnings };
}

/**
 * The same redaction applied to the requirement text, so grounding compares like with like.
 * @param {string} text
 * @param {KnownSecret[]} secrets
 * @returns {string}
 */
export function redactText(text: string, secrets: KnownSecret[]): string {
  return replaceAll(String(text || ''), secrets);
}

/**
 * Reports each concrete claim in the analysis that the requirement document does not contain: quoted wording, URLs
 * and numbers in acceptance criteria and business rules, and named integration endpoints.
 * @param {any} report - Analysis (already redacted)
 * @param {string} requirements - Requirement text (redacted the same way)
 * @returns {string[]} Warnings, each starting with UNGROUNDED_WARNING_PREFIX
 */
export function findUngroundedClaims(report: any, requirements: string): string[] {
  const source = normalize(requirements);
  const warnings: string[] = [];
  const check = (location: string, text: string) => {
    concreteClaims(text)
      .filter((claim) => !source.includes(normalize(claim)))
      .forEach((claim) => warnings.push(`${UNGROUNDED_WARNING_PREFIX} ${location} states "${claim}", which the requirement does not contain.`));
  };
  for (const story of storiesOf(report)) {
    (story?.acceptanceCriteria || []).forEach((item: any, idx: number) => check(`${story.id} AC-${idx + 1}`, textOf(item)));
    (story?.businessRules || []).forEach((item: any, idx: number) => check(`${story.id} BR-${idx + 1}`, textOf(item)));
  }
  (report?.businessRules || []).forEach((item: any, idx: number) => check(`${item?.id || `BR-${idx + 1}`}`, textOf(item)));
  (report?.integrationPoints || []).forEach((ip: any) => {
    const endpoint = String(ip?.endpoint || '').trim();
    if (endpoint && !/^n\/?a$/i.test(endpoint) && !source.includes(normalize(endpoint))) {
      warnings.push(`${UNGROUNDED_WARNING_PREFIX} ${ip.id || ip.name} endpoint "${endpoint}" is not named in the requirement.`);
    }
  });
  return warnings;
}

/** An absolute http(s) address inside a text, as a human or a model wrote it. */
const ABSOLUTE_URL = /https?:\/\/[^\s"'“”‘’)<>\]]+/g;

/** Trailing punctuation that belongs to the sentence, not to the address. */
const URL_TRAILER = /[.,;:!?]+$/;

/**
 * Rewrites every absolute address on the application's origin to its path. "https://app.test/login" is the same page
 * as "/login", and a path is what a test can assert whatever environment it runs against; an address on another origin
 * (a CDN, a mail link) is left as written.
 */
function rewriteAutUrls(text: string, baseURL: string, counter: { rewritten: number }): string {
  return String(text).replace(ABSOLUTE_URL, (match) => {
    const trailer = (match.match(URL_TRAILER) || [''])[0];
    const address = trailer ? match.slice(0, -trailer.length) : match;
    const normalized = toAutPath(address, baseURL);
    if (!normalized.path) return match;
    counter.rewritten += 1;
    return `${normalized.path}${trailer}`;
  });
}

/**
 * Replaces absolute application URLs in the acceptance criteria, business rules and test data values by their paths,
 * so no generated test depends on the environment the requirement was written against. Needs the application's base
 * URL: without one, nothing is rewritten and the places that hold an absolute address are reported instead.
 * @param {any} report - Parsed analysis (updated in place)
 * @param {string | null | undefined} baseURL - The application's origin, from the AUT profile
 * @returns {string[]} Warnings, each starting with URL_WARNING_PREFIX
 */
export function normalizeAutUrls(report: any, baseURL: string | null | undefined): string[] {
  const counter = { rewritten: 0 };
  const places: string[] = [];
  for (const story of storiesOf(report)) {
    const rewrite = (list: unknown[] | undefined, label: string) => (list || []).forEach((item: any, idx: number) => {
      const holder = typeof item === 'string' ? null : item;
      const text = textOf(item);
      if (!ABSOLUTE_URL.test(text)) return;
      ABSOLUTE_URL.lastIndex = 0;
      if (!baseURL) {
        places.push(`${story.id} ${label}-${idx + 1}`);
        return;
      }
      const next = rewriteAutUrls(text, baseURL, counter);
      if (holder) holder.description = next;
      else (list as string[])[idx] = next;
    });
    rewrite(story?.acceptanceCriteria, 'AC');
    rewrite(story?.businessRules, 'BR');
    for (const data of story?.testDataValues || []) {
      if (typeof data?.value !== 'string' || !/^https?:\/\//i.test(data.value.trim())) continue;
      if (!baseURL) {
        places.push(`${story.id} test data "${data.name}"`);
        continue;
      }
      data.value = rewriteAutUrls(data.value.trim(), baseURL, counter);
    }
  }
  const warnings: string[] = [];
  if (counter.rewritten > 0) warnings.push(`${URL_WARNING_PREFIX} rewrote ${counter.rewritten} absolute application address(es) to paths.`);
  if (places.length > 0) {
    warnings.push(`${URL_WARNING_PREFIX} ${places.join(', ')} hold an absolute address; no AUT profile base URL is set, so they could not be rewritten to paths.`);
  }
  return warnings;
}

/**
 * Whether a test data name describes a deliberately made-up input — a wrong, arbitrary, case-variant, different or
 * shortest-possible value. Such a value is generated for the test, never read from the environment as a secret.
 *
 * NOTE: Agent 04's placeholderIntent is adding an exported `isDeliberateInput(words)` with the same meaning; switch to it
 * once it is exported, so the two stages cannot disagree.
 * @param {string} name - Placeholder or test data name
 * @returns {boolean}
 */
export function isDeliberateInputName(name: string): boolean {
  const words = splitPlaceholderWords(name);
  const vocabularies: readonly (readonly string[])[] = [NEGATIVE_WORDS, ARBITRARY_WORDS, CASE_WORDS, DIFFERENT_WORDS, SHORT_WORDS];
  return vocabularies.some((vocabulary) => words.some((word) => vocabulary.includes(word)));
}

/**
 * Marks every deliberately invalid test data value as not sensitive, so its value is kept and the test data stage can
 * generate it instead of binding it to an environment variable nobody sets.
 * @param {any} report - Parsed analysis (updated in place)
 * @returns {string[]} The names whose flag was changed
 */
export function exposeDeliberateValues(report: any): string[] {
  const changed: string[] = [];
  for (const story of storiesOf(report)) {
    for (const data of story?.testDataValues || []) {
      const name = String(data?.name || '');
      if (!name || !isDeliberateInputName(name) || data.sensitive !== true) continue;
      data.sensitive = false;
      changed.push(name);
    }
  }
  return changed;
}

/** A resolved clarification as Agent 01 receives it from memory or the clarification store. */
export interface ResolvedClarification {
  id?: string;
  clarificationId?: string;
  question?: string;
  answer?: string;
}

/**
 * Records on each test data value taken from a clarification answer which clarification supplied it, so dismissing or
 * re-answering that question later retires the value instead of leaving it behind as requirement data.
 * @param {any} report - Parsed analysis (updated in place)
 * @param {ResolvedClarification[]} resolved - Answers the analysis was given
 * @returns {number} How many values were linked
 */
export function linkClarificationValues(report: any, resolved: ResolvedClarification[]): number {
  const answers = (resolved || [])
    .map((c) => ({ id: String(c.clarificationId || c.id || ''), answer: normalize(String(c.answer || '')) }))
    .filter((c) => c.id && c.answer);
  let linked = 0;
  for (const story of storiesOf(report)) {
    for (const data of story?.testDataValues || []) {
      if (String(data?.sourceRef || '').trim().toUpperCase() !== CLARIFICATION_SOURCE_REF || data.clarificationId) continue;
      const value = normalize(String(data.value || ''));
      const match = value ? answers.find((c) => c.answer.includes(value)) : undefined;
      if (!match) continue;
      data.clarificationId = match.id;
      linked += 1;
    }
  }
  return linked;
}
