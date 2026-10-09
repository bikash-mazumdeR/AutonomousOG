/**
 * @fileoverview Unit tests for the gap classifier: every gap gets a rule id by kind and origin, and a fix hint where
 * code knows the fix.
 */

import { classifyGap, classifyGaps, hrefFactsFrom, ruleIdFor } from '../../agents/05-playwright-script-generator/validation/gapClassifier';
import { READINESS_RULE } from '../../core/readiness/readinessConstants';
import { MISSING_KINDS, MissingKind } from '../../core/readiness/readinessTypes';

describe('gap classifier', () => {
  it('maps every kind to a rule for code-noticed and model-reported gaps', () => {
    for (const kind of MISSING_KINDS) {
      expect(ruleIdFor(kind as MissingKind, 'discovery')).toMatch(/^[A-Z0-9_]+$/);
      expect(ruleIdFor(kind as MissingKind, 'model')).toMatch(/^[A-Z0-9_]+$/);
    }
    expect(ruleIdFor('LOCATOR', 'discovery')).toBe(READINESS_RULE.LOCATOR_NOT_FOUND);
    expect(ruleIdFor('STATE', 'discovery')).toBe(READINESS_RULE.STATE_NOT_REACHED);
    expect(ruleIdFor('PRECONDITION', 'discovery')).toBe(READINESS_RULE.PRECONDITION_NOT_ESTABLISHED);
    expect(ruleIdFor('DATA', 'discovery')).toBe(READINESS_RULE.DATA_VALUE_MISSING);
    expect(ruleIdFor('LOCATOR', 'model')).toBe(READINESS_RULE.MODEL_LOCATOR);
    expect(ruleIdFor('STATE', 'model')).toBe(READINESS_RULE.MODEL_STATE);
    expect(ruleIdFor('EXPECTED_RESULT', 'model')).toBe(READINESS_RULE.MODEL_EXPECTED_RESULT);
  });

  it('keeps a rule id the gap already has and takes the step from the detail', () => {
    const item = classifyGap({ kind: 'DATA', ruleId: READINESS_RULE.UNRESOLVED_BINDING, detail: 'Step 2: {{validPin}} has no value.' }, 'readiness');
    expect(item.ruleId).toBe(READINESS_RULE.UNRESOLVED_BINDING);
    expect(item.stepIndex).toBe(2);
    expect(item.fixHint).toBeUndefined();
  });

  it('marks a deliberate-input placeholder as generatable by the test data stage', () => {
    const unset = classifyGap({ kind: 'AUTH', ruleId: READINESS_RULE.CREDENTIAL_ENV_VAR, subject: 'ARIA_INVALID_PASSWORD', detail: 'Environment variable ARIA_INVALID_PASSWORD (for {{invalidPassword}}) is not set.' }, 'readiness');
    expect(unset.fixHint).toEqual(expect.objectContaining({ kind: 'DATA', binding: '{{invalidPassword}}', generatable: true, source: 'agent04' }));
    const real = classifyGap({ kind: 'AUTH', ruleId: READINESS_RULE.CREDENTIAL_ENV_VAR, detail: 'Environment variable APP_PASSWORD (for {{validPassword}}) is not set.' }, 'readiness');
    expect(real.fixHint).toBeUndefined();
  });

  it('offers an observed href for a link the gap names', () => {
    const facts = { hrefByName: hrefFactsFrom([{ elements: [{ accessibleName: 'Forgot password?', args: ['link', 'Forgot password?'], observed: { attributes: { href: '/reset' } } }] }]) };
    const [item] = classifyGaps([{ kind: 'LOCATOR', detail: 'Step 2: "Forgot password?" is not present.', names: ['Forgot password?'] }], 'model', facts);
    expect(item.ruleId).toBe(READINESS_RULE.MODEL_LOCATOR);
    expect(item.fixHint).toEqual(expect.objectContaining({ kind: 'LOCATOR', generatable: true, source: 'discovery', value: { name: 'Forgot password?', href: '/reset' } }));
  });
});
