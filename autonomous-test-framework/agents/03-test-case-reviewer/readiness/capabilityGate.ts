'use strict';

/**
 * @fileoverview Agent 03 capability gate: compares what each test case needs beyond the page's DOM — as Agent 02
 * tagged it and as the deterministic classifier reads its wording — with what the Agent 05 harness supports, and routes
 * the test case to its lane before the readiness hold. A test case that needs a simulated gateway, an external channel
 * or a backend fact is verified manually, with the reason on the test case and at the gate, instead of being parked by
 * Agent 05 with a question nobody can answer.
 */

import {
  AUTOMATION_LANE, AutomationLane, CAPABILITY, Capability, CapabilityDemand, CapabilityVerdict, storedCapabilities, uniqueCapabilities,
} from '../../../core/capabilities/capabilities';
import {
  CAPABILITY_CLASSIFIER_VERSION, Observability, OBSERVABILITY, classifyCapabilityDemands, stepsDemanding,
} from '../../../core/capabilities/capabilityRules';
import { SUPPORTED_CAPABILITIES, laneFor } from '../../05-playwright-script-generator/capabilities';
import { CLARIFICATION_STATUS, ClarificationStore } from '../../../core/clarifications/ClarificationStore';
import { REVIEW_STATUS } from '../../../core/types';
import { MANUAL_LABEL, readinessInputFor } from './holdReview';

/** Label added to a test case routed manual because the harness lacks a capability it needs. */
export const NEEDS_LABEL_PREFIX = 'Needs:';

/** The reason a negative sign-in test case is routed manual when the profile forbids invalid sign-ins. */
export const INVALID_SIGN_IN_REASON = 'the AUT profile forbids invalid sign-ins against this application (auth.allowInvalidSignIns: false)';

/** A test data placeholder that stands for a deliberately wrong credential. */
const INVALID_CREDENTIAL_PLACEHOLDER = /\{\{(?:invalid|wrong|incorrect|unknown|nonexistent|unregistered|bad|fake|expired)[A-Za-z0-9]*(?:password|passcode|email|username|login|credential|user)[A-Za-z0-9]*\}\}/i;

/** What the gate knows about the project. */
export interface CapabilityGateOptions {
  supported?: ReadonlyMap<Capability, AutomationLane>;
  /** auth.allowInvalidSignIns of the AUT profile; false routes test cases that sign in with a wrong credential manual. */
  allowInvalidSignIns?: boolean;
}

/** How a routing decision is reported. */
export type RoutingAnnotator = (tc: any, finding: string, severity: 'INFO' | 'MINOR', suggestion: string) => void;

/** The gate's outcome for one review. */
export interface RoutingSummary {
  manual: string[];
  api: string[];
  disagreements: string[];
}

/** Observability of the criteria a story records ("AC-3" → UI_SIMULATED), from Agent 01's evidence. */
export function criteriaObservabilityOf(story: any): Record<string, Observability> {
  const table: Record<string, Observability> = {};
  for (const entry of Array.isArray(story?.criteriaEvidence) ? story.criteriaEvidence : []) {
    const ref = String(entry?.ref || '').toUpperCase();
    const observability = String(entry?.observability || '').toUpperCase() as Observability;
    if (ref && (Object.values(OBSERVABILITY) as string[]).includes(observability)) table[ref] = observability;
  }
  return table;
}

/** The story of the analysis a test case belongs to, when the analysis has it. */
export function storyOf(analysis: any, tc: any): any {
  for (const feature of analysis?.features || []) {
    const story = (feature?.userStories || []).find((s: any) => s?.id === tc?.userStoryId);
    if (story) return story;
  }
  return null;
}

/** One line per capability one source saw and the other did not. */
function disagreementLines(llm: Capability[], rule: Capability[], demands: CapabilityDemand[]): string[] {
  const lines: string[] = [];
  for (const capability of rule.filter((c) => !llm.includes(c))) {
    const steps = stepsDemanding(demands, capability);
    const evidence = demands.find((d) => d.capability === capability)?.evidence || '';
    lines.push(`${capability}: the wording demands it${steps.length ? ` (step ${steps.join(', ')}: '${evidence}')` : ` ('${evidence}')`} but Agent 02 did not tag it`);
  }
  for (const capability of llm.filter((c) => !rule.includes(c))) {
    lines.push(`${capability}: tagged by Agent 02 but no wording demands it`);
  }
  return lines;
}

/** Why the test case is manual, naming the step and wording that demand each unsupported capability. */
function manualReason(unsupported: Capability[], demands: CapabilityDemand[], decisionReason: string | undefined): string {
  const where = unsupported.map((capability) => {
    const demand = demands.find((d) => d.capability === capability);
    const steps = stepsDemanding(demands, capability);
    const place = demand ? ` (${steps.length ? `step ${steps[0]}: ` : ''}'${demand.evidence}')` : '';
    return `${capability}${place}`;
  });
  return `Needs ${where.join(' and ')}, which the harness does not support${decisionReason ? ` — ${decisionReason.replace(/^Needs /, '')}` : ''}`;
}

/**
 * The capability verdict of one test case: the union of Agent 02's tags and the classifier's reading of the wording
 * and the criteria's observability, compared with the harness.
 * @param {any} tc - Reviewed test case
 * @param {any} story - The analysed story it belongs to (for criteria observability); null when unknown
 * @param {CapabilityGateOptions} [options]
 * @returns {CapabilityVerdict}
 */
export function assessCapabilities(tc: any, story: any, options: CapabilityGateOptions = {}): CapabilityVerdict {
  const demands = classifyCapabilityDemands(readinessInputFor(tc), {
    type: tc.type, requirementRefs: tc.requirementRefs || [], criteriaObservability: criteriaObservabilityOf(story),
  });
  const ruleDerived = uniqueCapabilities(demands.map((d) => d.capability));
  const llmDerived = Array.isArray(tc.capabilities) && tc.capabilities.length > 0 ? storedCapabilities(tc) : [];
  const capabilities = uniqueCapabilities([...llmDerived, ...ruleDerived]);
  const supported = options.supported || SUPPORTED_CAPABILITIES;
  const decision = laneFor(capabilities);
  const unsupported = capabilities.filter((c) => !supported.has(c));
  const lane = unsupported.length > 0 ? AUTOMATION_LANE.MANUAL : decision.lane;
  const disagreement = disagreementLines(llmDerived, ruleDerived, demands).filter(() => llmDerived.length > 0);
  return {
    capabilities,
    llmDerived,
    ruleDerived,
    unsupported,
    lane,
    ...(lane === AUTOMATION_LANE.MANUAL ? { reason: manualReason(unsupported, demands, decision.reason) } : {}),
    ...(disagreement.length > 0 ? { disagreement } : {}),
    classifierVersion: CAPABILITY_CLASSIFIER_VERSION,
  };
}

/** Whether the test case signs in with a deliberately wrong credential placeholder. */
function bindsInvalidCredential(tc: any): boolean {
  const text = [tc.precondition, ...(tc.testSteps || []).flatMap((s: any) => [s.description, s.testData])].join('\n');
  return INVALID_CREDENTIAL_PLACEHOLDER.test(text);
}

/** Marks a test case manual for a capability reason, and settles any open question it has. */
function routeManual(tc: any, reason: string, labels: string[], store: ClarificationStore | undefined): void {
  tc.reviewStatus = REVIEW_STATUS.MANUAL;
  tc.automationLane = AUTOMATION_LANE.MANUAL;
  tc.labels = [...new Set([...(tc.labels || []), MANUAL_LABEL, ...labels])];
  delete tc.reviewStatusBeforeHold;
  delete tc.openClarifications;
  if (store) store.listOpen({ tcKeys: [tc.key] }).forEach((c) => store.markManual(c.id, 'capability-gate'));
  if (store) {
    store.list({ tcKeys: [tc.key], statuses: [CLARIFICATION_STATUS.ANSWERED] }).forEach((c) => store.markManual(c.id, 'capability-gate'));
  }
  if (!(tc.reviewNotes || []).includes(reason)) tc.reviewNotes = [...(tc.reviewNotes || []), reason];
}

/** A human set the status explicitly at review: routing never overrides it. */
const humanDecided = (tc: any): boolean => Boolean(tc.humanEdit?.reviewStatus);

/**
 * Routes every reviewed test case to its lane: MANUAL when it needs a capability the harness lacks (or signs in with
 * a wrong credential the profile forbids), API when it calls the API directly, UI otherwise. The verdict is recorded
 * on the test case; a human's explicit status is respected. Rejected test cases are left alone.
 * @param {any[]} testCases - Reviewed test cases (updated in place)
 * @param {any} analysis - The Agent 01 analysis (criteria observability); may be empty
 * @param {ClarificationStore | undefined} store - Open questions of a manual test case are marked manual
 * @param {RoutingAnnotator} annotate - Records a review finding
 * @param {CapabilityGateOptions} [options]
 * @returns {RoutingSummary}
 */
export function routeByCapability(
  testCases: any[],
  analysis: any,
  store: ClarificationStore | undefined,
  annotate: RoutingAnnotator,
  options: CapabilityGateOptions = {},
): RoutingSummary {
  const summary: RoutingSummary = { manual: [], api: [], disagreements: [] };
  for (const tc of testCases.filter((candidate) => candidate.reviewStatus !== REVIEW_STATUS.REJECTED)) {
    const verdict = assessCapabilities(tc, storyOf(analysis, tc), options);
    tc.capabilityVerdict = verdict;
    tc.capabilityDemands = verdict.capabilities.filter((c) => c !== CAPABILITY.UI_DOM)
      .map((capability): CapabilityDemand => ({ capability, evidence: verdict.llmDerived.includes(capability) ? 'Agent 02 tag' : 'wording', source: verdict.llmDerived.includes(capability) ? 'LLM' : 'RULE' }));
    if (verdict.disagreement) {
      summary.disagreements.push(tc.key);
      annotate(tc, `Capability disagreement — ${verdict.disagreement.join('; ')}.`, 'MINOR', 'Check the wording: the union of both readings decided the lane, so an over-read capability may have routed the test case manual.');
    }
    if (humanDecided(tc)) {
      tc.automationLane = tc.reviewStatus === REVIEW_STATUS.MANUAL ? AUTOMATION_LANE.MANUAL : verdict.lane === AUTOMATION_LANE.MANUAL ? AUTOMATION_LANE.UI : verdict.lane;
      continue;
    }
    if (verdict.lane === AUTOMATION_LANE.MANUAL) {
      routeManual(tc, verdict.reason as string, verdict.unsupported.map((c) => `${NEEDS_LABEL_PREFIX} ${c}`), store);
      annotate(tc, verdict.reason as string, 'INFO', 'Verified manually. Reword the test case to what the page shows to automate it, or approve it as manual.');
      summary.manual.push(tc.key);
    } else if (options.allowInvalidSignIns === false && bindsInvalidCredential(tc)) {
      const reason = `Signs in with a wrong credential, but ${INVALID_SIGN_IN_REASON}`;
      routeManual(tc, reason, [], store);
      annotate(tc, reason, 'INFO', 'Verified manually. Set auth.allowInvalidSignIns to true in the AUT profile to automate negative sign-ins.');
      summary.manual.push(tc.key);
    } else {
      tc.automationLane = verdict.lane;
      if (verdict.lane === AUTOMATION_LANE.API) {
        summary.api.push(tc.key);
        annotate(tc, 'Routed to the API lane: the test case calls the API directly.', 'INFO', 'Nothing to do; the API script generator takes it.');
      }
    }
  }
  return summary;
}

/** The keys of the supported capabilities, for ReadinessContext.supportedCapabilities. */
export const SUPPORTED_CAPABILITY_KEYS: readonly Capability[] = Object.freeze([...SUPPORTED_CAPABILITIES.keys()]);
