'use strict';

/**
 * @fileoverview Generates test bodies with the LLM (JSON output), validates each entry fail-closed and retries
 * only the invalid test cases with their exact errors. A test case the validator rejects for the same reasons twice
 * in a row — or still rejects after the last retry — is parked as NEEDS_CONTEXT with those reasons (the wording and
 * the rules contradict; a human decides). BLOCKED is kept for what no retry can fix: an unparsable reply, a missing
 * entry, or a body that leaked a credential value.
 */

import pLimit from 'p-limit';
import * as recast from 'recast';
import { parseTypeScript } from '../../../core/automation-reviewer/ReviewRules';
import { GenerationMode, MAX_TCS_PER_CALL, TC_OUTCOME } from '../constants';
import { ChatFn, ChatMessage } from '../types';
import { AutomationTestCase, capabilitiesFor } from '../contracts/automationTestCase';
import { MissingItem } from '../../../core/readiness/readinessTypes';
import { READINESS_RULE } from '../../../core/readiness/readinessConstants';
import { Capability } from '../../../core/capabilities/capabilities';
import { PageContract } from '../rendering/pomRenderer';
import {
  DiscoveryProvenance, GeneratedTest, SECRET_LEAK_ERROR, StepAssertionMap, UnassertedClause, ValidationContext, ValidationReport,
  discoveryProvenance, validateGeneratedTestDetailed,
} from '../validation/integrityValidator';
import { TextDivergence } from '../validation/vocabulary';
import { KnownOrigins } from '../validation/normalize';
import { GapFacts, classifyGaps } from '../validation/gapClassifier';
import { FlowUsage, PreconditionAction, StepNavigation } from '../discovery/flowExtractor';
import { chunkArray, parseJsonObject } from '../sub-agents/shared/generation-utils';
import { TraceRecorder, traceLabel } from '../../../core/llm/stagePromptTrace';

/** One gap as the model reported it; the names it gives for what is missing, the step and the line are kept when given. */
function toMissingItem(raw: any): MissingItem {
  const names = Array.isArray(raw?.names) ? [...new Set(raw.names.map((name: unknown) => String(name ?? '').trim()).filter(Boolean))] as string[] : [];
  const stepIndex = Number.isFinite(Number(raw?.stepIndex)) && raw?.stepIndex !== null && raw?.stepIndex !== '' ? Number(raw.stepIndex) : undefined;
  const subject = typeof raw?.subject === 'string' && raw.subject.trim() ? raw.subject.trim() : undefined;
  return {
    kind: raw?.kind, detail: String(raw?.detail ?? ''), ...(names.length > 0 ? { names } : {}), ...(stepIndex !== undefined ? { stepIndex } : {}), ...(subject ? { subject } : {}),
  };
}

/** Inputs for body generation. */
export interface BodyGenerationRequest {
  mode: GenerationMode;
  featureId: string;
  testCases: AutomationTestCase[];
  contract?: PageContract;
  systemPrompt: string;
  priorReviewFindings: Array<{ ruleId: string; message: string }>;
  /** Retries after the first attempt. */
  maxRetries: number;
  concurrency: number;
  /** Renders one test into its real file skeleton for rule-based validation. */
  renderHarness: (tc: AutomationTestCase, body: string) => string;
  /** UI: local-storage keys the AUT profile declares, the only keys a storage assertion may poll. */
  storageKeys?: string[];
  /** UI: verified flows each test case must call (by tcKey). */
  flowsByTcKey?: Map<string, FlowUsage[]>;
  /** UI: states discovery verified after each step (by tcKey). */
  verifiedStatesByTcKey?: Map<string, Record<number, { state: string; urlPath: string }>>;
  /** UI: the actions discovery performed to establish each test case's precondition (by tcKey). */
  preconditionActionsByTcKey?: Map<string, PreconditionAction[]>;
  /** UI: the addresses discovery requested to perform each test case's steps, as navigation methods (by tcKey). */
  navigationsByTcKey?: Map<string, StepNavigation[]>;
  /** UI: live-region texts discovery captured after each step (by tcKey, then step index). */
  verifiedTextsByTcKey?: Map<string, Record<number, string[]>>;
  /** UI: verified members in the order focus visited them during each step's Tab presses (by tcKey, then step index). */
  verifiedFocusOrderByTcKey?: Map<string, Record<number, string[]>>;
  /** Credential environment variables and their values: a body may never contain one of the values as a literal. */
  secrets?: Array<{ name: string; value: string }>;
  /** The application's origin and the gateway origins discovery observed; an address on one is asserted as its path. */
  origins?: KnownOrigins;
  /** What the AUT profile says about the login state (auth.loginStateDescription); project-note authority. */
  authNotes?: string;
  /** What a human told this stage about each test case (reviewer notes, recorded answers), by tcKey; project-note authority. */
  notesByTcKey?: Map<string, string[]>;
  /** Facts the gap classifier may fill fix hints from (observed hrefs). */
  gapFacts?: GapFacts;
  /** Records each chunk and its validation attempts for the prompt trace (optional). */
  trace?: TraceRecorder;
}

/** Final outcome for one test case. */
export interface TestOutcome {
  tcKey: string;
  status: 'GENERATED' | 'NEEDS_CONTEXT' | 'BLOCKED' | 'MANUAL';
  body?: string;
  stepAssertions?: StepAssertionMap[];
  missing?: MissingItem[];
  errors?: string[];
  attempts: number;
  /** Assertions whose value came from a discovery-verified state. */
  provenance?: DiscoveryProvenance[];
  /** Statements the final spec runs in beforeEach before this test's body. */
  sharedSetup?: string[];
  /** The body was carried over from the previous run's spec and validated again, not written by the model. */
  reused?: boolean;
  /** Quoted texts the body asserts in the application's spelling. */
  divergences?: TextDivergence[];
  /** Clauses of expected-result lines the body leaves unasserted while the rest of the line is asserted. */
  unasserted?: UnassertedClause[];
  /** MANUAL: why the test case was routed out. */
  reason?: string;
  /** Capabilities the test case carried. */
  capabilities?: Capability[];
}

function flowPayload(usages: FlowUsage[] | undefined): Array<Record<string, unknown>> | undefined {
  if (!usages || usages.length === 0) return undefined;
  return usages.map((usage) => ({
    member: usage.member,
    coversSteps: usage.stepIndexes,
    calls: usage.calls.map((args) => Object.fromEntries(Object.entries(args).map(([param, arg]) => [param, arg.expression]))),
  }));
}

function preconditionPayload(actions: PreconditionAction[] | undefined): Array<Record<string, unknown>> | undefined {
  if (!actions || actions.length === 0) return undefined;
  return actions.map((action) => ({ member: action.member, op: action.op, ...(action.value ? { value: action.value.expression } : {}) }));
}

function statesPayload(req: BodyGenerationRequest, tcKey: string): Record<number, { state: string; urlPath: string }> | undefined {
  const states = req.verifiedStatesByTcKey?.get(tcKey);
  return states && Object.keys(states).length > 0 ? states : undefined;
}

function recordPayload<T>(record: Record<number, T[]> | undefined): Record<number, T[]> | undefined {
  return record && Object.values(record).some((list) => list.length > 0) ? record : undefined;
}

function originsPayload(origins: KnownOrigins | undefined): { aut?: string; gateways: string[] } | undefined {
  if (!origins || (!origins.aut && !(origins.gateways || []).length)) return undefined;
  return { ...(origins.aut ? { aut: origins.aut } : {}), gateways: origins.gateways || [] };
}

function testCasePayload(req: BodyGenerationRequest, tc: AutomationTestCase): Record<string, unknown> {
  return {
    ...tc,
    capabilities: capabilitiesFor(tc),
    capabilityDemands: undefined,
    steps: tc.steps.map((step) => ({
      index: step.index,
      keyword: step.keyword,
      action: step.action,
      expected: step.expected,
      testData: step.testData,
      data: step.data.map(({ token, fixtureKey, envVar }) => ({ token, fixtureKey, envVar })),
    })),
    applicableFlows: flowPayload(req.flowsByTcKey?.get(tc.tcKey)),
    preconditionActions: preconditionPayload(req.preconditionActionsByTcKey?.get(tc.tcKey)),
    verifiedStates: statesPayload(req, tc.tcKey),
    navigations: req.navigationsByTcKey?.get(tc.tcKey)?.length ? req.navigationsByTcKey.get(tc.tcKey) : undefined,
    verifiedTexts: recordPayload(req.verifiedTextsByTcKey?.get(tc.tcKey)),
    verifiedFocusOrder: recordPayload(req.verifiedFocusOrderByTcKey?.get(tc.tcKey)),
    notes: notesPayload(req.notesByTcKey?.get(tc.tcKey)),
  };
}

/** The notes of a test case, trimmed and without repeats; undefined when there are none. */
function notesPayload(notes: string[] | undefined): string[] | undefined {
  const kept = [...new Set((notes || []).map((note) => String(note).trim()).filter(Boolean))];
  return kept.length > 0 ? kept : undefined;
}

/**
 * The JSON request sent to the LLM.
 * @param {BodyGenerationRequest} req
 * @param {AutomationTestCase[]} testCases
 * @param {Array<{ tcKey: string, errors: string[] }>} validationErrors
 * @returns {Record<string, unknown>}
 */
export function buildGenerationPayload(
  req: BodyGenerationRequest,
  testCases: AutomationTestCase[],
  validationErrors: Array<{ tcKey: string; errors: string[] }> = [],
): Record<string, unknown> {
  return {
    mode: req.mode,
    feature: { id: req.featureId },
    pageContract: req.contract,
    origins: originsPayload(req.origins),
    declaredStorageKeys: req.storageKeys && req.storageKeys.length > 0 ? req.storageKeys : undefined,
    authNotes: req.authNotes && req.authNotes.trim() ? req.authNotes.trim() : undefined,
    testCases: testCases.map((tc) => testCasePayload(req, tc)),
    priorReviewFindings: req.priorReviewFindings.length > 0 ? req.priorReviewFindings : undefined,
    validationErrors: validationErrors.length > 0 ? validationErrors : undefined,
  };
}

function toMessages(req: BodyGenerationRequest, testCases: AutomationTestCase[], validationErrors: Array<{ tcKey: string; errors: string[] }>): ChatMessage[] {
  const payload = JSON.stringify(buildGenerationPayload(req, testCases, validationErrors), null, 2);
  return [
    { role: 'system', content: req.systemPrompt },
    { role: 'user', content: `Implement the approved test cases below. Respond with the JSON object defined in section F only.\n\n${payload}` },
  ];
}

/**
 * Returns the statements of a body the model wrapped in a function (`async ({ page }) => { ... }`).
 * The renderer supplies the function signature, so unwrapping does not change what the test does.
 * @param {string} body
 * @returns {string}
 */
export function unwrapFunctionBody(body: string): string {
  let ast: any;
  try {
    ast = parseTypeScript(body);
  } catch {
    return body;
  }
  const statements = ast.program.body;
  const only = statements.length === 1 ? statements[0] : null;
  const fn = only?.type === 'ExpressionStatement' ? only.expression : only;
  const isFunction = ['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'].includes(fn?.type);
  if (!isFunction || fn.body?.type !== 'BlockStatement') return body;
  return fn.body.body.map((statement: any) => recast.print(statement).code).join('\n');
}

function sanitizeEntry(raw: any): GeneratedTest | null {
  if (!raw || typeof raw.tcKey !== 'string') return null;
  return {
    tcKey: raw.tcKey,
    status: String(raw.status || ''),
    body: typeof raw.body === 'string' ? unwrapFunctionBody(raw.body) : undefined,
    stepAssertions: Array.isArray(raw.stepAssertions)
      ? raw.stepAssertions.map((e: any) => ({ stepIndex: Number(e?.stepIndex), assertions: Array.isArray(e?.assertions) ? e.assertions.map(String) : [] }))
      : undefined,
    missing: Array.isArray(raw.missing) ? raw.missing.map(toMissingItem) : undefined,
    divergences: Array.isArray(raw.divergences)
      ? raw.divergences.map((d: any) => ({ stepIndex: Number(d?.stepIndex), expected: String(d?.expected ?? ''), actual: String(d?.actual ?? '') }))
      : undefined,
    unasserted: Array.isArray(raw.unasserted)
      ? raw.unasserted.map((u: any) => ({ stepIndex: Number(u?.stepIndex), clause: String(u?.clause ?? ''), reason: String(u?.reason ?? '') }))
      : undefined,
  };
}

function parseResponse(text: string): { entries: Map<string, GeneratedTest>; error?: string } {
  try {
    const raw = parseJsonObject(text);
    const entries = new Map<string, GeneratedTest>();
    (Array.isArray(raw?.tests) ? raw.tests : []).map(sanitizeEntry).forEach((entry: GeneratedTest | null) => {
      if (entry && !entries.has(entry.tcKey)) entries.set(entry.tcKey, entry);
    });
    return { entries };
  } catch (err: any) {
    return { entries: new Map(), error: `The response is not the required JSON object: ${err.message}` };
  }
}

function toOutcome(entry: GeneratedTest, attempts: number, provenance: DiscoveryProvenance[], report: ValidationReport, req: BodyGenerationRequest): TestOutcome {
  if (entry.status !== TC_OUTCOME.GENERATED) {
    return {
      tcKey: entry.tcKey, status: TC_OUTCOME.NEEDS_CONTEXT, missing: classifyGaps(entry.missing || [], 'model', req.gapFacts), attempts,
    };
  }
  return {
    tcKey: entry.tcKey,
    status: TC_OUTCOME.GENERATED,
    body: entry.body,
    stepAssertions: entry.stepAssertions,
    attempts,
    ...(provenance.length > 0 ? { provenance } : {}),
    ...(report.divergences.length > 0 ? { divergences: report.divergences } : {}),
    ...(report.unasserted.length > 0 ? { unasserted: report.unasserted } : {}),
  };
}

/**
 * What one body is validated against. A body carried over from a previous run is validated with the same context as
 * one the model has just written.
 * @param {Omit<BodyGenerationRequest, 'testCases' | 'systemPrompt'>} req
 * @param {AutomationTestCase} tc
 * @param {GeneratedTest} [entry] - Missing when the model returned nothing for the test case
 * @returns {ValidationContext}
 */
export function validationContextFor(
  req: Pick<BodyGenerationRequest, 'mode' | 'contract' | 'renderHarness' | 'flowsByTcKey' | 'verifiedStatesByTcKey' | 'preconditionActionsByTcKey'
    | 'navigationsByTcKey' | 'secrets' | 'storageKeys' | 'origins' | 'verifiedTextsByTcKey' | 'verifiedFocusOrderByTcKey'>,
  tc: AutomationTestCase,
  entry: GeneratedTest | undefined,
): ValidationContext {
  return {
    mode: req.mode,
    tc,
    contract: req.contract,
    harness: entry?.status === TC_OUTCOME.GENERATED && entry.body ? req.renderHarness(tc, entry.body) : '',
    flows: req.flowsByTcKey?.get(tc.tcKey),
    verifiedStates: req.verifiedStatesByTcKey?.get(tc.tcKey),
    preconditionActions: req.preconditionActionsByTcKey?.get(tc.tcKey),
    navigations: req.navigationsByTcKey?.get(tc.tcKey),
    secrets: req.secrets,
    storageKeys: req.storageKeys,
    capabilities: capabilitiesFor(tc),
    origins: req.origins,
    verifiedTexts: req.verifiedTextsByTcKey?.get(tc.tcKey),
    verifiedFocusOrder: req.verifiedFocusOrderByTcKey?.get(tc.tcKey),
  };
}

/** The errors as a set, so two attempts rejected for the same reasons compare equal whatever the order. */
function errorSetKey(errors: string[]): string {
  return [...new Set(errors.map((error) => error.replace(/\s+/g, ' ').trim()))].sort().join('\n');
}

/** Whether an error is one no retry can fix, so the test case is blocked rather than parked. */
function isTerminal(errors: string[]): boolean {
  return errors.some((error) => error.startsWith(SECRET_LEAK_ERROR));
}

/**
 * NEEDS_CONTEXT for a body the validator kept rejecting: the expected result and the rules contradict, and a human
 * decides which gives. The errors travel with the question; the first step they name is the gap's step.
 */
function contradictionOutcome(tcKey: string, errors: string[], attempts: number): TestOutcome {
  const step = errors.map((error) => error.match(/\bStep (\d+)\b/)).find(Boolean);
  const detail = `${step ? `Step ${step[1]}: ` : ''}the validator rejected every body for the same reasons: ${errors.join(' | ')}`;
  const missing: MissingItem[] = [{
    kind: 'EXPECTED_RESULT', ruleId: READINESS_RULE.VALIDATION_CONTRADICTION, detail, ...(step ? { stepIndex: Number(step[1]) } : {}),
  }];
  return { tcKey, status: TC_OUTCOME.NEEDS_CONTEXT, missing, errors, attempts };
}

/** What one attempt decided for one test case. */
interface AttemptResult {
  outcome: TestOutcome;
  retry: boolean;
  errors: string[];
}

function judgeEntry(req: BodyGenerationRequest, tc: AutomationTestCase, entry: GeneratedTest | undefined, parseError: string | undefined, attempt: number, previous?: string): AttemptResult {
  const ctx = validationContextFor(req, tc, entry);
  const report = entry ? validateGeneratedTestDetailed(entry, ctx) : { errors: [parseError || `No entry was returned for ${tc.tcKey}.`], divergences: [], unasserted: [] };
  if (entry && report.errors.length === 0) return { outcome: toOutcome(entry, attempt, discoveryProvenance(entry, ctx), report, req), retry: false, errors: [] };
  const blocked: TestOutcome = { tcKey: tc.tcKey, status: TC_OUTCOME.BLOCKED, errors: report.errors, attempts: attempt };
  const last = attempt > req.maxRetries;
  // No entry (or no JSON at all) is a model slip worth one more call; a leaked credential is never retried
  if (!entry) return { outcome: blocked, retry: !last, errors: report.errors };
  if (isTerminal(report.errors)) return { outcome: blocked, retry: false, errors: report.errors };
  if (previous !== undefined && previous === errorSetKey(report.errors)) return { outcome: contradictionOutcome(tc.tcKey, report.errors, attempt), retry: false, errors: report.errors };
  return { outcome: last ? contradictionOutcome(tc.tcKey, report.errors, attempt) : blocked, retry: !last, errors: report.errors };
}

async function generateChunk(req: BodyGenerationRequest, chunk: AutomationTestCase[], chat: ChatFn): Promise<TestOutcome[]> {
  const outcomes = new Map<string, TestOutcome>();
  const previousErrors = new Map<string, string>();
  let pending = chunk;
  let feedback: Array<{ tcKey: string; errors: string[] }> = [];
  const keys = chunk.map((tc) => tc.tcKey);
  const group = req.trace?.group(`${req.mode} bodies ${req.featureId} ${keys[0]}..${keys[keys.length - 1]}`, `${req.mode} test bodies`,
    `${req.featureId} — ${keys.join(', ')}`, { 'Test cases': chunk.length, Mode: req.mode }) ?? `${req.mode} bodies ${req.featureId}`;
  for (let attempt = 1; attempt <= req.maxRetries + 1 && pending.length > 0; attempt += 1) {
    const requested = pending.length;
    // eslint-disable-next-line no-await-in-loop -- each retry depends on the previous validation
    const { entries, error } = parseResponse(await chat(toMessages(req, pending, feedback), { json: true, traceLabel: traceLabel(group, attempt) }));
    const retry: AutomationTestCase[] = [];
    feedback = [];
    for (const tc of pending) {
      const judged = judgeEntry(req, tc, entries.get(tc.tcKey), error, attempt, previousErrors.get(tc.tcKey));
      outcomes.set(tc.tcKey, judged.outcome);
      if (judged.errors.length > 0) feedback.push({ tcKey: tc.tcKey, errors: judged.errors });
      if (judged.retry) {
        retry.push(tc);
        previousErrors.set(tc.tcKey, errorSetKey(judged.errors));
      }
    }
    req.trace?.attempt(group, {
      attempt,
      summary: `${requested - feedback.length} of ${requested} test bod${requested === 1 ? 'y' : 'ies'} valid`,
      errors: feedback.flatMap((item) => item.errors.map((message) => `${item.tcKey}: ${message}`)),
    });
    pending = retry;
    feedback = feedback.filter((item) => retry.some((tc) => tc.tcKey === item.tcKey));
  }
  return chunk.map((tc) => outcomes.get(tc.tcKey) as TestOutcome);
}

/**
 * Generates and validates bodies for all test cases (chunked, bounded concurrency, stable order).
 * @param {BodyGenerationRequest} req
 * @param {ChatFn} chat
 * @returns {Promise<TestOutcome[]>}
 */
export async function generateTestBodies(req: BodyGenerationRequest, chat: ChatFn): Promise<TestOutcome[]> {
  const limit = pLimit(Math.max(1, req.concurrency));
  const chunks = chunkArray(req.testCases, MAX_TCS_PER_CALL);
  const results = await Promise.all(chunks.map((chunk) => limit(() => generateChunk(req, chunk, chat))));
  return results.flat();
}
