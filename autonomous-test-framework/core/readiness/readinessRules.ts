'use strict';

/**
 * @fileoverview Deterministic automation-readiness rules. Agent 03 applies them while reviewing test cases (REVIEW) and
 * Agent 05 before generating automation (GENERATION), so a gap is found — and asked about — upstream, once.
 * Application-agnostic: the rules inspect wording and structure only.
 */

import {
  A11Y_ATTRIBUTE, ABSENCE_OUTCOME, COLOUR_PROPERTY, COLOUR_STATEMENT, CREDENTIAL_LITERAL, ELEMENT_STATE, EXACT_COLOUR, HTTP_METHODS, INPUT_VERBS, K6_SCENARIOS, NON_TEXT_ELEMENT_NOUNS, NUMBER_WITH_UNIT, PLACEHOLDER_TOKEN,
  LAYOUT_OUTCOME, LOCAL_STORAGE, QUOTED_TEXT, READINESS_RULE as RULE, REVIEWER_CLARIFICATION_MARKER, REVIEWER_REWRITE_MARKER, SUBJECT_QUALIFIER, SUBJECT_VERB, TEXT_NOUNS, TIMING_CLAUSE, UI_TARGET_NOUNS,
  UNSUPPORTED_OBSERVATION, URL_PATH, VAGUE_OUTCOME,
} from './readinessConstants';
import {
  MissingItem, READINESS_PHASE, ReadinessContext, ReadinessInput, ReadinessMode, ReadinessStep,
} from './readinessTypes';
import { SUPPORTED_BROWSER_ENGINES } from './browserTargets';
import { CAPABILITY } from '../capabilities/capabilities';
import { classifyCapabilityDemands } from '../capabilities/capabilityRules';

/** The assistive-technology subjects of UNSUPPORTED_OBSERVATION; assertable when the line names a DOM attribute. */
const ASSISTIVE_SUBJECT = /screen ?readers?|assistive technolog/i;
/** A storage area; the helpers poll it by key, so a line about it must name the key. */
const STORAGE_AREA = /\b(?:local|session) ?storage\b/i;

function isConcrete(text: string): boolean {
  return [QUOTED_TEXT, URL_PATH, PLACEHOLDER_TOKEN, NUMBER_WITH_UNIT, EXACT_COLOUR].some((pattern) => pattern.test(text));
}

/**
 * Whether the expected result is about an element that has no text of its own: the last word before the first verb
 * names an icon, image, logo, spinner and the like ("an error icon is displayed alongside the error message").
 */
function aboutNonTextElement(line: string): boolean {
  const verb = line.match(SUBJECT_VERB);
  if (!verb || verb.index === undefined) return false;
  // The head noun comes before any qualifying phrase: "an error message with an icon" is about the message
  const subject = line.slice(0, verb.index).split(SUBJECT_QUALIFIER)[0];
  const words = subject.trim().split(/\s+/);
  return NON_TEXT_ELEMENT_NOUNS.test(words[words.length - 1] || '');
}

function isRelativePath(value: string | undefined): boolean {
  return !!value && value.startsWith('/') && !value.startsWith('//');
}

/** A line about assistive technology that names a DOM attribute (alt text, aria-*, role) is assertable after all. */
function assistiveOnly(line: string): boolean {
  if (!A11Y_ATTRIBUTE.test(line)) return false;
  const subjects = line.match(new RegExp(UNSUPPORTED_OBSERVATION.source, 'gi')) || [];
  return subjects.length > 0 && subjects.every((subject) => ASSISTIVE_SUBJECT.test(subject));
}

/**
 * Whether every capability the line demands is one the harness supports — then the line is assertable, with the one
 * reservation that a storage read still has to name its key, since the helpers poll by key.
 */
function demandsSupportedCapability(line: string, supported: readonly string[] | undefined): boolean {
  if (!supported || supported.length === 0) return false;
  const demands = classifyCapabilityDemands({ precondition: '', steps: [{ index: 1, action: '', expected: [line], testData: '', data: [] }] });
  const beyondDom = demands.map((d) => d.capability).filter((c) => c !== CAPABILITY.UI_DOM);
  if (beyondDom.length === 0 || !beyondDom.every((c) => supported.includes(c))) return false;
  return !(STORAGE_AREA.test(line) && !QUOTED_TEXT.test(line));
}

/**
 * Whether an expected result describes something automation cannot observe. Local storage is the one exception: the
 * storage helpers can poll it, but only by key, so a local-storage expectation is assertable exactly when it names
 * the key. Any other unsupported subject in the line still makes the whole expectation unassertable — unless the
 * subject is a capability the caller's harness supports, or an accessibility fact the DOM exposes.
 * @param {string} line - One expected-result line
 * @param {readonly string[]} [supported] - Capabilities the harness supports (ReadinessContext.supportedCapabilities)
 * @returns {boolean}
 */
function unsupportedObservation(line: string, supported?: readonly string[]): boolean {
  if (assistiveOnly(line) || demandsSupportedCapability(line, supported)) return false;
  const withoutLocalStorage = line.replace(new RegExp(LOCAL_STORAGE.source, 'gi'), ' ');
  if (UNSUPPORTED_OBSERVATION.test(withoutLocalStorage)) return true;
  return LOCAL_STORAGE.test(line) && !QUOTED_TEXT.test(line);
}

/**
 * A style or layout expectation that leaves the assertion to be guessed: a colour needs the CSS property it is verified
 * on and its exact value, a layout a property and a value of its own.
 */
function styleItem(step: ReadinessStep, line: string): MissingItem | null {
  const at = { stepIndex: step.index, subject: line };
  const colour = EXACT_COLOUR.test(line) || COLOUR_STATEMENT.test(line);
  if (colour && !(EXACT_COLOUR.test(line) && COLOUR_PROPERTY.test(line))) {
    return {
      kind: 'EXPECTED_RESULT', ruleId: RULE.STYLE_WITHOUT_PROPERTY, ...at, detail: `Step ${step.index}: "${line}" states a colour without the CSS property and the exact value to verify.`,
    };
  }
  if (LAYOUT_OUTCOME.test(line) && !isConcrete(line)) {
    return {
      kind: 'EXPECTED_RESULT', ruleId: RULE.LAYOUT_WITHOUT_MEASURE, ...at, detail: `Step ${step.index}: "${line}" describes a layout without a property and value to verify.`,
    };
  }
  return null;
}

function expectationItem(step: ReadinessStep, line: string, mode: ReadinessMode, supported?: readonly string[]): MissingItem | null {
  const at = { stepIndex: step.index, subject: line };
  if (REVIEWER_CLARIFICATION_MARKER.test(line)) {
    return {
      kind: 'EXPECTED_RESULT', ruleId: RULE.REVIEWER_MARKER, ...at, detail: `Step ${step.index}: the reviewer marked the expected result as requiring clarification.`,
    };
  }
  if (unsupportedObservation(line, supported)) {
    return {
      kind: 'UNASSERTABLE', ruleId: RULE.UNASSERTABLE_OBSERVATION, ...at, detail: `Step ${step.index}: "${line}" cannot be observed through the user interface.`,
    };
  }
  if (VAGUE_OUTCOME.test(line) && !isConcrete(line)) {
    return {
      kind: 'EXPECTED_RESULT', ruleId: RULE.VAGUE_EXPECTED_RESULT, ...at, detail: `Step ${step.index}: "${line}" does not state an observable result.`,
    };
  }
  // Absence ("no longer displayed") and element states ("masked", "disabled") are asserted without quoting any text
  if (TEXT_NOUNS.test(line) && !isConcrete(line) && !ABSENCE_OUTCOME.test(line) && !ELEMENT_STATE.test(line) && !aboutNonTextElement(line)) {
    return {
      kind: 'EXPECTED_RESULT', ruleId: RULE.UNQUOTED_TEXT, ...at, detail: `Step ${step.index}: "${line}" does not quote the exact text to verify.`,
    };
  }
  if (mode === 'UI' && TIMING_CLAUSE.test(line) && !UI_TARGET_NOUNS.test(line) && !QUOTED_TEXT.test(line) && !URL_PATH.test(line)) {
    return {
      kind: 'EXPECTED_RESULT', ruleId: RULE.TIMING_WITHOUT_TARGET, ...at, detail: `Step ${step.index}: "${line}" sets a time limit without naming what must appear.`,
    };
  }
  return mode === 'UI' ? styleItem(step, line) : null;
}

function stepItems(step: ReadinessStep, ctx: ReadinessContext, generation: boolean, anyExpected: boolean): MissingItem[] {
  const { mode } = ctx;
  const items: MissingItem[] = [];
  const onAction = { stepIndex: step.index, subject: step.action };
  if (REVIEWER_REWRITE_MARKER.test(step.action)) {
    items.push({
      kind: 'EXPECTED_RESULT', ruleId: RULE.REWRITE_MARKER, ...onAction, detail: `Step ${step.index}: the action was rewritten by the reviewer and needs human confirmation.`,
    });
  }
  if (!generation && anyExpected && step.expected.length === 0) {
    items.push({
      kind: 'EXPECTED_RESULT', ruleId: RULE.STEP_WITHOUT_EXPECTED_RESULT, ...onAction, detail: `Step ${step.index}: "${step.action}" has no expected result.`,
    });
  }
  step.expected.forEach((line) => {
    const item = expectationItem(step, line, mode, ctx.supportedCapabilities);
    if (item) items.push(item);
  });
  const hasData = step.testData.trim() !== '' || PLACEHOLDER_TOKEN.test(step.action) || QUOTED_TEXT.test(step.action);
  if (INPUT_VERBS.test(step.action) && !hasData) {
    items.push({
      kind: 'DATA', ruleId: RULE.INPUT_WITHOUT_DATA, ...onAction, detail: `Step ${step.index}: "${step.action}" enters a value but the step gives no test data.`,
    });
  }
  const credential = `${step.action}\n${step.testData}`.match(CREDENTIAL_LITERAL);
  if (credential) {
    items.push({
      kind: 'DATA', ruleId: RULE.CREDENTIAL_LITERAL, ...onAction, detail: `Step ${step.index}: ${credential[1]} is written into the step as a credential the application accepts.`,
    });
  }
  if (generation) {
    step.data.filter((binding) => binding.unresolved).forEach((binding) => items.push({
      kind: 'DATA', ruleId: RULE.UNRESOLVED_BINDING, stepIndex: step.index, detail: `Step ${step.index}: ${binding.token} has no resolved value (run or complete Agent 04).`,
    }));
  }
  return items;
}

function apiItems(input: ReadinessInput, ctx: ReadinessContext, generation: boolean): MissingItem[] {
  const { api } = input;
  const items: MissingItem[] = [];
  if (!api || !isRelativePath(api.endpoint) || !HTTP_METHODS.includes(String(api.method).toUpperCase()) || !Number.isInteger(api.expectedStatusCode)) {
    items.push({ kind: 'ENDPOINT', ruleId: RULE.API_DETAILS, detail: 'apiDetails must define a relative endpoint, an HTTP method and an expected status code.' });
  }
  if (generation && api?.requestBodyUnresolved) {
    items.push({ kind: 'DATA', ruleId: RULE.UNRESOLVED_REQUEST_BODY, detail: 'The request body contains unresolved placeholders.' });
  }
  if (generation && ctx.authStrategy === 'apiToken' && !ctx.apiAuthHeaderEnv) {
    items.push({ kind: 'AUTH', ruleId: RULE.API_AUTH, detail: 'The AUT profile uses apiToken auth but api.authHeaderEnv is not configured.' });
  }
  return items;
}

function k6Items(input: ReadinessInput, ctx: ReadinessContext): MissingItem[] {
  const perf = input.performance;
  const items: MissingItem[] = [];
  if (!perf || !K6_SCENARIOS.includes(perf.scenario) || !isRelativePath(perf.targetEndpoint)) {
    items.push({ kind: 'ENDPOINT', ruleId: RULE.K6_DETAILS, detail: 'performanceRef must define a scenario (load|stress|spike|soak) and a relative target endpoint.' });
  }
  if (perf && !perf.slaText && !ctx.thresholdEnv) {
    items.push({ kind: 'SLA', ruleId: RULE.K6_SLA, detail: 'No latency SLA in the test case and no performance.thresholdEnv in the AUT profile.' });
  }
  return items;
}

/** A browser-specific test case must run in exactly the browser it names — never silently in another one. */
function browserItems(input: ReadinessInput, ctx: ReadinessContext): MissingItem[] {
  return (input.targetBrowsers || []).flatMap((target): MissingItem[] => {
    if (!target.engine) {
      return [{
        kind: 'BROWSER', ruleId: RULE.BROWSER_UNSUPPORTED, subject: target.label,
        detail: `The test case targets ${target.label}, which Playwright cannot run from the AUT profile (supported: ${SUPPORTED_BROWSER_ENGINES.join(', ')}).`,
      }];
    }
    if (!ctx.browsers || ctx.browsers.includes(target.engine)) return [];
    return [{
      kind: 'BROWSER', ruleId: RULE.BROWSER_NOT_CONFIGURED, subject: target.label,
      detail: `The test case targets ${target.label}, but the AUT profile only runs ${ctx.browsers.join(', ')}.`,
    }];
  });
}

/**
 * Lists everything that prevents automating a test case without guessing. Review-only rules (precondition) and
 * generation-only rules (environment, resolved data, auth) run only in their phase.
 * @param {ReadinessInput} input
 * @param {ReadinessContext} ctx
 * @returns {MissingItem[]}
 */
export function assessReadiness(input: ReadinessInput, ctx: ReadinessContext): MissingItem[] {
  const generation = (ctx.phase ?? READINESS_PHASE.GENERATION) === READINESS_PHASE.GENERATION;
  const items: MissingItem[] = [];
  const anyExpected = input.steps.some((step) => step.expected.length > 0);
  if (!anyExpected) {
    items.push({ kind: 'EXPECTED_RESULT', ruleId: RULE.NO_EXPECTED_RESULTS, detail: 'The test case has no steps with expected results.' });
  }
  input.steps.forEach((step) => items.push(...stepItems(step, ctx, generation, anyExpected)));
  if (!generation && (!input.precondition?.trim() || /\bundefined\b/.test(input.precondition))) {
    items.push({ kind: 'PRECONDITION', ruleId: RULE.PRECONDITION_MISSING, detail: 'The precondition is missing.' });
  }
  if (generation && !ctx.baseURL) {
    items.push({ kind: 'AUT_UNREACHABLE', ruleId: RULE.AUT_BASE_URL, detail: `Environment variable ${ctx.baseUrlEnv} is not set.` });
  }
  items.push(...browserItems(input, ctx));
  if (ctx.mode === 'API') items.push(...apiItems(input, ctx, generation));
  if (ctx.mode === 'K6') items.push(...k6Items(input, ctx));
  return items;
}
