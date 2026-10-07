/**
 * @fileoverview An answer given about one application must not become a settled fact for another. Clarification answers
 * are remembered with the project they were given for, and a stage is shown only its own project's answers.
 */

import { MemoryEngine } from '../../core/project-memory/MemoryEngine';

jest.mock('p-retry', () => ({ __esModule: true, default: jest.fn(), AbortError: class extends Error {} }), { virtual: true });
jest.mock('../../core/llm/LLMClient', () => ({ llmClient: { chat: jest.fn(), getStageUsage: jest.fn() } }));
jest.mock('../../core/project-memory/VectorStore', () => ({
  vectorStore: { initialize: jest.fn(), addRecord: jest.fn(async () => true), search: jest.fn(async () => []) },
}));

const STAGE = '01-requirement-analyzer';
const MARK = `[scope-test ${Date.now()}]`;

describe('Project memory — clarification answers belong to a project', () => {
  const engine = new MemoryEngine();
  // The memory file is shared by the tests of one worker: only the answers recorded here are looked at
  const OWN = ['The inventory page', 'The dashboard', 'No'];
  const answersFor = async (projectId?: string) => (await engine.getContextForStage(STAGE, projectId)).resolvedClarifications
    .filter((c: any) => c.question.startsWith(MARK)).map((c: any) => c.answer).filter((answer: string) => OWN.includes(answer));

  beforeAll(async () => {
    await engine.initialize('shop');
    await engine.recordClarification(`${MARK} Which page opens after sign-in?`, 'The inventory page', STAGE, 'shop');
    await engine.recordClarification(`${MARK} Which page opens after sign-in?`, 'The dashboard', STAGE, 'CRM');
    // Recorded before answers carried a project: its origin is unknown
    await engine.recordClarification(`${MARK} Is the colour verified?`, 'No', STAGE);
  });

  it('gives a stage the answers of its own project, whatever the letter case of the id', async () => {
    expect(await answersFor('crm')).toEqual(['The dashboard', 'No']);
    expect(await answersFor('shop')).toEqual(['The inventory page', 'No']);
  });

  it('never gives one project the answers recorded for another', async () => {
    expect(await answersFor('crm')).not.toContain('The inventory page');
    expect(await answersFor('a-third-application')).toEqual(['No']);
  });

  it('keeps the earlier behaviour for a caller that names no project', async () => {
    expect(await answersFor()).toEqual(['The inventory page', 'The dashboard', 'No']);
  });
});
