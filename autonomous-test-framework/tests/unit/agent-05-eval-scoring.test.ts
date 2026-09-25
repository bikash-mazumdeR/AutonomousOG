/**
 * @fileoverview The eval:agent05 scoring rules, checked on hand-made outcomes (no model involved).
 */

import { EvalCase, scoreCase, summarize } from '../../evals/agent05/scoring';

const step = (index: number, expected: string[]) => ({
  index, keyword: 'When', action: `step ${index}`, expected, testData: '', data: [],
});
const tc = (tcKey: string, steps = [step(1, ['The banner shows "Saved"'])]): any => ({
  tcKey, title: tcKey, type: 'Positive', priority: 'High', labels: [], featureId: 'F-01', userStoryId: 'US-01', requirementRefs: [], objective: '', precondition: '', steps,
});

const evalCase: EvalCase = {
  name: 'scoring',
  description: '',
  mode: 'UI',
  testCases: [tc('TC-001'), tc('TC-002'), tc('TC-003'), tc('TC-004')],
  labels: {
    'TC-001': { expect: 'GENERATED', stepMembers: { 1: ['banner'] }, mustCall: ['signIn'] },
    'TC-002': { expect: 'NEEDS_CONTEXT', kinds: ['LOCATOR'] },
    'TC-003': { expect: ['GENERATED', 'NEEDS_CONTEXT'] },
    'TC-004': { expect: 'GENERATED', stepMembers: { 1: ['banner'] } },
  },
  twins: [['TC-001', 'TC-004']],
};

describe('eval:agent05 scoring', () => {
  const outcomes: any[] = [
    {
      tcKey: 'TC-001', status: 'GENERATED', attempts: 1, body: "await featurePage.signIn();\nawait expect(featurePage.banner).toHaveText('Saved');",
      stepAssertions: [{ stepIndex: 1, assertions: ["await expect(featurePage.banner).toHaveText('Saved');"] }],
    },
    { tcKey: 'TC-002', status: 'NEEDS_CONTEXT', attempts: 1, missing: [{ kind: 'DATA', detail: 'x' }] },
    { tcKey: 'TC-003', status: 'NEEDS_CONTEXT', attempts: 1, missing: [{ kind: 'EXPECTED_RESULT', detail: 'x' }] },
    {
      tcKey: 'TC-004', status: 'GENERATED', attempts: 2, body: `await expect(featurePage.form).toBeVisible(); // secret-value-9`,
      stepAssertions: [{ stepIndex: 1, assertions: ['await expect(featurePage.form).toBeVisible();'] }],
    },
  ];
  const score = scoreCase(evalCase, outcomes, ['secret-value-9']);

  it('scores decisions (a list label accepts either), gap kinds, elements, calls, secrets and quoted texts', () => {
    expect(score.decisions).toMatchObject({ correct: 4, total: 4 });
    expect(score.gapKinds).toMatchObject({ correct: 0, total: 1 });
    expect(score.stepMembers).toMatchObject({ hit: 1, total: 2, missed: ['TC-004 step 1: no mapped assertion targets banner'] });
    expect(score.mustCall).toMatchObject({ hit: 1, total: 1 });
    expect(score.secretsLeaked).toEqual(['TC-004']);
    expect(score.quotedAsText).toEqual({ asText: 1, total: 2 });
    expect(score.firstAttempt).toEqual({ valid: 1, total: 2 });
    expect(score.twinsDisagree).toEqual([]);
  });

  it('fails the suite on a leaked secret or a missed element, whatever the rest scores', () => {
    const { passed, metrics } = summarize([score], {
      decisionAccuracy: 0.9, gapKindAccuracy: 0, stepMemberRecall: 0.9, mustCallRecall: 1, blocked: 0, secretsLeaked: 0, twinsDisagree: 0,
    });
    expect(passed).toBe(false);
    expect(metrics.filter((m) => !m.pass).map((m) => m.name)).toEqual(['Steps asserted on the right element', 'Secrets written into a body']);
  });
});
