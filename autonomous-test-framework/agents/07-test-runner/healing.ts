'use strict';

/**
 * @fileoverview How the Test Runner heals inside its own stage. Failures are analysed while the suite is still
 * running; the proposed heals are written when it has ended, re-run on their own, kept when the test passes and put
 * back when it does not. This file holds the pure parts — what counts as a failure to heal, the arguments of the
 * verification run, and the shape of the results once heals are in — so they are tested without a browser or a model.
 */

import * as fs from 'fs';
import * as path from 'path';
import { hasChange } from '../../core/auto-healer/applyHeals';
import { HEAL_LIMITS, HEAL_SCOPE, HEAL_STATUS } from '../../core/auto-healer/constants';
import { HealingSession } from '../../core/auto-healer/HealingSession';
import {
  FinalFailure, HealDeps, HealProposal, PageObjectEdit,
} from '../../core/auto-healer/types';
import { createNdjsonTailer } from '../../core/reporters/progressTail';

/** Environment variable that switches in-stage healing off ("false"). */
export const HEAL_ENABLED_ENV = 'HEAL_ENABLED';

/** Run mode in which nothing is healed: a re-test of tests that were already analysed once. */
const RETEST_MODE = 'FAILED';

/** Progress event kinds the Test Runner acts on. */
const PROGRESS_EVENT = Object.freeze({ BEGIN: 'begin', TEST: 'test' } as const);

const FAILING_STATUSES: ReadonlySet<string> = new Set(['failed', 'timedOut', 'interrupted']);
const PASSED = 'passed';

/** Settings of the verification run. */
export interface VerifyConfig {
  workers: number | string;
  timeout: number | string;
  headless: boolean;
  /** Directory the verification run writes its attachments to. */
  outputDir: string;
  /** Playwright config file, when the run does not use the one in the working directory. */
  configFile?: string;
}

/** A live healing session and the tail that feeds it. */
export interface LiveHealing {
  session: HealingSession;
  /** What the session works with; the later rounds of the same run use it again. */
  deps: HealDeps;
  /** Stops reading the progress stream; analysis already started keeps running. */
  stop(): void;
}

/**
 * Whether this run heals. A re-test never does, and HEAL_ENABLED=false or `heal: false` switches healing off.
 * @param {{ heal?: boolean, mode?: string }} input
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
export function healingEnabled(input: { heal?: boolean; mode?: string }, env: NodeJS.ProcessEnv = process.env): boolean {
  return input.mode !== RETEST_MODE && input.heal !== false && String(env[HEAL_ENABLED_ENV] || '').toLowerCase() !== 'false';
}

/**
 * The failure a progress event reports, when the event is the attempt that settled a test as failed.
 * @param {any} event - One line of the progress stream
 * @returns {FinalFailure | null}
 */
export function toFinalFailure(event: any): FinalFailure | null {
  if (event?.t !== PROGRESS_EVENT.TEST || event.final !== true || !event.filePath) return null;
  return {
    tcKey: event.tcKey || null,
    title: String(event.title || ''),
    specFile: path.resolve(String(event.filePath)),
    project: event.project || null,
    error: { message: String(event.error?.message || 'Unknown error'), stack: event.error?.stack },
    snapshotFile: event.snapshot || null,
  };
}

/**
 * The failures of a finished run, from its parsed report. They are offered to the session as well, so a run whose
 * progress stream broke is still healed, only later.
 * @param {any[]} failedTests - Parsed failures; `location.file` is relative to the specs directory
 * @param {string} specsDir - Absolute directory the report's file names are relative to
 * @returns {FinalFailure[]}
 */
export function failuresFromResults(failedTests: any[], specsDir: string): FinalFailure[] {
  return (failedTests || []).filter((test) => test?.location?.file).map((test) => ({
    tcKey: test.tcKey || null,
    title: String(test.title || ''),
    specFile: path.resolve(specsDir, String(test.location.file)),
    project: test.project || null,
    error: { message: String(test.error?.message || 'Unknown error'), stack: test.error?.stack },
    snapshotFile: test.errorContext || null,
  }));
}

/**
 * Starts healing for a run that is about to begin: empties the progress stream, so nothing of an earlier run is
 * taken for a failure of this one, and offers each final failure to a new session as it is reported.
 * @param {string} progressFile
 * @param {HealDeps} deps
 * @returns {LiveHealing}
 */
export function startLiveHealing(progressFile: string, deps: HealDeps): LiveHealing {
  fs.mkdirSync(path.dirname(progressFile), { recursive: true });
  fs.writeFileSync(progressFile, '', 'utf-8');
  const session = new HealingSession(deps);
  const tailer = createNdjsonTailer(progressFile, (event) => {
    const failure = toFinalFailure(event);
    if (failure) session.offer(failure);
  }, { onError: (message, detail) => deps.logger?.warn?.(message, detail) });
  tailer.start();
  return { session, deps, stop: () => tailer.stop() };
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Playwright arguments that re-run exactly the healed tests, once, without touching what the main run reported:
 * only the JSON reporter (so the HTML and JUnit reports and the progress stream stay as they are) and a directory
 * of its own for attachments.
 * @param {HealProposal[]} applied - Heals that were written
 * @param {VerifyConfig} config
 * @returns {string[]}
 */
export function buildVerifyArgs(applied: HealProposal[], config: VerifyConfig): string[] {
  const files = [...new Set(applied.map((heal) => escapeRegex(path.basename(heal.specFile))))];
  const keys = [...new Set(applied.map((heal) => escapeRegex(heal.tcKey)))];
  return [
    ...files,
    // A key is matched as a whole token, so TC-001 does not also run TC-0010
    `--grep=(?:${keys.join('|')})(?![\\w-])`,
    '--reporter=json',
    '--retries=0',
    `--workers=${config.workers}`,
    `--timeout=${config.timeout}`,
    `--output=${config.outputDir}`,
    ...(config.headless ? [] : ['--headed']),
    ...(config.configFile ? [`--config=${config.configFile}`] : []),
  ];
}

/** Whether a parsed test is the test a heal belongs to: the same key in the same spec file. */
function sameTest(test: any, heal: HealProposal): boolean {
  return test?.tcKey === heal.tcKey && path.basename(String(test?.location?.file || '')) === path.basename(heal.specFile);
}

/**
 * The control for a heal: the failing tests run once more, unchanged and on their own. A test that passes then did
 * not fail because of anything in its body — parallel load, a shared account or a slow answer did it — so whatever
 * the model changed would be credited with a fix it did not make. Such a proposal is dropped and never written.
 * @param {HealProposal[]} proposed - Proposals not yet written; updated in place
 * @param {any[]} controlTests - Parsed tests of the control run (empty when it gave no result, which decides nothing)
 */
export function settleControl(proposed: HealProposal[], controlTests: any[]): void {
  for (const heal of proposed) {
    const runs = (controlTests || []).filter((test) => sameTest(test, heal));
    if (runs.length === 0 || !runs.every((test) => test.status === PASSED)) continue;
    Object.assign(heal, {
      status: HEAL_STATUS.PASSES_UNCHANGED,
      reason: 'The test passed unchanged when run on its own, so the failure was not caused by the test: flaky or load-dependent.',
    });
  }
}

/**
 * Decides each written heal from the verification run: VERIFIED when its test ran and passed in every browser
 * project, VERIFY_FAILED otherwise — including when the run produced no result for it.
 * @param {HealProposal[]} applied - Updated in place
 * @param {any[]} verifyTests - Parsed tests of the verification run (empty when it crashed)
 */
export function settleVerification(applied: HealProposal[], verifyTests: any[]): void {
  for (const heal of applied) {
    const runs = (verifyTests || []).filter((test) => sameTest(test, heal));
    const passed = runs.length > 0 && runs.every((test) => test.status === PASSED);
    Object.assign(heal, passed
      ? { status: HEAL_STATUS.VERIFIED }
      : { status: HEAL_STATUS.VERIFY_FAILED, reason: runs.length > 0 ? 'The test still failed with the heal in place; the file was put back.' : 'The verification run gave no result for this test; the file was put back.' });
  }
}

/**
 * The next round of a run's healing. A test whose stale locator was healed can stop at the next stale one; each test
 * that still fails its re-run is looked at again, with the page as that re-run left it, for a page-object locator to
 * heal. Nothing else is tried here: the test body was looked at in the first round.
 * @param {HealProposal[]} applied - Heals written so far
 * @param {any[]} verifyTests - Parsed tests of the re-run
 * @param {HealDeps} deps
 * @returns {Promise<HealProposal[]>} Proposals not yet written, one per test that has a further locator to heal
 */
export async function healFurther(applied: HealProposal[], verifyTests: any[], deps: HealDeps): Promise<HealProposal[]> {
  const session = new HealingSession(deps, HEAL_LIMITS, HEAL_SCOPE.PAGE_OBJECTS);
  let offered = 0;
  for (const heal of applied) {
    const failing = (verifyTests || []).find((test) => sameTest(test, heal) && test.status !== PASSED && test.error?.message);
    if (!failing) continue;
    offered += 1;
    session.offer({
      tcKey: heal.tcKey, title: heal.title, specFile: heal.specFile, project: failing.project || null, error: { message: String(failing.error.message) }, snapshotFile: failing.errorContext || null,
    });
  }
  if (offered === 0) return [];
  return (await session.settle(HEAL_LIMITS.SETTLE_BUDGET_MS)).filter((proposal) => proposal.status === HEAL_STATUS.PROPOSED);
}

/**
 * Folds the heals a later round wrote into the heal of the same test, so each test has one record of everything that
 * was changed for it.
 * @param {HealProposal[]} applied - Heals of the earlier rounds; updated in place
 * @param {HealProposal[]} written - Heals the later round wrote
 */
export function mergeRound(applied: HealProposal[], written: HealProposal[]): void {
  for (const later of written) {
    const first = applied.find((heal) => heal.tcKey === later.tcKey && heal.specFile === later.specFile);
    if (!first) continue;
    first.pageObjectEdits = [...(first.pageObjectEdits || []), ...(later.pageObjectEdits || [])];
    first.description = [first.description, later.description].filter(Boolean).join(' · ');
  }
}

const passRate = (passed: number, total: number) => (total > 0 ? Math.round((passed / total) * 100) : 0);

const RUN_PASSED = 'PASSED';
const RUN_FAILED = 'FAILED';

/**
 * The run verdict once the number of failed tests has changed: only FAILED and PASSED follow that number. A run that
 * errored, ran nothing or carries no verdict keeps what it has.
 */
function verdictFor(results: any, failed: number): Record<string, unknown> {
  if (results.runStatus !== RUN_PASSED && results.runStatus !== RUN_FAILED) return {};
  return failed > 0
    ? { runStatus: RUN_FAILED, runStatusReasons: [`${failed} test(s) failed.`] }
    : { runStatus: RUN_PASSED, runStatusReasons: [] };
}

/** A path as the results store it: relative to the framework, with forward slashes. */
const stored = (file: string, frameworkRoot: string) => path.relative(frameworkRoot, file).replace(/\\/g, '/');

function healedTestEntry(heal: HealProposal, frameworkRoot: string): Record<string, unknown> {
  const specFile = stored(heal.specFile, frameworkRoot);
  const pageObjectEdits = (heal.pageObjectEdits || []).map((edit) => ({ ...edit, file: stored(edit.file, frameworkRoot) }));
  return {
    tcKey: heal.tcKey,
    title: heal.title,
    projects: heal.projects,
    specFile,
    // Every file the heal changed: what approving the run accepts
    changedFiles: [...new Set([...(heal.diff ? [specFile] : []), ...pageObjectEdits.map((edit) => edit.file)])],
    originalError: heal.errorMessage,
    strategyUsed: heal.strategyUsed,
    description: heal.description,
    diff: heal.diff,
    pageObjectEdits,
  };
}

/**
 * The run's results with its heals recorded but not yet counted. A heal changes reviewed code after the last review,
 * so until a person approves it the test stays what it was: failed, in `failedTests`, out of the pass rate. It is
 * only marked `healPending`. `withApprovedHeals` is what counts it as passed.
 * @param {any} results - Execution results as parsed from the main run
 * @param {HealProposal[]} proposals - Every test healing looked at
 * @param {string} frameworkRoot - Root that reported spec paths are made relative to
 * @returns {any} New results object
 */
export function withHealing(results: any, proposals: HealProposal[], frameworkRoot: string): any {
  const verified = proposals.filter((heal) => heal.status === HEAL_STATUS.VERIFIED);
  const isHealed = (test: any) => FAILING_STATUSES.has(test.status) && verified.some((heal) => sameTest(test, heal));
  const mark = (test: any) => (isHealed(test) ? { ...test, healPending: true } : test);
  const tests = (results.tests || []).map(mark);
  const { summary } = results;
  return {
    ...results,
    tests,
    failedTests: (results.failedTests || []).map(mark),
    initialFailures: results.failedTests || [],
    healedTests: verified.map((heal) => healedTestEntry(heal, frameworkRoot)),
    healing: {
      enabled: true,
      attempted: proposals.length,
      verified: verified.length,
      approved: false,
      reverted: false,
      outcomes: proposals.map((heal) => ({
        tcKey: heal.tcKey, title: heal.title, status: heal.status, reason: heal.reason, strategyUsed: heal.strategyUsed,
      })),
    },
    summary: { ...summary, healed: 0, healedPendingApproval: tests.filter((test: any) => test.healPending).length },
  };
}

/**
 * The heals a stored run kept, in the form the engine reverts them. Read from the results, so it works when the
 * process that made the heals is gone. A spec or page-object path outside the framework is never touched.
 * @param {any} results - Execution results
 * @param {string} frameworkRoot
 * @returns {HealProposal[]}
 */
export function healsRecordedIn(results: any, frameworkRoot: string): HealProposal[] {
  const inside = (file: string) => file.startsWith(frameworkRoot + path.sep);
  const editsOf = (healed: any): PageObjectEdit[] => (healed.pageObjectEdits || [])
    .map((edit: any) => ({ ...edit, file: path.resolve(frameworkRoot, String(edit.file || '')) }))
    .filter((edit: PageObjectEdit) => inside(edit.file));
  return (results?.healedTests || [])
    .map((healed: any): HealProposal => ({
      tcKey: healed.tcKey, title: healed.title, specFile: path.resolve(frameworkRoot, String(healed.specFile || '')), projects: healed.projects || [], status: HEAL_STATUS.VERIFIED, errorMessage: String(healed.originalError || ''), diff: healed.diff, pageObjectEdits: editsOf(healed),
    }))
    .filter((heal: HealProposal) => inside(heal.specFile) && hasChange(heal));
}

/**
 * Test case keys of the heals that are written and verified but not yet approved by a person.
 * @param {any} results - Execution results
 * @returns {string[]}
 */
export function pendingHeals(results: any): string[] {
  return (results?.tests || []).filter((test: any) => test.healPending).map((test: any) => test.tcKey);
}

/**
 * The results once a person has approved the run with its heals: a healed test counts as passed and leaves
 * `failedTests`, which is what the Bug Reporter files from. The failures as they first happened stay in `initialFailures`.
 * @param {any} results - Results produced by withHealing
 * @returns {any} New results object
 */
export function withApprovedHeals(results: any): any {
  if (!results?.healing || pendingHeals(results).length === 0) return results;
  const tests = results.tests.map((test: any) => {
    if (!test.healPending) return test;
    const { healPending, ...rest } = test;
    return {
      ...rest, status: PASSED, healed: true, originalStatus: test.status, originalError: test.error, error: null,
    };
  });
  const healedCount = tests.filter((test: any) => test.healed).length;
  const { summary } = results;
  return {
    ...results,
    ...verdictFor(results, summary.failed - healedCount),
    tests,
    failedTests: (results.failedTests || []).filter((test: any) => !test.healPending),
    healing: { ...results.healing, approved: true },
    summary: {
      ...summary,
      passed: summary.passed + healedCount,
      failed: summary.failed - healedCount,
      healed: healedCount,
      healedPendingApproval: 0,
      failedBeforeHealing: summary.failed,
      initialPassRate: summary.passRate,
      passRate: passRate(summary.passed + healedCount, summary.total),
    },
  };
}

/**
 * The run's results as they were before any heal, for when the heals have been put back (the gate was not approved).
 * @param {any} results - Results produced by withHealing
 * @returns {any} New results object
 */
export function withoutHeals(results: any): any {
  if (!results?.healing || !results.initialFailures) return results;
  const tests = (results.tests || []).map((test: any) => {
    if (test.healPending) {
      const { healPending, ...pending } = test;
      return pending;
    }
    if (!test.healed) return test;
    const {
      healed, originalStatus, originalError, ...rest
    } = test;
    return { ...rest, status: originalStatus, error: originalError };
  });
  const { healedPendingApproval, ...summary } = results.summary;
  const failed = summary.failedBeforeHealing ?? summary.failed;
  const passed = summary.passed - (summary.healed || 0);
  return {
    ...results,
    ...verdictFor(results, failed),
    tests,
    failedTests: results.initialFailures,
    healedTests: [],
    healing: { ...results.healing, verified: 0, reverted: true },
    summary: {
      ...summary, passed, failed, healed: 0, passRate: passRate(passed, summary.total),
    },
  };
}

/**
 * The `healingPatches` artifact, in the shape the Re-Test console and the dashboard read.
 * @param {HealProposal[]} proposals
 * @returns {any}
 */
export function toHealingPatches(proposals: HealProposal[]): any {
  const verified = proposals.filter((heal) => heal.status === HEAL_STATUS.VERIFIED);
  return {
    healingId: `heal_${Date.now()}`,
    healedAt: new Date().toISOString(),
    totalFailed: proposals.length,
    healed: verified.length,
    unhealed: proposals.length - verified.length,
    healingRate: proposals.length > 0 ? Math.round((verified.length / proposals.length) * 100) : 100,
    healingPatches: verified.map((heal) => ({
      healed: true,
      tcKey: heal.tcKey,
      strategyUsed: heal.strategyUsed,
      description: heal.description,
      actionTaken: `Patched ${[...new Set([...(heal.diff ? [heal.specFile] : []), ...(heal.pageObjectEdits || []).map((edit) => edit.file)])].map((file) => path.basename(file)).join(', ')}`,
      context: heal.specFile,
      selectorFixed: heal.selectorFixed,
      diff: heal.diff,
      pageObjectEdits: heal.pageObjectEdits,
      errorMessage: heal.errorMessage,
    })),
    unhealedTests: proposals.filter((heal) => heal.status !== HEAL_STATUS.VERIFIED).map((heal) => ({ tcKey: heal.tcKey, status: heal.status, reason: heal.reason })),
    strategies: [...new Set(verified.map((heal) => heal.strategyUsed))],
  };
}
