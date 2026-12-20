'use strict';

/**
 * @fileoverview Feature-level discovery orchestration.
 * 1. Captures every AUT-profile entry path.
 * 2. When the profile allows it, executes each approved test case's steps against the real application
 *    (actions planned by the LLM from verified elements only) to reach and capture deeper states.
 * Anything that cannot be reached or bound is reported per test case as NEEDS_CONTEXT — never guessed.
 */

import * as fs from 'fs';
import * as path from 'path';
import {
  DISCOVERY_REPROBE_ENV, DISCOVERY_SETTINGS, ELEMENT_OP, FAIL_SIGN_IN_METHOD, GOTO_OPERATION, METHOD_OPERATION, PAGE_OP, PRECONDITION_STEP_INDEX,
  SAMPLE_FIXTURE_KEY, ARBITRARY_SAMPLE, SIGN_OUT_METHOD, UPLOAD_OPERATION,
} from '../constants';
import { ChatFn } from '../types';
import { TraceRecorder, traceLabel } from '../../../core/llm/stagePromptTrace';
import { AutomationTestCase } from '../contracts/automationTestCase';
import { RequiredPhase, requiredPhaseOf, signedInStarts } from './authBootstrap';
import { MissingItem } from '../../../core/readiness/readinessTypes';
import { READINESS_RULE } from '../../../core/readiness/readinessConstants';
import { ResolvedAutProfile } from '../../../core/aut/AutProfile';
import { parseJsonObject } from '../sub-agents/shared/generation-utils';
import { DiscoverySession } from './domDiscovery';
import {
  FlowAction, PageElement, PageMap, PageState, TestCaseTrace, TraceAction, emptyPageMap, loadPageMap, prunePageMap, savePageMap, uniqueName,
} from './pageMap';
import { extractFlows } from './flowExtractor';
import {
  NavigationPlan, PlannedAction, PAGE_OPERATIONS, buildPlannerRequest, capabilitiesOf, validateNavigationPlan, resolveActionValue,
} from './navigationPlanner';
import { agentSecrets, sanitizePageMap } from '../secrets/secretGuard';
import { interruptedItem, isTransientFailure } from './transientFailure';
import { boundAddresses, namedPaths } from './boundAddresses';
import { boundTexts } from './boundTexts';
import {
  applyAuthModel, captureAndMerge, captureEntry, goToSignInEntry, pause, signIn,
} from './sessionSteps';
import { runAuthProbe } from './authProbe';
import { checkFixtureSemantics } from './fixtureSemantics';
import { requestKey } from './observers';

/** Inputs for discovering one feature. */
export interface DiscoverFeatureParams {
  featureId: string;
  testCases: AutomationTestCase[];
  profile: ResolvedAutProfile;
  pageMapFile: string;
  /**
   * Fixture values by key. Extended in place with the values discovery binds itself (the auth probe's two values,
   * the arbitrary sample), so the caller's fixture file carries them.
   */
  fixtureValues: Record<string, unknown>;
  plannerSystemPrompt: string;
  chat: ChatFn;
  logger: any;
  headless?: boolean;
  /**
   * Sign every test case in with the profile's declared credentials (--authenticate). Without it,
   * each test case is signed in only when its precondition — or its feature — needs a session
   * (see signedInStarts): a test case that exercises the login form itself meets it signed out.
   */
  authenticate?: boolean;
  /** Records each navigation-plan request and its attempts for the prompt trace (optional). */
  trace?: TraceRecorder;
  /**
   * The test cases whose steps are executed, by key, on a run that regenerates only some of them. The others keep
   * the trace the page map already holds for them; they still count for sign-in, bound texts, bound addresses and
   * flows, so the map keeps describing all of `testCases`. Left out, every test case is executed.
   */
  crawlKeys?: string[];
  /** Id of the pipeline run, stamped on every state and element captured (provenance pruning). Generated when absent. */
  runId?: string;
  /** Run the auth probe again whatever the age of its record (--reprobe; also DISCOVERY_REPROBE_ENV). */
  reprobe?: boolean;
}

/** Discovery output. */
export interface DiscoveryResult {
  pageMap: PageMap;
  /** Test cases whose required states/data could not be verified. */
  issues: Map<string, MissingItem[]>;
}

/** Names of the verified methods the harness can perform itself for a precondition. */
function harnessMethods(map: PageMap): string[] {
  return [...(map.auth?.signOut ? [SIGN_OUT_METHOD] : []), ...(map.auth?.probe?.failedSignIn ? [FAIL_SIGN_IN_METHOD] : [])];
}

async function requestPlan(
  params: DiscoverFeatureParams,
  tc: AutomationTestCase,
  map: PageMap,
  current: PageState,
  fromStep: number,
  executed: PlannedAction[],
): Promise<{ plan?: NavigationPlan; error?: string; malformed?: boolean }> {
  const addresses = boundAddresses([tc], params.fixtureValues, params.profile.baseURL);
  const capabilities = capabilitiesOf(tc);
  const request = buildPlannerRequest(tc, map.states, current, fromStep, executed, addresses, {
    capabilities, authNotes: params.profile.auth.loginStateDescription, harnessMethods: harnessMethods(map),
  });
  let errors: string[] = [];
  // No attempt produced a JSON object: the model's output was unusable, which says nothing about the test case
  let malformed = true;
  const group = params.trace?.group(`plan ${tc.tcKey} step ${fromStep}`, 'Navigation plan',
    `${params.featureId}/${tc.tcKey} from step ${fromStep} in state ${current.name}`, { 'Verified elements': current.elements.length })
    ?? `plan ${tc.tcKey} step ${fromStep}`;
  for (let attempt = 0; attempt < DISCOVERY_SETTINGS.PLANNER_ATTEMPTS; attempt += 1) {
    const content = errors.length > 0 ? `${request}\n\nYour previous plan was rejected:\n- ${errors.join('\n- ')}` : request;
    // eslint-disable-next-line no-await-in-loop -- each attempt depends on the previous rejection
    const text = await params.chat([{ role: 'system', content: params.plannerSystemPrompt }, { role: 'user', content }], { json: true, traceLabel: traceLabel(group, attempt + 1) });
    let raw: any;
    try {
      raw = parseJsonObject(text);
    } catch (err: any) {
      errors = [`Response is not a JSON object: ${err.message}`];
      params.trace?.attempt(group, { attempt: attempt + 1, summary: 'plan rejected', errors });
      continue;
    }
    malformed = false;
    const result = validateNavigationPlan(raw, current, tc, map.states, fromStep, agentSecrets(params.profile), addresses, capabilities);
    params.trace?.attempt(group, { attempt: attempt + 1, summary: result.plan ? 'plan accepted' : 'plan rejected', errors: result.plan ? [] : result.errors });
    if (result.plan) return { plan: result.plan };
    errors = result.errors;
  }
  return { error: errors.join('; '), malformed };
}

/**
 * What an upload lacks when the file its value names is not there. The value is a path relative to the directory the
 * tests run from; a file that does not exist is missing test data, not a broken page.
 */
function missingUploadFile(action: PlannedAction, value: string | undefined): MissingItem | undefined {
  if (action.op !== UPLOAD_OPERATION || value === undefined || fs.existsSync(path.resolve(value))) return undefined;
  const source = action.value?.binding ? `${action.value.binding} names` : 'the step names';
  return {
    kind: 'DATA', ruleId: READINESS_RULE.DATA_VALUE_MISSING, stepIndex: action.stepIndex, detail: `Step ${action.stepIndex} uploads a file, but the file ${source} ("${value}") does not exist. A file to upload is bound as a path relative to the directory the tests run from.`,
  };
}

/** What executing a plan established, step by step. */
interface Execution {
  missing?: MissingItem;
  performed: TraceAction[];
  reached: Record<number, string>;
  texts: Record<number, string[]>;
  focus: Record<number, string[]>;
}

/** Records what the capture after a step saw: live texts, and the state reached. */
async function closeStep(session: DiscoverySession, map: PageMap, stepIndex: number, execution: Execution): Promise<void> {
  const state = await captureAndMerge(session, map);
  execution.reached[stepIndex] = state.name;
  const texts = session.takeLiveTexts();
  if (texts.length > 0) execution.texts[stepIndex] = [...new Set([...(execution.texts[stepIndex] || []), ...texts])];
}

/** The trace of a page operation: the key, the viewport and the element focus landed on, as applicable. */
async function performPageAction(session: DiscoverySession, action: PlannedAction, current: PageState, value: string | undefined, execution: Execution): Promise<TraceAction> {
  const result = await session.performPage(action.op, value, current.elements);
  const traced: TraceAction = { stepIndex: action.stepIndex, state: current.name, op: action.op };
  if (action.op === PAGE_OP.PRESS_KEY && value) traced.key = value;
  if (action.op === PAGE_OP.SET_VIEWPORT && value) {
    const [width, height] = value.split('x').map(Number);
    traced.viewport = { width, height };
  }
  if (result.focused) {
    traced.focused = result.focused;
    execution.focus[action.stepIndex] = [...(execution.focus[action.stepIndex] || []), result.focused];
  }
  return traced;
}

/** Adds the label surrogate discovery clicked to the state, so the page object can offer it. */
function addSurrogate(map: PageMap, current: PageState, surrogate: PageElement): void {
  const state = map.states.find((candidate) => candidate.name === current.name);
  if (!state || state.elements.some((element) => element.strategy === surrogate.strategy && element.args[0] === surrogate.args[0])) return;
  const named = { ...surrogate, name: uniqueName(surrogate.name, new Set(state.elements.map((element) => element.name))), ...(map.lastRunId ? { lastSeen: map.lastRunId } : {}) };
  state.elements.push(named);
  current.elements.push(named);
}

/** Performs one element action and records how it was reached. */
async function performElementAction(session: DiscoverySession, action: PlannedAction, current: PageState, tc: AutomationTestCase, params: DiscoverFeatureParams, map: PageMap): Promise<{ traced?: TraceAction; missing?: MissingItem }> {
  const element = current.elements.find((e) => e.name === action.element);
  if (!element) {
    return { missing: { kind: 'LOCATOR', ruleId: READINESS_RULE.LOCATOR_NOT_FOUND, stepIndex: action.stepIndex, detail: `Element ${action.element} is not present in state ${current.name}.` } };
  }
  const resolved = resolveActionValue(action, tc, params.fixtureValues);
  const missing = resolved.missing ?? missingUploadFile(action, resolved.value);
  if (missing) return { missing };
  if (action.op === ELEMENT_OP.FILL && action.value?.literal === ARBITRARY_SAMPLE) params.fixtureValues[SAMPLE_FIXTURE_KEY] = ARBITRARY_SAMPLE;
  const result = await session.perform(element, action.op, resolved.value);
  if (result.surrogate) addSurrogate(map, current, result.surrogate);
  const stored = map.states.find((candidate) => candidate.name === current.name)?.elements.find((candidate) => candidate.name === element.name);
  if (stored && result.via !== 'direct') stored.via = result.via;
  const traced: TraceAction = {
    stepIndex: action.stepIndex, state: current.name, element: element.name, op: action.op, value: action.value,
  };
  if (action.op === ELEMENT_OP.PRESS && action.value?.literal) traced.key = action.value.literal;
  if (result.via !== 'direct') traced.via = result.via;
  return { traced };
}

async function executePlan(
  session: DiscoverySession,
  plan: NavigationPlan,
  current: PageState,
  tc: AutomationTestCase,
  params: DiscoverFeatureParams,
  map: PageMap,
): Promise<Execution> {
  const execution: Execution = {
    performed: [], reached: {}, texts: {}, focus: {},
  };
  // What the application shows once a step's actions are done is what that step's expected results are asserted
  // against — a validation line, a tab's content. A plan that carries on into the next step would change or close it
  // before the capture that follows the plan, so the state is captured at each step boundary inside the plan too.
  for (const action of plan.actions) {
    const previous = execution.performed[execution.performed.length - 1];
    // eslint-disable-next-line no-await-in-loop -- actions must run in order against the live page
    if (previous && previous.stepIndex !== action.stepIndex) await closeStep(session, map, previous.stepIndex, execution);
    if (action.op === GOTO_OPERATION) {
      const target = map.states.find((state) => state.name === action.state);
      if (!target) return { ...execution, missing: { kind: 'STATE', ruleId: READINESS_RULE.STATE_NOT_REACHED, stepIndex: action.stepIndex, detail: `State ${action.state} is not in the page map.` } };
      // eslint-disable-next-line no-await-in-loop -- actions must run in order against the live page
      await session.goto(target.urlPath);
      execution.performed.push({
        stepIndex: action.stepIndex, state: current.name, op: GOTO_OPERATION, target: target.name,
      });
      continue;
    }
    if (PAGE_OPERATIONS.includes(action.op)) {
      // eslint-disable-next-line no-await-in-loop -- actions must run in order against the live page
      execution.performed.push(await performPageAction(session, action, current, action.value?.literal, execution));
      continue;
    }
    // eslint-disable-next-line no-await-in-loop -- actions must run in order against the live page
    const { traced, missing } = await performElementAction(session, action, current, tc, params, map);
    if (missing) return { ...execution, missing };
    if (traced) execution.performed.push(traced);
  }
  return execution;
}

/** Records the actions a plan performed and the state reached after each step it covered. */
function recordPlan(
  trace: TestCaseTrace,
  tc: AutomationTestCase,
  step: { plan: NavigationPlan; fromStep: number; before: string; after: string; execution: Execution },
): void {
  const {
    plan, fromStep, before, after, execution,
  } = step;
  const { performed, reached } = execution;
  if (performed.length > 0) trace.runs.push({ state: before, actions: performed, reachedState: after });
  const lastStep = Math.max(...tc.steps.map((s) => s.index));
  const lastCovered = plan.stopReason === 'COMPLETE' ? lastStep : (plan.nextStep ?? fromStep) - 1;
  const lastActionStep = performed.length > 0 ? performed[performed.length - 1].stepIndex : undefined;
  for (let index = fromStep; index <= lastCovered; index += 1) {
    trace.stateAfterStep[index] = reached[index] ?? (lastActionStep !== undefined && index < lastActionStep ? before : after);
  }
  Object.entries(execution.texts).forEach(([index, texts]) => { trace.verifiedTexts = { ...(trace.verifiedTexts || {}), [Number(index)]: texts }; });
  Object.entries(execution.focus).forEach(([index, names]) => {
    const order = trace.verifiedFocusOrder || {};
    trace.verifiedFocusOrder = { ...order, [Number(index)]: [...(order[Number(index)] || []), ...names] };
  });
}

/**
 * The test case as discovery plans it: its precondition, when it has one, is step PRECONDITION_STEP_INDEX, planned
 * and performed before step 1. The precondition is the situation the test starts from ("the user menu is open",
 * "the user has logged out"); the planner establishes it with verified elements exactly as it performs a step, or
 * plans nothing for it when the current state already satisfies it.
 * @param {AutomationTestCase} tc
 * @returns {AutomationTestCase}
 */
export function withPreconditionStep(tc: AutomationTestCase): AutomationTestCase {
  const precondition = tc.precondition.trim();
  if (!precondition) return tc;
  const step: AutomationTestCase['steps'][number] = {
    index: PRECONDITION_STEP_INDEX, keyword: 'Given', action: `Precondition: ${precondition}`, expected: [], testData: '', data: [],
  };
  return { ...tc, steps: [step, ...tc.steps] };
}

/** "Precondition" for the precondition step, "Step N" otherwise. */
function stepLabel(index: number): string {
  return index === PRECONDITION_STEP_INDEX ? 'Precondition' : `Step ${index}`;
}

/** The missing kind a failure at a step is reported as: the precondition has its own. */
function missingKindAt(index: number): MissingItem['kind'] {
  return index === PRECONDITION_STEP_INDEX ? 'PRECONDITION' : 'STATE';
}

/** The rule a failure at a step is reported under. */
function ruleAt(index: number): string {
  return index === PRECONDITION_STEP_INDEX ? READINESS_RULE.PRECONDITION_NOT_ESTABLISHED : READINESS_RULE.STATE_NOT_REACHED;
}

/** One attempt at a test case: what it lacks, or — when the attempt was interrupted — why it may be repeated. */
interface CrawlAttempt {
  missing: MissingItem | null;
  trace: TestCaseTrace;
  /** Set when the attempt failed for a reason that is not about the test case. */
  interrupted?: string;
}

/** The gap of a test case whose only way through a step was a forced action: a generated test cannot repeat it. */
function forcedActionItem(action: TraceAction, current: PageState): MissingItem {
  const element = current.elements.find((candidate) => candidate.name === action.element);
  const what = element ? `the ${element.name} ${element.role || element.tag}` : `the ${action.element} element`;
  return {
    kind: 'LOCATOR',
    ruleId: READINESS_RULE.LOCATOR_NOT_FOUND,
    stepIndex: action.stepIndex,
    names: action.element ? [action.element] : [],
    detail: `${stepLabel(action.stepIndex)}: ${what} is not reachable the way a user reaches it — it is hidden behind a styled control, the keyboard does `
      + 'not toggle it and no label click reaches it — so discovery acted on it by force, which a generated test must never do. Declare an '
      + 'extraLocator in the AUT profile for the visible surrogate (the styled control the user clicks) so the test can use that instead.',
    fixHint: { kind: 'LOCATOR', generatable: false, source: 'discovery', suggestion: 'declare an extraLocator for the visible surrogate' },
  };
}

/** The gap when step 1 would start in the wrong auth phase or without the alert the precondition needs. */
function phaseMismatchItem(tc: AutomationTestCase, required: RequiredPhase, current: PageState, map: PageMap): MissingItem {
  const actual = current.authPhase ? `was still ${current.authPhase === 'signedIn' ? 'signed in' : 'signed out'}` : 'could not tell whether it was signed in';
  const needsAlert = required.alert && !current.variant?.alert;
  const need = needsAlert ? 'the sign-in failure alert showing' : `the browser ${required.phase === 'signedIn' ? 'signed in' : 'signed out'}`;
  const remedy = required.sessionEnded && !map.auth?.signOut
    ? ' No verified sign-out is recorded for this feature yet: a test case whose steps sign out teaches discovery how, after which this precondition is performed by the harness.'
    : required.alert && !map.auth?.probe?.failedSignIn ? ' The auth probe has not recorded a failed sign-in for this feature (auth.strategy must be "form").' : '';
  return {
    kind: 'PRECONDITION',
    ruleId: READINESS_RULE.PRECONDITION_NOT_ESTABLISHED,
    stepIndex: PRECONDITION_STEP_INDEX,
    subject: tc.precondition,
    detail: `Precondition "${tc.precondition}" needs ${need} when step 1 starts, but discovery ${actual}${needsAlert ? ' and no alert was showing' : ''} `
      + `in the ${current.name} state (${current.urlPath}).${remedy}`,
  };
}

/** Whether the current state satisfies what the precondition requires. */
function phaseSatisfied(required: RequiredPhase, current: PageState): boolean {
  if (required.phase && current.authPhase !== required.phase) return false;
  return !required.alert || Boolean(current.variant?.alert);
}

/** The element a recorded harness action names, in the state the record says it runs in. */
function recordedElement(map: PageMap, action: FlowAction, fallbackState: string): PageState['elements'][number] | undefined {
  return map.states.find((state) => state.name === (action.state || fallbackState))?.elements.find((element) => element.name === action.element);
}

/**
 * Performs a recorded harness method (the verified sign-out or the probe's failed sign-in) as the precondition, and
 * records it as one method action. Null when a recorded element is no longer in the map.
 */
async function performHarnessMethod(
  session: DiscoverySession, map: PageMap, method: typeof SIGN_OUT_METHOD | typeof FAIL_SIGN_IN_METHOD, current: PageState, params: DiscoverFeatureParams,
): Promise<{ trace: TraceAction; reached: PageState } | null> {
  const record = method === SIGN_OUT_METHOD ? map.auth?.signOut : map.auth?.probe?.failedSignIn;
  if (!record) return null;
  if (method === FAIL_SIGN_IN_METHOD && current.name !== record.state) {
    const entry = await goToSignInEntry(session, map, params.profile.discovery.entryPaths);
    if (!entry) return null;
    await captureAndMerge(session, map, entry.entryPath);
  }
  for (const action of record.actions) {
    const element = recordedElement(map, action, record.state);
    if (!element) return null;
    const value = action.param ? params.fixtureValues[action.param] : undefined;
    // eslint-disable-next-line no-await-in-loop -- actions must run in order against the live page
    await session.perform(element, action.op, value === undefined ? undefined : String(value));
  }
  const reached = await captureAndMerge(session, map);
  return { trace: { stepIndex: PRECONDITION_STEP_INDEX, state: current.name, op: METHOD_OPERATION, method }, reached };
}

/** Actions of a plan as a record the harness can replay (element names and the state each ran in; no values). */
function recordedActions(performed: TraceAction[]): FlowAction[] | null {
  const actions: FlowAction[] = [];
  for (const action of performed) {
    if (action.op === GOTO_OPERATION || action.op === METHOD_OPERATION || !action.element || action.value) return null;
    actions.push({ element: action.element, op: action.op, state: action.state });
  }
  return actions;
}

/** Learns the sign-out: the first run of element actions that takes a signed-in state to a signed-out one. */
function learnSignOut(map: PageMap, chain: { state: string; actions: FlowAction[] } | null, before: PageState, after: PageState, performed: TraceAction[]): { state: string; actions: FlowAction[] } | null {
  if (!map.auth || map.auth.signOut) return null;
  const actions = recordedActions(performed);
  if (!actions) return null;
  // A chain starts on a signed-in page state; a round that starts in a menu or dialog continues it, since a sign-out
  // is usually several rounds long (open the menu, choose Logout, confirm)
  const startsFresh = before.authPhase === 'signedIn' && !before.overlay;
  const open = startsFresh ? { state: before.name, actions: [] } : chain ?? (before.authPhase === 'signedIn' ? { state: before.name, actions: [] } : null);
  if (!open) return null;
  open.actions.push(...actions);
  if (after.authPhase === 'signedOut' && open.actions.length > 0) {
    map.auth.signOut = { state: open.state, actions: open.actions, reachedState: after.name };
    return null;
  }
  return after.authPhase === 'signedIn' ? open : null;
}

/** Establishes a precondition the harness knows how to perform; returns the state it led to, or why it could not. */
async function establishByHarness(
  session: DiscoverySession, map: PageMap, required: RequiredPhase, current: PageState, params: DiscoverFeatureParams, trace: TestCaseTrace,
): Promise<{ current: PageState; failed?: string }> {
  const method = required.alert && map.auth?.probe?.failedSignIn ? FAIL_SIGN_IN_METHOD
    : required.sessionEnded && map.auth?.signOut && current.authPhase === 'signedIn' ? SIGN_OUT_METHOD : null;
  if (!method) return { current };
  const result = await performHarnessMethod(session, map, method, current, params);
  if (!result) return { current, failed: `the recorded ${method} can no longer be performed (an element it uses is gone)` };
  trace.runs.push({ state: current.name, actions: [result.trace], reachedState: result.reached.name });
  if (method === SIGN_OUT_METHOD && result.reached.authPhase !== 'signedOut') {
    delete map.auth?.signOut;
    return { current: result.reached, failed: 'the recorded sign-out no longer signs out; it was dropped so the next run learns it again' };
  }
  return { current: result.reached };
}

async function crawlOnce(
  session: DiscoverySession,
  map: PageMap,
  tc: AutomationTestCase,
  params: DiscoverFeatureParams,
  startSignedIn: boolean,
): Promise<CrawlAttempt> {
  const { discovery } = params.profile;
  const trace: TestCaseTrace = { tcKey: tc.tcKey, runs: [], stateAfterStep: {} };
  const fail = (missing: MissingItem, interrupted?: string): CrawlAttempt => ({ missing, trace, interrupted });
  const planned = withPreconditionStep(tc);
  const required = requiredPhaseOf(tc.precondition);
  try {
    await session.reset();
    const entryPath = discovery.entryPaths[0];
    await session.goto(entryPath);
    let current = await captureAndMerge(session, map, entryPath);
    // reset() isolates each test case by clearing the session, which also signs the browser out.
    // A test case that starts behind the login form must therefore sign in again here, or it is
    // planned from the login page and its precondition can never be met.
    // "After logout" is established by the verified sign-out when one is recorded; until a test case has
    // verified one, a fresh session is the closest the harness can get, and the trace says so.
    const noVerifiedSignOut = Boolean(required.sessionEnded) && !map.auth?.signOut;
    if (startSignedIn && !noVerifiedSignOut) {
      const { state, reason, formAbsent } = await signIn(session, map, params.profile, current);
      if (!state) {
        const detail = `Discovery could not sign in to reach the state this test case starts from: ${reason}`;
        // Only a form that never rendered is tried again: nothing was submitted, so no account is put at risk
        return fail({ kind: 'AUTH', detail }, formAbsent ? detail : undefined);
      }
      current = state;
    }
    const established = await establishByHarness(session, map, required, current, params, trace);
    current = established.current;
    if (established.failed) {
      const item = phaseMismatchItem(tc, required, current, map);
      return fail({ ...item, detail: `${item.detail} ${established.failed}.` });
    }
    let fromStep = planned.steps[0].index;
    const executed: PlannedAction[] = [];
    let forced: TraceAction | undefined;
    let signOutChain: { state: string; actions: FlowAction[] } | null = null;
    // The precondition may take several states to establish (a menu, then a dialog, then a logout); those rounds
    // have their own depth budget so they never eat into the one the steps get.
    const rounds = { [PRECONDITION_STEP_INDEX]: 0, steps: 0 };
    // The precondition's phase is judged once, at the moment step 1 is about to run; later steps may change it
    let phaseChecked = false;
    while (rounds.steps <= discovery.maxDepth && rounds[PRECONDITION_STEP_INDEX] <= discovery.maxDepth) {
      const startedAt = fromStep;
      // Before step 1: the precondition's auth phase and alert must hold, whatever the planner established or skipped
      if (!phaseChecked && fromStep !== PRECONDITION_STEP_INDEX) {
        if (!phaseSatisfied(required, current)) return fail(phaseMismatchItem(tc, required, current, map));
        phaseChecked = true;
      }
      // eslint-disable-next-line no-await-in-loop -- each state depends on the previous one
      const { plan: requested, error, malformed } = await requestPlan(params, planned, map, current, fromStep, executed);
      if (!requested) {
        const detail = `No valid navigation plan from verified elements: ${error}`;
        return fail({ kind: missingKindAt(fromStep), ruleId: ruleAt(fromStep), stepIndex: fromStep, detail }, malformed ? detail : undefined);
      }
      // A plan that declares the precondition satisfied (no step-0 action) is judged against the phase before anything runs
      const plan = fromStep === PRECONDITION_STEP_INDEX ? stopAfterPrecondition(requested) : requested;
      if (fromStep === PRECONDITION_STEP_INDEX && !plan.actions.some((action) => action.stepIndex === PRECONDITION_STEP_INDEX)) {
        if (!phaseSatisfied(required, current)) return fail(phaseMismatchItem(tc, required, current, map));
        phaseChecked = true;
      }
      // eslint-disable-next-line no-await-in-loop
      const execution = await executePlan(session, plan, current, planned, params, map);
      if (execution.missing) return fail(execution.missing);
      executed.push(...plan.actions);
      const before = current;
      // eslint-disable-next-line no-await-in-loop
      current = await captureAndMerge(session, map);
      const finalTexts = session.takeLiveTexts();
      const lastStep = execution.performed[execution.performed.length - 1]?.stepIndex;
      if (finalTexts.length > 0 && lastStep !== undefined && !execution.reached[lastStep]) execution.texts[lastStep] = [...new Set([...(execution.texts[lastStep] || []), ...finalTexts])];
      recordPlan(trace, planned, {
        plan, fromStep, before: before.name, after: current.name, execution,
      });
      forced = forced ?? execution.performed.find((action) => action.via === 'force');
      signOutChain = learnSignOut(map, signOutChain, before, current, execution.performed);
      if (plan.stopReason === 'COMPLETE') return forced ? fail(forcedActionItem(forced, before)) : { missing: null, trace };
      const at = plan.nextStep ?? fromStep;
      if (plan.stopReason === 'NOT_ACHIEVABLE') {
        return fail({ kind: missingKindAt(at), ruleId: ruleAt(at), stepIndex: at, detail: `${stepLabel(at)}: ${plan.detail || 'not achievable with verified elements'}` });
      }
      const preconditionSatisfied = fromStep === PRECONDITION_STEP_INDEX && plan.actions.length === 0 && plan.nextStep === PRECONDITION_STEP_INDEX + 1;
      if (!preconditionSatisfied && (plan.actions.length === 0 || (plan.nextStep as number) < fromStep)) {
        return fail({ kind: missingKindAt(fromStep), ruleId: ruleAt(fromStep), stepIndex: fromStep, detail: `Discovery made no progress at ${stepLabel(fromStep).toLowerCase()}: ${plan.detail || 'required element not present'}` });
      }
      fromStep = plan.nextStep as number;
      if (startedAt === PRECONDITION_STEP_INDEX) rounds[PRECONDITION_STEP_INDEX] += 1; else rounds.steps += 1;
    }
    return fail({ kind: 'STATE', ruleId: READINESS_RULE.STATE_NOT_REACHED, detail: `Required state not reached within discovery.maxDepth=${discovery.maxDepth}.` });
  } catch (err: any) {
    const detail = `Discovery could not execute the test steps: ${err.message}`;
    return fail({ kind: 'STATE', ruleId: READINESS_RULE.STATE_NOT_REACHED, detail }, isTransientFailure(err) ? detail : undefined);
  }
}

/**
 * A plan from the precondition step is cut after its precondition actions, so the phase it established is checked
 * before step 1 runs. A plan without precondition actions is left as it is: it declares the precondition satisfied.
 */
function stopAfterPrecondition(plan: NavigationPlan): NavigationPlan {
  const own = plan.actions.filter((action) => action.stepIndex === PRECONDITION_STEP_INDEX);
  if (own.length === 0 || own.length === plan.actions.length) return plan;
  return { actions: own, stopReason: 'NEEDS_NEW_STATE', nextStep: PRECONDITION_STEP_INDEX + 1, detail: plan.detail };
}

/**
 * Discovers one test case. An attempt that was interrupted — a page load that timed out, a dropped connection, a
 * sign-in form that never rendered, a model reply that was not a plan — is repeated from a clean session, because
 * none of them says anything about the test case. An interruption that outlasts every attempt is reported to the
 * environment, not as a question about the test case's steps.
 * @param {DiscoverySession} session
 * @param {PageMap} map
 * @param {AutomationTestCase} tc
 * @param {DiscoverFeatureParams} params
 * @param {boolean} startSignedIn
 * @param {number} attempts - Attempts this test case may take
 * @returns {Promise<{ missing: MissingItem | null, trace: TestCaseTrace, interrupted: boolean }>}
 */
async function crawlTestCase(
  session: DiscoverySession,
  map: PageMap,
  tc: AutomationTestCase,
  params: DiscoverFeatureParams,
  startSignedIn: boolean,
  attempts: number,
): Promise<{ missing: MissingItem | null; trace: TestCaseTrace; interrupted: boolean }> {
  for (let attempt = 1; ; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop -- an attempt is repeated only after the previous one was interrupted
    const result = await crawlOnce(session, map, tc, params, startSignedIn);
    if (!result.interrupted) return { missing: result.missing, trace: result.trace, interrupted: false };
    if (attempt >= attempts) return { missing: interruptedItem(result.interrupted, attempt), trace: result.trace, interrupted: true };
    params.logger?.warn?.('Discovery interrupted; retrying the test case', { tcKey: tc.tcKey, attempt, reason: result.interrupted.split('\n')[0] });
    // eslint-disable-next-line no-await-in-loop
    await pause(DISCOVERY_SETTINGS.TRANSIENT_RETRY_DELAY_MS * attempt);
  }
}

/**
 * Opens each address the test data names or a test case writes out and records the state the application shows for it, so a step that
 * navigates to that address has a known state to request. Runs in the session discovery holds at that point —
 * signed in when the feature's test cases start signed in — because a page behind the login form answers a
 * signed-out request with the login page. An address that cannot be opened, or that lands elsewhere, is logged
 * and left out: the test cases that needed it then report the state they could not reach.
 */
async function captureBoundAddresses(session: DiscoverySession, map: PageMap, params: DiscoverFeatureParams): Promise<void> {
  // Bound addresses first, then the paths the test cases write out in quotes
  const paths = new Set([
    ...boundAddresses(params.testCases, params.fixtureValues, params.profile.baseURL).map((address) => address.urlPath),
    ...namedPaths(params.testCases),
  ]);
  for (const urlPath of paths) {
    if (map.states.some((state) => !state.overlay && state.urlPath === urlPath)) continue;
    try {
      // eslint-disable-next-line no-await-in-loop -- one browser page, sequential navigation
      await session.goto(urlPath);
      // eslint-disable-next-line no-await-in-loop
      const state = await captureAndMerge(session, map);
      if (state.urlPath === urlPath) {
        params.logger?.info?.('Discovery opened an address named by the test data', { featureId: params.featureId, urlPath, state: state.name, elements: state.elements.length });
      } else {
        params.logger?.warn?.('An address named by the test data led elsewhere', { featureId: params.featureId, urlPath, landedOn: state.urlPath });
      }
    } catch (err: any) {
      params.logger?.warn?.('An address named by the test data could not be opened', { featureId: params.featureId, urlPath, error: String(err.message).split('\n')[0] });
    }
  }
}

/**
 * Records a discovery that could not open or use the application against every test case it was executing.
 * @param {any} err
 * @param {AutomationTestCase[]} crawl - Test cases this run executes
 * @param {DiscoverFeatureParams} params
 * @param {Map<string, MissingItem[]>} issues - Extended in place
 */
function reportDiscoveryFailure(err: any, crawl: AutomationTestCase[], params: DiscoverFeatureParams, issues: Map<string, MissingItem[]>): void {
  params.logger?.warn?.('DOM discovery failed', { featureId: params.featureId, error: err.message });
  // An application that is configured but did not answer is an interruption; the base URL is not in question
  const unreachable: MissingItem = isTransientFailure(err)
    ? interruptedItem(`Discovery could not open the application: ${err.message}`, DISCOVERY_SETTINGS.TRANSIENT_ATTEMPTS)
    : { kind: 'AUT_UNREACHABLE', detail: `Discovery could not open the application: ${err.message}` };
  crawl.filter((tc) => !issues.has(tc.tcKey)).forEach((tc) => issues.set(tc.tcKey, [unreachable]));
}

/**
 * The order test cases are crawled in: the ones that end a session or need the sign-in failure alert go last, so
 * the sign-out and the failed sign-in they rely on have been learned by the others first.
 * @param {AutomationTestCase[]} testCases
 * @returns {AutomationTestCase[]}
 */
export function crawlOrder(testCases: AutomationTestCase[]): AutomationTestCase[] {
  const late = (tc: AutomationTestCase) => {
    const required = requiredPhaseOf(tc.precondition);
    return Boolean(required.sessionEnded || required.alert);
  };
  return [...testCases.filter((tc) => !late(tc)), ...testCases.filter(late)];
}

/** Whether the bootstrap sign-in runs: on request, for a test case that starts signed in, or to learn the auth model. */
function needsBootstrapSignIn(params: DiscoverFeatureParams, signIns: Set<string>): boolean {
  const { auth } = params.profile;
  const configured = auth.strategy === 'form' && Object.keys(auth.credentialEnvVars || {}).length > 0;
  return Boolean(params.authenticate) || signIns.size > 0 || configured;
}

/** Merges the requests and storage keys the session observed into the map, keeping first-seen names and records. */
function recordObservations(session: DiscoverySession, map: PageMap): void {
  const network = new Map((map.network || []).map((entry) => [requestKey(entry.method, entry.origin, entry.pathPattern), entry]));
  const taken = new Set([...network.values()].map((entry) => entry.name));
  for (const observed of session.observedRequests()) {
    const key = requestKey(observed.method, observed.origin, observed.pathPattern);
    const known = network.get(key);
    if (known) {
      known.count += observed.count;
      continue;
    }
    const name = uniqueName(observed.name, taken);
    taken.add(name);
    network.set(key, { ...observed, name });
  }
  map.network = [...network.values()];
  const storage = new Map((map.storage || []).map((entry) => [`${entry.area}:${entry.key}`, entry]));
  session.observedStorage().forEach((entry) => { if (!storage.has(`${entry.area}:${entry.key}`)) storage.set(`${entry.area}:${entry.key}`, entry); });
  map.storage = [...storage.values()];
}

/** Runs the auth probe and signs the session in again afterwards when the session was signed in before it. */
async function probeAndResume(session: DiscoverySession, map: PageMap, params: DiscoverFeatureParams, signedIn: boolean): Promise<void> {
  const outcome = await runAuthProbe({
    session, map, profile: params.profile, fixtureValues: params.fixtureValues, logger: params.logger, reprobe: params.reprobe || process.env[DISCOVERY_REPROBE_ENV] === 'true',
  });
  params.logger?.info?.('Auth probe', { featureId: params.featureId, status: outcome.status, ...(outcome.reason ? { reason: outcome.reason } : {}) });
  if (outcome.status === 'interrupted') params.logger?.warn?.('Auth probe interrupted; it is repeated on the next run', { featureId: params.featureId, reason: outcome.reason });
  if (outcome.status === 'skipped' || !signedIn) return;
  const from = await goToSignInEntry(session, map, params.profile.discovery.entryPaths);
  if (from) await signIn(session, map, params.profile, from);
}

/**
 * The part of discovery that needs the application: captures the entry pages, signs in when a test case starts signed
 * in, opens the addresses the test data names and executes the steps of the test cases in `crawl`.
 * @param {DiscoverFeatureParams} params
 * @param {PageMap} map - Extended in place
 * @param {AutomationTestCase[]} crawl - Test cases whose steps are executed
 * @param {Map<string, MissingItem[]>} issues - Extended in place
 * @param {TestCaseTrace[]} traces - Receives the trace of each test case that was executed to its end
 */
async function discoverLive(
  params: DiscoverFeatureParams,
  map: PageMap,
  crawl: AutomationTestCase[],
  issues: Map<string, MissingItem[]>,
  traces: TestCaseTrace[],
): Promise<void> {
  const { profile } = params;
  let session: DiscoverySession | null = null;
  try {
    session = await DiscoverySession.open({
      baseURL: profile.baseURL as string,
      testIdAttribute: profile.testIdAttribute,
      dynamicIdPatterns: (profile.discovery.dynamicIdPatterns || []).map((pattern) => new RegExp(pattern)),
      headless: params.headless,
      extraLocators: profile.discovery.extraLocators || [],
      authStrategy: profile.auth.strategy,
      secrets: agentSecrets(profile),
    });
    applyAuthModel(session, map, profile.discovery.entryPaths);
    session.setBoundTexts(boundTexts(params.testCases, params.fixtureValues, agentSecrets(profile)));
    for (const entryPath of profile.discovery.entryPaths) {
      // eslint-disable-next-line no-await-in-loop -- one browser page, sequential navigation
      await captureEntry(session, map, entryPath, params.logger);
    }
    const signIns = signedInStarts(params.testCases, profile.auth.credentialEnvVars || {}, params.authenticate);
    let signedIn = false;
    if (needsBootstrapSignIn(params, signIns)) {
      params.logger?.info?.('Discovery signs in for', { featureId: params.featureId, testCases: [...signIns].sort() });
      const from = await goToSignInEntry(session, map, profile.discovery.entryPaths);
      const bootstrap = from ? await signIn(session, map, profile, from) : { reason: 'No entry state was captured.' };
      if (bootstrap.state) {
        signedIn = true;
        params.logger?.info?.('Discovery signed in', { featureId: params.featureId, state: bootstrap.state.name, elements: bootstrap.state.elements.length });
      } else {
        params.logger?.warn?.('Discovery could not sign in', { featureId: params.featureId, reason: bootstrap.reason });
      }
    }
    await probeAndResume(session, map, params, signedIn);
    await captureBoundAddresses(session, map, params);
    const semantics = await checkFixtureSemantics({
      session, map, testCases: params.testCases, addresses: boundAddresses(params.testCases, params.fixtureValues, profile.baseURL), baseURL: profile.baseURL as string, entryPaths: profile.discovery.entryPaths, logger: params.logger,
    });
    semantics.forEach((items, tcKey) => issues.set(tcKey, [...(issues.get(tcKey) || []), ...items]));
    if (profile.discovery.executeTestSteps) {
      // Once an interruption has outlasted every attempt, the following test cases get one attempt each until one
      // gets through: an application that is down must not cost every test case its full set of retries.
      let attempts: number = DISCOVERY_SETTINGS.TRANSIENT_ATTEMPTS;
      for (const tc of crawlOrder(crawl)) {
        // eslint-disable-next-line no-await-in-loop -- test cases share one browser, run sequentially
        const { missing, trace, interrupted } = await crawlTestCase(session, map, tc, params, signIns.has(tc.tcKey), attempts);
        attempts = interrupted ? 1 : DISCOVERY_SETTINGS.TRANSIENT_ATTEMPTS;
        if (missing) issues.set(tc.tcKey, [...(issues.get(tc.tcKey) || []), missing]);
        else traces.push(trace);
      }
    }
  } catch (err: any) {
    reportDiscoveryFailure(err, crawl, params, issues);
  } finally {
    if (session) recordObservations(session, map);
    await session?.close();
  }
}

/**
 * The traces the page map holds after a run. A run that executed every test case replaces them. A run that executed
 * only some keeps the stored trace of each other approved test case, replaces the executed ones, and drops the traces
 * of test cases that are no longer approved. The order is the test cases' own, as on a full run.
 * @param {TestCaseTrace[]} stored - Traces the page map held before the run
 * @param {TestCaseTrace[]} crawled - Traces of the test cases this run executed successfully
 * @param {DiscoverFeatureParams} params
 * @returns {TestCaseTrace[]}
 */
export function mergeTraces(stored: TestCaseTrace[], crawled: TestCaseTrace[], params: Pick<DiscoverFeatureParams, 'testCases' | 'crawlKeys'>): TestCaseTrace[] {
  if (!params.crawlKeys) return crawled;
  const executed = new Set(params.crawlKeys);
  const byKey = new Map<string, TestCaseTrace>([
    ...stored.filter((trace) => !executed.has(trace.tcKey)).map((trace) => [trace.tcKey, trace] as [string, TestCaseTrace]),
    ...crawled.map((trace) => [trace.tcKey, trace] as [string, TestCaseTrace]),
  ]);
  return params.testCases.flatMap((tc) => (byKey.has(tc.tcKey) ? [byKey.get(tc.tcKey) as TestCaseTrace] : []));
}

/** The run id stamped on what this discovery captures. */
function runIdFor(params: DiscoverFeatureParams): string {
  return params.runId || process.env.ARIA_RUN_ID || `run_${Date.now()}`;
}

/**
 * Discovers verified page states for a feature and persists the page map.
 * @param {DiscoverFeatureParams} params
 * @returns {Promise<DiscoveryResult>}
 */
export async function discoverFeature(params: DiscoverFeatureParams): Promise<DiscoveryResult> {
  const { profile } = params;
  const pageMap = loadPageMap(params.pageMapFile, profile.testIdAttribute) || emptyPageMap(params.featureId, profile.testIdAttribute);
  if (pageMap.migration) {
    params.logger?.info?.('Page map migrated to the current version', { featureId: params.featureId, ...pageMap.migration });
  }
  // A map saved before secrets were screened may still hold one; its traces are screened again before they are saved
  sanitizePageMap(pageMap, agentSecrets(profile));
  const storedTraces = pageMap.traces || [];
  const crawl = params.crawlKeys ? params.testCases.filter((tc) => (params.crawlKeys as string[]).includes(tc.tcKey)) : params.testCases;
  // Nothing to execute and a map to work from: the stored map is this run's discovery, and no browser is opened
  const storedMapOnly = Boolean(params.crawlKeys) && crawl.length === 0 && pageMap.states.length > 0;
  const issues = new Map<string, MissingItem[]>();
  const addIssue = (tcKey: string, item: MissingItem) => issues.set(tcKey, [...(issues.get(tcKey) || []), item]);
  const traces: TestCaseTrace[] = [];
  if (!profile.baseURL) {
    params.testCases.forEach((tc) => addIssue(tc.tcKey, { kind: 'AUT_UNREACHABLE', detail: `Environment variable ${profile.baseUrlEnv} is not set.` }));
    return { pageMap, issues };
  }

  if (!storedMapOnly) {
    pageMap.lastRunId = runIdFor(params);
    await discoverLive(params, pageMap, crawl, issues, traces);
  }

  pageMap.traces = mergeTraces(storedTraces, traces, params);
  if (!storedMapOnly) {
    const pruned = prunePageMap(pageMap, !params.crawlKeys);
    if (pruned.droppedStates.length > 0 || pruned.droppedElements > 0) params.logger?.info?.('Discovery pruned what this run did not see', { featureId: params.featureId, ...pruned });
  }
  // Before flows are extracted, the map saved and the page object rendered: none of them may carry a secret value
  const sanitized = sanitizePageMap(pageMap, agentSecrets(profile));
  sanitized.leakingTraces.forEach((item, tcKey) => addIssue(tcKey, item));
  if (sanitized.droppedElements > 0) {
    params.logger?.warn?.('Discovery dropped elements whose locator holds a secret value', { featureId: params.featureId, count: sanitized.droppedElements });
  }
  pageMap.flows = extractFlows(pageMap, params.testCases);
  delete pageMap.migration;
  savePageMap(params.pageMapFile, pageMap);
  return { pageMap, issues };
}
