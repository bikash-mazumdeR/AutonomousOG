'use strict';

/**
 * @fileoverview Applies human answers to Agent 03 clarifications to the test cases they were asked about. Answers are
 * matched by test case key and content hash, so they never land on a regenerated, different test case. An answer
 * recorded before answers were checked at intake — an agreement, a comment, a declined reply, an instruction or an
 * absolute URL pasted as the line — is reopened instead of applied, so the question is asked again.
 */

import { CLARIFICATION_STATUS, Clarification, ClarificationStore } from '../../../core/clarifications/ClarificationStore';
import {
  ANSWER_CLASS, REWRITTEN_RULES, acceptAnswer, classifyAnswer, isDataRule, normalizeDataAnswer,
} from '../../../core/clarifications/answerQuality';
import { OWNING_STAGE } from '../../../core/readiness/ownership';
import { QUOTED_TEXT, READINESS_RULE as RULE } from '../../../core/readiness/readinessConstants';

type Applier = (tc: any, answer: string, clarification: Clarification) => boolean;

/** Why a recorded answer is reopened instead of applied. */
export const REOPEN_REASON = Object.freeze({
  NOT_AN_ANSWER: 'The recorded reply is not an answer (an agreement, a comment or a declined reply); please answer again as the step should read.',
  UNCHECKED: 'The reply was recorded before answers were checked: it is an instruction or an absolute URL, not the line the step should carry. Please answer again as the step should read.',
});

const STAGE_ID = OWNING_STAGE.TEST_CASE_REVIEW;
const API_ANSWER = /^\s*(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S*)\s+(\d{3})\s*$/i;
const K6_ANSWER = /^\s*(load|stress|spike|soak)\s+(\/\S*)\s*$/i;
const ABSOLUTE_URL = /https?:\/\/\S+/i;

function stepOf(tc: any, clarification: Clarification): any {
  const index = Number(clarification.context.stepIndex);
  return Number.isInteger(index) && index > 0 ? tc.testSteps?.[index - 1] : undefined;
}

function replaceExpectedLine(step: any, subject: unknown, replacement: string): boolean {
  if (!step || typeof subject !== 'string') return false;
  const lines = String(step.expectedResult || '').split('\n');
  const index = lines.findIndex((line) => line.trim() === subject);
  if (index === -1) return false;
  lines[index] = replacement;
  step.expectedResult = lines.join('\n');
  return true;
}

function setStepField(field: 'expectedResult' | 'testData' | 'description'): Applier {
  return (tc, answer, clarification) => {
    const step = stepOf(tc, clarification);
    if (!step) return false;
    step[field] = answer;
    return true;
  };
}

const replaceLine: Applier = (tc, answer, clarification) => replaceExpectedLine(stepOf(tc, clarification), clarification.context.subject, answer);

/** Replaces the line the question names; a question about a step with one expected line replaces that line. */
const replaceLineOrOnly: Applier = (tc, answer, clarification) => {
  if (replaceLine(tc, answer, clarification)) return true;
  const step = stepOf(tc, clarification);
  const lines = String(step?.expectedResult || '').split('\n').map((line) => line.trim()).filter(Boolean);
  if (!step || lines.length !== 1) return false;
  step.expectedResult = answer;
  return true;
};

const setPrecondition: Applier = (tc, answer) => {
  tc.precondition = answer;
  return true;
};

const setTestData: Applier = (tc, answer, clarification) => setStepField('testData')(tc, normalizeDataAnswer(answer) ?? answer, clarification);

const APPLIERS: Readonly<Record<string, Applier>> = Object.freeze({
  // A rewritten answer is already the line; a plain text recorded earlier is quoted into the original line
  [RULE.UNQUOTED_TEXT]: (tc, answer, clarification) => {
    const { subject } = clarification.context;
    const line = QUOTED_TEXT.test(answer) ? answer : `${subject} with the text "${answer}"`;
    return replaceExpectedLine(stepOf(tc, clarification), subject, line);
  },
  [RULE.VAGUE_EXPECTED_RESULT]: replaceLine,
  [RULE.TIMING_WITHOUT_TARGET]: replaceLine,
  [RULE.UNASSERTABLE_OBSERVATION]: replaceLine,
  [RULE.REVIEWER_MARKER]: replaceLine,
  [RULE.STYLE_WITHOUT_PROPERTY]: replaceLine,
  [RULE.LAYOUT_WITHOUT_MEASURE]: replaceLine,
  [RULE.WORDING_AUDIT]: replaceLine,
  [RULE.STEP_WITHOUT_EXPECTED_RESULT]: setStepField('expectedResult'),
  [RULE.INPUT_WITHOUT_DATA]: setTestData,
  [RULE.REWRITE_MARKER]: setStepField('description'),
  // Agent 05 gaps: an element or state the step names is answered by a corrected action
  [RULE.LOCATOR_NOT_FOUND]: setStepField('description'),
  [RULE.MODEL_LOCATOR]: setStepField('description'),
  [RULE.STATE_NOT_REACHED]: setStepField('description'),
  [RULE.MODEL_STATE]: setStepField('description'),
  [RULE.PRECONDITION_NOT_ESTABLISHED]: setPrecondition,
  [RULE.MODEL_EXPECTED_RESULT]: replaceLineOrOnly,
  [RULE.VALIDATION_CONTRADICTION]: replaceLineOrOnly,
  [RULE.PARTIAL_LINE_UNASSERTED]: replaceLineOrOnly,
  [RULE.CAPABILITY_NOT_GRANTED]: replaceLineOrOnly,
  [RULE.CAPABILITY_UNSUPPORTED]: replaceLineOrOnly,
  [RULE.NO_EXPECTED_RESULTS]: (tc, answer) => {
    const last = tc.testSteps?.[tc.testSteps.length - 1];
    if (!last) return false;
    last.expectedResult = answer;
    return true;
  },
  [RULE.PRECONDITION_MISSING]: setPrecondition,
  [RULE.API_DETAILS]: (tc, answer) => {
    const match = answer.match(API_ANSWER);
    if (!match) return false;
    tc.apiDetails = {
      ...(tc.apiDetails || {}), method: match[1].toUpperCase(), endpoint: match[2], expectedStatusCode: Number(match[3]),
    };
    return true;
  },
  [RULE.K6_DETAILS]: (tc, answer) => {
    const match = answer.match(K6_ANSWER);
    if (!match) return false;
    tc.performanceRef = { ...(tc.performanceRef || {}), scenario: match[1].toLowerCase(), targetEndpoint: match[2] };
    return true;
  },
});

/** Answers without a structured target (e.g. how discovery should find an element) are kept as review notes. */
const recordNote: Applier = (tc, answer, clarification) => {
  const step = clarification.context.stepIndex ? ` (step ${clarification.context.stepIndex})` : '';
  const note = `Clarification ${clarification.kind}${step}: ${answer}`;
  if (!(tc.reviewNotes || []).includes(note)) tc.reviewNotes = [...(tc.reviewNotes || []), note];
  return true;
};

/**
 * Why a recorded answer must not be applied, or null when it may: it is not an answer at all, or it was recorded
 * before intake checked answers and is an instruction or an absolute URL rather than a step line.
 * @param {Clarification} clarification
 * @returns {string | null}
 */
export function reopenReasonFor(clarification: Clarification): string | null {
  const answer = String(clarification.answer || '').trim();
  if (!acceptAnswer(answer, clarification.ruleId).ok) return REOPEN_REASON.NOT_AN_ANSWER;
  if (clarification.context.answerIntake || isDataRule(clarification.ruleId)) return null;
  const rewritten = Boolean(clarification.ruleId && REWRITTEN_RULES.has(clarification.ruleId));
  const unchecked = classifyAnswer(answer, clarification.ruleId) === ANSWER_CLASS.INSTRUCTION || ABSOLUTE_URL.test(answer);
  return rewritten && unchecked ? REOPEN_REASON.UNCHECKED : null;
}

/**
 * Applies answered Agent 03 clarifications to matching test cases and marks them applied. Answers that are not
 * answers, or were recorded unchecked, are reopened and skipped.
 * @param {any[]} testCases - Test cases under review (updated in place)
 * @param {ClarificationStore} store
 * @returns {string[]} Ids of the clarifications applied
 */
export function applyClarificationAnswers(testCases: any[], store: ClarificationStore): string[] {
  const byKey = new Map(testCases.map((tc) => [tc.key, tc]));
  const applied: string[] = [];
  const answered = store.list({ owningStage: STAGE_ID, statuses: [CLARIFICATION_STATUS.ANSWERED, CLARIFICATION_STATUS.APPLIED] });
  for (const clarification of answered) {
    const tc = clarification.tcKey ? byKey.get(clarification.tcKey) : undefined;
    const sameContent = !clarification.subjectHash || !tc?.hash || clarification.subjectHash === tc.hash;
    if (!tc || !clarification.answer || !sameContent) continue;
    const reopen = reopenReasonFor(clarification);
    if (reopen) {
      store.reopenWithReason(clarification.id, reopen);
      continue;
    }
    const apply = (clarification.ruleId && APPLIERS[clarification.ruleId]) || recordNote;
    if (!apply(tc, clarification.answer.trim(), clarification)) continue;
    if (clarification.status !== CLARIFICATION_STATUS.APPLIED) store.markApplied(clarification.id);
    applied.push(clarification.id);
  }
  return applied;
}
