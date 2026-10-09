'use strict';

/**
 * @fileoverview Agent 01 — Requirement Deep Analyzer & Business Logic Understander.
 * Entry point of the ARIA pipeline. Transforms raw requirements into a
 * structured analysis report that all downstream agents consume.
 *
 * @module RequirementAnalyzerAgent
 * @version 1.1.0
 */

import * as path from 'path';
import * as fs from 'fs';
import * as readline from 'readline';

import { stateManager, STAGE_STATUS, APPROVAL_STATUS } from '../../core/state-manager/StateManager';
import { memoryEngine } from '../../core/project-memory/MemoryEngine';
import { approvalGate } from '../../core/approval-gate/ApprovalGate';
import { Logger } from '../../core/logger/Logger';
import { FRAMEWORK_CONFIG } from '../../config/framework.config';
import { llmClient } from '../../core/llm/LLMClient';
import {
  PreparedRequirement, prepareRequirementText, REQUIREMENT_TEXT_WARNING_PREFIX, strippedContentWarning,
} from '../../core/requirements/requirementText';
import { AgentResult } from '../../core/types';
import { jiraClient } from '../../mcp/jira/jira-mcp-client';
import {
  computeInputFingerprint, findReusableAnalysis, requiresIsolatedRun, ANALYSIS_SOURCE, ANALYSIS_PROMPT_VERSION,
} from './inputFingerprint';
import { assessAnalysisQuality } from './analysisQuality';
import { issuesForPrompt, validateAnalysisSchema } from './analysisSchema';
import { isNonAnswer } from '../../core/clarifications/answerQuality';
import { computeRequirementFingerprint } from '../../core/requirements/requirementFingerprint';
import { stateDb } from '../../core/state-manager/Database';
import { clarificationRequestFor, normalizeAmbiguities, normalizeQuestion } from './ambiguities';
import { ClarificationStore } from '../../core/clarifications/ClarificationStore';
import { AnalysisPromptParts, buildPromptTrace, PromptTraceInput, UTILITY_STAGE_ID } from './promptTrace';
import { loadAutProfile } from '../../core/aut/AutProfile';
import { assertPreflight, requirementTextOf } from '../../core/pipeline/preflight';
import {
  KnownSecret, ResolvedClarification, SECRET_WARNING_PREFIX, UNGROUNDED_WARNING_PREFIX, URL_WARNING_PREFIX, exposeDeliberateValues,
  findUngroundedClaims, linkClarificationValues, normalizeAutUrls, profileSecrets, redactSecrets, redactText,
} from './guardrails';
import {
  EVIDENCE_TAGS, EVIDENCE_WARNING_PREFIX, detectEvidenceLegend, normalizeCriteriaEvidence, verifyCriteriaEvidence,
} from './evidence';

// ─── Constants ────────────────────────────────────────────────────────────────

const STAGE_ID   = '01-requirement-analyzer';
const STAGE_NAME = 'Requirement Deep Analyzer';
const NEXT_STAGE = '02-test-case-generator';
const ANALYSIS_SEED = 42;
/** Output budget for the analysis JSON; the provider may cap it lower (e.g. BEDROCK_MAX_TOKENS). */
const ANALYSIS_MAX_TOKENS = 16384;
/** Corrective LLM rounds when the story structure does not match the document. */
const MAX_STRUCTURE_CORRECTIONS = 1;
const SKILL_PATH = path.resolve(__dirname, '../../skills/requirement-analysis.md');
const PROMPT_TRACE_FILE = 'requirement-analysis-prompt-trace.json';

/** Start of a warning about user stories the analysis lost, merged or invented. */
const STRUCTURE_WARNING_PREFIX = 'Story structure:';

export class RequirementAnalyzerAgent {
  private _logger: Logger;
  private _skill: string;

  constructor() {
    this._logger = new Logger(STAGE_ID);
    this._skill  = this._loadSkill();
  }

  /**
   * Main execution method.
   */
  async run(input: any): Promise<any> {
    const startMs = Date.now();
    this._logger.stage('START', STAGE_ID, { format: input.format });
    llmClient.clearCallTraces();
    const trace: Partial<PromptTraceInput> & { memoryContext?: any } = {};

    try {
      const memoryContext = await memoryEngine.getContextForStage(STAGE_ID, stateManager.getProjectId());
      trace.memoryContext = memoryContext;
      // Declined replies ("Skip", "N/A") saved before they were rejected do not settle a question: ask it again.
      memoryContext.resolvedClarifications = (memoryContext.resolvedClarifications || []).filter((c: any) => !isNonAnswer(c.answer));

      let rawRequirements = await this._parseInput(input);
      trace.originalRequirements = rawRequirements;

      // Identity of the requirement itself, independent of the prompt, skill or clarifications that
      // decide whether the LLM must run again. Checked before any state is touched: an unchanged
      // requirement must leave the run, the artifacts and the analysis file exactly as they were.
      const requirementFingerprint = computeRequirementFingerprint(rawRequirements);
      const alreadyProcessed = await this._findProcessedAnalysis(requirementFingerprint, input);
      if (alreadyProcessed) {
        this._logger.info(
          `Requirement already processed — skipping ingestion (content ${requirementFingerprint.slice(0, 12)})`,
          { analysisId: alreadyProcessed.analysisId },
        );
        const result = this._buildAgentResult(alreadyProcessed, [], Date.now() - startMs);
        result.duplicate = true;
        result.requirementFingerprint = requirementFingerprint;
        return await this._settleProcessedAnalysis(result, alreadyProcessed, requirementFingerprint);
      }

      // A requirement whose content differs from the one the current run holds gets a run of its own,
      // so ingesting a second feature never overwrites the first feature's analysis, test cases or
      // scripts. Re-analysing the same requirement stays in its run and invalidates downstream below.
      const isolatedRun = await this._openRunForRequirement(requirementFingerprint);

      await stateManager.markStageRunning(STAGE_ID);
      const inputFingerprint = computeInputFingerprint({
        rawRequirements,
        skill: this._skill,
        // Only answers to Agent 01's own questions change the analysis; answers owned by later stages must not force a re-analysis.
        resolvedClarifications: (memoryContext.resolvedClarifications || []).filter((c: any) => c.stageId === STAGE_ID),
        improvementRules: memoryContext.improvementRules || [],
      });
      // The requirement is never summarised: only embedded binary is removed, and an oversized text is refused
      const prepared = prepareRequirementText(rawRequirements);
      rawRequirements = prepared.text;
      trace.promptParts = this._buildAnalysisPrompt(rawRequirements, input.projectName, memoryContext);
      
      // The requirement text, as analysed, for the chatbot and downstream agents
      await stateManager.setPipelineArtifact('requirements', rawRequirements);
      
      const analysisReport = await this._resolveAnalysis(rawRequirements, inputFingerprint, input, memoryContext);
      Object.assign(trace, { analysisSource: analysisReport.analysisSource, inputFingerprint });
      this._applyGuardrails(analysisReport, this._groundingSource(trace.originalRequirements as string, memoryContext), this._profileSecrets(), {
        baseURL: this._profileBaseUrl(), resolved: await this._resolvedClarificationsOfThisStage(memoryContext),
      });
      this._noteStrippedContent(analysisReport, prepared);
      await this._savePromptTrace(input, trace, 'COMPLETED');
      analysisReport.featureFilePaths = [];
      // Stamped so the next upload of identical content is recognised as already processed.
      analysisReport.requirementFingerprint = requirementFingerprint;
      analysisReport.analysisPromptVersion = ANALYSIS_PROMPT_VERSION;

      const resolvedAmbiguities = await this._autoResolveClarifications(
        analysisReport.ambiguities || [],
        memoryContext.resolvedClarifications
      );
      analysisReport.ambiguities = resolvedAmbiguities;
      analysisReport.ambiguitiesPending = resolvedAmbiguities.filter((a: any) => !a.resolved).length;

      const pendingAmbiguities = resolvedAmbiguities.filter((a: any) => !a.resolved);
      await this._requestClarifications(pendingAmbiguities, inputFingerprint);

      const usage = llmClient.getStageUsage(STAGE_ID);
      await stateManager.setPipelineArtifact('analyzedRequirements', analysisReport);

      // Downstream artifacts describe the previous analysis of THIS requirement. An isolated run
      // starts empty, and wiping there would reach into the run it was branched from.
      if (!isolatedRun) await this._invalidateDownstreamOutput();

      await stateManager.markStageCompleted(STAGE_ID, analysisReport, usage);

      this._saveReportToDisk(analysisReport);

      const durationMs = Date.now() - startMs;
      const agentResult = this._buildAgentResult(analysisReport, [], durationMs);

      const gateResult = await approvalGate.waitForApproval({
        stageId:       STAGE_ID,
        stageName:     STAGE_NAME,
        nextStageName: NEXT_STAGE,
        summary:       this._buildApprovalSummary(analysisReport),
        fullOutput:    analysisReport,
        warnings:      analysisReport.analysisWarnings || [],
        clarifications: pendingAmbiguities.map((a: any) => a.question),
        usage,
        blockers:      this._gateBlockers(analysisReport, pendingAmbiguities),
      });

      agentResult.approvalStatus  = gateResult.status;
      agentResult.approvalComment = gateResult.comment;

      await memoryEngine.recordApprovalFeedback(
        STAGE_ID, gateResult.status, gateResult.comment,
        `Features: ${analysisReport.totalFeatures}, Stories: ${analysisReport.totalUserStories}`
      );

      return agentResult;

    } catch (error: any) {
      this._logger.error('Agent 01 execution failed', { error: error.message });
      await this._savePromptTrace(input, { ...trace, error: error.message }, 'FAILED');
      await stateManager.markStageFailed(STAGE_ID, error);
      throw error;
    }
  }

  /**
   * The stored analysis for this exact requirement content, when one exists.
   *
   * This is the idempotency gate: a match means the upload is a duplicate of a requirement already
   * ingested, so nothing may be written — not the analysis file, not an artifact, not a clarification.
   * `--reanalyze` deliberately bypasses it so a human can force a re-ingest.
   *
   * The lookup spans runs, because a duplicate upload is normally a *new* attempt at a requirement
   * processed during an earlier run.
   *
   * @param {string} requirementFingerprint
   * @param {any} input
   * @returns {Promise<any|null>} The previous analysis, or null when this content is new
   * @private
   */
  private async _findProcessedAnalysis(requirementFingerprint: string, input: any): Promise<any | null> {
    if (input.reanalyze) return null;
    const previous = await stateManager.getLatestArtifactForProject('analyzedRequirements');
    if (!previous || previous.requirementFingerprint !== requirementFingerprint) return null;
    // An analysis made with an older prompt is not a duplicate: the same content must be analysed again.
    if (previous.analysisPromptVersion !== ANALYSIS_PROMPT_VERSION) return null;
    // An empty analysis is not worth preserving — treat it as unprocessed and ingest again.
    if (!Array.isArray(previous.features) || previous.features.length === 0) return null;
    return JSON.parse(JSON.stringify(previous));
  }

  /**
   * Clears the stages and artifacts produced from an earlier analysis of the same requirement, so a
   * re-analysis cannot leave test cases, scripts or results that describe requirements it replaced.
   * @returns {Promise<void>}
   * @private
   */
  private async _invalidateDownstreamOutput(): Promise<void> {
    await stateManager.update((state) => {
      const downstreamStages = [
        '02-test-case-generator', '03-test-case-reviewer', '04-test-data-generator',
        '05-playwright-script-generator', '06-automation-reviewer', '07-test-runner',
        '08-bug-reporter', '09-report-generator', '11-retest-agent'
      ];
      downstreamStages.forEach(sId => {
        if (state.stages[sId]) {
          state.stages[sId].status = STAGE_STATUS.PENDING;
          state.stages[sId].output = null;
          state.stages[sId].approval = APPROVAL_STATUS.PENDING;
          state.stages[sId].completedAt = undefined;
          state.stages[sId].approvedAt = undefined;
        }
      });
      state.pipeline.testCases = null;
      state.pipeline.reviewedTestCases = null;
      state.pipeline.testData = null;
      state.pipeline.playwrightScripts = null;
      state.pipeline.reviewedScripts = null;
      state.pipeline.executionResults = null;
      state.pipeline.bugReports = null;
      state.pipeline.publishedReports = null;
      state.pipeline.healingPatches = null;
      state.pipeline.retestResults = null;
      try {
        // stateDb, not stateManager: StateManager exposes no database accessor, so the call that
        // used to live here threw on every run and stale downstream artifacts were never purged.
        stateDb.initialize();
        stateDb.prepare("DELETE FROM artifacts WHERE run_id = ? AND key NOT IN ('requirements', 'analyzedRequirements')").run(state.runId);
      } catch (_) {}
      return state;
    });
  }

  /**
   * Opens the run this requirement belongs to.
   *
   * Runs are per requirement, not per project: a project accumulates one run per requirement document
   * it has ingested. A requirement whose content differs from the one the current run holds therefore
   * starts a fresh run, leaving the previous requirement's analysis, test cases, test data and scripts
   * exactly as they were and still addressable. The same requirement analysed again keeps its run.
   *
   * @param {string} requirementFingerprint - Content identity of the incoming requirement
   * @returns {Promise<boolean>} true when a fresh run was started for this requirement
   * @private
   */
  private async _openRunForRequirement(requirementFingerprint: string): Promise<boolean> {
    const current = await stateManager.get('pipeline.analyzedRequirements');
    if (!requiresIsolatedRun(current, requirementFingerprint)) return false;

    const projectId = stateManager.getProjectId();
    const previousRunId = await stateManager.get('runId');
    const state = await stateManager.startNewRun(projectId);
    this._logger.info('New requirement — started an isolated run; the previous run is left untouched', {
      project: projectId,
      runId: state.runId,
      previousRunId,
      requirement: requirementFingerprint.slice(0, 12),
      previousRequirement: String(current.requirementFingerprint).slice(0, 12),
    });
    return true;
  }

  /**
   * Enforces what the prompt only asks for: no secret value anywhere in the analysis, and no quoted wording, URL or
   * number the requirement document does not contain. Runs on a reused analysis too, which may predate these checks.
   * Grounding is judged against the original document.
   */
  /**
   * What the analysis may state: the original requirement document and the answers to Agent 01's own clarifications,
   * which the prompt tells the model to integrate. A value taken from an answer is grounded, not invented.
   */
  private _groundingSource(originalRequirements: string, memoryContext: any): string {
    const answers = (memoryContext?.resolvedClarifications || [])
      .filter((c: any) => c.stageId === STAGE_ID && c.answer)
      .map((c: any) => String(c.answer));
    return [originalRequirements, ...answers].join('\n\n');
  }

  /**
   * Decides whether an analysis that already exists may be passed on as it is. It may only when this run holds it and
   * a reviewer approved it here: then nothing is touched. Otherwise — the analysis sits in another run, was rejected,
   * or was never decided — it is placed in this run and goes through the gate like any other, with no model call.
   * Without this, a rejected analysis reached the next stage simply by being submitted again.
   * @private
   */
  private async _settleProcessedAnalysis(result: any, analysis: any, requirementFingerprint: string): Promise<any> {
    const held = await stateManager.get('pipeline.analyzedRequirements');
    const stage = await stateManager.get(`stages.${STAGE_ID}`);
    const heldHere = held?.requirementFingerprint === requirementFingerprint;
    if (heldHere && stage?.approval === APPROVAL_STATUS.APPROVED) {
      return { ...result, approvalStatus: APPROVAL_STATUS.APPROVED, approvalComment: stage.approvalComment || '' };
    }
    if (!heldHere) await stateManager.setPipelineArtifact('analyzedRequirements', analysis);
    await stateManager.markStageRunning(STAGE_ID);
    await stateManager.markStageCompleted(STAGE_ID, analysis);
    const pending = (analysis.ambiguities || []).filter((a: any) => !a.resolved);
    const gateResult = await approvalGate.waitForApproval({
      stageId: STAGE_ID,
      stageName: STAGE_NAME,
      nextStageName: NEXT_STAGE,
      summary: { ...this._buildApprovalSummary(analysis), Analysis: 'Existing analysis of this requirement, not yet approved in this run' },
      fullOutput: analysis,
      warnings: analysis.analysisWarnings || [],
      clarifications: pending.map((a: any) => a.question),
    });
    return { ...result, approvalStatus: gateResult.status, approvalComment: gateResult.comment };
  }

  /**
   * Reasons this analysis must not be approved unseen: structural defects the correction round left, and open questions
   * the analysis itself marked as blocking test generation.
   * @private
   */
  private _gateBlockers(report: any, pendingAmbiguities: any[]): string[] {
    const structural = (report.analysisWarnings || []).filter((warning: string) => warning.startsWith(STRUCTURE_WARNING_PREFIX));
    const blocking = pendingAmbiguities.filter((a: any) => a.blockingTestGeneration);
    return [
      ...structural,
      ...(blocking.length > 0 ? [`${blocking.length} open question(s) block test generation: ${blocking.map((a: any) => a.id || a.question).join('; ')}`] : []),
    ];
  }

  /** Tells the reviewer, at the gate, that embedded images were removed from the requirement before analysis. */
  private _noteStrippedContent(report: any, prepared: PreparedRequirement): void {
    const earlier = (report.analysisWarnings || []).filter((warning: string) => !warning.startsWith(REQUIREMENT_TEXT_WARNING_PREFIX));
    const warning = strippedContentWarning(prepared);
    report.analysisWarnings = warning ? [warning, ...earlier] : earlier;
  }

  private _applyGuardrails(
    report: any,
    originalRequirements: string,
    knownSecrets: KnownSecret[] = this._profileSecrets(),
    context: { baseURL?: string | null; resolved?: ResolvedClarification[] } = {},
  ): void {
    // Deliberately invalid values are test inputs, not secrets: decided before redaction, which would drop their values.
    const exposed = exposeDeliberateValues(report);
    if (exposed.length > 0) this._logger.info('Deliberately invalid test data values kept as plain inputs', { names: exposed });
    linkClarificationValues(report, context.resolved || []);
    const urlWarnings = normalizeAutUrls(report, context.baseURL);
    normalizeCriteriaEvidence(report, originalRequirements);
    const evidenceWarnings = verifyCriteriaEvidence(report, originalRequirements);
    const { secrets, warnings: secretWarnings } = redactSecrets(report, knownSecrets);
    const ungrounded = findUngroundedClaims(report, redactText(originalRequirements, secrets));
    const ownPrefixes = [UNGROUNDED_WARNING_PREFIX, SECRET_WARNING_PREFIX, URL_WARNING_PREFIX, EVIDENCE_WARNING_PREFIX];
    const earlier = (report.analysisWarnings || []).filter((warning: string) => !ownPrefixes.some((prefix) => warning.startsWith(prefix)));
    report.analysisWarnings = [...earlier, ...secretWarnings, ...urlWarnings, ...evidenceWarnings, ...ungrounded];
    report.ungroundedClaims = ungrounded.length;
    if (ungrounded.length > 0) this._logger.warn(`${ungrounded.length} claim(s) in the analysis are not in the requirement document`, { ungrounded });
  }

  /** The application's base URL from the project's AUT profile; null without a profile or an unset variable. */
  private _profileBaseUrl(): string | null {
    try {
      return loadAutProfile(stateManager.getProjectId()).baseURL;
    } catch (_) {
      return null;
    }
  }

  /** Answers to this stage's own questions, from memory and from the clarification store, with their ids. */
  private async _resolvedClarificationsOfThisStage(memoryContext: any): Promise<ResolvedClarification[]> {
    const fromMemory: ResolvedClarification[] = (memoryContext?.resolvedClarifications || []).filter((c: any) => c.stageId === STAGE_ID);
    try {
      const fromStore = (await this._clarificationStore()).listResolvedFor(STAGE_ID)
        .filter((c) => c.owningStage === STAGE_ID && c.answer)
        .map((c) => ({ id: c.id, question: c.question, answer: c.answer }));
      return [...fromStore, ...fromMemory];
    } catch (_) {
      return fromMemory;
    }
  }

  /**
   * The analysis exactly as the stage produces it — LLM decomposition, schema and structure checks with their correction
   * round, then the secret and grounding guardrails — without touching pipeline state, clarifications, memory or the
   * approval gate. Used by the Agent 01 eval suite.
   * @param {string} requirements - Requirement document text
   * @param {string} projectName
   * @param {any} memoryContext - { improvementRules, resolvedClarifications }
   * @param {KnownSecret[]} secrets - Secrets to redact, as the project's AUT profile would name them
   * @returns {Promise<{ report: any, modelOutput: any }>} The guarded analysis, and a copy of it before the guardrails
   */
  async analyzeForEval(
    requirements: string,
    projectName: string,
    memoryContext: any,
    secrets: KnownSecret[],
    baseURL: string | null = null,
  ): Promise<{ report: any; modelOutput: any }> {
    const report = await this._performLLMAnalysis(requirements, projectName, memoryContext);
    const modelOutput = JSON.parse(JSON.stringify(report));
    this._applyGuardrails(report, this._groundingSource(requirements, memoryContext), secrets, {
      baseURL, resolved: (memoryContext?.resolvedClarifications || []).filter((c: any) => c.stageId === STAGE_ID),
    });
    return { report, modelOutput };
  }

  /** Secrets the project's AUT profile names; none when the project has no profile yet. */
  private _profileSecrets(): KnownSecret[] {
    try {
      return profileSecrets(loadAutProfile(stateManager.getProjectId()), process.env);
    } catch (_) {
      return [];
    }
  }

  /**
   * Reuses the previous analysis when the requirement inputs are unchanged (unless --reanalyze),
   * otherwise runs the LLM analysis and stamps it with the input fingerprint.
   */
  private async _resolveAnalysis(rawRequirements: string, inputFingerprint: string, input: any, memoryContext: any) {
    const previous = input.reanalyze ? null : await stateManager.getLatestArtifactForProject('analyzedRequirements');
    const reusable = findReusableAnalysis(previous, inputFingerprint);
    if (reusable) {
      this._logger.info(`Reused analysis — requirement inputs unchanged (fingerprint ${inputFingerprint.slice(0, 12)})`);
      return { ...reusable, analysisSource: ANALYSIS_SOURCE.REUSED };
    }
    this._logger.info('Executing LLM-driven requirements decomposition...', { reanalyze: Boolean(input.reanalyze) });
    const report = await this._performLLMAnalysis(rawRequirements, input.projectName, memoryContext);
    return { ...report, inputFingerprint, analysisSource: ANALYSIS_SOURCE.REGENERATED };
  }

  /**
   * Assembles the analysis user prompt and keeps its variable parts, so the prompt trace can show what each contributed.
   */
  private _buildAnalysisPrompt(requirements: string, projectName: string, memoryContext: any): AnalysisPromptParts {
    const improvementRules = JSON.stringify(memoryContext.improvementRules);
    const resolvedClarifications = JSON.stringify((memoryContext.resolvedClarifications || [])
      .filter((c: any) => c.stageId === STAGE_ID)
      .map((c: any) => ({ question: c.question, answer: c.answer })));
    const prompt = `
You are a senior QA architect performing an exhaustive requirements decomposition for: ${projectName}

MEMORY / IMPROVEMENT RULES FROM PAST RUNS:
${improvementRules}

RESOLVED CLARIFICATIONS / ANSWERS FROM HUMAN:
${resolvedClarifications}

CRITICAL INSTRUCTION: A topic answered in RESOLVED CLARIFICATIONS is settled, even though the requirement text itself does
not state it. Integrate the answer into your analysis and acceptance criteria, and never raise an ambiguity about the same
topic again, however it is worded.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
FULL REQUIREMENTS INPUT:
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
${requirements}
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

MANDATORY ANALYSIS MANDATE:
Extract and cover the requirements comprehensively. You must consolidate the provided requirements into a SINGLE Feature.

USER STORY IDENTITY (strict):
- Create EXACTLY ONE user story for each user story the document defines (a story id such as "Story ID: ABC-001", or an
  "As a … I want … so that …" narrative). Never split a story by flow, section, persona, test account or requirement type.
- Numbered flows, sections, tables and test accounts belong to that story as acceptance criteria and business rules.
- Copy the document's story id into "sourceStoryId" and its title, role, goal and benefit as written.
- Only when the document defines no user story at all, create one story for the feature with "sourceStoryId": null.

ANALYSIS RULES:
- Every acceptance criterion appears once. Never repeat the same criterion in different words or in another story.
- Add only criteria the document states. Never add labels, attributes or behaviours for elements the document does
  not describe (e.g. screen-reader labels when only error announcements are required).
- CONTRADICTIONS: when two statements in the document disagree (e.g. a control "active when the form is completed" vs
  "enabled at all times", "Desktop" devices vs mobile viewports, two different viewport ranges), do not pick one — raise a
  REQUIREMENT ambiguity quoting both statements.
- VAGUE OR OPEN VALUES: qualitative limits without a number ("slow", "fast", "noticeable latency") and statements the
  document itself marks as to be clarified are TEST_VALUE or REQUIREMENT ambiguities, not criteria with invented values.
- Stated behaviours with unstated wording (e.g. "the user is instructed to contact support") stay acceptance criteria AND
  raise an ELEMENT_IDENTIFICATION ambiguity for the exact text.
- Internal implementation statements that cannot be observed through the product (e.g. "parameterized queries enforced")
  are not acceptance criteria: list them under the story's "assumptions".
- API, PERFORMANCE and integration points only when the document names an endpoint, a measurable threshold or a service.
Cover the following aspects using Scenario tags instead of separate features:
- Functional Requirements (@functional)
- UI / UX Requirements (@ui)
- Performance Requirements (@performance)
- Security & Authentication Requirements (@security)
- Accessibility Requirements (@accessibility)
- Error Handling & Edge Cases (@error-handling)

ACCEPTANCE CRITERIA FORMAT (strict): every acceptance criterion string MUST start with exactly one category
prefix in square brackets — [@functional], [@ui], [@performance], [@security], [@accessibility] or [@error-handling] —
followed by the criterion text. Never put the category at the end or in parentheses.
Example: "[@error-handling] The system displays 'Username is required' when the username field is empty"

AUTOMATION PREREQUISITES — raise an ambiguity for each one that neither the requirement nor the RESOLVED CLARIFICATIONS
settle; never invent the answer. Ask only what a person who knows the requirement can answer. Never ask for details that
test automation discovers from the running application (locators, element ids or attributes, image sources, CSS values
the requirement does not state) or for tooling choices (browsers, browser versions, frameworks).
For every acceptance criterion, check that the requirement states:
- ELEMENT_IDENTIFICATION: the exact visible text, label or name of every element or message the criterion refers to,
  including the exact wording of errors and dialogs and whether a "dialog" is part of the page or a browser pop-up.
- STORAGE_OR_STATE: how a stored or internal state becomes visible to the user. Storage keys, cookies and database
  contents cannot be observed through the user interface, so ask what the user can see instead.
- PAGE_URL: the URL path or page the user lands on after an action.
- TEST_VALUE: concrete input values, lengths and boundaries, and whether a boundary value is accepted or rejected.
- PRECONDITION: the state and navigation needed before the criterion can be exercised.
- ENVIRONMENT_AUTH: the environment, accounts or authentication the test needs.
Set "blockingTestGeneration": true ONLY for a contradiction or missing requirement that makes the whole feature
untestable. Automation prerequisites are never blocking — they are asked while the rest is generated.

TEST DATA VALUES: list every concrete test input value the requirement states in the user story's "testDataValues" as
{ "name": "<camelCase name>", "value": "<value exactly as written>", "sourceRef": "AC-n or BR-n", "sensitive": false }.
When the value comes from a RESOLVED CLARIFICATIONS answer rather than the document, set "sourceRef": "CLARIFICATION";
never point a value at a criterion or rule that does not contain it.
For passwords, tokens and other secrets set "sensitive": true and omit "value".
A DELIBERATELY INVALID value — a wrong password, an unknown login id, a malformed or mismatched input the requirement
uses for a negative case — is a test input, not a secret: set "sensitive": false and keep its value when the document
states one (name it e.g. "invalidPassword", "unknownEmail").

URLS AS PATHS: write every address of the application under test as its path ("/login", "/dashboard?tab=1"), never as
an absolute URL with a host. Keep an absolute URL only for an address on another system (a CDN, a mail link).

ACCEPTANCE CRITERIA EVIDENCE: when the document marks its statements with evidence tags in square brackets (a legend
such as "Evidence tags: [UI] observed in the running app, [UI-SIM] …, [CODE] …", known tags: ${EVIDENCE_TAGS.map((t) => `[${t}]`).join(' ')}),
add to EVERY user story an "acceptanceCriteriaEvidence" list with one entry per acceptance criterion, in order:
{ "ref": "AC-n", "tags": ["UI", "CODE"] } — the tags of the document statements the criterion is drawn from, copied
exactly, every tag those statements carry and nothing else. A criterion drawn from several statements lists the union of
their tags. Never invent a tag, never drop [UI-SIM]: it tells the test designers that the behaviour was only seen with the
gateway response simulated. Add likewise a "businessRulesEvidence" list with one entry per business rule, in order
({ "ref": "BR-n", "tags": [...] }, BR-1 being the story's first business rule), under the same rule; a story with no
business rules has none. When the document has no evidence legend, omit both lists entirely.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
REQUIRED JSON OUTPUT FORMAT:
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Return ONLY a single valid JSON object (no prose, no markdown outside the JSON block):

{
  "totalFeatures": 1,
  "totalUserStories": 1,

  "features": [
    {
      "id": "F-01",
      "name": "E-Commerce Checkout",
      "description": "Core checkout flow functionality.",
      "riskLevel": "High",
      "userStories": [
        {
          "id": "US-01",
          "sourceStoryId": "<story id exactly as written in the document, or null>",
          "title": "Add to cart",
          "role": "shopper",
          "goal": "Allow users to add items to their cart",
          "benefit": "buy several products in one order",
          "acceptanceCriteria": ["[@functional] Clicking Add to cart adds the item to the cart"],
          "acceptanceCriteriaEvidence": [{ "ref": "AC-1", "tags": ["UI"] }],
          "businessRulesEvidence": [{ "ref": "BR-1", "tags": ["CODE"] }],
          "testDataValues": [{ "name": "productName", "value": "<value quoted in the requirement>", "sourceRef": "AC-1", "sensitive": false }],
          "testTypes": ["Functional", "UI"]
        }
      ]
    }
  ],

  "integrationPoints": [
    {
      "id": "IP-01",
      "name": "Database",
      "type": "INTERNAL",
      "endpoint": "N/A",
      "criticality": "High"
    }
  ],

  "ambiguities": [
    {
      "id": "AMB-01",
      "featureId": "F-01",
      "userStoryId": "US-01",
      "acceptanceCriterion": "<exact acceptance criterion text the question is about>",
      "category": "REQUIREMENT | ELEMENT_IDENTIFICATION | STORAGE_OR_STATE | PAGE_URL | TEST_VALUE | PRECONDITION | ENVIRONMENT_AUTH",
      "description": "what the requirement leaves open",
      "question": "the specific question to ask",
      "blockingTestGeneration": false
    }
  ]
}

CRITICAL:
- Consolidate requirements into a SINGLE primary feature, with exactly one user story per story the document defines.
- Return the COMPLETE JSON object; keep criteria concise so the whole analysis fits in one response.
- Extract concrete, unambiguous acceptance criteria (concise 1-2 sentence statements or standard BDD format).
- Avoid repetitive or circular text to ensure clean, structured JSON output.
`;
    return { prompt, requirements, improvementRules, resolvedClarifications };
  }

  private async _performLLMAnalysis(rawRequirements: string, projectName: string, memoryContext: any) {
    const { prompt } = this._buildAnalysisPrompt(rawRequirements, projectName, memoryContext);

    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      { role: 'system', content: this._skill },
      { role: 'user', content: prompt },
    ];
    let text = await this._requestAnalysis(messages);
    let checked = this._checkAnalysis(text, rawRequirements);

    for (let round = 0; round < MAX_STRUCTURE_CORRECTIONS && checked.structure.length + checked.schema.length > 0; round += 1) {
      this._logger.warn('Analysis does not match the document or the output format — requesting a correction', {
        structure: checked.structure, schema: checked.schema,
      });
      messages.push({ role: 'assistant', content: text }, { role: 'user', content: this._correctionPrompt(checked.structure, checked.schema) });
      // eslint-disable-next-line no-await-in-loop -- each correction depends on the previous answer
      text = await this._requestAnalysis(messages);
      checked = this._checkAnalysis(text, rawRequirements);
    }

    const { report } = checked;
    if (report.features.length === 0) {
      throw new Error('The requirement analysis contains no features, even after a correction round, so it was not saved. '
        + `Remaining issues: ${[...checked.structure, ...checked.schema].join('; ') || 'none reported'}.`);
    }
    report.analysisWarnings = [
      ...checked.structure.map((issue) => `${STRUCTURE_WARNING_PREFIX} ${issue}`),
      ...checked.schema,
      ...checked.warnings,
    ];
    return report;
  }

  /**
   * Parses one LLM answer and runs every deterministic check on it: the output schema on the JSON exactly as returned,
   * then story structure and quality on the normalised report.
   */
  private _checkAnalysis(text: string, rawRequirements: string): { report: any; structure: string[]; schema: string[]; warnings: string[] } {
    const report = this._parseAnalysis(text);
    // A document that tags its statements with evidence must have every criterion's tags copied, or Agent 02 cannot
    // tell a behaviour seen in the application from one seen only with a simulated gateway.
    const schema = validateAnalysisSchema(this._repairAndParseJson(text), { requireEvidence: detectEvidenceLegend(rawRequirements).present });
    const quality = assessAnalysisQuality(report, rawRequirements);
    return { report, structure: quality.issues, schema, warnings: quality.warnings };
  }

  /**
   * Sends the analysis conversation and refuses output that was cut off at the token limit, which would otherwise be
   * "repaired" into a silently incomplete analysis.
   */
  private async _requestAnalysis(messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>): Promise<string> {
    const response = await llmClient.chat(STAGE_ID, {
      messages,
      temperature: 0,
      seed: ANALYSIS_SEED,
      max_tokens: ANALYSIS_MAX_TOKENS,
      json: true,
    });
    if (response.truncated) {
      throw new Error(`The requirement analysis was cut off at the model's output token limit after ${response.usage.completionTokens} tokens, `
        + 'so it is incomplete and was not saved. Raise the output limit (BEDROCK_MAX_TOKENS for Bedrock; Agent 01 requests '
        + `${ANALYSIS_MAX_TOKENS}) or split the requirement document, then run the analysis again.`);
    }
    return response.text;
  }

  private _parseAnalysis(text: string): any {
    let report: any;
    try {
      report = this._repairAndParseJson(text);
    } catch (error: any) {
      this._logger.error('Failed to parse LLM JSON', { response: text, error: error.message });
      throw new Error('LLM did not return valid JSON analysis.');
    }
    report.features = report.features || [];
    report.businessRules = report.businessRules || [];
    report.stateTransitions = report.stateTransitions || [];
    report.integrationPoints = report.integrationPoints || [];
    report.ambiguities = normalizeAmbiguities(report.ambiguities || [], report.features);
    report.totalFeatures = report.features.length;
    report.totalUserStories = report.features.reduce((acc: number, f: any) => acc + (f.userStories?.length || 0), 0);
    return report;
  }

  private _correctionPrompt(structure: string[], schema: string[]): string {
    return [
      ...(structure.length > 0 ? ['Your analysis does not follow the USER STORY IDENTITY rules:', ...structure.map((issue, idx) => `${idx + 1}. ${issue}`), ''] : []),
      ...(schema.length > 0 ? ['Your analysis does not follow the REQUIRED JSON OUTPUT FORMAT:', ...issuesForPrompt(schema).map((issue, idx) => `${idx + 1}. ${issue}`), ''] : []),
      'Return the COMPLETE corrected JSON analysis. Merge the acceptance criteria, business rules, test data values, assumptions',
      'and out-of-scope items of stories that must be combined, remove duplicate criteria, renumber test data sourceRefs and',
      'update ambiguity userStoryIds to the new story ids. Do not add or drop requirements.',
    ].join('\n');
  }

  private _repairAndParseJson(rawText: string): any {
    let cleaned = (rawText || '').trim();

    // Strip markdown code fences if present
    const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (fenceMatch) {
      cleaned = fenceMatch[1].trim();
    } else {
      cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    }

    const firstBrace = cleaned.indexOf('{');
    if (firstBrace !== -1) {
      cleaned = cleaned.slice(firstBrace);
    }

    // Attempt 1: Direct parse
    try {
      return JSON.parse(cleaned);
    } catch (_) {
      // Proceed to repair
    }

    // Attempt 2: Trailing comma removal
    cleaned = cleaned.replace(/,\s*([}\]])/g, '$1');
    try {
      return JSON.parse(cleaned);
    } catch (_) {
      // Proceed to truncation repair
    }

    // No truncation "recovery": closing an unfinished object would silently drop the rest of the analysis.
    return JSON.parse(cleaned);
  }

  private async _parseInput(input: any): Promise<string> {
    const { requirements, format = 'text' } = input;

    if (!requirements) {
      throw new Error('No requirements provided. Please supply requirements using --requirements=<path or text>');
    }

    if (format === 'jira') {
      this._logger.info(`Fetching requirements from Jira issue: ${requirements}`);
      const issue = await jiraClient.getIssue(requirements);
      if (!issue) {
        throw new Error(`Could not fetch Jira issue: ${requirements}`);
      }

      const fields = issue.fields || {};
      const rendered = issue.renderedFields || {};

      // ── Core Fields ──────────────────────────────────────────────────────
      const summary     = fields.summary || '';
      const issueType   = fields.issuetype?.name || 'Story';
      const priority    = fields.priority?.name || 'Medium';
      const status      = fields.status?.name || '';
      const labels      = (fields.labels || []).join(', ');
      const reporter    = fields.reporter?.displayName || '';
      const assignee    = fields.assignee?.displayName || 'Unassigned';

      // ── Description: prefer rendered HTML fallback, then ADF, then raw ──
      let description = '';
      if (rendered.description) {
        // rendered HTML → strip tags to get clean text
        description = rendered.description.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      } else {
        description = this._adfToText(fields.description);
      }

      // ── Acceptance Criteria: auto-discover the correct custom field ───────
      // Try known AC field IDs across common Atlassian configurations.
      const AC_FIELD_CANDIDATES = [
        'customfield_10104', // Acceptance Criteria (most common)
        'customfield_10105', // Acceptance Criteria (alternate)
        'customfield_10101', // fallback
      ];
      let acceptanceCriteria = '';
      for (const fieldId of AC_FIELD_CANDIDATES) {
        const val = fields[fieldId];
        if (val) {
          // rendered version takes priority
          const renderedAC = rendered[fieldId];
          if (renderedAC && typeof renderedAC === 'string') {
            acceptanceCriteria = renderedAC.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          } else {
            acceptanceCriteria = this._adfToText(val);
          }
          this._logger.info(`Acceptance Criteria found in ${fieldId}`);
          break;
        }
      }

      // ── Comments ─────────────────────────────────────────────────────────
      let commentsText = '';
      const comments = fields.comment?.comments || [];
      if (comments.length > 0) {
        commentsText = comments
          .slice(0, 10) // cap at 10 most recent comments to avoid context bloat
          .map((c: any) => {
            const author = c.author?.displayName || 'Unknown';
            const body   = rendered.comment?.comments?.find((rc: any) => rc.id === c.id)?.body
              ? rendered.comment.comments.find((rc: any) => rc.id === c.id).body
                  .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
              : this._adfToText(c.body);
            return `  [${author}]: ${body}`;
          })
          .join('\n');
      }

      // ── Sub-tasks ─────────────────────────────────────────────────────────
      const subtasks = (fields.subtasks || []).map((s: any) =>
        `  - [${s.key}] ${s.fields?.summary || ''} (${s.fields?.status?.name || ''})`
      ).join('\n');

      // ── Attachments ───────────────────────────────────────────────────────
      const attachments = (fields.attachment || []).map((a: any) =>
        `  - ${a.filename} (${a.mimeType}, ${Math.round(a.size / 1024)}KB)`
      ).join('\n');

      // ── Story Points ──────────────────────────────────────────────────────
      const storyPoints = fields.customfield_10016 || 'N/A';

      // ── Assemble full requirements string ─────────────────────────────────
      const parts: string[] = [
        `Jira Issue : ${requirements}`,
        `Issue Type : ${issueType}`,
        `Summary    : ${summary}`,
        `Priority   : ${priority}`,
        `Status     : ${status}`,
        `Reporter   : ${reporter}`,
        `Assignee   : ${assignee}`,
        `Labels     : ${labels || 'None'}`,
        `Story Pts  : ${storyPoints}`,
        '',
        '=== DESCRIPTION ===',
        description || '(No description provided)',
        '',
        '=== ACCEPTANCE CRITERIA ===',
        acceptanceCriteria || '(No acceptance criteria provided)',
      ];

      if (commentsText) {
        parts.push('', '=== COMMENTS ===', commentsText);
      }
      if (subtasks) {
        parts.push('', '=== SUB-TASKS ===', subtasks);
      }
      if (attachments) {
        parts.push('', '=== ATTACHMENTS ===', attachments);
      }

      return parts.join('\n').trim();
    }

    // If format is 'file' or requirements looks like a file path, resolve and read it
    if (typeof requirements === 'string' && (format === 'file' || requirements.endsWith('.md') || requirements.endsWith('.txt') || requirements.startsWith('./') || requirements.startsWith('../'))) {
      const candidates = [
        path.resolve(process.cwd(), requirements),
        path.resolve(process.cwd(), '..', requirements),
        path.resolve(process.cwd(), 'requirements', path.basename(requirements)),
        path.resolve(__dirname, '../../', requirements),
        path.resolve(__dirname, '../../requirements', path.basename(requirements)),
      ];

      for (const candidate of candidates) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          this._logger.info('Requirements file resolved in agent — reading contents', { path: candidate });
          return fs.readFileSync(candidate, 'utf-8');
        }
      }

      if (format === 'file' || requirements.endsWith('.md') || requirements.endsWith('.txt')) {
        throw new Error(`Requirements file not found at "${requirements}". Checked locations:\n  - ${candidates.join('\n  - ')}`);
      }
    }

    return typeof requirements === 'string' ? requirements : JSON.stringify(requirements);
  }

  /**
   * Converts Atlassian Document Format (ADF) JSON to plain text.
   * Handles all standard ADF node types: paragraphs, headings, lists,
   * tables, code blocks, blockquotes, expands, and inline elements.
   * @private
   */
  private _adfToText(adf: any): string {
    if (!adf) return '';
    if (typeof adf === 'string') return adf;

    const lines: string[] = [];
    let currentLine = '';
    let listDepth   = 0;
    let listCounter: number[] = [];

    const flush = () => {
      if (currentLine.trim()) lines.push(currentLine.trim());
      currentLine = '';
    };

    const walk = (node: any, depth: number = 0): void => {
      if (!node || typeof node !== 'object') return;

      switch (node.type) {
        // ── Inline text ──────────────────────────────────────────────────
        case 'text':
          currentLine += node.text || '';
          break;

        case 'hardBreak':
          flush();
          break;

        case 'mention':
          currentLine += `@${node.attrs?.text || node.attrs?.id || 'user'}`;
          break;

        case 'inlineCard':
        case 'blockCard':
          currentLine += node.attrs?.url || node.attrs?.data?.url || '[link]';
          break;

        case 'emoji':
          currentLine += node.attrs?.text || '';
          break;

        // ── Block: Paragraph ────────────────────────────────────────────
        case 'paragraph':
          if (node.content) node.content.forEach((c: any) => walk(c, depth));
          flush();
          break;

        // ── Block: Headings ─────────────────────────────────────────────
        case 'heading': {
          const level = node.attrs?.level || 1;
          const prefix = '#'.repeat(level) + ' ';
          if (node.content) node.content.forEach((c: any) => walk(c, depth));
          currentLine = prefix + currentLine;
          flush();
          lines.push(''); // blank line after heading
          break;
        }

        // ── Block: Bullet List ──────────────────────────────────────────
        case 'bulletList':
          listDepth++;
          listCounter.push(0);
          if (node.content) node.content.forEach((c: any) => walk(c, depth));
          listDepth--;
          listCounter.pop();
          if (listDepth === 0) lines.push('');
          break;

        // ── Block: Ordered List ─────────────────────────────────────────
        case 'orderedList':
          listDepth++;
          listCounter.push(0);
          if (node.content) node.content.forEach((c: any) => walk(c, depth));
          listDepth--;
          listCounter.pop();
          if (listDepth === 0) lines.push('');
          break;

        // ── Block: List Item ────────────────────────────────────────────
        case 'listItem': {
          const indent  = '  '.repeat(Math.max(0, listDepth - 1));
          const isOrdered = listCounter.length > 0;
          if (isOrdered) {
            listCounter[listCounter.length - 1]++;
            currentLine = `${indent}${listCounter[listCounter.length - 1]}. `;
          } else {
            currentLine = `${indent}- `;
          }
          if (node.content) node.content.forEach((c: any) => walk(c, depth));
          flush();
          break;
        }

        // ── Block: Table ────────────────────────────────────────────────
        case 'table':
          lines.push('');
          if (node.content) node.content.forEach((c: any) => walk(c, depth));
          lines.push('');
          break;

        case 'tableRow':
          if (node.content) node.content.forEach((c: any) => walk(c, depth));
          flush();
          break;

        case 'tableHeader':
        case 'tableCell':
          if (node.content) node.content.forEach((c: any) => walk(c, depth));
          currentLine += ' | ';
          break;

        // ── Block: Code Block ───────────────────────────────────────────
        case 'codeBlock':
          flush();
          lines.push('```' + (node.attrs?.language || ''));
          if (node.content) node.content.forEach((c: any) => walk(c, depth));
          flush();
          lines.push('```');
          lines.push('');
          break;

        // ── Block: Blockquote ───────────────────────────────────────────
        case 'blockquote':
          if (node.content) {
            node.content.forEach((c: any) => {
              walk(c, depth);
              if (currentLine.trim()) {
                lines.push('> ' + currentLine.trim());
                currentLine = '';
              }
            });
          }
          break;

        // ── Block: Expand / Details ─────────────────────────────────────
        case 'expand':
        case 'nestedExpand':
          flush();
          lines.push(`[Expand: ${node.attrs?.title || 'Details'}]`);
          if (node.content) node.content.forEach((c: any) => walk(c, depth));
          lines.push('');
          break;

        // ── Block: Rule (horizontal line) ───────────────────────────────
        case 'rule':
          flush();
          lines.push('---');
          break;

        // ── Block: Media / Images ───────────────────────────────────────
        case 'media':
          currentLine += `[${node.attrs?.type || 'media'}: ${node.attrs?.url || node.attrs?.id || ''}]`;
          break;

        case 'mediaSingle':
        case 'mediaGroup':
          if (node.content) node.content.forEach((c: any) => walk(c, depth));
          flush();
          break;

        // ── Document root ───────────────────────────────────────────────
        case 'doc':
        default:
          if (node.content && Array.isArray(node.content)) {
            node.content.forEach((c: any) => walk(c, depth));
          }
          break;
      }
    };

    walk(adf);
    flush(); // flush any remaining buffer

    return lines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n') // collapse excessive blank lines
      .trim();
  }

  private async _clarificationStore(): Promise<ClarificationStore> {
    const { runId } = await stateManager.getFullState();
    return new ClarificationStore(stateManager.getProjectId(), runId);
  }

  /**
   * Marks ambiguities answered in memory or in the clarification store (exact question match after normalisation — never fuzzy).
   */
  private async _autoResolveClarifications(ambiguities: any[], resolved: any[]) {
    const answers = new Map<string, string>();
    (resolved || []).forEach((r: any) => answers.set(normalizeQuestion(r.question), r.answer));
    (await this._clarificationStore()).listResolvedFor(STAGE_ID)
      .filter((c) => c.owningStage === STAGE_ID && c.answer && !isNonAnswer(c.answer))
      .forEach((c) => answers.set(normalizeQuestion(c.question), c.answer as string));
    return ambiguities.map((amb) => {
      const answer = answers.get(normalizeQuestion(amb.question));
      return answer ? { ...amb, resolved: true, resolution: answer } : { ...amb, resolved: false };
    });
  }

  /**
   * Raises open ambiguities as clarifications owned by Agent 01 and marks questions asked about other inputs stale.
   */
  private async _requestClarifications(pending: any[], inputFingerprint: string) {
    const store = await this._clarificationStore();
    pending.forEach((amb) => {
      amb.clarificationId = store.raise(clarificationRequestFor(amb, inputFingerprint)).id;
    });
    const stale = store.markStale({ owningStage: STAGE_ID, subjectHash: inputFingerprint });
    if (pending.length > 0 || stale > 0) {
      this._logger.warn(`${pending.length} ambiguities require human input.`, { staleQuestions: stale });
    }
  }

  private _saveReportToDisk(report: any) {
    const outDir = path.resolve(__dirname, '../../reports/json');
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'requirement-analysis.json'), JSON.stringify(report, null, 2), 'utf-8');
  }

  private _buildApprovalSummary(report: any) {
    return {
      'Project': report.projectName || 'ARIA',
      'Analysis': report.analysisSource === ANALYSIS_SOURCE.REUSED ? 'Reused (requirements unchanged)' : 'Regenerated',
      'Input Fingerprint': String(report.inputFingerprint || '').slice(0, 12),
      'Features': report.totalFeatures,
      'User Stories': report.totalUserStories,
      'Integration Points': (report.integrationPoints || []).length,
      'Ambiguities': report.ambiguitiesPending,
      'Ungrounded Claims': report.ungroundedClaims ?? 0,
    };
  }

  private _buildAgentResult(report: any, warnings: string[], durationMs: number): AgentResult {
    return {
      agentId: STAGE_ID, stageNumber: '01', stageName: STAGE_NAME,
      status: STAGE_STATUS.COMPLETED as any, output: report, clarifications: [], warnings,
      timestamp: new Date().toISOString(), durationMs,
      approvalStatus: 'PENDING'
    };
  }

  private _loadSkill(): string {
    return fs.existsSync(SKILL_PATH) ? fs.readFileSync(SKILL_PATH, 'utf-8') : 'You are a requirements analyst.';
  }

  /**
   * Persists what the analysis LLM was given and how its tokens were counted, for the UI's "Agent input" view and
   * reports/json. Diagnostic only: a failure here is logged and never fails the stage.
   */
  private async _savePromptTrace(input: any, trace: Partial<PromptTraceInput> & { memoryContext?: any }, status: 'COMPLETED' | 'FAILED') {
    try {
      const { memoryContext, ...known } = trace;
      const promptParts = known.promptParts
        ?? (known.originalRequirements && memoryContext
          ? this._buildAnalysisPrompt(known.originalRequirements, input.projectName, memoryContext) : null);
      const report = buildPromptTrace({
        ...known,
        stageId: STAGE_ID,
        status,
        projectName: input.projectName,
        format: input.format || 'text',
        requirementSource: String(input.requirements || ''),
        skillPath: path.relative(path.resolve(__dirname, '../..'), SKILL_PATH),
        skill: this._skill,
        promptParts,
        calls: llmClient.getCallTraces([STAGE_ID, UTILITY_STAGE_ID]),
      });
      await stateManager.setPipelineArtifact('agent01PromptTrace', report);
      const outDir = path.resolve(__dirname, '../../reports/json');
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, PROMPT_TRACE_FILE), JSON.stringify(report, null, 2), 'utf-8');
    } catch (error: any) {
      this._logger.warn('Could not save the Agent 01 prompt trace', { error: error.message });
    }
  }
}

const agent = new RequirementAnalyzerAgent();
export default agent;

if (require.main === module) {
  (async () => {
    const args = process.argv.slice(2);
    const opts: any = {};
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg.startsWith('--')) {
        const [key, val] = arg.slice(2).split('=');
        if (val !== undefined) {
          opts[key] = val;
        } else if (args[i + 1] !== undefined && !args[i + 1].startsWith('--')) {
          opts[key] = args[i + 1];
          i++;
        } else {
          opts[key] = true;
        }
      }
    }

    // The project's AUT profile, base URL and credentials are checked (or the profile scaffolded) before any state is touched.
    await assertPreflight(opts.project || 'default', { requirementText: requirementTextOf(opts.requirements || opts.req) });
    // initialize, not startNewRun: a new run per invocation left an orphan run (and a full set of
    // stage rows) behind on every upload, and duplicate uploads must not create a run at all.
    await stateManager.initialize(opts.project || 'default');
    // This process works on one run from here on, whatever other processes open meanwhile
    await stateManager.pinRun();
    await memoryEngine.initialize(opts.project || 'default');

    const result = await agent.run({
      requirements: opts.requirements || opts.req,
      projectName: opts.project || 'ARIA Test Project',
      format: opts.format || 'text',
      reanalyze: Boolean(opts.reanalyze),
    });

    console.log(`\n✅ Agent 01 complete — Status: ${result.status} | Approval: ${result.approvalStatus}`);
    process.exit(0);
  })().catch(err => {
    // The message and stack only: an error object can carry the request it failed on, credentials included
    console.error('Fatal error in Agent 01 CLI:', err?.stack || err?.message || String(err));
    process.exit(1);
  });
}

