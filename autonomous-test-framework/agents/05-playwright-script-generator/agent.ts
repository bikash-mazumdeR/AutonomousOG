'use strict';

/**
 * @fileoverview Agent 05 — Playwright Script Generator (coordinator).
 *
 * Implements APPROVED Agent 03 test cases as automation that passes only when the application genuinely
 * behaves as approved:
 *  - application facts come only from the AUT profile, Agent 04 data bindings and live DOM discovery;
 *  - the LLM writes test bodies only, as JSON with a step→assertion map;
 *  - every body is validated fail-closed (integrity rules, contract membership, value provenance);
 *  - code renders all files deterministically, and every approved test case ends GENERATED,
 *    NEEDS_CONTEXT, BLOCKED or EXCLUDED — nothing is silently dropped or guessed.
 *
 * @module PlaywrightScriptGeneratorAgent
 * @version 4.0.0
 */

import * as fs from 'fs';
import { unapprovedInputReason } from '../../core/pipeline/upstreamApproval';
import * as path from 'path';

import { stateManager, STAGE_STATUS, APPROVAL_STATUS } from '../../core/state-manager/StateManager';
import { memoryEngine } from '../../core/project-memory/MemoryEngine';
import { approvalGate } from '../../core/approval-gate/ApprovalGate';
import { llmClient } from '../../core/llm/LLMClient';
import { Logger } from '../../core/logger/Logger';
import { FRAMEWORK_CONFIG, PIPELINE_STAGES } from '../../config/framework.config';
import {
  isAutomationApproved, reviewExclusionReason, PlaywrightScriptsArtifact, AutomationTestCaseResult,
} from '../../core/types';
import { ClarificationStore } from '../../core/clarifications/ClarificationStore';
import { loadAutProfile, ResolvedAutProfile } from '../../core/aut/AutProfile';
import {
  FRAMEWORK_ROOT, ProjectPaths, projectPaths, requirementFixtureFile, writeActiveProject,
} from '../../core/aut/projectPaths';

import {
  LLM_SETTINGS, NEXT_STAGE, STAGE_ID, STAGE_NAME, STAGE_NUMBER, TC_OUTCOME,
} from './constants';
import { ChatMessage, ChatOptions } from './types';
import {
  AutomationTestCase, FixtureAccumulator, buildAutomationTestCase, modeForType,
} from './contracts/automationTestCase';
import { TestOutcome } from './generation/testBodyGenerator';
import { renderTestTitle } from './rendering/specRenderer';
import {
  ManifestScope, findUnclaimedGeneratedFiles, readManifest, removeSupersededFiles, toRelative, writeManifest,
} from './output/manifest';
import { requirementScope, scopedFeatureKey, toSpecStem, featureStemsOf } from '../../core/aut/requirementScope';
import { writeRequirementFixture } from '../../core/state-manager/FixtureSync';
import { UIScriptGenerator, pageMapFileFor } from './sub-agents/ui-script-generator';
import { APIScriptGenerator } from './sub-agents/api-script-generator';
import { K6ScriptGenerator } from './sub-agents/k6-script-generator';
import { FeatureGenerationContext, FeatureGenerationResult, ScopedRegeneration } from './sub-agents/shared/featureContext';
import { testCaseFingerprint } from './generation/testReuse';
import { writeBackClarifications } from './clarifications/writeBack';
import { buildStagePromptTrace, TraceRecorder } from '../../core/llm/stagePromptTrace';
import { savePromptTrace } from '../../core/state-manager/promptTraceStore';
import { LATEST_PROJECT_SQL } from '../../core/state-manager/projectResolver';
import { KnownSecret, redactValue } from '../../core/aut/knownSecrets';
import {
  agentSecrets, redactMessages, secretBindingsOf, withholdLeakingResults,
} from './secrets/secretGuard';
import { FileSnapshot, runBlockers } from './output/runGuard';
import { statePath } from '../../core/state-manager/statePaths';
import {
  PromptVersion, loadDiscoveryPrompt, loadGenerationPrompt, promptVersion,
} from './sub-agents/shared/generation-utils';
import { inconsistentTwinWarnings } from './output/consistency';

const PROMPT_TRACE_FILE = 'playwright-script-generation-prompt-trace.json';

/** How Agent 05 uses the LLM, shown in the prompt trace. */
const LLM_USAGE_NOTES: readonly string[] = Object.freeze([
  'UI features: during live discovery the LLM plans the actions that carry each test case from one verified page state to the next (one "Navigation plan" call per step range; a rejected plan is retried with the validator errors appended).',
  'Every mode: the LLM writes test bodies as JSON for up to 6 test cases per call. Invalid bodies are retried with their exact validation errors, so a retry re-sends the system prompt and the full request.',
  'Page objects, spec files, fixtures and K6 wrappers are rendered by code — they use no tokens.',
]);

interface ApprovedScope {
  approved: any[];
  excluded: any[];
  rawByKey: Map<string, any>;
  warnings: string[];
}

interface SharedGeneration {
  profile: ResolvedAutProfile;
  paths: ProjectPaths;
  /** Requirement this generation belongs to, e.g. "logout". Scopes file names and file ownership. */
  scope: string;
  /** Explicit file stem from --spec-name, e.g. "Logout" -> Logout.spec.ts, LogoutPage.ts. */
  specStem: string;
  /** Standard file stem per feature id, from the bare feature name, e.g. "F-01" -> "Profile". */
  featureStems: Map<string, string>;
  /** Sign in before discovery, for a requirement whose states sit behind the login form. */
  authenticate: boolean;
  sourceReviewId: string | null;
  fixtureValues: Record<string, unknown>;
  priorReviewFindings: Array<{ ruleId: string; message: string }>;
  /** The prompts this run uses, per mode, so every output can be traced to the prompt that produced it. */
  promptVersions: Record<string, PromptVersion>;
  /** Test cases to regenerate (--only); the generated code of the others is reused. Empty: regenerate everything. */
  only: string[];
  /** What each test case is generated from, by key: its content and the prompt of its mode. */
  fingerprints: Map<string, string>;
  /** This requirement's manifest entry as the previous run left it. */
  previousScope?: ManifestScope;
}

/**
 * The prompts the run's test cases are generated with: one per mode present, plus the discovery planner's for UI.
 * @param {AutomationTestCase[]} testCases
 * @param {string} learningsDir - Project learnings folder
 * @returns {Record<string, PromptVersion>}
 */
function promptVersionsFor(testCases: AutomationTestCase[], learningsDir: string): Record<string, PromptVersion> {
  const modes = [...new Set(testCases.map((tc) => modeForType(tc.type)))].sort();
  const versions: Record<string, PromptVersion> = {};
  modes.forEach((mode) => { versions[mode] = promptVersion(loadGenerationPrompt(mode, learningsDir)); });
  if (modes.includes('UI')) versions.DISCOVERY = promptVersion(loadDiscoveryPrompt(learningsDir));
  return versions;
}

const isApproved = (tc: any) => isAutomationApproved(tc);

/**
 * The test case keys of the --only option: a comma-separated string or a list, trimmed and without repeats.
 * @param {unknown} value
 * @returns {string[]} Empty when the option is absent, which regenerates every test case
 */
export function parseOnlyOption(value: unknown): string[] {
  if (value === undefined || value === null || value === false) return [];
  if (value === true) throw new Error('--only needs the test case keys to regenerate, e.g. --only=TC-004,TC-023.');
  const keys = (Array.isArray(value) ? value : String(value).split(',')).map((key) => String(key).trim()).filter(Boolean);
  return [...new Set(keys)];
}

/**
 * Refuses a scoped run that names a test case it could not regenerate, before anything is started.
 * @param {string[]} only - Keys named by --only
 * @param {any[]} reviewed - Agent 03 test cases
 * @throws {Error} Naming every key that is unknown or not approved for automation
 */
export function assertOnlyKeys(only: string[], reviewed: any[]): void {
  const byKey = new Map(reviewed.map((tc) => [String(tc.key), tc]));
  const unknown = only.filter((key) => !byKey.has(key));
  const notApproved = only.filter((key) => byKey.has(key) && !isApproved(byKey.get(key)));
  if (unknown.length === 0 && notApproved.length === 0) return;
  const approved = reviewed.filter(isApproved).map((tc) => String(tc.key)).sort();
  throw new Error([
    '--only can regenerate approved test cases only.',
    ...(unknown.length > 0 ? [`Unknown: ${unknown.join(', ')}.`] : []),
    ...(notApproved.length > 0 ? [`Not approved for automation: ${notApproved.join(', ')}.`] : []),
    `Approved: ${approved.join(', ') || 'none'}.`,
  ].join(' '));
}

const PLACEHOLDER = /\{\{[a-zA-Z][a-zA-Z0-9]*\}\}/;

/**
 * Attaches Agent 04's resolved test data to the reviewed test cases, one test case at a time. The Agent 03 review stays
 * the source of truth for status and steps; data is taken from Agent 04 only for the same content (matching hash), so a
 * test case held or edited after Agent 04 ran never discards the data of the others.
 * @param {any[]} reviewed - Agent 03 test cases
 * @param {any[]} enriched - Agent 04 enriched test cases
 * @returns {{ testCases: any[], missingData: string[] }} missingData: approved test cases with placeholders but no usable data
 */
export function attachTestData(reviewed: any[], enriched: any[]): { testCases: any[]; missingData: string[] } {
  const enrichedByKey = new Map(enriched.map((tc) => [tc.key, tc]));
  const missingData: string[] = [];
  const testCases = reviewed.map((tc) => {
    const data = enrichedByKey.get(tc.key);
    const sameContent = data && (!tc.hash || !data.hash || data.hash === tc.hash);
    if (sameContent && data.resolvedData) {
      return { ...tc, resolvedData: data.resolvedData, ...(data.dataManifestId ? { dataManifestId: data.dataManifestId } : {}) };
    }
    if (enriched.length > 0 && isApproved(tc) && PLACEHOLDER.test(JSON.stringify(tc.testSteps || []))) missingData.push(tc.key);
    return tc;
  });
  return { testCases, missingData };
}
const byKey = (a: any, b: any) => String(a.key).localeCompare(String(b.key));

/** Where a run's file snapshot is kept until its gate is settled, one per project. */
const snapshotJournalFor = (projectId: string): string => statePath('pending', `agent05-files-${projectPaths(projectId).slug}.json`);

/**
 * @class PlaywrightScriptGeneratorAgent
 */
class PlaywrightScriptGeneratorAgent {
  private _logger: Logger;

  private _ui: UIScriptGenerator;

  private _api: APIScriptGenerator;

  private _k6: K6ScriptGenerator;

  private _trace: TraceRecorder = new TraceRecorder();

  /** Secret values of the project under generation, set at the start of each run. */
  private _secrets: KnownSecret[] = [];

  /** The files this run overwrote or deleted, as they were; put back when the run is rejected or fails. */
  private _snapshot: FileSnapshot | null = null;

  /** The playwrightScripts artifact of the previous run, restored together with its files. */
  private _previousArtifact: PlaywrightScriptsArtifact | null = null;

  constructor() {
    this._logger = new Logger(STAGE_ID);
    this._ui = new UIScriptGenerator();
    this._api = new APIScriptGenerator();
    this._k6 = new K6ScriptGenerator();
  }

  /**
   * Main execution entrypoint.
   * @param {Object} input - Pipeline artifacts (reviewedTestCases, testData, optional projectId/reviewedScripts/playwrightScripts)
   *   and options (specName, authenticate, only: the test case keys to regenerate while the others are reused)
   * @returns {Promise<any>} AgentResult
   */
  async run(input: any): Promise<any> {
    const startMs = Date.now();
    // Checked before the stage is touched: a mistyped key must not leave an approved stage marked as failed
    const only = parseOnlyOption(input.only);
    assertOnlyKeys(only, input.reviewedTestCases?.reviewedZephyrExport?.testCases || []);
    this._logger.stage('START', STAGE_ID);
    try {
      const journal = snapshotJournalFor(input.projectId || (stateManager as any)._projectId || FRAMEWORK_CONFIG.projectId);
      // Before the stage is marked running, which takes its approval back: an approval is what tells this apart
      await this._recoverInterruptedRun(journal);
      await stateManager.markStageRunning(STAGE_ID);
      llmClient.resetStageFallback(STAGE_ID);
      llmClient.clearCallTraces();

      const projectId = input.projectId || (stateManager as any)._projectId || FRAMEWORK_CONFIG.projectId;
      const profile = loadAutProfile(projectId);
      const paths = projectPaths(projectId);
      this._secrets = agentSecrets(profile);
      this._snapshot = new FileSnapshot(journal);
      this._previousArtifact = input.playwrightScripts ?? await stateManager.getPipelineArtifact('playwrightScripts');
      const scope = this._resolveScope(input);
      const fixture = new FixtureAccumulator();
      const bindings = secretBindingsOf(profile);
      const testCases = scope.approved.map((tc) => buildAutomationTestCase(tc, scope.rawByKey.get(tc.key), fixture, bindings));
      const sourceReviewId = input.reviewedTestCases?.reviewId || null;
      // The requirement behind this run. Feature ids restart at F-01 for every requirement document, so
      // the scope is what keeps one requirement's specs, page objects and K6 scripts off another's.
      const analysis = input.analyzedRequirements ?? await stateManager.getPipelineArtifact('analyzedRequirements');
      const promptVersions = promptVersionsFor(testCases, paths.learningsDir);
      const requirement = requirementScope(analysis);
      const shared: SharedGeneration = {
        profile,
        paths,
        scope: requirement,
        specStem: toSpecStem(String(input.specName || '')),
        featureStems: featureStemsOf(analysis),
        authenticate: Boolean(input.authenticate),
        sourceReviewId,
        fixtureValues: fixture.toObject(),
        priorReviewFindings: await this._priorReviewFindings(input, paths, sourceReviewId),
        promptVersions,
        only,
        fingerprints: new Map(testCases.map((tc) => [tc.tcKey, testCaseFingerprint(tc, promptVersions[modeForType(tc.type)]?.fingerprint)])),
        previousScope: readManifest(paths.manifestFile, paths.slug).scopes[requirement],
      };

      this._logger.info('Generating automation for approved test cases', {
        project: paths.slug, requirement: shared.scope, approved: testCases.length, excluded: scope.excluded.length, aut: profile.displayName,
        ...(only.length > 0 ? { only } : {}),
      });
      const results = await this._generateFeatures(testCases, shared);
      const output = this._persistOutputs(results, testCases, scope, shared);
      await this._writeBackClarifications(output, testCases, only.length > 0);
      writeActiveProject(projectId);
      await this._savePromptTrace('COMPLETED', { output, approved: testCases.length });

      const usage = llmClient.getStageUsage(STAGE_ID);
      await stateManager.setPipelineArtifact('playwrightScripts', output);
      await stateManager.markStageCompleted(STAGE_ID, output, usage);
      const durationMs = Date.now() - startMs;
      this._logger.stage('COMPLETE', STAGE_ID, { durationMs, ...this._counts(output) });
      return await this._awaitApproval(output, usage, durationMs);
    } catch (error: any) {
      this._logger.error('Agent execution failed', { error: error.message });
      this._restorePreviousFiles('the run failed');
      await this._savePromptTrace('FAILED', { error: error.message });
      await stateManager.markStageFailed(STAGE_ID, error);
      throw error;
    }
  }

  // ── Scope ────────────────────────────────────────────────────────────────

  /**
   * The approved and excluded test cases, with every secret value replaced by its placeholder first. Stored artifacts
   * may predate upstream redaction, and whatever Agent 05 reads reaches the model, the page map and the specs.
   */
  private _resolveScope(input: any): ApprovedScope {
    const reviewed = redactValue<any[]>(input.reviewedTestCases?.reviewedZephyrExport?.testCases || [], this._secrets);
    const enriched = redactValue<any[]>(input.testData?.enrichedZephyrExport?.testCases || [], this._secrets);
    const reviewedRaw = reviewed.value;
    const { testCases, missingData } = attachTestData(reviewedRaw, enriched.value);
    const redacted = reviewed.replaced + enriched.replaced;
    const warnings = [
      ...(missingData.length > 0
        ? [`Agent 04 test data is missing or outdated for ${missingData.join(', ')}; their data placeholders stay unresolved until Agent 04 is re-run.`]
        : []),
      ...(redacted > 0
        ? [`The stored test cases held secret values in ${redacted} field(s); Agent 05 used their placeholders instead. Re-run Agents 03 and 04 to clean the stored artifacts.`]
        : []),
    ];
    return {
      approved: testCases.filter(isApproved).sort(byKey),
      excluded: testCases.filter((tc) => !isApproved(tc)).sort(byKey),
      rawByKey: new Map(reviewedRaw.map((tc) => [tc.key, tc])),
      warnings,
    };
  }

  private async _priorReviewFindings(input: any, paths: ProjectPaths, sourceReviewId: string | null): Promise<Array<{ ruleId: string; message: string }>> {
    const previousScripts = input.playwrightScripts ?? await stateManager.getPipelineArtifact('playwrightScripts');
    const review = input.reviewedScripts ?? await stateManager.getPipelineArtifact('reviewedScripts');
    if (!review || !sourceReviewId || previousScripts?.sourceReviewId !== sourceReviewId) return [];
    const root = path.resolve(paths.testsRoot);
    const seen = new Set<string>();
    const findings: Array<{ ruleId: string; message: string }> = [];
    for (const fileReview of review.fileReviews || []) {
      if (!path.resolve(String(fileReview.filePath || '')).startsWith(root)) continue;
      for (const finding of fileReview.findings || []) {
        const key = `${finding.ruleId}|${finding.message}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push({ ruleId: String(finding.ruleId), message: String(finding.message) });
      }
    }
    return findings.slice(0, 20);
  }

  // ── Generation ───────────────────────────────────────────────────────────

  /**
   * File stem for one feature of this requirement.
   *
   * --spec-name names the files directly, which is why it drops the feature id when the requirement
   * has a single feature: "Logout" then yields Logout.spec.ts rather than Logout-F-01.spec.ts. With
   * several features the id is kept, because one name cannot address them all. Without the option the
   * bare feature name is used ("Profile Feature" -> Profile.spec.ts, ProfilePage.ts, Profile.json),
   * and the requirement scope only when the feature has no usable name.
   * @param {SharedGeneration} shared
   * @param {string} featureId
   * @param {number} featureCount - Features generated in this run
   * @returns {string}
   * @private
   */
  private _featureKey(shared: SharedGeneration, featureId: string, featureCount: number): string {
    if (shared.specStem) return featureCount === 1 ? shared.specStem : `${shared.specStem}-${featureId}`;
    return shared.featureStems.get(featureId) || scopedFeatureKey(shared.scope, featureId);
  }

  /**
   * What a scoped run (--only) hands the sub-agents so they can carry over the tests that are not named.
   * @returns {ScopedRegeneration | undefined} Undefined on a run that regenerates everything
   * @private
   */
  private _scopedRegeneration(shared: SharedGeneration): ScopedRegeneration | undefined {
    if (shared.only.length === 0) return undefined;
    const recorded = (shared.previousScope?.testCases || []).filter((entry) => entry.fingerprint);
    return {
      only: shared.only,
      previousResults: new Map((this._previousArtifact?.testCases || []).map((result) => [result.tcKey, result])),
      previousFingerprints: new Map(recorded.map((entry) => [entry.tcKey, entry.fingerprint as string])),
      fingerprints: shared.fingerprints,
    };
  }

  private async _generateFeatures(testCases: AutomationTestCase[], shared: SharedGeneration): Promise<FeatureGenerationResult[]> {
    const byFeature = new Map<string, AutomationTestCase[]>();
    testCases.forEach((tc) => byFeature.set(tc.featureId, [...(byFeature.get(tc.featureId) || []), tc]));
    const results: FeatureGenerationResult[] = [];
    const scoped = this._scopedRegeneration(shared);
    this._trace = new TraceRecorder();
    for (const [featureId, featureTestCases] of [...byFeature.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const ctx: FeatureGenerationContext = {
        projectSlug: shared.paths.slug,
        featureId,
        featureKey: this._featureKey(shared, featureId, byFeature.size),
        sourceReviewId: shared.sourceReviewId,
        profile: shared.profile,
        paths: shared.paths,
        fixtureFile: requirementFixtureFile(shared.paths, shared.scope),
        fixtureValues: shared.fixtureValues,
        priorReviewFindings: shared.priorReviewFindings,
        chat: (messages, options) => this._chat(messages, options),
        maxRetries: FRAMEWORK_CONFIG.selfReviewRetries,
        concurrency: Math.max(1, FRAMEWORK_CONFIG.maxThreads),
        headless: FRAMEWORK_CONFIG.playwright.headless,
        authenticate: Boolean(shared.authenticate),
        logger: this._logger,
        trace: this._trace,
        scoped,
      };
      const ofMode = (mode: string) => featureTestCases.filter((tc) => modeForType(tc.type) === mode);
      // Discovery rewrites the page map long before the other files are written; a run that does not stand restores it too
      if (ofMode('UI').length > 0) this._snapshot?.capture([path.resolve(pageMapFileFor(ctx))]);
      // eslint-disable-next-line no-await-in-loop -- features share one discovery browser budget; keep sequential
      if (ofMode('UI').length > 0) results.push(await this._ui.generate(ofMode('UI'), ctx));
      // eslint-disable-next-line no-await-in-loop
      if (ofMode('API').length > 0) results.push(await this._api.generate(ofMode('API'), ctx));
      // eslint-disable-next-line no-await-in-loop
      if (ofMode('K6').length > 0) results.push(await this._k6.generate(ofMode('K6'), ctx));
    }
    return results;
  }

  /** Every model call goes through here, so no message — test case, page state or retry feedback — carries a secret. */
  private async _chat(messages: ChatMessage[], options?: ChatOptions): Promise<string> {
    const response = await llmClient.chat(STAGE_ID, {
      messages: redactMessages(messages, this._secrets), temperature: LLM_SETTINGS.TEMPERATURE, max_tokens: LLM_SETTINGS.MAX_TOKENS, json: options?.json, traceLabel: options?.traceLabel,
    });
    return response.text || '';
  }

  /** Persists every LLM call of this run with its purpose, validation attempts, token usage and cost, for the UI and reports/json. */
  private async _savePromptTrace(status: 'COMPLETED' | 'FAILED', run: { output?: PlaywrightScriptsArtifact; approved?: number; error?: string }): Promise<void> {
    const counts = run.output ? this._counts(run.output) : null;
    await savePromptTrace('agent05PromptTrace', PROMPT_TRACE_FILE, () => buildStagePromptTrace({
      stageId: STAGE_ID,
      stageName: STAGE_NAME,
      status,
      error: run.error,
      projectName: stateManager.getProjectId(),
      overview: {
        'Approved test cases': run.approved ?? '—',
        ...(counts ? { Generated: counts.generated, 'Needs context': counts.needsContext, Blocked: counts.blocked } : {}),
        ...Object.fromEntries(Object.entries(run.output?.promptVersions || {})
          .map(([mode, version]) => [`Prompt ${mode}`, `${version.skillVersion ?? 'unversioned'} · ${version.fingerprint}`])),
      },
      llmUsageNotes: [...LLM_USAGE_NOTES],
      sharedInputs: [],
      groups: this._trace.groups(),
      calls: llmClient.getCallTraces([STAGE_ID]),
      warnings: run.output?.warnings || [],
    }), this._logger);
  }

  // ── Persistence ──────────────────────────────────────────────────────────

  private _toResult(tc: AutomationTestCase, outcome: TestOutcome | undefined, file: string | undefined): AutomationTestCaseResult {
    if (!outcome) return { tcKey: tc.tcKey, status: TC_OUTCOME.BLOCKED, reason: 'No generation outcome was produced.' };
    const result: AutomationTestCaseResult = { tcKey: tc.tcKey, status: outcome.status };
    if (outcome.status === TC_OUTCOME.GENERATED) {
      result.file = file ? toRelative(FRAMEWORK_ROOT, file) : undefined;
      result.testTitle = renderTestTitle(tc);
      result.stepAssertions = outcome.stepAssertions;
      if (outcome.reused) result.reused = true;
      if (outcome.sharedSetup) result.sharedSetup = outcome.sharedSetup;
      if (outcome.provenance) result.provenance = outcome.provenance;
    }
    if (outcome.status === TC_OUTCOME.NEEDS_CONTEXT) result.missing = outcome.missing;
    if (outcome.status === TC_OUTCOME.BLOCKED) result.reason = (outcome.errors || []).slice(0, 5).join(' | ');
    return result;
  }

  /**
   * Retires the files this requirement wrote on its previous run and reports the ones no requirement
   * claims. Only this scope's files are ever deleted: another requirement's generated tests must
   * survive untouched, and files predating scoped ownership are reported rather than removed.
   * @param {SharedGeneration} shared
   * @param {ReadonlySet<string>} keep - Absolute paths written by the current run
   * @private
   */
  private _retireOwnedFiles(shared: SharedGeneration, keep: ReadonlySet<string>) {
    const { paths } = shared;
    const manifest = readManifest(paths.manifestFile, paths.slug);
    const removed = removeSupersededFiles(FRAMEWORK_ROOT, manifest.scopes[shared.scope]?.files || [], keep);
    const claimed = new Set<string>(keep);
    Object.values(manifest.scopes).forEach((entry) => entry.files
      .forEach((relative) => claimed.add(path.resolve(FRAMEWORK_ROOT, relative))));
    const unclaimed = findUnclaimedGeneratedFiles([paths.specsDir, paths.pagesDir, paths.k6Dir], claimed);
    return { removed, unclaimed, manifest };
  }

  /**
   * Records every file this run is about to write or delete — its new files, the files this requirement owns now, the
   * manifest and the fixture — so a rejected or failed run can put them back. The page maps were recorded before
   * discovery rewrote them.
   * @returns {ManifestScope | undefined} This requirement's manifest entry before the run
   * @private
   */
  private _snapshotBeforeWriting(shared: SharedGeneration, files: Array<{ path: string }>): ManifestScope | undefined {
    const { paths } = shared;
    const previous = readManifest(paths.manifestFile, paths.slug).scopes[shared.scope];
    this._snapshot = this._snapshot || new FileSnapshot();
    this._snapshot.capture([
      ...files.map((file) => path.resolve(file.path)),
      ...(previous?.files || []).map((relative) => path.resolve(FRAMEWORK_ROOT, relative)),
      path.resolve(paths.manifestFile),
      path.resolve(requirementFixtureFile(paths, shared.scope)),
    ]);
    return previous;
  }

  /**
   * Deals with a run that died between writing its files and its gate being settled. If the stage was approved all
   * the same (through the UI, after the process was gone) its files stand; otherwise they were never approved and the
   * files the run replaced or deleted are put back before anything else happens.
   * @param {string} journal - The snapshot journal of this project
   * @private
   */
  private async _recoverInterruptedRun(journal: string): Promise<void> {
    if (!FileSnapshot.isPending(journal)) return;
    const stage = await stateManager.get(`stages.${STAGE_ID}`);
    if (stage?.approval === APPROVAL_STATUS.APPROVED) {
      new FileSnapshot(journal).discard();
      return;
    }
    const restored = FileSnapshot.recover(journal);
    this._logger.warn('An earlier run ended before its gate was settled: the files it replaced were put back', {
      files: restored.map((file) => toRelative(FRAMEWORK_ROOT, file)),
    });
  }

  /**
   * Puts back the files the run changed, and the artifact that describes them, when the run must not stand.
   * @param {string} why - For the log
   * @private
   */
  private _restorePreviousFiles(why: string): string[] {
    const restored = this._snapshot?.restore() || [];
    this._snapshot = null;
    if (restored.length > 0) {
      this._logger.warn(`Restored the previous files because ${why}`, { files: restored.map((file) => toRelative(FRAMEWORK_ROOT, file)) });
    }
    return restored;
  }

  /**
   * What a scoped run reused and what it had to regenerate, as warnings for the gate; logs the counts.
   * @returns {string[]} Empty on a run that regenerates everything
   * @private
   */
  private _scopedRunWarnings(results: FeatureGenerationResult[], testCases: AutomationTestCase[], shared: SharedGeneration): string[] {
    if (shared.only.length === 0) return [];
    const couldNotReuse = results.flatMap((result) => result.reuseWarnings || []);
    const reused = results.flatMap((result) => result.outcomes).filter((outcome) => outcome.reused).length;
    const inFull = testCases.filter((tc) => modeForType(tc.type) !== 'UI').map((tc) => tc.tcKey);
    this._logger.info('Scoped regeneration', {
      only: shared.only, regenerated: testCases.length - reused, reused, couldNotReuse: couldNotReuse.length,
    });
    return [
      ...couldNotReuse,
      ...(inFull.length > 0 ? [`--only applies to UI test cases; the API and performance test cases were regenerated in full: ${inFull.join(', ')}`] : []),
    ];
  }

  private _persistOutputs(results: FeatureGenerationResult[], testCases: AutomationTestCase[], scope: ApprovedScope, shared: SharedGeneration): PlaywrightScriptsArtifact {
    const { paths } = shared;
    const withheld = withholdLeakingResults(results, this._secrets);
    const files = results.flatMap((r) => r.files);
    const previous = this._snapshotBeforeWriting(shared, files);
    [paths.specsDir, paths.pagesDir, paths.k6Dir, paths.fixturesDir, paths.pageMapsDir].forEach((dir) => fs.mkdirSync(dir, { recursive: true }));
    // This requirement's own file: the project-wide fixture, which other requirements' specs read, is not written
    writeRequirementFixture(requirementFixtureFile(paths, shared.scope), shared.fixtureValues, paths.fixtureFile);
    files.forEach((file) => fs.writeFileSync(file.path, file.content, 'utf-8'));
    const { removed, unclaimed, manifest } = this._retireOwnedFiles(shared, new Set(files.map((f) => path.resolve(f.path))));

    const outcomes = new Map(results.flatMap((r) => r.outcomes).map((o) => [o.tcKey, o]));
    const fileByTcKey = new Map(results.flatMap((r) => [...r.fileByTcKey.entries()]));
    const testCaseResults: AutomationTestCaseResult[] = [
      ...testCases.map((tc) => this._toResult(tc, outcomes.get(tc.tcKey), fileByTcKey.get(tc.tcKey))),
      ...scope.excluded.map((tc) => ({
        tcKey: String(tc.key), status: TC_OUTCOME.EXCLUDED, reason: reviewExclusionReason(tc),
      })),
    ].sort((a, b) => a.tcKey.localeCompare(b.tcKey));

    const warnings = [
      ...scope.warnings,
      ...this._scopedRunWarnings(results, testCases, shared),
      ...withheld.map((file) => `Not written, it would contain the value of ${file.placeholders.join(', ')}: ${toRelative(FRAMEWORK_ROOT, file.path)}`),
      ...(removed.length > 0 ? [`Removed ${removed.length} superseded ${shared.scope} file(s): ${removed.map((f) => toRelative(FRAMEWORK_ROOT, f)).join(', ')}`] : []),
      ...(unclaimed.length > 0 ? [`${unclaimed.length} generated file(s) belong to no recorded requirement and were left in place; `
        + `delete them once their requirement has been regenerated: ${unclaimed.map((f) => toRelative(FRAMEWORK_ROOT, f)).join(', ')}`] : []),
      ...testCaseResults.filter((r) => r.status === TC_OUTCOME.BLOCKED).map((r) => `${r.tcKey} BLOCKED: ${r.reason}`),
      ...inconsistentTwinWarnings(testCases, testCaseResults),
    ];
    manifest.scopes[shared.scope] = {
      sourceReviewId: shared.sourceReviewId,
      files: files.map((f) => toRelative(FRAMEWORK_ROOT, f.path)),
      testCases: testCaseResults.map(({ tcKey, status, file }) => ({
        tcKey, status, file, ...(shared.fingerprints.has(tcKey) ? { fingerprint: shared.fingerprints.get(tcKey) } : {}),
      })),
      prompts: shared.promptVersions,
    };
    writeManifest(paths.manifestFile, manifest);
    const blockers = runBlockers(previous, testCaseResults);

    return {
      projectSlug: paths.slug,
      sourceReviewId: shared.sourceReviewId,
      specFiles: files.filter((f) => f.kind === 'spec').map((f) => f.path),
      pomFiles: files.filter((f) => f.kind === 'pom').map((f) => f.path),
      k6Files: files.filter((f) => f.kind === 'k6').map((f) => f.path),
      pageMapFiles: [...new Set(results.map((r) => r.pageMapFile).filter((f): f is string => !!f && fs.existsSync(f)))],
      testCases: testCaseResults,
      // Blockers lead the warnings too, because the review UI shows warnings but not the terminal gate's banner
      warnings: [...blockers.map((blocker) => `Blocker: ${blocker}`), ...warnings],
      blockers,
      promptVersions: shared.promptVersions,
    };
  }

  /**
   * Routes NEEDS_CONTEXT gaps back as clarifications to the owning stage and logs why each test case was not generated.
   * @param {PlaywrightScriptsArtifact} output - Annotated in place
   * @param {AutomationTestCase[]} testCases
   * @param {boolean} scoped - The run executed only some test cases against the application (--only)
   */
  private async _writeBackClarifications(output: PlaywrightScriptsArtifact, testCases: AutomationTestCase[], scoped: boolean): Promise<void> {
    const { runId } = await stateManager.getFullState();
    output.clarifications = writeBackClarifications(new ClarificationStore(stateManager.getProjectId(), runId), output.testCases, testCases, { scoped });
    output.testCases
      .filter((result) => result.status === TC_OUTCOME.NEEDS_CONTEXT || result.status === TC_OUTCOME.BLOCKED)
      .forEach((result) => this._logger.warn(`${result.tcKey} ${result.status}: ${result.reason
        || (result.missing || []).map((gap) => `${gap.kind}: ${gap.detail}`).join('; ')}`));
    this._logger.info('Clarifications written back', output.clarifications);
  }

  // ── Approval ─────────────────────────────────────────────────────────────

  private _counts(output: PlaywrightScriptsArtifact): Record<string, number> {
    const count = (status: string) => output.testCases.filter((r) => r.status === status).length;
    return {
      generated: count(TC_OUTCOME.GENERATED),
      needsContext: count(TC_OUTCOME.NEEDS_CONTEXT),
      blocked: count(TC_OUTCOME.BLOCKED),
      excluded: count(TC_OUTCOME.EXCLUDED),
    };
  }

  /**
   * An approved run's files stand. Any other decision — a human rejection, or CI mode rejecting on the run's blockers —
   * puts back the previous files and the artifact that describes them, so the last approved tests stay runnable.
   * @param {string} status - Approval gate status
   * @private
   */
  private async _settleFiles(status: string): Promise<void> {
    if (status === APPROVAL_STATUS.APPROVED) {
      this._snapshot?.discard();
      this._snapshot = null;
      return;
    }
    const restored = this._restorePreviousFiles(`the run was ${String(status).toLowerCase()}`);
    if (restored.length > 0 && this._previousArtifact) await stateManager.setPipelineArtifact('playwrightScripts', this._previousArtifact);
  }

  private async _awaitApproval(output: PlaywrightScriptsArtifact, usage: any, durationMs: number): Promise<any> {
    const counts = this._counts(output);
    const clarifications = output.testCases
      .filter((r) => r.status === TC_OUTCOME.NEEDS_CONTEXT)
      .map((r) => `${r.tcKey} — ${(r.missing || [])
        .map((m) => `${m.kind}: ${m.detail}${m.owningStage ? ` → asked of ${m.owningStage} (${m.clarificationId})` : ''}`).join('; ')}`);
    const agentResult: any = {
      agentId: STAGE_ID,
      stageNumber: STAGE_NUMBER,
      stageName: STAGE_NAME,
      status: STAGE_STATUS.COMPLETED,
      output,
      clarifications,
      warnings: output.warnings,
      durationMs,
      timestamp: new Date().toISOString(),
      approvalStatus: 'PENDING',
      approvalComment: '',
    };
    const gateResult = await approvalGate.waitForApproval({
      stageId: STAGE_ID,
      stageName: STAGE_NAME,
      nextStageName: NEXT_STAGE,
      summary: {
        Project: output.projectSlug,
        'Generated TCs': counts.generated,
        'Needs Context': counts.needsContext,
        Blocked: counts.blocked,
        Excluded: counts.excluded,
        'Clarifications Raised': output.clarifications?.raised ?? 0,
        'Environment Issues': output.clarifications?.environment ?? 0,
        'Spec Files': output.specFiles.length,
        'Page Objects': output.pomFiles.length,
        'K6 Scripts': output.k6Files.length,
        'Page Maps': output.pageMapFiles.length,
      },
      fullOutput: output,
      warnings: output.warnings,
      clarifications,
      usage,
      blockers: output.blockers || [],
    });
    agentResult.approvalStatus = gateResult.status;
    agentResult.approvalComment = gateResult.comment;
    await this._settleFiles(gateResult.status);
    await memoryEngine.recordApprovalFeedback(STAGE_ID, gateResult.status, gateResult.comment, `Generated: ${counts.generated}, Needs context: ${counts.needsContext}, Blocked: ${counts.blocked}`);
    return agentResult;
  }
}

export { PlaywrightScriptGeneratorAgent };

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
    const { stateDb } = require('../../core/state-manager/Database');
    stateDb.initialize();
    const latestRun = stateDb.prepare(LATEST_PROJECT_SQL).get();
    if (latestRun?.project_id) return latestRun.project_id;
  } catch {
    // fall back to configuration
  }
  return FRAMEWORK_CONFIG.projectId;
}

if (require.main === module) {
  (async () => {
    const opts = parseCliArgs(process.argv.slice(2));
    const projectId = resolveProjectId(opts);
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

    const reviewedTestCases = await stateManager.getPipelineArtifact('reviewedTestCases');
    if (!reviewedTestCases) {
      console.error('❌ No reviewed test cases found. Run Agents 02–04 first.');
      process.exit(1);
    }
    const result = await new PlaywrightScriptGeneratorAgent().run({
      projectId,
      // --spec-name=Logout names the generated files Logout.spec.ts / LogoutPage.ts.
      specName: opts['spec-name'],
      // --authenticate signs every test case in; without it, discovery signs in the ones whose precondition needs a session.
      authenticate: Boolean(opts.authenticate),
      // --only=TC-004,TC-023 regenerates those test cases and reuses the generated code of the others.
      only: opts.only,
      reviewedTestCases,
      testData: await stateManager.getPipelineArtifact('testData'),
      reviewedScripts: await stateManager.getPipelineArtifact('reviewedScripts'),
      playwrightScripts: await stateManager.getPipelineArtifact('playwrightScripts'),
    });
    const { output } = result;
    const count = (status: string) => output.testCases.filter((r: any) => r.status === status).length;
    console.log(`\n✅ Agent 05 complete — generated ${count('GENERATED')}, needs context ${count('NEEDS_CONTEXT')}, blocked ${count('BLOCKED')}, excluded ${count('EXCLUDED')}.`);
    console.log('👉 Next Step: Run Agent 06 to review the generated scripts:\n   npm run agent:06\n');
    process.exit(result.approvalStatus === 'APPROVED' ? 0 : 1);
  })().catch((err) => {
    // The message and stack only: an error object can carry the request it failed on, credentials included
    console.error('Fatal error in Agent 05 CLI:', err?.stack || err?.message || String(err));
    process.exit(1);
  });
}
