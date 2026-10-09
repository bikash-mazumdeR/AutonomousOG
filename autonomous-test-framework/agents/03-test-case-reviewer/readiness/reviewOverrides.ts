'use strict';

/**
 * @fileoverview Human decisions on a stored Agent 03 review: test case edits and status overrides (which may not approve
 * a test case whose readiness questions are still open) and answers to clarification questions. An answer is taken in
 * before it is recorded: an agreement, a comment or a declined reply is refused and asked again; a step line or an
 * instruction is rewritten into the one line the test case carries, and that line is what is recorded.
 */

import { Clarification, ClarificationStore } from '../../../core/clarifications/ClarificationStore';
import {
  REWRITE_TARGET, REWRITTEN_RULES, RewriteTarget, acceptAnswer, rewriteTargetFor,
} from '../../../core/clarifications/answerQuality';
import { REVIEW_STATUS } from '../../../core/types';
import { ChatFn, RewriteRequest, rewriteAnswer } from './answerRewrite';
import { ReviewReadinessContext } from './holdReview';
import { EDITABLE_FIELDS, recordHumanEdit } from './humanEdits';
import { OpenReviewClarification, collectOpenClarifications, refreshReviewReadiness } from './reviewReadiness';

/** Result of a human decision. */
export const DECISION_OUTCOME = Object.freeze({
  UPDATED: 'UPDATED',
  HELD: 'HELD',
  NOT_FOUND: 'NOT_FOUND',
  INVALID: 'INVALID',
} as const);
export type DecisionOutcome = typeof DECISION_OUTCOME[keyof typeof DECISION_OUTCOME];

/** What a human does with a clarification question. */
export const CLARIFY_ACTION = Object.freeze({
  ANSWER: 'ANSWER',
  MARK_MANUAL: 'MARK_MANUAL',
  DISMISS: 'DISMISS',
} as const);

/** Recorded decider when the UI does not name one. */
export const DEFAULT_DECIDER = 'review-ui';

export { REWRITTEN_RULES };

const APPROVING_STATUSES: ReadonlySet<string> = new Set([REVIEW_STATUS.PASSED, REVIEW_STATUS.FLAGGED, REVIEW_STATUS.REWRITTEN]);
const SETTABLE_STATUSES: ReadonlySet<string> = new Set(Object.values(REVIEW_STATUS).filter((status) => status !== REVIEW_STATUS.HELD));
const REJECTED_REASON = 'Test case rejected at review';
const DISMISSED_REASON = 'Dismissed at review';

/** Fields a human may change on a reviewed test case. */
export interface ReviewOverride {
  key?: string;
  reviewStatus?: string;
  name?: string;
  objective?: string;
  precondition?: string;
  testSteps?: any[];
  labels?: string[];
  reviewNotes?: string[];
  decidedBy?: string;
}

/** Outcome of an override; `reviewedOutput` is the updated review to save, present only when UPDATED. */
export interface OverrideResult {
  outcome: DecisionOutcome;
  message?: string;
  reviewedOutput?: any;
  testCase?: any;
  openClarifications?: OpenReviewClarification[];
}

/** A human decision on one clarification. */
export interface ClarifyDecision {
  id?: string;
  action?: string;
  answer?: string;
  reason?: string;
  decidedBy?: string;
}

/** How an answer was taken in: what the human wrote and what was recorded. */
export interface AnswerIntake {
  original: string;
  rewritten: string;
  summary: string;
}

/** What the answer intake may use: the review (to find the step), the application's origin and the model call. */
export interface AnswerIntakeOptions {
  reviewedOutput?: any;
  baseURL?: string | null;
  chat?: ChatFn;
}

/** Outcome of a clarification decision. */
export interface ClarifyResult {
  outcome: DecisionOutcome;
  message?: string;
  clarification?: Clarification;
  /** The text recorded as the answer, when it differs from what was typed. */
  recorded?: string;
  intake?: AnswerIntake;
}

/**
 * Applies edited fields and returns the ones whose value actually changed.
 * @returns {string[]}
 */
function applyFields(tc: any, body: ReviewOverride): typeof EDITABLE_FIELDS[number][] {
  const snapshot = Object.fromEntries(EDITABLE_FIELDS.map((field) => [field, JSON.stringify(tc[field])]));
  if (typeof body.name === 'string' && body.name.trim()) tc.name = body.name.trim();
  if (typeof body.objective === 'string') tc.objective = body.objective.trim();
  if (typeof body.precondition === 'string') tc.precondition = body.precondition.trim();
  if (Array.isArray(body.labels)) tc.labels = body.labels.map((label) => String(label).trim()).filter(Boolean);
  if (Array.isArray(body.reviewNotes)) tc.reviewNotes = body.reviewNotes;
  if (Array.isArray(body.testSteps)) {
    tc.testSteps = body.testSteps.map((step: any) => ({
      keyword: step.keyword || undefined,
      description: String(step.description || '').trim(),
      testData: String(step.testData || '').trim(),
      expectedResult: String(step.expectedResult || '').trim(),
    }));
  }
  return EDITABLE_FIELDS.filter((field) => JSON.stringify(tc[field]) !== snapshot[field]);
}

/** A manual or rejected test case leaves no open questions behind. */
function settleOpenQuestions(store: ClarificationStore, tcKey: string, status: string, decidedBy: string): void {
  const open = store.listOpen({ tcKeys: [tcKey] });
  if (status === REVIEW_STATUS.MANUAL) open.forEach((c) => store.markManual(c.id, decidedBy));
  if (status === REVIEW_STATUS.REJECTED) open.forEach((c) => store.dismiss(c.id, REJECTED_REASON, decidedBy));
}

/**
 * Applies a human edit or status override to a copy of the stored review and re-runs the readiness hold. Approving a
 * test case that still has open questions (or was marked manual by a decision) is refused with HELD and nothing changes.
 * @param {any} reviewedOutput - Stored reviewedTestCases artifact (not modified)
 * @param {ReviewOverride} body
 * @param {ClarificationStore} store
 * @param {ReviewReadinessContext} [ctx]
 * @returns {OverrideResult}
 */
export function applyReviewOverride(reviewedOutput: any, body: ReviewOverride, store: ClarificationStore, ctx: ReviewReadinessContext = {}): OverrideResult {
  const status = typeof body.reviewStatus === 'string' ? body.reviewStatus.trim().toUpperCase() : '';
  if (status && !SETTABLE_STATUSES.has(status)) {
    return { outcome: DECISION_OUTCOME.INVALID, message: `Review status "${status}" cannot be set; use one of ${[...SETTABLE_STATUSES].join(', ')}.` };
  }
  const draft = JSON.parse(JSON.stringify(reviewedOutput));
  const tc = (draft?.reviewedZephyrExport?.testCases || []).find((candidate: any) => candidate.key === body.key);
  if (!tc) return { outcome: DECISION_OUTCOME.NOT_FOUND, message: `Reviewed test case ${body.key} not found.` };

  const decidedBy = body.decidedBy?.trim() || DEFAULT_DECIDER;
  const changedFields = applyFields(tc, body);
  const statusChanged = Boolean(status) && status !== tc.reviewStatus;
  if (status) {
    tc.reviewStatus = status;
    settleOpenQuestions(store, tc.key, status, decidedBy);
  }
  recordHumanEdit(tc, { fields: changedFields, reviewStatus: statusChanged ? status : undefined, editedBy: decidedBy });
  refreshReviewReadiness(draft, store, ctx);
  if (APPROVING_STATUSES.has(status) && !APPROVING_STATUSES.has(tc.reviewStatus)) {
    return {
      outcome: DECISION_OUTCOME.HELD,
      message: `${tc.key} cannot be approved while it is ${tc.reviewStatus}: answer its questions, mark it manual or reject it.`,
      testCase: tc,
      openClarifications: collectOpenClarifications([tc]),
    };
  }
  return { outcome: DECISION_OUTCOME.UPDATED, reviewedOutput: draft, testCase: tc };
}

/** The step a question is about, as the rewrite needs it. */
function stepContext(tc: any, stepIndex: unknown): RewriteRequest['step'] | undefined {
  const index = Number(stepIndex);
  const step = Number.isInteger(index) && index > 0 ? tc?.testSteps?.[index - 1] : undefined;
  if (!step) return undefined;
  return {
    action: String(step.description || '').trim(),
    expected: String(step.expectedResult || '').split('\n').map((line: string) => line.trim()).filter(Boolean),
    testData: String(step.testData || '').trim(),
  };
}

/** The line the answer replaces: the subject when it is such a line, else the step part the target names. */
function originalLineFor(existing: Clarification, target: RewriteTarget, tc: any, step?: RewriteRequest['step']): string | undefined {
  const subject = typeof existing.context.subject === 'string' ? existing.context.subject : undefined;
  if (target === REWRITE_TARGET.PRECONDITION) return subject || (tc?.precondition ? String(tc.precondition) : undefined);
  if (target === REWRITE_TARGET.ACTION) return subject || step?.action;
  return subject && (step?.expected || []).includes(subject) ? subject : undefined;
}

/**
 * The rewrite request for an answer: the question, the original line and the step it belongs to.
 * @param {Clarification} existing
 * @param {string} answer
 * @param {AnswerIntakeOptions} options
 * @returns {RewriteRequest}
 */
export function rewriteRequestFor(existing: Clarification, answer: string, options: AnswerIntakeOptions): RewriteRequest {
  const tc = (options.reviewedOutput?.reviewedZephyrExport?.testCases || []).find((candidate: any) => candidate.key === existing.tcKey);
  const target = rewriteTargetFor(existing.ruleId);
  const step = stepContext(tc, existing.context.stepIndex);
  return {
    answer,
    ruleId: existing.ruleId,
    question: existing.question,
    subject: originalLineFor(existing, target, tc, step),
    stepIndex: Number(existing.context.stepIndex) || undefined,
    tcKey: existing.tcKey,
    step,
    precondition: tc?.precondition ? String(tc.precondition) : undefined,
    baseURL: options.baseURL ?? null,
  };
}

/**
 * Takes an answer in: refuses what is not an answer, records a data value as it is, and rewrites a step line or an
 * instruction into the line the test case carries. Nothing is stored when the answer is refused.
 * @private
 */
async function takeInAnswer(store: ClarificationStore, existing: Clarification, answer: string, by: string, options: AnswerIntakeOptions): Promise<ClarifyResult> {
  const verdict = acceptAnswer(answer, existing.ruleId);
  if (!verdict.ok) return { outcome: DECISION_OUTCOME.INVALID, message: verdict.reask };
  let intake: AnswerIntake = { original: answer, rewritten: verdict.normalized ?? answer, summary: `Recorded as: ${verdict.normalized ?? answer}` };
  if (verdict.needsRewrite && existing.ruleId && REWRITTEN_RULES.has(existing.ruleId)) {
    const rewrite = await rewriteAnswer(rewriteRequestFor(existing, answer, options), options.chat);
    if (!rewrite.ok) return { outcome: DECISION_OUTCOME.INVALID, message: rewrite.reask };
    intake = { original: answer, rewritten: rewrite.rewritten, summary: rewrite.summary };
  }
  store.answer(existing.id, intake.rewritten, by);
  const clarification = store.setContext(existing.id, { answerIntake: intake });
  return { outcome: DECISION_OUTCOME.UPDATED, clarification: clarification ?? undefined, recorded: intake.rewritten, intake };
}

/**
 * Records a human decision on a clarification: an answer, a manual-test decision or a dismissal. A question already
 * answered MAX_ASK_ROUNDS times without clearing the gap needs a decision instead of another answer. An answer that is
 * refused consumes no round: the question stays open with the re-ask message.
 * @param {ClarificationStore} store
 * @param {ClarifyDecision} decision
 * @param {AnswerIntakeOptions} [options] - The review (to find the step), the application's origin and the model call
 * @returns {Promise<ClarifyResult>}
 */
export async function applyClarificationDecision(store: ClarificationStore, decision: ClarifyDecision, options: AnswerIntakeOptions = {}): Promise<ClarifyResult> {
  const existing = decision.id ? store.get(decision.id) : null;
  if (!existing) return { outcome: DECISION_OUTCOME.NOT_FOUND, message: `Clarification ${decision.id ?? ''} not found.` };
  const by = decision.decidedBy?.trim() || DEFAULT_DECIDER;
  const action = String(decision.action || CLARIFY_ACTION.ANSWER).trim().toUpperCase();

  let clarification: Clarification | null;
  if (action === CLARIFY_ACTION.ANSWER) {
    const answer = decision.answer?.trim();
    if (!answer) return { outcome: DECISION_OUTCOME.INVALID, message: 'An answer is required.' };
    if (existing.context.requiresDecision) {
      return { outcome: DECISION_OUTCOME.INVALID, message: 'Earlier answers did not resolve this question: mark the test case manual, dismiss the question or reject the test case.' };
    }
    return takeInAnswer(store, existing, answer, by, options);
  }
  if (action === CLARIFY_ACTION.MARK_MANUAL) {
    clarification = store.markManual(existing.id, by);
  } else if (action === CLARIFY_ACTION.DISMISS) {
    clarification = store.dismiss(existing.id, decision.reason?.trim() || DISMISSED_REASON, by);
  } else {
    return { outcome: DECISION_OUTCOME.INVALID, message: `Unknown action "${action}"; use one of ${Object.values(CLARIFY_ACTION).join(', ')}.` };
  }
  return { outcome: DECISION_OUTCOME.UPDATED, clarification: clarification ?? undefined };
}
