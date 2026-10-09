'use strict';

/**
 * @fileoverview Scoped regeneration: a run that names the test cases to regenerate carries the generated code of the
 * others over. Nothing is carried over on trust — the code must still be in the spec file, belong to a test the
 * previous run generated from the same test case and prompt, and pass the same validation a new body passes against
 * the page contract rendered by this run. A test case that fails any of these is regenerated and reported.
 */

import * as crypto from 'crypto';
import { AutomationTestCaseResult } from '../../../core/types';
import { TC_OUTCOME } from '../constants';
import { AutomationTestCase } from '../contracts/automationTestCase';
import { DiscoveryProvenance, GeneratedTest } from '../validation/integrityValidator';
import { TestOutcome } from './testBodyGenerator';

const FINGERPRINT_LENGTH = 12;
const REPORTED_ERRORS = 3;

/** Why a test case's generated code is not carried over. */
export const REUSE_REFUSAL = Object.freeze({
  NO_BODY: 'its code was not found in the generated spec file',
  NOT_GENERATED: 'the previous run did not generate it',
  NO_STEP_ASSERTIONS: 'the previous run recorded no step assertions for it',
  NO_TRACE: 'discovery holds no record of its steps',
  TRACE_STATE_GONE: 'the page map migration dropped a state its recorded steps referenced',
  CHANGED: 'the test case or the generation prompt changed since it was generated',
  INVALID: 'its code no longer passes validation',
});

/** What the previous run left behind for the test cases of one spec file. */
export interface ReuseSource {
  /** Test cases to regenerate, by key. Every other test case is a candidate for reuse. */
  only: ReadonlySet<string>;
  /** Test bodies recovered from the spec file, by key. */
  bodies: Map<string, string>;
  /** The previous run's result per test case of that spec file. */
  previousResults: Map<string, AutomationTestCaseResult>;
  /** Fingerprints the previous run recorded; a test case generated before fingerprints existed has none. */
  previousFingerprints: Map<string, string>;
  /** This run's fingerprint per test case. */
  fingerprints: Map<string, string>;
  /** Keys discovery holds a trace for. Left out when discovery does not execute test steps, so no trace is expected. */
  tracedKeys?: ReadonlySet<string>;
  /** Keys whose stored trace the page map migration dropped (pageMap.migration.droppedTraces). */
  droppedTraceKeys?: ReadonlySet<string>;
  /**
   * A round inside one run (an automatic data fix, then regeneration of the affected test cases): every other result
   * is carried over as it is, generated or not, without the fingerprint and validation checks a new run applies.
   */
  carryOver?: boolean;
}

/** The verdict on one carried-over body. */
export interface ReuseValidation {
  errors: string[];
  provenance?: DiscoveryProvenance[];
}

/** Inputs for splitting test cases into reused and regenerated ones. */
export interface ReuseRequest extends ReuseSource {
  /** Test cases that can be generated in this run, in spec order. */
  testCases: AutomationTestCase[];
  /** Validates a carried-over body exactly as a newly generated one is validated. */
  validate: (tc: AutomationTestCase, test: GeneratedTest) => ReuseValidation;
}

/** How the test cases of a scoped run are split. */
export interface ReusePartition {
  /** GENERATED outcomes of the test cases whose code is carried over. */
  reused: TestOutcome[];
  /** Test cases the model writes again: the named ones and those that could not be reused. */
  regenerate: AutomationTestCase[];
  /** One warning per test case that was not named and still had to be regenerated. */
  warnings: string[];
}

/**
 * Identifies what a test was generated from: the parts of the test case the body is written and validated against,
 * and the prompt that wrote it. Labels, priority and target browsers only change how the test is rendered.
 * @param {AutomationTestCase} tc
 * @param {string} [promptFingerprint] - Fingerprint of the generation prompt of the test case's mode
 * @returns {string} First 12 hex characters of the SHA-256
 */
export function testCaseFingerprint(tc: AutomationTestCase, promptFingerprint = ''): string {
  const source = {
    title: tc.title,
    precondition: tc.precondition,
    steps: tc.steps.map((step) => ({
      index: step.index,
      keyword: step.keyword,
      action: step.action,
      expected: step.expected,
      testData: step.testData,
      data: step.data.map(({
        token, fixtureKey, envVar, unresolved,
      }) => ({
        token, fixtureKey, envVar, unresolved,
      })),
    })),
    api: tc.api,
    performance: tc.performance,
    prompt: promptFingerprint,
  };
  return crypto.createHash('sha256').update(JSON.stringify(source)).digest('hex').slice(0, FINGERPRINT_LENGTH);
}

/** The first reason the stored code cannot be considered at all, before it is validated. */
function refusal(tc: AutomationTestCase, source: ReuseSource): string | undefined {
  const previous = source.previousResults.get(tc.tcKey);
  const recorded = source.previousFingerprints.get(tc.tcKey);
  if (!source.bodies.get(tc.tcKey)) return REUSE_REFUSAL.NO_BODY;
  if (previous?.status !== TC_OUTCOME.GENERATED) return REUSE_REFUSAL.NOT_GENERATED;
  if (!previous.stepAssertions || previous.stepAssertions.length === 0) return REUSE_REFUSAL.NO_STEP_ASSERTIONS;
  if (source.droppedTraceKeys?.has(tc.tcKey)) return REUSE_REFUSAL.TRACE_STATE_GONE;
  if (source.tracedKeys && !source.tracedKeys.has(tc.tcKey)) return REUSE_REFUSAL.NO_TRACE;
  if (recorded && recorded !== source.fingerprints.get(tc.tcKey)) return REUSE_REFUSAL.CHANGED;
  return undefined;
}

/**
 * Carries a test case's result from the previous round of the same run over untouched: a generated body is reused
 * without being judged again, and a parked result keeps its gaps. Returns false when the previous round has nothing
 * for it, so it is decided as on any scoped run.
 */
function carryOverOutcome(tc: AutomationTestCase, request: ReuseRequest, partition: ReusePartition): boolean {
  const previous = request.previousResults.get(tc.tcKey);
  if (!previous) return false;
  const body = request.bodies.get(tc.tcKey);
  if (previous.status === TC_OUTCOME.GENERATED && body) {
    partition.reused.push(reusedOutcome({ tcKey: tc.tcKey, status: TC_OUTCOME.GENERATED, body, stepAssertions: previous.stepAssertions }, previous.provenance as DiscoveryProvenance[] | undefined));
    return true;
  }
  if (previous.status !== TC_OUTCOME.GENERATED) {
    partition.reused.push({
      tcKey: tc.tcKey, status: previous.status as TestOutcome['status'], missing: previous.missing as TestOutcome['missing'], attempts: 0, reused: true,
    });
    return true;
  }
  return false;
}

function reusedOutcome(test: GeneratedTest, provenance: DiscoveryProvenance[] | undefined): TestOutcome {
  return {
    tcKey: test.tcKey,
    status: 'GENERATED',
    body: test.body,
    stepAssertions: test.stepAssertions,
    attempts: 0,
    reused: true,
    ...(provenance && provenance.length > 0 ? { provenance } : {}),
  };
}

/**
 * Splits the test cases of a scoped run. A test case that is not named is reused when its stored code qualifies and
 * still validates; otherwise it joins the named ones for regeneration, with a warning that says why.
 * @param {ReuseRequest} request
 * @returns {ReusePartition}
 */
export function partitionForReuse(request: ReuseRequest): ReusePartition {
  const partition: ReusePartition = { reused: [], regenerate: [], warnings: [] };
  const refuse = (tc: AutomationTestCase, reason: string) => {
    partition.regenerate.push(tc);
    partition.warnings.push(`${tc.tcKey} could not be reused: ${reason}; regenerated`);
  };
  for (const tc of request.testCases) {
    if (request.only.has(tc.tcKey)) {
      partition.regenerate.push(tc);
      continue;
    }
    if (request.carryOver && carryOverOutcome(tc, request, partition)) continue;
    const reason = refusal(tc, request);
    if (reason) {
      refuse(tc, reason);
      continue;
    }
    const test: GeneratedTest = {
      tcKey: tc.tcKey,
      status: TC_OUTCOME.GENERATED,
      body: request.bodies.get(tc.tcKey),
      stepAssertions: request.previousResults.get(tc.tcKey)?.stepAssertions,
    };
    const { errors, provenance } = request.validate(tc, test);
    if (errors.length > 0) refuse(tc, `${REUSE_REFUSAL.INVALID} (${errors.slice(0, REPORTED_ERRORS).join(' | ')})`);
    else partition.reused.push(reusedOutcome(test, provenance));
  }
  return partition;
}

/**
 * The test cases whose steps discovery must execute on a scoped run: the named ones and every one whose stored code
 * cannot be reused whatever the page contract turns out to be. Decided before discovery, so a test case that is going
 * to be regenerated is regenerated from a fresh record of its steps.
 * @param {AutomationTestCase[]} testCases
 * @param {ReuseSource} source
 * @returns {string[]}
 */
export function keysToCrawl(testCases: AutomationTestCase[], source: ReuseSource): string[] {
  return partitionForReuse({ ...source, testCases, validate: () => ({ errors: [] }) }).regenerate.map((tc) => tc.tcKey);
}
