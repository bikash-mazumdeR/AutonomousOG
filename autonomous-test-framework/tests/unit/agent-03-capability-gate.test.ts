/**
 * @fileoverview Unit tests for Agent 03's capability gate: the verdict (union of tags and wording, disagreement lines),
 * routing to MANUAL/API/UI with reasons and labels, the human override, the invalid-sign-in profile flag, the
 * readiness hold skipping manual test cases, the supported-capability exception of the UNASSERTABLE rule, and the
 * manual bucket of coverageAfterReview.
 */

import { stateDb } from '../../core/state-manager/Database';
import { ClarificationStore } from '../../core/clarifications/ClarificationStore';
import {
  assessCapabilities, criteriaObservabilityOf, routeByCapability, SUPPORTED_CAPABILITY_KEYS,
} from '../../agents/03-test-case-reviewer/readiness/capabilityGate';
import { holdUnreadyTestCases } from '../../agents/03-test-case-reviewer/readiness/holdReview';
import { assessReadiness } from '../../core/readiness/readinessRules';
import { READINESS_PHASE, ReadinessContext } from '../../core/readiness/readinessTypes';
import { coverageAfterReview } from '../../core/requirements/conformance';

jest.mock('p-retry', () => ({ __esModule: true, default: jest.fn(), AbortError: class extends Error {} }), { virtual: true });

const PROJECT = `test-unit-capability-gate-${Date.now()}`;

afterAll(() => {
  stateDb.prepare('DELETE FROM project_clarifications WHERE project_id LIKE ?').run(`${PROJECT}%`);
});

const given = { keyword: 'Given', description: 'the user is on the sign-in page', testData: '', expectedResult: 'The sign-in form is displayed' };
const testCase = (key: string, when: { description: string; expectedResult: string; testData?: string }, extra: Record<string, unknown> = {}): any => ({
  key,
  hash: `hash-${key}`,
  type: 'Negative',
  featureId: 'F-01',
  userStoryId: 'US-01',
  requirementRefs: ['AC-1'],
  reviewStatus: 'PASSED',
  selected: true,
  labels: ['Functional'],
  precondition: 'the user is on the sign-in page',
  testSteps: [{ ...given }, { keyword: 'When', testData: '{{validPassword}}', ...when }],
  ...extra,
});

const analysis = {
  features: [{
    id: 'F-01',
    userStories: [{
      id: 'US-01',
      acceptanceCriteria: ['[@functional] a', '[@error-handling] b'],
      criteriaEvidence: [{ ref: 'AC-1', observability: 'UI' }, { ref: 'AC-2', observability: 'UI_SIMULATED' }],
    }],
  }],
};

const annotations: Array<{ key: string; finding: string; severity: string }> = [];
const annotate = (tc: any, finding: string, severity: 'INFO' | 'MINOR') => { annotations.push({ key: tc.key, finding, severity }); };

beforeEach(() => { annotations.length = 0; });

describe('Capability gate — the verdict', () => {
  it('unions Agent 02 tags with the wording, keeps UI_DOM first and records both readings', () => {
    const tc = testCase('TC-001', { description: 'the user signs in', expectedResult: 'exactly one POST is sent to /auth/login' }, { capabilities: ['UI_DOM', 'STORAGE_READ'] });
    const verdict = assessCapabilities(tc, analysis.features[0].userStories[0]);
    expect(verdict).toMatchObject({
      capabilities: ['UI_DOM', 'NETWORK_OBSERVE', 'STORAGE_READ'], llmDerived: ['UI_DOM', 'STORAGE_READ'], ruleDerived: ['UI_DOM', 'NETWORK_OBSERVE'], unsupported: [], lane: 'UI',
    });
    expect(verdict.disagreement).toEqual([
      "NETWORK_OBSERVE: the wording demands it (step 2: 'exactly one POST') but Agent 02 did not tag it",
      'STORAGE_READ: tagged by Agent 02 but no wording demands it',
    ]);
    expect(verdict.classifierVersion).toBeTruthy();
  });

  it('reads criteria observability from the story: a UI_SIMULATED criterion demands NETWORK_SIMULATE', () => {
    expect(criteriaObservabilityOf(analysis.features[0].userStories[0])).toEqual({ 'AC-1': 'UI', 'AC-2': 'UI_SIMULATED' });
    const tc = testCase('TC-002', { description: 'the user signs in', expectedResult: 'the banner "Login failed" is displayed' }, { requirementRefs: ['AC-2'] });
    const verdict = assessCapabilities(tc, analysis.features[0].userStories[0]);
    expect(verdict).toMatchObject({ lane: 'MANUAL', unsupported: ['NETWORK_SIMULATE'] });
    expect(verdict.reason).toMatch(/^Needs NETWORK_SIMULATE \('AC-2 is UI_SIMULATED'\), which the harness does not support — NETWORK_SIMULATE: .*no-mocking rule/);
    expect(verdict.disagreement).toBeUndefined();
  });
});

describe('Capability gate — routing', () => {
  it('routes an unsupported capability to MANUAL with the reason, labels and settled questions', () => {
    const store = new ClarificationStore(`${PROJECT}-a`);
    const tc = testCase('TC-003', { description: 'the user signs in', expectedResult: 'the gateway returns a 500 with an empty body and the banner "Login failed" is displayed' });
    store.raise({ sourceStage: '03-test-case-reviewer', owningStage: '03-test-case-reviewer', kind: 'EXPECTED_RESULT', tcKey: 'TC-003', question: 'What text?' });
    const summary = routeByCapability([tc], analysis, store, annotate);
    expect(summary).toEqual({ manual: ['TC-003'], api: [], disagreements: [] });
    expect(tc).toMatchObject({ reviewStatus: 'MANUAL', automationLane: 'MANUAL' });
    expect(tc.labels).toEqual(['Functional', 'Manual', 'Needs: NETWORK_SIMULATE']);
    expect(tc.capabilityVerdict.reason).toMatch(/^Needs NETWORK_SIMULATE \(step 2: 'gateway returns'\), which the harness does not support/);
    expect(tc.reviewNotes).toEqual([tc.capabilityVerdict.reason]);
    expect(store.listOpen({ tcKeys: ['TC-003'] })).toEqual([]);
    expect(store.list({ tcKeys: ['TC-003'], statuses: ['MANUAL'] })).toHaveLength(1);
    expect(annotations).toEqual([expect.objectContaining({ key: 'TC-003', severity: 'INFO' })]);
  });

  it('routes an API test case to the API lane and leaves a plain UI test case alone', () => {
    const api = testCase('TC-004', { description: 'the client calls the session endpoint', expectedResult: 'the response status is 200' }, { type: 'API' });
    const ui = testCase('TC-005', { description: 'the user signs in', expectedResult: 'the dashboard is displayed' });
    const summary = routeByCapability([api, ui], analysis, undefined, annotate);
    expect(summary).toEqual({ manual: [], api: ['TC-004'], disagreements: [] });
    expect(api).toMatchObject({ reviewStatus: 'PASSED', automationLane: 'API' });
    expect(ui).toMatchObject({ reviewStatus: 'PASSED', automationLane: 'UI', capabilityVerdict: { lane: 'UI', unsupported: [] } });
    expect(ui.capabilityDemands).toEqual([]);
  });

  it('respects a status a human set, and routes negative sign-ins manual when the profile forbids them', () => {
    const overridden = testCase('TC-006', { description: 'the user signs in', expectedResult: 'a confirmation e-mail is sent' }, { humanEdit: { reviewStatus: 'PASSED', fields: [], editedBy: 'qa', editedAt: '' } });
    routeByCapability([overridden], analysis, undefined, annotate);
    expect(overridden).toMatchObject({ reviewStatus: 'PASSED', automationLane: 'UI' });
    expect(overridden.capabilityVerdict.lane).toBe('MANUAL');

    const wrong = testCase('TC-007', { description: 'the user signs in with a wrong password', expectedResult: 'the banner "Login failed" is displayed', testData: '{{invalidPassword}}' });
    routeByCapability([wrong], analysis, undefined, annotate, { allowInvalidSignIns: false });
    expect(wrong.reviewStatus).toBe('MANUAL');
    expect(wrong.reviewNotes[0]).toMatch(/auth\.allowInvalidSignIns: false/);
    const allowed = testCase('TC-008', { description: 'the user signs in with a wrong password', expectedResult: 'the banner "Login failed" is displayed', testData: '{{invalidPassword}}' });
    routeByCapability([allowed], analysis, undefined, annotate, { allowInvalidSignIns: true });
    expect(allowed.reviewStatus).toBe('PASSED');
  });
});

describe('Capability gate — the readiness hold and the rules', () => {
  it('skips a manual test case: it is neither held nor asked', () => {
    const store = new ClarificationStore(`${PROJECT}-b`);
    const tc = testCase('TC-009', { description: 'the user signs in', expectedResult: 'An error message is displayed' }, { reviewStatus: 'MANUAL' });
    expect(holdUnreadyTestCases([tc], store)).toEqual({ held: [], manual: ['TC-009'] });
    expect(tc.reviewStatus).toBe('MANUAL');
    expect(store.listOpen({ tcKeys: ['TC-009'] })).toEqual([]);
  });

  it('accepts an observation the harness supports, still asks for a storage key, and keeps assistive facts with a DOM attribute', () => {
    const step = (expected: string) => ({ precondition: 'the user is on the page', steps: [{ index: 1, action: 'the user signs in', expected: [expected], testData: '', data: [] }] });
    const review: ReadinessContext = { mode: 'UI', baseURL: null, baseUrlEnv: '', authStrategy: 'none', phase: READINESS_PHASE.REVIEW };
    const supported: ReadinessContext = { ...review, supportedCapabilities: SUPPORTED_CAPABILITY_KEYS };
    const rules = (expected: string, ctx: ReadinessContext) => assessReadiness(step(expected), ctx).map((i) => i.ruleId);
    expect(rules("session storage key 'token' holds the access token", review)).toEqual(['UNASSERTABLE_OBSERVATION']);
    expect(rules("session storage key 'token' holds the access token", supported)).toEqual([]);
    expect(rules('the token is stored in session storage', supported)).toEqual(['UNASSERTABLE_OBSERVATION']);
    expect(rules('a confirmation e-mail is sent to the inbox', supported)).toEqual(['UNASSERTABLE_OBSERVATION']);
    expect(rules('the decorative logos are hidden from assistive technology', review)).toEqual([]);
    expect(rules('the form is announced to screen readers', supported)).toEqual(['UNASSERTABLE_OBSERVATION']);
  });

  it('reports a criterion covered only by manual test cases as verified manually, not uncovered', () => {
    const story = { id: 'US-01', acceptanceCriteria: ['a', 'b', 'c'] };
    const coverage = coverageAfterReview([{ userStories: [story] }], [
      { key: 'TC-1', userStoryId: 'US-01', requirementRefs: ['AC-1'], reviewStatus: 'COVERS' },
      { key: 'TC-2', userStoryId: 'US-01', requirementRefs: ['AC-2'], reviewStatus: 'MANUAL', capabilityVerdict: { unsupported: ['NETWORK_SIMULATE'] } } as any,
      { key: 'TC-3', userStoryId: 'US-01', requirementRefs: ['AC-3'], reviewStatus: 'MANUAL' },
    ], { continuing: ['COVERS'], held: ['HELD'], manual: ['MANUAL'] });
    expect(coverage.uncovered).toEqual([]);
    expect(coverage.manualOnly).toEqual([
      { id: 'US-01:AC-2', reason: 'verified manually (NETWORK_SIMULATE unsupported)' },
      { id: 'US-01:AC-3', reason: 'verified manually (kept manual by the reviewer)' },
    ]);
    expect(coverage.criteria[1].manualBy).toEqual(['TC-2']);
    expect(coverageAfterReview([{ userStories: [story] }], [], { continuing: ['COVERS'], held: ['HELD'] }).uncovered).toHaveLength(3);
  });
});
