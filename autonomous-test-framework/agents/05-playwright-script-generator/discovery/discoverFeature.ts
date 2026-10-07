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
  DISCOVERY_SETTINGS, GOTO_OPERATION, PRECONDITION_STEP_INDEX, UPLOAD_OPERATION,
} from '../constants';
import { ChatFn } from '../types';
import { TraceRecorder, traceLabel } from '../../../core/llm/stagePromptTrace';
import { AutomationTestCase } from '../contracts/automationTestCase';
import { signedInStarts } from './authBootstrap';
import { MissingItem } from '../../../core/readiness/readinessTypes';
import { ResolvedAutProfile } from '../../../core/aut/AutProfile';
import { parseJsonObject } from '../sub-agents/shared/generation-utils';
import { DiscoverySession } from './domDiscovery';
import {
  PageMap, PageState, TestCaseTrace, TraceAction, emptyPageMap, loadPageMap, savePageMap,
} from './pageMap';
import { extractFlows } from './flowExtractor';
import {
  NavigationPlan, PlannedAction, PAGE_OPERATIONS, buildPlannerRequest, validateNavigationPlan, resolveActionValue,
} from './navigationPlanner';
import { agentSecrets, sanitizePageMap } from '../secrets/secretGuard';
import { interruptedItem, isTransientFailure } from './transientFailure';
import { boundAddresses } from './boundAddresses';
import { boundTexts } from './boundTexts';
import {
  captureAndMerge, captureEntry, goToSignInEntry, pause, signIn,
} from './sessionSteps';

/** Inputs for discovering one feature. */
export interface DiscoverFeatureParams {
  featureId: string;
  testCases: AutomationTestCase[];
  profile: ResolvedAutProfile;
  pageMapFile: string;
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
}

/** Discovery output. */
export interface DiscoveryResult {
  pageMap: PageMap;
  /** Test cases whose required states/data could not be verified. */
  issues: Map<string, MissingItem[]>;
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
  const request = buildPlannerRequest(tc, map.states, current, fromStep, executed, addresses);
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
    const result = validateNavigationPlan(raw, current, tc, map.states, fromStep, agentSecrets(params.profile), addresses);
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
  return { kind: 'DATA', detail: `Step ${action.stepIndex} uploads a file, but the file ${source} ("${value}") does not exist. A file to upload is bound as a path relative to the directory the tests run from.` };
}

async function executePlan(
  session: DiscoverySession,
  plan: NavigationPlan,
  current: PageState,
  tc: AutomationTestCase,
  params: DiscoverFeatureParams,
  map: PageMap,
): Promise<{ missing?: MissingItem; performed: TraceAction[]; reached: Record<number, string> }> {
  const performed: TraceAction[] = [];
  // What the application shows once a step's actions are done is what that step's expected results are asserted
  // against — a validation line, a tab's content. A plan that carries on into the next step would change or close it
  // before the capture that follows the plan, so the state is captured at each step boundary inside the plan too.
  const reached: Record<number, string> = {};
  for (const action of plan.actions) {
    const previous = performed[performed.length - 1];
    if (previous && previous.stepIndex !== action.stepIndex) {
      // eslint-disable-next-line no-await-in-loop -- actions must run in order against the live page
      reached[previous.stepIndex] = (await captureAndMerge(session, map)).name;
    }
    if (action.op === GOTO_OPERATION) {
      const target = map.states.find((state) => state.name === action.state);
      if (!target) return { missing: { kind: 'STATE', detail: `State ${action.state} is not in the page map.` }, performed, reached };
      // eslint-disable-next-line no-await-in-loop -- actions must run in order against the live page
      await session.goto(target.urlPath);
      performed.push({
        stepIndex: action.stepIndex, state: current.name, op: GOTO_OPERATION, target: target.name,
      });
      continue;
    }
    if (PAGE_OPERATIONS.includes(action.op)) {
      // eslint-disable-next-line no-await-in-loop -- actions must run in order against the live page
      await session.performPage(action.op);
      performed.push({ stepIndex: action.stepIndex, state: current.name, op: action.op });
      continue;
    }
    const element = current.elements.find((e) => e.name === action.element);
    if (!element) return { missing: { kind: 'LOCATOR', detail: `Element ${action.element} is not present in state ${current.name}.` }, performed, reached };
    const resolved = resolveActionValue(action, tc, params.fixtureValues);
    const missing = resolved.missing ?? missingUploadFile(action, resolved.value);
    if (missing) return { missing, performed, reached };
    // eslint-disable-next-line no-await-in-loop -- actions must run in order against the live page
    await session.perform(element, action.op, resolved.value);
    performed.push({
      stepIndex: action.stepIndex, state: current.name, element: element.name, op: action.op, value: action.value,
    });
  }
  return { performed, reached };
}

/** Records the actions a plan performed and the state reached after each step it covered. */
function recordPlan(
  trace: TestCaseTrace,
  tc: AutomationTestCase,
  step: { plan: NavigationPlan; fromStep: number; before: string; after: string; performed: TraceAction[]; reached?: Record<number, string> },
): void {
  const {
    plan, fromStep, before, after, performed, reached = {},
  } = step;
  if (performed.length > 0) trace.runs.push({ state: before, actions: performed, reachedState: after });
  const lastStep = Math.max(...tc.steps.map((s) => s.index));
  const lastCovered = plan.stopReason === 'COMPLETE' ? lastStep : (plan.nextStep ?? fromStep) - 1;
  const lastActionStep = performed.length > 0 ? performed[performed.length - 1].stepIndex : undefined;
  for (let index = fromStep; index <= lastCovered; index += 1) {
    trace.stateAfterStep[index] = reached[index] ?? (lastActionStep !== undefined && index < lastActionStep ? before : after);
  }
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

/** One attempt at a test case: what it lacks, or — when the attempt was interrupted — why it may be repeated. */
interface CrawlAttempt {
  missing: MissingItem | null;
  trace: TestCaseTrace;
  /** Set when the attempt failed for a reason that is not about the test case. */
  interrupted?: string;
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
  try {
    await session.reset();
    const entryPath = discovery.entryPaths[0];
    await session.goto(entryPath);
    let current = await captureAndMerge(session, map, entryPath);
    // reset() isolates each test case by clearing the session, which also signs the browser out.
    // A test case that starts behind the login form must therefore sign in again here, or it is
    // planned from the login page and its precondition can never be met.
    if (startSignedIn) {
      const { state, reason, formAbsent } = await signIn(session, map, params.profile, current);
      if (!state) {
        const detail = `Discovery could not sign in to reach the state this test case starts from: ${reason}`;
        // Only a form that never rendered is tried again: nothing was submitted, so no account is put at risk
        return fail({ kind: 'AUTH', detail }, formAbsent ? detail : undefined);
      }
      current = state;
    }
    let fromStep = planned.steps[0].index;
    const executed: PlannedAction[] = [];
    // The precondition may take several states to establish (a menu, then a dialog, then a logout); those rounds
    // have their own depth budget so they never eat into the one the steps get.
    const rounds = { [PRECONDITION_STEP_INDEX]: 0, steps: 0 };
    while (rounds.steps <= discovery.maxDepth && rounds[PRECONDITION_STEP_INDEX] <= discovery.maxDepth) {
      const startedAt = fromStep;
      // eslint-disable-next-line no-await-in-loop -- each state depends on the previous one
      const { plan, error, malformed } = await requestPlan(params, planned, map, current, fromStep, executed);
      if (!plan) {
        const detail = `No valid navigation plan from verified elements: ${error}`;
        return fail({ kind: missingKindAt(fromStep), detail }, malformed ? detail : undefined);
      }
      // eslint-disable-next-line no-await-in-loop
      const { missing, performed, reached } = await executePlan(session, plan, current, planned, params, map);
      if (missing) return fail(missing);
      executed.push(...plan.actions);
      const before = current.name;
      // eslint-disable-next-line no-await-in-loop
      current = await captureAndMerge(session, map);
      recordPlan(trace, planned, {
        plan, fromStep, before, after: current.name, performed,
      });
      if (plan.stopReason === 'COMPLETE') return { missing: null, trace };
      const at = plan.nextStep ?? fromStep;
      if (plan.stopReason === 'NOT_ACHIEVABLE') {
        return fail({ kind: missingKindAt(at), detail: `${stepLabel(at)}: ${plan.detail || 'not achievable with verified elements'}` });
      }
      if (plan.actions.length === 0 || (plan.nextStep as number) < fromStep) {
        return fail({ kind: missingKindAt(fromStep), detail: `Discovery made no progress at ${stepLabel(fromStep).toLowerCase()}: ${plan.detail || 'required element not present'}` });
      }
      fromStep = plan.nextStep as number;
      if (startedAt === PRECONDITION_STEP_INDEX) rounds[PRECONDITION_STEP_INDEX] += 1; else rounds.steps += 1;
    }
    return fail({ kind: 'STATE', detail: `Required state not reached within discovery.maxDepth=${discovery.maxDepth}.` });
  } catch (err: any) {
    const detail = `Discovery could not execute the test steps: ${err.message}`;
    return fail({ kind: 'STATE', detail }, isTransientFailure(err) ? detail : undefined);
  }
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
 * Opens each address the test data names and records the state the application shows for it, so a step that
 * navigates to that address has a known state to request. Runs in the session discovery holds at that point —
 * signed in when the feature's test cases start signed in — because a page behind the login form answers a
 * signed-out request with the login page. An address that cannot be opened, or that lands elsewhere, is logged
 * and left out: the test cases that needed it then report the state they could not reach.
 */
async function captureBoundAddresses(session: DiscoverySession, map: PageMap, params: DiscoverFeatureParams): Promise<void> {
  const paths = new Set(boundAddresses(params.testCases, params.fixtureValues, params.profile.baseURL).map((address) => address.urlPath));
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
    });
    session.setBoundTexts(boundTexts(params.testCases, params.fixtureValues, agentSecrets(profile)));
    for (const entryPath of profile.discovery.entryPaths) {
      // eslint-disable-next-line no-await-in-loop -- one browser page, sequential navigation
      await captureEntry(session, map, entryPath, params.logger);
    }
    const signIns = signedInStarts(params.testCases, profile.auth.credentialEnvVars || {}, params.authenticate);
    if (params.authenticate || signIns.size > 0) {
      params.logger?.info?.('Discovery signs in for', { featureId: params.featureId, testCases: [...signIns].sort() });
      const from = await goToSignInEntry(session, map, profile.discovery.entryPaths);
      const bootstrap = from ? await signIn(session, map, profile, from) : { reason: 'No entry state was captured.' };
      if (bootstrap.state) {
        params.logger?.info?.('Discovery signed in', { featureId: params.featureId, state: bootstrap.state.name, elements: bootstrap.state.elements.length });
      } else {
        params.logger?.warn?.('Discovery could not sign in', { featureId: params.featureId, reason: bootstrap.reason });
      }
    }
    await captureBoundAddresses(session, map, params);
    if (profile.discovery.executeTestSteps) {
      // Once an interruption has outlasted every attempt, the following test cases get one attempt each until one
      // gets through: an application that is down must not cost every test case its full set of retries.
      let attempts: number = DISCOVERY_SETTINGS.TRANSIENT_ATTEMPTS;
      for (const tc of crawl) {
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

/**
 * Discovers verified page states for a feature and persists the page map.
 * @param {DiscoverFeatureParams} params
 * @returns {Promise<DiscoveryResult>}
 */
export async function discoverFeature(params: DiscoverFeatureParams): Promise<DiscoveryResult> {
  const { profile } = params;
  const pageMap = loadPageMap(params.pageMapFile, profile.testIdAttribute) || emptyPageMap(params.featureId, profile.testIdAttribute);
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

  if (!storedMapOnly) await discoverLive(params, pageMap, crawl, issues, traces);

  pageMap.traces = mergeTraces(storedTraces, traces, params);
  // Before flows are extracted, the map saved and the page object rendered: none of them may carry a secret value
  const sanitized = sanitizePageMap(pageMap, agentSecrets(profile));
  sanitized.leakingTraces.forEach((item, tcKey) => addIssue(tcKey, item));
  if (sanitized.droppedElements > 0) {
    params.logger?.warn?.('Discovery dropped elements whose locator holds a secret value', { featureId: params.featureId, count: sanitized.droppedElements });
  }
  pageMap.flows = extractFlows(pageMap, params.testCases);
  savePageMap(params.pageMapFile, pageMap);
  return { pageMap, issues };
}
