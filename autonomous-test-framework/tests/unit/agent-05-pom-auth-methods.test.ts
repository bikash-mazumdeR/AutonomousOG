/**
 * @fileoverview The harness-performed preconditions, end to end across the discovery and rendering shapes: the page map
 * records a verified sign-out (actions across the signed-in state, its menu and its dialog) and the auth probe's
 * failed sign-in (two fixture-bound values and a click); the page object renders them as `signOut()` and
 * `failSignIn()` with each action's element resolved in the state it ran in; and the validator accepts a body that
 * performs the precondition as that one method call.
 */

import { AutomationTestCase } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { METHOD_OPERATION } from '../../agents/05-playwright-script-generator/constants';
import { PAGE_MAP_VERSION, PageMap } from '../../agents/05-playwright-script-generator/discovery/pageMap';
import { PreconditionAction, preconditionActionsFor } from '../../agents/05-playwright-script-generator/discovery/flowExtractor';
import { renderPom } from '../../agents/05-playwright-script-generator/rendering/pomRenderer';
import { renderUiSpec } from '../../agents/05-playwright-script-generator/rendering/specRenderer';
import { GeneratedTest, validateGeneratedTest } from '../../agents/05-playwright-script-generator/validation/integrityValidator';
import { analyzeWithAST, FILE_TYPE, FINDING_SEVERITY } from '../../core/automation-reviewer/ReviewRules';

const role = (name: string, args: string[], tag = 'button') => ({ name, strategy: 'role' as const, args, tag, role: args[0], accessibleName: args[1] });
const emailInput = { name: 'emailInput', strategy: 'label' as const, args: ['Email'], tag: 'input', role: 'textbox', inputType: 'email' };
const passwordInput = { name: 'passwordInput', strategy: 'label' as const, args: ['Password'], tag: 'input', role: 'textbox', inputType: 'password' };
const signInButton = role('signInButton', ['button', 'Sign in']);
const welcomeHeading = role('welcomeHeading', ['heading', 'Welcome'], 'h1');

/** A v3 page map: the login form, its alert variant, the signed-in start and the two overlays the sign-out goes through. */
const map: PageMap = {
  version: PAGE_MAP_VERSION,
  featureId: 'F-01',
  states: [
    { name: 'login', urlPath: '/login', entryPath: '/login', authPhase: 'signedOut', elements: [emailInput, passwordInput, signInButton, welcomeHeading] },
    {
      name: 'loginWithAlert', urlPath: '/login', authPhase: 'signedOut', variant: { alert: true },
      elements: [{ name: 'loginErrorAlert', strategy: 'role', args: ['alert'], tag: 'div', role: 'alert' }, emailInput, passwordInput, signInButton, welcomeHeading],
    },
    { name: 'start', urlPath: '/', authPhase: 'signedIn', elements: [role('accountButton', ['button', 'Account'])] },
    { name: 'startMenu', urlPath: '/', overlay: { role: 'menu' }, authPhase: 'signedIn', elements: [role('logoutMenuItem', ['menuitem', 'Logout'], 'div')] },
    { name: 'startLogOutDialog', urlPath: '/', overlay: { role: 'alertdialog', name: 'Log out?' }, authPhase: 'signedIn', elements: [role('logOutButton', ['button', 'Log out'])] },
  ],
  traces: [],
  flows: [],
  auth: {
    loginState: 'login',
    signedInState: 'start',
    identifier: 'emailInput',
    password: 'passwordInput',
    submit: 'signInButton',
    identifierEnv: 'APP_EMAIL',
    passwordEnv: 'APP_PASSWORD',
    probe: {
      capturedAt: '2026-10-09T00:00:00.000Z',
      failedSignIn: {
        state: 'login',
        actions: [
          { element: 'emailInput', op: 'fill', param: 'ariaProbeInvalidEmail', state: 'login' },
          { element: 'passwordInput', op: 'fill', param: 'ariaProbeInvalidPassword', state: 'login' },
          { element: 'signInButton', op: 'click', state: 'login' },
        ],
        identifierFixtureKey: 'ariaProbeInvalidEmail',
        passwordFixtureKey: 'ariaProbeInvalidPassword',
        reachedState: 'loginWithAlert',
      },
    },
    // The sign-out starts signed in and goes through a menu and a dialog: three states, one element in each
    signOut: {
      state: 'start',
      actions: [
        { element: 'accountButton', op: 'click', state: 'start' },
        { element: 'logoutMenuItem', op: 'click', state: 'startMenu' },
        { element: 'logOutButton', op: 'click', state: 'startLogOutDialog' },
      ],
      reachedState: 'login',
    },
  },
};

const fixtureValues = { ariaProbeInvalidEmail: 'aria_probe_7f3a@example.invalid', ariaProbeInvalidPassword: 'Probe-7f3a-x' };
const options = {
  className: 'LoginPage', basePageImport: '../../../pages/BasePage', projectSlug: 'sample', envHelperImport: '../../../helpers/env', fixtureValues,
};

const tc = (precondition: string): AutomationTestCase => ({
  tcKey: 'TC-036',
  title: 'Login page after logout',
  type: 'Positive',
  priority: 'High',
  labels: [],
  featureId: 'F-01',
  userStoryId: 'US-01',
  requirementRefs: ['AC-6'],
  objective: '',
  precondition,
  steps: [{
    index: 1, keyword: 'Then', action: 'the login page is displayed', expected: ['The "Welcome" heading is displayed'], testData: '', data: [],
  }],
});

describe('Agent 05 page object — harness-performed preconditions', () => {
  const { code, contract, memberBySignature } = renderPom(map, options);

  it('renders signOut() with each action resolved in the state it ran in', () => {
    expect(code).toContain('  async signOut(): Promise<void> {\n    await this.accountButton.click();\n    await this.logoutMenuItem.click();\n    await this.logOutButton.click();\n  }');
    expect(contract.members.find((member) => member.name === 'signOut')).toMatchObject({ kind: 'method', state: 'start', reachedState: 'login' });
    expect(contract.members.find((member) => member.name === 'signOut')?.description).toContain('lands on the "login" state');
  });

  it('renders failSignIn() with the probe values in the order its actions name them, and the shared login members', () => {
    expect(code).toContain('  async failSignIn(): Promise<void> {\n    await this.emailInput.fill("aria_probe_7f3a@example.invalid");\n'
      + '    await this.passwordInput.fill("Probe-7f3a-x");\n    await this.signInButton.click();\n  }');
    expect(contract.members.find((member) => member.name === 'failSignIn')).toMatchObject({ kind: 'method', state: 'login', reachedState: 'loginWithAlert' });
    // The login form's controls are one member each, verified in both the plain and the alert state
    expect(contract.members.find((member) => member.name === 'emailInput')).toMatchObject({ kind: 'locator', states: ['login', 'loginWithAlert'] });
    expect(memberBySignature.size).toBe(8);
    expect(analyzeWithAST(code, FILE_TYPE.POM).findings.filter((finding) => finding.severity === FINDING_SEVERITY.BLOCKER)).toEqual([]);
  });

  it('renders failSignIn() only when the fixture holds both probe values, and signOut() regardless', () => {
    const without = renderPom(map, { ...options, fixtureValues: { ariaProbeInvalidEmail: fixtureValues.ariaProbeInvalidEmail } });
    expect(without.code).not.toContain('async failSignIn()');
    expect(without.code).toContain('async signOut()');
    expect(without.contract.members.map((member) => member.name)).not.toContain('failSignIn');
  });

  it('drops signOut() when an element of a later state is no longer verified, instead of rendering a sign-out that cannot run', () => {
    const stale: PageMap = { ...map, states: map.states.map((state) => (state.name === 'startMenu' ? { ...state, elements: [] } : state)) };
    const rendered = renderPom(stale, options);
    expect(rendered.code).not.toContain('async signOut()');
    expect(rendered.code).toContain('async failSignIn()');
  });
});

describe('Agent 05 validator — a precondition performed as the harness method', () => {
  const { contract, memberBySignature } = renderPom(map, options);
  const harness = (testCase: AutomationTestCase, body: string) => renderUiSpec({
    projectSlug: 'sample', featureId: 'F-01', sourceReviewId: 'r1', pageObject: 'LoginPage', pomImport: '../pages/LoginPage', fixtureImport: '../fixtures/test-data.json', envImport: '../../../helpers/env', storageImport: '../../../helpers/storage', tests: [{ tc: testCase, body }],
  });
  const assertion = "await expect(featurePage.welcomeHeading).toHaveText('Welcome');";
  const entry = (testCase: AutomationTestCase, body: string): GeneratedTest => ({ tcKey: testCase.tcKey, status: 'GENERATED', body, stepAssertions: [{ stepIndex: 1, assertions: [assertion] }] });
  const validate = (testCase: AutomationTestCase, body: string, preconditionActions: PreconditionAction[]) => validateGeneratedTest(entry(testCase, body), {
    mode: 'UI', tc: testCase, contract, harness: harness(testCase, body), preconditionActions,
  });

  it('maps the discovery trace of a sign-out precondition to the signOut() call and accepts a body that performs it', () => {
    const loggedOut = tc('the user has logged out and is on the Login page');
    const trace = {
      tcKey: loggedOut.tcKey, runs: [{ state: 'start', reachedState: 'login', actions: [{ stepIndex: 0, state: 'start', op: METHOD_OPERATION, method: 'signOut' as const }] }], stateAfterStep: { 0: 'login', 1: 'login' },
    };
    const actions = preconditionActionsFor(loggedOut, trace, map, memberBySignature);
    expect(actions).toEqual([{ member: 'signOut', op: METHOD_OPERATION }]);
    expect(validate(loggedOut, `await featurePage.openStart();\nawait featurePage.signOut();\n${assertion}`, actions || [])).toEqual([]);
    expect(validate(loggedOut, `await featurePage.openStart();\n${assertion}`, actions || [])).toEqual([expect.stringContaining('featurePage.signOut(). The body does not perform them.')]);
  });

  it('accepts a body that performs a failed sign-in precondition as failSignIn()', () => {
    const failed = tc('the error banner is visible after a failed sign-in');
    const actions = [{ member: 'failSignIn', op: METHOD_OPERATION }];
    expect(validate(failed, `await featurePage.openLogin();\nawait featurePage.failSignIn();\n${assertion}`, actions)).toEqual([]);
    expect(validate(failed, `await featurePage.openLogin();\n${assertion}\nawait featurePage.failSignIn();`, actions)).toEqual([expect.stringContaining('The body asserts before they are complete.')]);
  });
});
