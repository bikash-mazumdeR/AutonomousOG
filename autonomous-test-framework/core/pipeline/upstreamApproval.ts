'use strict';

/**
 * @fileoverview A stage works on approved input, whichever way it is started. The orchestrator, the agent command
 * lines and the UI all start stages; before this rule each of them only checked that the input existed, so output a
 * reviewer had rejected, or had not looked at yet, was picked up by the next stage as if it had been approved.
 * Pure functions; no I/O.
 */

const APPROVED = 'APPROVED';

/** Set to "true" to start a stage on input that was not approved (a deliberate, logged exception). */
export const ALLOW_UNAPPROVED_ENV = 'ARIA_ALLOW_UNAPPROVED_INPUT';

export interface StageOrder {
  id: string;
  name: string;
}

/**
 * The stage whose output a stage works on: the one before it in the pipeline.
 * @param {StageOrder[]} stages - The pipeline, in order
 * @param {string} stageId
 * @returns {StageOrder | null} null for the first stage, and for a stage that is not in the pipeline
 */
export function upstreamStage(stages: StageOrder[], stageId: string): StageOrder | null {
  const index = stages.findIndex((stage) => stage.id === stageId);
  return index > 0 ? stages[index - 1] : null;
}

/**
 * Why a stage must not start, or null when it may.
 * @param {StageOrder[]} stages - The pipeline, in order
 * @param {string} stageId - The stage about to start
 * @param {Record<string, { approval?: string, status?: string } | undefined>} stageStates - Stage states of the run
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | null}
 */
export function unapprovedInputReason(
  stages: StageOrder[],
  stageId: string,
  stageStates: Record<string, { approval?: string; status?: string } | undefined>,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (String(env[ALLOW_UNAPPROVED_ENV] || '').toLowerCase() === 'true') return null;
  const upstream = upstreamStage(stages, stageId);
  if (!upstream) return null;
  const approval = stageStates[upstream.id]?.approval;
  if (approval === APPROVED) return null;
  return `"${upstream.name}" has not been approved (its approval is ${approval || 'not recorded'}), so its output is not used. `
    + `Approve that stage first, or set ${ALLOW_UNAPPROVED_ENV}=true to run on unapproved input on purpose.`;
}
