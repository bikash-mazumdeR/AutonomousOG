/**
 * @fileoverview The code review's verdict has to bind: a REJECT reaches the approval gate as blockers, and a file the
 * review blocked is not among the scripts handed to the Test Runner.
 */

import { AutomationReviewerAgent } from '../../agents/06-automation-reviewer/agent';

// p-retry is ESM-only and cannot be loaded by Jest here; nothing in these tests calls a model
jest.mock('p-retry', () => ({ __esModule: true, default: async (operation: () => Promise<unknown>) => operation(), AbortError: class extends Error {} }));
jest.mock('../../core/project-memory/MemoryEngine', () => ({ memoryEngine: {} }));

const review = (filePath: string, fileType: string, status: string, findings: any[] = []) => ({
  filePath, fileName: filePath.split('/').pop(), fileType, status, findings,
});
const blocker = { severity: 'BLOCKER', line: 12, message: 'try/catch in a test can swallow failures.' };

const scripts = {
  specFiles: ['/p/specs/Login.spec.ts', '/p/specs/Profile.spec.ts'], k6Files: ['/p/k6/Search.k6.js'], pomFiles: ['/p/pages/LoginPage.ts', '/p/pages/ProfilePage.ts'],
};

describe('Agent 06 — the review verdict binds', () => {
  const agent: any = new AutomationReviewerAgent();
  const score = { grade: 'F', blockers: 1 };

  it('hands on every script of a clean review and gives the gate nothing to block on', () => {
    const output = agent._buildOutput(
      [review(scripts.specFiles[0], 'spec', 'PASSED'), review(scripts.specFiles[1], 'spec', 'PASSED')],
      { grade: 'A', blockers: 0 },
      'APPROVE',
      scripts,
    );
    expect(output.approvedScripts).toEqual({ ...scripts, blockedFiles: [] });
    expect(agent._rejectReasons(output)).toEqual([]);
  });

  it('keeps a blocked spec out of what the Test Runner executes, and tells the gate why the review rejected', () => {
    const output = agent._buildOutput(
      [review(scripts.specFiles[0], 'spec', 'PASSED'), review(scripts.specFiles[1], 'spec', 'BLOCKED', [blocker]), review(scripts.k6Files[0], 'k6', 'BLOCKED', [blocker])],
      score,
      'REJECT',
      scripts,
    );
    expect(output.approvedScripts.specFiles).toEqual(['/p/specs/Login.spec.ts']);
    expect(output.approvedScripts.k6Files).toEqual([]);
    expect(output.approvedScripts.blockedFiles).toEqual(['/p/specs/Profile.spec.ts', '/p/k6/Search.k6.js']);
    expect(agent._rejectReasons(output)).toEqual([
      '[Profile.spec.ts:12] try/catch in a test can swallow failures.', '[Search.k6.js:12] try/catch in a test can swallow failures.',
    ]);
  });

  it('hands on no spec when a page object is blocked', () => {
    const output = agent._buildOutput([review(scripts.pomFiles[0], 'pom', 'BLOCKED', [blocker])], score, 'REJECT', scripts);
    expect(output.approvedScripts.specFiles).toEqual([]);
    expect(output.approvedScripts.blockedFiles).toEqual(expect.arrayContaining([...scripts.specFiles, scripts.pomFiles[0]]));
  });

  it('still names a reason when the review rejects on its grade alone', () => {
    const output = agent._buildOutput([review(scripts.specFiles[0], 'spec', 'PASSED')], { grade: 'D', blockers: 0 }, 'REJECT', scripts);
    expect(agent._rejectReasons(output)).toEqual(['The code review decided REJECT (grade D).']);
  });
});
