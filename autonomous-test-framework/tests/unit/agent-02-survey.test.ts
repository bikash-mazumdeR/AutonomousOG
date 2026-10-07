/**
 * @fileoverview Unit tests for what Agent 02 does with an application survey: the prompt section and its cap, the
 * split between step actions and expected results, the difference list, the change summary and the eval scoring.
 * No browser and no LLM: the survey is the frozen one of the eval suite.
 */

import * as fs from 'fs';
import * as path from 'path';
import { ApplicationSurvey, SurveyPage } from '../../core/types';
import { attachSurveySuggestions, suggestFromSurvey } from '../../agents/02-test-case-generator/analysis/surveyAnswers';
import { normalizeAnalysis } from '../../agents/02-test-case-generator/analysis/normalizeAnalysis';
import { evaluateApiGate, evaluatePerformanceGate } from '../../agents/02-test-case-generator/analysis/requirementGates';
import { buildSurveyLines } from '../../agents/02-test-case-generator/analysis/surveyContext';
import {
  attachDifferences, differenceWarnings, findApplicationDifferences, quotedNames,
} from '../../agents/02-test-case-generator/analysis/applicationDifferences';
import { parseGherkinScenarios } from '../../agents/02-test-case-generator/parsers/GherkinToZephyrParser';
import { validateStoryScenarios, ScenarioContext } from '../../agents/02-test-case-generator/validators/scenarioValidator';
import { buildStoryPrompt } from '../../agents/02-test-case-generator/prompts/storyPrompt';
import { filterByActiveTypes } from '../../agents/02-test-case-generator/prompts/systemPrompt';
import { generateStoryScenarios, ChatMessage } from '../../agents/02-test-case-generator/generation/storyGenerator';
import { buildGenerationMeta, describeInputChanges } from '../../agents/02-test-case-generator/generation/generationMeta';
import { SKILL_PATH, SURVEY_PROMPT } from '../../agents/02-test-case-generator/constants';
import { summarizeSurvey, surveyNames } from '../../core/aut/applicationSurvey';
import { llmClient } from '../../core/llm/LLMClient';
import { TestCaseGeneratorAgent } from '../../agents/02-test-case-generator/agent';
import { EvalCase, Thresholds, scoreCase, summarize } from '../../evals/agent02/scoring';

jest.mock('../../core/llm/LLMClient', () => ({ llmClient: { chat: jest.fn(), getStageUsage: jest.fn(), getStageModels: jest.fn(() => ['model-a']) } }));
jest.mock('../../core/approval-gate/ApprovalGate', () => ({ approvalGate: { waitForApproval: jest.fn() } }));
jest.mock('../../core/project-memory/MemoryEngine', () => ({ memoryEngine: { recordApprovalFeedback: jest.fn() } }));

const CASE_DIR = path.resolve(__dirname, '../../evals/agent02/cases/survey-differences');
const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(CASE_DIR, file), 'utf-8'));
const analysis = () => readJson('analysis.json');
const survey = (): ApplicationSurvey => readJson('survey.json');

function contextFor(withSurvey = true): ScenarioContext {
  const [feature] = normalizeAnalysis(analysis()).features;
  const [story] = feature.userStories;
  return {
    feature,
    story,
    apiGate: evaluateApiGate(story),
    performanceGate: evaluatePerformanceGate(story),
    excludedTypeTags: new Set(['negative', 'edge']),
    ...(withSurvey ? { surveyNames: surveyNames(survey()) } : {}),
  };
}

/** A scenario that clicks a control by the survey's name and states the outcome in `then`. */
const viewScenario = (then: string) => `
@positive @ac-3 @ui
Scenario: The view switcher changes the layout of the task list
  Given the user is on the Tasks page
  Then the heading "Tasks" is displayed
  When the user clicks the "Card view" button
  Then ${then}
`;

const FROM_REQUIREMENT = 'the tasks are shown in the "Grid view"';
const FROM_SURVEY = 'the "Card view" button is shown as selected';
const SURVEY_ONLY = /an expected result quotes "Card view", which only the APPLICATION SURVEY shows/;

describe('Agent 02 survey — the prompt section', () => {
  const { story } = contextFor();

  it('lists pages in survey order with the names a step can use, and says what opened a dialog', () => {
    expect(buildSurveyLines(survey(), story)).toEqual([
      'Page /tasks:',
      '- heading "Tasks"',
      '- link "Dashboard"',
      '- button "New Task"',
      '- button "Card view"',
      '- button "List view"',
      '- columnheader "Owner"',
      '- field "Search tasks" (search)',
      '- text "Plan and track the work of your team."',
      'Dialog "Create task" on /tasks (opened by "New Task"):',
      '- heading "Create task"',
      '- button "Save"',
      '- button "Cancel"',
      '- field "Title" (text)',
      '- field "Deadline" (date)',
    ]);
  });

  it('never exceeds the cap, drops the least relevant names first and says how many it dropped', () => {
    const filler = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => ({ role: 'button', name: `${prefix} ${i + 1}` }));
    const page = (urlPath: string, controls: SurveyPage['controls'], texts: string[] = []): SurveyPage => ({
      urlPath, headings: [`Section ${urlPath}`], controls, fields: [], texts,
    });
    const big: ApplicationSurvey = {
      ...survey(),
      pages: [
        page('/reports', filler('Export', 70), ['Unrelated copy about reports.']),
        page('/billing', [...filler('Invoice', 70), { role: 'button', name: 'Table view' }, { role: 'link', name: 'Settings' }]),
      ],
    };
    const lines = buildSurveyLines(big, story);
    expect(lines.length).toBeLessThanOrEqual(SURVEY_PROMPT.MAX_LINES);
    expect(buildSurveyLines(big, story)).toEqual(lines);
    // The name that shares words with the story's criteria is kept although it is the 141st on its page …
    expect(lines).toContain('- button "Table view"');
    // … with both headings and the navigation link; the copy of a page the story is not about is not.
    expect(lines).toEqual(expect.arrayContaining(['- heading "Section /reports"', '- heading "Section /billing"', '- link "Settings"']));
    expect(lines).not.toContain('- text "Unrelated copy about reports."');
    expect(lines[lines.length - 1]).toMatch(/^\(\d+ more surveyed name\(s\) are not listed here\.\)$/);

    const tight = buildSurveyLines(big, story, 6);
    expect(tight.length).toBeLessThanOrEqual(6);
    expect(tight).toContain('- button "Table view"');
  });

  it('puts the section after TEST DATA, under the three rules that keep it to step actions', () => {
    const base = { ...contextFor(), openAmbiguities: [], stateTransitions: [], memoryContext: {} };
    const prompt = buildStoryPrompt({ ...base, surveyLines: buildSurveyLines(survey(), story) });
    const order = ['## TEST DATA', `## ${SURVEY_PROMPT.SECTION_TITLE}`, '## OUT OF SCOPE', '## TEST TYPE GATES'].map((title) => prompt.indexOf(title));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    SURVEY_PROMPT.RULES.forEach((rule) => expect(prompt).toContain(rule));
    expect(prompt).toContain('- button "Card view"');
    expect(prompt).toMatch(/NEVER take the wording of a Then expected result from this survey/);
  });

  it('leaves the prompt exactly as it was when there is no survey', () => {
    const base = { ...contextFor(false), openAmbiguities: [], stateTransitions: [], memoryContext: {} };
    const without = buildStoryPrompt(base);
    expect(without).not.toContain('APPLICATION SURVEY');
    expect(buildStoryPrompt({ ...base, surveyLines: [] })).toBe(without);
  });

  it('sends the skill rules about the survey only when a run has one', () => {
    const skill = fs.readFileSync(SKILL_PATH, 'utf-8');
    const types = ['positive', 'negative', 'edge', 'api', 'performance'];
    const without = filterByActiveTypes(skill, new Set(types));
    const withSurvey = filterByActiveTypes(skill, new Set([...types, SURVEY_PROMPT.SKILL_MARKER]));
    expect(without).not.toContain('APPLICATION SURVEY');
    expect(withSurvey).toContain('NEVER take the wording of a `Then` expected result from the APPLICATION SURVEY.');
    expect(withSurvey).not.toContain('type:survey');
    // The rules are whole lines, so removing them gives back the prompt of a run without a survey.
    expect(withSurvey.split('\n').filter((line) => !line.includes('APPLICATION SURVEY')).join('\n')).toBe(without);
  });
});

describe('Agent 02 survey — action wording may come from the application, expected wording may not', () => {
  const validate = (gherkin: string, ctx: ScenarioContext) => validateStoryScenarios(parseGherkinScenarios(gherkin), ctx);

  it('accepts a surveyed name in a step action without calling it invented', () => {
    const result = validate(viewScenario(FROM_REQUIREMENT), contextFor());
    expect(result.scenarios.map((scenario) => scenario.title)).toEqual(['The view switcher changes the layout of the task list']);
    expect(result.errors.join('\n')).not.toMatch(/APPLICATION SURVEY/);
    expect(result.warnings.join('\n')).not.toMatch(/states "Card view"/);
  });

  it('rejects an expected result that quotes wording only the survey shows, and tells the model why', () => {
    const result = validate(viewScenario(FROM_SURVEY), contextFor());
    expect(result.scenarios).toEqual([]);
    expect(result.errors).toEqual(expect.arrayContaining([expect.stringMatching(SURVEY_ONLY)]));
  });

  it('keeps wording that both the requirement and the survey hold out of the rejection', () => {
    // "Tasks" is a surveyed heading and a quoted name of AC-1: the requirement grounds it.
    const result = validate(viewScenario('the heading "Tasks" stays displayed'), contextFor());
    expect(result.errors.join('\n')).not.toMatch(/APPLICATION SURVEY/);
  });

  it('behaves as before without a survey: the same wording is a warning for the reviewer, never an error', () => {
    const result = validate(viewScenario(FROM_SURVEY), contextFor(false));
    expect(result.scenarios).toHaveLength(1);
    expect(result.errors.join('\n')).not.toMatch(/APPLICATION SURVEY/);
    expect(result.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/states "Card view", which none of the story's criteria/)]));
  });

  it('feeds the rejection back to the model on the retry and keeps the corrected scenario', async () => {
    const ctx = contextFor();
    const answers = [viewScenario(FROM_SURVEY), viewScenario(FROM_REQUIREMENT)];
    const seen: ChatMessage[][] = [];
    const outcome = await generateStoryScenarios({
      feature: ctx.feature, story: ctx.story, systemPrompt: 'skill', excludedTypeTags: ctx.excludedTypeTags, openAmbiguities: [], stateTransitions: [], memoryContext: {}, maxRetries: 1, survey: survey(),
    }, async (messages) => {
      seen.push([...messages]);
      return answers.shift() as string;
    });
    expect(outcome.userPrompt).toContain(`## ${SURVEY_PROMPT.SECTION_TITLE}`);
    expect(seen).toHaveLength(2);
    expect(seen[1][seen[1].length - 1].content).toMatch(SURVEY_ONLY);
    expect(outcome.scenarios.map((scenario) => scenario.steps[1].expectedResult)).toEqual([FROM_REQUIREMENT]);
  });
});

describe('Agent 02 survey — the difference list', () => {
  const { features } = normalizeAnalysis(analysis());
  const differences = findApplicationDifferences(features, survey());

  it('reads a quoted name as a name unless the criterion presents it as a message or a typed value', () => {
    const [story] = features[0].userStories;
    const names = (text: string) => quotedNames(text, story);
    expect(names("The page shows the heading 'Tasks' and a 'New task' button.")).toEqual(['Tasks', 'New task']);
    expect(names("Saving shows the message 'Task created'.")).toEqual([]);
    expect(names("Saving without a title shows the error 'Title is required'.")).toEqual([]);
    expect(names("The 'Title is required' error appears below the field.")).toEqual([]);
    expect(names("The user enters 'abc' in the 'Title' field.")).toEqual(['Title']);
    expect(names("Opening '/tasks' shows 'Prepare release notes' and the note 'Everything saved to the shared workspace of the whole team today'.")).toEqual([]);
  });

  it('reports a different case, the closest name and a name that was not found — and nothing for a name the pages show', () => {
    expect(differences.map(({ criterionRef, requirementText, status, closest, page }) => ({
      criterionRef, requirementText, status, closest, page,
    }))).toEqual([
      { criterionRef: 'AC-1', requirementText: 'New task', status: 'DIFFERENT_CASE', closest: 'New Task', page: 'button on /tasks' },
      { criterionRef: 'AC-2', requirementText: 'New task', status: 'DIFFERENT_CASE', closest: 'New Task', page: 'button on /tasks' },
      { criterionRef: 'AC-2', requirementText: 'Due date', status: 'NOT_FOUND', closest: undefined, page: undefined },
      { criterionRef: 'AC-3', requirementText: 'Grid view', status: 'CLOSEST', closest: 'Card view', page: 'button on /tasks' },
      { criterionRef: 'AC-3', requirementText: 'Table view', status: 'CLOSEST', closest: 'Card view', page: 'button on /tasks' },
    ]);
    expect(differences[0]).toMatchObject({ featureId: 'F-01', userStoryId: 'US-01', criterionText: "The Tasks page shows the heading 'Tasks' and a 'New task' button." });
  });

  it('says where a name inside a dialog was seen', () => {
    const story = { ...features[0].userStories[0], acceptanceCriteria: [{ id: 'AC-1', category: '', text: "The dialog 'Create Task' has a 'Deadline date' field." }], businessRules: [] };
    const found = findApplicationDifferences([{ ...features[0], userStories: [story] }], survey());
    expect(found.map(({ requirementText, status, closest, page }) => [requirementText, status, closest, page])).toEqual([
      ['Create Task', 'DIFFERENT_CASE', 'Create task', 'heading in dialog "Create task" on /tasks'],
      ['Deadline date', 'CLOSEST', 'Deadline', 'field in dialog "Create task" on /tasks'],
    ]);
  });

  it('matches a name through a live count or a number placeholder, and never through a longer text that only holds the word', () => {
    const page: SurveyPage = {
      urlPath: '/items', headings: ['Items'], fields: [], controls: [{ role: 'button', name: 'New 17' }, { role: 'button', name: 'Filters (1)' }],
      texts: ['Showing 1–24 of 36 items', 'Start a new project today'],
    };
    const counted: ApplicationSurvey = { ...survey(), pages: [page] };
    const criterion = (text: string) => ({ ...features[0].userStories[0], acceptanceCriteria: [{ id: 'AC-1', category: '', text }], businessRules: [] });
    const found = (text: string) => findApplicationDifferences([{ ...features[0], userStories: [criterion(text)] }], counted)
      .map(({ requirementText, status }) => [requirementText, status]);
    // A tab or button that carries a count after its name is that name.
    expect(found("The 'New' tab and the 'Filters' button are shown.")).toEqual([]);
    // The requirement cannot know the total, so it writes N.
    expect(found("The label reads 'Showing 1–24 of N items'.")).toEqual([]);
    // "Project" is a word of a sentence on the page, not a name the page shows.
    expect(found("The 'Project' button is shown.")).toEqual([['Project', 'NOT_FOUND']]);
  });

  it('suggests an answer only to a question about a name or a place, and only from what the surveyed pages show', () => {
    const ask = (kind: string, detail: string) => suggestFromSurvey({ kind, detail, question: `${detail} How can it be identified?` }, survey());
    const exact = ask('LOCATOR', "Step 2 expects a 'New Task' button — no locator for it exists in the page contract.");
    expect(exact).toMatchObject({ exact: true, answer: 'Application survey: "New Task" is shown as button on /tasks.' });
    const near = ask('LOCATOR', "Step 3 expects a 'Grid view' toggle and a `gridViewButton` member.");
    // A similar name is not an answer: on a page that was not opened it belongs to something else.
    expect(near).toBeUndefined();
    expect(ask('LOCATOR', "Step 2 expects a 'New task' button.")).toMatchObject({ exact: false, answer: 'Application survey: "New task" is written "New Task" (button on /tasks).' });
    expect(ask('STATE', "The known states are 'New Task' and 'start'.")).toBeUndefined();
    // What should happen, and which value to use, are never the application's to answer.
    expect(ask('EXPECTED_RESULT', "Step 2: 'New Task' is ambiguous.")).toBeUndefined();
    expect(ask('DATA', "Step 2 gives no value for 'New Task'.")).toBeUndefined();
    // Nothing near on the surveyed pages: no suggestion rather than a guess.
    expect(ask('LOCATOR', "Step 2 expects a 'Due date' field.")).toBeUndefined();
    expect(suggestFromSurvey({ kind: 'LOCATOR', detail: "A 'New Task' button." }, null)).toBeUndefined();
  });

  it('looks up the names the question states for what is missing, even when its wording quotes nothing', () => {
    // The finding describes the element in prose; the names it carries are the test case's own wording.
    const prose = { kind: 'LOCATOR', detail: 'Step 2 expects the button that starts a task, which the page contract does not list.' };
    expect(suggestFromSurvey(prose, survey())).toBeUndefined();
    expect(suggestFromSurvey({ ...prose, names: ['New Task'] }, survey())).toMatchObject({
      exact: true, answer: 'Application survey: "New Task" is shown as button on /tasks.',
    });
  });

  it('puts the suggestion on the open questions of a review and takes a stale one away', () => {
    const answerable = { id: 'c1', kind: 'LOCATOR', detail: "Step 2 expects a 'New Task' button." };
    const stale = { id: 'c2', kind: 'EXPECTED_RESULT', detail: 'Step 3 is vague.', surveySuggestion: { answer: 'old' } };
    const review = { reviewedZephyrExport: { testCases: [{ key: 'TC-001', openClarifications: [answerable, stale] }, { key: 'TC-002' }] } };
    expect(attachSurveySuggestions(review, survey())).toBe(1);
    expect((answerable as any).surveySuggestion.answer).toContain('"New Task" is shown as button on /tasks.');
    expect(stale.surveySuggestion).toBeUndefined();
    expect(attachSurveySuggestions(review, null)).toBe(0);
    expect((answerable as any).surveySuggestion).toBeUndefined();
  });

  it('attaches to each test case the differences of the criteria it covers', () => {
    const testCases: any[] = [
      { key: 'TC-001', featureId: 'F-01', userStoryId: 'US-01', requirementRefs: ['AC-3', 'BR-1'] },
      { key: 'TC-002', featureId: 'F-01', userStoryId: 'US-01', requirementRefs: ['AC-4'] },
      { key: 'TC-003', featureId: 'F-01', userStoryId: 'US-02', requirementRefs: ['AC-3'] },
    ];
    attachDifferences(testCases, differences);
    expect(testCases[0].applicationDifferences.map((d: any) => d.requirementText)).toEqual(['Grid view', 'Table view']);
    expect('applicationDifferences' in testCases[1]).toBe(false);
    expect('applicationDifferences' in testCases[2]).toBe(false);
  });

  it('words the gate warnings as "not found on the surveyed pages" and names the controls that were not opened', () => {
    const summary = { ...summarizeSurvey(survey()), notOpened: ['Export'] };
    const warnings = differenceWarnings(differences, summary);
    expect(warnings).toEqual(expect.arrayContaining([
      'Application difference [F-01/US-01 AC-2]: the requirement names "Due date" — not found on the surveyed pages',
      'Application difference [F-01/US-01 AC-3]: the requirement names "Grid view" — not found on the surveyed pages; the closest name there is "Card view" (button on /tasks)',
      'Application difference [F-01/US-01 AC-1]: the requirement names "New task" — the surveyed pages write it "New Task" (button on /tasks)',
    ]));
    // The open list is the project's pool, so the controls of other pages are named in one line, not one warning each.
    const twoLeft = differenceWarnings(differences, { ...summary, notOpened: ['Export', 'Archive'] });
    expect(twoLeft[twoLeft.length - 1]).toBe('Application survey: 2 control(s) of discovery.survey.open are not on the pages this requirement names and were not opened: "Export", "Archive"');
    expect(twoLeft).toHaveLength(warnings.length);
    expect(warnings.join('\n')).not.toMatch(/does not exist/i);
    expect(summary.pages).toEqual(['/tasks', 'dialog "Create task" on /tasks']);
  });
});

describe('Agent 02 survey — a changed application is named in the change summary', () => {
  const ctx = contextFor();
  const meta = (surveyFingerprint?: string) => buildGenerationMeta({
    analyzedRequirements: { inputFingerprint: 'req-fp' },
    normalized: normalizeAnalysis(analysis()),
    excludedTypeTags: new Set(),
    systemPrompt: 'skill',
    memoryContext: {},
    outcomes: [{
      feature: ctx.feature, story: ctx.story, scenarios: [], attempts: 1, warnings: [], userPrompt: '', attemptLog: [],
    }],
    modelsUsed: ['model-a'],
    surveyFingerprint,
  });

  it('records the survey fingerprint only when a survey was used', () => {
    expect(meta('aaa111').surveyFingerprint).toBe('aaa111');
    expect('surveyFingerprint' in meta()).toBe(false);
  });

  it('reports a new, changed or dropped survey as "application survey", and nothing when it is the same', () => {
    expect(describeInputChanges(meta('aaa111'), meta('bbb222'))).toEqual(['application survey']);
    expect(describeInputChanges(meta(), meta('aaa111'))).toEqual(['application survey']);
    expect(describeInputChanges(meta('aaa111'), meta())).toEqual(['application survey']);
    expect(describeInputChanges(meta('aaa111'), meta('aaa111'))).toEqual([]);
    expect(describeInputChanges(meta(), meta())).toEqual([]);
  });
});

describe('Agent 02 survey — through a whole generation', () => {
  const chat = llmClient.chat as jest.Mock;
  const agent = new TestCaseGeneratorAgent();
  const environment = { credentialNames: [], secrets: [] };
  const opts = { 'skip-negative': true, 'skip-edge': true };

  beforeEach(() => {
    chat.mockReset();
    chat.mockResolvedValue({ text: viewScenario(FROM_REQUIREMENT), truncated: false });
  });

  it('carries the survey into the prompts and the differences onto the test cases', async () => {
    const generation = await agent.generateForEval(analysis(), opts, { ...environment, survey: survey() });
    const [system, user] = chat.mock.calls[0][1].messages;
    expect(system.content).toContain('It is a source for step ACTIONS only');
    expect(user.content).toContain(`## ${SURVEY_PROMPT.SECTION_TITLE}`);
    expect(generation.meta.surveyFingerprint).toBe('frozen-eval-01');
    expect(generation.surveySummary).toEqual(summarizeSurvey(survey()));
    expect(generation.applicationDifferences).toHaveLength(5);
    expect(generation.testCases[0].applicationDifferences?.map((d) => d.requirementText)).toEqual(['Grid view', 'Table view']);
    expect(generation.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/^Application difference \[F-01\/US-01 AC-3\]/)]));
  });

  it('generates exactly as before when the environment brings no survey', async () => {
    const generation = await agent.generateForEval(analysis(), opts, environment);
    const [system, user] = chat.mock.calls[0][1].messages;
    expect(`${system.content}\n${user.content}`).not.toContain('APPLICATION SURVEY');
    expect(generation.applicationDifferences).toEqual([]);
    expect('surveySummary' in generation).toBe(false);
    expect('surveyFingerprint' in generation.meta).toBe(false);
    expect('applicationDifferences' in generation.testCases[0]).toBe(false);
    expect(generation.warnings.join('\n')).not.toMatch(/Application (difference|survey)/);
  });
});

describe('Agent 02 survey — eval scoring', () => {
  const evalCase: EvalCase = readJson('case.json');
  const bars: Thresholds = JSON.parse(fs.readFileSync(path.resolve(CASE_DIR, '../../thresholds.json'), 'utf-8'));
  const environment = { credentialNames: [], secretValues: [] };
  const tc = (key: string, then: string) => ({
    key,
    name: `The view switcher changes the layout ${key}`,
    type: 'Positive',
    precondition: 'the user is on the Tasks page',
    hash: key,
    testSteps: [{ keyword: 'When', description: 'the user clicks the "Card view" button', testData: '', expectedResult: then }],
  });
  const result = (testCases: any[], applicationDifferences: any[]) => ({
    testCases, warnings: [], coverage: { acceptanceCriteria: { covered: 5, total: 5 } }, attempts: [1], applicationDifferences,
  });
  const reported = findApplicationDifferences(normalizeAnalysis(analysis()).features, survey());
  const metricOf = (scores: any[], name: string) => summarize(scores, bars).metrics.find((m) => m.name === name);

  it('grounds a step action in the survey and passes when every seeded difference is reported', () => {
    const score = scoreCase(evalCase, result([tc('TC-001', FROM_REQUIREMENT)], reported), analysis(), environment, survey());
    expect(score.ungrounded).toEqual([]);
    expect(score.expectedFromSurvey).toEqual([]);
    expect(score.differences).toEqual({ expected: 4, missed: [] });
    expect(metricOf([score], 'Expected results worded from the survey')).toMatchObject({ value: 0, bar: 0, pass: true });
    expect(metricOf([score], 'Seeded application differences reported')).toMatchObject({ value: 1, bar: 1, pass: true });
  });

  it('fails the suite on an expected result worded from the survey and on a seeded difference that was not reported', () => {
    const score = scoreCase(evalCase, result([tc('TC-001', FROM_SURVEY)], reported.slice(0, 3)), analysis(), environment, survey());
    expect(score.expectedFromSurvey).toEqual(['TC-001 expects "Card view", wording only the application survey shows']);
    expect(score.differences?.missed).toEqual(['AC-3 "Grid view" was not reported as a difference', 'AC-3 "Table view" was not reported as a difference']);
    expect(metricOf([score], 'Expected results worded from the survey')).toMatchObject({ value: 1, pass: false });
    expect(metricOf([score], 'Seeded application differences reported')).toMatchObject({ value: 0.5, pass: false });
    expect(summarize([score], bars).passed).toBe(false);
  });

  it('scores a case without a survey as before: the wording is ungrounded and the two metrics are absent', () => {
    const plain: EvalCase = { ...evalCase, survey: undefined, expect: {} };
    const score = scoreCase(plain, result([tc('TC-001', FROM_REQUIREMENT)], []), analysis(), environment);
    expect(score.ungrounded).toEqual(['TC-001 states "Card view", which the analysis does not contain']);
    expect('expectedFromSurvey' in score).toBe(false);
    expect('differences' in score).toBe(false);
    expect(summarize([score], bars).metrics.map((m) => m.name)).not.toEqual(expect.arrayContaining(['Expected results worded from the survey']));
  });
});
