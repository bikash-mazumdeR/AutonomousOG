/**
 * @fileoverview Unit tests for healing inside the Test Runner stage: the failure signal the progress reporter
 * streams, the tail that reads it, what the runner heals, the verification run's arguments and verdicts, and the
 * shape of the results with heals in and with heals put back. No browser, no model.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildVerifyArgs, failuresFromResults, healingEnabled, settleControl, settleVerification, toFinalFailure, toHealingPatches, healsRecordedIn, pendingHeals, withApprovedHeals, withHealing, withoutHeals,
} from '../../agents/07-test-runner/healing';
import { HEAL_STATUS } from '../../core/auto-healer/constants';
import { HealProposal } from '../../core/auto-healer/types';
import { isFinalFailure, streamedError } from '../../core/reporters/AriaProgressReporter';
import { createNdjsonTailer } from '../../core/reporters/progressTail';

const ROOT = path.resolve('/repo');
const SPEC = path.join(ROOT, 'tests', 'projects', 'app', 'specs', 'Profile.spec.ts');

const heal = (tcKey: string, status: string, extra: Partial<HealProposal> = {}): HealProposal => ({
  tcKey, title: `[${tcKey}] t`, specFile: SPEC, projects: ['chromium'], status: status as any, errorMessage: 'locator.click: Timeout', strategyUsed: 'AGENTIC_RAG_LLM', description: 'Healed', diff: { before: 'a', after: 'b' }, ...extra,
});
const test = (tcKey: string, status: string, file = 'Profile.spec.ts', project = 'chromium') => ({
  tcKey, title: `[${tcKey}] t`, status, project, location: { file, line: 1 }, error: status === 'passed' ? null : { message: 'boom', stack: '' },
});

describe('progress reporter — the attempt that settles a failure', () => {
  const retried = { expectedStatus: 'passed', retries: 2 };

  it('is the last retry of a failing test, never an earlier one', () => {
    expect(isFinalFailure(retried, { status: 'failed', retry: 0 })).toBe(false);
    expect(isFinalFailure(retried, { status: 'timedOut', retry: 1 })).toBe(false);
    expect(isFinalFailure(retried, { status: 'failed', retry: 2 })).toBe(true);
    expect(isFinalFailure(retried, { status: 'timedOut', retry: 2 })).toBe(true);
  });

  it('is never a pass, a skip, an interruption, or a failure that was expected', () => {
    expect(isFinalFailure(retried, { status: 'passed', retry: 2 })).toBe(false);
    expect(isFinalFailure(retried, { status: 'skipped', retry: 0 })).toBe(false);
    expect(isFinalFailure(retried, { status: 'interrupted', retry: 2 })).toBe(false);
    expect(isFinalFailure({ expectedStatus: 'failed', retries: 0 }, { status: 'failed', retry: 0 })).toBe(false);
  });

  it('streams the first error without colour codes and with a bounded stack', () => {
    expect(streamedError({ errors: [{ message: '\u001b[31mlocator.click: Timeout\u001b[39m', stack: 'x'.repeat(9000) }] }))
      .toEqual({ message: 'locator.click: Timeout', stack: 'x'.repeat(4000) });
    expect(streamedError({})).toBeNull();
  });
});

describe('progress tail', () => {
  it('hands over each complete line once, survives a malformed line, and starts over when the file is emptied', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aria-tail-')), 'progress.ndjson');
    const events: any[] = [];
    const errors: string[] = [];
    const tailer = createNdjsonTailer(file, (event) => events.push(event), { pollMs: 100000, onError: (message) => errors.push(message) });
    tailer.start();

    fs.writeFileSync(file, '{"t":"begin"}\nnot json\n{"t":"te');
    tailer.stop();
    expect(events).toEqual([{ t: 'begin' }]);
    expect(errors).toEqual(['Skipping malformed progress line']);

    fs.appendFileSync(file, 'st","n":1}\n');
    tailer.stop();
    expect(events).toEqual([{ t: 'begin' }, { t: 'test', n: 1 }]);

    fs.writeFileSync(file, '{"t":"begin","run":2}\n');
    tailer.stop();
    expect(events[2]).toEqual({ t: 'begin', run: 2 });
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });
});

describe('Test Runner healing — what is healed', () => {
  it('heals a normal run, and not a re-test or a run with healing switched off', () => {
    expect(healingEnabled({ mode: 'FULL' }, {})).toBe(true);
    expect(healingEnabled({ mode: 'FAILED' }, {})).toBe(false);
    expect(healingEnabled({ mode: 'FULL', heal: false }, {})).toBe(false);
    expect(healingEnabled({ mode: 'FULL' }, { HEAL_ENABLED: 'False' })).toBe(false);
  });

  it('takes a failure from the stream only when the event settles the test as failed', () => {
    const event = {
      t: 'test', final: true, tcKey: 'TC-004', title: '[TC-004] t', filePath: SPEC, project: 'chromium', error: { message: 'boom', stack: 's' },
    };
    expect(toFinalFailure(event)).toEqual({
      tcKey: 'TC-004', title: '[TC-004] t', specFile: SPEC, project: 'chromium', error: { message: 'boom', stack: 's' }, snapshotFile: null,
    });
    expect(toFinalFailure({ ...event, final: undefined })).toBeNull();
    expect(toFinalFailure({ ...event, t: 'start' })).toBeNull();
    expect(toFinalFailure({ ...event, filePath: undefined })).toBeNull();
  });

  it('takes the failures of the finished report too, with the spec path made absolute', () => {
    expect(failuresFromResults([test('TC-004', 'failed'), { tcKey: 'TC-009', title: 'no file', error: null }], path.dirname(SPEC))).toEqual([
      {
        tcKey: 'TC-004', title: '[TC-004] t', specFile: SPEC, project: 'chromium', error: { message: 'boom', stack: '' }, snapshotFile: null,
      },
    ]);
  });
});

describe('Test Runner healing — the verification run', () => {
  it('re-runs exactly the healed tests, once, into its own report and attachments', () => {
    const args = buildVerifyArgs([heal('TC-001', 'APPLIED'), heal('TC-004', 'APPLIED')], {
      workers: 2, timeout: 30000, headless: true, outputDir: '/out/attachments',
    });
    expect(args).toEqual([
      'Profile\\.spec\\.ts', '--grep=(?:TC-001|TC-004)(?![\\w-])', '--reporter=json', '--retries=0', '--workers=2', '--timeout=30000', '--output=/out/attachments',
    ]);
    expect(new RegExp(args[1].slice('--grep='.length)).test('[TC-001] a')).toBe(true);
    expect(new RegExp(args[1].slice('--grep='.length)).test('[TC-0010] a')).toBe(false);
    expect(buildVerifyArgs([heal('TC-001', 'APPLIED')], {
      workers: 1, timeout: 1, headless: false, outputDir: 'o', configFile: 'c.ts',
    }).slice(-2)).toEqual(['--headed', '--config=c.ts']);
  });

  it('verifies a heal only when its test ran and passed in every browser, in that spec file', () => {
    const heals = [heal('TC-001', 'APPLIED'), heal('TC-002', 'APPLIED'), heal('TC-003', 'APPLIED'), heal('TC-004', 'APPLIED')];
    settleVerification(heals, [
      test('TC-001', 'passed', 'Profile.spec.ts', 'chromium'), test('TC-001', 'passed', 'Profile.spec.ts', 'firefox'),
      test('TC-002', 'passed', 'Profile.spec.ts', 'chromium'), test('TC-002', 'failed', 'Profile.spec.ts', 'firefox'),
      test('TC-003', 'passed', 'Login.spec.ts'),
    ]);
    expect(heals.map((h) => h.status)).toEqual([HEAL_STATUS.VERIFIED, HEAL_STATUS.VERIFY_FAILED, HEAL_STATUS.VERIFY_FAILED, HEAL_STATUS.VERIFY_FAILED]);
    expect(heals[3].reason).toMatch(/gave no result/);
  });

  it('drops a heal whose test passes unchanged when run alone: the failure was not the test\'s', () => {
    const proposed = [heal('TC-001', 'PROPOSED'), heal('TC-002', 'PROPOSED'), heal('TC-003', 'PROPOSED'), heal('TC-004', 'PROPOSED')];
    settleControl(proposed, [
      // Passes untouched, alone: load, a shared account or timing made it fail, and nothing in the test needs changing
      test('TC-001', 'passed'),
      test('TC-002', 'failed'),
      test('TC-003', 'passed', 'Profile.spec.ts', 'chromium'), test('TC-003', 'failed', 'Profile.spec.ts', 'firefox'),
    ]);
    expect(proposed.map((h) => h.status)).toEqual([HEAL_STATUS.PASSES_UNCHANGED, 'PROPOSED', 'PROPOSED', 'PROPOSED']);
    expect(proposed[0].reason).toMatch(/passed unchanged when run on its own/);
    // A control run that gave no result decides nothing: the heal goes on to its own verification
    const undecided = [heal('TC-001', 'PROPOSED')];
    settleControl(undecided, []);
    expect(undecided[0].status).toBe('PROPOSED');
  });

  it('verifies nothing when the verification run produced no results', () => {
    const heals = [heal('TC-001', 'APPLIED')];
    settleVerification(heals, []);
    expect(heals[0].status).toBe(HEAL_STATUS.VERIFY_FAILED);
  });
});

describe('Test Runner healing — the results', () => {
  const raw = () => ({
    runId: 'run_1',
    summary: {
      total: 4, passed: 1, failed: 3, skipped: 0, passRate: 25,
    },
    tests: [test('TC-001', 'failed'), test('TC-002', 'timedOut'), test('TC-003', 'passed'), test('TC-001', 'failed', 'Login.spec.ts')],
    failedTests: [test('TC-001', 'failed'), test('TC-002', 'timedOut'), test('TC-001', 'failed', 'Login.spec.ts')],
  });
  const proposals = () => [heal('TC-001', HEAL_STATUS.VERIFIED), heal('TC-002', HEAL_STATUS.VERIFY_FAILED, { reason: 'still failed' })];

  it('keeps a verified heal among the failures until a person has approved it', () => {
    const original = raw();
    const results = withHealing(original, proposals(), ROOT);

    // Nothing a later stage counts or files from has changed yet
    expect(results.summary).toEqual(expect.objectContaining({
      total: 4, passed: 1, failed: 3, healed: 0, healedPendingApproval: 1, passRate: 25,
    }));
    expect(results.failedTests).toHaveLength(3);
    expect(results.failedTests[0]).toEqual(expect.objectContaining({ tcKey: 'TC-001', status: 'failed', healPending: true }));
    expect(results.failedTests[2].healPending).toBeUndefined();
    expect(results.tests[0]).toEqual(expect.objectContaining({ status: 'failed', healPending: true, error: { message: 'boom', stack: '' } }));
    expect(results.healing).toEqual(expect.objectContaining({ attempted: 2, verified: 1, approved: false, reverted: false }));
    expect(results.healedTests).toHaveLength(1);
    expect(pendingHeals(results)).toEqual(['TC-001']);
    expect(pendingHeals(original)).toEqual([]);
  });

  it('counts an approved heal as passed, keeps it out of the failures, and keeps the original failures for audit', () => {
    const results = withApprovedHeals(withHealing(raw(), proposals(), ROOT));
    expect(pendingHeals(results)).toEqual([]);

    expect(results.summary).toEqual(expect.objectContaining({
      total: 4, passed: 2, failed: 2, healed: 1, failedBeforeHealing: 3, initialPassRate: 25, passRate: 50,
    }));
    // The same key in another spec file is another test, and stays failed
    expect(results.failedTests.map((t: any) => [t.tcKey, t.location.file])).toEqual([['TC-002', 'Profile.spec.ts'], ['TC-001', 'Login.spec.ts']]);
    expect(results.initialFailures).toHaveLength(3);
    expect(results.tests[0]).toEqual(expect.objectContaining({
      status: 'passed', healed: true, originalStatus: 'failed', error: null, originalError: { message: 'boom', stack: '' },
    }));
    expect(results.healedTests).toEqual([expect.objectContaining({
      tcKey: 'TC-001', specFile: 'tests/projects/app/specs/Profile.spec.ts', originalError: 'locator.click: Timeout', diff: { before: 'a', after: 'b' },
    })]);
    expect(results.healing).toEqual(expect.objectContaining({ attempted: 2, verified: 1, approved: true, reverted: false }));
    expect(results.healing.outcomes[1]).toEqual(expect.objectContaining({ tcKey: 'TC-002', status: HEAL_STATUS.VERIFY_FAILED, reason: 'still failed' }));
  });

  it.each([
    ['before approval', (results: any) => results],
    ['after approval', (results: any) => withApprovedHeals(results)],
  ])('gives back the results as the suite produced them once the heals are put back, %s', (_when, stage) => {
    const original = raw();
    const reverted = withoutHeals(stage(withHealing(original, proposals(), ROOT)));

    expect(reverted.summary).toEqual(expect.objectContaining({
      total: 4, passed: 1, failed: 3, healed: 0, passRate: 25,
    }));
    expect(reverted.tests).toEqual(original.tests);
    expect(reverted.failedTests).toEqual(original.failedTests);
    expect(reverted.healedTests).toEqual([]);
    expect(reverted.healing).toEqual(expect.objectContaining({ reverted: true, verified: 0 }));
    expect(withoutHeals(original)).toBe(original);
  });

  it('lets the run verdict follow an approved heal, and go back when the heal is put back', () => {
    const onlyHealable = {
      ...raw(), runStatus: 'FAILED', runStatusReasons: ['1 test(s) failed.'],
      summary: {
        total: 2, passed: 1, failed: 1, skipped: 0, passRate: 50,
      },
      tests: [test('TC-001', 'failed'), test('TC-003', 'passed')],
      failedTests: [test('TC-001', 'failed')],
    };
    const pending = withHealing(onlyHealable, [heal('TC-001', HEAL_STATUS.VERIFIED)], ROOT);
    expect(pending.runStatus).toBe('FAILED');
    const approved = withApprovedHeals(pending);
    expect([approved.runStatus, approved.runStatusReasons]).toEqual(['PASSED', []]);
    expect(withoutHeals(approved)).toEqual(expect.objectContaining({ runStatus: 'FAILED', runStatusReasons: ['1 test(s) failed.'] }));
    // A run that errored stays errored whatever was healed
    expect(withApprovedHeals(withHealing({ ...onlyHealable, runStatus: 'ERRORED' }, [heal('TC-001', HEAL_STATUS.VERIFIED)], ROOT)).runStatus).toBe('ERRORED');
  });

  it('finds the heals a stored run kept, so another process can put them back, and never reaches outside the framework', () => {
    const stored = withHealing(raw(), proposals(), ROOT);
    const [recorded] = healsRecordedIn(stored, ROOT);
    expect(healsRecordedIn(stored, ROOT)).toHaveLength(1);
    expect(recorded).toEqual(expect.objectContaining({ tcKey: 'TC-001', specFile: SPEC, status: HEAL_STATUS.VERIFIED, diff: { before: 'a', after: 'b' } }));
    const outside = { healedTests: [{ tcKey: 'TC-009', specFile: '../../elsewhere/x.spec.ts', diff: { before: 'a', after: 'b' } }, { tcKey: 'TC-010', specFile: 'tests/x.spec.ts' }] };
    expect(healsRecordedIn(outside, ROOT)).toEqual([]);
    expect(healsRecordedIn(null, ROOT)).toEqual([]);
  });

  it('writes the healing record in the shape the Re-Test console reads', () => {
    expect(toHealingPatches(proposals())).toEqual(expect.objectContaining({
      totalFailed: 2,
      healed: 1,
      unhealed: 1,
      healingRate: 50,
      healingPatches: [expect.objectContaining({ healed: true, tcKey: 'TC-001', context: SPEC, errorMessage: 'locator.click: Timeout' })],
      unhealedTests: [{ tcKey: 'TC-002', status: HEAL_STATUS.VERIFY_FAILED, reason: 'still failed' }],
    }));
    expect(toHealingPatches([])).toEqual(expect.objectContaining({ healed: 0, healingRate: 100, healingPatches: [] }));
  });
});
