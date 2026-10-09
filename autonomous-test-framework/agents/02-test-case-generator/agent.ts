'use strict';

/**
 * @fileoverview Agent 02 — Test Case Generator.
 * Generates requirement-grounded Gherkin scenarios per user story with the LLM, enforces grammar,
 * grounding and coverage with a deterministic validator + self-correction loop, and persists the
 * resulting test cases for Agent 03.
 *
 * @module TestCaseGeneratorAgent
 * @version 3.0.0
 */

import * as path from 'path';
import { unapprovedInputReason } from '../../core/pipeline/upstreamApproval';
import { assertPreflight } from '../../core/pipeline/preflight';
import * as fs from 'fs';
import pLimit from 'p-limit';

import { stateManager, STAGE_STATUS, APPROVAL_STATUS } from '../../core/state-manager/StateManager';
import { memoryEngine } from '../../core/project-memory/MemoryEngine';
import { approvalGate } from '../../core/approval-gate/ApprovalGate';
import { generationBlockers } from './generation/gateBlockers';
import { testCaseKeyScope } from '../../core/aut/requirementScope';
import { Logger } from '../../core/logger/Logger';
import { FRAMEWORK_CONFIG, PIPELINE_STAGES } from '../../config/framework.config';
import { llmClient } from '../../core/llm/LLMClient';
import {
  ApplicationDifference, ApplicationSurvey, SurveySummary, TestCase, TestCasesArtifact, GenerationMeta,
} from '../../core/types';

import {
  STAGE_ID, STAGE_NAME, STAGE_NUMBER, NEXT_STAGE, SKILL_PATH, LEARNINGS_PATH, LLM_SETTINGS, SKIP_OPTIONS, TC_TYPE, NO_SURVEY_OPTION,
  SURVEY_PROMPT,
} from './constants';
import { normalizeAnalysis, NormalizedAnalysis, redactNormalizedAnalysis } from './analysis/normalizeAnalysis';
import {
  generateStoryScenarios, ChatMessage, ChatReply, StoryGenerationOutcome,
} from './generation/storyGenerator';
import {
  buildTestCases, buildCoverageWarnings, computeRequirementCoverage, RequirementCoverage,
} from './builders/testCaseBuilder';
import { syncFeatureFiles } from './utils';
import { buildGenerationMeta, describeInputChanges, formatInputChanges } from './generation/generationMeta';
import { filterByActiveTypes, resolveActiveTypeTags } from './prompts/systemPrompt';
import { buildPromptTrace } from './generation/promptTrace';
import { assertTestCasesGenerated } from './generation/emptyResultGuard';
import { linkOpenAmbiguities } from './analysis/ambiguityLinks';
import { LATEST_PROJECT_SQL } from '../../core/state-manager/projectResolver';
import { ResolvedAutProfile, loadAutProfile } from '../../core/aut/AutProfile';
import { KnownSecret, profileSecrets } from '../../core/aut/knownSecrets';
import { saveSurvey, summarizeSurvey, surveyFileFor } from '../../core/aut/applicationSurvey';
import { attachDifferences, differenceWarnings, findApplicationDifferences } from './analysis/applicationDifferences';

const PROMPT_TRACE_FILE = 'test-case-generation-prompt-trace.json';
const SURVEY_ARTIFACT = 'applicationSurvey';

/** Agent input. */
export interface TestCaseGeneratorInput {
  analyzedRequirements: any;
  opts?: Record<string, unknown>;
  /** The test cases this requirement had before, whose keys a regenerated scenario keeps; read from the run when omitted. */
  previousTestCases?: TestCase[];
}

/** Whether the application survey ran for a generation, and why not when it did not. */
export interface SurveyStatus {
  taken: boolean;
  /** The project's AUT profile enables the survey, so a generation without one is incomplete. */
  expected: boolean;
  reason?: string;
}

/** The project facts generation depends on; resolved from the AUT profile unless given (the eval suite gives them). */
export interface GenerationEnvironment {
  credentialNames: string[];
  secrets: KnownSecret[];
  /** The read-only survey of the running application, when the project enables one and it could be taken. */
  survey?: ApplicationSurvey | null;
  /** The application's origin from the AUT profile; scenarios must write its addresses as paths. */
  autOrigin?: string;
}

/** The survey status a generation records when none was attempted (the eval suite, a project without a profile). */
const SURVEY_NOT_ATTEMPTED: SurveyStatus = Object.freeze({ taken: false, expected: false, reason: 'not attempted' });

/** What one generation produced. */
export interface GenerationSummary {
  testCases: TestCase[];
  warnings: string[];
  clarifications: string[];
  coverage: RequirementCoverage;
  meta: GenerationMeta;
  /** Inputs changed since the previous generation; null when there is nothing to compare. */
  inputChanges: string[] | null;
  /** Names the requirement quotes that the surveyed pages do not show as written; empty without a survey. */
  applicationDifferences: ApplicationDifference[];
  /** Present only when the generation used an application survey. */
  surveySummary?: SurveySummary;
  /** Whether the survey ran, and why not otherwise: shown at the gate, so a silently skipped survey cannot pass unseen. */
  surveyStatus: SurveyStatus;
}

/** What the prompt trace records about a run, filled in as the run progresses. */
interface TraceContext {
  opts?: Record<string, unknown>;
  memoryContext?: any;
  systemPrompt?: string;
  outcomes?: StoryGenerationOutcome[];
  warnings?: string[];
  testCaseCount?: number;
}

/**
 * Resolves --skip-* options into excluded Gherkin type tags.
 * @param {Record<string, unknown>} [opts]
 * @returns {ReadonlySet<string>}
 */
export function resolveExcludedTypeTags(opts: Record<string, unknown> = {}): ReadonlySet<string> {
  return new Set(Object.entries(SKIP_OPTIONS).filter(([flag]) => Boolean(opts[flag])).map(([, tag]) => tag));
}

/** What the gate summary says about the survey: what it found, or why it was not taken. */
function surveySummaryLine(generation: GenerationSummary): Record<string, string> {
  const { surveySummary, applicationDifferences, surveyStatus = SURVEY_NOT_ATTEMPTED } = generation;
  if (!surveySummary) return { 'Application Survey': `not taken — ${surveyStatus.reason || 'no survey'}` };
  return {
    'Application Survey': `${surveySummary.pages.length} page(s) and opened view(s) surveyed, ${applicationDifferences.length} difference(s) `
      + `from the requirement, ${surveySummary.notOpened.length} listed control(s) not opened`,
  };
}

/**
 * Reasons this generation must not be approved unseen, beyond the coverage ones: without a person at the gate, a
 * generation the project meant to ground in a survey of the running application must not pass on the requirement alone.
 */
function surveyBlockers(generation: GenerationSummary): string[] {
  const { surveyStatus = SURVEY_NOT_ATTEMPTED } = generation;
  if (FRAMEWORK_CONFIG.approvalMode !== 'auto' || surveyStatus.taken || !surveyStatus.expected) return [];
  return [`The application survey the AUT profile enables was not taken — ${surveyStatus.reason || 'unknown reason'}.`];
}

function buildApprovalSummary(testCases: TestCase[], generation: GenerationSummary) {
  const { coverage, meta } = generation;
  const count = (type: string) => testCases.filter((tc) => tc.type === type).length;
  return {
    'Total Test Cases': testCases.length,
    'Positive TCs': count(TC_TYPE.POSITIVE),
    'Negative TCs': count(TC_TYPE.NEGATIVE),
    'Edge TCs': count(TC_TYPE.EDGE),
    'API TCs': count(TC_TYPE.API),
    'Performance TCs': count(TC_TYPE.PERFORMANCE),
    'Acceptance Criteria Covered': `${coverage.acceptanceCriteria.covered}/${coverage.acceptanceCriteria.total}`,
    'Business Rules Covered': `${coverage.businessRules.covered}/${coverage.businessRules.total}`,
    'Feature Files': 'written after approval',
    'Skipped Types': meta.excludedTypes.join(', ') || 'none',
    'Models Used': meta.modelsUsed.join(', ') || 'unknown',
    'Changed Since Last Run': formatInputChanges(generation.inputChanges),
    ...surveySummaryLine(generation),
    Format: 'Gherkin BDD Feature Files',
  };
}

/**
 * @class TestCaseGeneratorAgent
 * @description Orchestrates requirement-grounded test case generation.
 */
export class TestCaseGeneratorAgent {
  private _logger: Logger;

  private _skill: string;

  constructor() {
    this._logger = new Logger(STAGE_ID);
    this._skill = this._loadSkill();
  }

  /**
   * Runs the stage end-to-end, including the human approval gate.
   * @param {TestCaseGeneratorInput} input
   * @returns {Promise<any>} AgentResult
   */
  async run(input: TestCaseGeneratorInput): Promise<any> {
    const startMs = Date.now();
    this._logger.stage('START', STAGE_ID);
    if (!input.analyzedRequirements) {
      throw new Error('analyzedRequirements not provided. Ensure Agent 01 completed successfully.');
    }

    llmClient.clearCallTraces();
    const trace: TraceContext = { opts: input.opts };

    try {
      const memoryContext = await memoryEngine.getContextForStage(STAGE_ID, stateManager.getProjectId());
      trace.memoryContext = memoryContext;
      await stateManager.markStageRunning(STAGE_ID);
      const previous = (await stateManager.getLatestArtifactForProject('testCases'))?.zephyrExport;

      const surveyed = await this._surveyApplication(input);
      const generation = await this._generate(input, memoryContext, trace, {
        credentialNames: this._credentialNames(), secrets: this._knownSecrets(), survey: surveyed.survey, autOrigin: this._autOrigin(),
      });
      generation.warnings.push(...surveyed.warnings);
      generation.surveyStatus = surveyed.status;
      assertTestCasesGenerated(generation);
      generation.inputChanges = describeInputChanges(previous?.generationMeta, generation.meta);
      if (generation.inputChanges?.length === 0 && previous.totalTestCases !== generation.testCases.length) {
        generation.warnings.push(`Inputs are identical to the previous generation but the test case count changed `
          + `(${previous.totalTestCases} → ${generation.testCases.length}) — LLM output drift`);
      }
      const output: TestCasesArtifact = {
        zephyrExport: {
          totalTestCases: generation.testCases.length,
          testCases: generation.testCases,
          generationMeta: generation.meta,
          surveyStatus: generation.surveyStatus,
          // What was covered, left uncovered or declared not automatable: the review's coverage check reads it
          requirementCoverage: generation.coverage,
          ...(generation.surveySummary
            ? { applicationDifferences: generation.applicationDifferences, surveySummary: generation.surveySummary } : {}),
        },
      };

      const usage = llmClient.getStageUsage(STAGE_ID);
      await stateManager.setPipelineArtifact('testCases', output);
      await stateManager.markStageCompleted(STAGE_ID, output, usage);
      this._saveToDisk(output);
      await this._savePromptTrace(trace, 'COMPLETED');

      const durationMs = Date.now() - startMs;
      this._logger.stage('COMPLETE', STAGE_ID, {
        totalTCs: generation.testCases.length, durationMs, modelsUsed: generation.meta.modelsUsed, inputChanges: generation.inputChanges,
      });
      return await this._awaitApproval(output, generation, input.analyzedRequirements, usage, durationMs);
    } catch (error: any) {
      this._logger.error('Agent execution failed', { error: error.message });
      await this._savePromptTrace(trace, 'FAILED', error.message);
      await stateManager.markStageFailed(STAGE_ID, error);
      throw error;
    }
  }

  // ── Generation ───────────────────────────────────────────────────────────

  private async _generate(
    input: TestCaseGeneratorInput,
    memoryContext: any,
    trace: TraceContext,
    environment: GenerationEnvironment = { credentialNames: this._credentialNames(), secrets: this._knownSecrets() },
  ): Promise<GenerationSummary> {
    const normalized = normalizeAnalysis(input.analyzedRequirements);
    const { secrets, survey } = environment;
    const redacted = redactNormalizedAnalysis(normalized, secrets);
    if (redacted > 0) normalized.warnings.push(`Secrets: replaced secret values with placeholders in ${redacted} requirement text(s) before generation`);
    const excludedTypeTags = resolveExcludedTypeTags(input.opts);
    this._logger.info('Starting requirement-grounded generation', {
      features: normalized.features.length,
      stories: normalized.features.reduce((sum, f) => sum + f.userStories.length, 0),
      excludedTypes: [...excludedTypeTags],
      memoryRules: memoryContext.improvementRules?.length || 0,
    });

    const activeMarkers = resolveActiveTypeTags(normalized.features, excludedTypeTags);
    // The skill's survey rules are sent only with a survey, so a run without one gets the prompt it always got.
    if (survey) activeMarkers.add(SURVEY_PROMPT.SKILL_MARKER);
    const systemPrompt = filterByActiveTypes(this._skill, activeMarkers);
    trace.systemPrompt = systemPrompt;
    const outcomes = await this._generateStories(normalized, excludedTypeTags, memoryContext, systemPrompt, environment);
    // Keys name this requirement and survive regeneration: the test cases this run already holds are the ones to keep keys for
    const earlier = input.previousTestCases || await this._earlierTestCases();
    const testCases = buildTestCases(outcomes, { scope: testCaseKeyScope(input.analyzedRequirements), previous: earlier });
    const ambiguityWarnings = linkOpenAmbiguities(testCases, normalized.features, normalized.openAmbiguities);
    const surveySummary = survey ? summarizeSurvey(survey) : undefined;
    const applicationDifferences = survey ? findApplicationDifferences(normalized.features, survey) : [];
    attachDifferences(testCases, applicationDifferences);
    const meta = buildGenerationMeta({
      analyzedRequirements: input.analyzedRequirements,
      normalized,
      excludedTypeTags,
      systemPrompt: this._skill,
      memoryContext,
      outcomes,
      modelsUsed: llmClient.getStageModels(STAGE_ID),
      surveyFingerprint: survey?.fingerprint,
    });
    const coverage = computeRequirementCoverage(
      normalized.features, testCases, outcomes.map((outcome) => ({ storyId: outcome.story.id, declarations: outcome.declaredUncovered || [] })),
    );
    const warnings = [
      ...normalized.warnings,
      ...outcomes.flatMap((outcome) => outcome.warnings),
      ...buildCoverageWarnings(normalized.features, testCases, excludedTypeTags),
      ...ambiguityWarnings,
      ...(surveySummary ? differenceWarnings(applicationDifferences, surveySummary) : []),
      ...(coverage.notAutomatable?.length
        ? [`${coverage.notAutomatable.length} criteria are not observable through the application and have no test case: ${coverage.notAutomatable.join(', ')}`] : []),
    ];
    Object.assign(trace, { outcomes, warnings, testCaseCount: testCases.length });
    return {
      testCases,
      meta,
      inputChanges: null,
      warnings,
      clarifications: normalized.clarifications,
      coverage,
      applicationDifferences,
      ...(surveySummary ? { surveySummary } : {}),
      surveyStatus: survey ? { taken: true, expected: true } : SURVEY_NOT_ATTEMPTED,
    };
  }

  private async _generateStories(
    normalized: NormalizedAnalysis,
    excludedTypeTags: ReadonlySet<string>,
    memoryContext: any,
    systemPrompt: string,
    {
      credentialNames, secrets, survey, autOrigin,
    }: GenerationEnvironment,
  ): Promise<StoryGenerationOutcome[]> {
    const limit = pLimit(Math.max(1, FRAMEWORK_CONFIG.maxThreads));
    const jobs = normalized.features.flatMap((feature) => feature.userStories.map((story) => limit(async () => {
      const storyKey = `${feature.id}/${story.id}`;
      this._logger.info(`Generating scenarios for ${storyKey}`, {
        acceptanceCriteria: story.acceptanceCriteria.length, businessRules: story.businessRules.length,
      });
      let attempt = 0;
      const outcome = await generateStoryScenarios({
        feature,
        story,
        systemPrompt,
        excludedTypeTags,
        openAmbiguities: normalized.openAmbiguities,
        stateTransitions: normalized.stateTransitions,
        memoryContext,
        maxRetries: FRAMEWORK_CONFIG.selfReviewRetries,
        credentialNames,
        secrets,
        survey,
        autOrigin,
      }, (messages) => {
        attempt += 1;
        return this._chat(messages, `${storyKey} #${attempt}`);
      });
      this._logger.info(`${feature.id}/${story.id}: ${outcome.scenarios.length} valid scenario(s) in ${outcome.attempts} attempt(s)`);
      return outcome;
    })));
    // Promise.all preserves job order, which keeps TC keys deterministic.
    return Promise.all(jobs);
  }

  /**
   * Placeholder names of the test account's credentials: the keys of the AUT profile's credential bindings, which the
   * later agents resolve from the environment. None when the project has no profile yet.
   */
  private _credentialNames(): string[] {
    try {
      return Object.keys(loadAutProfile(stateManager.getProjectId()).auth?.credentialEnvVars || {});
    } catch (_) {
      return [];
    }
  }

  /**
   * Generation exactly as the stage performs it — normalisation, redaction, per-story LLM generation with validation and
   * self-correction, test case building and coverage — without pipeline state, memory, feature files or the approval
   * gate. Used by the Agent 02 eval suite.
   * @param {any} analyzedRequirements - A stored Agent 01 analysis
   * @param {Record<string, unknown>} opts - Run options, e.g. { 'skip-edge': true }
   * @param {GenerationEnvironment} environment - Credential names and secrets, as the project's AUT profile would give them,
   *   and optionally a frozen application survey — the eval never opens a browser
   * @returns {Promise<GenerationSummary>}
   */
  async generateForEval(analyzedRequirements: any, opts: Record<string, unknown>, environment: GenerationEnvironment): Promise<GenerationSummary> {
    return this._generate({ analyzedRequirements, opts }, { improvementRules: [], rejectionFeedback: [] }, { opts }, environment);
  }

  /**
   * Surveys the running application, read-only, when the project's AUT profile enables it and the run does not pass
   * --no-survey. The survey is kept as a pipeline artifact and as a file beside the project's generated tests. Never
   * fails the stage: without a survey, generation proceeds from the requirement alone, with one warning when a survey
   * was asked for and could not be taken.
   */
  private async _surveyApplication(input: TestCaseGeneratorInput): Promise<{ survey: ApplicationSurvey | null; warnings: string[]; status: SurveyStatus }> {
    const notTaken = (reason: string, expected: boolean, warn = expected) => ({
      survey: null,
      warnings: warn ? [`Application survey not taken — ${reason}. Test cases were generated from the requirement alone.`] : [],
      status: { taken: false, expected, reason },
    });
    if (input.opts?.[NO_SURVEY_OPTION]) return notTaken(`turned off for this run (--${NO_SURVEY_OPTION})`, false);
    const projectId = stateManager.getProjectId();
    let profile: ResolvedAutProfile;
    try {
      profile = loadAutProfile(projectId);
    } catch (error: any) {
      // Visible, never silent: a project whose profile is missing or invalid generates with no knowledge of its application.
      this._logger.warn('Application survey not taken — the AUT profile could not be loaded', { project: projectId, error: error.message });
      return notTaken(`no AUT profile for ${projectId} (${error.message})`, false, true);
    }
    if (!profile.discovery.survey?.enabled) return notTaken('disabled in the AUT profile (discovery.survey.enabled)', false);
    try {
      // Loaded here, not at the top: only a project that enables the survey needs the browser machinery.
      const { runApplicationSurvey } = await import('../05-playwright-script-generator/survey/applicationSurvey');
      const outcome = await runApplicationSurvey({ profile, analysis: input.analyzedRequirements, logger: this._logger });
      if (!outcome.survey) return { ...notTaken(outcome.warnings.join('; ') || 'the survey captured nothing', true, false), warnings: outcome.warnings };
      await stateManager.setPipelineArtifact(SURVEY_ARTIFACT, outcome.survey);
      saveSurvey(surveyFileFor(projectId, input.analyzedRequirements), outcome.survey);
      return { ...outcome, status: { taken: true, expected: true } };
    } catch (error: any) {
      this._logger.warn('Application survey could not run', { error: error.message });
      return notTaken(error.message, true);
    }
  }

  /** The application's origin, from the AUT profile's base URL; undefined without a profile or an unset variable. */
  private _autOrigin(): string | undefined {
    try {
      const { baseURL } = loadAutProfile(stateManager.getProjectId());
      return baseURL ? new URL(baseURL).origin : undefined;
    } catch (_) {
      return undefined;
    }
  }

  /** Secret values the AUT profile names; none when the project has no profile yet. */
  private _knownSecrets(): KnownSecret[] {
    try {
      return profileSecrets(loadAutProfile(stateManager.getProjectId()), process.env);
    } catch (_) {
      return [];
    }
  }

  /** `traceLabel` ("F-01/US-01 #2") attributes the call to its story and attempt in the prompt trace. */
  private async _chat(messages: ChatMessage[], traceLabel: string): Promise<ChatReply> {
    const response = await llmClient.chat(STAGE_ID, {
      messages,
      traceLabel,
      temperature: LLM_SETTINGS.TEMPERATURE,
      seed: LLM_SETTINGS.SEED,
      max_tokens: LLM_SETTINGS.MAX_TOKENS,
    });
    return { text: response.text || '', truncated: Boolean(response.truncated) };
  }

  // ── Approval & Persistence ───────────────────────────────────────────────

  /**
   * The test cases this run already holds for its requirement; empty on a first generation, and when the generation
   * runs without pipeline state (the eval suite does).
   * @private
   */
  private async _earlierTestCases(): Promise<TestCase[]> {
    try {
      return (await stateManager.getPipelineArtifact('testCases'))?.zephyrExport?.testCases || [];
    } catch {
      return [];
    }
  }

  /**
   * Waits at the approval gate, then writes the feature files — only on approval. Feature files are committed, so output
   * a human has not approved must never reach them. They are written from the stored test cases, which include any
   * edits made in the review UI while the gate was open.
   */
  private async _awaitApproval(
    output: TestCasesArtifact,
    generation: GenerationSummary,
    analyzedRequirements: any,
    usage: any,
    durationMs: number,
  ): Promise<any> {
    const { testCases } = output.zephyrExport;
    const agentResult = this._buildAgentResult(output, generation, durationMs);
    const gateResult = await approvalGate.waitForApproval({
      stageId: STAGE_ID,
      stageName: STAGE_NAME,
      nextStageName: NEXT_STAGE,
      summary: buildApprovalSummary(testCases, generation),
      fullOutput: output.zephyrExport,
      warnings: generation.warnings,
      clarifications: generation.clarifications,
      usage,
      // Criteria declared not automatable are not in `uncovered`: they never block the gate.
      blockers: [
        ...generationBlockers(testCases.length, generation.coverage.uncovered, generation.warnings),
        ...surveyBlockers(generation),
      ],
    });

    agentResult.approvalStatus = gateResult.status;
    agentResult.approvalComment = gateResult.comment;
    if (gateResult.status === APPROVAL_STATUS.APPROVED) {
      const approved = (await stateManager.getPipelineArtifact('testCases'))?.zephyrExport?.testCases || testCases;
      const featureFilePaths = syncFeatureFiles(stateManager.getProjectId(), analyzedRequirements, approved, this._logger);
      this._logger.info('Feature files written after approval', { files: featureFilePaths.length });
    }
    await memoryEngine.recordApprovalFeedback(STAGE_ID, gateResult.status, gateResult.comment, `TCs: ${testCases.length}`);
    return agentResult;
  }

  private _buildAgentResult(output: TestCasesArtifact, generation: GenerationSummary, durationMs: number) {
    return {
      agentId: STAGE_ID,
      stageNumber: STAGE_NUMBER,
      stageName: STAGE_NAME,
      status: STAGE_STATUS.COMPLETED,
      output,
      clarifications: generation.clarifications,
      warnings: generation.warnings,
      memoryUpdate: {
        testCaseCount: output.zephyrExport.totalTestCases,
        uncoveredRequirements: generation.coverage.uncovered,
      },
      timestamp: new Date().toISOString(),
      durationMs,
      approvalStatus: 'PENDING',
      approvalComment: '',
    };
  }

  private _saveToDisk(output: TestCasesArtifact): void {
    if (process.env.SAVE_ZEPHYR_DISK_JSON !== 'true') return;
    const outDir = path.resolve(__dirname, '../../reports/json');
    fs.mkdirSync(outDir, { recursive: true });
    const tcPath = path.join(outDir, `test-cases-zephyr-${Date.now()}.json`);
    fs.writeFileSync(tcPath, JSON.stringify(output.zephyrExport, null, 2), 'utf-8');
    this._logger.info('Test cases saved to disk', { tcPath });
  }

  /**
   * Persists what the generation LLM was given per story, every call's usage and cost, and each validation attempt,
   * for the UI's "Agent input" view and reports/json. Diagnostic only: a failure here is logged and never fails the stage.
   */
  private async _savePromptTrace(trace: TraceContext, status: 'COMPLETED' | 'FAILED', error?: string): Promise<void> {
    try {
      const report = buildPromptTrace({
        stageId: STAGE_ID,
        status,
        error,
        projectName: stateManager.getProjectId(),
        excludedTypes: [...resolveExcludedTypeTags(trace.opts)].sort(),
        skillPath: path.relative(path.resolve(__dirname, '../..'), SKILL_PATH),
        systemPrompt: trace.systemPrompt ?? this._skill,
        memory: {
          improvementRules: trace.memoryContext?.improvementRules || [],
          rejectionFeedback: trace.memoryContext?.rejectionFeedback || [],
        },
        stories: (trace.outcomes || []).map((outcome) => ({
          key: `${outcome.feature.id}/${outcome.story.id}`,
          title: outcome.story.title,
          acceptanceCriteria: outcome.story.acceptanceCriteria.length,
          businessRules: outcome.story.businessRules.length,
          userPrompt: outcome.userPrompt,
          scenariosAccepted: outcome.scenarios.length,
          attemptLog: outcome.attemptLog,
        })),
        testCaseCount: trace.testCaseCount ?? 0,
        warnings: trace.warnings || [],
        calls: llmClient.getCallTraces([STAGE_ID]),
      });
      await stateManager.setPipelineArtifact('agent02PromptTrace', report);
      const outDir = path.resolve(__dirname, '../../reports/json');
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, PROMPT_TRACE_FILE), JSON.stringify(report, null, 2), 'utf-8');
    } catch (traceError: any) {
      this._logger.warn('Could not save the Agent 02 prompt trace', { error: traceError.message });
    }
  }

  private _loadSkill(): string {
    if (!fs.existsSync(SKILL_PATH)) throw new Error(`Agent 02 skill file not found: ${SKILL_PATH}`);
    const skill = fs.readFileSync(SKILL_PATH, 'utf-8');
    const learnings = fs.existsSync(LEARNINGS_PATH) ? fs.readFileSync(LEARNINGS_PATH, 'utf-8') : '';
    return learnings ? `${skill}\n\n${learnings}` : skill;
  }
}

// ─── CLI Entry Point ──────────────────────────────────────────────────────────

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

function resolveProjectId(opts: Record<string, any>): string {
  if (opts.project) return opts.project;
  try {
    const latestRun = (stateManager as any).getDatabase()
      .prepare(LATEST_PROJECT_SQL)
      .get() as any;
    if (latestRun?.project_id) return latestRun.project_id;
  } catch (_) { /* fall through to config */ }
  return FRAMEWORK_CONFIG.projectId || 'default';
}

if (require.main === module) {
  (async () => {
    const opts = parseCliArgs(process.argv.slice(2));
    const projectId = resolveProjectId(opts);
    // The project's AUT profile, base URL and credentials are checked before any state is touched (--skip-preflight to bypass).
    await assertPreflight(projectId);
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

    const analyzedRequirements = await stateManager.getPipelineArtifact('analyzedRequirements');
    if (!analyzedRequirements) {
      console.error(`❌ No analyzed requirements found for project "${projectId}". Run Agent 01 first.`);
      process.exit(1);
    }

    const result = await new TestCaseGeneratorAgent().run({ analyzedRequirements, opts });
    console.log(`\n✅ Agent 02 completed — ${result.output.zephyrExport.totalTestCases} test cases generated`);
    process.exit(result.approvalStatus === 'APPROVED' ? 0 : 1);
  })().catch((err) => {
    // The message and stack only: an error object can carry the request it failed on, credentials included
    console.error('Fatal error in Agent 02 CLI:', err?.stack || err?.message || String(err));
    process.exit(1);
  });
}
