/**
 * @fileoverview The discovery planner's operations and literal rules: key names the step describes, whitespace and
 * sample literals, viewport sizes from the step's numbers, capability gating per operation, and the request fields
 * the planner is given (capabilities, auth phase, auth notes, executed actions).
 */

import {
  KEY_NAMES, PAGE_OPERATIONS, ELEMENT_OPERATIONS, buildPlannerRequest, validateNavigationPlan, viewportFromStep,
} from '../../agents/05-playwright-script-generator/discovery/navigationPlanner';
import { PageState } from '../../agents/05-playwright-script-generator/discovery/pageMap';
import { AutomationTestCase } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { ARBITRARY_SAMPLE, WHITESPACE_SAMPLE } from '../../agents/05-playwright-script-generator/constants';
import { CAPABILITY } from '../../core/capabilities/capabilities';

const state: PageState = {
  name: 'login',
  urlPath: '/login',
  authPhase: 'signedOut',
  elements: [
    { name: 'emailInput', strategy: 'role', args: ['textbox', 'Email'], tag: 'input', role: 'textbox', inputType: 'email' },
    { name: 'passwordInput', strategy: 'placeholder', args: ['Password'], tag: 'input', inputType: 'password' },
    { name: 'signInButton', strategy: 'role', args: ['button', 'Sign in'], tag: 'button', role: 'button' },
  ],
};

const testCase = (action: string, data: AutomationTestCase['steps'][number]['data'] = [], capabilities?: string[]): AutomationTestCase => ({
  tcKey: 'TC-001',
  title: 'planner ops',
  type: 'Negative',
  priority: 'High',
  labels: [],
  featureId: 'F-01',
  userStoryId: 'US-01',
  requirementRefs: [],
  objective: '',
  precondition: '',
  steps: [{
    index: 1, keyword: 'When', action, expected: ['Something is displayed'], testData: '', data,
  }],
  ...(capabilities ? { capabilities } : {}),
} as AutomationTestCase);

const validate = (tc: AutomationTestCase, actions: unknown[]) => validateNavigationPlan({ actions, stopReason: 'COMPLETE' }, state, tc, [state], 1);

describe('Agent 05 planner — operations', () => {
  it('offers exactly the element, page and goto operations of the skill', () => {
    expect([...ELEMENT_OPERATIONS]).toEqual(['fill', 'clear', 'click', 'dblclick', 'hover', 'focus', 'check', 'uncheck', 'selectOption', 'press', 'setInputFiles']);
    expect([...PAGE_OPERATIONS]).toEqual(['reload', 'goBack', 'goForward', 'pressKey', 'setViewport', 'openNewTab', 'closeTab']);
  });

  it('accepts clear and focus on an element, and rejects an empty fill with the clear hint', () => {
    expect(validate(testCase('the user clears the email field'), [{ stepIndex: 1, element: 'emailInput', op: 'clear' }]).errors).toEqual([]);
    expect(validate(testCase('the user focuses the email field'), [{ stepIndex: 1, element: 'emailInput', op: 'focus' }]).errors).toEqual([]);
    const { errors } = validate(testCase('the user clears the email field'), [{ stepIndex: 1, element: 'emailInput', op: 'fill', value: { literal: '' } }]);
    expect(errors).toEqual([expect.stringContaining('use "clear" to empty a field')]);
  });
});

describe('Agent 05 planner — literal rules', () => {
  it('accepts a key name the step describes, for press and pressKey, and rejects one it does not', () => {
    const tab = testCase('the user presses the Tab key', [], [CAPABILITY.UI_DOM, CAPABILITY.KEYBOARD_NAV]);
    expect(validate(tab, [{ stepIndex: 1, op: 'pressKey', value: { literal: 'Tab' } }]).errors).toEqual([]);
    const esc = testCase('the user presses Esc while the email field is focused');
    expect(validate(esc, [{ stepIndex: 1, element: 'emailInput', op: 'press', value: { literal: 'Escape' } }]).errors).toEqual([]);
    expect(validate(esc, [{ stepIndex: 1, element: 'emailInput', op: 'press', value: { literal: 'Enter' } }]).errors).toEqual([expect.stringContaining('does not describe pressing that key')]);
    expect(validate(esc, [{ stepIndex: 1, element: 'emailInput', op: 'press', value: { literal: 'Control+A' } }]).errors).toContainEqual(expect.stringContaining('is not a key name'));
    expect(KEY_NAMES).toContain('Shift+Tab');
  });

  it('accepts a whitespace literal only when the step says whitespace or spaces, and records it canonically', () => {
    const spaces = testCase('the user enters only spaces in the email field');
    const { plan, errors } = validate(spaces, [{ stepIndex: 1, element: 'emailInput', op: 'fill', value: { literal: ' ' } }]);
    expect(errors).toEqual([]);
    expect(plan?.actions[0].value).toEqual({ literal: WHITESPACE_SAMPLE });
    const other = testCase('the user enters an email');
    expect(validate(other, [{ stepIndex: 1, element: 'emailInput', op: 'fill', value: { literal: '  ' } }]).errors).toEqual([expect.stringContaining('does not say the field holds whitespace')]);
  });

  it('accepts the arbitrary sample for "a value" with no binding, never for a bound step or a valid credential', () => {
    const any = testCase('the user enters any value in the email field');
    expect(validate(any, [{ stepIndex: 1, element: 'emailInput', op: 'fill', value: { literal: ARBITRARY_SAMPLE } }]).errors).toEqual([]);
    const bound = testCase('the user enters {{email}} in the email field', [{ token: '{{email}}', fixtureKey: 'email' }]);
    expect(validate(bound, [{ stepIndex: 1, element: 'emailInput', op: 'fill', value: { literal: ARBITRARY_SAMPLE } }]).errors).toEqual([expect.stringContaining('describes no other value')]);
    // A bound step may still describe a second, unspecified value: the sample stands in for that one
    const mixed = testCase('the user enters {{email}} in the email field and an invalid password in the password field', [{ token: '{{email}}', fixtureKey: 'email' }]);
    expect(validate(mixed, [{ stepIndex: 1, element: 'passwordInput', op: 'fill', value: { literal: ARBITRARY_SAMPLE } }]).errors).toEqual([]);
    const credential = testCase('the user enters a valid password');
    expect(validate(credential, [{ stepIndex: 1, element: 'passwordInput', op: 'fill', value: { literal: ARBITRARY_SAMPLE } }]).errors).toEqual([expect.stringContaining('cannot stand in for a credential')]);
    const plain = testCase('the user enters their email');
    expect(validate(plain, [{ stepIndex: 1, element: 'emailInput', op: 'fill', value: { literal: ARBITRARY_SAMPLE } }]).errors).toEqual([expect.stringContaining('only for a step that says')]);
  });

  it('derives the viewport from the step: the number, n-1 for "below n", and a default height', () => {
    expect(viewportFromStep('the viewport is 1280px wide')).toBe('1280x800');
    expect(viewportFromStep('the browser is resized below 768px')).toBe('767x800');
    expect(viewportFromStep('the viewport is 375x667')).toBe('375x667');
    expect(viewportFromStep('the user resizes the window')).toBeNull();
    const tc = testCase('the viewport is narrower than 768px', [], [CAPABILITY.UI_DOM, CAPABILITY.VIEWPORT]);
    expect(validate(tc, [{ stepIndex: 1, op: 'setViewport', value: { literal: '767x800' } }]).errors).toEqual([]);
    expect(validate(tc, [{ stepIndex: 1, op: 'setViewport', value: { literal: '768x800' } }]).errors).toEqual([expect.stringContaining('is not the viewport step 1 describes ("767x800")')]);
  });
});

describe('Agent 05 planner — capability gating', () => {
  it('rejects a keyboard, viewport or tab operation the test case does not carry the capability for', () => {
    const tab = testCase('the user presses the Tab key');
    expect(validate(tab, [{ stepIndex: 1, op: 'pressKey', value: { literal: 'Tab' } }]).errors).toEqual([expect.stringContaining('needs the KEYBOARD_NAV capability')]);
    const viewport = testCase('the viewport is 1280px wide');
    expect(validate(viewport, [{ stepIndex: 1, op: 'setViewport', value: { literal: '1280x800' } }]).errors).toEqual([expect.stringContaining('needs the VIEWPORT capability')]);
    const tabs = testCase('the user opens a new tab');
    expect(validate(tabs, [{ stepIndex: 1, op: 'openNewTab' }]).errors).toEqual([expect.stringContaining('needs the MULTI_CONTEXT capability')]);
    expect(validate(testCase('the user opens a new tab', [], [CAPABILITY.UI_DOM, CAPABILITY.MULTI_CONTEXT]), [{ stepIndex: 1, op: 'openNewTab' }]).errors).toEqual([]);
  });

  it('lets Enter and Escape on a field through without a capability, and gates Tab on a field', () => {
    const enter = testCase('the user presses Enter in the password field');
    expect(validate(enter, [{ stepIndex: 1, element: 'passwordInput', op: 'press', value: { literal: 'Enter' } }]).errors).toEqual([]);
    const tab = testCase('the user presses Tab in the password field');
    expect(validate(tab, [{ stepIndex: 1, element: 'passwordInput', op: 'press', value: { literal: 'Tab' } }]).errors).toEqual([expect.stringContaining('needs the KEYBOARD_NAV capability')]);
  });
});

describe('Agent 05 planner — request', () => {
  it('tells the planner the capabilities, the auth phase of every state, the auth notes and what already ran', () => {
    const tc = testCase('the user presses the Tab key', [], [CAPABILITY.UI_DOM, CAPABILITY.KEYBOARD_NAV]);
    const alert: PageState = { ...state, name: 'loginWithAlert', variant: { alert: true } };
    const request = JSON.parse(buildPlannerRequest(tc, [state, alert], state, 1, [{ stepIndex: 1, element: 'emailInput', op: 'fill', value: { literal: '   ' } }], [], {
      authNotes: 'Sessions end on sign-out.', harnessMethods: ['signOut'],
    }));
    expect(request.testCase.capabilities).toEqual([CAPABILITY.UI_DOM, CAPABILITY.KEYBOARD_NAV]);
    expect(request.currentState).toMatchObject({ name: 'login', authPhase: 'signedOut' });
    expect(request.knownStates).toEqual([
      { name: 'login', urlPath: '/login', authPhase: 'signedOut' },
      { name: 'loginWithAlert', urlPath: '/login', authPhase: 'signedOut', alertShowing: true },
    ]);
    expect(request.authNotes).toBe('Sessions end on sign-out.');
    expect(request.harnessMethods).toEqual(['signOut']);
    expect(request.executedActions).toEqual([{ stepIndex: 1, element: 'emailInput', op: 'fill', literal: '   ' }]);
    // A test case with nothing recorded defaults to UI_DOM
    expect(JSON.parse(buildPlannerRequest(testCase('x'), [state], state, 1)).testCase.capabilities).toEqual([CAPABILITY.UI_DOM]);
  });
});
