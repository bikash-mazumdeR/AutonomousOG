'use strict';

/**
 * @fileoverview What the pipeline does after a stage, and what a finished pipeline amounts to. Two rules live here so
 * that no caller can soften them: the next stage starts only on an approval, and a pipeline succeeded only when its
 * tests ran and every one of them passed. Pure functions; no I/O.
 */

const APPROVED = 'APPROVED';
const REJECTED = 'REJECTED';
const RUN_PASSED = 'PASSED';

/** @enum {string} What the orchestrator does once a stage has returned. */
export const STAGE_ACTION = Object.freeze({
  /** Start the next stage. */
  CONTINUE: 'CONTINUE',
  /** Stop here; the pipeline did not succeed. */
  HALT: 'HALT',
} as const);

export type StageAction = typeof STAGE_ACTION[keyof typeof STAGE_ACTION];

export interface StageDecision {
  action: StageAction;
  /** Why the pipeline stops; absent when it continues. */
  reason?: string;
}

/** @enum {string} How a pipeline ended. Only SUCCEEDED exits with code 0. */
export const PIPELINE_OUTCOME = Object.freeze({
  /** Every stage was approved, the tests ran, and all of them passed. */
  SUCCEEDED: 'SUCCEEDED',
  /** The stages completed and the test run did not pass, or did not happen. */
  TESTS_NOT_PASSED: 'TESTS_NOT_PASSED',
  /** A stage was rejected, was not approved, or a critical stage did not run. */
  HALTED: 'HALTED',
} as const);

export type PipelineOutcome = typeof PIPELINE_OUTCOME[keyof typeof PIPELINE_OUTCOME];

export interface PipelineVerdict {
  outcome: PipelineOutcome;
  reason: string;
  exitCode: 0 | 1;
}

/**
 * Decides whether the pipeline goes on after a stage.
 * @param {{ id: string, name: string, critical?: boolean }} stage - Stage definition
 * @param {{ approvalStatus?: string, approvalComment?: string } | null} result - What the stage returned; null when it
 *   was skipped (an input was missing) or failed without stopping the process
 * @returns {StageDecision}
 */
export function decideAfterStage(
  stage: { id: string; name: string; critical?: boolean },
  result: { approvalStatus?: string; approvalComment?: string } | null,
): StageDecision {
  if (!result) {
    return stage.critical
      ? { action: STAGE_ACTION.HALT, reason: `Critical stage "${stage.name}" did not run or did not complete, so nothing after it can be trusted.` }
      : { action: STAGE_ACTION.CONTINUE };
  }
  if (result.approvalStatus === APPROVED) return { action: STAGE_ACTION.CONTINUE };
  if (result.approvalStatus === REJECTED) {
    return { action: STAGE_ACTION.HALT, reason: result.approvalComment || `Stage "${stage.name}" was rejected.` };
  }
  return {
    action: STAGE_ACTION.HALT,
    reason: `Stage "${stage.name}" ended without an approval (status ${result.approvalStatus || 'none'}); the next stage starts only on APPROVED.`,
  };
}

/**
 * What a pipeline amounts to once its stages are over.
 * @param {string | null} haltReason - Why a stage stopped the pipeline, or null when every stage went through
 * @param {{ runStatus?: string, runStatusReasons?: string[] } | null | undefined} executionResults - The test run's results
 * @returns {PipelineVerdict}
 */
export function pipelineVerdict(
  haltReason: string | null,
  executionResults: { runStatus?: string; runStatusReasons?: string[] } | null | undefined,
): PipelineVerdict {
  if (haltReason) return { outcome: PIPELINE_OUTCOME.HALTED, reason: haltReason, exitCode: 1 };
  if (!executionResults) {
    return { outcome: PIPELINE_OUTCOME.TESTS_NOT_PASSED, reason: 'The pipeline finished without a test run.', exitCode: 1 };
  }
  if (executionResults.runStatus !== RUN_PASSED) {
    const why = (executionResults.runStatusReasons || []).join(' ') || 'The test run carries no verdict.';
    return { outcome: PIPELINE_OUTCOME.TESTS_NOT_PASSED, reason: `Test run ${executionResults.runStatus || 'UNKNOWN'}: ${why}`, exitCode: 1 };
  }
  return { outcome: PIPELINE_OUTCOME.SUCCEEDED, reason: 'Every stage was approved and every test passed.', exitCode: 0 };
}
