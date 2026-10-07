/**
 * @fileoverview What a re-test changed: a test passes now only when the re-run says so for that very test.
 */

import { buildRetestDelta, finalPassRate, retestTargets } from '../../agents/11-retest-agent/retestDelta';

const test = (tcKey: string, status: string, file = 'Profile.spec.ts', project = 'chromium') => ({
  tcKey, status, project, location: { file },
});

describe('Re-Test — what the re-run changed', () => {
  const failedTests = [
    test('TC-004', 'failed'), test('TC-004', 'failed', 'Profile.spec.ts', 'firefox'), test('TC-006', 'timedOut'), { tcKey: null, status: 'failed', location: { file: 'x.spec.ts' } },
  ];

  it('targets each failed test once, by spec file and key', () => {
    expect(retestTargets(failedTests)).toEqual([
      { tcKey: 'TC-004', specFile: 'Profile.spec.ts' }, { tcKey: 'TC-006', specFile: 'Profile.spec.ts' },
    ]);
    expect(retestTargets([])).toEqual([]);
  });

  it('does not credit a failed test with the pass of the same key in another spec file', () => {
    const delta = buildRetestDelta(retestTargets(failedTests), {
      tests: [test('TC-004', 'passed', 'Login.spec.ts'), test('TC-004', 'failed'), test('TC-006', 'passed')],
    });
    expect(delta).toEqual(expect.objectContaining({
      totalRetested: 2, newPasses: 1, stillFailing: 1, notRun: 0, improvement: 50,
    }));
    expect(delta.details.map((d) => [d.tcKey, d.after, d.healed])).toEqual([['TC-004', 'FAILED', false], ['TC-006', 'PASSED', true]]);
  });

  it('reports a test the re-run has no result for as not run, never as passed', () => {
    // A re-run that crashed, or whose report could not be read, holds no tests
    const delta = buildRetestDelta(retestTargets(failedTests), { tests: [], failedTests: [] });
    expect(delta).toEqual(expect.objectContaining({ newPasses: 0, stillFailing: 0, notRun: 2, improvement: 0 }));
    expect(delta.details.every((d) => d.after === 'NOT_RUN' && d.healed === false)).toBe(true);
    expect(buildRetestDelta(retestTargets(failedTests), undefined).notRun).toBe(2);
  });

  it('needs a pass in every browser, and marks a pass that needed a retry', () => {
    const targets = retestTargets(failedTests);
    const mixed = buildRetestDelta(targets, { tests: [test('TC-004', 'passed'), test('TC-004', 'failed', 'Profile.spec.ts', 'firefox'), test('TC-006', 'flaky')] });
    expect(mixed.details.map((d) => [d.after, d.flaky])).toEqual([['FAILED', false], ['PASSED', true]]);
  });

  it('derives the final pass rate from the tests that pass now', () => {
    const original = { summary: { total: 10, passed: 7, failed: 3 } };
    const delta = buildRetestDelta([{ tcKey: 'TC-004', specFile: 'Profile.spec.ts' }, { tcKey: 'TC-006', specFile: 'Profile.spec.ts' }], {
      // Five other tests passed in the re-run; they were never failing and add nothing
      tests: [test('TC-004', 'passed'), test('TC-006', 'failed'), ...['TC-001', 'TC-002', 'TC-003', 'TC-005', 'TC-007'].map((key) => test(key, 'passed', 'Login.spec.ts'))],
    });
    expect(finalPassRate(original, delta)).toBe(80);
    expect(finalPassRate({ summary: { total: 0, passed: 0 } }, delta)).toBe(0);
    expect(finalPassRate({ summary: { total: 9, passed: 7, notRun: 1 } }, delta)).toBe(80);
  });
});
