'use strict';

/**
 * @fileoverview Converts validated scenarios into the persisted test case model and computes
 * requirement coverage. Keys are assigned deterministically in feature → story → scenario order.
 */

import { TestCase, TestStep } from '../../../core/types';
import { assignKeys, KeyedTestCase } from './testCaseKeys';
import {
  TC_TYPE, PRIORITY, MIN_TC_BY_RISK, RiskLevel, TYPE_TAGS, isClientErrorStatus,
} from '../constants';
import { NormalizedFeature, NormalizedStory } from '../analysis/normalizeAnalysis';
import { ParsedStep, UncoveredDeclaration } from '../parsers/GherkinToZephyrParser';
import { ValidatedScenario, computeStepsHash } from '../validators/scenarioValidator';
import { CAPABILITY, CapabilityDemand, capabilityTag, storedCapabilities } from '../../../core/capabilities/capabilities';
import { NOT_AUTOMATABLE_DECLARATIONS } from '../constants';

/** Validated scenarios for one story, in generation order. */
export interface StoryScenarios {
  feature: NormalizedFeature;
  story: NormalizedStory;
  scenarios: ValidatedScenario[];
  /** "# UNCOVERED" declarations the model made for the story, when the generation recorded them. */
  declaredUncovered?: UncoveredDeclaration[];
}

/** Coverage of story requirements by generated test cases. */
export interface RequirementCoverage {
  acceptanceCriteria: { covered: number; total: number };
  businessRules: { covered: number; total: number };
  /** "US-01:AC-3" style ids with no covering test case and no reason not to have one. */
  uncovered: string[];
  /**
   * Criteria declared not automatable ("# UNCOVERED AC-N: @code-only"): observable only in code or configuration, so no
   * test case can verify them. Reported apart from the coverage gaps and never a reason to block the gate.
   */
  notAutomatable?: string[];
}

const RISK_TO_PRIORITY: Readonly<Record<RiskLevel, string>> = Object.freeze({
  CRITICAL: PRIORITY.HIGH,
  HIGH: PRIORITY.HIGH,
  MEDIUM: PRIORITY.MEDIUM,
  LOW: PRIORITY.LOW,
});

const ONE_LEVEL_LOWER: Readonly<Record<string, string>> = Object.freeze({
  [PRIORITY.HIGH]: PRIORITY.MEDIUM,
  [PRIORITY.MEDIUM]: PRIORITY.LOW,
  [PRIORITY.LOW]: PRIORITY.LOW,
});

/**
 * Deterministic priority: risk-based, with edge cases one level lower.
 * @param {string} type
 * @param {RiskLevel} riskLevel
 * @returns {string}
 */
export function priorityFor(type: string, riskLevel: RiskLevel): string {
  const base = RISK_TO_PRIORITY[riskLevel] || PRIORITY.MEDIUM;
  return type === TC_TYPE.EDGE ? ONE_LEVEL_LOWER[base] : base;
}

function extractRequestBody(steps: ParsedStep[]): Record<string, any> | any[] | null {
  for (const step of steps) {
    const data = step.testData.trim();
    if (!data.startsWith('{') && !data.startsWith('[')) continue;
    try {
      return JSON.parse(data);
    } catch {
      return null;
    }
  }
  return null;
}

/** The demands behind each @cap-* tag the model wrote: one per capability beyond the DOM, the tag as evidence. */
function capabilityDemandsOf(scenario: ValidatedScenario): CapabilityDemand[] {
  return storedCapabilities(scenario)
    .filter((capability) => capability !== CAPABILITY.UI_DOM)
    .map((capability) => ({ capability, evidence: `@${capabilityTag(capability)}`, source: 'LLM' as const }));
}

function buildPrecondition(scenario: ValidatedScenario, story: NormalizedStory): string {
  const givens = scenario.steps.filter((step) => step.keyword === 'Given').map((step) => step.description);
  if (givens.length > 0) return givens.join('; ');
  return story.assumptions.join('; ') || 'None';
}

function buildTestCase(key: string, feature: NormalizedFeature, story: NormalizedStory, scenario: ValidatedScenario): TestCase {
  const testSteps: TestStep[] = scenario.steps.map((step) => ({
    keyword: step.keyword,
    description: step.description,
    testData: step.testData,
    expectedResult: step.expectedResult,
  }));
  const testCase: TestCase = {
    key,
    name: scenario.title,
    objective: `Verifies ${scenario.requirementRefs.join(', ')}: ${scenario.title}`,
    precondition: buildPrecondition(scenario, story),
    type: scenario.type,
    priority: priorityFor(scenario.type, feature.riskLevel),
    labels: scenario.labels,
    featureId: feature.id,
    userStoryId: story.id,
    requirementRefs: scenario.requirementRefs,
    testSteps,
    hash: computeStepsHash(scenario.type, scenario.steps),
    selected: true,
    capabilities: storedCapabilities(scenario),
    capabilityDemands: capabilityDemandsOf(scenario),
  };
  if (scenario.api) {
    testCase.apiDetails = {
      method: scenario.api.method,
      endpoint: scenario.api.integration.endpoint,
      requestBody: extractRequestBody(scenario.steps),
      expectedStatusCode: scenario.api.statusCode,
    };
  }
  if (scenario.performance) {
    testCase.performanceRef = { scenario: scenario.performance.scenario, targetEndpoint: scenario.performance.integration.endpoint };
  }
  return testCase;
}

/**
 * Builds the test cases of a generation. Each gets a key that names its requirement, and a scenario generated before
 * keeps the key it had (see testCaseKeys).
 * @param {StoryScenarios[]} stories - In feature → story order
 * @param {{ scope?: string, previous?: KeyedTestCase[] }} [keys] - The requirement's key scope and the test cases it
 *   had before. Without them keys are TC-001… in generation order.
 * @returns {TestCase[]}
 */
export function buildTestCases(stories: StoryScenarios[], keys: { scope?: string; previous?: KeyedTestCase[] } = {}): TestCase[] {
  const entries = stories.flatMap(({ feature, story, scenarios }) => scenarios.map((scenario) => ({ feature, story, scenario })));
  const assigned = assignKeys(
    entries.map(({ story, scenario }) => ({
      userStoryId: story.id, type: scenario.type, name: scenario.title, requirementRefs: scenario.requirementRefs,
    })),
    keys.previous || [],
    keys.scope || '',
  );
  return entries.map(({ feature, story, scenario }, idx) => buildTestCase(assigned[idx], feature, story, scenario));
}

/**
 * Feature-level coverage warnings against MIN_TC_BY_RISK. Advisory only — never padded.
 * @param {NormalizedFeature[]} features
 * @param {TestCase[]} testCases
 * @param {ReadonlySet<string>} excludedTypeTags
 * @returns {string[]}
 */
export function buildCoverageWarnings(features: NormalizedFeature[], testCases: TestCase[], excludedTypeTags: ReadonlySet<string>): string[] {
  const warnings: string[] = [];
  for (const feature of features) {
    const featureTCs = testCases.filter((tc) => tc.featureId === feature.id);
    const targets = MIN_TC_BY_RISK[feature.riskLevel];
    for (const [typeTag, target] of Object.entries(targets)) {
      // An API test case asserting a 4xx status verifies negative behaviour, as the per-story minimum counts it.
      const count = featureTCs.filter((tc) => tc.type === TYPE_TAGS[typeTag]
        || (typeTag === 'negative' && tc.type === TC_TYPE.API && isClientErrorStatus(tc.apiDetails?.expectedStatusCode))).length;
      if (count >= target || excludedTypeTags.has(typeTag)) continue;
      warnings.push(`[${feature.id}] ${feature.riskLevel} risk target: ${count}/${target} ${typeTag} test cases `
        + '— not padded; add documented rules/criteria in Agent 01 if more coverage is needed');
    }
  }
  return warnings;
}

/** "US-01:AC-3" ids of the criteria the generation declared not automatable, per story. */
function notAutomatableIds(declared: Array<{ storyId: string; declarations: UncoveredDeclaration[] }>): Set<string> {
  return new Set(declared.flatMap(({ storyId, declarations }) => declarations
    .filter((d) => NOT_AUTOMATABLE_DECLARATIONS.has(d.typeTag))
    .map((d) => `${storyId}:${d.ref}`)));
}

/**
 * Computes how many acceptance criteria and business rules are referenced by test cases. A criterion declared not
 * automatable is counted apart: it is not covered, and it is not a gap either.
 * @param {NormalizedFeature[]} features
 * @param {TestCase[]} testCases
 * @param {Array<{ storyId: string, declarations: UncoveredDeclaration[] }>} [declaredUncovered] - Per-story declarations
 * @returns {RequirementCoverage}
 */
export function computeRequirementCoverage(
  features: NormalizedFeature[],
  testCases: TestCase[],
  declaredUncovered: Array<{ storyId: string; declarations: UncoveredDeclaration[] }> = [],
): RequirementCoverage {
  const covered = new Set(testCases.flatMap((tc) => tc.requirementRefs.map((ref) => `${tc.userStoryId}:${ref}`)));
  const notAutomatable = notAutomatableIds(declaredUncovered);
  const stories = features.flatMap((feature) => feature.userStories);
  const tally = (pick: (story: NormalizedStory) => { id: string }[]) => {
    const ids = stories.flatMap((story) => pick(story).map((item) => `${story.id}:${item.id}`));
    return { ids, covered: ids.filter((id) => covered.has(id)).length };
  };
  const acs = tally((story) => story.acceptanceCriteria);
  const brs = tally((story) => story.businessRules);
  const all = [...acs.ids, ...brs.ids];
  return {
    acceptanceCriteria: { covered: acs.covered, total: acs.ids.length },
    businessRules: { covered: brs.covered, total: brs.ids.length },
    uncovered: all.filter((id) => !covered.has(id) && !notAutomatable.has(id)),
    ...(notAutomatable.size > 0 ? { notAutomatable: all.filter((id) => !covered.has(id) && notAutomatable.has(id)) } : {}),
  };
}
