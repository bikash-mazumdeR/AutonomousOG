/**
 * @fileoverview Unit tests for the capability-aware validator: helpers gated by the test case's capabilities,
 * ordering rules, the B2 vocabulary, address normalisation, fuzzy divergences, absent(), the contradiction policy
 * and the endpoint / auth members the page object renders.
 */

import { AutomationTestCase } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { PageContract, MEMBER_KIND, renderPom } from '../../agents/05-playwright-script-generator/rendering/pomRenderer';
import { renderUiSpec, renderTags } from '../../agents/05-playwright-script-generator/rendering/specRenderer';
import {
  GeneratedTest, ValidationContext, validateGeneratedTest, validateGeneratedTestDetailed,
} from '../../agents/05-playwright-script-generator/validation/integrityValidator';
import { fuzzyEquals, semanticValueAccepted, statesNumber } from '../../agents/05-playwright-script-generator/validation/vocabulary';
import { normalizeAddress, normalizeQuotedTexts, isOtherOriginAddress } from '../../agents/05-playwright-script-generator/validation/normalize';
import { generateTestBodies } from '../../agents/05-playwright-script-generator/generation/testBodyGenerator';
import { renderFinalSpec } from '../../agents/05-playwright-script-generator/sub-agents/ui-script-generator';
import { manualRoutingReason, splitByReadiness } from '../../agents/05-playwright-script-generator/sub-agents/shared/featureContext';
import { CAPABILITY_HELPERS, DUPLICATE_NAVIGATION } from '../../agents/05-playwright-script-generator/constants';
import { SUPPORTED_CAPABILITIES } from '../../agents/05-playwright-script-generator/capabilities';
import { CAPABILITY, Capability } from '../../core/capabilities/capabilities';
import { READINESS_RULE } from '../../core/readiness/readinessConstants';
import { PageMap } from '../../agents/05-playwright-script-generator/discovery/pageMap';

jest.mock('p-limit', () => ({ __esModule: true, default: () => (fn: () => unknown) => fn() }), { virtual: true });

const AUT = 'https://app.example';

function testCase(overrides: Partial<AutomationTestCase> & { steps: AutomationTestCase['steps'] }): AutomationTestCase {
  return {
    tcKey: 'TC-001',
    title: 'Sample',
    type: 'Negative',
    priority: 'High',
    labels: [],
    featureId: 'F-01',
    userStoryId: 'US-01',
    requirementRefs: ['AC-1'],
    objective: '',
    precondition: 'the user is on the sign-in page',
    ...overrides,
  };
}

const step = (index: number, action: string, expected: string[], data: AutomationTestCase['steps'][number]['data'] = []) => ({
  index, keyword: 'When', action, expected, testData: '', data,
});

const contract: PageContract = {
  fixture: 'featurePage',
  pageObject: 'F01Page',
  states: [{ name: 'start', urlPath: '/login' }, { name: 'dashboard', urlPath: '/dashboard' }],
  auth: { signedInMember: 'welcomeHeading', signedOutMember: 'submitButton' },
  members: [
    { name: 'openStart', kind: 'method', state: 'start', description: 'navigate' },
    { name: 'signIn', kind: 'method', state: 'dashboard', description: 'sign in', landmark: 'welcomeHeading' },
    { name: 'emailInput', kind: 'locator', state: 'start', description: 'textbox', matchesText: 'Email' },
    { name: 'passwordInput', kind: 'locator', state: 'start', description: 'password input', matchesText: 'Password' },
    { name: 'submitButton', kind: 'locator', state: 'start', description: 'button', matchesText: 'Sign in' },
    { name: 'errorBanner', kind: 'locator', state: 'start', description: 'alert' },
    { name: 'logOutButton', kind: 'locator', state: 'dashboard', description: 'button', matchesText: 'Log out' },
    { name: 'welcomeHeading', kind: 'locator', state: 'dashboard', description: 'heading', matchesText: 'Welcome' },
    { name: 'termsLink', kind: 'locator', state: 'start', description: 'link', matchesText: 'Terms' },
    {
      name: 'postAuthLoginRequest', kind: 'endpoint', state: 'start', description: 'POST /auth/login', method: 'POST', pathPattern: '/auth/login', triggeredBy: 'click submitButton in state "start"',
    },
  ],
};

const harness = (tc: AutomationTestCase, body: string) => renderUiSpec({
  projectSlug: 'sample', featureId: 'F-01', sourceReviewId: 'r1', pageObject: 'F01Page', pomImport: '../pages/F01Page', fixtureImport: '../fixtures/test-data.json', envImport: '../../../helpers/env', storageImport: '../../../helpers/storage', tests: [{ tc, body }],
});

function context(tc: AutomationTestCase, body: string, extra: Partial<ValidationContext> = {}): ValidationContext {
  return {
    mode: 'UI', tc, contract, harness: harness(tc, body), origins: { aut: AUT, gateways: ['https://api.example'] }, storageKeys: ['sessionExpiresAt', 'rememberMe'], ...extra,
  };
}

function entry(body: string[], stepAssertions: GeneratedTest['stepAssertions'], extra: Partial<GeneratedTest> = {}): GeneratedTest {
  return { tcKey: 'TC-001', status: 'GENERATED', body: body.join('\n'), stepAssertions, ...extra };
}

const OPEN = 'await featurePage.openStart();';
const FORM = 'await expect(featurePage.submitButton).toBeVisible();';
const ERROR = "await expect(featurePage.errorBanner).toHaveText('Invalid credentials');";

describe('capability allow-list', () => {
  const tc = (capabilities: Capability[]) => testCase({
    capabilities,
    steps: [step(1, 'the user opens the sign-in page', ['The "Sign in" button is displayed']), step(2, 'the user submits the empty form', ['The error "Invalid credentials" is displayed', 'no request is sent to the gateway'])],
  });
  const body = [OPEN, 'const log = featurePage.recordRequests(featurePage.postAuthLoginRequest);', FORM, 'await featurePage.submitButton.click();', ERROR, 'expect(log.count()).toBe(0);'];
  const map: GeneratedTest['stepAssertions'] = [{ stepIndex: 1, assertions: [FORM] }, { stepIndex: 2, assertions: [ERROR, 'expect(log.count()).toBe(0);'] }];

  it('accepts a request log for a test case that carries NETWORK_OBSERVE, with the zero count after the page assertion', () => {
    const tcObserve = tc([CAPABILITY.UI_DOM, CAPABILITY.NETWORK_OBSERVE]);
    expect(validateGeneratedTest(entry(body, map), context(tcObserve, body.join('\n')))).toEqual([]);
  });

  it('rejects the same body for a test case without the capability, classified CAPABILITY_NOT_GRANTED', () => {
    // Wording that demands nothing beyond the page: the classifier adds no capability the tags omit
    const plain = testCase({
      capabilities: [CAPABILITY.UI_DOM],
      steps: [step(1, 'the user opens the sign-in page', ['The "Sign in" button is displayed']), step(2, 'the user submits the empty form', ['The error "Invalid credentials" is displayed'])],
    });
    const errors = validateGeneratedTest(entry(body, map), context(plain, body.join('\n')));
    expect(errors.join('\n')).toMatch(new RegExp(`${READINESS_RULE.CAPABILITY_NOT_GRANTED}: featurePage.recordRequests\\(\\) needs the capability NETWORK_OBSERVE`));
    expect(errors.join('\n')).toMatch(/featurePage.postAuthLoginRequest needs the capability NETWORK_OBSERVE/);
  });

  it('rejects a zero request count placed before any assertion of the step on what the page shows', () => {
    const early = [OPEN, 'const log = featurePage.recordRequests(featurePage.postAuthLoginRequest);', FORM, 'await featurePage.submitButton.click();', 'expect(log.count()).toBe(0);', ERROR];
    const errors = validateGeneratedTest(entry(early, map), context(tc([CAPABILITY.UI_DOM, CAPABILITY.NETWORK_OBSERVE]), early.join('\n')));
    expect(errors.join('\n')).toMatch(/runs before the application has answered/);
  });

  it('gates every helper of the allow-list by a supported capability', () => {
    Object.values(CAPABILITY_HELPERS).forEach((helper) => expect(SUPPORTED_CAPABILITIES.has(helper.capability)).toBe(true));
    expect(Object.values(CAPABILITY_HELPERS).some((helper) => helper.capability === CAPABILITY.NETWORK_SIMULATE)).toBe(false);
  });

  it('gates the storage, clock, viewport, keyboard, CSS and tab helpers', () => {
    const uses: Array<[string, Capability]> = [
      ["await expect.poll(() => storedValue(page, 'rememberMe', 'session')).toBe('true');", CAPABILITY.STORAGE_READ],
      ["await seedStorage(page, 'local', 'rememberMe', 'true');", CAPABILITY.STORAGE_SEED],
      ['await featurePage.travelDays(31);', CAPABILITY.CLOCK],
      ['await featurePage.setViewport(375, 800);', CAPABILITY.VIEWPORT],
      ['await featurePage.pressTab();', CAPABILITY.KEYBOARD_NAV],
      ["await expect(featurePage.errorBanner).toHaveCSS('color', 'rgb(255, 0, 0)');", CAPABILITY.CSS_STYLE],
      ['const tab = await featurePage.openNewTab();', CAPABILITY.MULTI_CONTEXT],
      ['const context = await browser.newContext();', CAPABILITY.MULTI_CONTEXT],
    ];
    uses.forEach(([statement, capability]) => {
      const ungated = [OPEN, FORM, 'await featurePage.submitButton.click();', ERROR, statement];
      const errors = validateGeneratedTest(entry(ungated, [{ stepIndex: 1, assertions: [FORM] }, { stepIndex: 2, assertions: [ERROR] }]), context(tc([CAPABILITY.UI_DOM]), ungated.join('\n')));
      expect(errors.join('\n')).toMatch(new RegExp(`${READINESS_RULE.CAPABILITY_NOT_GRANTED}: .* needs the capability ${capability}`));
    });
  });

  it('rejects page.keyboard and page.setViewportSize in favour of the page-object delegates', () => {
    const body2 = [OPEN, FORM, "await page.keyboard.press('Tab');", 'await featurePage.submitButton.click();', ERROR];
    const errors = validateGeneratedTest(entry(body2, [{ stepIndex: 1, assertions: [FORM] }, { stepIndex: 2, assertions: [ERROR] }]), context(tc([CAPABILITY.UI_DOM, CAPABILITY.KEYBOARD_NAV]), body2.join('\n')));
    expect(errors.join('\n')).toMatch(/page.keyboard is not allowed/);
  });
});

describe('clock ordering', () => {
  const tc = testCase({
    capabilities: [CAPABILITY.UI_DOM, CAPABILITY.CLOCK],
    steps: [step(1, 'the user signs in', ['The "Welcome" heading is displayed']), step(2, '31 days later the user reloads', ['The "Sign in" button is displayed'])],
  });
  const WELCOME = 'await expect(featurePage.welcomeHeading).toBeVisible();';
  const map: GeneratedTest['stepAssertions'] = [{ stepIndex: 1, assertions: [WELCOME] }, { stepIndex: 2, assertions: [FORM] }];

  it('accepts installClock() first, travelDays() followed by a reload', () => {
    const body = ['await featurePage.installClock();', 'await featurePage.signIn();', WELCOME, 'await featurePage.travelDays(31);', 'await page.reload();', FORM];
    const report = validateGeneratedTestDetailed(entry(body, map), context(tc, body.join('\n')));
    expect(report.errors).toEqual([]);
    expect(renderTags(tc, body.join('\n'))).toContain('@clock');
  });

  it('rejects a clock installed after the first navigation, and a travel not followed by a reload', () => {
    const body = ['await featurePage.signIn();', 'await featurePage.installClock();', WELCOME, 'await featurePage.travelDays(31);', FORM];
    const errors = validateGeneratedTest(entry(body, map), context(tc, body.join('\n'))).join('\n');
    expect(errors).toMatch(/installClock\(\) must be the first statement/);
    expect(errors).toMatch(/travelDays\(\) must be followed immediately by a reload or a navigation/);
  });
});

describe('duplicate navigation (TC-028 shape)', () => {
  it('rejects the opening navigation written twice in a row', () => {
    const tc = testCase({ steps: [step(1, 'the user opens the sign-in page', ['The "Sign in" button is displayed'])] });
    const body = [OPEN, OPEN, FORM];
    const errors = validateGeneratedTest(entry(body, [{ stepIndex: 1, assertions: [FORM] }]), context(tc, body.join('\n')));
    expect(errors.join('\n')).toMatch(new RegExp(`^${DUPLICATE_NAVIGATION}:`, 'm'));
  });
});

describe('vocabulary (B2)', () => {
  it('accepts toHaveAttribute("type", "password") for "masked", and toHaveCount(0) for "hidden"', () => {
    expect(semanticValueAccepted('The password field is masked', 'toHaveAttribute', 'type', 'password')).toBe(true);
    expect(semanticValueAccepted('The password field is masked', 'toHaveAttribute', 'type', 'text')).toBe(false);
    expect(semanticValueAccepted('The banner is hidden', 'toHaveCount', undefined, 0)).toBe(true);
    expect(semanticValueAccepted('opens in the same tab', 'toHaveAttribute', 'target', '_blank', true)).toBe(true);
    expect(semanticValueAccepted('opens in the same tab', 'toHaveAttribute', 'target', '_blank', false)).toBe(false);
  });

  it('reads numbers written as words', () => {
    expect(statesNumber('exactly one POST request is sent', 1)).toBe(true);
    expect(statesNumber('no request is sent', 0)).toBe(true);
    expect(statesNumber('the list shows 12 items', 12)).toBe(true);
    expect(statesNumber('the list shows 120 items', 12)).toBe(false);
  });

  it('lets a body assert the masked password without the word "password" in the step', () => {
    const tc = testCase({ steps: [step(1, 'the user opens the sign-in page', ['The password field is masked'])] });
    const MASKED = "await expect(featurePage.passwordInput).toHaveAttribute('type', 'password');";
    const body = [OPEN, MASKED];
    expect(validateGeneratedTest(entry(body, [{ stepIndex: 1, assertions: [MASKED] }]), context(tc, body.join('\n')))).toEqual([]);
  });
});

describe('address normalisation (TC-001 shape)', () => {
  it('turns an address on the application or a gateway into its path and leaves other origins alone', () => {
    const origins = { aut: AUT, gateways: ['https://api.example'] };
    expect(normalizeAddress('https://app.example/login', origins)).toBe('/login');
    expect(normalizeAddress('https://api.example/auth/login', origins)).toBe('/auth/login');
    expect(normalizeAddress('https://other.example/terms', origins)).toBeNull();
    expect(isOtherOriginAddress('https://other.example/terms', origins)).toBe(true);
    expect(normalizeQuotedTexts(['https://app.example/login', 'Sign in'], origins)).toEqual(['/login', 'Sign in']);
  });

  it('accepts toHaveURL("/login") for a quoted absolute address on the application', () => {
    const tc = testCase({
      steps: [step(1, 'the user navigates to "https://app.example/login"', ['the sign-in screen is displayed and the address bar still shows "https://app.example/login"'])],
    });
    const URL = "await expect(page).toHaveURL('/login');";
    const body = [OPEN, FORM, URL];
    expect(validateGeneratedTest(entry(body, [{ stepIndex: 1, assertions: [FORM, URL] }]), context(tc, body.join('\n')))).toEqual([]);
    const REGEX = 'await expect(page).toHaveURL(/\\/login$/);';
    const body2 = [OPEN, FORM, REGEX];
    expect(validateGeneratedTest(entry(body2, [{ stepIndex: 1, assertions: [FORM, REGEX] }]), context(tc, body2.join('\n')))).toEqual([]);
  });

  it('rejects the absolute address itself in toHaveURL, and accepts another origin only as a quoted href', () => {
    const tc = testCase({
      steps: [step(1, 'the user opens the sign-in page', ['the address bar shows "https://app.example/login"', 'the "Terms" link points to "https://other.example/terms"'])],
    });
    const ABSOLUTE = "await expect(page).toHaveURL('https://app.example/login');";
    const HREF = "await expect(featurePage.termsLink).toHaveAttribute('href', 'https://other.example/terms');";
    const bad = [OPEN, ABSOLUTE, HREF];
    expect(validateGeneratedTest(entry(bad, [{ stepIndex: 1, assertions: [ABSOLUTE, HREF] }]), context(tc, bad.join('\n'))).join('\n')).toMatch(/INT-013/);
    const PATH = "await expect(page).toHaveURL('/login');";
    const good = [OPEN, PATH, HREF];
    expect(validateGeneratedTest(entry(good, [{ stepIndex: 1, assertions: [PATH, HREF] }]), context(tc, good.join('\n')))).toEqual([]);
  });
});

describe('fuzzy divergences (B3)', () => {
  const tc = testCase({
    precondition: 'the user is signed in',
    steps: [step(1, 'the user signs in', ['The "Logout" button is displayed'])],
  });
  const BUTTON = "await expect(featurePage.logOutButton).toHaveText('Log out');";

  it('accepts "Log out" for "Logout" when the body lists the divergence, and reports it', () => {
    const body = ['await featurePage.signIn();', BUTTON];
    const report = validateGeneratedTestDetailed(entry(body, [{ stepIndex: 1, assertions: [BUTTON] }], { divergences: [{ stepIndex: 1, expected: 'Logout', actual: 'Log out' }] }), context(tc, body.join('\n')));
    expect(report.errors).toEqual([]);
    expect(report.divergences).toEqual([{ stepIndex: 1, expected: 'Logout', actual: 'Log out' }]);
  });

  it('asks for the divergence to be listed when the body does not, and rejects an invented one', () => {
    const body = ['await featurePage.signIn();', BUTTON];
    expect(validateGeneratedTest(entry(body, [{ stepIndex: 1, assertions: [BUTTON] }]), context(tc, body.join('\n'))).join('\n')).toMatch(/list it in "divergences"/);
    const invented = entry(body, [{ stepIndex: 1, assertions: [BUTTON] }], { divergences: [{ stepIndex: 1, expected: 'Logout', actual: 'Log out' }, { stepIndex: 1, expected: 'Welcome', actual: 'Hello' }] });
    expect(validateGeneratedTest(invented, context(tc, body.join('\n'))).join('\n')).toMatch(/is not a difference the validator found/);
  });

  it('counts a member whose locator text is the quoted text in another spelling as the same divergence', () => {
    const VISIBLE = 'await expect(featurePage.logOutButton).toBeVisible();';
    const body = ['await featurePage.signIn();', VISIBLE];
    const report = validateGeneratedTestDetailed(entry(body, [{ stepIndex: 1, assertions: [VISIBLE] }], { divergences: [{ stepIndex: 1, expected: 'Logout', actual: 'Log out' }] }), context(tc, body.join('\n')));
    expect(report.errors).toEqual([]);
    expect(fuzzyEquals('Sign in...', 'Sign in…')).toBe(true);
    expect(fuzzyEquals('Log out', 'Sign out')).toBe(false);
  });
});

describe('absent(text) and unasserted clauses', () => {
  const tc = testCase({
    steps: [step(1, 'the user opens the sign-in page', ['The "Sign in" button is displayed and the text "Welcome back" is not displayed'])],
  });

  it('accepts absent() with toHaveCount(0) for a quoted text the step says is not shown', () => {
    const GONE = "await expect(featurePage.absent('Welcome back')).toHaveCount(0);";
    const body = [OPEN, FORM, GONE];
    expect(validateGeneratedTest(entry(body, [{ stepIndex: 1, assertions: [FORM, GONE] }]), context(tc, body.join('\n')))).toEqual([]);
  });

  it('rejects absent() in a positive assertion', () => {
    const SHOWN = "await expect(featurePage.absent('Welcome back')).toBeVisible();";
    const body = [OPEN, FORM, SHOWN];
    expect(validateGeneratedTest(entry(body, [{ stepIndex: 1, assertions: [FORM, SHOWN] }]), context(tc, body.join('\n'))).join('\n')).toMatch(/absent\(\) is for absence only/);
  });

  it('keeps a proper clause declared unasserted and rejects a whole line', () => {
    const partial = testCase({ steps: [step(1, 'the user submits', ['The error "Invalid credentials" is displayed and the field shakes'])] });
    const body = [OPEN, ERROR];
    const ok = validateGeneratedTestDetailed(entry(body, [{ stepIndex: 1, assertions: [ERROR] }], { unasserted: [{ stepIndex: 1, clause: 'the field shakes', reason: 'no member shows a shake' }] }), context(partial, body.join('\n')));
    expect(ok.errors).toEqual([]);
    expect(ok.unasserted).toEqual([{ stepIndex: 1, clause: 'the field shakes', reason: 'no member shows a shake' }]);
    const whole = entry(body, [{ stepIndex: 1, assertions: [ERROR] }], { unasserted: [{ stepIndex: 1, clause: 'The error "Invalid credentials" is displayed and the field shakes', reason: 'x' }] });
    expect(validateGeneratedTest(whole, context(partial, body.join('\n'))).join('\n')).toMatch(/is the whole line/);
  });
});

describe('NEEDS_CONTEXT subjects and the contradiction policy', () => {
  const tc = testCase({ steps: [step(1, 'the user opens the sign-in page', ['The "Sign in" button is displayed'])] });

  it('requires a subject on a model EXPECTED_RESULT gap', () => {
    const noSubject: GeneratedTest = { tcKey: 'TC-001', status: 'NEEDS_CONTEXT', missing: [{ kind: 'EXPECTED_RESULT', detail: 'Step 1: unclear' }] };
    expect(validateGeneratedTest(noSubject, context(tc, '')).join('\n')).toMatch(/must give "subject"/);
    const withSubject: GeneratedTest = { tcKey: 'TC-001', status: 'NEEDS_CONTEXT', missing: [{ kind: 'EXPECTED_RESULT', stepIndex: 1, subject: 'The "Sign in" button is displayed', detail: 'Step 1: unclear' }] };
    expect(validateGeneratedTest(withSubject, context(tc, ''))).toEqual([]);
  });

  it('parks a body rejected twice for the same reasons as NEEDS_CONTEXT VALIDATION_CONTRADICTION, never BLOCKED', async () => {
    const invalid = entry([OPEN, "await expect(featurePage.submitButton).toHaveText('Invented');"], [{ stepIndex: 1, assertions: ["await expect(featurePage.submitButton).toHaveText('Invented');"] }]);
    const chat = jest.fn(async () => JSON.stringify({ tests: [invalid] }));
    const [outcome] = await generateTestBodies({
      mode: 'UI', featureId: 'F-01', testCases: [tc], contract, systemPrompt: 'x', priorReviewFindings: [], maxRetries: 2, concurrency: 1, renderHarness: harness,
    }, chat);
    expect(chat).toHaveBeenCalledTimes(2);
    expect(outcome.status).toBe('NEEDS_CONTEXT');
    expect(outcome.missing?.[0]).toMatchObject({ kind: 'EXPECTED_RESULT', ruleId: READINESS_RULE.VALIDATION_CONTRADICTION, stepIndex: 1 });
    expect(outcome.missing?.[0].detail).toMatch(/Invented/);
    expect(outcome.body).toBeUndefined();
  });

  it('still blocks an unparsable reply', async () => {
    const [outcome] = await generateTestBodies({
      mode: 'UI', featureId: 'F-01', testCases: [tc], contract, systemPrompt: 'x', priorReviewFindings: [], maxRetries: 0, concurrency: 1, renderHarness: harness,
    }, async () => 'not json');
    expect(outcome.status).toBe('BLOCKED');
  });
});

describe('capability routing fallback', () => {
  const profile: any = {
    baseURL: AUT, baseUrlEnv: 'AUT_BASE_URL', auth: { strategy: 'form' }, browsers: ['chromium'], storageKeys: [],
  };

  it('routes NETWORK_SIMULATE, UNOBSERVABLE, EXTERNAL and API_DIRECT-in-UI to MANUAL with the reason', () => {
    const simulated = testCase({ tcKey: 'TC-007', steps: [step(1, 'the user submits', ['the gateway returns a 500 response and the error is displayed'])] });
    const reason = manualRoutingReason(simulated, 'UI');
    expect(reason).toMatch(/NETWORK_SIMULATE/);
    expect(manualRoutingReason(testCase({ tcKey: 'TC-008', type: 'API', steps: [step(1, 'x', ['the "Done" text is displayed'])] }), 'UI')).toMatch(/API_DIRECT/);
    expect(manualRoutingReason(testCase({ steps: [step(1, 'x', ['the "Done" text is displayed'])] }), 'UI')).toBeNull();
    const { ready, notReady } = splitByReadiness([simulated], profile, 'UI', {});
    expect(ready).toEqual([]);
    expect(notReady[0]).toMatchObject({ tcKey: 'TC-007', status: 'MANUAL', missing: [{ ruleId: READINESS_RULE.CAPABILITY_UNSUPPORTED }] });
  });
});

describe('endpoint and auth members', () => {
  const map: PageMap = {
    version: 3,
    featureId: 'F-01',
    states: [
      {
        name: 'start',
        urlPath: '/login',
        entryPath: '/login',
        elements: [
          { name: 'emailInput', strategy: 'label', args: ['Email'], tag: 'input', role: 'textbox' },
          { name: 'passwordInput', strategy: 'label', args: ['Password'], tag: 'input', inputType: 'password' },
          { name: 'submitButton', strategy: 'role', args: ['button', 'Sign in'], tag: 'button', role: 'button', accessibleName: 'Sign in' },
        ],
      },
      {
        name: 'dashboard',
        urlPath: '/dashboard',
        elements: [
          { name: 'welcomeHeading', strategy: 'text', args: ['Welcome'], tag: 'h1', role: 'heading' },
          { name: 'logOutButton', strategy: 'role', args: ['button', 'Log out'], tag: 'button', role: 'button', accessibleName: 'Log out' },
        ],
      },
      { name: 'loginWithAlert', urlPath: '/login', elements: [{ name: 'alert', strategy: 'role', args: ['alert'], tag: 'div', role: 'alert' }] },
    ],
    auth: {
      loginState: 'start', signedInState: 'dashboard', identifier: 'emailInput', password: 'passwordInput', submit: 'submitButton', identifierEnv: 'APP_EMAIL', passwordEnv: 'APP_PASSWORD',
      probe: {
        capturedAt: '2026-10-09T00:00:00Z',
        failedSignIn: {
          state: 'start', reachedState: 'loginWithAlert', identifierFixtureKey: 'ariaProbeInvalidEmail', passwordFixtureKey: 'ariaProbeInvalidPassword',
          actions: [{ element: 'emailInput', op: 'fill', param: 'emailInput' }, { element: 'passwordInput', op: 'fill', param: 'passwordInput' }, { element: 'submitButton', op: 'click' }],
        },
      },
      signOut: { state: 'dashboard', reachedState: 'start', actions: [{ element: 'logOutButton', op: 'click' }] },
    },
    network: [
      {
        id: 'r1', name: 'postAuthLoginRequest', method: 'POST', origin: 'https://api.example', pathPattern: '/auth/login', pathSample: '/auth/login', bodyKeys: ['email', 'password'], authHeader: 'none', triggeredBy: { state: 'start', element: 'submitButton', op: 'click' }, count: 1,
      },
      {
        id: 'r2', name: 'getUsersRequest', method: 'GET', origin: AUT, pathPattern: '/api/users/*', pathSample: '/api/users/42', triggeredBy: { state: 'dashboard', op: 'goto' }, count: 2,
      },
    ],
  };

  it('renders one endpoint getter per observed request, with a host only for another origin, and never a URL', () => {
    const pom = renderPom(map, {
      className: 'F01Page', projectSlug: 'p', basePageImport: '../../../pages/BasePage', envHelperImport: '../../../helpers/env', autOrigin: AUT,
      fixtureValues: { ariaProbeInvalidEmail: 'aria_probe_1@example.invalid', ariaProbeInvalidPassword: 'aria-probe-1' },
    });
    expect(pom.code).toContain("import { BasePage, Endpoint } from '../../../pages/BasePage';");
    expect(pom.code).toContain("get postAuthLoginRequest(): Endpoint {\n    return { method: \"POST\", pathPattern: \"/auth/login\", host: \"api.example\" };");
    expect(pom.code).toContain('get getUsersRequest(): Endpoint {\n    return { method: "GET", pathPattern: "/api/users/*" };');
    expect(pom.code).not.toMatch(/https?:\/\//);
    const endpoints = pom.contract.members.filter((member) => member.kind === MEMBER_KIND.ENDPOINT);
    expect(endpoints.map((member) => [member.name, member.method, member.pathPattern, member.triggeredBy])).toEqual([
      ['postAuthLoginRequest', 'POST', '/auth/login', 'click submitButton in state "start"'],
      ['getUsersRequest', 'GET', '/api/users/*', 'goto in state "dashboard"'],
    ]);
  });

  it('renders failSignIn() and signOut() from the recorded actions and exposes the sign-in landmarks', () => {
    const pom = renderPom(map, {
      className: 'F01Page', projectSlug: 'p', basePageImport: 'BasePage', envHelperImport: 'env', autOrigin: AUT,
      fixtureValues: { ariaProbeInvalidEmail: 'aria_probe_1@example.invalid', ariaProbeInvalidPassword: 'aria-probe-1' },
    });
    expect(pom.code).toContain('async failSignIn(): Promise<void> {\n    await this.emailInput.fill("aria_probe_1@example.invalid");\n    await this.passwordInput.fill("aria-probe-1");\n    await this.submitButton.click();\n  }');
    expect(pom.code).toContain('async signOut(): Promise<void> {\n    await this.logOutButton.click();\n  }');
    const names = pom.contract.members.filter((member) => member.kind === MEMBER_KIND.METHOD).map((member) => member.name);
    expect(names).toEqual(expect.arrayContaining(['signIn', 'failSignIn', 'signOut']));
    expect(pom.contract.auth).toEqual({ signedInMember: 'welcomeHeading', signedOutMember: 'submitButton' });
    expect(pom.contract.members.find((member) => member.name === 'signIn')?.landmark).toBe('welcomeHeading');
  });

  it('drops failSignIn() when the probe values are not in the fixture', () => {
    const pom = renderPom(map, { className: 'F01Page', projectSlug: 'p', basePageImport: 'BasePage', envHelperImport: 'env' });
    expect(pom.code).not.toContain('failSignIn');
    expect(pom.code).toContain('async signOut()');
  });
});

describe('session grouping', () => {
  const base = {
    projectSlug: 'p', featureId: 'F-01', sourceReviewId: 'r1', pageObject: 'F01Page', pomImport: '../pages/F01Page', fixtureImport: '../fixtures/test-data.json', envImport: '../../../helpers/env', storageImport: '../../../helpers/storage',
  };
  const signedIn = (tcKey: string, capabilities: Capability[] = [CAPABILITY.UI_DOM]) => testCase({ tcKey, capabilities, steps: [step(1, 'x', ['The "Welcome" heading is displayed'])] });

  it('keeps a CLOCK test out of the shared signed-in session', () => {
    const plain = 'await featurePage.signIn();\nawait expect(featurePage.welcomeHeading).toBeVisible();';
    const clock = 'await featurePage.installClock();\nawait featurePage.signIn();\nawait featurePage.travelDays(31);\nawait page.reload();\nawait expect(featurePage.submitButton).toBeVisible();';
    const tests = [
      { tc: signedIn('TC-001'), body: plain }, { tc: signedIn('TC-002'), body: plain }, { tc: signedIn('TC-003', [CAPABILITY.UI_DOM, CAPABILITY.CLOCK]), body: clock },
    ];
    const spec = renderFinalSpec(base, tests, ['signIn']);
    const sessionStart = spec.content.indexOf('signed-in session');
    expect(sessionStart).toBeGreaterThan(0);
    const fresh = spec.content.slice(0, sessionStart);
    expect(fresh).toContain('[TC-003]');
    expect(fresh).toContain('"@clock"');
    expect(spec.content.slice(sessionStart)).toContain('[TC-001]');
    expect(spec.content.slice(sessionStart)).not.toContain('[TC-003]');
  });
});
