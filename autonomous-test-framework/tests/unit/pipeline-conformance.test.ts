/**
 * @fileoverview Two rules that tie the pipeline to the requirement: a stage works on approved input only, and a
 * reviewed test case is checked against the wording of the criteria it cites.
 */

import { ALLOW_UNAPPROVED_ENV, unapprovedInputReason, upstreamStage } from '../../core/pipeline/upstreamApproval';
import { citedText, coverageAfterReview, ungroundedExpectations } from '../../core/requirements/conformance';

const STAGES = [
  { id: '01-analyze', name: 'Requirement Analyzer' }, { id: '02-generate', name: 'Test Case Generator' }, { id: '03-review', name: 'Test Case Reviewer' },
];

describe('Pipeline — a stage works on approved input', () => {
  it('names the stage before it as its input, and none for the first', () => {
    expect(upstreamStage(STAGES, '02-generate')).toEqual(STAGES[0]);
    expect(upstreamStage(STAGES, '01-analyze')).toBeNull();
    expect(upstreamStage(STAGES, 'not-a-stage')).toBeNull();
  });

  it('lets a stage start when the stage before it was approved', () => {
    expect(unapprovedInputReason(STAGES, '02-generate', { '01-analyze': { approval: 'APPROVED' } }, {})).toBeNull();
    expect(unapprovedInputReason(STAGES, '01-analyze', {}, {})).toBeNull();
  });

  it.each(['REJECTED', 'PENDING', undefined])('refuses to start on input whose approval is %s', (approval) => {
    const reason = unapprovedInputReason(STAGES, '03-review', { '02-generate': { approval } }, {});
    expect(reason).toMatch(/"Test Case Generator" has not been approved/);
  });

  it('can be told to run on unapproved input on purpose', () => {
    expect(unapprovedInputReason(STAGES, '03-review', {}, { [ALLOW_UNAPPROVED_ENV]: 'true' })).toBeNull();
  });
});

const story = {
  id: 'US-01',
  acceptanceCriteria: [
    "Saving shows the message 'Profile updated' within 3 seconds",
    'An email without an @ is rejected with the message "Enter a valid email"',
    'The phone field accepts at most 15 digits',
  ],
  businessRules: ['A user may change the display name 5 times per day'],
};
const tc = (key: string, requirementRefs: string[], expected: string[], reviewStatus = 'PASSED') => ({
  key, userStoryId: 'US-01', requirementRefs, reviewStatus, testSteps: expected.map((expectedResult) => ({ expectedResult })),
});

describe('Review — expected results against the cited criteria', () => {
  it('reads the text a reference names', () => {
    expect(citedText(story, 'AC-2')).toMatch(/Enter a valid email/);
    expect(citedText(story, 'BR-1')).toMatch(/5 times per day/);
    expect(citedText(story, 'AC-9')).toBeNull();
    expect(citedText(story, 'nonsense')).toBeNull();
  });

  it('finds nothing when every stated value is in the cited criteria', () => {
    expect(ungroundedExpectations(tc('TC-1', ['AC-1'], ["The message 'Profile updated' is displayed within 3 seconds"]), story)).toEqual([]);
    expect(ungroundedExpectations(tc('TC-2', ['AC-3'], ['A phone number of 15 digits is accepted', 'The value {{validPhone}} is shown']), story)).toEqual([]);
  });

  it('flags a quoted text or a number the story states nowhere', () => {
    expect(ungroundedExpectations(tc('TC-3', ['AC-1'], ["The message 'Saved successfully' is displayed"]), story)).toEqual(['Saved successfully']);
    expect(ungroundedExpectations(tc('TC-4', ['AC-3'], ['A phone number of 20 digits is accepted']), story)).toEqual(['20']);
  });

  it('accepts a value another criterion of the same story states: it is still the requirement\'s own', () => {
    expect(ungroundedExpectations(tc('TC-5', ['AC-1'], ["The message 'Enter a valid email' is displayed"]), story)).toEqual([]);
  });

  it('says nothing about a test case that cites no existing criterion: that is reported elsewhere', () => {
    expect(ungroundedExpectations(tc('TC-6', ['AC-9'], ["The message 'Anything' is displayed"]), story)).toEqual([]);
  });
});

describe('Review — what still covers each criterion afterwards', () => {
  const statuses = { continuing: ['PASSED', 'UPDATED'], held: ['HELD'] };

  it('lists a criterion as uncovered once its only test case is rejected, and as held-only when its tests are all held', () => {
    const coverage = coverageAfterReview([{ userStories: [story] }], [
      tc('TC-1', ['AC-1'], [], 'PASSED'),
      tc('TC-2', ['AC-2'], [], 'REJECTED'),
      tc('TC-3', ['AC-3'], [], 'HELD'),
      tc('TC-4', ['AC-1', 'BR-1'], [], 'UPDATED'),
    ], statuses);
    expect(coverage.uncovered).toEqual(['US-01:AC-2']);
    expect(coverage.heldOnly).toEqual(['US-01:AC-3']);
    expect(coverage.criteria.find((c) => c.id === 'US-01:AC-1')).toEqual(expect.objectContaining({ coveredBy: ['TC-1', 'TC-4'], heldBy: [] }));
    expect(coverage.criteria).toHaveLength(4);
  });

  it('reports a criterion nothing can cover apart from the coverage gaps', () => {
    const evidenced = {
      ...story,
      criteriaEvidence: [{ ref: 'AC-2', tags: ['CODE'], observability: 'CODE_ONLY', source: 'DOCUMENT' }],
    };
    const coverage = coverageAfterReview([{ userStories: [evidenced] }], [tc('TC-1', ['AC-1'], [], 'PASSED')], statuses, { declaredNotAutomatable: ['US-01:BR-1'] });
    expect(coverage.notObservable).toEqual([
      { id: 'US-01:AC-2', reason: 'not observable through the application (CODE_ONLY)' },
      { id: 'US-01:BR-1', reason: 'declared not automatable by test case generation' },
    ]);
    expect(coverage.uncovered).toEqual(['US-01:AC-3']);
  });

  it('does not credit a criterion with a test case of another story', () => {
    const other = { ...tc('TC-9', ['AC-1'], [], 'PASSED'), userStoryId: 'US-02' };
    expect(coverageAfterReview([{ userStories: [story] }], [other], statuses).uncovered).toContain('US-01:AC-1');
  });
});
