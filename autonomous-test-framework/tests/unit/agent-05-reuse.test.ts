/**
 * @fileoverview Scoped regeneration: which generated tests a run carries over and which it has the model write again.
 * No browser and no model: the partition is a pure function, and the validator is the real one.
 */

import { AutomationTestCase } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { PageContract } from '../../agents/05-playwright-script-generator/rendering/pomRenderer';
import { renderUiSpec } from '../../agents/05-playwright-script-generator/rendering/specRenderer';
import {
  REUSE_REFUSAL, ReuseRequest, ReuseSource, keysToCrawl, partitionForReuse, testCaseFingerprint,
} from '../../agents/05-playwright-script-generator/generation/testReuse';
import { BodyGenerationRequest } from '../../agents/05-playwright-script-generator/generation/testBodyGenerator';
import { reuseOrGenerateBodies } from '../../agents/05-playwright-script-generator/sub-agents/ui-script-generator';
import { ChatFn } from '../../agents/05-playwright-script-generator/types';

const testCase = (tcKey: string): AutomationTestCase => ({
  tcKey,
  title: 'Empty access code shows the required error',
  type: 'Negative',
  priority: 'High',
  labels: ['Error-Handling'],
  featureId: 'F-01',
  userStoryId: 'US-01',
  requirementRefs: ['AC-2'],
  objective: 'Verifies AC-2',
  precondition: 'the user is on the sign-in page',
  steps: [
    {
      index: 1, keyword: 'Given', action: 'the user is on the sign-in page', expected: ['The sign-in form is displayed'], testData: '', data: [],
    },
    {
      index: 2,
      keyword: 'When',
      action: 'the user enters a PIN and submits without an access code',
      expected: ['The error "Access code is required" is displayed'],
      testData: '{{validPin}}',
      data: [{ token: '{{validPin}}', fixtureKey: 'validPin' }],
    },
  ],
});

const formVisible = 'await expect(featurePage.signInForm).toBeVisible();';
const errorShown = "await expect(featurePage.errorBanner).toHaveText('Access code is required');";
const body = ['await featurePage.openStart();', formVisible, 'await featurePage.pinInput.fill(data.validPin);', 'await featurePage.submitButton.click();', errorShown].join('\n');
const stepAssertions = [{ stepIndex: 1, assertions: [formVisible] }, { stepIndex: 2, assertions: [errorShown] }];
const generated = (tcKey: string) => ({ tcKey, status: 'GENERATED' as const, stepAssertions });

const keys = ['TC-001', 'TC-002', 'TC-003'];
const testCases = keys.map(testCase);
const fingerprints = new Map(testCases.map((tc) => [tc.tcKey, testCaseFingerprint(tc, 'prompt-1')]));

/** Everything in place to reuse TC-002 and TC-003 while TC-001 is named for regeneration. */
const source = (overrides: Partial<ReuseSource> = {}): ReuseSource => ({
  only: new Set(['TC-001']),
  bodies: new Map(keys.map((key) => [key, body])),
  previousResults: new Map(keys.map((key) => [key, generated(key)])),
  previousFingerprints: new Map(fingerprints),
  fingerprints,
  tracedKeys: new Set(keys),
  ...overrides,
});
const partition = (overrides: Partial<ReuseRequest> = {}) => partitionForReuse({
  ...source(), testCases, validate: () => ({ errors: [] }), ...overrides,
});
const regenerated = (result: ReturnType<typeof partition>) => result.regenerate.map((tc) => tc.tcKey);

describe('Agent 05 scoped regeneration — what is reused', () => {
  it('regenerates the named test cases and carries the others over as generated, unwritten outcomes', () => {
    const result = partition();
    expect(regenerated(result)).toEqual(['TC-001']);
    expect(result.warnings).toEqual([]);
    expect(result.reused).toEqual(['TC-002', 'TC-003'].map((tcKey) => ({
      tcKey, status: 'GENERATED', body, stepAssertions, attempts: 0, reused: true,
    })));
  });

  it.each([
    ['its code is not in the spec file', { bodies: new Map([['TC-003', body]]) }, REUSE_REFUSAL.NO_BODY],
    ['the previous run parked it', { previousResults: new Map<string, any>([['TC-002', { tcKey: 'TC-002', status: 'NEEDS_CONTEXT' }], ['TC-003', generated('TC-003')]]) }, REUSE_REFUSAL.NOT_GENERATED],
    ['the previous run has no step assertions for it', { previousResults: new Map<string, any>([['TC-002', { tcKey: 'TC-002', status: 'GENERATED' }], ['TC-003', generated('TC-003')]]) }, REUSE_REFUSAL.NO_STEP_ASSERTIONS],
    ['discovery holds no trace of it', { tracedKeys: new Set(['TC-003']) }, REUSE_REFUSAL.NO_TRACE],
    ['its fingerprint differs from the recorded one', { previousFingerprints: new Map([['TC-002', 'another'], ['TC-003', fingerprints.get('TC-003') as string]]) }, REUSE_REFUSAL.CHANGED],
  ])('regenerates a test case when %s, and says so', (_why, overrides, reason) => {
    const result = partition(overrides as Partial<ReuseRequest>);
    expect(regenerated(result)).toEqual(['TC-001', 'TC-002']);
    expect(result.reused.map((outcome) => outcome.tcKey)).toEqual(['TC-003']);
    expect(result.warnings).toEqual([`TC-002 could not be reused: ${reason}; regenerated`]);
  });

  it('reuses a test generated before fingerprints were recorded, and expects no trace when discovery records none', () => {
    const result = partition({ previousFingerprints: new Map(), tracedKeys: undefined });
    expect(result.reused.map((outcome) => outcome.tcKey)).toEqual(['TC-002', 'TC-003']);
    expect(result.warnings).toEqual([]);
  });

  it('regenerates a test whose stored code no longer validates, naming the first errors, and keeps its provenance otherwise', () => {
    const provenance = [{ stepIndex: 2, assertion: errorShown, state: 'start', urlPath: '/' }];
    const validate = jest.fn((tc: AutomationTestCase, _test: unknown) => (tc.tcKey === 'TC-002' ? { errors: ['e1', 'e2', 'e3', 'e4'] } : { errors: [], provenance }));
    const result = partition({ validate });
    expect(validate.mock.calls.map(([tc]) => tc.tcKey)).toEqual(['TC-002', 'TC-003']);
    expect(validate.mock.calls[0][1]).toEqual({
      tcKey: 'TC-002', status: 'GENERATED', body, stepAssertions,
    });
    expect(regenerated(result)).toEqual(['TC-001', 'TC-002']);
    expect(result.warnings).toEqual([`TC-002 could not be reused: ${REUSE_REFUSAL.INVALID} (e1 | e2 | e3); regenerated`]);
    expect(result.reused).toEqual([expect.objectContaining({ tcKey: 'TC-003', provenance })]);
  });

  it('has discovery execute the named test cases and those that cannot be reused whatever the contract', () => {
    expect(keysToCrawl(testCases, source())).toEqual(['TC-001']);
    expect(keysToCrawl(testCases, source({ tracedKeys: new Set(['TC-002']) }))).toEqual(['TC-001', 'TC-003']);
    expect(keysToCrawl(testCases, source({ only: new Set(['TC-404']) }))).toEqual([]);
  });
});

describe('Agent 05 scoped regeneration — test case fingerprint', () => {
  const tc = testCase('TC-001');
  const withStep = (change: Partial<AutomationTestCase['steps'][number]>): AutomationTestCase => ({ ...tc, steps: [tc.steps[0], { ...tc.steps[1], ...change }] });

  it('is stable, and unaffected by what only changes how the test is rendered', () => {
    expect(testCaseFingerprint(tc, 'p')).toMatch(/^[0-9a-f]{12}$/);
    expect(testCaseFingerprint({ ...tc, labels: ['Smoke'], priority: 'Low', tcKey: 'TC-009' }, 'p')).toBe(testCaseFingerprint(tc, 'p'));
  });

  it('moves with the title, the precondition, a step, its test data, its bindings and the prompt', () => {
    const changed = [
      testCaseFingerprint({ ...tc, title: 'Another title' }, 'p'),
      testCaseFingerprint({ ...tc, precondition: 'the user is signed out' }, 'p'),
      testCaseFingerprint(withStep({ expected: ['The error "Access code is needed" is displayed'] }), 'p'),
      testCaseFingerprint(withStep({ testData: '{{otherPin}}' }), 'p'),
      testCaseFingerprint(withStep({ data: [{ token: '{{validPin}}', envVar: 'SAMPLE_PIN' }] }), 'p'),
      testCaseFingerprint({ ...tc, api: { method: 'GET', endpoint: '/items', expectedStatusCode: 200 } }, 'p'),
      testCaseFingerprint(tc, 'p2'),
    ];
    expect(new Set([testCaseFingerprint(tc, 'p'), ...changed]).size).toBe(changed.length + 1);
  });
});

describe('Agent 05 scoped regeneration — reused bodies pass the real validator or are written again', () => {
  const contract = (members: string[]): PageContract => ({
    fixture: 'featurePage',
    pageObject: 'F01Page',
    states: [{ name: 'start', urlPath: '/' }],
    members: [
      { name: 'openStart', kind: 'method', state: 'start', description: 'navigate' },
      ...members.map((name) => ({ name, kind: 'locator' as const, state: 'start', description: name })),
    ],
  });
  const allMembers = ['signInForm', 'pinInput', 'submitButton', 'errorBanner'];
  const request = (members = allMembers): BodyGenerationRequest => ({
    mode: 'UI',
    featureId: 'F-01',
    testCases,
    contract: contract(members),
    systemPrompt: 'system',
    priorReviewFindings: [],
    maxRetries: 0,
    concurrency: 1,
    renderHarness: (tc, code) => renderUiSpec({
      projectSlug: 'sample', featureId: 'F-01', sourceReviewId: 'r1', pageObject: 'F01Page', pomImport: '../pages/F01Page', fixtureImport: '../fixtures/test-data.json', envImport: '../../../helpers/env', storageImport: '../../../helpers/storage', tests: [{ tc, body: code }],
    }),
  });
  /** A model that writes the valid body for every test case it is asked for, and records what it was asked. */
  const model = () => {
    const asked: string[][] = [];
    const chat: ChatFn = jest.fn(async (messages) => {
      const requested = keys.filter((key) => messages[1].content.includes(`"tcKey": "${key}"`));
      asked.push(requested);
      return JSON.stringify({ tests: requested.map((tcKey) => ({ ...generated(tcKey), body })) });
    });
    return { chat, asked };
  };
  const ctx = (chat: ChatFn) => ({ chat, featureId: 'F-01', logger: { info: jest.fn() } });

  it('asks the model for the named test case only, and returns every body in test case order', async () => {
    const { chat, asked } = model();
    const result = await reuseOrGenerateBodies(request(), source(), ctx(chat));
    expect(asked).toEqual([['TC-001']]);
    expect(result.warnings).toEqual([]);
    expect(result.bodies.map((outcome) => [outcome.tcKey, outcome.status, outcome.attempts, Boolean(outcome.reused)])).toEqual([
      ['TC-001', 'GENERATED', 1, false], ['TC-002', 'GENERATED', 0, true], ['TC-003', 'GENERATED', 0, true],
    ]);
    expect(result.bodies[1].body).toBe(body);
  });

  it('has the model rewrite a reused body the page contract no longer supports, and warns', async () => {
    const { chat, asked } = model();
    const stale = body.replace(/errorBanner/g, 'retiredBanner');
    const staleAssertions = [stepAssertions[0], { stepIndex: 2, assertions: [errorShown.replace('errorBanner', 'retiredBanner')] }];
    const result = await reuseOrGenerateBodies(request(), source({
      bodies: new Map([['TC-002', stale], ['TC-003', body]]),
      previousResults: new Map<string, any>([['TC-002', { ...generated('TC-002'), stepAssertions: staleAssertions }], ['TC-003', generated('TC-003')]]),
    }), ctx(chat));
    expect(asked).toEqual([['TC-001', 'TC-002']]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/^TC-002 could not be reused: its code no longer passes validation \(.*retiredBanner.*\); regenerated$/);
    expect(result.bodies.map((outcome) => [outcome.tcKey, outcome.status, Boolean(outcome.reused)])).toEqual([
      ['TC-001', 'GENERATED', false], ['TC-002', 'GENERATED', false], ['TC-003', 'GENERATED', true],
    ]);
    expect(result.bodies[1].body).toBe(body);
  });

  it('makes no model call when nothing is named in the feature and every body still validates', async () => {
    const { chat } = model();
    const result = await reuseOrGenerateBodies(request(), source({ only: new Set(['TC-900']) }), ctx(chat));
    expect(chat).not.toHaveBeenCalled();
    expect(result.bodies.every((outcome) => outcome.reused && outcome.status === 'GENERATED')).toBe(true);
  });

  it('writes every body with the model on a run that is not scoped', async () => {
    const { chat, asked } = model();
    const result = await reuseOrGenerateBodies(request(), null, ctx(chat));
    expect(asked).toEqual([keys]);
    expect(result.warnings).toEqual([]);
    expect(result.bodies.some((outcome) => outcome.reused)).toBe(false);
  });
});
