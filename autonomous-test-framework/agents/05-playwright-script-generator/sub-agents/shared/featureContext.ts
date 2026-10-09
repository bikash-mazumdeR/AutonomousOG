'use strict';

/**
 * @fileoverview Types and helpers shared by the UI, API and K6 sub-agents.
 */

import { ResolvedAutProfile } from '../../../../core/aut/AutProfile';
import { ProjectPaths } from '../../../../core/aut/projectPaths';
import { ChatFn } from '../../types';
import { GenerationMode, TC_OUTCOME } from '../../constants';
import { AutomationTestCase, capabilitiesFor } from '../../contracts/automationTestCase';
import { assessReadiness } from '../../../../core/readiness/readinessRules';
import { MissingItem, READINESS_PHASE, ReadinessContext } from '../../../../core/readiness/readinessTypes';
import { READINESS_RULE } from '../../../../core/readiness/readinessConstants';
import { AUTOMATION_LANE, CAPABILITY } from '../../../../core/capabilities/capabilities';
import { SUPPORTED_CAPABILITIES, laneFor } from '../../capabilities';
import { TestOutcome } from '../../generation/testBodyGenerator';
import { GapFacts, GapOrigin, classifyGaps } from '../../validation/gapClassifier';
import { TraceRecorder } from '../../../../core/llm/stagePromptTrace';
import { AutomationTestCaseResult } from '../../../../core/types';

/** Everything a sub-agent needs to generate one feature. */
export interface FeatureGenerationContext {
  projectSlug: string;
  featureId: string;
  /**
   * File identity of the feature: the bare feature name, e.g. "Profile" (-> Profile.spec.ts, ProfilePage.ts,
   * page-maps/Profile.json), or the requirement-scoped "logout-F-01" when the feature has no usable name.
   * featureId stays the human-facing id.
   */
  featureKey: string;
  sourceReviewId: string | null;
  profile: ResolvedAutProfile;
  paths: ProjectPaths;
  /** The fixture file of this requirement, which its specs import; the project-wide file when none is given. */
  fixtureFile?: string;
  fixtureValues: Record<string, unknown>;
  priorReviewFindings: Array<{ ruleId: string; message: string }>;
  chat: ChatFn;
  maxRetries: number;
  concurrency: number;
  headless: boolean;
  /** Sign in before crawling, so states behind the login form can be discovered. */
  authenticate: boolean;
  logger: any;
  /** Records LLM work units and validation attempts for the prompt trace (optional). */
  trace?: TraceRecorder;
  /** Set on a run that regenerates only the named test cases (--only) and reuses the generated code of the others. */
  scoped?: ScopedRegeneration;
  /** What a human told this stage about each test case (reviewer notes, recorded answers), by tcKey. */
  notesByTcKey?: Map<string, string[]>;
  /** Id of the pipeline run, stamped on what discovery captures; discovery generates one when absent. */
  runId?: string;
  /** Run the discovery auth probe again whatever the age of its record (--reprobe). */
  reprobe?: boolean;
}

/** What a scoped run needs to decide which generated tests it carries over. */
export interface ScopedRegeneration {
  /** Keys of the test cases to regenerate. */
  only: string[];
  /** The previous run's result per test case. */
  previousResults: Map<string, AutomationTestCaseResult>;
  /** Fingerprints the previous run recorded in the manifest, by test case key. */
  previousFingerprints: Map<string, string>;
  /** This run's fingerprint per test case. */
  fingerprints: Map<string, string>;
  /** A round inside one run: results not named by `only` are carried over as they are (see ReuseSource.carryOver). */
  carryOver?: boolean;
}

/** A file to write. */
export interface GeneratedFile {
  path: string;
  content: string;
  kind: 'spec' | 'pom' | 'k6';
}

/** Sub-agent result. */
export interface FeatureGenerationResult {
  outcomes: TestOutcome[];
  files: GeneratedFile[];
  pageMapFile?: string;
  /** Absolute file path containing each GENERATED test. */
  fileByTcKey: Map<string, string>;
  /** Scoped run: one warning per test case that was not named and still had to be regenerated. */
  reuseWarnings?: string[];
}

/**
 * File-name-safe stem. Pass a featureKey, not a bare featureId, for anything written to disk.
 * @param {string} value
 * @returns {string}
 */
export function fileStem(value: string): string {
  return String(value).replace(/[^A-Za-z0-9_-]+/g, '-');
}

/**
 * Readiness context from the AUT profile.
 * @param {GenerationMode} mode
 * @param {ResolvedAutProfile} profile
 * @returns {ReadinessContext}
 */
export function readinessContext(mode: GenerationMode, profile: ResolvedAutProfile): ReadinessContext {
  return {
    mode,
    phase: READINESS_PHASE.GENERATION,
    baseURL: profile.baseURL,
    baseUrlEnv: profile.baseUrlEnv,
    authStrategy: profile.auth.strategy,
    apiAuthHeaderEnv: profile.api?.authHeaderEnv,
    thresholdEnv: profile.performance?.thresholdEnv,
    browsers: profile.browsers,
    // The UNASSERTABLE rule accepts a line about a request, storage, the clock, the viewport, the keyboard or CSS when
    // the harness supports it, instead of parking the test case for wording the harness can assert
    supportedCapabilities: [...SUPPORTED_CAPABILITIES.keys()],
  };
}

/**
 * Credential values the environment holds for this profile; a generated body may never contain one as a literal.
 * @param {ResolvedAutProfile} profile
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Array<{ name: string, value: string }>}
 */
export function credentialSecrets(profile: ResolvedAutProfile, env: NodeJS.ProcessEnv = process.env): Array<{ name: string; value: string }> {
  const names = [...new Set([...Object.values(profile.auth.credentialEnvVars || {}), ...(profile.secretsEnvVars || [])])];
  return names.flatMap((name) => (env[name] ? [{ name, value: env[name] as string }] : []));
}

/**
 * NEEDS_CONTEXT outcome. Every gap leaves with a rule id (and a fix hint where code knows the fix), so its answer is
 * applied to the step it is about instead of becoming a note nobody reads.
 * @param {string} tcKey
 * @param {MissingItem[]} missing
 * @param {GapOrigin} [origin='discovery'] - Who noticed the gaps
 * @param {GapFacts} [facts]
 * @returns {TestOutcome}
 */
export function needsContextOutcome(tcKey: string, missing: MissingItem[], origin: GapOrigin = 'discovery', facts?: GapFacts): TestOutcome {
  return {
    tcKey, status: TC_OUTCOME.NEEDS_CONTEXT, missing: classifyGaps(missing, origin, facts), attempts: 0,
  };
}

/**
 * MANUAL outcome for a test case whose capabilities the harness does not support: routed out, with the reason, and
 * never attempted. Agent 03 routes such test cases before the gate; this is the fallback for artifacts it did not.
 * @param {AutomationTestCase} tc
 * @param {string} reason
 * @returns {TestOutcome}
 */
export function manualOutcome(tc: AutomationTestCase, reason: string): TestOutcome {
  const capabilities = capabilitiesFor(tc);
  const missing: MissingItem[] = [{ kind: 'UNASSERTABLE', ruleId: READINESS_RULE.CAPABILITY_UNSUPPORTED, detail: reason }];
  return {
    tcKey: tc.tcKey, status: TC_OUTCOME.MANUAL, reason, capabilities, missing, attempts: 0,
  };
}

/**
 * Why a test case cannot run in the given mode, by its capabilities: it needs something the harness does not
 * support, or it calls the API directly while being generated as a UI test.
 * @param {AutomationTestCase} tc
 * @param {GenerationMode} mode
 * @returns {string | null} The reason, or null when the lane fits
 */
export function manualRoutingReason(tc: AutomationTestCase, mode: GenerationMode): string | null {
  const capabilities = capabilitiesFor(tc);
  const decision = laneFor(capabilities);
  if (decision.lane === AUTOMATION_LANE.MANUAL) return decision.reason || `Needs ${decision.unsupported.join(', ')}, which the harness does not support`;
  if (mode === 'UI' && capabilities.includes(CAPABILITY.API_DIRECT)) {
    return `Needs ${CAPABILITY.API_DIRECT}: the test case calls the API directly, which a UI test does not do; give it an API type or reword it to what the page shows`;
  }
  return null;
}

/** Reported only when discovery reached the application and verified nothing there. */
export const NO_VERIFIABLE_ELEMENTS = 'Discovery found no verifiable elements in the application.';

/**
 * Why this test case could not be generated.
 *
 * An empty page map almost always has a recorded cause — a navigation timeout, an unreachable host,
 * a step that could not be executed — stored against the test case by discovery. That cause is what
 * gets reported: substituting a generic message made a page-load timeout, a DNS failure and a page
 * that genuinely has nothing to verify indistinguishable, though each calls for a different fix.
 *
 * @param {Map<string, MissingItem[]>} issues - Per test case, as recorded by discovery
 * @param {string} tcKey
 * @returns {MissingItem[]}
 */
export function missingForTestCase(issues: Map<string, MissingItem[]>, tcKey: string): MissingItem[] {
  const recorded = issues.get(tcKey);
  return recorded && recorded.length > 0 ? recorded : [{ kind: 'LOCATOR', detail: NO_VERIFIABLE_ELEMENTS }];
}

/**
 * Environment variables the test case's data bindings read that are not set. Every one of them is reported, for every
 * step, before anything is executed: discovery would otherwise stop at the first value it could not type, and the
 * next unset variable would only surface on the following run.
 * @param {AutomationTestCase} tc
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {MissingItem[]} One gap per variable
 */
export function unsetEnvItems(tc: AutomationTestCase, env: NodeJS.ProcessEnv = process.env): MissingItem[] {
  const unset = new Map<string, string>();
  tc.steps.flatMap((step) => step.data).forEach((binding) => {
    if (binding.envVar && !env[binding.envVar] && !unset.has(binding.envVar)) unset.set(binding.envVar, binding.token);
  });
  return [...unset.entries()].map(([envVar, token]) => ({
    kind: 'AUTH', ruleId: READINESS_RULE.CREDENTIAL_ENV_VAR, subject: envVar, detail: `Environment variable ${envVar} (for ${token}) is not set.`,
  }));
}

/**
 * Splits test cases into ready ones and the outcomes of the others: MANUAL for a test case whose capabilities the
 * harness does not support (checked first — nothing else about it matters), NEEDS_CONTEXT for a readiness gap.
 * @param {AutomationTestCase[]} testCases
 * @param {ResolvedAutProfile} profile
 * @param {GenerationMode} mode
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ ready: AutomationTestCase[], notReady: TestOutcome[] }}
 */
export function splitByReadiness(
  testCases: AutomationTestCase[],
  profile: ResolvedAutProfile,
  mode: GenerationMode,
  env: NodeJS.ProcessEnv = process.env,
): { ready: AutomationTestCase[]; notReady: TestOutcome[] } {
  const ctx = readinessContext(mode, profile);
  const ready: AutomationTestCase[] = [];
  const notReady: TestOutcome[] = [];
  for (const tc of testCases) {
    const manual = manualRoutingReason(tc, mode);
    if (manual) {
      notReady.push(manualOutcome(tc, manual));
      continue;
    }
    const missing = [...assessReadiness(tc, ctx), ...unsetEnvItems(tc, env)];
    if (missing.length === 0) ready.push(tc);
    else notReady.push(needsContextOutcome(tc.tcKey, missing, 'readiness'));
  }
  return { ready, notReady };
}
