/**
 * @fileoverview What stops a test case generation from being approved unseen.
 */

import { generationBlockers } from '../../agents/02-test-case-generator/generation/gateBlockers';

describe('Agent 02 — reasons a generation must not be approved unseen', () => {
  it('has none for a generation that covers everything and left no error open', () => {
    expect(generationBlockers(12, [], ['Inputs are identical to the previous generation'])).toEqual([]);
  });

  it('names an empty result, uncovered criteria and errors the correction rounds did not resolve', () => {
    const blockers = generationBlockers(0, ['US-01:AC-3', 'US-02:BR-1'], [
      '[F-01/US-01] Unresolved after 3 attempt(s): scenario 2 has no Then', '[F-01/US-01] Attempt 2 was cut off at the output token limit',
    ]);
    expect(blockers).toEqual([
      'No test case was generated.',
      '2 acceptance criteria or business rule(s) have no test case: US-01:AC-3, US-02:BR-1',
      '1 validation error(s) were still open after the last correction attempt.',
    ]);
  });

  it('lists only the first uncovered ids of a long list', () => {
    const [blocker] = generationBlockers(5, Array.from({ length: 11 }, (_unused, idx) => `US-01:AC-${idx + 1}`), []);
    expect(blocker).toMatch(/^11 acceptance criteria.*US-01:AC-8 and 3 more$/);
  });
});
