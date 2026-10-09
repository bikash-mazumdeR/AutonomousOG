'use strict';

/**
 * @fileoverview Which test cases Agent 05 must generate again once the questions it raised are answered. An answer
 * applied at review changes the test case; the generated code is for the old wording, so the test case is named in a
 * scoped run (`--only`) instead of the human having to notice. The selection is persisted as the `agent05Rerun`
 * pipeline artifact; the UI and the orchestrator read it. Pure selection here; spawning lives with the UI servers.
 */

import { CLARIFICATION_STATUS, Clarification, ClarificationStore } from '../clarifications/ClarificationStore';
import { isAutomationApproved } from '../types';

/** The stage whose questions trigger a scoped re-run. */
export const AGENT05_STAGE_ID = '05-playwright-script-generator';

/** The stage whose approval a scoped re-run needs. */
export const AGENT03_STAGE_ID = '03-test-case-reviewer';

/** Set to "false" to stop the UI from starting Agent 05 by itself after answers. */
export const AUTO_RERUN_ENV = 'ARIA_AUTO_RERUN_05';

/** The persisted selection. */
export interface Agent05Rerun {
  keys: string[];
  requestedAt: string;
}

/** What the selection knows about the last generation. */
export interface RerunOptions {
  /** When Agent 05 last completed (stage state `completedAt`); answers after it make a generated test stale. */
  generatedAt?: string;
}

const GENERATED = 'GENERATED';
const RESOLVED_STATUSES: ReadonlySet<string> = new Set([CLARIFICATION_STATUS.ANSWERED, CLARIFICATION_STATUS.APPLIED, CLARIFICATION_STATUS.RESOLVED_BY_CHANGE]);
const CLOSED_BY_HUMAN: ReadonlySet<string> = new Set([CLARIFICATION_STATUS.DISMISSED, CLARIFICATION_STATUS.MANUAL]);

function isAfter(when: string | undefined, reference: string | undefined): boolean {
  if (!when) return false;
  if (!reference) return true;
  return Date.parse(when) > Date.parse(reference);
}

/** Whether the generated test of a key is still the one for the current test case. */
function generatedAndCurrent(result: any, changedAt: string | undefined, generatedAt: string | undefined): boolean {
  return result?.status === GENERATED && !isAfter(changedAt, generatedAt);
}

function resolvedKey(c: Clarification, resultsByKey: Map<string, any>, generatedAt: string | undefined): string | null {
  if (!c.tcKey || !RESOLVED_STATUSES.has(c.status)) return null;
  return generatedAndCurrent(resultsByKey.get(c.tcKey), c.answeredAt, generatedAt) ? null : c.tcKey;
}

/** A test case a human edited after generation, which Agent 05 had asked about. */
function editedKey(tc: any, asked: Set<string>, resultsByKey: Map<string, any>, generatedAt: string | undefined): string | null {
  const editedAt = tc?.humanEdit?.editedAt as string | undefined;
  if (!asked.has(tc.key) || !editedAt) return null;
  return generatedAndCurrent(resultsByKey.get(tc.key), editedAt, generatedAt) ? null : tc.key;
}

/**
 * The approved test cases Agent 05 must regenerate: those whose Agent 05 questions were answered (or resolved by a
 * change) or that were edited after the question, minus those whose generated test is newer than the change.
 * @param {ClarificationStore} store
 * @param {any} reviewedOutput - reviewedTestCases artifact
 * @param {any} scriptsArtifact - playwrightScripts artifact (null before the first generation)
 * @param {RerunOptions} [options]
 * @returns {string[]} Sorted, unique keys
 */
export function pendingAgent05Keys(store: ClarificationStore, reviewedOutput: any, scriptsArtifact: any, options: RerunOptions = {}): string[] {
  const testCases: any[] = reviewedOutput?.reviewedZephyrExport?.testCases || [];
  const approved = new Map(testCases.filter((tc) => isAutomationApproved(tc)).map((tc) => [String(tc.key), tc]));
  const resultsByKey = new Map<string, any>((scriptsArtifact?.testCases || []).map((result: any) => [String(result.tcKey), result]));
  const questions = store.list({ sourceStage: AGENT05_STAGE_ID }).filter((c) => c.tcKey && approved.has(c.tcKey));
  const asked = new Set(questions.filter((c) => !CLOSED_BY_HUMAN.has(c.status)).map((c) => c.tcKey as string));
  const keys = new Set<string>();
  questions.forEach((c) => {
    const key = resolvedKey(c, resultsByKey, options.generatedAt);
    if (key) keys.add(key);
  });
  approved.forEach((tc) => {
    const key = editedKey(tc, asked, resultsByKey, options.generatedAt);
    if (key) keys.add(key);
  });
  return [...keys].sort();
}

/**
 * The persisted selection for a set of keys, or null when nothing is pending.
 * @param {string[]} keys
 * @param {Date} [now]
 * @returns {Agent05Rerun | null}
 */
export function rerunRecord(keys: string[], now: Date = new Date()): Agent05Rerun | null {
  return keys.length > 0 ? { keys: [...new Set(keys)].sort(), requestedAt: now.toISOString() } : null;
}

/**
 * Whether the UI may start Agent 05 by itself once answers make a re-run pending.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
export function autoRerunEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env[AUTO_RERUN_ENV] ?? '').trim().toLowerCase() !== 'false';
}

/**
 * Why an automatic scoped run must not start now, or null when it may: Agent 03's gate must be approved and no
 * Agent 05 run may be in flight.
 * @param {Record<string, { approval?: string, status?: string } | undefined>} stageStates
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | null}
 */
export function autoRerunBlocker(stageStates: Record<string, { approval?: string; status?: string } | undefined>, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!autoRerunEnabled(env)) return `${AUTO_RERUN_ENV} is "false"`;
  if (stageStates[AGENT03_STAGE_ID]?.approval !== 'APPROVED') return 'the test case review has not been approved';
  if (stageStates[AGENT05_STAGE_ID]?.status === 'RUNNING') return 'Agent 05 is already running';
  return null;
}

/**
 * The resume command the halt banner shows when a scoped run is pending.
 * @param {Agent05Rerun | null | undefined} rerun
 * @param {string} projectFlag - e.g. " --project=my-project"
 * @returns {string | null}
 */
export function scopedResumeCommand(rerun: Agent05Rerun | null | undefined, projectFlag: string): string | null {
  if (!rerun || rerun.keys.length === 0) return null;
  return `npm run pipeline:start --${projectFlag} --startFrom=${AGENT05_STAGE_ID} --only=${rerun.keys.join(',')}`;
}
