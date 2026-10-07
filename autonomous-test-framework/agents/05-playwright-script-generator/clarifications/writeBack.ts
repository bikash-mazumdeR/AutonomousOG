'use strict';

/**
 * @fileoverview Writes Agent 05's NEEDS_CONTEXT gaps back as clarifications routed to the stage that owns the missing
 * information, so the next run asks upstream instead of failing here again.
 */

import { ClarificationStore } from '../../../core/clarifications/ClarificationStore';
import { OWNING_STAGE, owningStageFor } from '../../../core/readiness/ownership';
import { questionFor } from '../../../core/readiness/questions';
import { READINESS_RULE } from '../../../core/readiness/readinessConstants';
import { MISSING_KINDS, MissingItem, MissingKind } from '../../../core/readiness/readinessTypes';
import { AutomationTestCaseResult } from '../../../core/types';
import { AutomationTestCase } from '../contracts/automationTestCase';
import { STAGE_ID, TC_OUTCOME } from '../constants';

type ResultGap = NonNullable<AutomationTestCaseResult['missing']>[number];

/** What was written back. */
export interface WriteBackSummary {
  /** Distinct questions raised for test cases. */
  raised: number;
  /** Distinct environment issues (one per project). */
  environment: number;
  /** Earlier questions resolved because their gap no longer occurs. */
  resolved: number;
}

const STEP_IN_DETAIL = /\bStep (\d+)\b/;

/**
 * Rules whose question is about one exact line of a step. The line is kept on the question, so two findings in one
 * step stay two questions and the answer replaces that line at test case review.
 */
const LINE_RULES: ReadonlySet<string> = new Set([READINESS_RULE.WORDING_AUDIT]);
const UNKNOWN_KIND: MissingKind = 'STATE';

function toMissingItem(gap: ResultGap): MissingItem {
  const kind = ((MISSING_KINDS as readonly string[]).includes(gap.kind) ? gap.kind : UNKNOWN_KIND) as MissingKind;
  const step = gap.detail.match(STEP_IN_DETAIL);
  return {
    kind, detail: gap.detail, ruleId: gap.ruleId, stepIndex: gap.stepIndex ?? (step ? Number(step[1]) : undefined), subject: gap.subject,
  };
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
    question: questionFor(item),
    context: {
      detail: item.detail, tcKey: result.tcKey, ...(aboutLine ? { subject: item.subject } : {}), ...(item.names?.length ? { names: item.names } : {}),
    },
  });
  Object.assign(gap, { owningStage, clarificationId: clarification.id });
  return { clarification, environment };
}

/**
 * Raises one clarification per NEEDS_CONTEXT gap (environment gaps once per project), resolves earlier questions whose
 * gap no longer occurs, and annotates each gap with its owning stage and clarification id.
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
  const raised = new Set<string>();
  const environment = new Set<string>();
  const interruptions: string[] = [];
  let resolved = 0;
  for (const result of results) {
    if (result.status === TC_OUTCOME.GENERATED) {
      resolved += store.resolveMissing({ sourceStage: STAGE_ID, tcKey: result.tcKey, firingKeys: [] });
      continue;
    }
    if (result.status !== TC_OUTCOME.NEEDS_CONTEXT) continue;
    const firingKeys: string[] = [];
    for (const gap of result.missing || []) {
      const outcome = raiseGap(store, result, gap, byKey.get(result.tcKey));
      (outcome.environment ? environment : raised).add(outcome.clarification.id);
      firingKeys.push(outcome.clarification.dedupeKey);
      if (outcome.clarification.ruleId === READINESS_RULE.DISCOVERY_INTERRUPTED) interruptions.push(outcome.clarification.dedupeKey);
    }
    resolved += store.resolveMissing({ sourceStage: STAGE_ID, tcKey: result.tcKey, firingKeys });
  }
  // A scoped run did not try the other test cases against the application, so it cannot tell their interruptions are over
  if (options.scoped) return { raised: raised.size, environment: environment.size, resolved };
  // An interruption is over as soon as a run is not interrupted; nobody has to answer it
  resolved += store.resolveRule({ sourceStage: STAGE_ID, ruleId: READINESS_RULE.DISCOVERY_INTERRUPTED, firingKeys: interruptions });
  return { raised: raised.size, environment: environment.size, resolved };
}
