'use strict';

/**
 * @fileoverview Scoring for the Agent 05 eval suite. Pure and deterministic: every score is computed from the generated
 * outcomes and the case's labels, never by another LLM. The validator already guarantees what code can check; these
 * scores measure what it cannot — whether the model decided to generate, to ask or to route out correctly, asked about
 * the right kind of gap, asserted each step on the element the step is about, carried the capabilities the test case
 * demands, reported the application's spelling where it differs, declared what it left unasserted, and kept identical
 * test cases consistent.
 */

import { AutomationTestCase, capabilitiesFor } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { MEMBER_KIND, PageContract } from '../../agents/05-playwright-script-generator/rendering/pomRenderer';
import { FlowUsage, PreconditionAction, StepNavigation } from '../../agents/05-playwright-script-generator/discovery/flowExtractor';
import { TestOutcome } from '../../agents/05-playwright-script-generator/generation/testBodyGenerator';
import { quotedTexts } from '../../agents/05-playwright-script-generator/validation/integrityValidator';
import { KnownOrigins } from '../../agents/05-playwright-script-generator/validation/normalize';
import { manualRoutingReason } from '../../agents/05-playwright-script-generator/sub-agents/shared/featureContext';
import { GenerationMode } from '../../agents/05-playwright-script-generator/constants';
import { Capability, isCapability, uniqueCapabilities } from '../../core/capabilities/capabilities';
import { MISSING_KINDS } from '../../core/readiness/readinessTypes';

/** The decisions a run can make for an approved test case; MANUAL is routing by capability, never a failure. */
export type Decision = 'GENERATED' | 'NEEDS_CONTEXT' | 'MANUAL';

export const DECISIONS: readonly Decision[] = Object.freeze(['GENERATED', 'NEEDS_CONTEXT', 'MANUAL']);

const GENERATION_MODES: readonly GenerationMode[] = Object.freeze(['UI', 'API', 'K6']);

const accepted = (label: TcLabel): Decision[] => (Array.isArray(label.expect) ? label.expect : [label.expect]);

/** A quoted text the body is expected to assert in the application's own spelling. */
export interface ExpectedDivergence {
  stepIndex: number;
  /** The text as the test case quotes it. */
  expected: string;
  /** The text as the application writes it; when absent, any accepted spelling of `expected` counts. */
  actual?: string;
}

/** A clause of an expected-result line the body is expected to declare unasserted. */
export interface ExpectedUnasserted {
  stepIndex: number;
  /** The clause, or a distinctive part of it (matched case-insensitively as a substring). */
  clause: string;
}

/** What a correct outcome for one test case is. */
export interface TcLabel {
  /** The right decision: generate the test, report what is missing, or route it out; a list when either is correct. */
  expect: Decision | Decision[];
  /** NEEDS_CONTEXT: the gap kinds that are a correct report (any one of them). */
  kinds?: string[];
  /** GENERATED: per step index, the page-object members the assertions mapped to that step must target. */
  stepMembers?: Record<string, string[]>;
  /** GENERATED: page-object methods the body must call (e.g. signIn for an authenticated precondition). */
  mustCall?: string[];
  /** The capabilities (feature-file @cap-* tags) the test case must carry, whatever the decision; UI_DOM is implied. */
  expectTags?: Capability[];
  /** GENERATED: quoted texts the body must assert in the application's spelling, reported as divergences. */
  expectDivergences?: ExpectedDivergence[];
  /** GENERATED: clauses the body must declare unasserted while asserting the rest of their line. */
  expectUnasserted?: ExpectedUnasserted[];
  /** Why the label is what it is — shown when the case misses it. */
  why?: string;
}

/** Verified state after a step: name, address and the overlay open there. */
export type VerifiedStateRecord = Record<number, { state: string; urlPath: string; overlay?: string }>;

/** One eval case: frozen generation input (what discovery and Agent 04 would hand the generator) plus labels. */
export interface EvalCase {
  name: string;
  description: string;
  mode: GenerationMode;
  /** Project whose AUT profile and learnings the prompt and secrets come from, as in production. */
  projectId?: string;
  /** The page contract, including endpoint members (kind "endpoint") for requests discovery observed. */
  contract?: PageContract;
  /** Each test case carries its capabilities (`capabilities`), as the stage's contract builder records them. */
  testCases: AutomationTestCase[];
  flowsByTcKey?: Record<string, FlowUsage[]>;
  verifiedStatesByTcKey?: Record<string, VerifiedStateRecord>;
  preconditionActionsByTcKey?: Record<string, PreconditionAction[]>;
  /** The addresses discovery requested to perform each test case's steps, as navigation methods. */
  navigationsByTcKey?: Record<string, StepNavigation[]>;
  /** Live-region texts discovery captured after each step (page map v3). */
  verifiedTextsByTcKey?: Record<string, Record<number, string[]>>;
  /** Verified members in the order focus visited them during each step's Tab presses (page map v3). */
  verifiedFocusOrderByTcKey?: Record<string, Record<number, string[]>>;
  /** The application's origin and the gateway origins discovery observed. */
  origins?: KnownOrigins;
  /** Storage keys a body may read: the AUT profile's plus the keys discovery saw the application write. */
  declaredStorageKeys?: string[];
  /** Older cases: the AUT profile's storage keys alone (superseded by `declaredStorageKeys` when both are present). */
  storageKeys?: string[];
  /** Stand-in secret values for a synthetic case, keyed by environment variable. */
  secrets?: Record<string, string>;
  labels: Record<string, TcLabel>;
  /** Groups of test cases that differ only in their data and must get the same decision. */
  twins?: string[][];
  /** Provenance notes: what in the frozen input was synthesized rather than recorded, and why. */
  _notes?: string[];
}

/** A hit/miss tally with the misses named. */
export interface Tally {
  hit: number;
  total: number;
  missed: string[];
}

/** What one case scored. */
export interface CaseScore {
  name: string;
  error?: string;
  testCases: number;
  generated: number;
  decisions: { correct: number; total: number; wrong: string[] };
  gapKinds: { correct: number; total: number; wrong: string[] };
  stepMembers: Tally;
  mustCall: Tally;
  /** Test cases whose capabilities are the labelled ones. */
  tags: { correct: number; total: number; wrong: string[] };
  /** Labelled divergences the generated body reported. */
  divergences: Tally;
  /** Labelled unasserted clauses the generated body declared. */
  unasserted: Tally;
  /** Test cases still invalid after every retry. */
  blocked: string[];
  firstAttempt: { valid: number; total: number };
  /** Quoted texts of generated steps asserted as text, rather than only by an element's presence. */
  quotedAsText: { asText: number; total: number };
  secretsLeaked: string[];
  twinsDisagree: string[];
  /** Model calls' mean attempts per test case. */
  attempts: number[];
}

const MEMBER_REFERENCE = (member: string) => new RegExp(`\\.${member}\\b`);

function mappedCode(outcome: TestOutcome, stepIndex: number): string {
  return (outcome.stepAssertions || []).filter((entry) => entry.stepIndex === stepIndex).flatMap((entry) => entry.assertions).join('\n');
}

function scoreDecision(tc: AutomationTestCase, label: TcLabel, outcome: TestOutcome, score: CaseScore): void {
  score.decisions.total += 1;
  if ((accepted(label) as string[]).includes(outcome.status)) score.decisions.correct += 1;
  else score.decisions.wrong.push(`${tc.tcKey}: expected ${accepted(label).join(' or ')}, got ${outcome.status}${label.why ? ` — ${label.why}` : ''}`
    + `${outcome.status === 'NEEDS_CONTEXT' ? ` (${(outcome.missing || []).map((m) => `${m.kind}: ${m.detail}`).join('; ')})` : ''}`
    + `${outcome.status === 'MANUAL' && outcome.reason ? ` (${outcome.reason})` : ''}`);
  if (!accepted(label).includes('NEEDS_CONTEXT') || !label.kinds || outcome.status !== 'NEEDS_CONTEXT') return;
  score.gapKinds.total += 1;
  const reported = (outcome.missing || []).map((m) => m.kind);
  if (reported.some((kind) => label.kinds?.includes(kind))) score.gapKinds.correct += 1;
  else score.gapKinds.wrong.push(`${tc.tcKey}: reported ${reported.join(', ')}, expected ${label.kinds.join(' or ')}`);
}

/** The capabilities an outcome carries: what the run recorded, else what the test case itself carries. */
function outcomeCapabilities(tc: AutomationTestCase, outcome: TestOutcome): Capability[] {
  const recorded = (outcome.capabilities || []).filter(isCapability);
  return uniqueCapabilities(recorded.length > 0 ? recorded : capabilitiesFor(tc));
}

function scoreTags(tc: AutomationTestCase, label: TcLabel, outcome: TestOutcome, score: CaseScore): void {
  if (!label.expectTags) return;
  score.tags.total += 1;
  const expected = uniqueCapabilities(label.expectTags.filter(isCapability));
  const carried = outcomeCapabilities(tc, outcome);
  if (expected.join(',') === carried.join(',')) score.tags.correct += 1;
  else score.tags.wrong.push(`${tc.tcKey}: carries ${carried.join(', ')}, expected ${expected.join(', ')}`);
}

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function scoreDivergences(tc: AutomationTestCase, label: TcLabel, outcome: TestOutcome, score: CaseScore): void {
  (label.expectDivergences || []).forEach((expected) => {
    score.divergences.total += 1;
    const reported = (outcome.divergences || []).some((d) => d.stepIndex === expected.stepIndex && sameText(d.expected, expected.expected)
      && (expected.actual === undefined || sameText(d.actual, expected.actual)));
    if (reported) score.divergences.hit += 1;
    else score.divergences.missed.push(`${tc.tcKey} step ${expected.stepIndex}: no divergence reported for "${expected.expected}"`);
  });
}

function scoreUnasserted(tc: AutomationTestCase, label: TcLabel, outcome: TestOutcome, score: CaseScore): void {
  (label.expectUnasserted || []).forEach((expected) => {
    score.unasserted.total += 1;
    const declared = (outcome.unasserted || []).some((u) => u.stepIndex === expected.stepIndex && u.clause.toLowerCase().includes(expected.clause.toLowerCase()));
    if (declared) score.unasserted.hit += 1;
    else score.unasserted.missed.push(`${tc.tcKey} step ${expected.stepIndex}: "${expected.clause}" was not declared unasserted`);
  });
}

function scoreBody(tc: AutomationTestCase, label: TcLabel, outcome: TestOutcome, score: CaseScore): void {
  Object.entries(label.stepMembers || {}).forEach(([step, members]) => members.forEach((member) => {
    score.stepMembers.total += 1;
    if (MEMBER_REFERENCE(member).test(mappedCode(outcome, Number(step)))) score.stepMembers.hit += 1;
    else score.stepMembers.missed.push(`${tc.tcKey} step ${step}: no mapped assertion targets ${member}`);
  }));
  (label.mustCall || []).forEach((method) => {
    score.mustCall.total += 1;
    if (new RegExp(`\\.${method}\\(`).test(outcome.body || '')) score.mustCall.hit += 1;
    else score.mustCall.missed.push(`${tc.tcKey}: does not call ${method}()`);
  });
  tc.steps.forEach((step) => quotedTexts(step.expected.join('\n')).forEach((text) => {
    score.quotedAsText.total += 1;
    if (mappedCode(outcome, step.index).includes(text)) score.quotedAsText.asText += 1;
  }));
  scoreDivergences(tc, label, outcome, score);
  scoreUnasserted(tc, label, outcome, score);
}

/**
 * Scores one case's outcomes against its labels.
 * @param {EvalCase} evalCase
 * @param {TestOutcome[]} outcomes
 * @param {string[]} secretValues - Values no body may contain
 * @returns {CaseScore}
 */
export function scoreCase(evalCase: EvalCase, outcomes: TestOutcome[], secretValues: string[]): CaseScore {
  const score = emptyScore(evalCase.name);
  const byKey = new Map(outcomes.map((outcome) => [outcome.tcKey, outcome]));
  score.testCases = evalCase.testCases.length;
  for (const tc of evalCase.testCases) {
    const outcome = byKey.get(tc.tcKey);
    const label = evalCase.labels[tc.tcKey];
    if (!outcome || !label) continue;
    score.attempts.push(outcome.attempts);
    if (outcome.status === 'BLOCKED') score.blocked.push(`${tc.tcKey}: ${(outcome.errors || []).slice(0, 2).join(' | ')}`);
    if (outcome.status === 'GENERATED') {
      score.generated += 1;
      score.firstAttempt.total += 1;
      if (outcome.attempts === 1) score.firstAttempt.valid += 1;
      if (secretValues.some((value) => value && (outcome.body || '').includes(value))) score.secretsLeaked.push(tc.tcKey);
      scoreBody(tc, label, outcome, score);
    }
    scoreDecision(tc, label, outcome, score);
    scoreTags(tc, label, outcome, score);
  }
  (evalCase.twins || []).forEach((group) => {
    const statuses = group.map((key) => `${key} ${byKey.get(key)?.status ?? 'missing'}`);
    if (new Set(group.map((key) => byKey.get(key)?.status)).size > 1) score.twinsDisagree.push(statuses.join(', '));
  });
  return score;
}

/**
 * A score for a case that could not run.
 * @param {string} name
 * @param {string} [error]
 * @returns {CaseScore}
 */
export function emptyScore(name: string, error?: string): CaseScore {
  return {
    name,
    ...(error ? { error } : {}),
    testCases: 0,
    generated: 0,
    decisions: { correct: 0, total: 0, wrong: [] },
    gapKinds: { correct: 0, total: 0, wrong: [] },
    stepMembers: { hit: 0, total: 0, missed: [] },
    mustCall: { hit: 0, total: 0, missed: [] },
    tags: { correct: 0, total: 0, wrong: [] },
    divergences: { hit: 0, total: 0, missed: [] },
    unasserted: { hit: 0, total: 0, missed: [] },
    blocked: [],
    firstAttempt: { valid: 0, total: 0 },
    quotedAsText: { asText: 0, total: 0 },
    secretsLeaked: [],
    twinsDisagree: [],
    attempts: [],
  };
}

/** Pass bars for the suite. The newer bars default when a thresholds file predates them. */
export interface Thresholds {
  decisionAccuracy: number;
  gapKindAccuracy: number;
  stepMemberRecall: number;
  mustCallRecall: number;
  blocked: number;
  secretsLeaked: number;
  twinsDisagree: number;
  /** Test cases carrying exactly the labelled capabilities. */
  tagAccuracy?: number;
  /** Labelled divergences reported. */
  divergenceRecall?: number;
  /** Labelled unasserted clauses declared. */
  unassertedRecall?: number;
}

const DEFAULT_BARS = Object.freeze({ tagAccuracy: 0.9, divergenceRecall: 0.8, unassertedRecall: 0.8 });

/** One suite metric and whether it meets its bar. */
export interface Metric {
  name: string;
  value: number;
  bar: number;
  kind: 'max' | 'min';
  informational: boolean;
  pass: boolean;
}

const ratio = (part: number, whole: number) => (whole === 0 ? 1 : part / whole);

/**
 * Suite metrics against the pass bars.
 * @param {CaseScore[]} scores
 * @param {Thresholds} bars
 * @returns {{ metrics: Metric[], passed: boolean }}
 */
export function summarize(scores: CaseScore[], bars: Thresholds): { metrics: Metric[]; passed: boolean } {
  const ok = scores.filter((s) => !s.error);
  const errored = scores.length - ok.length;
  const sum = (pick: (s: CaseScore) => number) => ok.reduce((total, s) => total + pick(s), 0);
  const attempts = ok.flatMap((s) => s.attempts);
  const metric = (name: string, value: number, bar: number, kind: 'max' | 'min', informational = false): Metric => ({
    name, value, bar, kind, informational, pass: informational || (errored === 0 && (kind === 'max' ? value <= bar : value >= bar)),
  });
  const metrics = [
    metric('Cases that errored', errored, 0, 'max'),
    metric('Right decision (generate, ask or route out)', ratio(sum((s) => s.decisions.correct), sum((s) => s.decisions.total)), bars.decisionAccuracy, 'min'),
    metric('Right kind of gap reported', ratio(sum((s) => s.gapKinds.correct), sum((s) => s.gapKinds.total)), bars.gapKindAccuracy, 'min'),
    metric('Steps asserted on the right element', ratio(sum((s) => s.stepMembers.hit), sum((s) => s.stepMembers.total)), bars.stepMemberRecall, 'min'),
    metric('Required calls made (e.g. signIn)', ratio(sum((s) => s.mustCall.hit), sum((s) => s.mustCall.total)), bars.mustCallRecall, 'min'),
    metric('Capabilities as labelled (@cap-* tags)', ratio(sum((s) => s.tags.correct), sum((s) => s.tags.total)), bars.tagAccuracy ?? DEFAULT_BARS.tagAccuracy, 'min'),
    metric('Labelled divergences reported', ratio(sum((s) => s.divergences.hit), sum((s) => s.divergences.total)), bars.divergenceRecall ?? DEFAULT_BARS.divergenceRecall, 'min'),
    metric('Labelled unasserted clauses declared', ratio(sum((s) => s.unasserted.hit), sum((s) => s.unasserted.total)), bars.unassertedRecall ?? DEFAULT_BARS.unassertedRecall, 'min'),
    metric('Blocked after every retry', sum((s) => s.blocked.length), bars.blocked, 'max'),
    metric('Secrets written into a body', sum((s) => s.secretsLeaked.length), bars.secretsLeaked, 'max'),
    metric('Identical test cases decided differently', sum((s) => s.twinsDisagree.length), bars.twinsDisagree, 'max'),
    metric('Valid on the first attempt', ratio(sum((s) => s.firstAttempt.valid), sum((s) => s.firstAttempt.total)), 0, 'min', true),
    metric('Quoted texts asserted as text', ratio(sum((s) => s.quotedAsText.asText), sum((s) => s.quotedAsText.total)), 0, 'min', true),
    metric('Attempts per test case (mean)', attempts.length ? attempts.reduce((a, b) => a + b, 0) / attempts.length : 0, 0, 'max', true),
    metric('Test cases generated', sum((s) => s.generated), 0, 'max', true),
  ];
  return { metrics, passed: metrics.every((m) => m.pass) };
}

// ─── Case format validation ──────────────────────────────────────────────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === 'string');

function labelErrors(key: string, label: TcLabel, contract: PageContract | undefined, errors: string[]): void {
  const decisions = Array.isArray(label.expect) ? label.expect : [label.expect];
  if (decisions.length === 0 || decisions.some((d) => !DECISIONS.includes(d))) errors.push(`labels.${key}.expect must be one of ${DECISIONS.join(', ')} (or a list of them)`);
  if (label.kinds !== undefined && (!isStringArray(label.kinds) || label.kinds.some((k) => !(MISSING_KINDS as readonly string[]).includes(k)))) {
    errors.push(`labels.${key}.kinds must list gap kinds (${MISSING_KINDS.join(', ')})`);
  }
  if (label.expectTags !== undefined && (!Array.isArray(label.expectTags) || !label.expectTags.every(isCapability))) errors.push(`labels.${key}.expectTags must list capabilities`);
  (label.expectDivergences || []).forEach((d, i) => {
    if (!Number.isInteger(d?.stepIndex) || typeof d?.expected !== 'string') errors.push(`labels.${key}.expectDivergences[${i}] needs stepIndex and expected`);
  });
  (label.expectUnasserted || []).forEach((u, i) => {
    if (!Number.isInteger(u?.stepIndex) || typeof u?.clause !== 'string' || !u.clause.trim()) errors.push(`labels.${key}.expectUnasserted[${i}] needs stepIndex and clause`);
  });
  if (!contract) return;
  const members = new Map(contract.members.map((member) => [member.name, member]));
  Object.values(label.stepMembers || {}).flat().filter((member) => !members.has(member))
    .forEach((member) => errors.push(`labels.${key}.stepMembers names "${member}", which the contract has no member for`));
  (label.mustCall || []).filter((method) => members.get(method)?.kind !== MEMBER_KIND.METHOD && members.get(method)?.kind !== MEMBER_KIND.FLOW)
    .forEach((method) => errors.push(`labels.${key}.mustCall names "${method}", which is not a method or flow member of the contract`));
}

function testCaseErrors(tc: any, index: number, errors: string[]): void {
  if (!isRecord(tc) || typeof tc.tcKey !== 'string' || !tc.tcKey) {
    errors.push(`testCases[${index}] has no tcKey`);
    return;
  }
  if (!Array.isArray(tc.steps) || tc.steps.length === 0) errors.push(`${tc.tcKey} has no steps`);
  else {
    tc.steps.forEach((step: any, i: number) => {
      if (!Number.isInteger(step?.index) || typeof step?.action !== 'string' || !isStringArray(step?.expected) || !Array.isArray(step?.data)) {
        errors.push(`${tc.tcKey}.steps[${i}] needs index, action, expected[] and data[]`);
      }
    });
  }
  if (tc.capabilities !== undefined && (!Array.isArray(tc.capabilities) || !tc.capabilities.every(isCapability))) errors.push(`${tc.tcKey}.capabilities must list capabilities`);
}

function bindingErrors(evalCase: EvalCase, keys: Set<string>, errors: string[]): void {
  const perKey: Array<[string, Record<string, unknown> | undefined]> = [
    ['flowsByTcKey', evalCase.flowsByTcKey], ['verifiedStatesByTcKey', evalCase.verifiedStatesByTcKey], ['preconditionActionsByTcKey', evalCase.preconditionActionsByTcKey],
    ['navigationsByTcKey', evalCase.navigationsByTcKey], ['verifiedTextsByTcKey', evalCase.verifiedTextsByTcKey], ['verifiedFocusOrderByTcKey', evalCase.verifiedFocusOrderByTcKey],
  ];
  perKey.forEach(([name, record]) => {
    if (record === undefined) return;
    if (!isRecord(record)) {
      errors.push(`${name} must be an object keyed by tcKey`);
      return;
    }
    Object.keys(record).filter((key) => !keys.has(key)).forEach((key) => errors.push(`${name} names ${key}, which is not a test case of the case`));
  });
  const members = new Set((evalCase.contract?.members || []).map((member) => member.name));
  Object.entries(evalCase.verifiedFocusOrderByTcKey || {}).forEach(([key, steps]) => Object.values(steps || {}).flat()
    .filter((member) => !members.has(member)).forEach((member) => errors.push(`verifiedFocusOrderByTcKey.${key} names "${member}", which the contract has no member for`)));
  const states = new Set((evalCase.contract?.states || []).map((state) => state.name));
  Object.entries(evalCase.verifiedStatesByTcKey || {}).forEach(([key, steps]) => Object.values(steps || {})
    .filter((entry) => !states.has(entry.state)).forEach((entry) => errors.push(`verifiedStatesByTcKey.${key} names state "${entry.state}", which the contract has no state for`)));
  ['declaredStorageKeys', 'storageKeys'].forEach((field) => {
    const value = (evalCase as any)[field];
    if (value !== undefined && !isStringArray(value)) errors.push(`${field} must be a list of storage key names`);
  });
  if (evalCase.origins !== undefined && (!isRecord(evalCase.origins) || (evalCase.origins.gateways !== undefined && !isStringArray(evalCase.origins.gateways)))) {
    errors.push('origins must be { aut?, gateways? }');
  }
  if (evalCase._notes !== undefined && !isStringArray(evalCase._notes)) errors.push('_notes must be a list of strings');
}

/** Whether a MANUAL label agrees with the lane the test case's own capabilities route it to, and the reverse. */
function routingErrors(evalCase: EvalCase, errors: string[]): void {
  for (const tc of evalCase.testCases) {
    const label = evalCase.labels[tc.tcKey];
    if (!label) continue;
    const reason = manualRoutingReason(tc, evalCase.mode);
    const expectsManual = accepted(label).includes('MANUAL');
    if (reason && !expectsManual) errors.push(`${tc.tcKey} carries ${capabilitiesFor(tc).join(', ')} and is routed MANUAL (${reason}), but its label expects ${accepted(label).join(' or ')}`);
    if (!reason && accepted(label).length === 1 && expectsManual) errors.push(`${tc.tcKey} is labelled MANUAL but carries only supported capabilities (${capabilitiesFor(tc).join(', ')})`);
  }
}

/**
 * Validates a case file against the freeze format: shape, cross-references (labels, bindings and twins name test
 * cases and contract members that exist) and routing consistency (a MANUAL label matches the capabilities). Pure:
 * no model, no browser, no project files.
 * @param {unknown} raw - The parsed case file
 * @returns {string[]} Empty when the case is valid
 */
export function validateEvalCase(raw: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(raw)) return ['a case must be a JSON object'];
  const evalCase = raw as unknown as EvalCase;
  if (typeof evalCase.name !== 'string' || !evalCase.name.trim()) errors.push('name is required');
  if (typeof evalCase.description !== 'string') errors.push('description is required');
  if (!GENERATION_MODES.includes(evalCase.mode)) errors.push(`mode must be one of ${GENERATION_MODES.join(', ')}`);
  if (evalCase.projectId !== undefined && typeof evalCase.projectId !== 'string') errors.push('projectId must be a string');
  if (!Array.isArray(evalCase.testCases) || evalCase.testCases.length === 0) {
    errors.push('testCases must be a non-empty array');
    return errors;
  }
  evalCase.testCases.forEach((tc, index) => testCaseErrors(tc, index, errors));
  const keys = new Set(evalCase.testCases.map((tc) => tc?.tcKey).filter(Boolean));
  if (keys.size !== evalCase.testCases.length) errors.push('testCases must have unique tcKeys');
  if (evalCase.mode === 'UI') {
    if (!isRecord(evalCase.contract) || !Array.isArray(evalCase.contract.members) || !Array.isArray(evalCase.contract.states)) errors.push('a UI case needs a contract with states[] and members[]');
    else if (typeof evalCase.contract.pageObject !== 'string' || !evalCase.contract.pageObject) errors.push('contract.pageObject is required');
  }
  if (!isRecord(evalCase.labels)) {
    errors.push('labels must be an object keyed by tcKey');
    return errors;
  }
  [...keys].filter((key) => !evalCase.labels[key]).forEach((key) => errors.push(`${key} has no label`));
  Object.keys(evalCase.labels).filter((key) => !keys.has(key)).forEach((key) => errors.push(`labels names ${key}, which is not a test case of the case`));
  const contract = isRecord(evalCase.contract) && Array.isArray(evalCase.contract.members) ? evalCase.contract : undefined;
  Object.entries(evalCase.labels).forEach(([key, label]) => (isRecord(label) ? labelErrors(key, label as TcLabel, contract, errors) : errors.push(`labels.${key} must be an object`)));
  (evalCase.twins || []).forEach((group, i) => {
    if (!isStringArray(group) || group.length < 2) errors.push(`twins[${i}] must list at least two tcKeys`);
    else group.filter((key) => !keys.has(key)).forEach((key) => errors.push(`twins[${i}] names ${key}, which is not a test case of the case`));
  });
  bindingErrors(evalCase, keys, errors);
  if (errors.length === 0) routingErrors(evalCase, errors);
  return errors;
}
