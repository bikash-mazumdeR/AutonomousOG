/**
 * @fileoverview Scoped Agent 05 re-run after answers: which test cases are selected, how the selection is persisted
 * and guarded, the debounced scheduler (with an injected starter, nothing spawned), the generatable-fix feedback
 * loop's selection and limits, and the halt banner's resume command. Real SQLite for the clarification store.
 */

import * as fs from 'fs';
import { stateDb } from '../../core/state-manager/Database';
import { stateManager } from '../../core/state-manager/StateManager';
import { projectPaths } from '../../core/aut/projectPaths';
import { ClarificationStore } from '../../core/clarifications/ClarificationStore';
import {
  AGENT05_STAGE_ID, AUTO_RERUN_ENV, autoRerunBlocker, autoRerunEnabled, pendingAgent05Keys, rerunRecord, scopedResumeCommand,
} from '../../core/pipeline/answerRerun';
import {
  AUTO_FILL_NOTE, DEFAULT_FEEDBACK_ROUNDS, FEEDBACK_ROUNDS_ENV, applyGeneratableFixes, describeAutoFixes, feedbackRounds, openGeneratableFixes,
} from '../../core/pipeline/agent05Feedback';
import { scheduleScopedAgent05Run } from '../../ui/agentServerKit';
import { Logger } from '../../core/logger/Logger';

// The UI kit opens the memory engine, which opens the LLM client; neither is exercised here
jest.mock('p-retry', () => ({ __esModule: true, default: jest.fn(), AbortError: class extends Error {} }), { virtual: true });
jest.mock('../../core/llm/LLMClient', () => ({ llmClient: { chat: jest.fn(), getStageUsage: jest.fn(), getCallTraces: jest.fn(() => []) } }));
jest.mock('../../core/project-memory/MemoryEngine', () => ({ memoryEngine: { initialize: jest.fn(async () => undefined), getContextForStage: jest.fn(async () => ({ improvementRules: [] })), addImprovementRule: jest.fn(async () => undefined), recordApprovalFeedback: jest.fn(async () => undefined) } }));

const PROJECT = `test-unit-rerun-${Date.now()}`;
const STAGE_03 = '03-test-case-reviewer';

afterAll(() => {
  stateDb.prepare('DELETE FROM project_clarifications WHERE project_id LIKE ?').run(`${PROJECT}%`);
});

const tc = (key: string, extra: Record<string, unknown> = {}) => ({ key, reviewStatus: 'PASSED', selected: true, ...extra });
const review = (...testCases: any[]) => ({ reviewedZephyrExport: { testCases } });
const scripts = (results: Array<[string, string]>) => ({ testCases: results.map(([tcKey, status]) => ({ tcKey, status })) });

function ask(store: ClarificationStore, tcKey: string, ruleId = 'LOCATOR_NOT_FOUND', context: Record<string, unknown> = {}) {
  return store.raise({
    sourceStage: AGENT05_STAGE_ID, owningStage: STAGE_03, kind: 'LOCATOR', ruleId, tcKey, stepIndex: 1, question: `Q ${tcKey}`, context,
  });
}

describe('pendingAgent05Keys', () => {
  it('selects approved test cases whose Agent 05 questions were answered, not generated ones that are still current', () => {
    const store = new ClarificationStore(`${PROJECT}-a`);
    const answered = ask(store, 'TC-001');
    const applied = ask(store, 'TC-002');
    const stillOpen = ask(store, 'TC-003');
    const resolvedByChange = ask(store, 'TC-004');
    const answeredButHeld = ask(store, 'TC-005');
    const current = ask(store, 'TC-006');
    const dismissed = ask(store, 'TC-007');
    store.answer(answered.id, 'the user clicks "Log out"', 'qa');
    store.answer(applied.id, 'x', 'qa');
    store.markApplied(applied.id);
    store.resolveMissing({ sourceStage: AGENT05_STAGE_ID, tcKey: 'TC-004', firingKeys: [] });
    store.answer(answeredButHeld.id, 'x', 'qa');
    store.answer(current.id, 'x', 'qa');
    store.dismiss(dismissed.id, 'n/a', 'qa');
    void stillOpen;

    const reviewed = review(tc('TC-001'), tc('TC-002'), tc('TC-003'), tc('TC-004'), tc('TC-005', { reviewStatus: 'HELD' }), tc('TC-006'), tc('TC-007'));
    const generated = scripts([['TC-001', 'NEEDS_CONTEXT'], ['TC-002', 'BLOCKED'], ['TC-004', 'NEEDS_CONTEXT'], ['TC-006', 'GENERATED']]);
    // TC-006 was generated after its answer: the generated test is current
    const generatedAt = new Date(Date.now() + 60000).toISOString();
    expect(pendingAgent05Keys(store, reviewed, generated, { generatedAt })).toEqual(['TC-001', 'TC-002', 'TC-004']);
    // Without a generation time, a GENERATED test with a later answer is regenerated
    expect(pendingAgent05Keys(store, reviewed, generated)).toEqual(['TC-001', 'TC-002', 'TC-004', 'TC-006']);
    // Before any generation, every answered question counts
    expect(pendingAgent05Keys(store, reviewed, null)).toEqual(['TC-001', 'TC-002', 'TC-004', 'TC-006']);
  });

  it('selects a test case a human edited after Agent 05 asked about it', () => {
    const store = new ClarificationStore(`${PROJECT}-b`);
    ask(store, 'TC-010');
    ask(store, 'TC-011');
    const before = new Date(Date.now() - 60000).toISOString();
    const after = new Date(Date.now() + 60000).toISOString();
    const reviewed = review(
      tc('TC-010', { humanEdit: { fields: ['testSteps'], editedBy: 'qa', editedAt: after } }),
      tc('TC-011', { humanEdit: { fields: ['testSteps'], editedBy: 'qa', editedAt: before } }),
      tc('TC-012', { humanEdit: { fields: ['testSteps'], editedBy: 'qa', editedAt: after } }),
    );
    const generated = scripts([['TC-010', 'GENERATED'], ['TC-011', 'GENERATED'], ['TC-012', 'GENERATED']]);
    expect(pendingAgent05Keys(store, reviewed, generated, { generatedAt: new Date().toISOString() })).toEqual(['TC-010']);
  });

  it('persists a sorted selection or nothing', () => {
    expect(rerunRecord(['TC-002', 'TC-001', 'TC-002'], new Date('2026-10-09T10:00:00Z'))).toEqual({ keys: ['TC-001', 'TC-002'], requestedAt: '2026-10-09T10:00:00.000Z' });
    expect(rerunRecord([])).toBeNull();
  });
});

describe('Automatic re-run guard', () => {
  const approved = { [STAGE_03]: { approval: 'APPROVED' }, [AGENT05_STAGE_ID]: { status: 'COMPLETED' } };

  it('is on unless ARIA_AUTO_RERUN_05 is "false"', () => {
    expect(autoRerunEnabled({})).toBe(true);
    expect(autoRerunEnabled({ [AUTO_RERUN_ENV]: 'false' })).toBe(false);
    expect(autoRerunEnabled({ [AUTO_RERUN_ENV]: 'FALSE ' })).toBe(false);
    expect(autoRerunEnabled({ [AUTO_RERUN_ENV]: 'true' })).toBe(true);
  });

  it('needs the review approved and no Agent 05 run in flight', () => {
    expect(autoRerunBlocker(approved, {})).toBeNull();
    expect(autoRerunBlocker({ ...approved, [STAGE_03]: { approval: 'PENDING' } }, {})).toMatch(/review has not been approved/);
    expect(autoRerunBlocker({ ...approved, [AGENT05_STAGE_ID]: { status: 'RUNNING' } }, {})).toMatch(/already running/);
    expect(autoRerunBlocker(approved, { [AUTO_RERUN_ENV]: 'false' })).toMatch(/ARIA_AUTO_RERUN_05/);
    expect(autoRerunBlocker({}, {})).toMatch(/review has not been approved/);
  });

  it('tells the operator the scoped resume command at a halt', () => {
    expect(scopedResumeCommand({ keys: ['TC-003', 'TC-016'], requestedAt: 'x' }, ' --project=p')).toBe('npm run pipeline:start -- --project=p --startFrom=05-playwright-script-generator --only=TC-003,TC-016');
    expect(scopedResumeCommand(null, '')).toBeNull();
    expect(scopedResumeCommand({ keys: [], requestedAt: 'x' }, '')).toBeNull();
  });
});

describe('Debounced scheduler', () => {
  const logger = new Logger('test');

  it('merges keys scheduled within the window into one start, and validates keys', async () => {
    const started: string[][] = [];
    const start = async (keys: string[]) => { started.push(keys); };
    const first = scheduleScopedAgent05Run(['TC-002'], logger, { debounceMs: 20, start });
    const second = scheduleScopedAgent05Run(['TC-001', 'TC-002'], logger, { debounceMs: 20, start });
    expect(first?.keys).toEqual(['TC-002']);
    expect(second?.keys).toEqual(['TC-001', 'TC-002']);
    expect(scheduleScopedAgent05Run([], logger, { debounceMs: 20, start })).toBeNull();
    expect(scheduleScopedAgent05Run(['bad key'], logger, { debounceMs: 20, start })).toBeNull();
    await new Promise((resolve) => { setTimeout(resolve, 80); });
    expect(started).toEqual([['TC-001', 'TC-002']]);
  });

  it('can be cancelled before it fires', async () => {
    const started: string[][] = [];
    const handle = scheduleScopedAgent05Run(['TC-009'], logger, { debounceMs: 20, start: async (keys) => { started.push(keys); } });
    handle?.cancel();
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    expect(started).toEqual([]);
  });
});

describe('Generatable fix feedback', () => {
  it('reads the rounds from the environment with a default of 2', () => {
    expect(feedbackRounds({})).toBe(DEFAULT_FEEDBACK_ROUNDS);
    expect(feedbackRounds({ [FEEDBACK_ROUNDS_ENV]: '0' })).toBe(0);
    expect(feedbackRounds({ [FEEDBACK_ROUNDS_ENV]: '3' })).toBe(3);
    expect(feedbackRounds({ [FEEDBACK_ROUNDS_ENV]: 'many' })).toBe(DEFAULT_FEEDBACK_ROUNDS);
  });

  it('lists only open Agent 05 questions whose fix hint is generatable, with the affected test cases', () => {
    const store = new ClarificationStore(`${PROJECT}-c`);
    ask(store, 'TC-006', 'DATA_VALUE_MISSING', {
      fixHint: { kind: 'DATA', binding: '{{invalidPassword}}', generatable: true, source: 'agent04', affectedTcKeys: ['TC-032'] }, affectedTcKeys: ['TC-007'],
    });
    ask(store, 'TC-036', 'FIXTURE_SEMANTIC_MISMATCH', { fixHint: { kind: 'DATA', binding: 'protectedSubPageUrl', generatable: true, source: 'discovery', value: '/dashboard' } });
    ask(store, 'TC-021', 'LOCATOR_NOT_FOUND', { fixHint: { kind: 'LOCATOR', generatable: false, suggestion: 'add an extraLocator' } });
    ask(store, 'TC-022', 'DATA_VALUE_MISSING', { fixHint: { kind: 'DATA', binding: 'not a {{token', generatable: true } });
    const closed = ask(store, 'TC-023', 'DATA_VALUE_MISSING', { fixHint: { kind: 'DATA', binding: '{{x}}', generatable: true } });
    store.markManual(closed.id, 'qa');
    expect(openGeneratableFixes(store)).toEqual([
      expect.objectContaining({ tcKey: 'TC-006', name: 'invalidPassword', source: 'agent04', value: undefined, affectedTcKeys: ['TC-006', 'TC-032', 'TC-007'] }),
      expect.objectContaining({ tcKey: 'TC-036', name: 'protectedSubPageUrl', source: 'discovery', value: '/dashboard', affectedTcKeys: ['TC-036'] }),
    ]);
  });
});

describe('applyGeneratableFixes — a discovery value closes the gap through Agent 04\'s edit path', () => {
  const FIX_PROJECT = `${PROJECT}-fix`;

  afterAll(() => {
    fs.rmSync(projectPaths(FIX_PROJECT).testsRoot, { recursive: true, force: true });
  });

  it('writes the value, notes where it came from, marks the question applied and names the test case to regenerate', async () => {
    await stateManager.initialize(FIX_PROJECT);
    const { runId } = await stateManager.getFullState();
    const step = { keyword: 'When', description: 'the user opens the protected page', testData: '{{protectedSubPageUrl}}', expectedResult: 'the sign-in page is displayed at /login' };
    const reviewed = { reviewId: 'r1', reviewedZephyrExport: { testCases: [{ key: 'TC-036', name: 'Protected page', type: 'Negative', hash: 'h36', reviewStatus: 'PASSED', selected: true, testSteps: [step] }] } };
    const unresolved = { value: '{{UNRESOLVED:protectedSubPageUrl}}', type: 'unknown', sensitive: false, source: 'unresolved', note: 'asked' };
    const testData = {
      manifest: {
        perTCData: { 'TC-036': { tcKey: 'TC-036', tcHash: 'h36', inputs: { '{{protectedSubPageUrl}}': unresolved }, unresolved: ['{{protectedSubPageUrl}}'] } },
        resolvedCount: 0, unresolvedCount: 1, unresolvedPlaceholders: [{ tcKey: 'TC-036', placeholder: '{{protectedSubPageUrl}}' }], sensitiveDataVault: { refs: [] },
      },
      enrichedZephyrExport: { testCases: [{ ...reviewed.reviewedZephyrExport.testCases[0] }] },
    };
    await stateManager.setPipelineArtifact('reviewedTestCases', reviewed as any);
    await stateManager.setPipelineArtifact('testData', testData as any);
    const store = new ClarificationStore(FIX_PROJECT, runId);
    const gap = ask(store, 'TC-036', 'FIXTURE_SEMANTIC_MISMATCH', {
      fixHint: { kind: 'DATA', binding: '{{protectedSubPageUrl}}', generatable: true, source: 'discovery', value: '/dashboard' },
    });
    const untouched = ask(store, 'TC-021', 'LOCATOR_NOT_FOUND');

    const outcome = await applyGeneratableFixes(FIX_PROJECT, runId, { store });
    expect(outcome.affectedTcKeys).toEqual(['TC-036']);
    expect(outcome.applied.map((fix) => fix.clarificationId)).toEqual([gap.id]);
    expect(outcome.skipped).toEqual([]);
    expect(store.get(gap.id)).toMatchObject({ status: 'APPLIED', answer: '/dashboard', context: { autoFilled: { value: '/dashboard', source: 'discovery', note: AUTO_FILL_NOTE.discovery } } });
    expect(store.get(untouched.id)?.status).toBe('OPEN');

    const stored = await stateManager.getPipelineArtifact('testData');
    expect(stored.manifest.perTCData['TC-036'].inputs['{{protectedSubPageUrl}}']).toMatchObject({ value: '/dashboard', source: 'user_override', note: AUTO_FILL_NOTE.discovery });
    expect(stored.manifest.unresolvedCount).toBe(0);
    expect(stored.enrichedZephyrExport.testCases[0].testSteps[0].testData).toBe('/dashboard');
    expect(JSON.parse(fs.readFileSync(projectPaths(FIX_PROJECT).fixtureFile, 'utf-8'))).toMatchObject({ TC036_protectedSubPageUrl: '/dashboard' });
    expect(describeAutoFixes([outcome])).toEqual(['[AUTO-FIXED round 1] {{protectedSubPageUrl}} auto-filled from the application for TC-036; regenerated']);

    // A second round finds nothing left to fix
    expect((await applyGeneratableFixes(FIX_PROJECT, runId, { store })).affectedTcKeys).toEqual([]);
  });
});
