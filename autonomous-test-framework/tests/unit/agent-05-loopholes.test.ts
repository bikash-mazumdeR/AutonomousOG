/**
 * @fileoverview Bodies that weaken a test while satisfying the step→assertion map must be rejected by the Agent 05
 * validator, and the faithful bodies that look like them must still be accepted.
 */

import { AutomationTestCase } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { PageContract } from '../../agents/05-playwright-script-generator/rendering/pomRenderer';
import { renderUiSpec } from '../../agents/05-playwright-script-generator/rendering/specRenderer';
import { GeneratedTest, validateGeneratedTest } from '../../agents/05-playwright-script-generator/validation/integrityValidator';

const tc: AutomationTestCase = {
  tcKey: 'TC-001',
  title: 'Empty access code shows the required error',
  type: 'Negative',
  priority: 'High',
  labels: [],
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
      expected: ['The error "Access code is required" is displayed', 'The error banner background is #FF0000'],
      testData: '{{validPin}}',
      data: [{ token: '{{validPin}}', fixtureKey: 'validPin' }],
    },
    {
      index: 3, keyword: 'Then', action: 'the user dismisses the error', expected: ['The error banner is no longer displayed', 'The PIN field is empty'], testData: '', data: [],
    },
  ],
};

const contract: PageContract = {
  fixture: 'featurePage',
  pageObject: 'F01Page',
  states: [{ name: 'start', urlPath: '/' }],
  members: [
    { name: 'openStart', kind: 'method', state: 'start', description: 'navigate' },
    { name: 'signIn', kind: 'method', state: 'start', description: 'signs in' },
    { name: 'signInForm', kind: 'locator', state: 'start', description: 'form' },
    { name: 'pinInput', kind: 'locator', state: 'start', description: 'input' },
    { name: 'submitButton', kind: 'locator', state: 'start', description: 'button' },
    { name: 'dismissButton', kind: 'locator', state: 'start', description: 'button' },
    { name: 'errorBanner', kind: 'locator', state: 'start', description: 'alert' },
  ],
};

const FORM = 'await expect(featurePage.signInForm).toBeVisible();';
const TEXT = "await expect(featurePage.errorBanner).toHaveText('Access code is required');";
const CSS = "await expect(featurePage.errorBanner).toHaveCSS('background-color', 'rgb(255, 0, 0)');";
const GONE = 'await expect(featurePage.errorBanner).not.toBeVisible();';
const EMPTY = "await expect(featurePage.pinInput).toHaveValue('');";
const ACT_1 = ['await featurePage.openStart();', FORM, 'await featurePage.pinInput.fill(data.validPin);', 'await featurePage.submitButton.click();'];
const ACT_3 = 'await featurePage.dismissButton.click();';

/** A body built from the faithful one: the step-2 assertion lines and the step-3 lines can be replaced. */
function entry(step2: string[], step2Listed: string[] = step2, step3: string[] = [GONE, EMPTY]): GeneratedTest {
  return {
    tcKey: 'TC-001',
    status: 'GENERATED',
    body: [...ACT_1, ...step2, ACT_3, ...step3].join('\n'),
    stepAssertions: [
      { stepIndex: 1, assertions: [FORM] },
      { stepIndex: 2, assertions: step2Listed },
      { stepIndex: 3, assertions: step3 },
    ],
  };
}

const validate = (gen: GeneratedTest) => validateGeneratedTest(gen, {
  mode: 'UI',
  tc,
  contract,
  harness: gen.body ? renderUiSpec({
    projectSlug: 'sample', featureId: 'F-01', sourceReviewId: 'r1', pageObject: 'F01Page', pomImport: '../pages/F01Page', fixtureImport: '../fixtures/test-data.json', envImport: '../../../helpers/env', storageImport: '../../../helpers/storage', tests: [{ tc, body: gen.body }],
  }) : '',
});

const errorsOf = (gen: GeneratedTest) => validate(gen).join('\n');

/** Validates with the storage keys an AUT profile declares, for a test case that carries the STORAGE_READ capability. */
const validateStored = (gen: GeneratedTest, storageKeys: string[]) => validateGeneratedTest(gen, {
  mode: 'UI', tc, contract, harness: '', storageKeys, capabilities: ['UI_DOM', 'STORAGE_READ', 'CSS_STYLE'],
});

describe('Agent 05 validator — faithful bodies still pass', () => {
  it('accepts the faithful body, including a negation the expected result states and an empty value it names', () => {
    expect(validate(entry([TEXT, CSS]))).toEqual([]);
  });

  it('accepts a statement listed under two steps when the body holds it twice', () => {
    const step3 = [GONE, EMPTY, FORM];
    const gen = entry([TEXT, CSS], [TEXT, CSS], step3);
    gen.stepAssertions = [{ stepIndex: 1, assertions: [FORM] }, { stepIndex: 2, assertions: [TEXT, CSS] }, { stepIndex: 3, assertions: [GONE, EMPTY, FORM] }];
    expect(gen.body?.split(FORM).length).toBe(3);
    expect(validate(gen)).toEqual([]);
  });

  it('accepts an escaped pipe in a regular expression and a function that only computes a polled subject', () => {
    const escaped = 'await expect(featurePage.errorBanner).toHaveText(/Access code is required\\|?/);';
    expect(validate(entry([escaped, CSS]))).toEqual([]);
    const polled = "await expect.poll(() => storedValue(page, 'Access code is required')).toBe('Access code is required');";
    const gen = entry([TEXT, CSS, polled]);
    expect(validateStored(gen, ['Access code is required'])).toEqual([]);
  });
});

describe('Agent 05 validator — weakened bodies are rejected', () => {
  it('rejects one assertion listed twice for a step, which silently drops an expected result', () => {
    expect(errorsOf(entry([TEXT], [TEXT, TEXT]))).toMatch(/lists the same assertion more than once/);
  });

  it('rejects one statement listed under more steps than the body holds it', () => {
    const gen = entry([TEXT, CSS]);
    gen.stepAssertions = [{ stepIndex: 1, assertions: [FORM] }, { stepIndex: 2, assertions: [TEXT, CSS] }, { stepIndex: 3, assertions: [GONE, EMPTY, TEXT] }];
    expect(errorsOf(gen)).toMatch(/listed under 2 steps but appears 1 time/);
  });

  it('rejects toContainText(\'\'), which every element satisfies', () => {
    const vacuous = "await expect(featurePage.errorBanner).toContainText('');";
    expect(errorsOf(entry([TEXT, vacuous]))).toMatch(/can never fail/);
  });

  it('rejects an empty value the step does not say is empty', () => {
    const empty = "await expect(featurePage.errorBanner).toHaveText('');";
    expect(errorsOf(entry([TEXT, CSS, empty]))).toMatch(/does not say it is empty/);
  });

  it('rejects a negated assertion that inverts the expected result', () => {
    const inverted = "await expect(featurePage.errorBanner).not.toHaveText('Access code is required');";
    expect(errorsOf(entry([inverted, CSS]))).toMatch(/asserts the opposite of the expected result/);
  });

  it('rejects not.toBeVisible() as a filler for an expected result that says something is displayed', () => {
    expect(errorsOf(entry([TEXT, GONE]))).toMatch(/asserts the opposite/);
  });

  it('rejects a regular expression with an alternative, or one that matches an empty text', () => {
    const alternative = 'await expect(featurePage.errorBanner).toHaveText(/Access code is required|/);';
    const optional = 'await expect(featurePage.errorBanner).toHaveText(/(Access code is required)?/);';
    expect(errorsOf(entry([alternative, CSS]))).toMatch(/accepts any of several texts/);
    expect(errorsOf(entry([optional, CSS]))).toMatch(/matches an empty text/);
  });

  it('rejects assertions inside a nested function that is never called', () => {
    const gen = entry([`const verify = async () => {\n${TEXT}\n${CSS}\n};`], [TEXT, CSS]);
    expect(errorsOf(gen)).toMatch(/inside a nested function/);
  });

  it('rejects assertions inside loops that may never run', () => {
    expect(errorsOf(entry([`for (const _ of []) {\n${TEXT}\n${CSS}\n}`], [TEXT, CSS]))).toMatch(/inside a loop/);
    expect(errorsOf(entry([`while (false) {\n${TEXT}\n${CSS}\n}`], [TEXT, CSS]))).toMatch(/inside a loop/);
  });

  it('rejects a storage key the AUT profile does not declare, or one the test case never names (found by eval:agent05)', () => {
    const undeclared = "await expect.poll(() => storedDaysFromNow(page, 'sessionExpiresAt')).toBe(30);";
    expect(validateStored(entry([TEXT, CSS, undeclared]), []).join('\n')).toMatch(/"sessionExpiresAt" is not declared in the AUT profile/);
    expect(validateStored(entry([TEXT, CSS, undeclared]), ['sessionExpiresAt']).join('\n')).toMatch(/the test case never names it/);
  });

  it('rejects a return that ends the test before its remaining steps', () => {
    expect(errorsOf(entry(['return;', TEXT, CSS], [TEXT, CSS]))).toMatch(/return is not allowed/);
  });
});

describe('Agent 05 validator — NEEDS_CONTEXT claims the input contradicts', () => {
  const needs = (kind: string, detail: string): GeneratedTest => ({ tcKey: 'TC-001', status: 'NEEDS_CONTEXT', missing: [{ kind: kind as any, detail }] });

  it('accepts a claim it cannot disprove', () => {
    expect(validate(needs('LOCATOR', 'Step 2: no contract member shows an error icon'))).toEqual([]);
  });

  it('rejects AUTH when the contract lists signIn()', () => {
    expect(errorsOf(needs('AUTH', 'the precondition needs a signed-in user'))).toMatch(/lists featurePage.signIn\(\)/);
  });

  it('rejects a kind the mode cannot have, and a step the test case does not have', () => {
    expect(errorsOf(needs('SLA', 'no response-time target'))).toMatch(/cannot be reported for a UI test case/);
    expect(errorsOf(needs('LOCATOR', 'Step 7 names an element the contract lacks'))).toMatch(/refers to step 7/);
  });

  it('keeps the names of what is missing only when they are the test case\'s own wording', () => {
    const named = (names: string[]): GeneratedTest => ({
      tcKey: 'TC-001', status: 'NEEDS_CONTEXT', missing: [{ kind: 'LOCATOR', detail: 'Step 1: no member for the form', names }],
    });
    // "sign-in form" is how step 1 writes it; a paraphrase could not be looked up and is sent back.
    expect(validate(named(['sign-in form']))).toEqual([]);
    expect(errorsOf(named(['login panel']))).toMatch(/missing\[0\]\.names: "login panel" is not written in TC-001/);
  });
});
