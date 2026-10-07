/**
 * @fileoverview The verdict of a test run: a run whose result cannot be trusted must never read as "0 failed".
 */

import {
  missingTests, reportLevelErrors, runVerdict, RUN_STATUS, RunFacts,
} from '../../agents/07-test-runner/runVerdict';

const facts = (over: Partial<RunFacts> = {}): RunFacts => ({
  exitCode: 0, reportFound: true, reportErrors: [], summary: { total: 3, passed: 3, failed: 0 }, notRun: [], ...over,
});

describe('Test Runner — the verdict of a run', () => {
  it('passes only when every test ran and passed and Playwright exited cleanly', () => {
    expect(runVerdict(facts())).toEqual({ status: RUN_STATUS.PASSED, reasons: [] });
  });

  it('fails when a test failed', () => {
    expect(runVerdict(facts({ exitCode: 1, summary: { total: 3, passed: 2, failed: 1 } })))
      .toEqual({ status: RUN_STATUS.FAILED, reasons: ['1 test(s) failed.'] });
  });

  it.each([
    ['Playwright could not be started', facts({ exitCode: -1, spawnError: true, reportFound: false, summary: { total: 0, passed: 0, failed: 0 } }), /could not be started/],
    ['there is no report', facts({ exitCode: 1, reportFound: false, summary: { total: 5, passed: 5, failed: 0 } }), /no readable report \(exit code 1\)/],
    ['a spec failed to load', facts({ exitCode: 1, reportErrors: ["Error: Cannot find module '../pages/ProfilePage'"], summary: { total: 2, passed: 2, failed: 0 } }), /1 error\(s\) outside any test: Error: Cannot find module/],
    ['a generated test did not run', facts({ notRun: [{ tcKey: 'TC-004', specFile: '/x/specs/Profile.spec.ts' }] }), /1 generated test\(s\) did not run: TC-004 \(Profile\.spec\.ts\)/],
    ['the exit code is not explained by a failed test', facts({ exitCode: 1 }), /exited with code 1 although the report shows no failed test/],
  ])('is an errored run when %s', (_name, input, reason) => {
    const verdict = runVerdict(input);
    expect(verdict.status).toBe(RUN_STATUS.ERRORED);
    expect(verdict.reasons.join(' ')).toMatch(reason);
  });

  it('is a run with no tests when nothing was executed, whatever the exit code', () => {
    expect(runVerdict(facts({ summary: { total: 0, passed: 0, failed: 0 } })).status).toBe(RUN_STATUS.NO_TESTS);
    expect(runVerdict(facts({ exitCode: 1, summary: { total: 0, passed: 0, failed: 0 } })).status).toBe(RUN_STATUS.NO_TESTS);
  });

  it('reads the errors a report holds outside any test', () => {
    expect(reportLevelErrors({ errors: [{ message: '\u001b[31mError: Cannot find module x\u001b[39m\n    at spec.ts:1' }, { value: 'global setup failed' }] }))
      .toEqual(['Error: Cannot find module x', 'global setup failed']);
    expect(reportLevelErrors({ suites: [] })).toEqual([]);
    expect(reportLevelErrors(null)).toEqual([]);
  });

  it('finds the expected tests that have no result, by spec file and key', () => {
    const executed = [
      { tcKey: 'TC-001', location: { file: 'Login.spec.ts' } },
      { tcKey: 'TC-004', location: { file: 'Login.spec.ts' } },
      { tcKey: 'TC-001', location: { file: 'Profile.spec.ts' } },
    ];
    const expected = [
      { tcKey: 'TC-001', specFile: 'E:\\repo\\tests\\projects\\app\\specs\\Profile.spec.ts' },
      // The same key ran in another spec: that is another test
      { tcKey: 'TC-004', specFile: 'tests/projects/app/specs/Profile.spec.ts' },
    ];
    expect(missingTests(expected, executed)).toEqual([expected[1]]);
    expect(missingTests([], executed)).toEqual([]);
  });
});
