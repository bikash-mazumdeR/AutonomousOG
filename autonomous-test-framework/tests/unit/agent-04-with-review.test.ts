/**
 * @fileoverview Test data has no stage of its own: it is resolved with the review. Resolving it stores the artifact
 * the script generator reads, touches no stage, opens no gate and leaves the project-wide fixture file alone.
 */

import * as fs from 'fs';
import { PIPELINE_STAGES } from '../../config/framework.config';
import { projectPaths } from '../../core/aut/projectPaths';
import { stateManager } from '../../core/state-manager/StateManager';
import { refreshTestData } from '../../agents/04-test-data-generator/agent';

jest.mock('p-retry', () => ({ __esModule: true, default: jest.fn(), AbortError: class extends Error {} }), { virtual: true });
jest.mock('../../core/llm/LLMClient', () => ({ llmClient: { chat: jest.fn(), getStageUsage: jest.fn(), getCallTraces: jest.fn(() => []) } }));
jest.mock('../../core/project-memory/MemoryEngine', () => ({
  memoryEngine: {
    getContextForStage: jest.fn(async () => ({ improvementRules: [], resolvedClarifications: [] })),
    getFullMemory: jest.fn(async () => ({ globalLearnings: { testDataPatterns: {} } })),
    recordTestDataPattern: jest.fn(async () => undefined),
    addImprovementRule: jest.fn(async () => undefined),
  },
}));
jest.mock('../../core/approval-gate/ApprovalGate', () => ({ approvalGate: { waitForApproval: jest.fn() } }));

const PROJECT = `test-unit-data-${Date.now()}`;
const STAGE_04 = '04-test-data-generator';

const reviewed = (expected: string) => ({
  reviewId: 'review-1',
  reviewedZephyrExport: {
    testCases: [{
      key: 'TC-ORDERS-001', name: 'Searching shows results', objective: 'Verifies AC-1', type: 'Positive', featureId: 'F-01', userStoryId: 'US-01',
      hash: 'h-1', reviewStatus: 'PASSED', selected: true,
      testSteps: [{ keyword: 'When', description: 'the user searches for a product', testData: '{{productName}}', expectedResult: expected }],
    }],
  },
});
const analysis = { features: [{ id: 'F-01', name: 'Orders', userStories: [{ id: 'US-01', testDataValues: [{ name: 'productName', value: 'Blue Mug', sourceRef: 'AC-1' }] }] }] };

describe('Test data — resolved with the review, not in a stage', () => {
  beforeAll(async () => {
    await stateManager.initialize(PROJECT);
    await stateManager.setPipelineArtifact('analyzedRequirements', analysis as any);
  });

  it('is no longer a stage of the pipeline, and the review hands on to the script generator', () => {
    const ids = PIPELINE_STAGES.map((stage) => stage.id);
    expect(ids).not.toContain(STAGE_04);
    const review = PIPELINE_STAGES.find((stage) => stage.id === '03-test-case-reviewer') as any;
    expect(review.nextStage).toBe('05-playwright-script-generator');
    expect(review.outputs).toEqual(['reviewedTestCases', 'testData']);
    // The script generator still requires the data, which the review now provides
    expect((PIPELINE_STAGES.find((stage) => stage.id === '05-playwright-script-generator') as any).inputs).toContain('testData');
  });

  it('stores the data the script generator reads, without touching a stage or the project-wide fixture', async () => {
    const { fixtureFile } = projectPaths(PROJECT);
    const before = (await stateManager.getFullState()).stages[STAGE_04];

    const { unresolved } = await refreshTestData(reviewed('The results are displayed'));

    expect(unresolved).toEqual([]);
    const testData = await stateManager.getPipelineArtifact('testData');
    expect(testData.manifest.perTCData['TC-ORDERS-001'].inputs['{{productName}}']).toMatchObject({ value: 'Blue Mug' });
    expect((await stateManager.getFullState()).stages[STAGE_04]).toEqual(before);
    expect(fs.existsSync(fixtureFile)).toBe(false);
  });

  it('resolves again when the reviewed test cases change, and reports what has no value', async () => {
    const edited = reviewed('The results are displayed');
    edited.reviewedZephyrExport.testCases[0].testSteps[0].testData = '{{couponCode}}';
    const { unresolved } = await refreshTestData(edited);
    expect(unresolved.join('\n')).toMatch(/TC-ORDERS-001 step \d+: \{\{couponCode\}\}/);
    const testData = await stateManager.getPipelineArtifact('testData');
    expect(Object.keys(testData.manifest.perTCData['TC-ORDERS-001'].inputs)).toEqual(['{{couponCode}}']);
  });
});
