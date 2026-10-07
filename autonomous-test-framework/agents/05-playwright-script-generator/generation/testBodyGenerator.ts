'use strict';

/**
 * @fileoverview Generates test bodies with the LLM (JSON output), validates each entry fail-closed and retries
 * only the invalid test cases with their exact errors. A test case that is still invalid after the retries is
 * BLOCKED and never written as code.
 */

import pLimit from 'p-limit';
import * as recast from 'recast';
import { parseTypeScript } from '../../../core/automation-reviewer/ReviewRules';
import { GenerationMode, MAX_TCS_PER_CALL } from '../constants';
import { ChatFn, ChatMessage } from '../types';
import { AutomationTestCase } from '../contracts/automationTestCase';
import { MissingItem } from '../../../core/readiness/readinessTypes';
import { PageContract } from '../rendering/pomRenderer';
import {
  DiscoveryProvenance, GeneratedTest, StepAssertionMap, ValidationContext, discoveryProvenance, validateGeneratedTest,
} from '../validation/integrityValidator';
import { FlowUsage, PreconditionAction, StepNavigation } from '../discovery/flowExtractor';
import { chunkArray, parseJsonObject } from '../sub-agents/shared/generation-utils';
import { TraceRecorder, traceLabel } from '../../../core/llm/stagePromptTrace';

/** One gap as the model reported it; the names it gives for what is missing are kept when it gives any. */
function toMissingItem(raw: any): MissingItem {
  const names = Array.isArray(raw?.names) ? [...new Set(raw.names.map((name: unknown) => String(name ?? '').trim()).filter(Boolean))] as string[] : [];
  return { kind: raw?.kind, detail: String(raw?.detail ?? ''), ...(names.length > 0 ? { names } : {}) };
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
  /** Credential environment variables and their values: a body may never contain one of the values as a literal. */
  secrets?: Array<{ name: string; value: string }>;
  /** Records each chunk and its validation attempts for the prompt trace (optional). */
  trace?: TraceRecorder;
}

/** Final outcome for one test case. */
export interface TestOutcome {
  tcKey: string;
  status: 'GENERATED' | 'NEEDS_CONTEXT' | 'BLOCKED';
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
    declaredStorageKeys: req.storageKeys && req.storageKeys.length > 0 ? req.storageKeys : undefined,
    testCases: testCases.map((tc) => ({
      ...tc,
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
    })),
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

function toOutcome(entry: GeneratedTest, attempts: number, provenance: DiscoveryProvenance[]): TestOutcome {
  if (entry.status !== 'GENERATED') {
    return {
      tcKey: entry.tcKey, status: 'NEEDS_CONTEXT', missing: entry.missing, attempts,
    };
  }
  return {
    tcKey: entry.tcKey, status: 'GENERATED', body: entry.body, stepAssertions: entry.stepAssertions, attempts, ...(provenance.length > 0 ? { provenance } : {}),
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
  req: Pick<BodyGenerationRequest, 'mode' | 'contract' | 'renderHarness' | 'flowsByTcKey' | 'verifiedStatesByTcKey' | 'preconditionActionsByTcKey' | 'navigationsByTcKey' | 'secrets' | 'storageKeys'>,
  tc: AutomationTestCase,
  entry: GeneratedTest | undefined,
): ValidationContext {
  return {
    mode: req.mode,
    tc,
    contract: req.contract,
    harness: entry?.status === 'GENERATED' && entry.body ? req.renderHarness(tc, entry.body) : '',
    flows: req.flowsByTcKey?.get(tc.tcKey),
    verifiedStates: req.verifiedStatesByTcKey?.get(tc.tcKey),
    preconditionActions: req.preconditionActionsByTcKey?.get(tc.tcKey),
    navigations: req.navigationsByTcKey?.get(tc.tcKey),
    secrets: req.secrets,
    storageKeys: req.storageKeys,
  };
}

async function generateChunk(req: BodyGenerationRequest, chunk: AutomationTestCase[], chat: ChatFn): Promise<TestOutcome[]> {
  const outcomes = new Map<string, TestOutcome>();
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
      const entry = entries.get(tc.tcKey);
      const ctx = validationContextFor(req, tc, entry);
      const errors = entry ? validateGeneratedTest(entry, ctx) : [error || `No entry was returned for ${tc.tcKey}.`];
      if (entry && errors.length === 0) {
        outcomes.set(tc.tcKey, toOutcome(entry, attempt, discoveryProvenance(entry, ctx)));
      } else {
        retry.push(tc);
        feedback.push({ tcKey: tc.tcKey, errors });
        outcomes.set(tc.tcKey, {
          tcKey: tc.tcKey, status: 'BLOCKED', errors, attempts: attempt,
        });
      }
    }
    req.trace?.attempt(group, {
      attempt,
      summary: `${requested - retry.length} of ${requested} test bod${requested === 1 ? 'y' : 'ies'} valid`,
      errors: feedback.flatMap((item) => item.errors.map((message) => `${item.tcKey}: ${message}`)),
    });
    pending = retry;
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
