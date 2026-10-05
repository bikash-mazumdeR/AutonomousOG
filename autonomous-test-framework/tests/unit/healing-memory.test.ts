/**
 * @fileoverview Unit tests for the healing memory: what a confirmed heal is stored as, which remembered heals a new
 * failure is shown, and that only heals the re-test confirmed are remembered. The vector store is mocked.
 */

import {
  changedLines, fixSummary, healingErrorText, healingRecordId, weakensAssertions,
} from '../../core/project-memory/healingMemory';
import { MemoryEngine } from '../../core/project-memory/MemoryEngine';
import { vectorStore } from '../../core/project-memory/VectorStore';
import { FRAMEWORK_CONFIG } from '../../config/framework.config';
import { AutoHealerAgent } from '../../agents/10-auto-healer/agent';
import { RetestAgent } from '../../agents/11-retest-agent/agent';

jest.mock('p-retry', () => ({ __esModule: true, default: jest.fn(), AbortError: class extends Error {} }), { virtual: true });
jest.mock('../../core/llm/LLMClient', () => ({ llmClient: { chat: jest.fn(), getStageUsage: jest.fn() } }));
jest.mock('../../core/project-memory/VectorStore', () => ({
  vectorStore: { initialize: jest.fn(), addRecord: jest.fn(async () => true), search: jest.fn(async () => []) },
}));

const store = vectorStore as unknown as { addRecord: jest.Mock; search: jest.Mock };
const CLICK_TIMEOUT = "\u001b[31mlocator.click: Timeout 10000ms exceeded.\u001b[39m\nCall log:\n\u001b[2m  - waiting for getByRole('button', { name: 'Show password' })\u001b[22m\n";
const CLICK_TIMEOUT_TEXT = "locator.click: Timeout 10000ms exceeded.\nCall log:\n- waiting for getByRole('button', { name: 'Show password' })";

beforeEach(() => {
  store.addRecord.mockClear();
  store.search.mockReset().mockResolvedValue([]);
});

describe('healing memory — wording', () => {
  it('embeds the leading lines of a failure, without colour codes or blank lines', () => {
    expect(healingErrorText(CLICK_TIMEOUT)).toBe(CLICK_TIMEOUT_TEXT);
    const long = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
    expect(healingErrorText(long).split('\n')).toHaveLength(12);
    expect(healingErrorText('x'.repeat(5000))).toHaveLength(800);
    expect(healingErrorText(undefined as unknown as string)).toBe('');
  });

  it('describes a fix by the selector swap, or by the lines the patch changed', () => {
    expect(fixSummary({ selectorFixed: { broken: "getByText('Logout')", healed: "getByRole('menuitem', { name: 'Logout' })" }, description: 'Fallback' }))
      .toBe("Replaced the locator getByText('Logout') with getByRole('menuitem', { name: 'Logout' })");
    const before = "await page.goto('/');\nawait page.waitForTimeout(3000);\nawait expect(heading).toBeVisible();";
    const after = "await page.goto('/');\nawait page.waitForLoadState('networkidle');\nawait expect(heading).toBeVisible();";
    expect(changedLines(before, after)).toBe("- await page.waitForTimeout(3000);\n+ await page.waitForLoadState('networkidle');");
    expect(fixSummary({ description: 'Replaced hardcoded timeout with networkidle', diff: { before, after } }))
      .toBe("Replaced hardcoded timeout with networkidle\n- await page.waitForTimeout(3000);\n+ await page.waitForLoadState('networkidle');");
    expect(fixSummary({ actionTaken: 'Retried the request', diff: true })).toBe('Retried the request');
    expect(fixSummary({})).toBe('');
  });

  it('recognises a heal that passes by asserting less', () => {
    const spec = "await featurePage.save.click();\nawait expect(featurePage.toast).toHaveText('Saved');\nawait expect(featurePage.dialog).toBeHidden();";
    const patched = (after: string) => ({ strategyUsed: 'AGENTIC_RAG_LLM', diff: { before: spec, after } });

    expect(weakensAssertions({ strategyUsed: 'ASSERTION_RELAX', diff: true })).toBe(true);
    // An assertion dropped, an exact match loosened, a test skipped, an assertion made soft
    expect(weakensAssertions(patched("await featurePage.save.click();\nawait expect(featurePage.toast).toHaveText('Saved');"))).toBe(true);
    expect(weakensAssertions(patched(spec.replace('toHaveText', 'toContainText')))).toBe(true);
    expect(weakensAssertions(patched(`test.skip(true, 'flaky');\n${spec}`))).toBe(true);
    expect(weakensAssertions(patched(spec.replace('await expect(featurePage.toast)', 'await expect.soft(featurePage.toast)')))).toBe(true);
    // A real fix: another locator, a wait for the right state, the same assertions
    expect(weakensAssertions(patched(spec.replace('featurePage.save.click()', 'featurePage.saveChanges.click()')))).toBe(false);
    expect(weakensAssertions(patched(`await expect(featurePage.dialog).toBeVisible();\n${spec}`))).toBe(false);
    expect(weakensAssertions({ strategyUsed: 'SELECTOR_HEAL', selectorFixed: { broken: 'A', healed: 'B' } })).toBe(false);
    expect(weakensAssertions({ strategyUsed: 'WAIT_ADJUSTMENT', diff: true })).toBe(false);
  });

  it('gives the same failure fixed the same way one id', () => {
    expect(healingRecordId('error', 'fix')).toBe(healingRecordId('error', 'fix'));
    expect(healingRecordId('error', 'fix')).not.toBe(healingRecordId('error', 'another fix'));
    expect(healingRecordId('error', 'fix')).toMatch(/^heal_[0-9a-f]{16}$/);
  });
});

describe('healing memory — storing and finding', () => {
  const engine = new MemoryEngine();

  it('stores a confirmed heal as its failure message, carrying the fix', async () => {
    const stored = await engine.recordVerifiedHealing({
      errorMessage: CLICK_TIMEOUT, fix: 'Replaced the locator A with B', strategy: 'SELECTOR_HEAL', tcKey: 'TC-004', specFile: 'Profile.spec.ts',
    });

    expect(stored).toBe(true);
    expect(store.addRecord).toHaveBeenCalledWith(healingRecordId(CLICK_TIMEOUT_TEXT, 'Replaced the locator A with B'), CLICK_TIMEOUT_TEXT, 'healing', {
      action: 'Replaced the locator A with B', strategy: 'SELECTOR_HEAL', tcKey: 'TC-004', specFile: 'Profile.spec.ts',
    });
  });

  it('refuses a heal made by the assertion-relaxing strategy', async () => {
    expect(await engine.recordVerifiedHealing({ errorMessage: CLICK_TIMEOUT, fix: 'Adjusted assertion threshold / containment', strategy: 'ASSERTION_RELAX' })).toBe(false);
    expect(store.addRecord).not.toHaveBeenCalled();
  });

  it('stores nothing without a failure message or without a fix', async () => {
    expect(await engine.recordVerifiedHealing({ errorMessage: '', fix: 'a fix', strategy: 'X' })).toBe(false);
    expect(await engine.recordVerifiedHealing({ errorMessage: CLICK_TIMEOUT, fix: '  ', strategy: 'X' })).toBe(false);
    expect(store.addRecord).not.toHaveBeenCalled();
  });

  it('searches heals only, and returns those similar enough that carry a fix', async () => {
    const threshold = FRAMEWORK_CONFIG.llm.embedding.healingMinSimilarity;
    store.search.mockResolvedValue([
      { text: 'click timeout', similarity: 0.92, metadata: { action: 'swap the locator', strategy: 'SELECTOR_HEAL' } },
      { text: 'fill timeout', similarity: threshold, metadata: { action: 'wait for the dialog', strategy: 'AGENTIC_RAG_LLM' } },
      { text: 'navigation timeout', similarity: threshold - 0.01, metadata: { action: 'raise the budget', strategy: 'WAIT_ADJUSTMENT' } },
      { text: 'click timeout, no fix kept', similarity: 0.95, metadata: {} },
    ]);

    expect(await engine.findSimilarHealings(CLICK_TIMEOUT, 3)).toEqual([
      {
        error: 'click timeout', fix: 'swap the locator', strategy: 'SELECTOR_HEAL', similarity: 0.92,
      },
      {
        error: 'fill timeout', fix: 'wait for the dialog', strategy: 'AGENTIC_RAG_LLM', similarity: threshold,
      },
    ]);
    expect(store.search).toHaveBeenCalledWith(CLICK_TIMEOUT_TEXT, 3, 'healing');
  });

  it('does not search for a failure without a message', async () => {
    expect(await engine.findSimilarHealings('')).toEqual([]);
    expect(store.search).not.toHaveBeenCalled();
  });
});

describe('approval feedback', () => {
  it('indexes a rejection and not an approval, and keeps both in project memory', async () => {
    const engine = new MemoryEngine();
    const memory = { globalLearnings: { approvalFeedback: [] as any[] } };
    jest.spyOn(engine as any, '_readFromStorage').mockResolvedValue(memory);
    jest.spyOn(engine as any, '_writeToStorage').mockResolvedValue(undefined);

    await engine.recordApprovalFeedback('05-playwright-script-generator', 'APPROVED', '14 generated');
    await engine.recordApprovalFeedback('05-playwright-script-generator', 'approved', 'looks good');
    await engine.recordApprovalFeedback('05-playwright-script-generator', 'REJECTED', 'TC-004 asserts the wrong toast');

    expect(memory.globalLearnings.approvalFeedback.map((item) => item.status)).toEqual(['APPROVED', 'approved', 'REJECTED']);
    expect(store.addRecord.mock.calls.map((call) => [call[1], call[2], call[3]])).toEqual([[
      'Approval feedback for 05-playwright-script-generator (REJECTED): TC-004 asserts the wrong toast. ', 'feedback', { stageId: '05-playwright-script-generator', status: 'REJECTED' },
    ]]);
  });
});

describe('healing memory — the agents', () => {
  it('Agent 10 tells the model plainly when no similar heal is on record, and shows the fix when one is', () => {
    const healer = new AutoHealerAgent();
    expect(healer._historicalFixes([])).toBe('None on record for a failure like this one.');
    expect(healer._historicalFixes([{
      error: 'locator.click: Timeout\n- waiting for X', fix: 'Replaced the locator A with B', strategy: 'SELECTOR_HEAL', similarity: 0.917,
    }])).toBe('- Failure (92% similar):\n    locator.click: Timeout\n    - waiting for X\n  Fix that made the test pass (SELECTOR_HEAL):\n    Replaced the locator A with B');
  });

  it('Agent 11 remembers only the heals whose test passed on re-test', async () => {
    const recorded = jest.spyOn(MemoryEngine.prototype, 'recordVerifiedHealing').mockResolvedValue(true);
    jest.spyOn(MemoryEngine.prototype, 'recordHealingStrategy').mockResolvedValue(undefined);
    const patch = (tcKey: string, extra: Record<string, unknown> = {}) => ({
      healed: true, tcKey, strategyUsed: 'SELECTOR_HEAL', description: 'Fallback', context: '/repo/tests/projects/app/specs/Profile.spec.ts',
      selectorFixed: { broken: 'A', healed: 'B' }, errorMessage: CLICK_TIMEOUT, ...extra,
    });

    await (new RetestAgent() as any)._updateMemory(
      { failedTests: [{ tcKey: 'TC-002' }] },
      {
        healingPatches: [
          patch('TC-001'), patch('TC-002'), patch('TC-003', { errorMessage: '' }), { healed: false, tcKey: 'TC-004' },
          // Passed on re-test, but only because they assert less
          patch('TC-005', { strategyUsed: 'ASSERTION_RELAX', selectorFixed: undefined }),
          patch('TC-006', {
            strategyUsed: 'AGENTIC_RAG_LLM', selectorFixed: undefined, diff: { before: "await expect(a).toHaveText('x');\nawait expect(b).toBeVisible();", after: 'await expect(b).toBeVisible();' },
          }),
        ],
      },
    );

    expect(recorded.mock.calls).toEqual([[{
      errorMessage: CLICK_TIMEOUT, fix: 'Replaced the locator A with B', strategy: 'SELECTOR_HEAL', tcKey: 'TC-001', specFile: 'Profile.spec.ts',
    }]]);
    recorded.mockRestore();
  });
});
