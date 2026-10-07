/**
 * @fileoverview Resetting the pipeline must never delete by default: the state directory holds the only copy of every
 * project's approved test cases and answers.
 */

import { planReset, RESET_ACTION } from '../../cli/reset';

describe('pipeline:reset — what an invocation asks for', () => {
  it('deletes nothing and explains itself when no project is named', () => {
    expect(planReset([])).toEqual({ action: RESET_ACTION.USAGE, problem: expect.stringMatching(/--project/) });
    expect(planReset(['--yes'])).toEqual(expect.objectContaining({ action: RESET_ACTION.USAGE }));
    expect(planReset(['--project='])).toEqual(expect.objectContaining({ action: RESET_ACTION.USAGE }));
  });

  it('opens a new run for the named project, which destroys nothing', () => {
    expect(planReset(['--project=nexolvi'])).toEqual({ action: RESET_ACTION.NEW_RUN, project: 'nexolvi' });
    expect(planReset(['--project=nexolvi', '--yes'])).toEqual({ action: RESET_ACTION.NEW_RUN, project: 'nexolvi' });
  });

  it('purges only when asked in so many words and confirmed', () => {
    expect(planReset(['--purge'])).toEqual({ action: RESET_ACTION.USAGE, problem: expect.stringMatching(/every project.*--yes/) });
    expect(planReset(['--purge', '--project=nexolvi'])).toEqual(expect.objectContaining({ action: RESET_ACTION.USAGE }));
    expect(planReset(['--purge', '--yes'])).toEqual({ action: RESET_ACTION.PURGE });
  });
});
