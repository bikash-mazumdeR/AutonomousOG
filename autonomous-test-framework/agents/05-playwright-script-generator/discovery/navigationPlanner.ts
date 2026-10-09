'use strict';

/**
 * @fileoverview Validation and value resolution for LLM navigation plans used by discovery.
 * A plan may reference only elements verified in the current state and values bound in the test case, and may use
 * an operation beyond the DOM (a key press, a viewport, a second tab) only when the test case carries the capability.
 */

import { AutomationTestCase } from '../contracts/automationTestCase';
import { MissingItem } from '../../../core/readiness/readinessTypes';
import { READINESS_RULE } from '../../../core/readiness/readinessConstants';
import { CAPABILITY, Capability, storedCapabilities } from '../../../core/capabilities/capabilities';
import {
  ARBITRARY_SAMPLE, DISCOVERY_SETTINGS, ELEMENT_OP, GOTO_OPERATION, PAGE_OP, UPLOAD_OPERATION, WHITESPACE_SAMPLE,
} from '../constants';
import { AuthPhase, PageState, overlayLabel } from './pageMap';
import { BoundAddress } from './boundAddresses';
import { KnownSecret, secretsIn } from '../../../core/aut/knownSecrets';

/** Operations on the page itself; they take no element. */
export const PAGE_OPERATIONS: readonly string[] = Object.freeze(Object.values(PAGE_OP));
/**
 * Operations on an element. `hover` and `dblclick` reveal what a pointer does — a menu that opens on hover, a row
 * that opens on double click. `clear` empties a field, `focus` gives it focus without typing. The upload operation
 * gives a file input the file a step says the user uploads.
 */
export const ELEMENT_OPERATIONS: readonly string[] = Object.freeze(Object.values(ELEMENT_OP));
/** Operations that cannot be performed without a value. */
const VALUE_OPERATIONS: readonly string[] = Object.freeze([ELEMENT_OP.FILL, ELEMENT_OP.SELECT_OPTION, ELEMENT_OP.PRESS, UPLOAD_OPERATION, PAGE_OP.PRESS_KEY, PAGE_OP.SET_VIEWPORT]);
/** Operations whose value is a key name. */
const KEY_OPERATIONS: readonly string[] = Object.freeze([ELEMENT_OP.PRESS, PAGE_OP.PRESS_KEY]);
/** `inputType` of the only element the upload operation applies to. */
const FILE_INPUT_TYPE = 'file';
export const PLAN_OPERATIONS: readonly string[] = Object.freeze([...ELEMENT_OPERATIONS, ...PAGE_OPERATIONS, GOTO_OPERATION]);
const STOP_REASONS = ['COMPLETE', 'NEEDS_NEW_STATE', 'NOT_ACHIEVABLE'];

/** Key names a plan may press (Playwright key names). */
export const KEY_NAMES: readonly string[] = Object.freeze([
  'Tab', 'Shift+Tab', 'Enter', 'Escape', 'Space', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown',
]);

/** How a step describes each key, so "presses Esc" licenses the Escape key without the word appearing verbatim. */
export const KEY_WORDS: Readonly<Record<string, RegExp>> = Object.freeze({
  Tab: /\btab\b(?!\s*(?:panel|list|bar))/i,
  'Shift+Tab': /\bshift\s*\+?\s*tab\b/i,
  // A press verb before the key: "enters a value" is typing, "presses Enter" (even when the expected result follows) is the key
  Enter: /\b(?:press(?:es|ed|ing)?|hits?|taps?|strikes?)\s+(?:the\s+)?enter(?:\s+key)?\b|\benter\s+key\b|\breturn\s+key\b/i,
  Escape: /\besc(?:ape)?\b/i,
  Space: /\bspace\s*(?:bar|key)\b|\bpresses\s+space\b/i,
  Backspace: /\bbackspace\b/i,
  Delete: /\bdelete\s+key\b|\bpresses\s+delete\b/i,
  ArrowUp: /\b(?:arrow\s*)?up\s*(?:arrow|key)\b/i,
  ArrowDown: /\b(?:arrow\s*)?down\s*(?:arrow|key)\b/i,
  ArrowLeft: /\b(?:arrow\s*)?left\s*(?:arrow|key)\b/i,
  ArrowRight: /\b(?:arrow\s*)?right\s*(?:arrow|key)\b/i,
  Home: /\bhome\s+key\b/i,
  End: /\bend\s+key\b/i,
  PageUp: /\bpage\s*up\b/i,
  PageDown: /\bpage\s*down\b/i,
});

/** Keys a field accepts without the keyboard-navigation capability: they submit or dismiss, they do not traverse. */
const FIELD_KEYS: ReadonlySet<string> = new Set(['Enter', 'Escape']);

/** A step that says the field holds whitespace or spaces only. */
const WHITESPACE_STEP = /\bwhite\s?space\b|\bspaces?[- ]only\b|\bonly\s+spaces?\b|\bblank\s+(?:value|input|string|spaces?)\b|\b(?:a|the|with|enters?|types?)\s+(?:single\s+|few\s+|some\s+|multiple\s+)?spaces?\b/i;

/**
 * A step that enters an unspecified value: "a value", "any value", "some text", or a throwaway credential it does not
 * bind ("an invalid password", "a wrong email"). A value it calls valid is never one (see CREDENTIAL_STEP).
 */
const ARBITRARY_STEP = /\b(?:a|any|some|an arbitrary|arbitrary|random)\s+(?:valid\s+)?(?:value|text|string|characters?|input|data)\b|\b(?:an?|some)\s+(?:invalid|wrong|incorrect|unregistered|unknown|bad|malformed|random|arbitrary)\s+(?:[a-z-]+\s+){0,2}?(?:e-?mail(?: address)?|password|passcode|username|user name|login id|value|text)\b/i;

/** A value a step presents as a working credential: never replaced by a sample. */
const CREDENTIAL_STEP = /\b(?:valid|registered|working|correct|existing|real|actual)\s+(?:[a-z-]+\s+){0,2}?(?:e-?mail(?: address)?|password|passcode|username|user name|credentials?|token|api key)\b/i;

/** Viewport wording: a width in pixels, possibly "below"/"under"/"narrower than" it, and an optional height. */
const VIEWPORT_WIDTH = /(\d{3,4})\s*(?:px|pixels?)?(?:\s*(?:x|×|by)\s*(\d{3,4}))?/i;
const VIEWPORT_BELOW = /\b(?:below|under|narrower than|less than|smaller than|beneath)\s+(\d{3,4})/i;
const VIEWPORT_LITERAL = /^(\d+)x(\d+)$/;

/**
 * A step whose action is a navigation: the user navigates / goes to an address, or opens, visits, enters or types a
 * URL or address. Such a step is performed by a `goto` (or a page operation) — being at the address already does not
 * perform it, and the state after the step is only known once the request has been made.
 */
const NAVIGATION_STEP = /\bnavigat(?:e|es|ed|ing)\b|\b(?:go|goes|going|went)\s+to\b|\b(?:open|opens|visit|visits|enter|enters|type|types)\b[^.]*\b(?:url|address|link)\b/i;

/** Operations that perform a navigation step. */
const NAVIGATION_OPERATIONS: readonly string[] = Object.freeze([GOTO_OPERATION, PAGE_OP.RELOAD, PAGE_OP.GO_BACK, PAGE_OP.GO_FORWARD]);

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

/** What the planner request carries beyond the test case and the states. */
export interface PlannerContext {
  /** Capabilities the test case carries; defaults to the stored ones (UI_DOM alone when nothing is recorded). */
  capabilities?: Capability[];
  /** The AUT profile's description of how sessions work (auth.loginStateDescription). */
  authNotes?: string;
  /** Verified sign-out and failed sign-in the harness can perform itself (page-map auth records). */
  harnessMethods?: string[];
}

/** Text of one step; a literal value must come from the step it is attributed to, never from another step. */
function stepText(step: AutomationTestCase['steps'][number] | undefined): string {
  return step ? [step.action, step.testData, ...step.expected].join('\n') : '';
}

/** Locator strategies whose argument is the text the element shows. */
const TEXT_STRATEGIES: readonly string[] = Object.freeze(['text', 'textContains']);

/**
 * Capabilities of a test case as the planner gates operations by them.
 * @param {AutomationTestCase} tc
 * @returns {Capability[]}
 */
export function capabilitiesOf(tc: AutomationTestCase): Capability[] {
  return storedCapabilities(tc as { capabilities?: unknown });
}

/** Each address token with the known state at its address, `null` when discovery has no state there. */
function statesOfAddresses(addresses: BoundAddress[], knownStates: PageState[]): Array<{ binding: string; urlPath: string; state: string | null }> {
  return addresses.map((address) => ({
    binding: address.token,
    urlPath: address.urlPath,
    state: knownStates.find((state) => !state.overlay && state.urlPath === address.urlPath)?.name ?? null,
  }));
}

/** A state as the planner sees it: name, address, overlay, auth phase and variant. */
function describeState(state: PageState): Record<string, unknown> {
  return {
    name: state.name,
    urlPath: state.urlPath,
    overlay: overlayLabel(state.overlay),
    ...(state.authPhase ? { authPhase: state.authPhase as AuthPhase } : {}),
    ...(state.variant?.alert ? { alertShowing: true } : {}),
  };
}

/**
 * Builds the planner user message.
 * @param {AutomationTestCase} tc
 * @param {PageState[]} knownStates
 * @param {PageState} currentState
 * @param {number} fromStep
 * @param {PlannedAction[]} [executedActions] - Actions already performed in this browser session, in order
 * @param {BoundAddress[]} [addresses] - Tokens of this test case whose value is an address of the application
 * @param {PlannerContext} [context] - Capabilities, auth notes and harness methods
 * @returns {string}
 */
export function buildPlannerRequest(
  tc: AutomationTestCase,
  knownStates: PageState[],
  currentState: PageState,
  fromStep: number,
  executedActions: PlannedAction[] = [],
  addresses: BoundAddress[] = [],
  context: PlannerContext = {},
): string {
  // The planner never sees a bound value, so it is told which known state each address token leads to
  const addressStates = statesOfAddresses(addresses, knownStates);
  return JSON.stringify({
    ...(addressStates.length > 0 ? { addresses: addressStates } : {}),
    testCase: {
      tcKey: tc.tcKey,
      title: tc.title,
      precondition: tc.precondition,
      capabilities: context.capabilities ?? capabilitiesOf(tc),
      steps: tc.steps.map((step) => ({
        index: step.index, keyword: step.keyword, action: step.action, expected: step.expected, testData: step.testData, data: step.data.map((b) => b.token),
      })),
    },
    ...(context.authNotes ? { authNotes: context.authNotes } : {}),
    ...(context.harnessMethods && context.harnessMethods.length > 0 ? { harnessMethods: context.harnessMethods } : {}),
    fromStep,
    executedActions: executedActions.map((a) => ({
      stepIndex: a.stepIndex, ...(a.element ? { element: a.element } : {}), op: a.op, ...(a.state ? { state: a.state } : {}), ...(a.value?.literal !== undefined ? { literal: a.value.literal } : {}),
    })),
    currentState: {
      ...describeState(currentState),
      // An element located by its text has no role or accessible name; the text is what tells the planner what it is
      elements: currentState.elements.map((e) => ({
        name: e.name, role: e.role, accessibleName: e.accessibleName, inputType: e.inputType, text: TEXT_STRATEGIES.includes(e.strategy) ? e.args[0] : undefined,
      })),
    },
    knownStates: knownStates.map(describeState),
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

/** The capability an operation needs beyond the DOM, or null. A field accepts Enter and Escape as plain input. */
function requiredCapability(action: any, element: PageState['elements'][number] | undefined): Capability | null {
  const op = String(action?.op);
  const key = String(action?.value?.literal ?? '');
  if (op === ELEMENT_OP.PRESS) return element && FIELD_KEYS.has(key) ? null : CAPABILITY.KEYBOARD_NAV;
  if (op === PAGE_OP.PRESS_KEY) return FIELD_KEYS.has(key) ? null : CAPABILITY.KEYBOARD_NAV;
  if (op === PAGE_OP.SET_VIEWPORT) return CAPABILITY.VIEWPORT;
  if (op === PAGE_OP.OPEN_NEW_TAB || op === PAGE_OP.CLOSE_TAB) return CAPABILITY.MULTI_CONTEXT;
  return null;
}

/** Errors of an operation the test case's capabilities do not grant. */
function capabilityErrors(action: any, label: string, element: PageState['elements'][number] | undefined, capabilities: Capability[]): string[] {
  const needed = requiredCapability(action, element);
  if (!needed || capabilities.includes(needed)) return [];
  return [`${label}.op "${action.op}" needs the ${needed} capability, which this test case does not carry (${capabilities.join(', ')}); `
    + 'use it only for a step the test case tags with that capability, otherwise stop with NOT_ACHIEVABLE'];
}

/** The viewport the step asks for, from its numbers: "<width>x<height>", or null when the step names no width. */
export function viewportFromStep(text: string): string | null {
  const below = VIEWPORT_BELOW.exec(text);
  if (below) return `${Number(below[1]) - 1}x${DISCOVERY_SETTINGS.DEFAULT_VIEWPORT_HEIGHT}`;
  const width = VIEWPORT_WIDTH.exec(text);
  if (!width) return null;
  return `${Number(width[1])}x${width[2] ? Number(width[2]) : DISCOVERY_SETTINGS.DEFAULT_VIEWPORT_HEIGHT}`;
}

/** Errors of a literal value: what a step licenses, and how (key name, whitespace, sample, viewport, verbatim text). */
function literalErrors(action: any, label: string, step: AutomationTestCase['steps'][number] | undefined): string[] {
  const literal = String(action.value.literal);
  const op = String(action?.op);
  const text = stepText(step);
  if (KEY_OPERATIONS.includes(op)) {
    if (!KEY_NAMES.includes(literal)) return [`${label}.value.literal "${literal}" is not a key name (one of ${KEY_NAMES.join(', ')})`];
    if (!KEY_WORDS[literal]?.test(text)) return [`${label}.value.literal "${literal}": step ${step?.index} does not describe pressing that key`];
    return [];
  }
  if (op === PAGE_OP.SET_VIEWPORT) {
    const expected = viewportFromStep(text);
    if (!VIEWPORT_LITERAL.test(literal)) return [`${label}.value.literal must be "<width>x<height>" for "${PAGE_OP.SET_VIEWPORT}"`];
    if (!expected) return [`${label}: step ${step?.index} names no viewport width, so no viewport can be set for it`];
    if (literal !== expected) return [`${label}.value.literal "${literal}" is not the viewport step ${step?.index} describes ("${expected}")`];
    return [];
  }
  if (literal.trim() === '') {
    if (literal.length > 0 && WHITESPACE_STEP.test(text)) return [];
    if (literal.length > 0) return [`${label}.value.literal is whitespace, but step ${step?.index} does not say the field holds whitespace or spaces`];
    return [`${label}.value.literal must not be empty — use "${ELEMENT_OP.CLEAR}" to empty a field; "fill" replaces the existing content, so "clear X and enter Y" is one fill with Y`];
  }
  if (literal === ARBITRARY_SAMPLE) {
    // A step may bind one value and still describe another it leaves unspecified ("{{validEmail}} and an invalid password")
    const bound = (step?.data || []).length > 0;
    const describesUnbound = ARBITRARY_STEP.test(text);
    if (bound && !describesUnbound) return [`${label}.value.literal "${ARBITRARY_SAMPLE}" is for a value the step leaves unspecified; step ${step?.index} binds ${step?.data.map((b) => b.token).join(', ')} and describes no other value`];
    if (!describesUnbound && CREDENTIAL_STEP.test(text)) return [`${label}.value.literal "${ARBITRARY_SAMPLE}" cannot stand in for a credential the step calls valid or registered; stop with NOT_ACHIEVABLE naming the step and the field`];
    if (!describesUnbound) return [`${label}.value.literal "${ARBITRARY_SAMPLE}" is only for a step that says the user enters a value, any value, some text or an invalid credential`];
    return [];
  }
  if (step && !text.includes(literal)) return [`${label}.value.literal "${literal}" does not appear in step ${step.index}; attribute each action to the step that describes it`];
  return [];
}

function validateAction(action: any, index: number, currentState: PageState, tc: AutomationTestCase, knownStates: PageState[], secrets: KnownSecret[], capabilities: Capability[]): string[] {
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
  else errors.push(...capabilityErrors(action, label, element, capabilities));
  const value = action?.value;
  if (value?.binding !== undefined && !(step?.data || []).some((b) => b.token === value.binding)) {
    errors.push(`${label}.value.binding "${value.binding}" is not bound in step ${action?.stepIndex}`);
  }
  const secretError = value?.literal !== undefined ? secretLiteralError(String(value.literal), label, secrets) : null;
  if (secretError) errors.push(secretError);
  else if (value?.literal !== undefined) errors.push(...literalErrors(action, label, step));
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

/** A whitespace literal is recorded in its canonical form, so identical steps produce identical actions. */
function canonicalAction(raw: any): PlannedAction {
  const action = { ...raw, stepIndex: Number(raw.stepIndex) };
  const literal = action.value?.literal;
  if (typeof literal === 'string' && literal.length > 0 && literal.trim() === '' && !KEY_OPERATIONS.includes(action.op)) {
    action.value = { ...action.value, literal: WHITESPACE_SAMPLE };
  }
  return action;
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
 * @param {Capability[]} [capabilities] - What the test case may use beyond the DOM; defaults to its stored capabilities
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
  capabilities: Capability[] = capabilitiesOf(tc),
): { plan?: NavigationPlan; errors: string[] } {
  const errors: string[] = [];
  if (!raw || !Array.isArray(raw.actions)) errors.push('actions must be an array');
  if (!STOP_REASONS.includes(raw?.stopReason)) errors.push(`stopReason must be one of ${STOP_REASONS.join(', ')}`);
  if (raw?.stopReason === 'NEEDS_NEW_STATE' && !Number.isInteger(raw?.nextStep)) errors.push('nextStep is required when stopReason is NEEDS_NEW_STATE');
  (raw?.actions || []).forEach((action: any, idx: number) => errors.push(...validateAction(action, idx, currentState, tc, knownStates, secrets, capabilities)));
  if (STOP_REASONS.includes(raw?.stopReason)) errors.push(...navigationStepErrors(raw, tc, fromStep, statesOfAddresses(addresses, knownStates)));
  if (errors.length > 0) return { errors };
  return {
    errors,
    plan: {
      actions: raw.actions.map(canonicalAction), stopReason: raw.stopReason, nextStep: raw.nextStep, detail: raw.detail,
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
  return {
    missing: {
      kind: 'DATA',
      ruleId: READINESS_RULE.DATA_VALUE_MISSING,
      stepIndex: action.stepIndex,
      detail,
      fixHint: { kind: binding?.envVar ? 'ENV' : 'DATA', binding: action.value.binding, generatable: !binding?.envVar, source: 'agent04' },
    },
  };
}
