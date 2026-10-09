/**
 * @fileoverview Unit tests for Agent 02's capability contract: @cap-* tags, the simulated-gateway Given, UNCOVERED
 * declarations for criteria no test can observe, the application-address rule, the built test case fields, the
 * prompt's evidence notes and the eval scorers.
 */

import { normalizeAnalysis } from '../../agents/02-test-case-generator/analysis/normalizeAnalysis';
import { evaluateApiGate, evaluatePerformanceGate } from '../../agents/02-test-case-generator/analysis/requirementGates';
import { parseGherkinScenarios } from '../../agents/02-test-case-generator/parsers/GherkinToZephyrParser';
import { validateStoryScenarios, ScenarioContext } from '../../agents/02-test-case-generator/validators/scenarioValidator';
import { buildTestCases, computeRequirementCoverage } from '../../agents/02-test-case-generator/builders/testCaseBuilder';
import { buildStoryPrompt } from '../../agents/02-test-case-generator/prompts/storyPrompt';
import { buildScenarioTags } from '../../agents/02-test-case-generator/utils';
import { generationBlockers } from '../../agents/02-test-case-generator/generation/gateBlockers';
import { absoluteUrlHitsIn, scoreCapabilityTags } from '../../evals/agent02/scoring';

const analysis = () => ({
  features: [{
    id: 'F-01',
    name: 'Sign-in',
    riskLevel: 'HIGH',
    userStories: [{
      id: 'US-01',
      title: 'Sign in',
      acceptanceCriteria: [
        '[@functional] Valid credentials open the dashboard at /dashboard.',
        '[@error-handling] A 2xx with an empty body shows "Empty response from server".',
        '[@functional] /site/* paths never show the sign-in screen.',
        '[@functional] Clicking "Sign in" sends exactly one POST to /auth/login.',
      ],
      criteriaEvidence: [
        { ref: 'AC-1', tags: ['UI'], observability: 'UI', source: 'DOCUMENT' },
        { ref: 'AC-2', tags: ['UI-SIM'], observability: 'UI_SIMULATED', source: 'DOCUMENT' },
        { ref: 'AC-3', tags: ['CODE'], observability: 'CODE_ONLY', source: 'DOCUMENT' },
        { ref: 'AC-4', tags: ['UI', 'API'], observability: 'UI', source: 'DOCUMENT' },
        { ref: 'BR-1', tags: ['CODE'], observability: 'CODE_ONLY', source: 'DOCUMENT' },
      ],
      businessRules: ['The front end has no attempt limit, CAPTCHA or lockout UI.'],
    }],
  }],
  integrationPoints: [],
  ambiguities: [],
});

function contextFor(extra: Partial<ScenarioContext> = {}): ScenarioContext {
  const [feature] = normalizeAnalysis(analysis()).features;
  const [story] = feature.userStories;
  return {
    feature, story, apiGate: evaluateApiGate(story), performanceGate: evaluatePerformanceGate(story), excludedTypeTags: new Set(['edge']), ...extra,
  };
}

const POSITIVE = `
@positive @ac-1 @smoke @functional
Scenario: Valid credentials open the dashboard
  Given the user is on the sign-in page
  Then the sign-in form is displayed
  When the user signs in with valid credentials
  And with test data "{{validPassword}}"
  Then the URL is /dashboard
`;

const SIMULATED = `
@negative @ac-2 @cap-network-simulate @error-handling
Scenario: An empty 2xx response shows the empty-response banner
  Given the gateway is simulated to answer 200 with an empty body
  Then the sign-in form is displayed
  When the user signs in with valid credentials
  And with test data "{{validPassword}}"
  Then the banner "Empty response from server" is displayed
`;

const OBSERVING = `
@negative @ac-4 @cap-network-observe @functional
Scenario: Signing in sends exactly one login request
  Given the user is on the sign-in page
  Then the sign-in form is displayed
  When the user clicks "Sign in" with both fields filled
  And with test data "{{validPassword}}"
  Then exactly one POST is sent to /auth/login
`;

const COMPLETE = `${POSITIVE}\n${SIMULATED}\n${OBSERVING}\n# UNCOVERED AC-3: @code-only\n# UNCOVERED BR-1: @code-only`;

const validate = (gherkin: string, ctx = contextFor()) => validateStoryScenarios(parseGherkinScenarios(gherkin), ctx);

describe('Agent 02 capabilities — tags and the simulated-gateway contract', () => {
  it('accepts a complete answer: tagged scenarios, the simulated Given and a code-only declaration', () => {
    const result = validate(COMPLETE);
    expect(result.errors).toEqual([]);
    expect(result.scenarios.map((s) => s.capabilities)).toEqual([['UI_DOM'], ['UI_DOM', 'NETWORK_SIMULATE'], ['UI_DOM', 'NETWORK_OBSERVE']]);
    expect(result.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/AC-3 .* not automatable: declared @code-only \(CODE_ONLY\)/)]));
  });

  it('rejects an unknown capability tag and names the valid ones', () => {
    const errors = validate(COMPLETE.replace('@cap-network-observe', '@cap-teleport')).errors.join('\n');
    expect(errors).toMatch(/unknown capability tag\(s\) @cap-teleport — valid capability tags: @cap-network-observe/);
  });

  it('adds @cap-network-simulate for a scenario citing a UI-SIM criterion and notes a missing simulated Given', () => {
    const untagged = validate(COMPLETE.replace('@cap-network-simulate ', ''));
    expect(untagged.errors).toEqual([]);
    expect(untagged.scenarios[1].capabilities).toEqual(['UI_DOM', 'NETWORK_SIMULATE']);
    expect(untagged.warnings.join('\n')).toMatch(/cites AC-2, observed only with a simulated gateway response: tagged @cap-network-simulate/);
    const noGiven = validate(COMPLETE.replace('Given the gateway is simulated to answer 200 with an empty body', 'Given the user is on the sign-in page'));
    expect(noGiven.errors).toEqual([]);
    expect(noGiven.warnings.join('\n')).toMatch(/should open with the Given "Given the gateway is simulated to answer <status> with <body>"/);
  });

  it('adds the capability the wording demands when the tag is missing, and says so', () => {
    const result = validate(COMPLETE.replace('@cap-network-observe ', ''));
    expect(result.errors).toEqual([]);
    expect(result.scenarios[2].capabilities).toEqual(['UI_DOM', 'NETWORK_OBSERVE']);
    expect(result.warnings.join('\n')).toMatch(/its wording needs NETWORK_OBSERVE beyond the page: tagged @cap-network-observe/);
  });

  it('turns a scenario that cites only code-only criteria into an UNCOVERED declaration, and refuses a false declaration', () => {
    const codeOnly = `${COMPLETE.replace('# UNCOVERED AC-3: @code-only', '')}
@positive @ac-3 @functional
Scenario: Public site paths never show the sign-in screen
  Given the user opens /site/home
  Then the landing page is displayed
  When the user views the page
  Then no sign-in form is displayed
`;
    expect(validate(codeOnly).errors.join('\n')).toMatch(/cites only AC-3, which cannot be observed through the application: write "# UNCOVERED AC-3: @code-only"/);
    const missing = validate(COMPLETE.replace('# UNCOVERED AC-3: @code-only', '')).errors.join('\n');
    expect(missing).toMatch(/AC-3 .* is CODE_ONLY — not observable through the application: write "# UNCOVERED AC-3: @code-only"/);
    const falseDeclaration = validate(`${SIMULATED}\n${OBSERVING}\n# UNCOVERED AC-1: @code-only\n# UNCOVERED AC-3: @code-only`).errors.join('\n');
    expect(falseDeclaration).toMatch(/AC-1 .* is declared @code-only but is observable \(UI\)/);
  });

  it('accepts an @unobservable declaration only for a mixed-evidence item', () => {
    const mixed = analysis();
    (mixed.features[0].userStories[0] as any).businessRules.push('The token is valid for 24 hours; a 401 then returns the user to the sign-in screen.');
    (mixed.features[0].userStories[0] as any).criteriaEvidence.push({ ref: 'BR-2', tags: ['UI', 'CODE'], observability: 'UI', source: 'DOCUMENT' });
    const [feature] = normalizeAnalysis(mixed).features;
    const ctx = contextFor({ feature, story: feature.userStories[0] });
    const declared = validate(`${COMPLETE}\n# UNCOVERED BR-2: @unobservable`, ctx);
    expect(declared.errors).toEqual([]);
    expect(declared.warnings.join('\n')).toMatch(/BR-2 .* declared @unobservable: its evidence is partly code-only/);
    const pureUi = validate(`${SIMULATED}\n${OBSERVING}\n# UNCOVERED AC-1: @unobservable\n# UNCOVERED AC-3: @code-only\n# UNCOVERED BR-1: @code-only`, contextFor());
    expect(pureUi.errors.join('\n')).toMatch(/AC-1 .* is declared @unobservable but is observable \(UI\)/);
  });

  it('treats a code-only business rule like a code-only criterion: declared, never covered', () => {
    const missingRule = validate(COMPLETE.replace('\n# UNCOVERED BR-1: @code-only', '')).errors.join('\n');
    expect(missingRule).toMatch(/BR-1 .* is CODE_ONLY — not observable through the application: write "# UNCOVERED BR-1: @code-only"/);
    expect(validate(COMPLETE).errors).toEqual([]);
  });

  it('rejects an absolute address of the application and asks for the path', () => {
    const ctx = contextFor({ autOrigin: 'https://app.example.test' });
    const errors = validate(COMPLETE.replace('Then the URL is /dashboard', 'Then the URL is https://app.example.test/dashboard'), ctx).errors.join('\n');
    expect(errors).toMatch(/writes the application's address https:\/\/app\.example\.test\/dashboard: write the path \(\/dashboard\) instead/);
    expect(validate(COMPLETE.replace('Then the URL is /dashboard', 'Then the URL is https://app.example.test/dashboard')).errors).toEqual([]);
  });
});

describe('Agent 02 capabilities — built test cases, coverage and tags', () => {
  const ctx = contextFor();
  const { scenarios, declaredUncovered } = validate(COMPLETE, ctx);
  const testCases = buildTestCases([{ feature: ctx.feature, story: ctx.story, scenarios }]);

  it('stores capabilities and the demands behind the tags', () => {
    expect(testCases[1].capabilities).toEqual(['UI_DOM', 'NETWORK_SIMULATE']);
    expect(testCases[1].capabilityDemands).toEqual([{ capability: 'NETWORK_SIMULATE', evidence: '@cap-network-simulate', source: 'LLM' }]);
    expect(testCases[0]).toMatchObject({ capabilities: ['UI_DOM'], capabilityDemands: [] });
  });

  it('reports not-automatable criteria apart from the coverage gaps, and the gate ignores them', () => {
    const coverage = computeRequirementCoverage([ctx.feature], testCases, [{ storyId: 'US-01', declarations: declaredUncovered }]);
    expect(coverage).toEqual({
      acceptanceCriteria: { covered: 3, total: 4 }, businessRules: { covered: 0, total: 1 }, uncovered: [], notAutomatable: ['US-01:AC-3', 'US-01:BR-1'],
    });
    expect(generationBlockers(testCases.length, coverage.uncovered, [])).toEqual([]);
    expect(computeRequirementCoverage([ctx.feature], testCases).uncovered).toEqual(['US-01:AC-3', 'US-01:BR-1']);
  });

  it('writes @cap-* and @lane-* tags on feature files', () => {
    expect(buildScenarioTags(testCases[1])).toEqual(['@negative', '@ac-2', '@error-handling', '@cap-network-simulate', '@tc-002']);
    expect(buildScenarioTags({ ...testCases[2], automationLane: 'UI' })).toContain('@lane-ui');
    expect(buildScenarioTags(testCases[0])).toEqual(['@positive', '@ac-1', '@smoke', '@functional', '@tc-001']);
  });
});

describe('Agent 02 capabilities — the prompt', () => {
  it('marks criteria by evidence and states the capability contract', () => {
    const ctx = contextFor();
    const prompt = buildStoryPrompt({
      ...ctx, openAmbiguities: [], stateTransitions: [], memoryContext: {},
    });
    expect(prompt).toMatch(/- AC-2 \[error-handling\] \{evidence: UI-SIM → simulated gateway\}:/);
    expect(prompt).toMatch(/- AC-3 \[functional\] \{evidence: CODE → not observable\}:/);
    expect(prompt).toMatch(/- AC-1 \[functional\]: Valid credentials/);
    expect(prompt).toMatch(/## AUTOMATION CAPABILITIES/);
    expect(prompt).toMatch(/Given the gateway is simulated to answer <status> with <body>/);
    expect(prompt).toMatch(/# UNCOVERED AC-N: @code-only/);
    expect(prompt).toMatch(/Every UI, UI-SIM and API acceptance criterion MUST be covered/);
  });
});

describe('Agent 02 capabilities — eval scorers', () => {
  it('scores capability tags on labelled test cases and absolute application addresses', () => {
    const tcs = [
      { key: 'TC-1', capabilities: ['UI_DOM', 'NETWORK_OBSERVE'] },
      { key: 'TC-2', capabilities: ['UI_DOM'] },
    ];
    const texts = ['exactly one POST is sent to /auth/login', 'the user opens https://app.example.test/login'];
    expect(scoreCapabilityTags(tcs, texts, [
      { ref: 'request-count', capability: 'NETWORK_OBSERVE', all: ['exactly one post'] },
      { ref: 'storage', capability: 'STORAGE_READ', all: ['local storage'] },
    ])).toEqual({ matched: ['request-count'], missed: ['storage'] });
    expect(absoluteUrlHitsIn(texts, 'https://app.example.test')).toEqual(['https://app.example.test/login']);
    expect(absoluteUrlHitsIn(texts, undefined)).toEqual([]);
  });
});
