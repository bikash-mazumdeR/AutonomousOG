/**
 * @fileoverview The Test Runner reading what a Playwright run left behind. Each case is a report as Playwright writes
 * it (or its absence) and the verdict the stage must reach. The reports are written to a temp directory; nothing runs.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { TestRunnerAgent } from '../../agents/07-test-runner/agent';

// p-retry is ESM-only and cannot be loaded by Jest here; nothing in these tests calls a model
jest.mock('p-retry', () => ({ __esModule: true, default: async (operation: () => Promise<unknown>) => operation(), AbortError: class extends Error {} }));
jest.mock('../../core/project-memory/MemoryEngine', () => ({ memoryEngine: {} }));
// One declared secret, whatever projects exist on disk
jest.mock('../../core/aut/knownSecrets', () => ({
  ...jest.requireActual('../../core/aut/knownSecrets'),
  allProjectSecrets: () => [{ value: 'S3cret-Pass-9', placeholder: '{{validPassword}}' }],
}));

const SPEC = 'Profile.spec.ts';

interface Attempt { status: string; error?: { message: string; stack?: string } }

const spec = (tcKey: string, attempts: Attempt[], file = SPEC) => ({
  title: `[${tcKey}] a test`,
  file,
  line: 10,
  tests: [{
    projectName: 'chromium',
    status: attempts[attempts.length - 1].status === 'passed' ? 'expected' : 'unexpected',
    annotations: [{ type: 'TC Key', description: tcKey }],
    results: attempts.map((attempt) => ({ duration: 5, attachments: [], ...attempt })),
  }],
});

const report = (specs: unknown[], errors: unknown[] = []) => ({ suites: [{ file: SPEC, specs }], errors });
const passed: Attempt[] = [{ status: 'passed' }];
const failed: Attempt[] = [{ status: 'failed', error: { message: 'expect(locator).toBeVisible() failed' } }];

describe('Test Runner — reading the results of a run', () => {
  let dir: string;
  const agent: any = new TestRunnerAgent();

  /** The parsed results of a run that exited with `exitCode` and left `content` as its report (none when undefined). */
  function resultsOf(content: unknown, exitCode: number, expected: Array<{ tcKey: string; specFile: string }> = []): any {
    const jsonPath = path.join(dir, 'report.json');
    if (content !== undefined) fs.writeFileSync(jsonPath, typeof content === 'string' ? content : JSON.stringify(content), 'utf-8');
    return agent._parseResults({ exitCode, stdout: '  3 passed (4.0s)', stderr: '', jsonPath }, [], 'FULL', expected);
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-run-results-'));
    agent._startTime = Date.now();
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('reports a clean run as PASSED', () => {
    const results = resultsOf(report([spec('TC-001', passed), spec('TC-002', passed)]), 0);
    expect(results).toEqual(expect.objectContaining({ runStatus: 'PASSED', runStatusReasons: [], exitCode: 0, notRunTests: [] }));
    expect(results.summary).toEqual(expect.objectContaining({
      total: 2, passed: 2, failed: 0, notRun: 0, passRate: 100,
    }));
  });

  it('reports a run with a failed test as FAILED and lists the failure', () => {
    const results = resultsOf(report([spec('TC-001', passed), spec('TC-002', failed)]), 1);
    expect(results.runStatus).toBe('FAILED');
    expect(results.failedTests.map((t: any) => [t.tcKey, t.location.file])).toEqual([['TC-002', SPEC]]);
  });

  it('counts a test that passed on a retry as passed and flaky, and the run as PASSED', () => {
    const results = resultsOf(report([spec('TC-001', [...failed, ...passed])]), 0);
    expect(results.runStatus).toBe('PASSED');
    expect(results.summary).toEqual(expect.objectContaining({ passed: 1, failed: 0, flaky: 1 }));
  });

  it('reports a spec that failed to load as ERRORED, not as the tests that survived', () => {
    const results = resultsOf(report([spec('TC-001', passed)], [{ message: "Error: Cannot find module '../pages/ProfilePage'\n    at Profile.spec.ts:2" }]), 1);
    expect(results.runStatus).toBe('ERRORED');
    expect(results.runStatusReasons.join(' ')).toContain("Cannot find module '../pages/ProfilePage'");
  });

  it('reports a run that executed nothing as NO_TESTS', () => {
    expect(resultsOf(report([]), 1).runStatus).toBe('NO_TESTS');
    expect(resultsOf(report([]), 0).runStatus).toBe('NO_TESTS');
  });

  it.each([
    ['no report at all', undefined],
    ['a report that is not JSON', '{ "suites": [ '],
  ])('reports %s as ERRORED, whatever the console counted', (_name, content) => {
    const results = resultsOf(content, 0);
    expect(results.runStatus).toBe('ERRORED');
    expect(results.runStatusReasons.join(' ')).toMatch(/no readable report/);
    // The console said "3 passed": shown, never trusted
    expect(results.summary.passed).toBe(3);
    expect(results.failedTests).toEqual([]);
  });

  it('reports a generated test with no result as ERRORED and keeps it out of the pass rate', () => {
    const expected = ['TC-001', 'TC-002'].map((tcKey) => ({ tcKey, specFile: path.join('E:', 'repo', 'specs', SPEC) }));
    const results = resultsOf(report([spec('TC-001', passed), spec('TC-002', passed, 'Login.spec.ts')]), 0, expected);
    expect(results.runStatus).toBe('ERRORED');
    expect(results.notRunTests).toEqual([expected[1]]);
    expect(results.summary).toEqual(expect.objectContaining({
      total: 2, passed: 2, notRun: 1, passRate: 67,
    }));
  });

  it('keeps a secret that Playwright quoted in a failure out of the results', () => {
    const message = ['locator.fill: Timeout 10000ms exceeded.', 'Call log:', '  - fill("S3cret-Pass-9")'].join('\n');
    const error = { message, stack: `Error: ${message} at Login.spec.ts:9` };
    const results = resultsOf(report([spec('TC-001', [{ status: 'failed', error }])]), 1);
    const stored = JSON.stringify(results);
    expect(stored).not.toContain('S3cret-Pass-9');
    expect(results.failedTests[0].error.message).toContain('fill("{{validPassword}}")');
  });

  it('reports an exit code that no failed test explains as ERRORED', () => {
    expect(resultsOf(report([spec('TC-001', passed)]), 1).runStatus).toBe('ERRORED');
  });

  it('passes the reviewed spec files to Playwright and refuses a reviewed file that is gone', () => {
    const present = path.join(dir, 'Present.spec.ts');
    fs.writeFileSync(present, '', 'utf-8');
    expect(agent._specFilesToRun({ specFiles: [present] })).toEqual([present]);
    expect(agent._specFilesToRun({})).toEqual([]);
    expect(() => agent._specFilesToRun({ specFiles: [present, path.join(dir, 'Gone.spec.ts')] })).toThrow(/Gone\.spec\.ts/);
    // Nothing left after the review blocked files must not fall back to the whole specs folder
    expect(() => agent._specFilesToRun({ specFiles: [], blockedFiles: [present] })).toThrow(/blocked every script.*Present\.spec\.ts/);
  });
});
