'use strict';

/**
 * @fileoverview What a reply to a clarification is. A reply that does not answer ("Skip", "N/A", "?"), affirms
 * ("Yes reword it"), or comments ("the reviewer should check this") must not be written into a test case as if it
 * were the step: recording it marks the question resolved while the gap stays, and a later stage reads the comment as
 * the expected result. Replies are classified before they are recorded, and rules that take a value accept only a
 * value.
 */

import { PLACEHOLDER_TOKEN, QUOTED_TEXT, READINESS_RULE as RULE } from '../readiness/readinessConstants';

/** @enum {string} What a reply is. */
export const ANSWER_CLASS = Object.freeze({
  /** A line the step can carry as it is written (an expected result, an action, a precondition, a literal). */
  STEP_TEXT: 'STEP_TEXT',
  /** Tells how the step should change and carries the content ("Check that the URL is /login"). */
  INSTRUCTION: 'INSTRUCTION',
  /** Agrees or declines without content ("Yes reword it", "OK", "No"). */
  AFFIRMATION: 'AFFIRMATION',
  /** Commentary about the question with nothing a step could carry ("the reviewer should look at this"). */
  NOTE: 'NOTE',
  /** Declines to answer ("Skip", "N/A", "?"). */
  NON_ANSWER: 'NON_ANSWER',
} as const);

export type AnswerClass = typeof ANSWER_CLASS[keyof typeof ANSWER_CLASS];

/** The verdict on a reply for one rule. */
export interface AnswerVerdict {
  ok: boolean;
  classification: AnswerClass;
  /** The reply as it is recorded when no rewrite is needed (a data literal, normalised). */
  normalized?: string;
  /** True when the reply must be rewritten into a step line before it is recorded. */
  needsRewrite: boolean;
  /** What to ask instead, when the reply is refused. */
  reask?: string;
}

/** Replies that decline to answer rather than answer (compared case-insensitively, ignoring punctuation). */
const NON_ANSWERS: ReadonlySet<string> = new Set([
  'skip', 'skipped', 'skip it', 'skip this', 'pass', 'ignore', 'ignored', 'later', 'next',
  'na', 'n a', 'none', 'nil', 'null', 'nothing', 'no answer', 'not applicable',
  'tbd', 'tba', 'todo', 'to do', 'unknown', 'not known', 'idk', 'i dont know', 'i do not know', 'dont know', 'do not know',
  'not sure', 'unsure', 'no idea', 'x', 'test', 'asdf',
  // A decision, not an answer: use the "Mark as Manual Test" action instead of typing it as the expected result.
  'manual', 'mark manual', 'marked manual', 'mark as manual', 'marked as manual', 'make it manual', 'manual test',
]);

/** Words a reply may open with when it agrees or declines. */
const AFFIRMATION_OPENERS = /^(?:yes|yeah|yep|yup|ok|okay|sure|fine|agreed?|correct|right|confirmed?|approved?|accepted?|no|nope|lgtm|go ahead|proceed|please do|do it|done)\b/i;

/** Words that may follow an agreement without adding content ("Yes, please reword it accordingly"). */
const FILLER_WORDS: ReadonlySet<string> = new Set([
  'please', 'reword', 'rewrite', 'fix', 'change', 'update', 'correct', 'adjust', 'it', 'that', 'this', 'them', 'the', 'step', 'line',
  'text', 'wording', 'do', 'so', 'go', 'ahead', 'proceed', 'accordingly', 'as', 'needed', 'suggested', 'proposed', 'above', 'thanks',
  'thank', 'you', 'ok', 'okay', 'yes', 'no', 'sure', 'fine', 'and', 'then', 'now', 'agree', 'agreed', 'exactly', 'sounds', 'good',
  'is', 'are', 'was', 'right', 'correct', 'confirmed', 'approve', 'approved', 'needs', 'to', 'be', 'should', 'can', 'could', 'just',
]);

/** Markers of commentary about the question rather than an answer to it. */
const NOTE_MARKERS = /^(?:note|nb|fyi|comment|remark|reviewer(?:'s)? note)\s*[:\-–—]|\b(?:reviewer(?:'s)? note|the reviewer|as discussed|please note|i think|i guess|i believe|maybe|perhaps|probably|not sure|needs? (?:to be )?(?:reworded|reviewed|clarif(?:ied|ication)|discussion|discussed)|should be (?:reworded|rewritten|clarified|checked|discussed|reviewed)|we (?:should|need to|could) (?:discuss|check|ask|review|confirm)|let'?s (?:discuss|check|ask)|ask the|check with|to be (?:confirmed|decided|discussed)|will (?:confirm|check) later)\b/i;

/** An imperative or "should" phrasing that tells how the step must read. */
const INSTRUCTION_MARKERS = /^(?:check|verify|assert|ensure|make sure|confirm|validate|change|replace|reword|rewrite|use|enter|type|fill|click|press|open|navigate|set|add|remove|drop|delete|update|expect|should|it should|the (?:step|line|expected result|action|precondition|test case) (?:should|must|needs? to|has to)|instead|rather)\b|\b(?:should (?:read|say|be|state|show|display|verify|check|assert)|must (?:read|say|be|state)|needs? to (?:read|say|be|state)|instead of|rather than|change (?:it|this|that) to|replace (?:it|this|that) with)\b/i;

/** Any concrete content a step could carry. */
const ABSOLUTE_URL = /https?:\/\/\S+/i;
const PATH_TOKEN = /(?:^|[\s("'`])\/[A-Za-z0-9._~\-/]*/;
const NUMBER = /\b\d+(?:[.,]\d+)?\b/;
/** Punctuation that ends a clause (a dot inside "example.test" or "v1.0" is part of the value). */
const SENTENCE_PUNCTUATION = /[.!?;:](?:\s|$)/;

const MAX_LITERAL_TOKEN_LENGTH = 40;
const NONE_TOKEN = /^\(none\)$/i;
const WHITESPACE_WORDS = /^(?:a |one |single |the )?(?:space|blank|whitespace|white space|space character)(?: character)?$/i;
const QUOTED_LITERAL = /^(?:"[^"]*"|'[^']*'|“[^”]*”|‘[^’]*’)$/;
const PLACEHOLDER_ONLY = /^\{\{[a-zA-Z][a-zA-Z0-9]*\}\}$/;

/** Rules whose answer is a value, never a step line. */
const DATA_RULES: ReadonlySet<string> = new Set([RULE.INPUT_WITHOUT_DATA, RULE.UNRESOLVED_BINDING, RULE.DATA_VALUE_MISSING, RULE.FIXTURE_SEMANTIC_MISMATCH]);

/** Rules that ask for confirmation, where an agreement is the answer. */
const AFFIRMATION_RULES: ReadonlySet<string> = new Set([RULE.APPLICATION_DIVERGENCE]);

/** Rules whose answer rewrites the step's action rather than its expected result. */
const ACTION_RULES: ReadonlySet<string> = new Set([RULE.LOCATOR_NOT_FOUND, RULE.MODEL_LOCATOR, RULE.STATE_NOT_REACHED, RULE.MODEL_STATE, RULE.REWRITE_MARKER]);

/** Rules whose answer is the precondition. */
const PRECONDITION_RULES: ReadonlySet<string> = new Set([RULE.PRECONDITION_MISSING, RULE.PRECONDITION_NOT_ESTABLISHED]);

/** Rules whose answer is rewritten into a step line before it is recorded (their appliers write a line). */
export const REWRITTEN_RULES: ReadonlySet<string> = new Set([
  RULE.UNQUOTED_TEXT, RULE.VAGUE_EXPECTED_RESULT, RULE.TIMING_WITHOUT_TARGET, RULE.UNASSERTABLE_OBSERVATION, RULE.REVIEWER_MARKER,
  RULE.STYLE_WITHOUT_PROPERTY, RULE.LAYOUT_WITHOUT_MEASURE, RULE.WORDING_AUDIT, RULE.STEP_WITHOUT_EXPECTED_RESULT, RULE.REWRITE_MARKER,
  RULE.NO_EXPECTED_RESULTS, RULE.PRECONDITION_MISSING, RULE.LOCATOR_NOT_FOUND, RULE.MODEL_LOCATOR, RULE.STATE_NOT_REACHED, RULE.MODEL_STATE,
  RULE.PRECONDITION_NOT_ESTABLISHED, RULE.MODEL_EXPECTED_RESULT, RULE.VALIDATION_CONTRADICTION, RULE.PARTIAL_LINE_UNASSERTED,
  RULE.CAPABILITY_NOT_GRANTED, RULE.CAPABILITY_UNSUPPORTED,
]);

const REASK_EXAMPLE = Object.freeze({
  EXPECTED: 'the dashboard page is displayed at /',
  TEXT: 'the error banner is displayed with the text "Failed to fetch"',
  ACTION: 'the user clicks the "Log out" button',
  PRECONDITION: 'the user is signed in and on /dashboard',
  DATA: 'a {{placeholder}}, a quoted literal such as "abc", or (none) to enter nothing',
});

/**
 * Whether a reply declines to answer (empty, punctuation only, or a known non-answer such as "Skip" or "N/A").
 * "Yes" and "No" are real answers and are not rejected.
 * @param {unknown} reply
 * @returns {boolean}
 */
export function isNonAnswer(reply: unknown): boolean {
  const normalized = String(reply ?? '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  return normalized === '' || NON_ANSWERS.has(normalized);
}

/**
 * Message explaining why a reply was not recorded, and what to do instead.
 * @param {string} reply
 * @param {string} alternative - How to decline in this stage (e.g. "dismiss the question")
 * @returns {string}
 */
export function nonAnswerMessage(reply: string, alternative: string): string {
  return `"${String(reply).trim()}" does not answer the question, so it was not recorded as an answer. `
    + `Give the actual information, or ${alternative}.`;
}

function hasConcreteContent(text: string): boolean {
  return QUOTED_TEXT.test(text) || PLACEHOLDER_TOKEN.test(text) || ABSOLUTE_URL.test(text) || PATH_TOKEN.test(text) || NUMBER.test(text);
}

function isAffirmation(text: string): boolean {
  if (!AFFIRMATION_OPENERS.test(text)) return false;
  const remainder = text.replace(AFFIRMATION_OPENERS, '').replace(/[^a-z0-9'\s]/gi, ' ').trim();
  if (remainder === '') return true;
  const words = remainder.toLowerCase().split(/\s+/);
  return words.length <= 8 && words.every((word) => FILLER_WORDS.has(word));
}

/**
 * What a reply is: a step line, an instruction with content, an agreement, a comment or a declined answer.
 * The rule only decides whether an agreement counts (a confirmation question takes "Yes").
 * @param {unknown} answer
 * @param {string} [ruleId] - The readiness rule the question was raised under
 * @returns {AnswerClass}
 */
export function classifyAnswer(answer: unknown, ruleId?: string): AnswerClass {
  const text = String(answer ?? '').trim();
  // A quoted literal (even a quoted space) and a placeholder are values, whatever their letters say
  if (QUOTED_LITERAL.test(text) || PLACEHOLDER_ONLY.test(text) || NONE_TOKEN.test(text)) return ANSWER_CLASS.STEP_TEXT;
  if (isNonAnswer(text)) return ANSWER_CLASS.NON_ANSWER;
  if (isAffirmation(text)) return ANSWER_CLASS.AFFIRMATION;
  const concrete = hasConcreteContent(text);
  if (!concrete && (NOTE_MARKERS.test(text) || text.endsWith('?'))) return ANSWER_CLASS.NOTE;
  if (INSTRUCTION_MARKERS.test(text)) return ANSWER_CLASS.INSTRUCTION;
  if (ruleId && AFFIRMATION_RULES.has(ruleId) && !concrete && /^(?:yes|no)\b/i.test(text)) return ANSWER_CLASS.AFFIRMATION;
  return ANSWER_CLASS.STEP_TEXT;
}

/**
 * Whether a rule's answer is a data value rather than a step line.
 * @param {string} [ruleId]
 * @returns {boolean}
 */
export function isDataRule(ruleId?: string): boolean {
  return Boolean(ruleId && DATA_RULES.has(ruleId));
}

/** @enum {string} Which part of the test case an answer rewrites. */
export const REWRITE_TARGET = Object.freeze({
  EXPECTED_LINE: 'EXPECTED_LINE', ACTION: 'ACTION', PRECONDITION: 'PRECONDITION', TEST_DATA: 'TEST_DATA',
} as const);

export type RewriteTarget = typeof REWRITE_TARGET[keyof typeof REWRITE_TARGET];

/**
 * Which part of the test case the answer to a rule rewrites.
 * @param {string} [ruleId]
 * @returns {RewriteTarget}
 */
export function rewriteTargetFor(ruleId?: string): RewriteTarget {
  if (isDataRule(ruleId)) return REWRITE_TARGET.TEST_DATA;
  if (ruleId && ACTION_RULES.has(ruleId)) return REWRITE_TARGET.ACTION;
  if (ruleId && PRECONDITION_RULES.has(ruleId)) return REWRITE_TARGET.PRECONDITION;
  return REWRITE_TARGET.EXPECTED_LINE;
}

/**
 * The example a re-ask shows for a rule: what the recorded answer must look like.
 * @param {string} [ruleId]
 * @returns {string}
 */
export function reaskExampleFor(ruleId?: string): string {
  if (isDataRule(ruleId)) return REASK_EXAMPLE.DATA;
  if (ruleId === RULE.UNQUOTED_TEXT || ruleId === RULE.APPLICATION_DIVERGENCE) return `\`${REASK_EXAMPLE.TEXT}\``;
  const target = rewriteTargetFor(ruleId);
  if (target === REWRITE_TARGET.ACTION) return `\`${REASK_EXAMPLE.ACTION}\``;
  if (target === REWRITE_TARGET.PRECONDITION) return `\`${REASK_EXAMPLE.PRECONDITION}\``;
  return `\`${REASK_EXAMPLE.EXPECTED}\``;
}

/**
 * Why a reply of a class is refused for a rule, and what to write instead.
 * @param {string} answer
 * @param {AnswerClass} classification
 * @param {string} [ruleId]
 * @returns {string}
 */
export function reaskFor(answer: string, classification: AnswerClass, ruleId?: string): string {
  const shown = `'${String(answer).trim()}'`;
  if (classification === ANSWER_CLASS.NON_ANSWER) return nonAnswerMessage(answer, 'dismiss the question if it does not apply, or mark the test case manual');
  if (isDataRule(ruleId)) return `${shown} is not a value. Give the value to enter: ${REASK_EXAMPLE.DATA}.`;
  const what = rewriteTargetFor(ruleId) === REWRITE_TARGET.ACTION ? 'action' : rewriteTargetFor(ruleId) === REWRITE_TARGET.PRECONDITION ? 'precondition' : 'expected result';
  const why = classification === ANSWER_CLASS.NOTE ? 'is a comment, not a step' : 'is not a step';
  return `${shown} ${why}. Write the ${what} as the step should read, e.g. ${reaskExampleFor(ruleId)}.`;
}

/**
 * The literal a data answer records: a {{placeholder}} as is, a quoted literal as is, "space" as a quoted space,
 * "(none)" as an empty quoted literal, and a short token without sentence punctuation as is.
 * @param {string} answer
 * @returns {string | null} Null when the reply is not a value
 */
export function normalizeDataAnswer(answer: string): string | null {
  const text = String(answer ?? '').trim();
  if (PLACEHOLDER_ONLY.test(text) || QUOTED_LITERAL.test(text)) return text;
  if (NONE_TOKEN.test(text)) return '""';
  if (WHITESPACE_WORDS.test(text)) return '" "';
  if (text.length > 0 && text.length <= MAX_LITERAL_TOKEN_LENGTH && !SENTENCE_PUNCTUATION.test(text) && !ABSOLUTE_URL.test(text)) return text;
  return null;
}

/**
 * Whether a reply is accepted for a rule, and how it is recorded: a data rule takes a value and records it as it is
 * (normalised); every other rule takes a step line or an instruction, to be rewritten into the step's wording.
 * An agreement, a comment and a declined reply are refused with what to write instead.
 * @param {unknown} answer
 * @param {string} [ruleId]
 * @returns {AnswerVerdict}
 */
export function acceptAnswer(answer: unknown, ruleId?: string): AnswerVerdict {
  const text = String(answer ?? '').trim();
  const classification = classifyAnswer(text, ruleId);
  if (classification === ANSWER_CLASS.NON_ANSWER) {
    return { ok: false, classification, needsRewrite: false, reask: reaskFor(text, classification, ruleId) };
  }
  if (isDataRule(ruleId)) {
    const normalized = classification === ANSWER_CLASS.STEP_TEXT ? normalizeDataAnswer(text) : null;
    if (normalized !== null) return { ok: true, classification, normalized, needsRewrite: false };
    return { ok: false, classification, needsRewrite: false, reask: reaskFor(text, classification, ruleId) };
  }
  if (classification === ANSWER_CLASS.AFFIRMATION && ruleId && AFFIRMATION_RULES.has(ruleId)) {
    return { ok: true, classification, normalized: text, needsRewrite: false };
  }
  if (classification === ANSWER_CLASS.STEP_TEXT || classification === ANSWER_CLASS.INSTRUCTION) {
    return { ok: true, classification, needsRewrite: true };
  }
  return { ok: false, classification, needsRewrite: false, reask: reaskFor(text, classification, ruleId) };
}
