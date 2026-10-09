'use strict';

/**
 * @fileoverview Agent 03 review routes shared by the Agent 03 and main UI servers: human test case overrides
 * (PUT/POST /api/agent03/testcase) and clarification decisions (POST /api/agent03/clarify).
 */

import { Express, Request, Response } from 'express';
import { refreshTestData } from '../agents/04-test-data-generator/agent';
import { stateManager } from '../core/state-manager/StateManager';
import { ClarificationStore } from '../core/clarifications/ClarificationStore';
import { loadAutProfile } from '../core/aut/AutProfile';
import { profileSecrets } from '../core/aut/knownSecrets';
import { redactReviewSecrets } from '../agents/03-test-case-reviewer/readiness/secrets';
import { Logger } from '../core/logger/Logger';
import { syncFeatureFiles } from '../agents/02-test-case-generator/utils';
import { attachSurveySuggestions } from '../agents/02-test-case-generator/analysis/surveyAnswers';
import { loadSurvey, surveyFileFor } from '../core/aut/applicationSurvey';
import { ReviewReadinessContext } from '../agents/03-test-case-reviewer/readiness/holdReview';
import { refreshReviewReadiness } from '../agents/03-test-case-reviewer/readiness/reviewReadiness';
import {
  DECISION_OUTCOME, DecisionOutcome, applyClarificationDecision, applyReviewOverride,
} from '../agents/03-test-case-reviewer/readiness/reviewOverrides';
import {
  AGENT05_STAGE_ID, Agent05Rerun, autoRerunBlocker, pendingAgent05Keys, rerunRecord,
} from '../core/pipeline/answerRerun';
import { scheduleScopedAgent05Run } from './agentServerKit';

const REVIEW_ARTIFACT = 'reviewedTestCases';
const SURVEY_ARTIFACT = 'applicationSurvey';
const REQUIREMENTS_ARTIFACT = 'analyzedRequirements';
const SCRIPTS_ARTIFACT = 'playwrightScripts';
const RERUN_ARTIFACT = 'agent05Rerun';

const HTTP_STATUS_FOR: Readonly<Record<DecisionOutcome, number>> = Object.freeze({
  [DECISION_OUTCOME.UPDATED]: 200,
  [DECISION_OUTCOME.HELD]: 409,
  [DECISION_OUTCOME.NOT_FOUND]: 404,
  [DECISION_OUTCOME.INVALID]: 400,
});

/**
 * Puts on each open question of the review the answer the application survey suggests for it, when it has one. The
 * survey is the one this run took, or else the one last saved for the requirement. Never fails the caller: a review
 * without suggestions is the review as it always was.
 * @param {any} reviewedTestCases - reviewedTestCases artifact as it is about to be sent (changed in place)
 * @param {any} requirements - analyzedRequirements artifact
 * @returns {Promise<void>}
 */
export async function suggestAnswersFromSurvey(reviewedTestCases: any, requirements: any): Promise<void> {
  if (!reviewedTestCases) return;
  try {
    const survey = await stateManager.getPipelineArtifact(SURVEY_ARTIFACT)
      || (requirements ? loadSurvey(surveyFileFor(stateManager.getProjectId(), requirements)) : null);
    attachSurveySuggestions(reviewedTestCases, survey);
  } catch (_) { /* suggestions are a convenience; the review is shown without them */ }
}

interface ReviewSession {
  store: ClarificationStore;
  ctx: ReviewReadinessContext;
  reviewedOutput: any;
  /** The application's origin, for answers that paste absolute addresses; null without a usable profile. */
  baseURL: string | null;
}

async function openReviewSession(): Promise<ReviewSession> {
  if (!(stateManager as any)._initialized) {
    try { await stateManager.initialize(); } catch (_) { /* state may already be open in another process */ }
  }
  const { runId } = await stateManager.getFullState();
  const projectId = stateManager.getProjectId();
  let thresholdEnv: string | undefined;
  let baseURL: string | null = null;
  try {
    const profile = loadAutProfile(projectId);
    thresholdEnv = profile.performance?.thresholdEnv;
    baseURL = profile.baseURL;
  } catch (_) {
    thresholdEnv = undefined;
  }
  return {
    store: new ClarificationStore(projectId, runId),
    ctx: { thresholdEnv },
    reviewedOutput: await stateManager.getPipelineArtifact(REVIEW_ARTIFACT),
    baseURL,
  };
}

/**
 * Records which test cases Agent 05 must generate again now that the review changed, and — when the review is
 * approved, no Agent 05 run is in flight and automatic re-runs are on — starts that scoped run after a short wait.
 * Never fails the caller: the review was already saved.
 * @param {ClarificationStore} store
 * @param {any} reviewedOutput - The review as just saved
 * @param {Logger} logger
 * @returns {Promise<Agent05Rerun | null>} The pending selection
 */
export async function scheduleRerunAfterReview(store: ClarificationStore, reviewedOutput: any, logger: Logger): Promise<Agent05Rerun | null> {
  try {
    const state = await stateManager.getFullState();
    const scripts = await stateManager.getPipelineArtifact(SCRIPTS_ARTIFACT);
    const keys = pendingAgent05Keys(store, reviewedOutput, scripts, { generatedAt: state.stages[AGENT05_STAGE_ID]?.completedAt });
    const record = rerunRecord(keys);
    await stateManager.setPipelineArtifact(RERUN_ARTIFACT, record);
    if (!record) return null;
    const blocker = autoRerunBlocker(state.stages as any);
    if (blocker) logger.info('Agent 05 re-run pending; not started automatically', { keys, reason: blocker });
    else scheduleScopedAgent05Run(keys, logger);
    return record;
  } catch (err: any) {
    logger.warn('Could not schedule the Agent 05 re-run after the review changed', { error: err.message });
    return null;
  }
}

/** Secret values the project's AUT profile names; none when the project has no profile. */
function knownSecrets() {
  try {
    return profileSecrets(loadAutProfile(stateManager.getProjectId()), process.env);
  } catch (_) {
    return [];
  }
}

async function saveReview(reviewedOutput: any, logger: Logger): Promise<void> {
  // A reviewer's edit or an answer written into a step may carry a secret; the feature files below are committed.
  const redacted = redactReviewSecrets(reviewedOutput.reviewedZephyrExport.testCases, knownSecrets());
  if (redacted.length > 0) {
    logger.warn('Replaced secret values with placeholders before saving the review', {
      testCases: redacted.map((entry) => `${entry.tcKey}: ${entry.placeholders.join(', ')}`),
    });
  }
  await stateManager.setPipelineArtifact(REVIEW_ARTIFACT, reviewedOutput);
  // An edited test case can need other data: resolve again, so the script generator never reads data of the old wording
  await refreshTestData(reviewedOutput);
  try {
    const requirements = await stateManager.getPipelineArtifact(REQUIREMENTS_ARTIFACT);
    syncFeatureFiles(stateManager.getProjectId(), requirements, reviewedOutput.reviewedZephyrExport.testCases, logger);
  } catch (err: any) {
    logger.warn('Feature file sync failed after review update', { error: err.message });
  }
}

function reviewCounts(reviewedOutput: any): Record<string, unknown> {
  const { approvedCount, rejectedCount, heldCount, manualCount, openClarifications } = reviewedOutput;
  return { approvedCount, rejectedCount, heldCount, manualCount, openClarifications };
}

function hasReview(reviewedOutput: any): boolean {
  return Array.isArray(reviewedOutput?.reviewedZephyrExport?.testCases);
}

function updateTestCaseHandler(logger: Logger) {
  return async (req: Request, res: Response) => {
    const body = req.body || {};
    if (!body.key) return res.status(400).json({ error: 'Test case key is required.' });
    try {
      const { store, ctx, reviewedOutput } = await openReviewSession();
      if (!hasReview(reviewedOutput)) return res.status(404).json({ error: 'No reviewed test cases artifact found in state.' });
      const result = applyReviewOverride(reviewedOutput, body, store, ctx);
      if (result.outcome !== DECISION_OUTCOME.UPDATED) {
        return res.status(HTTP_STATUS_FOR[result.outcome]).json({
          error: result.message, testCase: result.testCase, openClarifications: result.openClarifications,
        });
      }
      await saveReview(result.reviewedOutput, logger);
      const agent05Rerun = await scheduleRerunAfterReview(store, result.reviewedOutput, logger);
      logger.info(`Reviewed test case ${body.key} updated via Agent 03 UI override`, { reviewStatus: result.testCase.reviewStatus });
      return res.json({ ok: true, testCase: result.testCase, agent05Rerun, ...reviewCounts(result.reviewedOutput) });
    } catch (err: any) {
      logger.error('Error overriding reviewed test case', { error: err.message });
      return res.status(500).json({ error: err.message });
    }
  };
}

function clarifyHandler(logger: Logger) {
  return async (req: Request, res: Response) => {
    const body = req.body || {};
    try {
      const {
        store, ctx, reviewedOutput, baseURL,
      } = await openReviewSession();
      const result = await applyClarificationDecision(store, body, { reviewedOutput, baseURL });
      if (result.outcome !== DECISION_OUTCOME.UPDATED) return res.status(HTTP_STATUS_FOR[result.outcome]).json({ error: result.message });
      if (!hasReview(reviewedOutput)) return res.json({ ok: true, clarification: result.clarification, recorded: result.recorded, intake: result.intake });
      refreshReviewReadiness(reviewedOutput, store, ctx);
      await saveReview(reviewedOutput, logger);
      const agent05Rerun = await scheduleRerunAfterReview(store, reviewedOutput, logger);
      const testCase = reviewedOutput.reviewedZephyrExport.testCases.find((tc: any) => tc.key === result.clarification?.tcKey);
      logger.info(`Clarification ${body.id} decided via Agent 03 UI`, { action: body.action, tcKey: testCase?.key, reviewStatus: testCase?.reviewStatus, recorded: result.recorded });
      return res.json({
        ok: true, clarification: result.clarification, recorded: result.recorded, intake: result.intake, testCase, agent05Rerun, ...reviewCounts(reviewedOutput),
      });
    } catch (err: any) {
      logger.error('Error recording clarification decision', { error: err.message });
      return res.status(500).json({ error: err.message });
    }
  };
}

/**
 * Mounts the Agent 03 review routes.
 * @param {Express} app
 * @param {Logger} logger
 */
export function registerAgent03ReviewRoutes(app: Express, logger: Logger): void {
  const update = updateTestCaseHandler(logger);
  app.put('/api/agent03/testcase', update);
  app.post('/api/agent03/testcase', update);
  app.post('/api/agent03/clarify', clarifyHandler(logger));
}
