/**
 * @fileoverview Unit tests for reporting every gap of a test case in one run: interrupted discovery is retried and
 * routed to the environment, unset variables are listed together, and the wording of a parked test case is audited.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { stateDb } from '../../core/state-manager/Database';
import { ClarificationStore } from '../../core/clarifications/ClarificationStore';
import { applyClarificationAnswers } from '../../agents/03-test-case-reviewer/readiness/applyAnswers';
import { holdUnreadyTestCases } from '../../agents/03-test-case-reviewer/readiness/holdReview';
import { writeBackClarifications } from '../../agents/05-playwright-script-generator/clarifications/writeBack';
import { AutomationTestCase } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { DISCOVERY_SETTINGS } from '../../agents/05-playwright-script-generator/constants';
import { discoverFeature } from '../../agents/05-playwright-script-generator/discovery/discoverFeature';
import { interruptedItem, isTransientFailure } from '../../agents/05-playwright-script-generator/discovery/transientFailure';
import { auditWording, mergeAuditFindings, parseAudit } from '../../agents/05-playwright-script-generator/generation/wordingAudit';
import { splitByReadiness, unsetEnvItems } from '../../agents/05-playwright-script-generator/sub-agents/shared/featureContext';
import { loadWordingAuditPrompt } from '../../agents/05-playwright-script-generator/sub-agents/shared/generation-utils';
import { ChatFn } from '../../agents/05-playwright-script-generator/types';
import { ResolvedAutProfile } from '../../core/aut/AutProfile';

jest.setTimeout(120000);

const PROJECT = `test-unit-one-pass-${Date.now()}`;
const LLM_TIMEOUT = 'LLM chat() exceeded the maximum allowed duration of 300000ms across all fallback candidates';

const testCase = (tcKey: string, overrides: Partial<AutomationTestCase> = {}): AutomationTestCase => ({
  tcKey,
  title: 'Valid access code opens the dashboard',
  type: 'Positive',
  priority: 'High',
  labels: [],
  featureId: 'F-01',
  userStoryId: 'US-01',
  requirementRefs: ['AC-1'],
  objective: '',
  precondition: '',
  steps: [
    {
      index: 1, keyword: 'Given', action: 'the user is on the sign-in page', expected: ['The sign-in form is displayed'], testData: '', data: [],
    },
    {
      index: 2, keyword: 'When', action: 'the user signs in with a valid access code', expected: ['The dashboard is displayed', 'The existing access code is preserved unchanged'], testData: '{{validCode}}', data: [{ token: '{{validCode}}', fixtureKey: 'validCode' }],
    },
  ],
  ...overrides,
});

const profile = (baseURL: string | null): ResolvedAutProfile => ({
  projectId: 'sample',
  slug: 'sample',
  displayName: 'Sample',
  baseUrlEnv: 'SAMPLE_BASE_URL',
  baseURL,
  testIdAttribute: 'data-qa',
  browsers: ['chromium'],
  discovery: { entryPaths: ['/'], maxDepth: 2, executeTestSteps: true },
  auth: { strategy: 'none' },
  secretsEnvVars: [],
  couplingGuardTokens: [],
});

afterAll(() => {
  stateDb.prepare('DELETE FROM project_clarifications WHERE project_id LIKE ?').run(`${PROJECT}%`);
});

describe('Agent 05 — telling an interruption from a finding', () => {
  it('treats page loads, the network and the model service as interruptions, and a missing element as a finding', () => {
    expect(isTransientFailure(new Error('page.goto: Timeout 30000ms exceeded.\nCall log:\n  - navigating to "https://app.example.test/login"'))).toBe(true);
    expect(isTransientFailure(new Error('page.goto: net::ERR_NETWORK_CHANGED at https://app.example.test/login'))).toBe(true);
    expect(isTransientFailure(new Error('page.reload: Timeout 120000ms exceeded.'))).toBe(true);
    expect(isTransientFailure(new Error(LLM_TIMEOUT))).toBe(true);
    expect(isTransientFailure(new Error('locator.click: Timeout 10000ms exceeded.\nCall log:\n  - waiting for getByRole(\'button\', { name: \'Show password\' })'))).toBe(false);
    expect(isTransientFailure(new Error('Element saveButton is not present in state start.'))).toBe(false);
  });

  it('reports a lasting interruption as one environment gap, without the call log', () => {
    expect(interruptedItem('Discovery could not execute the test steps: page.goto: Timeout 30000ms exceeded.\nCall log:\n  - navigating', 3)).toEqual({
      kind: 'AUT_UNREACHABLE',
      ruleId: 'DISCOVERY_INTERRUPTED',
      subject: 'DISCOVERY_INTERRUPTED',
      detail: 'Discovery was interrupted and gave up after 3 attempt(s): Discovery could not execute the test steps: page.goto: Timeout 30000ms exceeded.',
    });
  });
});

describe('Agent 05 — discovery retries what is not about the test case', () => {
  let server: http.Server;
  let baseURL: string;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-one-pass-'));
  const logger = { info: jest.fn(), warn: jest.fn() };
  const signIn = [
    {
      actions: [
        { stepIndex: 2, element: 'codeInput', op: 'fill', value: { binding: '{{validCode}}' } },
        { stepIndex: 2, element: 'submitButton', op: 'click' },
      ],
      stopReason: 'NEEDS_NEW_STATE',
      nextStep: 3,
    },
    { actions: [], stopReason: 'COMPLETE' },
  ];
  const discover = (featureId: string, testCases: AutomationTestCase[], chat: ChatFn) => discoverFeature({
    featureId, testCases, profile: profile(baseURL), pageMapFile: path.join(tmp, `${featureId}.json`), fixtureValues: { validCode: 'ABC123' }, plannerSystemPrompt: 'planner', chat, logger,
  });

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(req.url?.startsWith('/dashboard')
        ? '<!doctype html><html><body><h1 data-qa="welcome">Welcome</h1></body></html>'
        : `<!doctype html><html><body><form onsubmit="event.preventDefault(); location.href = '/dashboard.html';">
<label for="code">Access code</label><input id="code" data-qa="code" type="text" />
<button type="submit" data-qa="submit">Sign in</button></form></body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('discovers the test case on the next attempt when the model service timed out once', async () => {
    const replies: unknown[] = [new Error(LLM_TIMEOUT), ...signIn];
    const chat: ChatFn = jest.fn(async () => {
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return JSON.stringify(reply);
    });
    const result = await discover('F-01', [testCase('TC-001')], chat);

    expect(result.issues.size).toBe(0);
    expect(result.pageMap.traces?.map((trace) => trace.stateAfterStep)).toEqual([{ 1: 'start', 2: 'dashboard' }]);
    expect(chat).toHaveBeenCalledTimes(3);
  });

  it('repeats a test case whose plan came back as text that is not a plan', async () => {
    const replies = ['I will think about it.', 'Still thinking.', ...signIn.map((plan) => JSON.stringify(plan))];
    const chat: ChatFn = jest.fn(async () => replies.shift() as string);
    const result = await discover('F-02', [testCase('TC-001')], chat);

    expect(result.issues.size).toBe(0);
    expect(chat).toHaveBeenCalledTimes(DISCOVERY_SETTINGS.PLANNER_ATTEMPTS + 2);
  });

  it('gives up after its attempts, blames the environment, and stops spending retries on the test cases that follow', async () => {
    const chat: ChatFn = jest.fn(async () => { throw new Error(LLM_TIMEOUT); });
    const result = await discover('F-03', [testCase('TC-001'), testCase('TC-002')], chat);

    expect(result.issues.get('TC-001')).toEqual([expect.objectContaining({
      kind: 'AUT_UNREACHABLE', ruleId: 'DISCOVERY_INTERRUPTED', detail: expect.stringContaining(`gave up after ${DISCOVERY_SETTINGS.TRANSIENT_ATTEMPTS} attempt(s)`),
    })]);
    expect(result.issues.get('TC-002')).toEqual([expect.objectContaining({ ruleId: 'DISCOVERY_INTERRUPTED', detail: expect.stringContaining('gave up after 1 attempt(s)') })]);
    expect(chat).toHaveBeenCalledTimes(DISCOVERY_SETTINGS.TRANSIENT_ATTEMPTS + 1);
  });

  it('does not repeat a failure that is about the test case', async () => {
    const plan = { actions: [], stopReason: 'NOT_ACHIEVABLE', nextStep: 2, detail: 'no element opens the dashboard' };
    const chat: ChatFn = jest.fn(async () => JSON.stringify(plan));
    const result = await discover('F-04', [testCase('TC-001')], chat);

    expect(result.issues.get('TC-001')).toEqual([expect.objectContaining({ kind: 'STATE', detail: 'Step 2: no element opens the dashboard' })]);
    expect(chat).toHaveBeenCalledTimes(1);
  });
});

describe('Agent 05 — unset environment variables', () => {
  const bound = testCase('TC-001', {
    steps: [
      {
        index: 1, keyword: 'When', action: 'the user signs in', expected: ['The dashboard is displayed'], testData: '{{validEmail}} {{validPassword}}', data: [{ token: '{{validEmail}}', envVar: 'APP_EMAIL' }, { token: '{{validPassword}}', envVar: 'APP_PASSWORD' }],
      },
      {
        index: 2, keyword: 'Then', action: 'the user opens the menu', expected: ['{{validEmail}} is displayed', '{{apiToken}} is hidden'], testData: '', data: [{ token: '{{validEmail}}', envVar: 'APP_EMAIL' }, { token: '{{apiToken}}', envVar: 'APP_TOKEN' }],
      },
    ],
  });

  it('lists every unset variable of every step once, before anything is executed', () => {
    expect(unsetEnvItems(bound, { APP_PASSWORD: 'secret' })).toEqual([
      { kind: 'AUTH', ruleId: 'CREDENTIAL_ENV_VAR', subject: 'APP_EMAIL', detail: 'Environment variable APP_EMAIL (for {{validEmail}}) is not set.' },
      { kind: 'AUTH', ruleId: 'CREDENTIAL_ENV_VAR', subject: 'APP_TOKEN', detail: 'Environment variable APP_TOKEN (for {{apiToken}}) is not set.' },
    ]);
    expect(unsetEnvItems(bound, { APP_EMAIL: 'a', APP_PASSWORD: 'b', APP_TOKEN: 'c' })).toEqual([]);
  });

  it('parks the test case with all of them, and lets it through once they are set', () => {
    const parked = splitByReadiness([bound], profile('http://app.example.test'), 'UI', {});
    expect(parked.ready).toEqual([]);
    expect(parked.notReady[0].missing?.map((item) => item.subject)).toEqual(['APP_EMAIL', 'APP_PASSWORD', 'APP_TOKEN']);
    expect(splitByReadiness([bound], profile('http://app.example.test'), 'UI', { APP_EMAIL: 'a', APP_PASSWORD: 'b', APP_TOKEN: 'c' }).ready).toHaveLength(1);
  });
});

describe('Agent 05 — wording audit of a parked test case', () => {
  const tc = testCase('TC-004');
  const preserved = 'The existing access code is preserved unchanged';
  const reply = (findings: unknown[]) => JSON.stringify({ audits: [{ tcKey: 'TC-004', findings }] });

  it('drops a finding about a line that has an assertable part, whatever the model objects to', () => {
    const lines = [
      'the Name field shows "Sample User"',
      'the Name, Email and Phone fields are pre-populated with the current account information and are editable',
      'the error banner is no longer displayed',
      'the user remains on /sign-in',
      '{{validEmail}} is displayed in the menu',
    ];
    const worded = testCase('TC-004', {
      steps: [{
        index: 1, keyword: 'Then', action: 'the user opens the profile', expected: [...lines, preserved], testData: '', data: [],
      }],
    });
    const findings = [...lines, preserved].map((expected) => ({
      stepIndex: 1, expected, kind: 'EXPECTED_RESULT', detail: 'the literal may be account data and should be bound',
    }));
    const { items, dropped } = parseAudit(reply(findings), [worded]);

    expect(items.get('TC-004')?.map((item) => item.subject)).toEqual([preserved]);
    expect(dropped).toBe(lines.length);
  });

  it('keeps a finding only when it quotes an expected-result line of the step it names', () => {
    const { items, dropped } = parseAudit(reply([
      { stepIndex: 2, expected: preserved, kind: 'UNASSERTABLE', detail: 'nothing in the page shows the stored code' },
      { stepIndex: 2, expected: preserved, kind: 'EXPECTED_RESULT', detail: 'said twice' },
      { stepIndex: 2, expected: 'The access code is kept', kind: 'UNASSERTABLE', detail: 'a line the test case does not contain' },
      { stepIndex: 1, expected: preserved, kind: 'UNASSERTABLE', detail: 'the line belongs to another step' },
      { stepIndex: 2, expected: 'The dashboard is displayed', kind: 'LOCATOR', detail: 'no dashboard locator' },
      { stepIndex: 2, expected: 'The dashboard is displayed', kind: 'EXPECTED_RESULT', detail: '' },
    ]), [tc]);

    expect(items.get('TC-004')).toEqual([{
      kind: 'UNASSERTABLE', ruleId: 'WORDING_AUDIT', stepIndex: 2, subject: preserved, detail: `Step 2: "${preserved}" — nothing in the page shows the stored code`,
    }]);
    expect(dropped).toBe(4);
  });

  it('ignores findings for a test case that was not audited', () => {
    expect(parseAudit(JSON.stringify({ audits: [{ tcKey: 'TC-999', findings: [{ stepIndex: 2, expected: preserved, kind: 'UNASSERTABLE', detail: 'x' }] }] }), [tc]).items.size).toBe(0);
  });

  it('adds nothing when the model call fails or answers with something else', async () => {
    const request = { featureId: 'F-01', testCases: [tc], systemPrompt: 'audit', concurrency: 1 };
    expect((await auditWording(request, async () => { throw new Error('service unavailable'); })).size).toBe(0);
    expect((await auditWording(request, async () => 'no JSON here')).size).toBe(0);
    expect((await auditWording(request, async () => JSON.stringify({ tests: [] }))).size).toBe(0);
  });

  it('sends the steps without a page contract and returns the gaps by test case', async () => {
    const chat = jest.fn(async () => reply([{ stepIndex: 2, expected: preserved, kind: 'UNASSERTABLE', detail: 'not shown' }]));
    const found = await auditWording({
      featureId: 'F-01', testCases: [tc], systemPrompt: 'audit', concurrency: 1, storageKeys: ['auth_expires_at'],
    }, chat as unknown as ChatFn);

    expect([...found.keys()]).toEqual(['TC-004']);
    const sent = JSON.parse(String((chat.mock.calls[0] as any)[0][1].content).split('\n\n').slice(1).join('\n\n'));
    expect(sent.pageContract).toBeUndefined();
    expect(sent.declaredStorageKeys).toEqual(['auth_expires_at']);
    expect(sent.testCases[0].steps[1]).toEqual({
      index: 2, action: 'the user signs in with a valid access code', expected: ['The dashboard is displayed', preserved], testData: '{{validCode}}', data: ['{{validCode}}'],
    });
  });

  it('does not ask twice about a line a readiness rule already asks about', () => {
    const existing = [{ kind: 'DATA' as const, stepIndex: 2, detail: 'Step 2: {{validCode}} has no resolved value.' }, {
      kind: 'EXPECTED_RESULT' as const, ruleId: 'VAGUE_EXPECTED_RESULT', stepIndex: 2, subject: preserved, detail: 'vague',
    }];
    const audited = [
      { kind: 'UNASSERTABLE' as const, ruleId: 'WORDING_AUDIT', stepIndex: 2, subject: preserved, detail: 'same line' },
      { kind: 'EXPECTED_RESULT' as const, ruleId: 'WORDING_AUDIT', stepIndex: 2, subject: 'The dashboard is displayed', detail: 'another line' },
    ];
    expect(mergeAuditFindings(existing, audited).map((item) => item.detail)).toEqual(['Step 2: {{validCode}} has no resolved value.', 'vague', 'another line']);
  });

  it('builds its prompt from the generation contract followed by the audit addendum', () => {
    const prompt = loadWordingAuditPrompt(null);
    expect(prompt.indexOf('## B. Genuine-pass contract')).toBeGreaterThan(-1);
    expect(prompt.indexOf('Wording audit (replaces sections F and G')).toBeGreaterThan(prompt.indexOf('## G. Retries'));
  });
});

describe('Agent 05 — writing one-pass gaps back', () => {
  const tcOf = (tcKey: string) => ({ tcKey, featureId: 'F-01', requirementRefs: ['AC-2'] }) as any;
  const audit = (subject: string) => ({
    kind: 'EXPECTED_RESULT', ruleId: 'WORDING_AUDIT', stepIndex: 2, subject, detail: `Step 2: "${subject}" — cannot be asserted as written`,
  });

  it('keeps two wording gaps of one step apart, holds the test case at review and applies the answer to the line', () => {
    const store = new ClarificationStore(`${PROJECT}-a`, 'run-1');
    const results: any[] = [{
      tcKey: 'TC-001',
      status: 'NEEDS_CONTEXT',
      missing: [
        { kind: 'DATA', ruleId: 'UNRESOLVED_BINDING', stepIndex: 2, detail: 'Step 2: {{newPassword}} has no resolved value (run or complete Agent 04).' },
        audit('the existing password is preserved unchanged'),
        audit('the profile is saved properly somehow'),
      ],
    }];
    expect(writeBackClarifications(store, results, [tcOf('TC-001')])).toEqual({
      raised: 3, environment: 0, resolved: 0, manual: 0, notes: 0,
    });
    const review = store.listOpen({ owningStage: '03-test-case-reviewer' });
    // Both are raised within the same millisecond, so their order is not defined
    expect(review.map((c) => c.context.subject).sort()).toEqual(['the existing password is preserved unchanged', 'the profile is saved properly somehow']);
    const preserved = review.find((c) => c.context.subject === 'the existing password is preserved unchanged') as (typeof review)[number];

    const reviewed = {
      key: 'TC-001',
      hash: 'hash-1',
      type: 'Positive',
      featureId: 'F-01',
      reviewStatus: 'PASSED',
      selected: true,
      precondition: 'the user is signed in',
      testSteps: [
        { keyword: 'Given', description: 'the user opens the profile', testData: '', expectedResult: 'The "My Profile" dialog is displayed' },
        { keyword: 'When', description: 'the user saves the profile', testData: '', expectedResult: 'the existing password is preserved unchanged\nThe toast "Saved" is displayed' },
      ],
    };
    // Agent 03 does not evaluate the audit rule itself, so its own pass must not close the question unanswered
    expect(holdUnreadyTestCases([reviewed], store).held).toEqual(['TC-001']);
    expect(store.listOpen({ owningStage: '03-test-case-reviewer' })).toHaveLength(2);

    store.answer(preserved.id, 'The toast "Profile updated successfully" is displayed', 'qa-lead');
    expect(applyClarificationAnswers([reviewed], store)).toEqual([preserved.id]);
    expect(reviewed.testSteps[1].expectedResult).toBe('The toast "Profile updated successfully" is displayed\nThe toast "Saved" is displayed');
  });

  it('raises an interruption once for the project and closes it by itself on the next clean run', () => {
    const store = new ClarificationStore(`${PROJECT}-b`, 'run-1');
    const interrupted = () => ({ ...interruptedItem('page.goto: Timeout 30000ms exceeded.', 3) });
    const results: any[] = [
      { tcKey: 'TC-001', status: 'NEEDS_CONTEXT', missing: [interrupted()] },
      { tcKey: 'TC-002', status: 'NEEDS_CONTEXT', missing: [interrupted()] },
    ];
    expect(writeBackClarifications(store, results, [tcOf('TC-001'), tcOf('TC-002')])).toEqual({
      raised: 0, environment: 1, resolved: 0, manual: 0, notes: 0,
    });
    expect(store.listOpen({ owningStage: '03-test-case-reviewer' })).toEqual([]);
    expect(store.listOpen({ owningStage: 'ENVIRONMENT' })).toEqual([expect.objectContaining({
      ruleId: 'DISCOVERY_INTERRUPTED', question: expect.stringContaining('Nothing in the test cases needs to change'),
    })]);

    const clean: any[] = [{ tcKey: 'TC-001', status: 'GENERATED' }, { tcKey: 'TC-002', status: 'GENERATED' }];
    expect(writeBackClarifications(store, clean, [tcOf('TC-001'), tcOf('TC-002')]).resolved).toBe(1);
    expect(store.listOpen()).toEqual([]);
  });
});
