'use strict';

/**
 * @fileoverview Scoring for the Agent 05 eval suite. Pure and deterministic: every score is computed from the generated
 * outcomes and the case's labels, never by another LLM. The validator already guarantees what code can check; these
 * scores measure what it cannot — whether the model decided to generate or to ask correctly, asked about the right kind
 * of gap, asserted each step on the element the step is about, and kept identical test cases consistent.
 */

import { AutomationTestCase } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { PageContract } from '../../agents/05-playwright-script-generator/rendering/pomRenderer';
import { FlowUsage, PreconditionAction } from '../../agents/05-playwright-script-generator/discovery/flowExtractor';
import { TestOutcome } from '../../agents/05-playwright-script-generator/generation/testBodyGenerator';
import { quotedTexts } from '../../agents/05-playwright-script-generator/validation/integrityValidator';
import { GenerationMode } from '../../agents/05-playwright-script-generator/constants';

type Decision = 'GENERATED' | 'NEEDS_CONTEXT';

const accepted = (label: TcLabel): Decision[] => (Array.isArray(label.expect) ? label.expect : [label.expect]);

/** What a correct outcome for one test case is. */
export interface TcLabel {
  /** The right decision: generate the test, or report what is missing; a list when either is a correct answer. */
  expect: Decision | Decision[];
  /** NEEDS_CONTEXT: the gap kinds that are a correct report (any one of them). */
  kinds?: string[];
  /** GENERATED: per step index, the page-object members the assertions mapped to that step must target. */
  stepMembers?: Record<string, string[]>;
  /** GENERATED: page-object methods the body must call (e.g. signIn for an authenticated precondition). */
  mustCall?: string[];
  /** Why the label is what it is — shown when the case misses it. */
  why?: string;
}

/** One eval case: frozen generation input (what discovery and Agent 04 would hand the generator) plus labels. */
export interface EvalCase {
  name: string;
  description: string;
  mode: GenerationMode;
  /** Project whose AUT profile and learnings the prompt and secrets come from, as in production. */
  projectId?: string;
  contract?: PageContract;
  testCases: AutomationTestCase[];
  flowsByTcKey?: Record<string, FlowUsage[]>;
  verifiedStatesByTcKey?: Record<string, Record<number, { state: string; urlPath: string; overlay?: string }>>;
  preconditionActionsByTcKey?: Record<string, PreconditionAction[]>;
  storageKeys?: string[];
  /** Stand-in secret values for a synthetic case, keyed by environment variable. */
  secrets?: Record<string, string>;
  labels: Record<string, TcLabel>;
  /** Groups of test cases that differ only in their data and must get the same decision. */
  twins?: string[][];
}

/** What one case scored. */
export interface CaseScore {
  name: string;
  error?: string;
  testCases: number;
  generated: number;
  decisions: { correct: number; total: number; wrong: string[] };
  gapKinds: { correct: number; total: number; wrong: string[] };
  stepMembers: { hit: number; total: number; missed: string[] };
  mustCall: { hit: number; total: number; missed: string[] };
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
    + `${outcome.status === 'NEEDS_CONTEXT' ? ` (${(outcome.missing || []).map((m) => `${m.kind}: ${m.detail}`).join('; ')})` : ''}`);
  if (!accepted(label).includes('NEEDS_CONTEXT') || !label.kinds || outcome.status !== 'NEEDS_CONTEXT') return;
  score.gapKinds.total += 1;
  const reported = (outcome.missing || []).map((m) => m.kind);
  if (reported.some((kind) => label.kinds?.includes(kind))) score.gapKinds.correct += 1;
  else score.gapKinds.wrong.push(`${tc.tcKey}: reported ${reported.join(', ')}, expected ${label.kinds.join(' or ')}`);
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
    blocked: [],
    firstAttempt: { valid: 0, total: 0 },
    quotedAsText: { asText: 0, total: 0 },
    secretsLeaked: [],
    twinsDisagree: [],
    attempts: [],
  };
}

/** Pass bars for the suite. */
export interface Thresholds {
  decisionAccuracy: number;
  gapKindAccuracy: number;
  stepMemberRecall: number;
  mustCallRecall: number;
  blocked: number;
  secretsLeaked: number;
  twinsDisagree: number;
}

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
    metric('Right decision (generate vs ask)', ratio(sum((s) => s.decisions.correct), sum((s) => s.decisions.total)), bars.decisionAccuracy, 'min'),
    metric('Right kind of gap reported', ratio(sum((s) => s.gapKinds.correct), sum((s) => s.gapKinds.total)), bars.gapKindAccuracy, 'min'),
    metric('Steps asserted on the right element', ratio(sum((s) => s.stepMembers.hit), sum((s) => s.stepMembers.total)), bars.stepMemberRecall, 'min'),
    metric('Required calls made (e.g. signIn)', ratio(sum((s) => s.mustCall.hit), sum((s) => s.mustCall.total)), bars.mustCallRecall, 'min'),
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
