'use strict';

/**
 * @fileoverview Writes Agent 05's NEEDS_CONTEXT gaps back as clarifications routed to the stage that owns the missing
 * information, so the next run asks upstream instead of failing here again. A test case routed MANUAL raises its
 * reason and is marked manual at once, so Agent 03 holds it as such without a human having to answer. A generated
 * test whose body accepted the application's spelling, or left a clause unasserted, raises a non-blocking note.
 */

import { ClarificationStore } from '../../../core/clarifications/ClarificationStore';
import { OWNING_STAGE, owningStageFor } from '../../../core/readiness/ownership';
import { questionFor } from '../../../core/readiness/questions';
import { READINESS_RULE } from '../../../core/readiness/readinessConstants';
import { MISSING_KINDS, MissingItem, MissingKind } from '../../../core/readiness/readinessTypes';
import { AutomationTestCaseResult } from '../../../core/types';
import { AutomationTestCase } from '../contracts/automationTestCase';
import { STAGE_ID, TC_OUTCOME } from '../constants';
import { classifyGap } from '../validation/gapClassifier';

type ResultGap = NonNullable<AutomationTestCaseResult['missing']>[number];

/** What was written back. */
export interface WriteBackSummary {
  /** Distinct questions raised for test cases. */
  raised: number;
  /** Distinct environment issues (one per project). */
  environment: number;
  /** Earlier questions resolved because their gap no longer occurs. */
  resolved: number;
  /** Test cases routed MANUAL whose clarification was marked manual at once. */
  manual: number;
  /** Non-blocking notes on generated tests (divergences, unasserted clauses). */
  notes: number;
}

const STEP_IN_DETAIL = /\bStep (\d+)\b/;

/**
 * Rules whose question is about one exact line of a step. The line is kept on the question, so two findings in one
 * step stay two questions and the answer replaces that line at test case review.
 */
const LINE_RULES: ReadonlySet<string> = new Set([
  READINESS_RULE.WORDING_AUDIT, READINESS_RULE.MODEL_EXPECTED_RESULT, READINESS_RULE.APPLICATION_DIVERGENCE, READINESS_RULE.PARTIAL_LINE_UNASSERTED,
]);
const UNKNOWN_KIND: MissingKind = 'STATE';

function toMissingItem(gap: ResultGap): MissingItem {
  const kind = ((MISSING_KINDS as readonly string[]).includes(gap.kind) ? gap.kind : UNKNOWN_KIND) as MissingKind;
  const step = gap.detail.match(STEP_IN_DETAIL);
  // Every gap leaves with a rule id: the outcomes classify theirs, this is the safety net for any other producer
  return classifyGap({
    kind, detail: gap.detail, ruleId: gap.ruleId, stepIndex: gap.stepIndex ?? (step ? Number(step[1]) : undefined), subject: gap.subject, fixHint: gap.fixHint,
  }, 'discovery');
}

function raiseGap(store: ClarificationStore, result: AutomationTestCaseResult, gap: ResultGap, tc: AutomationTestCase | undefined) {
  const item = toMissingItem(gap);
  const owningStage = owningStageFor(item);
  const environment = owningStage === OWNING_STAGE.ENVIRONMENT;
  const aboutLine = Boolean(item.ruleId && LINE_RULES.has(item.ruleId));
  const clarification = store.raise({
    sourceStage: STAGE_ID,
    owningStage,
    kind: item.kind,
    ruleId: item.ruleId,
    tcKey: environment ? undefined : result.tcKey,
    featureId: tc?.featureId,
    requirementRef: tc?.requirementRefs[0],
    stepIndex: environment ? undefined : item.stepIndex,
    // Project-wide questions are kept apart by subject (e.g. one question per missing browser)
    subject: environment || aboutLine ? item.subject : undefined,
    // The content the question is about: Agent 03 applies the answer to that content only (applyAnswers' check)
    subjectHash: environment ? undefined : tc?.hash,
    question: questionFor(item),
    context: {
      detail: item.detail,
      tcKey: result.tcKey,
      ...(aboutLine ? { subject: item.subject } : {}),
      ...(item.names?.length ? { names: item.names } : {}),
      ...(item.fixHint ? { fixHint: item.fixHint } : {}),
      ...(result.status === TC_OUTCOME.MANUAL ? { lane: TC_OUTCOME.MANUAL, capabilities: result.capabilities } : {}),
    },
  });
  Object.assign(gap, { owningStage, clarificationId: clarification.id, ...(item.ruleId && !gap.ruleId ? { ruleId: item.ruleId } : {}) });
  return { clarification, environment };
}

/** The non-blocking notes a generated test carries, as gaps to raise. */
function notesOf(result: AutomationTestCaseResult, tc: AutomationTestCase | undefined): ResultGap[] {
  const line = (stepIndex: number, text: string) => tc?.steps.find((step) => step.index === stepIndex)?.expected.find((expected) => expected.includes(text));
  const divergences: ResultGap[] = (result.applicationDifferences || []).map((difference) => {
    // The step travels in criterionText ("Step N: <line>"): ApplicationDifference is the survey's shape and has no step field
    const stepIndex = Number(difference.criterionText.match(STEP_IN_DETAIL)?.[1] || difference.page?.match(STEP_IN_DETAIL)?.[1] || 0);
    return {
      kind: 'EXPECTED_RESULT',
      ruleId: READINESS_RULE.APPLICATION_DIVERGENCE,
      stepIndex,
      subject: line(stepIndex, difference.requirementText) || difference.requirementText,
      detail: `Step ${stepIndex}: the test case quotes "${difference.requirementText}" and the application shows "${difference.closest}"; the test asserts the application's text.`,
    };
  });
  const unasserted: ResultGap[] = (result.unasserted || []).map((clause) => ({
    kind: 'EXPECTED_RESULT',
    ruleId: READINESS_RULE.PARTIAL_LINE_UNASSERTED,
    stepIndex: clause.stepIndex,
    subject: line(clause.stepIndex, clause.clause) || clause.clause,
    detail: `Step ${clause.stepIndex}: "${clause.clause}" was not asserted (${clause.reason}); the rest of the line was.`,
  }));
  return [...divergences, ...unasserted];
}

/**
 * Raises one clarification per NEEDS_CONTEXT gap (environment gaps once per project), marks a MANUAL test case's
 * clarification manual at once, raises a non-blocking note per divergence or unasserted clause of a generated test,
 * resolves earlier questions whose gap no longer occurs, and annotates each gap with its owning stage and
 * clarification id.
 * @param {ClarificationStore} store
 * @param {AutomationTestCaseResult[]} results - Agent 05 outcomes (annotated in place)
 * @param {AutomationTestCase[]} testCases
 * @param {{ scoped?: boolean }} [options] - scoped: the run executed only some test cases against the application
 * @returns {WriteBackSummary}
 */
export function writeBackClarifications(
  store: ClarificationStore,
  results: AutomationTestCaseResult[],
  testCases: AutomationTestCase[],
  options: { scoped?: boolean } = {},
): WriteBackSummary {
  const byKey = new Map(testCases.map((tc) => [tc.tcKey, tc]));
  const summary: WriteBackSummary = { raised: 0, environment: 0, resolved: 0, manual: 0, notes: 0 };
  const raised = new Set<string>();
  const environment = new Set<string>();
  const interruptions: string[] = [];
  for (const result of results) {
    const tc = byKey.get(result.tcKey);
    if (result.status === TC_OUTCOME.GENERATED) {
      const firingKeys = notesOf(result, tc).map((note) => raiseGap(store, result, note, tc).clarification.dedupeKey);
      summary.notes += firingKeys.length;
      summary.resolved += store.resolveMissing({ sourceStage: STAGE_ID, tcKey: result.tcKey, firingKeys });
      continue;
    }
    if (result.status !== TC_OUTCOME.NEEDS_CONTEXT && result.status !== TC_OUTCOME.MANUAL) continue;
    const firingKeys: string[] = [];
    for (const gap of result.missing || []) {
      const outcome = raiseGap(store, result, gap, tc);
      (outcome.environment ? environment : raised).add(outcome.clarification.id);
      firingKeys.push(outcome.clarification.dedupeKey);
      if (outcome.clarification.ruleId === READINESS_RULE.DISCOVERY_INTERRUPTED) interruptions.push(outcome.clarification.dedupeKey);
      if (result.status === TC_OUTCOME.MANUAL && store.markManual(outcome.clarification.id, STAGE_ID)) summary.manual += 1;
    }
    summary.resolved += store.resolveMissing({ sourceStage: STAGE_ID, tcKey: result.tcKey, firingKeys });
  }
  summary.raised = raised.size;
  summary.environment = environment.size;
  // A scoped run did not try the other test cases against the application, so it cannot tell their interruptions are over
  if (options.scoped) return summary;
  // An interruption is over as soon as a run is not interrupted; nobody has to answer it
  summary.resolved += store.resolveRule({ sourceStage: STAGE_ID, ruleId: READINESS_RULE.DISCOVERY_INTERRUPTED, firingKeys: interruptions });
  return summary;
}
