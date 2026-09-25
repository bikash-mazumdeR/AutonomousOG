/**
 * @fileoverview Agent 05 keeps the secret values the AUT profile names out of its input, its model calls, its page map
 * and every file it writes. The values here are stand-ins; no real credential is used.
 */

import { FixtureAccumulator, buildAutomationTestCase } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { validateNavigationPlan } from '../../agents/05-playwright-script-generator/discovery/navigationPlanner';
import { PageMap, PageState } from '../../agents/05-playwright-script-generator/discovery/pageMap';
import {
  redactMessages, sanitizePageMap, secretBindingsOf, withholdLeakingResults,
} from '../../agents/05-playwright-script-generator/secrets/secretGuard';
import { FeatureGenerationResult } from '../../agents/05-playwright-script-generator/sub-agents/shared/featureContext';
import { validateGeneratedTest } from '../../agents/05-playwright-script-generator/validation/integrityValidator';
import { renderApiSpec } from '../../agents/05-playwright-script-generator/rendering/specRenderer';
import { PlaywrightScriptGeneratorAgent } from '../../agents/05-playwright-script-generator/agent';
import { KnownSecret, profileSecrets } from '../../core/aut/knownSecrets';

jest.mock('p-retry', () => ({ __esModule: true, default: jest.fn(), AbortError: class extends Error {} }), { virtual: true });
jest.mock('../../core/llm/LLMClient', () => ({ llmClient: { chat: jest.fn(), getStageUsage: jest.fn(), getCallTraces: jest.fn(() => []) } }));

const EMAIL = 'owner.account@example.test';
const PASSWORD = 'Stand-in-Secret-9';
const PROFILE_PASSWORD = 'Other-Stand-in-7';
const ENV = { APP_EMAIL: EMAIL, APP_PASSWORD: PASSWORD, APP_PROFILE_PASSWORD: PROFILE_PASSWORD };

const profile: any = {
  auth: { credentialEnvVars: { validEmail: 'APP_EMAIL', validPassword: 'APP_PASSWORD' } },
  secretsEnvVars: ['APP_EMAIL', 'APP_PASSWORD', 'APP_PROFILE_PASSWORD'],
};
const secrets: KnownSecret[] = profileSecrets(profile, ENV);
const noValueIn = (value: unknown) => [EMAIL, PASSWORD, PROFILE_PASSWORD].every((secret) => !JSON.stringify(value).includes(secret));

const reviewedTc = (steps: any[], extra: any = {}) => ({
  key: 'TC-007', name: 'Valid email with an invalid password fails', type: 'Negative', featureId: 'F-01', status: 'APPROVED', testSteps: steps, ...extra,
});

describe('Agent 05 secret bindings', () => {
  it('binds every secret placeholder to its variable: credentials by name, other secrets by their own variable', () => {
    expect(secretBindingsOf(profile)).toEqual({ validEmail: 'APP_EMAIL', validPassword: 'APP_PASSWORD', APP_PROFILE_PASSWORD: 'APP_PROFILE_PASSWORD' });
  });

  it('turns a redacted placeholder into an environment binding, even over an older manifest\'s fixture value', () => {
    const tc = reviewedTc([
      { description: 'the user enters {{validEmail}} and {{invalidPassword}}', expectedResult: 'Login failed' },
      { description: 'the user enters {{APP_PROFILE_PASSWORD}} in Current password', expectedResult: '' },
    ], { resolvedData: { inputs: { '{{validEmail}}': { source: 'generated', value: '{{validEmail}}' }, '{{invalidPassword}}': { source: 'generated', value: 'wrong-1' } } } });
    const fixture = new FixtureAccumulator();
    const contract = buildAutomationTestCase(tc, tc, fixture, secretBindingsOf(profile));
    expect(contract.steps[0].data).toEqual([
      { token: '{{validEmail}}', envVar: 'APP_EMAIL' },
      { token: '{{invalidPassword}}', fixtureKey: 'invalidPassword' },
    ]);
    expect(contract.steps[1].data).toEqual([{ token: '{{APP_PROFILE_PASSWORD}}', envVar: 'APP_PROFILE_PASSWORD' }]);
    expect(fixture.toObject()).toEqual({ invalidPassword: 'wrong-1' });
  });
});

describe('Agent 05 input and model-call redaction', () => {
  it('redacts the stored test cases before building anything, and says so', () => {
    const agent: any = new PlaywrightScriptGeneratorAgent();
    agent._secrets = secrets;
    const tc = reviewedTc([{ description: `the user enters ${EMAIL} and {{invalidPassword}}`, expectedResult: 'Login failed' }]);
    const scope = agent._resolveScope({ reviewedTestCases: { reviewedZephyrExport: { testCases: [tc] } }, testData: { enrichedZephyrExport: { testCases: [] } } });
    expect(scope.approved[0].testSteps[0].description).toBe('the user enters {{validEmail}} and {{invalidPassword}}');
    expect(noValueIn(scope)).toBe(true);
    expect(scope.warnings.join(' ')).toMatch(/held secret values in 1 field/);
  });

  it('replaces secret values in every message sent to the model', () => {
    const messages = redactMessages([
      { role: 'system', content: 'Implement the tests.' },
      { role: 'user', content: JSON.stringify({ accessibleName: EMAIL, step: `types ${PASSWORD}` }) },
    ], secrets);
    expect(noValueIn(messages)).toBe(true);
    expect(messages[1].content).toContain('{{validEmail}}');
    expect(messages[1].content).toContain('{{validPassword}}');
  });
});

describe('Agent 05 discovery never types or records a secret', () => {
  const state: PageState = {
    name: 'start',
    urlPath: '/',
    elements: [
      { name: 'workEmailInput', strategy: 'label', args: ['Work email'], tag: 'input' },
      { name: 'signInButton', strategy: 'role', args: ['button', 'Sign In'], tag: 'button' },
    ],
  };
  const tc = buildAutomationTestCase(reviewedTc([{ description: `the user enters ${EMAIL} in Work email`, expectedResult: 'Login failed' }]), null, new FixtureAccumulator());

  it('rejects a planned literal that holds a secret, naming it by placeholder only', () => {
    const plan = { actions: [{ stepIndex: 1, element: 'workEmailInput', op: 'fill', value: { literal: EMAIL } }], stopReason: 'COMPLETE' };
    const result = validateNavigationPlan(plan, state, tc, [state], undefined, secrets);
    expect(result.plan).toBeUndefined();
    expect(result.errors.join(' ')).toContain('{{validEmail}}');
    expect(noValueIn(result.errors)).toBe(true);
  });

  it('still accepts the same literal plan when the profile names no secret', () => {
    const plan = { actions: [{ stepIndex: 1, element: 'workEmailInput', op: 'fill', value: { literal: EMAIL } }], stopReason: 'COMPLETE' };
    expect(validateNavigationPlan(plan, state, tc, [state]).errors).toEqual([]);
  });

  it('drops elements and traces that hold a secret, keeps the variable-backed identifier, and reports the trace', () => {
    const map: PageMap = {
      version: 2,
      featureId: 'F-01',
      states: [{
        name: 'dashboard',
        urlPath: '/',
        elements: [
          { name: 'accountLink', strategy: 'role', args: ['link', EMAIL], tag: 'a', accessibleName: EMAIL },
          { name: 'accountIdentifierText', strategy: 'env', args: ['APP_EMAIL'], tag: 'span' },
          { name: 'dashboardHeading', strategy: 'role', args: ['heading', 'Dashboard'], tag: 'h1' },
        ],
      }],
      traces: [
        { tcKey: 'TC-007', runs: [{ state: 'start', reachedState: 'start', actions: [{ stepIndex: 2, state: 'start', element: 'workEmailInput', op: 'fill', value: { literal: EMAIL } }] }], stateAfterStep: {} },
        { tcKey: 'TC-008', runs: [{ state: 'start', reachedState: 'start', actions: [{ stepIndex: 2, state: 'start', element: 'workEmailInput', op: 'fill', value: { binding: '{{invalidEmail}}' } }] }], stateAfterStep: {} },
      ],
    };
    const result = sanitizePageMap(map, secrets);
    expect(result.droppedElements).toBe(1);
    expect(map.states[0].elements.map((element) => element.name)).toEqual(['accountIdentifierText', 'dashboardHeading']);
    expect((map.traces || []).map((trace) => trace.tcKey)).toEqual(['TC-008']);
    expect(result.leakingTraces.get('TC-007')).toMatchObject({ kind: 'DATA', stepIndex: 2 });
    expect(noValueIn(map)).toBe(true);
    expect(noValueIn([...result.leakingTraces.values()])).toBe(true);
  });
});

describe('Agent 05 writes no file that holds a secret', () => {
  const result = (content: string): FeatureGenerationResult => ({
    outcomes: [
      { tcKey: 'TC-001', status: 'GENERATED', body: 'x', attempts: 1 },
      { tcKey: 'TC-002', status: 'NEEDS_CONTEXT', missing: [{ kind: 'LOCATOR', detail: 'x' }], attempts: 1 },
    ],
    files: [
      { path: '/out/pages/LoginPage.ts', content: 'export class LoginPage {}', kind: 'pom' },
      { path: '/out/specs/Login.spec.ts', content, kind: 'spec' },
    ],
    fileByTcKey: new Map([['TC-001', '/out/specs/Login.spec.ts']]),
  });

  it('withholds every file of a feature whose code would hold a secret and blocks its generated test cases', () => {
    const leaking = result(`await featurePage.signInFlow({ email: "${EMAIL}" });`);
    const clean = result("await featurePage.signInFlow({ email: env('APP_EMAIL') });");
    const withheld = withholdLeakingResults([leaking, clean], secrets);
    expect(withheld).toEqual([{ path: '/out/specs/Login.spec.ts', placeholders: ['{{validEmail}}'] }]);
    expect(leaking.files).toEqual([]);
    expect(leaking.fileByTcKey.size).toBe(0);
    expect(leaking.outcomes.map((outcome) => outcome.status)).toEqual(['BLOCKED', 'NEEDS_CONTEXT']);
    expect(noValueIn(leaking.outcomes)).toBe(true);
    expect(clean.files).toHaveLength(2);
    expect(clean.outcomes[0].status).toBe('GENERATED');
  });
});

describe('Agent 05 API bodies are screened for secrets too', () => {
  it('rejects an API body that writes a secret value as a literal', () => {
    const apiTc: any = {
      tcKey: 'TC-020', title: 'Sign in over the API', type: 'API', priority: 'High', labels: [], featureId: 'F-01', userStoryId: 'US-01',
      requirementRefs: [], objective: '', precondition: '',
      steps: [{ index: 1, keyword: 'When', action: 'POST /auth/login', expected: ['The response status is 200'], testData: '', data: [] }],
      api: { method: 'POST', endpoint: '/auth/login', expectedStatusCode: 200 },
    };
    const body = [
      `const response = await apiContext.post('/auth/login', { data: { email: '${EMAIL}' } });`,
      'expect(response.status()).toBe(200);',
    ].join('\n');
    const harness = renderApiSpec({
      projectSlug: 'sample', featureId: 'F-01', sourceReviewId: 'r1', fixtureImport: '../fixtures/test-data.json', envImport: '../../../helpers/env', tests: [{ tc: apiTc, body }],
    });
    const errors = validateGeneratedTest(
      { tcKey: 'TC-020', status: 'GENERATED', body, stepAssertions: [{ stepIndex: 1, assertions: ['expect(response.status()).toBe(200);'] }] },
      { mode: 'API', tc: apiTc, harness, secrets: [{ name: 'APP_EMAIL', value: EMAIL }] },
    );
    expect(errors.join(' ')).toContain('APP_EMAIL');
    expect(noValueIn(errors)).toBe(true);
  });
});
