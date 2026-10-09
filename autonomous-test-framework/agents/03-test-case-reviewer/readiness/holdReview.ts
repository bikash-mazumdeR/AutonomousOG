'use strict';

/**
 * @fileoverview Agent 03 automation-readiness gate: holds every test case that cannot be automated without guessing and
 * raises one specific question per gap, answered at the Agent 03 approval gate — instead of approving it and letting
 * Agent 05 discover the gap.
 */

import {
  CLARIFICATION_STATUS, Clarification, ClarificationRequest, ClarificationStore,
} from '../../../core/clarifications/ClarificationStore';
import { assessReadiness } from '../../../core/readiness/readinessRules';
import { OWNING_STAGE, owningStageFor } from '../../../core/readiness/ownership';
import { questionFor } from '../../../core/readiness/questions';
import { READINESS_RULE as RULE, SLA_PATTERN } from '../../../core/readiness/readinessConstants';
import {
  MissingItem, READINESS_PHASE, ReadinessInput, ReadinessMode,
} from '../../../core/readiness/readinessTypes';
import { REVIEW_STATUS } from '../../../core/types';
import { targetedBrowsers } from '../../../core/readiness/browserTargets';
import { SUPPORTED_CAPABILITIES } from '../../05-playwright-script-generator/capabilities';

const STAGE_ID = OWNING_STAGE.TEST_CASE_REVIEW;

/** Label added to test cases a human decided to keep manual. */
export const MANUAL_LABEL = 'Manual';

/** Who settles the open questions of a test case the capability gate routed manual. */
const CAPABILITY_GATE_DECIDER = 'capability-gate';

/** Owners whose open questions hold a test case at review; data and environment gaps are asked by their own stages later. */
const HOLDING_OWNERS: ReadonlySet<string> = new Set([OWNING_STAGE.TEST_CASE_REVIEW, OWNING_STAGE.REQUIREMENTS]);

/** Rules Agent 03 evaluates itself; the same question raised by a later stage is superseded by Agent 03's own result. */
const GENERATION_ONLY_RULES: ReadonlySet<string> = new Set([
  RULE.UNRESOLVED_BINDING, RULE.UNRESOLVED_REQUEST_BODY, RULE.API_AUTH, RULE.AUT_BASE_URL, RULE.WORDING_AUDIT, RULE.DISCOVERY_INTERRUPTED,
]);
const REVIEW_EVALUATED_RULES: ReadonlySet<string> = new Set(Object.values(RULE).filter((rule) => !GENERATION_ONLY_RULES.has(rule)));

/** Review-phase readiness settings. */
export interface ReviewReadinessContext {
  /** Performance threshold env var from the AUT profile, when the project defines one. */
  thresholdEnv?: string;
  /** Capabilities the harness supports; a line that needs only those is assertable. Defaults to Agent 05's published support. */
  supportedCapabilities?: readonly string[];
}

/** Test cases held or marked manual. */
export interface HoldSummary {
  held: string[];
  manual: string[];
}

function modeFor(tc: any): ReadinessMode {
  if (tc.type === 'API') return 'API';
  return tc.type === 'Performance' ? 'K6' : 'UI';
}

/**
 * Readiness facts of a reviewed test case (steps numbered from 1).
 * @param {any} tc
 * @returns {ReadinessInput}
 */
export function readinessInputFor(tc: any): ReadinessInput {
  const steps = (tc.testSteps || []).map((step: any, idx: number) => ({
    index: idx + 1,
    action: String(step.description || '').trim(),
    expected: String(step.expectedResult || '').split('\n').map((line) => line.trim()).filter(Boolean),
    testData: String(step.testData || '').trim(),
    data: [],
  }));
  const details = tc.apiDetails;
  const ref = tc.performanceRef;
  return {
    precondition: String(tc.precondition || ''),
    steps,
    targetBrowsers: targetedBrowsers([String(tc.name || ''), String(tc.precondition || ''), ...steps.flatMap((step: any) => [step.action, ...step.expected])]),
    api: details ? { method: String(details.method || ''), endpoint: String(details.endpoint || '').trim(), expectedStatusCode: Number(details.expectedStatusCode) } : undefined,
    performance: ref ? {
      scenario: String(ref.scenario || '').toLowerCase(),
      targetEndpoint: String(ref.targetEndpoint || '').trim(),
      slaText: steps.flatMap((step: any) => step.expected).find((line: string) => SLA_PATTERN.test(line)),
    } : undefined,
  };
}

function requestFor(tc: any, item: MissingItem): ClarificationRequest {
  return {
    sourceStage: STAGE_ID,
    owningStage: owningStageFor(item),
    kind: item.kind,
    ruleId: item.ruleId,
    tcKey: tc.key,
    featureId: tc.featureId,
    requirementRef: tc.requirementRefs?.[0],
    stepIndex: item.stepIndex,
    subject: item.subject,
    question: questionFor(item),
    context: { detail: item.detail, subject: item.subject },
    subjectHash: tc.hash,
  };
}

/** Resolves questions later stages raised for rules Agent 03 has just re-evaluated for this test case. */
function resolveSupersededQuestions(store: ClarificationStore, tc: any): void {
  const upstream = store.listOpen({ tcKeys: [tc.key] }).filter((c) => c.sourceStage !== STAGE_ID);
  for (const sourceStage of new Set(upstream.map((c) => c.sourceStage))) {
    const stillOpen = upstream.filter((c) => c.sourceStage === sourceStage
      && !(c.ruleId && REVIEW_EVALUATED_RULES.has(c.ruleId))
      && aboutCurrentTestCase(c, tc, store.runId));
    store.resolveMissing({ sourceStage, tcKey: tc.key, firingKeys: stillOpen.map((c) => c.dedupeKey) });
  }
}

/**
 * Whether a later stage's question is about the test case as it reads now. A question carrying a subject hash is
 * about that content only; one raised without a hash (before hashes were recorded) is trusted only within the run
 * that raised it, since a regenerated test case keeps its key but not its steps.
 */
function aboutCurrentTestCase(c: Clarification, tc: any, runId: string | null): boolean {
  if (c.subjectHash) return c.subjectHash === tc.hash;
  return !c.raisedRunId || !runId || c.raisedRunId === runId;
}

/**
 * Open Agent 01 questions about a criterion the test case covers (linked by Agent 02). Agent 01 asks them per story, not
 * per test case, so they are not found by test case key; answering one releases every test case that depends on it.
 */
function openRequirementQuestions(tc: any, store: ClarificationStore): Clarification[] {
  return (Array.isArray(tc.openQuestions) ? tc.openQuestions : [])
    .map((q: any) => (q?.clarificationId ? store.get(String(q.clarificationId)) : null))
    .filter((c: Clarification | null): c is Clarification => Boolean(c) && (c as Clarification).status === CLARIFICATION_STATUS.OPEN);
}

function applyHold(tc: any, open: Clarification[]): void {
  if (open.length === 0) {
    if (tc.reviewStatus === REVIEW_STATUS.HELD) tc.reviewStatus = tc.reviewStatusBeforeHold || REVIEW_STATUS.PASSED;
    delete tc.reviewStatusBeforeHold;
    delete tc.openClarifications;
    return;
  }
  if (tc.reviewStatus !== REVIEW_STATUS.HELD) tc.reviewStatusBeforeHold = tc.reviewStatus;
  tc.reviewStatus = REVIEW_STATUS.HELD;
  tc.openClarifications = open.map(heldReasonFor);
}

/**
 * Everything a reviewer needs to understand and resolve one hold reason: the question, the rule that found the gap,
 * the step and line it is about, and earlier answers that did not clear it.
 * @param {Clarification} c
 * @returns {object}
 */
export function heldReasonFor(c: Clarification): Record<string, unknown> {
  const stepIndex = Number(c.context.stepIndex);
  return {
    id: c.id,
    kind: c.kind,
    ruleId: c.ruleId,
    question: c.question,
    detail: typeof c.context.detail === 'string' ? c.context.detail : undefined,
    stepIndex: Number.isInteger(stepIndex) && stepIndex > 0 ? stepIndex : undefined,
    subject: typeof c.context.subject === 'string' ? c.context.subject : undefined,
    names: Array.isArray(c.context.names) ? c.context.names.filter((name: unknown) => typeof name === 'string') : undefined,
    owningStage: c.owningStage,
    sourceStage: c.sourceStage,
    askRounds: c.askRounds,
    previousAnswer: typeof c.context.previousAnswer === 'string' ? c.context.previousAnswer : undefined,
    requiresDecision: Boolean(c.context.requiresDecision),
  };
}

function markManual(tc: any): void {
  tc.reviewStatus = REVIEW_STATUS.MANUAL;
  tc.labels = [...new Set([...(tc.labels || []), MANUAL_LABEL])];
  delete tc.reviewStatusBeforeHold;
  delete tc.openClarifications;
}

function manualTestCaseKeys(store: ClarificationStore, testCases: any[]): Set<string> {
  const hashByKey = new Map(testCases.map((tc) => [tc.key, tc.hash]));
  return new Set(store.list({ statuses: [CLARIFICATION_STATUS.MANUAL] })
    .filter((c) => c.tcKey && hashByKey.has(c.tcKey) && (!c.subjectHash || !hashByKey.get(c.tcKey) || c.subjectHash === hashByKey.get(c.tcKey)))
    .map((c) => c.tcKey as string));
}

/**
 * Evaluates automation readiness for reviewed test cases: raises a question per gap, holds test cases with open
 * questions (including ones later stages raised), releases answered ones and applies manual decisions.
 * @param {any[]} testCases - Reviewed test cases (updated in place; rejected ones are skipped)
 * @param {ClarificationStore} store
 * @param {ReviewReadinessContext} [ctx]
 * @returns {HoldSummary}
 */
export function holdUnreadyTestCases(testCases: any[], store: ClarificationStore, ctx: ReviewReadinessContext = {}): HoldSummary {
  const summary: HoldSummary = { held: [], manual: [] };
  const manualKeys = manualTestCaseKeys(store, testCases);
  const supportedCapabilities = ctx.supportedCapabilities || [...SUPPORTED_CAPABILITIES.keys()];
  for (const tc of testCases.filter((candidate) => candidate.reviewStatus !== REVIEW_STATUS.REJECTED)) {
    if (tc.reviewStatus === REVIEW_STATUS.MANUAL) {
      // Routed out by the capability gate (or kept manual by a human): no question of its own stays open.
      store.listOpen({ tcKeys: [tc.key] }).forEach((c) => store.markManual(c.id, CAPABILITY_GATE_DECIDER));
      markManual(tc);
      summary.manual.push(tc.key);
      continue;
    }
    if (manualKeys.has(tc.key)) {
      markManual(tc);
      summary.manual.push(tc.key);
      continue;
    }
    const items = assessReadiness(readinessInputFor(tc), {
      mode: modeFor(tc), baseURL: null, baseUrlEnv: '', authStrategy: 'none', thresholdEnv: ctx.thresholdEnv, phase: READINESS_PHASE.REVIEW, supportedCapabilities,
    });
    const raised = items.map((item) => store.raise(requestFor(tc, item)));
    store.resolveMissing({ sourceStage: STAGE_ID, tcKey: tc.key, firingKeys: raised.map((c) => c.dedupeKey) });
    resolveSupersededQuestions(store, tc);
    const open = [...store.listOpen({ tcKeys: [tc.key] }), ...openRequirementQuestions(tc, store)]
      .filter((c, idx, all) => HOLDING_OWNERS.has(c.owningStage) && all.findIndex((other) => other.id === c.id) === idx);
    applyHold(tc, open);
    if (open.length > 0) summary.held.push(tc.key);
  }
  retireOrphanedQuestions(store, testCases);
  return summary;
}

/**
 * Resolves open questions about test cases that no longer exist in this review: a regeneration hands out new keys,
 * and a question about a key nobody has any more can only mislead the gate.
 */
function retireOrphanedQuestions(store: ClarificationStore, testCases: any[]): void {
  const keys = new Set(testCases.map((tc) => String(tc.key)));
  const orphans = store.listOpen().filter((c) => c.tcKey && !keys.has(String(c.tcKey)));
  const scopes = new Set(orphans.map((c) => `${c.sourceStage}\u0000${c.tcKey}`));
  for (const scope of scopes) {
    const [sourceStage, tcKey] = scope.split('\u0000');
    store.resolveMissing({ sourceStage, tcKey, firingKeys: [] });
  }
}
