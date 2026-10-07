'use strict';

/**
 * @fileoverview Validation and value resolution for LLM navigation plans used by discovery.
 * A plan may reference only elements verified in the current state and values bound in the test case.
 */

import { AutomationTestCase } from '../contracts/automationTestCase';
import { MissingItem } from '../../../core/readiness/readinessTypes';
import { GOTO_OPERATION, UPLOAD_OPERATION } from '../constants';
import { PageState, overlayLabel } from './pageMap';
import { BoundAddress } from './boundAddresses';
import { KnownSecret, secretsIn } from '../../../core/aut/knownSecrets';

/** Operations on the page itself; they take no element. */
export const PAGE_OPERATIONS: readonly string[] = Object.freeze(['reload', 'goBack', 'goForward']);
/**
 * Operations on an element. `hover` and `dblclick` reveal what a pointer does — a menu that opens on hover, a row
 * that opens on double click. The upload operation gives a file input the file a step says the user uploads.
 */
export const ELEMENT_OPERATIONS: readonly string[] = Object.freeze(['fill', 'click', 'dblclick', 'hover', 'check', 'uncheck', 'selectOption', 'press', UPLOAD_OPERATION]);
/** Operations that cannot be performed without a value. */
const VALUE_OPERATIONS: readonly string[] = Object.freeze(['fill', 'selectOption', 'press', UPLOAD_OPERATION]);
/** `inputType` of the only element the upload operation applies to. */
const FILE_INPUT_TYPE = 'file';
export const PLAN_OPERATIONS: readonly string[] = Object.freeze([...ELEMENT_OPERATIONS, ...PAGE_OPERATIONS, GOTO_OPERATION]);
const STOP_REASONS = ['COMPLETE', 'NEEDS_NEW_STATE', 'NOT_ACHIEVABLE'];

/**
 * A step whose action is a navigation: the user navigates / goes to an address, or opens, visits, enters or types a
 * URL or address. Such a step is performed by a `goto` (or a page operation) — being at the address already does not
 * perform it, and the state after the step is only known once the request has been made.
 */
const NAVIGATION_STEP = /\bnavigat(?:e|es|ed|ing)\b|\b(?:go|goes|going|went)\s+to\b|\b(?:open|opens|visit|visits|enter|enters|type|types)\b[^.]*\b(?:url|address|link)\b/i;

/** Operations that perform a navigation step. */
const NAVIGATION_OPERATIONS: readonly string[] = Object.freeze([GOTO_OPERATION, ...PAGE_OPERATIONS]);

/** One planned discovery action. */
export interface PlannedAction {
  stepIndex: number;
  element: string;
  op: string;
  value?: { binding?: string; literal?: string };
  /** `goto` only: the known state whose address is requested. */
  state?: string;
}

/** Planner output. */
export interface NavigationPlan {
  actions: PlannedAction[];
  stopReason: 'COMPLETE' | 'NEEDS_NEW_STATE' | 'NOT_ACHIEVABLE';
  nextStep?: number;
  detail?: string;
}

/** Text of one step; a literal value must come from the step it is attributed to, never from another step. */
function stepText(step: AutomationTestCase['steps'][number] | undefined): string {
  return step ? [step.action, step.testData, ...step.expected].join('\n') : '';
}

/** Locator strategies whose argument is the text the element shows. */
const TEXT_STRATEGIES: readonly string[] = Object.freeze(['text', 'textContains']);

/** Each address token with the known state at its address, `null` when discovery has no state there. */
function statesOfAddresses(addresses: BoundAddress[], knownStates: PageState[]): Array<{ binding: string; urlPath: string; state: string | null }> {
  return addresses.map((address) => ({
    binding: address.token,
    urlPath: address.urlPath,
    state: knownStates.find((state) => !state.overlay && state.urlPath === address.urlPath)?.name ?? null,
  }));
}

/**
 * Builds the planner user message.
 * @param {AutomationTestCase} tc
 * @param {PageState[]} knownStates
 * @param {PageState} currentState
 * @param {number} fromStep
 * @param {PlannedAction[]} [executedActions] - Actions already performed in this browser session, in order
 * @param {BoundAddress[]} [addresses] - Tokens of this test case whose value is an address of the application
 * @returns {string}
 */
export function buildPlannerRequest(
  tc: AutomationTestCase,
  knownStates: PageState[],
  currentState: PageState,
  fromStep: number,
  executedActions: PlannedAction[] = [],
  addresses: BoundAddress[] = [],
): string {
  // The planner never sees a bound value, so it is told which known state each address token leads to
  const addressStates = statesOfAddresses(addresses, knownStates);
  return JSON.stringify({
    ...(addressStates.length > 0 ? { addresses: addressStates } : {}),
    testCase: {
      tcKey: tc.tcKey,
      title: tc.title,
      precondition: tc.precondition,
      steps: tc.steps.map((step) => ({
        index: step.index, keyword: step.keyword, action: step.action, expected: step.expected, testData: step.testData, data: step.data.map((b) => b.token),
      })),
    },
    fromStep,
    executedActions: executedActions.map((a) => ({ stepIndex: a.stepIndex, element: a.element, op: a.op })),
    currentState: {
      name: currentState.name,
      urlPath: currentState.urlPath,
      overlay: overlayLabel(currentState.overlay),
      // An element located by its text has no role or accessible name; the text is what tells the planner what it is
      elements: currentState.elements.map((e) => ({
        name: e.name, role: e.role, accessibleName: e.accessibleName, inputType: e.inputType, text: TEXT_STRATEGIES.includes(e.strategy) ? e.args[0] : undefined,
      })),
    },
    knownStates: knownStates.map((state) => ({ name: state.name, urlPath: state.urlPath, overlay: overlayLabel(state.overlay) })),
  }, null, 2);
}

function validateGoto(action: any, label: string, knownStates: PageState[]): string[] {
  const errors: string[] = [];
  if (action?.element !== undefined) errors.push(`${label}.element must be omitted for "${GOTO_OPERATION}"; give the state whose address is requested in "state"`);
  const target = knownStates.find((state) => state.name === action?.state);
  const addressable = knownStates.filter((state) => !state.overlay).map((state) => state.name);
  if (!target) errors.push(`${label}.state "${action?.state}" is not a known state (one of ${addressable.join(', ') || 'none'})`);
  else if (target.overlay) errors.push(`${label}.state "${action.state}" is a menu or dialog state: it shares its page's address and cannot be requested`);
  return errors;
}

/**
 * A literal that holds a secret value is never typed: discovery would enter it into the real application and record it
 * in the page map, and every flow and spec built from that action would repeat it. The error names the secret by its
 * placeholder only, because it is fed back to the model and traced.
 */
function secretLiteralError(literal: string, label: string, secrets: KnownSecret[]): string | null {
  const placeholders = secretsIn(literal, secrets);
  return placeholders.length === 0 ? null
    : `${label}.value.literal holds the value of ${placeholders.join(', ')}; use { "binding": "${placeholders[0]}" } when the step binds it, `
      + 'otherwise stop with NOT_ACHIEVABLE naming the step and the field';
}

function validateAction(action: any, index: number, currentState: PageState, tc: AutomationTestCase, knownStates: PageState[], secrets: KnownSecret[]): string[] {
  const errors: string[] = [];
  const label = `actions[${index}]`;
  const step = tc.steps.find((s) => s.index === Number(action?.stepIndex));
  if (!step) errors.push(`${label}.stepIndex must reference a test case step`);
  const isPageOp = PAGE_OPERATIONS.includes(action?.op);
  const isGoto = action?.op === GOTO_OPERATION;
  if (isPageOp && action?.element !== undefined) errors.push(`${label}.element must be omitted for page operation "${action.op}"`);
  if (isGoto) errors.push(...validateGoto(action, label, knownStates));
  const element = currentState.elements.find((e) => e.name === action?.element);
  if (!isPageOp && !isGoto && !element) errors.push(`${label}.element "${action?.element}" is not in currentState.elements`);
  const isUpload = action?.op === UPLOAD_OPERATION;
  if (element && isUpload !== (element.inputType === FILE_INPUT_TYPE)) {
    errors.push(isUpload
      ? `${label}.element "${element.name}" is not a file input; "${UPLOAD_OPERATION}" applies only to an element whose inputType is "${FILE_INPUT_TYPE}"`
      : `${label}.element "${element.name}" is a file input, which is usually hidden; give it its file with "${UPLOAD_OPERATION}" and the value the step binds`);
  }
  if (!PLAN_OPERATIONS.includes(action?.op)) errors.push(`${label}.op must be one of ${PLAN_OPERATIONS.join(', ')}`);
  const value = action?.value;
  if (value?.binding !== undefined && !(step?.data || []).some((b) => b.token === value.binding)) {
    errors.push(`${label}.value.binding "${value.binding}" is not bound in step ${action?.stepIndex}`);
  }
  const secretError = value?.literal !== undefined ? secretLiteralError(String(value.literal), label, secrets) : null;
  if (secretError) {
    errors.push(secretError);
  } else if (value?.literal !== undefined && String(value.literal).trim() === '') {
    errors.push(`${label}.value.literal must not be empty — "fill" replaces the existing content, so "clear X and enter Y" is one fill with Y`);
  } else if (value?.literal !== undefined && step && !stepText(step).includes(String(value.literal))) {
    errors.push(`${label}.value.literal "${value.literal}" does not appear in step ${step.index}; attribute each action to the step that describes it`);
  }
  if (VALUE_OPERATIONS.includes(action?.op) && value?.binding === undefined && value?.literal === undefined) {
    errors.push(`${label} (${action?.op}) requires a value`);
  }
  return errors;
}

/**
 * The steps a plan claims to have covered: from `fromStep` up to the last step (COMPLETE) or the step before
 * `nextStep`. A covered navigation step must have been performed by a navigation action.
 */
function navigationStepErrors(raw: any, tc: AutomationTestCase, fromStep: number | undefined, addressStates: Array<{ binding: string; state: string | null }>): string[] {
  if (fromStep === undefined || !Array.isArray(raw?.actions)) return [];
  const last = Math.max(...tc.steps.map((step) => step.index));
  const lastCovered = raw.stopReason === 'COMPLETE' ? last : Number(raw.nextStep) - 1;
  return tc.steps
    .filter((step) => step.index >= fromStep && step.index <= lastCovered && NAVIGATION_STEP.test(step.action))
    .filter((step) => !raw.actions.some((action: any) => Number(action?.stepIndex) === step.index && NAVIGATION_OPERATIONS.includes(action?.op)))
    .map((step) => {
      // When the step names an address whose state is known, the rejection spells the action out: each navigation
      // step needs its own, and a plan that covers two of them with one is otherwise rejected the same way twice.
      const known = addressStates.find((address) => address.state && step.action.includes(address.binding));
      return known
        ? `step ${step.index} says the user navigates to ${known.binding}; perform it with { "stepIndex": ${step.index}, "op": "${GOTO_OPERATION}", `
          + `"state": "${known.state}" } — being there already does not perform the step, and every step that navigates needs its own action.`
        : `step ${step.index} says the user navigates to an address; perform it with "${GOTO_OPERATION}" to the known state at that address `
          + '(or a page operation) — being there already does not perform the step. If no known state has that address, stop with NOT_ACHIEVABLE.';
    });
}

/**
 * Validates a raw plan.
 * @param {any} raw
 * @param {PageState} currentState
 * @param {AutomationTestCase} tc
 * @param {PageState[]} [knownStates] - States a `goto` action may request
 * @param {number} [fromStep] - First step the plan covers; a covered navigation step must be performed by a navigation action
 * @param {KnownSecret[]} [secrets] - Secret values no literal may hold
 * @param {BoundAddress[]} [addresses] - Tokens of this test case whose value is an address of the application
 * @returns {{ plan?: NavigationPlan, errors: string[] }}
 */
export function validateNavigationPlan(
  raw: any,
  currentState: PageState,
  tc: AutomationTestCase,
  knownStates: PageState[] = [],
  fromStep?: number,
  secrets: KnownSecret[] = [],
  addresses: BoundAddress[] = [],
): { plan?: NavigationPlan; errors: string[] } {
  const errors: string[] = [];
  if (!raw || !Array.isArray(raw.actions)) errors.push('actions must be an array');
  if (!STOP_REASONS.includes(raw?.stopReason)) errors.push(`stopReason must be one of ${STOP_REASONS.join(', ')}`);
  if (raw?.stopReason === 'NEEDS_NEW_STATE' && !Number.isInteger(raw?.nextStep)) errors.push('nextStep is required when stopReason is NEEDS_NEW_STATE');
  (raw?.actions || []).forEach((action: any, idx: number) => errors.push(...validateAction(action, idx, currentState, tc, knownStates, secrets)));
  if (STOP_REASONS.includes(raw?.stopReason)) errors.push(...navigationStepErrors(raw, tc, fromStep, statesOfAddresses(addresses, knownStates)));
  if (errors.length > 0) return { errors };
  return {
    errors,
    plan: {
      actions: raw.actions.map((a: any) => ({ ...a, stepIndex: Number(a.stepIndex) })), stopReason: raw.stopReason, nextStep: raw.nextStep, detail: raw.detail,
    },
  };
}

/**
 * Resolves the concrete value for an action.
 * @param {PlannedAction} action
 * @param {AutomationTestCase} tc
 * @param {Record<string, unknown>} fixtureValues
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ value?: string, missing?: MissingItem }}
 */
export function resolveActionValue(
  action: PlannedAction,
  tc: AutomationTestCase,
  fixtureValues: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): { value?: string; missing?: MissingItem } {
  if (action.value?.literal !== undefined) return { value: String(action.value.literal) };
  if (action.value?.binding === undefined) return {};
  const binding = tc.steps.find((s) => s.index === action.stepIndex)?.data.find((b) => b.token === action.value?.binding);
  if (binding?.fixtureKey && fixtureValues[binding.fixtureKey] !== undefined) return { value: String(fixtureValues[binding.fixtureKey]) };
  if (binding?.envVar && env[binding.envVar]) return { value: String(env[binding.envVar]) };
  const detail = binding?.envVar
    ? `Environment variable ${binding.envVar} (for ${binding.token}) is not set, so discovery cannot execute step ${action.stepIndex}.`
    : `No value is bound for ${action.value.binding} in step ${action.stepIndex}.`;
  return { missing: { kind: 'DATA', detail } };
}
