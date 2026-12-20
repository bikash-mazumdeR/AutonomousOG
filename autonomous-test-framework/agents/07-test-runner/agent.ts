/**
 * @fileoverview Agent 07 — Test Runner.
 * Executes all reviewed Playwright spec files and K6 performance scripts
 * in a multi-threaded, state-safe manner. Collects results, attachments,
 * and produces a structured ExecutionReport for downstream agents.
 *
 * @module TestRunnerAgent
 * @version 1.0.0
 */

import path from 'path';
import { unapprovedInputReason } from '../../core/pipeline/upstreamApproval';
import fs from 'fs';
import { execSync, spawn } from 'child_process';

import { stateManager, STAGE_STATUS } from '../../core/state-manager/StateManager';
import { projectPaths } from '../../core/aut/projectPaths';
import { memoryEngine } from '../../core/project-memory/MemoryEngine';
import { approvalGate } from '../../core/approval-gate/ApprovalGate';
import { Logger } from '../../core/logger/Logger';
import { FRAMEWORK_CONFIG, PIPELINE_STAGES } from '../../config/framework.config';
import { LATEST_PROJECT_SQL } from '../../core/state-manager/projectResolver';
import { HEAL_LIMITS, HEAL_STATUS } from '../../core/auto-healer/constants';
import {
  applyProposals, claimSharedEdits, hasChange, recordVerifiedHeals, revertHeals,
} from '../../core/auto-healer/applyHeals';
import { snapshotAttachment } from '../../core/auto-healer/pageSnapshot';
import { buildHealDeps } from './healDeps';
import {
  buildVerifyArgs, failuresFromResults, healFurther, healingEnabled, mergeRound, settleVerification, startLiveHealing, healsRecordedIn, settleControl, toHealingPatches, pendingHeals, withApprovedHeals, withHealing, withoutHeals,
} from './healing';
import {
  ExpectedTest, missingTests, reportLevelErrors, RUN_STATUS, runVerdict, UNTRUSTED_RUN,
} from './runVerdict';
import { allProjectSecrets, replaceSecrets } from '../../core/aut/knownSecrets';

// ─── Constants ────────────────────────────────────────────────────────────────

const STAGE_ID = '07-test-runner';
const STAGE_NAME = 'Test Runner';
const NEXT_STAGE = '08-bug-reporter';

const REPORTS_DIR = path.resolve(__dirname, '../../reports');
const JSON_REPORT_PATH = path.join(REPORTS_DIR, 'json/playwright-results.json');
const HTML_REPORT_DIR = path.join(REPORTS_DIR, 'html');
const ATTACH_DIR = path.join(REPORTS_DIR, 'attachments');

/**
 * NDJSON progress stream consumed by the Agent 07 UI's live results grid. A fixed path lets the UI
 * tail it without first discovering a run id; AriaProgressReporter truncates it on every run start.
 */
const PROGRESS_FILE_PATH = path.join(REPORTS_DIR, 'json', 'agent07-progress.ndjson');

const FRAMEWORK_ROOT = path.resolve(__dirname, '../..');

/** Playwright's command-line entry, run with this Node: no shell stands between the arguments and Playwright. */
const PLAYWRIGHT_CLI = require.resolve('@playwright/test/cli');

/** Where the run that re-checks healed tests reports, apart from the main run's reports. */
const HEAL_VERIFY_DIR = path.join(REPORTS_DIR, 'heal-verify');
const HEAL_VERIFY_REPORT = path.join(HEAL_VERIFY_DIR, 'results.json');
/** Report of the control run: the failing tests once more, unchanged, before any heal is written. */
const HEAL_CONTROL_REPORT = path.join(HEAL_VERIFY_DIR, 'control-results.json');

/** Stage whose specs a heal patches; it is told when its output needed healing. */
const SCRIPT_GENERATOR_STAGE = '05-playwright-script-generator';

/** Gate status that keeps the heals a run made. */
const APPROVED = 'APPROVED';

/** @enum {string} */
const TEST_RESULT = Object.freeze({
  PASSED: 'passed',
  FAILED: 'failed',
  SKIPPED: 'skipped',
  FLAKY: 'flaky',
  TIMED_OUT: 'timedOut',
  INTERRUPTED: 'interrupted',
});

/**
 * Statuses that mean the test did not pass. Playwright reports timeouts as 'timedOut' and aborted
 * runs as 'interrupted'; counting only 'failed' left those tests in `total` but in none of the
 * pass/fail/skip buckets, silently deflating passRate.
 */
/**
 * Text as it may be stored and passed on. Playwright quotes the value an action used in its failure log, so a failed
 * `fill` of a password field would otherwise reach the results, the bug report, the email and the chat model.
 */
const withoutSecrets = (text: string): string => (text ? replaceSecrets(text, allProjectSecrets(process.env)) : text);

/** Stage whose verdict decides whether scripts may run, and the decision that forbids it. */
const CODE_REVIEW_STAGE = '06-automation-reviewer';
const REVIEW_REJECT = 'REJECT';

/** Status the script generator gives a test case it wrote a test for. */
const GENERATED_STATUS = 'GENERATED';

/** A spec file as a Playwright file filter: forward slashes, with regular-expression characters taken literally. */
const playwrightFileFilter = (file: string): string => file.replace(/\\/g, '/').replace(/[.*+?^${}()|[\]]/g, '\\$&');

const FAILING_STATUSES = Object.freeze([
  TEST_RESULT.FAILED, TEST_RESULT.TIMED_OUT, TEST_RESULT.INTERRUPTED,
]);

/** Playwright colourises error text; strip control codes before they reach a report or the UI. */
const ANSI_PATTERN = /\[[0-9;]*[a-zA-Z]/g;

/**
 * Removes ANSI escape codes from a string.
 * @param {string} value
 * @returns {string}
 */
function stripAnsi(value: unknown): string {
  return typeof value === 'string' ? value.replace(ANSI_PATTERN, '') : '';
}

/** @enum {string} */
const RUN_MODE = Object.freeze({
  FULL: 'FULL', // All specs
  SMOKE: 'SMOKE', // @Smoke tagged only
  REGRESSION: 'REGRESSION', // @Regression tagged only
  FAILED: 'FAILED', // Only previously failed TCs (used by Agent 11)
});

// ─── TestRunnerAgent ──────────────────────────────────────────────────────────

/**
 * @class TestRunnerAgent
 * @description Executes Playwright tests and K6 scripts with full result capture.
 */
class TestRunnerAgent {
  private _heals: any;
  private _logger: any;
  private _startTime: any;

  constructor() {
    this._logger = new Logger(STAGE_ID);
    this._startTime = null;
    /** Every test healing looked at in this run; the verified ones are what a rejected gate puts back. */
    this._heals = [];
  }

  // ── Entry Point ──────────────────────────────────────────────────────────

  /**
   * @param {Object}  input
   * @param {Object}  input.reviewedScripts   - Agent 06 output
   * @param {Object}  [input.testData]        - Agent 04 output (manifest)
   * @param {string}  [input.mode]            - RUN_MODE (default: FULL)
   * @param {Array}   [input.targetTCKeys]    - Specific TC keys (for FAILED mode)
   * @returns {Promise<AgentResult>}
   */
  async run(input: any) {
    this._startTime = Date.now();
    this._logger.stage('START', STAGE_ID, { mode: input.mode || RUN_MODE.FULL });

    if (!input.reviewedScripts) {
      throw new Error('reviewedScripts not found. Ensure Agent 06 completed successfully.');
    }

    try {
      await this._revertUnapprovedHeals();
      await stateManager.markStageRunning(STAGE_ID);
      this._ensureDirs();

      const scripts = input.reviewedScripts.approvedScripts || input.reviewedScripts;
      const mode = input.mode || RUN_MODE.FULL;
      await this._assertReviewAllowsRun(input.reviewedScripts);
      const env = this._buildEnv(input.testData);

      this._logger.info('Execution starting', {
        specFiles: scripts.specFiles?.length || 0,
        k6Files: scripts.k6Files?.length || 0,
        mode,
        workers: FRAMEWORK_CONFIG.playwright.workers,
        headless: FRAMEWORK_CONFIG.playwright.headless,
      });

      // ── 1-5. Run the tests; failures are analysed for healing while the rest still run ──
      const healing = await this._startHealing({ ...input, mode });
      const expectedTests = input.expectedTests || await this._expectedTests(scripts, mode);
      const rawResults = await this.executeTests({ ...input, expectedTests }, env);

      // A run that did not complete as a run says nothing about the application: no heal, no gate, the stage fails
      if (UNTRUSTED_RUN.has(rawResults.runStatus)) {
        healing?.stop();
        await this._persist(rawResults);
        throw new Error(`The test run cannot be trusted (${rawResults.runStatus}): ${rawResults.runStatusReasons.join(' ')}`);
      }

      // ── 5b. Write the heals, re-run the healed tests, keep what passes ──
      let executionResults = healing ? await this._healAndVerify(healing, rawResults, env, input) : rawResults;

      // ── 6. Update memory with failures ────────────────────────────────
      await this._updateMemory(executionResults);

      // ── 7. Persist ─────────────────────────────────────────────────────
      await this._persist(executionResults);
      await stateManager.markStageCompleted(STAGE_ID, executionResults);

      const durationMs = Date.now() - this._startTime;
      this._logger.stage('COMPLETE', STAGE_ID, {
        passed: executionResults.summary.passed,
        failed: executionResults.summary.failed,
        passRate: `${executionResults.summary.passRate}%`,
        durationMs,
      });

      const warnings = this._buildWarnings(executionResults);
      const agentResult = this._buildAgentResult(executionResults, warnings, durationMs);

      // ── 8. Approval gate ───────────────────────────────────────────────
      const gateResult = await approvalGate.waitForApproval({
        stageId: STAGE_ID,
        stageName: STAGE_NAME,
        nextStageName: NEXT_STAGE,
        summary: this._buildApprovalSummary(executionResults),
        fullOutput: executionResults,
        warnings,
        blockers: this._buildBlockers(executionResults),
      });

      agentResult.approvalStatus = gateResult.status;
      agentResult.approvalComment = gateResult.comment;

      // A run that is not approved keeps none of its heals: the spec files go back to what was executed.
      // An approved one keeps them, and only now do they count as passed and enter the healing memory.
      if (gateResult.status !== APPROVED && this._heals.length > 0) {
        executionResults = await this.revertHealing(executionResults);
        agentResult.output = executionResults;
      } else if (gateResult.status === APPROVED && pendingHeals(executionResults).length > 0) {
        executionResults = withApprovedHeals(executionResults);
        await this._persist(executionResults);
        await this._rememberHeals(this._heals);
        agentResult.output = executionResults;
      }

      await memoryEngine.recordApprovalFeedback(
        STAGE_ID,
        gateResult.status,
        gateResult.comment,
        `Pass: ${executionResults.summary.passed}, Fail: ${executionResults.summary.failed}`,
      );

      return agentResult;
    } catch (error: any) {
      this._logger.error('Agent execution failed', { error: error.message });
      await stateManager.markStageFailed(STAGE_ID, error);
      throw error;
    }
  }

  // ── Execution without stage side effects ──────────────────────────────────

  /**
   * Runs the tests and returns their results: Playwright, then K6, parsed, with attachments and flaky tests. It
   * marks no stage, writes no artifact and opens no gate, so the Re-Test stage can re-run tests through it without
   * the run passing for a second Test Runner stage.
   * @param {Object} input - As for run(); `playwrightConfig` names a Playwright config other than the default
   * @param {Object} [env] - Environment of the child processes (built from the input when omitted)
   * @returns {Promise<Object>} Execution results
   */
  async executeTests(input: any, env = this._buildEnv(input.testData)) {
    this._startTime = this._startTime || Date.now();
    this._ensureDirs();
    const scripts = input.reviewedScripts?.approvedScripts || input.reviewedScripts || {};
    const mode = input.mode || RUN_MODE.FULL;
    const specFiles = this._specFilesToRun(scripts);
    // File arguments come last: Playwright then runs these spec files and no other in the project's folder
    const args = [...this._buildPlaywrightArgs(mode, input.targetTCKeys, input.playwrightConfig), ...specFiles.map(playwrightFileFilter)];
    const playwrightResult = await this._runPlaywright(args, env, JSON_REPORT_PATH);

    const k6Results = [];
    if (scripts.k6Files && scripts.k6Files.length > 0 && mode !== RUN_MODE.FAILED) {
      for (const k6File of scripts.k6Files) {
        k6Results.push(await this._runK6Script(k6File, env));
      }
    }

    const executionResults: any = this._parseResults(playwrightResult, k6Results, mode, mode === RUN_MODE.FULL ? input.expectedTests || [] : []);
    executionResults.specFilesRun = specFiles.map((file: string) => path.relative(FRAMEWORK_ROOT, file).replace(/\\/g, '/'));
    executionResults.attachments = this._collectAttachments();
    executionResults.flakyTests = this._identifyFlakyTests(executionResults);
    return executionResults;
  }

  /**
   * Puts back heals an earlier run wrote and no one approved. That run's process can end at its gate without a
   * decision (a closed terminal, a kill, a new run started from the UI); its heals would otherwise stay in the spec
   * files as model-written code no review has seen, and this run would execute them as if they were the reviewed tests.
   * @private
   */
  async _revertUnapprovedHeals(): Promise<void> {
    const previous = await stateManager.getPipelineArtifact('executionResults');
    if (pendingHeals(previous).length === 0) return;
    const reverted = revertHeals(healsRecordedIn(previous, FRAMEWORK_ROOT));
    this._logger.warn('Heals of an earlier run were never approved: put back before this run', { tcKeys: reverted });
    await stateManager.setPipelineArtifact('executionResults', withoutHeals(previous));
  }

  /**
   * Stops a run the code review did not allow. A review that decided REJECT lets its scripts run only when a person
   * approved that stage all the same; whichever way this stage was started, the review's verdict is not skipped.
   * @private
   * @param {Object} reviewedScripts - The code review's output
   */
  async _assertReviewAllowsRun(reviewedScripts: any): Promise<void> {
    if (reviewedScripts?.reviewDecision !== REVIEW_REJECT) return;
    const review = await stateManager.get(`stages.${CODE_REVIEW_STAGE}`);
    if (review?.approval === APPROVED) return;
    const why = (reviewedScripts.blockers || []).slice(0, 3).join('; ') || 'no blocker recorded';
    throw new Error(`The code review decided REJECT and no one approved it, so its scripts are not run: ${why}`);
  }

  /**
   * The reviewed spec files this run executes, as absolute paths. A reviewed file that is no longer on disk stops the
   * run: executing the rest would report a suite that is not the one that was reviewed.
   * @private
   * @param {Object} scripts - approvedScripts of the code review
   * @returns {string[]} Empty when the review names no spec file (the whole project folder then runs)
   */
  _specFilesToRun(scripts: any): string[] {
    // An empty list with blocked files is not "no list": running the whole folder would run exactly what was blocked
    if (Array.isArray(scripts?.specFiles) && scripts.specFiles.length === 0 && (scripts.blockedFiles || []).length > 0 && (scripts.k6Files || []).length === 0) {
      throw new Error(`The code review blocked every script, so there is nothing to run: ${scripts.blockedFiles.map((file: string) => path.basename(String(file))).join(', ')}`);
    }
    const files: string[] = (scripts?.specFiles || []).map((file: string) => path.resolve(FRAMEWORK_ROOT, String(file)));
    const missing = files.filter((file) => !fs.existsSync(file));
    if (missing.length > 0) {
      throw new Error(`Reviewed spec file(s) not found, so the reviewed suite cannot be run: ${missing.map((file) => path.basename(file)).join(', ')}`);
    }
    return files;
  }

  /**
   * The generated tests a full run must execute: every GENERATED test case of the script generator whose spec file
   * is among the reviewed ones. A test in this list with no result makes the run ERRORED instead of quietly smaller.
   * @private
   * @returns {Promise<ExpectedTest[]>} Empty for a partial run, or when the generator's artifact is not available
   */
  async _expectedTests(scripts: any, mode: string): Promise<ExpectedTest[]> {
    if (mode !== RUN_MODE.FULL) return [];
    const reviewed = new Set(this._specFilesToRun(scripts).map((file) => file.toLowerCase()));
    let generated: any = null;
    try {
      generated = await stateManager.getPipelineArtifact('playwrightScripts');
    } catch (error: any) {
      this._logger.warn('Generated test list not available; executed tests are not reconciled against it', { error: error.message });
    }
    return (generated?.testCases || [])
      .filter((tc: any) => tc.status === GENERATED_STATUS && tc.file && tc.tcKey)
      .map((tc: any) => ({ tcKey: tc.tcKey, specFile: path.resolve(FRAMEWORK_ROOT, tc.file) }))
      .filter((test: ExpectedTest) => reviewed.has(test.specFile.toLowerCase()));
  }

  // ── In-stage healing ──────────────────────────────────────────────────────

  /**
   * Starts analysing failures as they happen. Healing is an addition to a run, never a condition of it: when it
   * cannot start, the run goes on without it.
   * @private
   * @returns {Promise<Object|null>} The live healing, or null when this run does not heal
   */
  async _startHealing(input: any) {
    this._heals = [];
    if (!healingEnabled(input)) return null;
    try {
      return startLiveHealing(PROGRESS_FILE_PATH, await buildHealDeps(STAGE_ID, this._logger));
    } catch (error: any) {
      this._logger.warn('Healing could not start; the run continues without it', { error: error.message });
      return null;
    }
  }

  /**
   * Once the suite has ended: waits for the analysis in flight, writes the proposed heals, re-runs the healed tests
   * and keeps a heal only when its test passes. Any error puts back whatever was written and returns the results
   * as the suite produced them.
   * @private
   * @returns {Promise<Object>} Execution results, with the heals in
   */
  async _healAndVerify(healing: any, results: any, env: any, input: any) {
    let applied: any[] = [];
    try {
      healing.stop();
      const specsDir = input.specsDir || projectPaths(stateManager.getProjectId()).specsDir;
      // The report is the authority on what failed: a failure the live stream missed is analysed now
      failuresFromResults(results.failedTests, specsDir)
        .filter((failure) => fs.existsSync(failure.specFile))
        .forEach((failure) => healing.session.offer(failure));
      const proposals = await healing.session.settle(HEAL_LIMITS.SETTLE_BUDGET_MS);
      await this._controlRun(proposals, env, input.playwrightConfig);
      applied = applyProposals(proposals);
      if (applied.length > 0) await this._verifyHeals(applied, healing.deps, env, input.playwrightConfig);
      this._heals = proposals;
      this._logger.info('Healing finished', { looked: proposals.length, written: applied.length, verified: proposals.filter((p: any) => p.status === HEAL_STATUS.VERIFIED).length });
      return withHealing(results, proposals, FRAMEWORK_ROOT);
    } catch (error: any) {
      this._logger.error('Healing failed; the run continues with its original results', { error: error.message });
      revertHeals(applied);
      this._heals = [];
      return results;
    }
  }

  /**
   * Remembers the heals the re-run confirmed, and tells the script generator that its specs needed them: a heal is
   * lost when a spec is regenerated, so the cause has to be fixed where the spec comes from.
   * @private
   */
  async _rememberHeals(proposals: any) {
    const verified = proposals.filter((heal: any) => heal.status === HEAL_STATUS.VERIFIED);
    await recordVerifiedHeals(verified, memoryEngine);
    if (verified.length === 0) return;
    await memoryEngine.addImprovementRule({
      id: `RULE-07-HEAL-${Date.now()}`,
      description: `In-run healing fixed ${verified.length} test(s): ${verified.map((heal: any) => heal.tcKey).join(', ')}`,
      appliesTo: SCRIPT_GENERATOR_STAGE,
      action: 'APPLY_HEALING_PATTERNS',
      addedAt: new Date().toISOString(),
    });
  }

  /**
   * Runs the tests that have a proposed heal once more, unchanged and on their own, before anything is written. A
   * test that passes this way is not healed (see settleControl).
   * @private
   */
  async _controlRun(proposals: any, env: any, configFile: any) {
    const proposed = proposals.filter((heal: any) => heal.status === HEAL_STATUS.PROPOSED && hasChange(heal));
    if (proposed.length === 0) return;
    const args = buildVerifyArgs(proposed, {
      workers: FRAMEWORK_CONFIG.playwright.workers,
      timeout: FRAMEWORK_CONFIG.playwright.timeout,
      headless: FRAMEWORK_CONFIG.playwright.headless,
      outputDir: path.join(HEAL_VERIFY_DIR, 'control-attachments'),
      configFile,
    });
    const controlEnv = { ...env, PLAYWRIGHT_JSON_OUTPUT_FILE: HEAL_CONTROL_REPORT, ARIA_PROGRESS_FILE: '' };
    fs.rmSync(HEAL_CONTROL_REPORT, { force: true });
    const run = await this._runPlaywright(args, controlEnv, HEAL_CONTROL_REPORT);
    settleControl(proposed, fs.existsSync(HEAL_CONTROL_REPORT) ? this._parsePlaywrightJSON(run).tests : []);
    const unchanged = proposed.filter((heal: any) => heal.status === HEAL_STATUS.PASSES_UNCHANGED).map((heal: any) => heal.tcKey);
    if (unchanged.length > 0) this._logger.warn('Not healed: these tests pass unchanged when run alone', { tcKeys: unchanged });
  }

  /**
   * Re-runs the healed tests on their own and puts back every heal whose test did not pass. A test that gets past
   * its healed locator and stops at the next stale one has that one healed too and is re-run again, for at most
   * HEAL_LIMITS.MAX_ROUNDS re-runs. A page-object locator stays when a test that passed relies on it, whichever
   * test's failure it was healed for.
   * @private
   */
  async _verifyHeals(applied: any, deps: any, env: any, configFile: any) {
    let verifyTests = await this._verifyRun(applied, env, configFile);
    for (let round = 2; round <= HEAL_LIMITS.MAX_ROUNDS; round += 1) {
      // eslint-disable-next-line no-await-in-loop -- each round starts from the re-run of the one before
      const written = applyProposals(await healFurther(applied, verifyTests, deps));
      if (written.length === 0) break;
      mergeRound(applied, written);
      this._logger.info('Healing goes another round', { round, tcKeys: written.map((heal: any) => heal.tcKey) });
      // eslint-disable-next-line no-await-in-loop
      verifyTests = await this._verifyRun(applied, env, configFile);
    }
    settleVerification(applied, verifyTests);
    claimSharedEdits(applied);
    const failed = applied.filter((heal: any) => heal.status === HEAL_STATUS.VERIFY_FAILED);
    const kept = applied.filter((heal: any) => heal.status === HEAL_STATUS.VERIFIED).flatMap((heal: any) => heal.pageObjectEdits || []);
    if (failed.length > 0) this._logger.warn('Heals put back after verification', { tcKeys: revertHeals(failed, undefined, kept) });
  }

  /**
   * One re-run of the healed tests, on their own.
   * @private
   * @returns {Promise<any[]>} The parsed tests of the re-run; empty when it produced no report
   */
  async _verifyRun(applied: any, env: any, configFile: any) {
    const args = buildVerifyArgs(applied, {
      workers: FRAMEWORK_CONFIG.playwright.workers,
      timeout: FRAMEWORK_CONFIG.playwright.timeout,
      headless: FRAMEWORK_CONFIG.playwright.headless,
      outputDir: path.join(HEAL_VERIFY_DIR, 'attachments'),
      configFile,
    });
    // Its own report file and no progress stream, so the main run's reports and live grid stay as they are
    const verifyEnv = { ...env, PLAYWRIGHT_JSON_OUTPUT_FILE: HEAL_VERIFY_REPORT, ARIA_PROGRESS_FILE: '' };
    // A report left by the round before must not be read as the result of this one
    fs.rmSync(HEAL_VERIFY_REPORT, { force: true });
    const run = await this._runPlaywright(args, verifyEnv, HEAL_VERIFY_REPORT);
    return fs.existsSync(HEAL_VERIFY_REPORT) ? this._parsePlaywrightJSON(run).tests : [];
  }

  /**
   * Puts back every heal this run kept and returns the results as they were before healing. Used when the gate is
   * not approved, and by the console's Revert action.
   * @param {Object} executionResults - Results with the heals in
   * @returns {Promise<Object>} Results without them, already persisted
   */
  async revertHealing(executionResults: any) {
    const kept = this._heals.filter((heal: any) => heal.status === HEAL_STATUS.VERIFIED);
    this._logger.warn('Run not approved: heals put back', { tcKeys: revertHeals(kept) });
    this._heals = [];
    const reverted = withoutHeals(executionResults);
    await this._persist(reverted);
    return reverted;
  }

  /**
   * Stores the results and the healing record of the run.
   * @private
   */
  async _persist(executionResults: any) {
    await stateManager.setPipelineArtifact('executionResults', executionResults);
    await stateManager.setPipelineArtifact('healingPatches', toHealingPatches(executionResults.healing?.reverted ? [] : this._heals));
    this._saveResultsToDisk(executionResults);
  }

  // ── Playwright Execution ──────────────────────────────────────────────────

  /**
   * Runs Playwright with the given arguments and waits for it to exit.
   * @private
   * @param {string[]} args - Arguments after `playwright test`
   * @param {Object} env - Environment added to this process's
   * @param {string} jsonPath - Where this run's JSON report lands
   */
  async _runPlaywright(args: any, env: any, jsonPath: any) {
    // Delete any stale JSON report before running
    if (fs.existsSync(jsonPath)) {
      try { fs.unlinkSync(jsonPath); } catch (e) { /* ignore */ }
    }

    return new Promise((resolve) => {
      // Node runs Playwright's CLI directly: a shell would read the `|` of a --grep pattern as a pipe
      const proc = spawn(process.execPath, [PLAYWRIGHT_CLI, 'test', ...args], {
        env: { ...process.env, ...env },
        cwd: FRAMEWORK_ROOT,
        stdio: 'pipe',
        shell: false,
      });

      const stdout: string[] = [];
      const stderr: string[] = [];

      proc.stdout.on('data', (d) => {
        const line = d.toString();
        stdout.push(line);
        process.stdout.write(line);
      });

      proc.stderr.on('data', (d) => {
        const line = d.toString();
        stderr.push(line);
        process.stderr.write(line);
      });

      proc.on('close', (code) => {
        this._logger.info('Playwright process exited', { code });
        resolve({
          exitCode: code,
          stdout: stdout.join(''),
          stderr: stderr.join(''),
          jsonPath,
        });
      });

      proc.on('error', (err) => {
        this._logger.warn('Playwright spawn error — may not be installed', { error: err.message });
        resolve({
          exitCode: -1,
          stdout: '',
          stderr: err.message,
          jsonPath: null,
          spawnError: true,
        });
      });
    });
  }

  /**
   * Builds Playwright CLI args based on run mode.
   * @private
   */
  _buildPlaywrightArgs(mode: any, targetTCKeys: any, configFile?: string) {
    const args = [
      `--workers=${FRAMEWORK_CONFIG.playwright.workers}`,
      `--retries=${FRAMEWORK_CONFIG.playwright.retries}`,
      `--timeout=${FRAMEWORK_CONFIG.playwright.timeout}`,
    ];
    if (configFile) args.push(`--config=${configFile}`);

    if (!FRAMEWORK_CONFIG.playwright.headless) args.push('--headed');

    switch (mode) {
      case RUN_MODE.SMOKE:
        args.push('--grep=@Smoke');
        break;
      case RUN_MODE.REGRESSION:
        args.push('--grep=@Regression');
        break;
      case RUN_MODE.FAILED:
        if (targetTCKeys && targetTCKeys.length > 0) {
          // One argv entry, passed to Playwright as it is: no shell reads the `|`. Whole keys only: TC-001 is not TC-0010.
          args.push(`--grep=(?:${targetTCKeys.map((key: string) => String(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w-])`);
        } else {
          args.push('--last-failed');
        }
        break;
      case RUN_MODE.FULL:
      default:
        break;
    }

    return args;
  }

  // ── K6 Execution ──────────────────────────────────────────────────────────

  /**
   * Executes a single K6 script and captures results.
   * @private
   */
  async _runK6Script(k6FilePath: any, env: any) {
    const filename = path.basename(k6FilePath);
    const jsonOut = path.join(REPORTS_DIR, 'json', `k6-${filename}-${Date.now()}.json`);

    this._logger.info('Launching K6', { script: filename });

    return new Promise((resolve) => {
      const proc = spawn('k6', ['run', '--out', `json=${jsonOut}`, k6FilePath], {
        env: { ...process.env, ...env },
        cwd: path.resolve(__dirname, '../..'),
        stdio: 'pipe',
        shell: process.platform === 'win32',
      });

      const stdout: string[] = [];
      const stderr: string[] = [];

      proc.stdout.on('data', (d) => { stdout.push(d.toString()); process.stdout.write(d); });
      proc.stderr.on('data', (d) => { stderr.push(d.toString()); });

      proc.on('close', (code) => {
        const passed = code === 0;
        const summary = this._parseK6Output(stdout.join(''));

        this._logger.info('K6 script completed', { script: filename, passed, code });

        resolve({
          scriptPath: k6FilePath,
          scriptName: filename,
          exitCode: code,
          passed,
          stdout: stdout.join(''),
          jsonOutput: jsonOut,
          summary,
          thresholdsPassed: passed,
        });
      });

      proc.on('error', (err) => {
        this._logger.warn('K6 not found — skipping performance test', { error: err.message });
        resolve({
          scriptPath: k6FilePath,
          scriptName: filename,
          exitCode: -1,
          passed: null,
          skipped: true,
          error: 'K6 not installed or not in PATH',
          summary: null,
        });
      });
    });
  }

  /**
   * Parses K6 stdout for threshold results.
   * @private
   */
  _parseK6Output(stdout: any) {
    const p95Match = stdout.match(/http_req_duration.*?p\(95\)=([0-9.]+)ms/);
    const failRateMatch = stdout.match(/http_req_failed.*?([0-9.]+)%/);
    const reqCountMatch = stdout.match(/http_reqs.*?(\d+)/);

    return {
      p95ResponseTime: p95Match ? parseFloat(p95Match[1]) : null,
      errorRate: failRateMatch ? parseFloat(failRateMatch[1]) : null,
      totalRequests: reqCountMatch ? parseInt(reqCountMatch[1]) : null,
    };
  }

  // ── Result Parsing ────────────────────────────────────────────────────────

  /**
   * Parses Playwright JSON report + K6 results into unified ExecutionReport.
   * @private
   */
  _parseResults(playwrightResult: any, k6Results: any, mode = RUN_MODE.FULL, expectedTests: ExpectedTest[] = []) {
    const pwResults: any = this._parsePlaywrightJSON(playwrightResult);
    // Reconciled only against a report that exists: without one, every expected test would read as missing
    const notRunTests = pwResults.reportFound ? missingTests(expectedTests, pwResults.tests) : [];
    const verdict = runVerdict({
      exitCode: playwrightResult.exitCode ?? null,
      spawnError: Boolean(playwrightResult.spawnError),
      reportFound: pwResults.reportFound,
      reportErrors: pwResults.reportErrors,
      summary: pwResults,
      notRun: notRunTests,
    });
    if (verdict.status !== RUN_STATUS.PASSED) this._logger.warn('Run verdict', { status: verdict.status, reasons: verdict.reasons });

    // Browsers actually exercised, from the Playwright project each test ran under. The AUT profile
    // can declare several (playwright.config.ts builds one project per browser).
    const browsers = [...new Set(pwResults.tests.map((t: any) => t.project).filter(Boolean))];
    const flakyCount = pwResults.tests.filter((t: any) => t.status === TEST_RESULT.FLAKY).length;

    const summary = {
      total: pwResults.total,
      passed: pwResults.passed,
      failed: pwResults.failed,
      skipped: pwResults.skipped,
      flaky: flakyCount,
      notRun: notRunTests.length,
      // A generated test that did not run is not a pass: it counts in the denominator
      passRate: pwResults.total + notRunTests.length > 0
        ? Math.round((pwResults.passed / (pwResults.total + notRunTests.length)) * 100)
        : 0,
      duration: Date.now() - this._startTime,
      environment: FRAMEWORK_CONFIG.environment,
      browser: browsers.join(', ') || 'chromium',
      browsers: browsers.length > 0 ? browsers : ['chromium'],
      workers: FRAMEWORK_CONFIG.playwright.workers,
      retries: FRAMEWORK_CONFIG.playwright.retries,
    };

    const failedTests = pwResults.tests.filter((t: any) => FAILING_STATUSES.includes(t.status));

    return {
      runId: `run_${Date.now()}`,
      executedAt: new Date().toISOString(),
      mode,
      runStatus: verdict.status,
      runStatusReasons: verdict.reasons,
      exitCode: playwrightResult.exitCode ?? null,
      summary,
      tests: pwResults.tests,
      failedTests,
      notRunTests,
      k6Results,
      attachments: {},
      flakyTests: [],
      rawReport: playwrightResult.jsonPath,
    };
  }

  /**
   * Parses the Playwright JSON reporter output file.
   * @private
   */
  _parsePlaywrightJSON(playwrightResult: any) {
    const empty = {
      total: 0, passed: 0, failed: 0, skipped: 0, tests: [], reportFound: false, reportErrors: [] as string[],
    };

    if (playwrightResult.spawnError || !playwrightResult.jsonPath) {
      this._logger.warn('Playwright JSON report not available — using empty results');
      return empty;
    }

    if (!fs.existsSync(playwrightResult.jsonPath)) {
      this._logger.warn('JSON report file not found', { path: playwrightResult.jsonPath });

      // Counts read from the console are shown, never trusted: without a report the run is ERRORED
      return this._parsePlaywrightStdout(playwrightResult.stdout);
    }

    try {
      const raw = JSON.parse(fs.readFileSync(playwrightResult.jsonPath, 'utf-8'));
      const tests = [];
      let passed = 0; let failed = 0; let
        skipped = 0;

      for (const suite of raw.suites || []) {
        for (const spec of this._flattenSpecs(suite)) {
          for (const result of spec.tests || []) {
            const status = this._normalizeStatus(result.status, result.results);
            const title = spec.title || result.title || '';
            const attempts = result.results || [];
            const test = {
              tcKey: this._extractTCKey(title, result.annotations),
              title,
              status,
              // The last attempt is the one that decided the outcome.
              duration: attempts[attempts.length - 1]?.duration || attempts[0]?.duration || 0,
              retries: (attempts.length || 1) - 1,
              error: status === TEST_RESULT.PASSED || status === TEST_RESULT.SKIPPED
                ? null
                : this._extractError(attempts),
              attachments: this._extractAttachments(attempts),
              // The page as the deciding attempt left it; what a locator heal is grounded in
              errorContext: snapshotAttachment(attempts[attempts.length - 1]?.attachments),
              annotations: result.annotations || [],
              project: result.projectName || null,
              location: spec.file
                ? { file: spec.file, line: spec.line || result.line || 0 }
                : null,
            };

            tests.push(test);
            if (status === TEST_RESULT.PASSED || status === TEST_RESULT.FLAKY) passed++;
            else if (FAILING_STATUSES.includes(status)) failed++;
            else if (status === TEST_RESULT.SKIPPED) skipped++;
          }
        }
      }

      return {
        total: tests.length, passed, failed, skipped, tests, reportFound: true, reportErrors: reportLevelErrors(raw),
      };
    } catch (err: any) {
      this._logger.error('Failed to parse Playwright JSON report', { error: err.message });
      return this._parsePlaywrightStdout(playwrightResult.stdout);
    }
  }

  /**
   * Falls back to parsing stdout when JSON report is unavailable.
   * @private
   */
  _parsePlaywrightStdout(stdout: any) {
    const clean = (stdout || '').replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '');
    const passMatch = clean.match(/(\d+)\s+passed/);
    const failMatch = clean.match(/(\d+)\s+failed/);
    const skipMatch = clean.match(/(\d+)\s+skipped/);

    const passed = passMatch ? parseInt(passMatch[1], 10) : 0;
    const failed = failMatch ? parseInt(failMatch[1], 10) : 0;
    const skipped = skipMatch ? parseInt(skipMatch[1], 10) : 0;

    return {
      total: passed + failed + skipped,
      passed,
      failed,
      skipped,
      tests: [],
      reportFound: false,
      reportErrors: [] as string[],
    };
  }

  /**
   * Flattens nested suite → spec structure.
   * @private
   */
  _flattenSpecs(suite: any, parentFile?: string) {
    const file = suite.file || parentFile;
    const specs = (suite.specs || []).map((s: any) => ({ ...s, file: s.file || file }));
    for (const child of suite.suites || []) {
      specs.push(...this._flattenSpecs(child, file));
    }
    return specs;
  }

  /**
   * Normalises Playwright status accounting for retries.
   * @private
   */
  _normalizeStatus(status: any, results: any) {
    if (!results || results.length === 0) return status || TEST_RESULT.SKIPPED;
    const statuses = results.map((r: any) => r.status);
    const lastStatus = statuses[statuses.length - 1];

    if (lastStatus === 'passed' && statuses.some((s: any) => s === 'failed')) {
      return TEST_RESULT.FLAKY;
    }
    return lastStatus || status;
  }

  /**
   * Extracts TC key from test title or annotations.
   * @private
   */
  _extractTCKey(title: any, annotations: any) {
    const annot = (annotations || []).find((a: any) => a.type === 'TC Key');
    if (annot) return annot.description;

    if (!title || typeof title !== 'string') return null;
    const match = title.match(/TC-(?:[A-Z0-9]+-)*\d{3,}/);
    return match ? match[0] : null;
  }

  /**
   * Extracts first error from failed test results.
   * @private
   */
  _extractError(results: any) {
    for (const result of results || []) {
      if (!FAILING_STATUSES.includes(result.status)) continue;
      // `error` is the first entry of `errors`; a timed-out test may only populate the array.
      const error = result.error || (result.errors || [])[0];
      if (!error) continue;
      return {
        message: withoutSecrets(stripAnsi(error.message)) || 'Unknown error',
        stack: withoutSecrets(stripAnsi(error.stack)) || '',
        // The location lives on the result, not on the error object — reading error.location
        // always yielded null, which broke line-level deep-linking from a failure.
        location: result.errorLocation || error.location || null,
      };
    }
    return null;
  }

  /**
   * Extracts attachment paths from test results.
   * @private
   */
  _extractAttachments(results: any) {
    const attachments: Record<string, string[]> = {
      screenshots: [], videos: [], traces: [], networkLogs: [], consoleLogs: [], other: [],
    };
    for (const result of results || []) {
      for (const attach of result.attachments || []) {
        if (!attach.path) continue;
        const name = attach.name || '';
        const type = attach.contentType || '';
        // Playwright's built-in attachment names are screenshot / video / trace. The previous
        // network-log and console-log names are BasePage-written kinds, kept for those specs
        // that call the helpers explicitly.
        if (type === 'image/png' || name === 'screenshot') attachments.screenshots.push(attach.path);
        else if (type.startsWith('video/') || name === 'video') attachments.videos.push(attach.path);
        else if (name === 'trace' || attach.path.endsWith('trace.zip')) attachments.traces.push(attach.path);
        else if (name === 'network-log') attachments.networkLogs.push(attach.path);
        else if (name === 'console-log') attachments.consoleLogs.push(attach.path);
        else attachments.other.push(attach.path);
      }
    }
    return attachments;
  }

  // ── Attachment Indexing ───────────────────────────────────────────────────

  /**
   * Collects all attachment files from the report directory.
   * @private
   */
  _collectAttachments() {
    const index: Record<string, string[]> = {
      screenshots: [], videos: [], traces: [], networkLogs: [], consoleLogs: [],
    };
    if (!fs.existsSync(ATTACH_DIR)) return index;

    // Playwright writes artifacts into a per-test folder under outputDir
    // (reports/attachments/<sanitized-test-name>/), so a flat scan of the legacy
    // screenshots/ network-logs/ console-logs/ folders finds nothing. Walk the whole tree.
    const walk = (dir: any) => {
      let entries: fs.Dirent[] = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        const lower = entry.name.toLowerCase();
        if (lower.endsWith('.png')) index.screenshots.push(full);
        else if (lower.endsWith('.webm') || lower.endsWith('.mp4')) index.videos.push(full);
        else if (lower.endsWith('.zip')) index.traces.push(full);
        else if (dir.includes('network-logs') || lower.endsWith('.har')) index.networkLogs.push(full);
        else if (dir.includes('console-logs') || lower.endsWith('.log')) index.consoleLogs.push(full);
      }
    };
    walk(ATTACH_DIR);
    return index;
  }

  // ── Flaky Test Detection ──────────────────────────────────────────────────

  /**
   * Identifies flaky tests and updates memory.
   * @private
   */
  _identifyFlakyTests(executionResults: any) {
    return (executionResults.tests || [])
      .filter((t: any) => t.status === TEST_RESULT.FLAKY || t.retries > 0)
      .map((t: any) => ({
        tcKey: t.tcKey,
        title: t.title,
        retries: t.retries,
        status: t.status,
      }));
  }

  // ── Memory Update ─────────────────────────────────────────────────────────

  /**
   * Updates memory with failure patterns and flaky test tracking.
   * @private
   */
  async _updateMemory(executionResults: any) {
    const { failedTests, flakyTests } = executionResults;

    // Record failure patterns from error messages
    for (const test of failedTests || []) {
      if (test.error?.message) {
        await memoryEngine.addImprovementRule({
          id: `RULE-07-FAIL-${test.tcKey || Date.now()}`,
          description: `Test failure pattern: ${test.error.message.slice(0, 100)}`,
          appliesTo: STAGE_ID,
          action: 'ANALYSE_FAILURE',
          tcKey: test.tcKey,
          errorMessage: test.error.message,
          addedAt: new Date().toISOString(),
        });
      }
    }

    // Record flaky tests
    for (const test of flakyTests || []) {
      this._logger.warn('Flaky test detected', { tcKey: test.tcKey, retries: test.retries });
    }

    // Record cycle summary
    await memoryEngine.recordCycle({
      runId: executionResults.runId,
      passRate: executionResults.summary.passRate,
      totalTests: executionResults.summary.total,
      bugsFound: executionResults.summary.failed,
      autoHeals: executionResults.summary.healed || 0,
      stages: { '07-test-runner': 'COMPLETED' },
      keyLearnings: flakyTests.map((t: any) => `Flaky: ${t.tcKey}`),
    });
  }

  // ── Environment Builder ───────────────────────────────────────────────────

  /**
   * Builds environment variables for child processes.
   * @private
   */
  _buildEnv(testData: any) {
    return {
      AUT_BASE_URL: FRAMEWORK_CONFIG.playwright.baseURL,
      AUT_ENVIRONMENT: FRAMEWORK_CONFIG.environment,
      PLAYWRIGHT_HEADLESS: String(FRAMEWORK_CONFIG.playwright.headless),
      K6_VUS: String(FRAMEWORK_CONFIG.k6.vus),
      K6_DURATION: FRAMEWORK_CONFIG.k6.duration,
      K6_THRESHOLD_P95: process.env.K6_THRESHOLD_P95 || String(500),
      TEST_AUTH_TOKEN: process.env.TEST_AUTH_TOKEN || '',
      // Turns on AriaProgressReporter in the Playwright child so the UI can render live progress.
      ARIA_PROGRESS_FILE: PROGRESS_FILE_PATH,
      // Lets BasePage breadcrumbs attribute themselves to this stage and project.
      ARIA_PROJECT_ID: stateManager.getProjectId?.() || process.env.ARIA_PROJECT_ID || '',
      ARIA_CURRENT_STAGE: STAGE_ID,
    };
  }

  // ── Utility ───────────────────────────────────────────────────────────────

  /**
   * Reasons this run must not be approved unseen: in auto-approve mode they reject the stage. A heal is model-written
   * code that no review has seen, so a run that passes only with heals is never accepted without a person.
   * @private
   */
  _buildBlockers(results: any): string[] {
    const blockers: string[] = [];
    const pending = pendingHeals(results);
    if (pending.length > 0) blockers.push(`${pending.length} test(s) pass only with a heal no one has reviewed: ${pending.join(', ')}`);
    const k6NotRun = (results.k6Results || []).filter((k: any) => k.passed === null || k.skipped);
    if (k6NotRun.length > 0) blockers.push(`${k6NotRun.length} performance script(s) did not run: ${k6NotRun.map((k: any) => k.scriptName || 'k6').join(', ')}`);
    return blockers;
  }

  /** @private */
  _buildWarnings(results: any) {
    const warnings = [];
    if (results.summary.passRate < 80) {
      warnings.push(`⚠️ Pass rate is ${results.summary.passRate}% — below 80% threshold`);
    }
    if (results.flakyTests.length > 0) {
      warnings.push(`⚠️ ${results.flakyTests.length} flaky test(s) detected`);
    }
    if (results.summary.failed > 0) {
      warnings.push(`❌ ${results.summary.failed} test(s) failed — Bug Reporter will file Jira issues`);
    }
    for (const healed of results.healedTests || []) {
      warnings.push(`🩹 ${healed.tcKey} was healed (${healed.strategyUsed}) and passed on re-run. It still counts as failed: approving this run accepts the change to ${(healed.changedFiles || []).join(', ') || healed.specFile}`);
    }
    for (const outcome of (results.healing?.outcomes || []).filter((o: any) => o.status !== HEAL_STATUS.VERIFIED)) {
      warnings.push(`🩹 ${outcome.tcKey || outcome.title} not healed (${outcome.status}): ${outcome.reason || 'no reason recorded'}`);
    }
    const k6NotRun = results.k6Results.filter((k: any) => k.passed === null || k.skipped);
    if (k6NotRun.length > 0) {
      warnings.push(`⚡ ${k6NotRun.length} K6 performance script(s) did not run (is k6 installed?) — their test cases have no result`);
    }
    const k6Failed = results.k6Results.filter((k: any) => k.passed === false);
    if (k6Failed.length > 0) {
      warnings.push(`⚡ ${k6Failed.length} K6 performance threshold(s) breached`);
    }
    return warnings;
  }

  /** @private */
  _buildApprovalSummary(results: any) {
    const s = results.summary;
    return {
      'Total Tests': s.total,
      Passed: `${s.passed} (${s.passRate}%)`,
      Failed: s.failed,
      ...(results.healing ? { Healed: s.healed || 0, 'Failed (before healing)': s.failedBeforeHealing ?? s.failed } : {}),
      Skipped: s.skipped,
      'Flaky Tests': results.flakyTests.length,
      'K6 Scripts Run': results.k6Results.length,
      'K6 Passed': results.k6Results.filter((k: any) => k.passed).length,
      Environment: s.environment,
      Browser: s.browser,
      'Workers Used': s.workers,
      'Total Duration': `${Math.round(s.duration / 1000)}s`,
    };
  }

  /** @private */
  _buildAgentResult(output: any, warnings: any, durationMs: any) {
    return {
      agentId: STAGE_ID,
      stageNumber: '07',
      stageName: STAGE_NAME,
      status: STAGE_STATUS.COMPLETED,
      output,
      clarifications: [],
      warnings,
      memoryUpdate: {
        passRate: output.summary.passRate,
        failedCount: output.summary.failed,
      },
      timestamp: new Date().toISOString(),
      durationMs,
      approvalStatus: 'PENDING',
      approvalComment: '',
    };
  }

  /** @private */
  _ensureDirs() {
    [REPORTS_DIR, HTML_REPORT_DIR, path.join(REPORTS_DIR, 'json'),
      path.join(ATTACH_DIR, 'screenshots'),
      path.join(ATTACH_DIR, 'network-logs'),
      path.join(ATTACH_DIR, 'console-logs'),
    ].forEach((d) => { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); });
  }

  /** @private */
  _saveResultsToDisk(results: any) {
    const outPath = path.join(REPORTS_DIR, 'json', `execution-results-${Date.now()}.json`);
    fs.writeFileSync(outPath, JSON.stringify(results, null, 2), 'utf-8');
    this._logger.info('Execution results saved', { path: outPath });
  }
}

export { TestRunnerAgent, RUN_MODE, PROGRESS_FILE_PATH };

/**
 * Parses `--key=value` / `--key value` / `--flag` CLI arguments.
 * @param {string[]} argv
 * @returns {Record<string, any>}
 */
function parseCliArgs(argv: string[]): Record<string, any> {
  const opts: Record<string, any> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--' || !arg.startsWith('--')) continue;
    const [key, val] = arg.slice(2).split('=');
    if (val !== undefined) {
      opts[key] = val;
    } else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
      opts[key] = argv[i + 1];
      i += 1;
    } else {
      opts[key] = true;
    }
  }
  return opts;
}

/**
 * Resolves the project id from `--project`, else the newest real run in the state DB.
 * @param {Record<string, any>} opts
 * @returns {string}
 */
function resolveProjectId(opts: Record<string, any>): string {
  if (opts.project) return opts.project;
  try {
    const { stateDb } = require('../../core/state-manager/Database');
    stateDb.initialize();
    const latestRun = stateDb.prepare(LATEST_PROJECT_SQL).get();
    if (latestRun?.project_id) return latestRun.project_id;
  } catch {
    // fall back to configuration
  }
  return FRAMEWORK_CONFIG.projectId;
}

/**
 * Resolves the run mode from `--mode`, defaulting to FULL for anything unrecognised.
 * @param {Record<string, any>} opts
 * @returns {string}
 */
function resolveMode(opts: Record<string, any>): string {
  const requested = String(opts.mode || '').toUpperCase();
  return (RUN_MODE as Record<string, string>)[requested] || RUN_MODE.FULL;
}

if (require.main === module) {
  (async () => {
    const cliOpts = parseCliArgs(process.argv.slice(2));
    const projectId = resolveProjectId(cliOpts);
    const mode = resolveMode(cliOpts);

    await stateManager.initialize(projectId);
    // This process works on one run from here on, whatever other processes open meanwhile
    await stateManager.pinRun();
    // The stage before this one must have been approved: its output is otherwise not this stage's to use
    const unapproved = unapprovedInputReason(PIPELINE_STAGES, STAGE_ID, (await stateManager.getFullState()).stages);
    if (unapproved) {
      console.error(`❌ ${unapproved}`);
      process.exit(1);
    }
    await memoryEngine.initialize(projectId);

    const agent = new TestRunnerAgent();
    let reviewedScripts = await stateManager.getPipelineArtifact('reviewedScripts');
    let testData = await stateManager.getPipelineArtifact('testData');

    // Disk fallback for reviewedScripts if not present in state
    if (!reviewedScripts) {
      try {
        const reportsDir = path.resolve(__dirname, '../../reports/json');
        if (fs.existsSync(reportsDir)) {
          const reviewFiles = fs.readdirSync(reportsDir)
            .filter((f) => f.startsWith('code-review-') && f.endsWith('.json'))
            .sort().reverse();
          if (reviewFiles.length > 0) {
            reviewedScripts = JSON.parse(fs.readFileSync(path.join(reportsDir, reviewFiles[0]), 'utf-8'));
          }
        }
      } catch {}
    }

    // Disk fallback for testData if not present in state
    if (!testData) {
      try {
        const fixturePath = projectPaths(stateManager.getProjectId()).fixtureFile;
        if (fs.existsSync(fixturePath)) {
          testData = JSON.parse(fs.readFileSync(fixturePath, 'utf-8'));
        }
      } catch {}
    }

    if (!reviewedScripts) {
      console.error('❌ No reviewed scripts found. Run Agent 06 first.');
      process.exit(1);
    }

    const targetTCKeys = typeof cliOpts.tcKeys === 'string'
      ? cliOpts.tcKeys.split(',').map((k: string) => k.trim()).filter(Boolean)
      : undefined;

    const result = await agent.run({
      reviewedScripts, testData, mode, targetTCKeys,
    });
    console.log(`\n✅ Agent 07 complete (${mode}) — Pass: ${result.output.summary.passed}, Fail: ${result.output.summary.failed}`);
    // Zero only for an approved run in which every expected test ran and passed
    process.exit(result.approvalStatus === 'APPROVED' && result.output.runStatus === RUN_STATUS.PASSED ? 0 : 1);
  })();
}
