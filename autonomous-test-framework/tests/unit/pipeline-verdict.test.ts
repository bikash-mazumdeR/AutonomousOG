/**
 * @fileoverview The two rules of the pipeline driver: the next stage starts only on an approval, and the pipeline
 * succeeded only when its tests ran and all passed.
 */

import {
  decideAfterStage, PIPELINE_OUTCOME, pipelineVerdict, STAGE_ACTION,
} from '../../core/pipeline/pipelineVerdict';

const critical = { id: '05-playwright-script-generator', name: 'Playwright Script Generator', critical: true };
const optional = { id: '04-test-data-generator', name: 'Test Data Generator', critical: false };

describe('Pipeline — what happens after a stage', () => {
  it('goes on only when the stage was approved', () => {
    expect(decideAfterStage(critical, { approvalStatus: 'APPROVED' })).toEqual({ action: STAGE_ACTION.CONTINUE });
  });

  it('stops on a rejection, with the reviewer\'s reason', () => {
    expect(decideAfterStage(critical, { approvalStatus: 'REJECTED', approvalComment: 'AC-7 is missing' }))
      .toEqual({ action: STAGE_ACTION.HALT, reason: 'AC-7 is missing' });
  });

  it.each(['PENDING', undefined, 'AWAITING'])('stops when the stage ended without an approval (%s)', (approvalStatus) => {
    const decision = decideAfterStage(critical, { approvalStatus });
    expect(decision.action).toBe(STAGE_ACTION.HALT);
    expect(decision.reason).toMatch(/ended without an approval/);
  });

  it('stops when a critical stage was skipped or failed, and goes on past an optional one', () => {
    expect(decideAfterStage(critical, null)).toEqual(expect.objectContaining({ action: STAGE_ACTION.HALT, reason: expect.stringMatching(/did not run or did not complete/) }));
    expect(decideAfterStage(optional, null)).toEqual({ action: STAGE_ACTION.CONTINUE });
  });
});

describe('Pipeline — what a finished pipeline amounts to', () => {
  it('succeeds, with exit code 0, only when the tests ran and all passed', () => {
    expect(pipelineVerdict(null, { runStatus: 'PASSED', runStatusReasons: [] }))
      .toEqual(expect.objectContaining({ outcome: PIPELINE_OUTCOME.SUCCEEDED, exitCode: 0 }));
  });

  it.each([
    ['a stage halted it', 'Rejected by reviewer', { runStatus: 'PASSED' }, PIPELINE_OUTCOME.HALTED, /Rejected by reviewer/],
    ['there was no test run', null, null, PIPELINE_OUTCOME.TESTS_NOT_PASSED, /without a test run/],
    ['a test failed', null, { runStatus: 'FAILED', runStatusReasons: ['2 test(s) failed.'] }, PIPELINE_OUTCOME.TESTS_NOT_PASSED, /FAILED: 2 test\(s\) failed/],
    ['the run executed nothing', null, { runStatus: 'NO_TESTS', runStatusReasons: ['The run executed no test.'] }, PIPELINE_OUTCOME.TESTS_NOT_PASSED, /NO_TESTS/],
    ['the results carry no verdict', null, { summary: { failed: 0 } } as any, PIPELINE_OUTCOME.TESTS_NOT_PASSED, /UNKNOWN/],
  ])('fails, with exit code 1, when %s', (_name, halt, results, outcome, reason) => {
    const verdict = pipelineVerdict(halt, results);
    expect(verdict.outcome).toBe(outcome);
    expect(verdict.exitCode).toBe(1);
    expect(verdict.reason).toMatch(reason);
  });
});
