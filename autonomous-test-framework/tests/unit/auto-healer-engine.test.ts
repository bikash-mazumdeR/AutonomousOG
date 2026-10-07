/**
 * @fileoverview Unit tests for the healing engine: locating one test's body, the rule strategies, the model-based
 * heal, the session that analyses failures in the background, and writing, reverting and remembering heals.
 * The model is scripted and files are held in memory.
 */

import * as path from 'path';
import { HEAL_STATUS } from '../../core/auto-healer/constants';
import { HealingSession } from '../../core/auto-healer/HealingSession';
import { assertionStatements, changesAssertions } from '../../core/auto-healer/assertionGuard';
import { applyProposals, recordVerifiedHeals, revertHeals } from '../../core/auto-healer/applyHeals';
import { historicalFixes, pageObjectContext } from '../../core/auto-healer/llmHealer';
import { failingLocator, proposeByRules } from '../../core/auto-healer/strategies';
import { locateTestBody, replaceTestBody } from '../../core/auto-healer/testBlock';
import {
  FinalFailure, HealChatFn, HealDeps, HealProposal,
} from '../../core/auto-healer/types';
import { createLimiter } from '../../core/thread-manager/Limiter';

const SPEC_FILE = path.resolve('/repo/tests/projects/app/specs/Profile.spec.ts');
const PAGE_FILE = path.resolve('/repo/tests/projects/app/pages/ProfilePage.ts');
const BODY_1 = `
    await featurePage.openLogin();
    await featurePage.saveButton.click();
    await expect(featurePage.toast).toHaveText('Saved');
  `;
const BODY_2 = `
    await featurePage.menu.click();
    await expect(featurePage.dialog).toBeVisible();
  `;
const SPEC = `import { test, expect } from '@playwright/test';
import { ProfilePage } from '../pages/ProfilePage';

test.describe("F-01", () => {
  test("[TC-001] Saving shows a toast", {
    annotation: [{ type: "TC Key", description: "TC-001" }],
  }, async ({ featurePage }) => {${BODY_1}});

  test("[TC-0010] Another test whose key starts the same", async ({ featurePage }) => {
    await expect(featurePage.heading).toBeVisible();
  });
});

sessionTest.describe("F-01 signed-in session", () => {
  sessionTest.beforeEach(async ({ featurePage }) => {
    await featurePage.openStart();
  });

  sessionTest("[TC-002] The menu opens the dialog", async ({ featurePage }) => {${BODY_2}});
});
`;

const failure = (tcKey: string | null, message: string, extra: Partial<FinalFailure> = {}): FinalFailure => ({
  tcKey, title: `[${tcKey}] a test`, specFile: SPEC_FILE, project: 'chromium', error: { message }, ...extra,
});

const deps = (chat: HealChatFn, knownSelectors: Record<string, string> = {}, source = SPEC): HealDeps => ({
  chat,
  skill: 'healing skill',
  memory: { knownSelectors, findSimilarHealings: jest.fn(async () => []) },
  readFile: (file: string) => {
    if (file === SPEC_FILE) return source;
    if (file === PAGE_FILE) return 'export class ProfilePage { get saveChanges() { return this.page.getByRole("button", { name: "Save Changes" }); } }';
    throw new Error(`no such file ${file}`);
  },
});

const HEALED_BODY_1 = BODY_1.replace('saveButton', 'saveChanges');

describe('healing engine — one test body', () => {
  it('finds the body of the test whose title carries the key, and only that test', () => {
    expect(locateTestBody(SPEC, 'TC-001')?.text).toBe(BODY_1);
    expect(locateTestBody(SPEC, 'TC-002')?.text).toBe(BODY_2);
    expect(locateTestBody(SPEC, 'TC-0010')?.text).toContain('featurePage.heading');
  });

  it('finds nothing for an unknown key, a key two tests carry, or a file that does not parse', () => {
    expect(locateTestBody(SPEC, 'TC-009')).toBeNull();
    expect(locateTestBody(SPEC.replace('[TC-002]', '[TC-001]'), 'TC-001')).toBeNull();
    expect(locateTestBody('test("[TC-001] broken", async () => {', 'TC-001')).toBeNull();
  });

  it('replaces that body and leaves every other character of the file as it was', () => {
    const replaced = replaceTestBody(SPEC, 'TC-001', HEALED_BODY_1) as string;
    expect(replaced).toBe(SPEC.replace(BODY_1, HEALED_BODY_1));
    expect(locateTestBody(replaced, 'TC-002')?.text).toBe(BODY_2);
  });

  it('refuses a body that does not parse in place', () => {
    expect(replaceTestBody(SPEC, 'TC-001', '\n    await featurePage.save(;\n  ')).toBeNull();
    expect(replaceTestBody(SPEC, 'TC-001', '\n  });\n  test("[TC-001] smuggled", async () => {\n  ')).toBeNull();
  });
});

describe('healing engine — rule strategies', () => {
  const clickTimeout = "locator.click: Timeout 10000ms exceeded.\nCall log:\n  - waiting for getByRole('button', { name: 'Show password' })";

  it('reads the failing locator from the message', () => {
    expect(failingLocator(clickTimeout)).toBe("getByRole('button', { name: 'Show password' })");
    expect(failingLocator('TypeError: x is undefined')).toBeNull();
  });

  it('swaps a selector only for one an earlier heal confirmed, and never guesses another', () => {
    const body = "\n    await page.getByRole('button', { name: 'Show password' }).click();\n  ";
    expect(proposeByRules(body, clickTimeout, {})).toBeNull();
    expect(proposeByRules(body, clickTimeout, { "getByRole('button', { name: 'Show password' })": "getByRole('button', { name: 'Hide password' })" })).toEqual({
      after: "\n    await page.getByRole('button', { name: 'Hide password' }).click();\n  ",
      strategyUsed: 'SELECTOR_HEAL',
      description: expect.stringContaining('an earlier heal confirmed'),
      selectorFixed: { broken: "getByRole('button', { name: 'Show password' })", healed: "getByRole('button', { name: 'Hide password' })" },
    });
  });

  it('guards a test data read for a null or undefined failure', () => {
    expect(proposeByRules("\n    await input.fill(tcData['name'].value);\n  ", "TypeError: Cannot read properties of undefined (reading 'value')", {})?.after)
      .toBe("\n    await input.fill(tcData['name']?.value);\n  ");
  });
});

describe('healing engine — what a heal may not change', () => {
  it('reads what a body asserts as whole statements, subject included', () => {
    expect(assertionStatements(BODY_1)).toEqual(["await expect(featurePage.toast).toHaveText('Saved');"]);
    expect(assertionStatements("\n await expect(page).not.toHaveURL('/login');\n await expect.poll(() => read()).toBe(3);\n await page.click();\n"))
      .toEqual(["await expect(page).not.toHaveURL('/login');", 'await expect.poll(() => read()).toBe(3);']);
    expect(assertionStatements('await expect(x.toBeVisible(;')).toBeNull();
  });

  it('accepts another way to the state, and rejects another subject, matcher or expected value', () => {
    expect(changesAssertions(BODY_1, HEALED_BODY_1)).toBe(false);
    // The expected outcome often lives in the subject, so asserting on another element is another claim
    expect(changesAssertions(BODY_1, BODY_1.replace('featurePage.toast', 'featurePage.statusToast'))).toBe(true);
    expect(changesAssertions(BODY_1, BODY_1.replace("'Saved'", "'Save failed'"))).toBe(true);
    expect(changesAssertions(BODY_1, BODY_1.replace('toHaveText', 'toContainText'))).toBe(true);
    expect(changesAssertions(BODY_1, `${BODY_1}  await expect(featurePage.toast).toBeVisible();\n  `)).toBe(true);
  });
});

describe('healing engine — the session', () => {
  const settle = (session: HealingSession) => session.settle(2000);

  it('proposes the body the model returns, and writes nothing', async () => {
    const chat = jest.fn(async () => `\`\`\`ts\n${HEALED_BODY_1.trim()}\n\`\`\``);
    const session = new HealingSession(deps(chat));
    session.offer(failure('TC-001', 'locator.click: Timeout 10000ms exceeded.'));

    expect(await settle(session)).toEqual([expect.objectContaining({
      tcKey: 'TC-001', status: HEAL_STATUS.PROPOSED, strategyUsed: 'AGENTIC_RAG_LLM', projects: ['chromium'], diff: { before: BODY_1, after: HEALED_BODY_1 },
    })]);
    const prompt = (chat.mock.calls[0] as any)[0][1].content as string;
    expect(prompt).toContain('Test: [TC-001] a test');
    expect(prompt).toContain('ProfilePage.ts');
    expect(prompt).toContain('None on record for a failure like this one.');
  });

  it('takes the code from a reply that explains itself first, and still refuses prose with no code', async () => {
    const fence = '```';
    const reply = `The button was renamed.\n\n${fence}ts\nawait wrong();\n${fence}\n\nSo the fix is:\n\n${fence}ts\n${HEALED_BODY_1.trim()}\n${fence}`;
    const explained = new HealingSession(deps(async () => reply));
    explained.offer(failure('TC-001', 'locator.click: Timeout 10000ms exceeded.'));
    expect(await settle(explained)).toEqual([expect.objectContaining({ status: HEAL_STATUS.PROPOSED, diff: { before: BODY_1, after: HEALED_BODY_1 } })]);

    const prose = new HealingSession(deps(async () => 'This looks like a defect in the application, so nothing in the test should change.'));
    prose.offer(failure('TC-001', 'expect(locator).not.toBeVisible() failed'));
    expect((await settle(prose)).map((p) => p.status)).toEqual([HEAL_STATUS.NO_FIX]);
  });

  it('rejects a body that asserts less, one that changes nothing, and one that does not parse', async () => {
    const replies: Record<string, string> = {
      'TC-001': BODY_1.replace("await expect(featurePage.toast).toHaveText('Saved');", ''),
      'TC-002': BODY_2,
      'TC-0010': 'await expect(featurePage.heading.toBeVisible(;',
    };
    const chat: HealChatFn = async (messages) => replies[(messages[1].content.match(/Test: \[(TC-\d+)\]/) as RegExpMatchArray)[1]];
    const session = new HealingSession(deps(chat));
    ['TC-001', 'TC-002', 'TC-0010'].forEach((key) => session.offer(failure(key, 'expect(locator).toBeVisible() failed')));

    expect((await settle(session)).map((p) => [p.tcKey, p.status])).toEqual([
      ['TC-001', HEAL_STATUS.WEAKENS_ASSERTION], ['TC-002', HEAL_STATUS.NO_FIX], ['TC-0010', HEAL_STATUS.NO_FIX],
    ]);
  });

  it('rejects a body that expects what the application shows instead of what the test case says', async () => {
    const session = new HealingSession(deps(async () => BODY_1.replace("'Saved'", "'Could not save'")));
    session.offer(failure('TC-001', 'expect(locator).toHaveText(expected) failed'));

    expect(await settle(session)).toEqual([expect.objectContaining({ status: HEAL_STATUS.CHANGES_ASSERTION, reason: expect.stringContaining('changes what the test asserts') })]);
  });

  it('spends no model call on an environment failure, a test without a key, or a test it cannot locate', async () => {
    const chat = jest.fn(async () => HEALED_BODY_1);
    const session = new HealingSession(deps(chat));
    session.offer(failure('TC-001', 'page.goto: net::ERR_CONNECTION_REFUSED at http://app.example.test/'));
    session.offer(failure(null, 'expect failed', { title: 'a test without a key' }));
    session.offer(failure('TC-404', 'expect failed'));

    expect((await settle(session)).map((p) => p.status)).toEqual([HEAL_STATUS.NOT_HEALABLE, HEAL_STATUS.NOT_HEALABLE, HEAL_STATUS.NOT_HEALABLE]);
    expect(chat).not.toHaveBeenCalled();
  });

  it('analyses a test once however many browser projects it failed in', async () => {
    const chat = jest.fn(async () => HEALED_BODY_1);
    const session = new HealingSession(deps(chat));
    session.offer(failure('TC-001', 'boom', { project: 'chromium' }));
    session.offer(failure('TC-001', 'boom', { project: 'firefox' }));

    expect(await settle(session)).toEqual([expect.objectContaining({ tcKey: 'TC-001', projects: ['chromium', 'firefox'] })]);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('heals at most the capped number of tests and bounds the model calls in flight', async () => {
    let inFlight = 0;
    let peak = 0;
    const chat: HealChatFn = async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => { setTimeout(resolve, 20); });
      inFlight -= 1;
      return BODY_1;
    };
    const many = Array.from({ length: 5 }, (_, i) => `TC-10${i}`);
    const source = many.map((key) => `test("[${key}] t", async ({ page }) => {\n  await page.reload();\n});`).join('\n');
    const session = new HealingSession(deps(chat, {}, source), { MAX_TESTS: 4, LLM_CONCURRENCY: 2 });
    many.forEach((key) => session.offer(failure(key, 'boom')));

    const statuses = (await settle(session)).map((p) => p.status);
    expect(statuses.filter((status) => status === HEAL_STATUS.CAP_REACHED)).toHaveLength(1);
    expect(statuses[4]).toBe(HEAL_STATUS.CAP_REACHED);
    expect(peak).toBe(2);
  });

  it('reports analysis still in flight when the wait ends, and never fails on a model error', async () => {
    const never = new HealingSession(deps(() => new Promise<string>(() => { /* never answers */ })));
    never.offer(failure('TC-001', 'boom'));
    expect((await never.settle(30)).map((p) => p.status)).toEqual([HEAL_STATUS.BUDGET_EXCEEDED]);

    const throwing = new HealingSession(deps(async () => { throw new Error('service unavailable'); }));
    throwing.offer(failure('TC-001', 'boom'));
    expect(await settle(throwing)).toEqual([expect.objectContaining({ status: HEAL_STATUS.NO_FIX, reason: 'Healing analysis failed: service unavailable' })]);
  });
});

describe('healing engine — context and history for the model', () => {
  it('gives the page objects a spec imports, and nothing when it imports none', () => {
    const read = (file: string) => (file === PAGE_FILE ? 'class ProfilePage {}' : (() => { throw new Error('missing'); })());
    expect(pageObjectContext(SPEC_FILE, SPEC, read)).toBe('// ProfilePage.ts\nclass ProfilePage {}');
    expect(pageObjectContext(SPEC_FILE, "import { test } from '@playwright/test';", read)).toBe('');
  });

  it('shows each remembered fix with its similarity, or says plainly that there is none', () => {
    expect(historicalFixes([])).toBe('None on record for a failure like this one.');
    expect(historicalFixes([{
      error: 'locator.click: Timeout\n- waiting for X', fix: 'Replaced the locator A with B', strategy: 'SELECTOR_HEAL', similarity: 0.917,
    }])).toBe('- Failure (92% similar):\n    locator.click: Timeout\n    - waiting for X\n  Fix that made the test pass (SELECTOR_HEAL):\n    Replaced the locator A with B');
  });
});

describe('healing engine — writing, reverting and remembering', () => {
  const HEALED_BODY_2 = BODY_2.replace('featurePage.menu', 'featurePage.userMenu');
  const proposal = (tcKey: string, before: string, after: string): HealProposal => ({
    tcKey, title: tcKey, specFile: SPEC_FILE, projects: ['chromium'], status: HEAL_STATUS.PROPOSED, errorMessage: 'locator.click: Timeout', strategyUsed: 'AGENTIC_RAG_LLM', description: 'Healed', diff: { before, after },
  });
  const memoryFiles = (content: string) => {
    const state = { content, writes: 0 };
    return {
      state,
      files: { read: () => state.content, write: (_file: string, next: string) => { state.content = next; state.writes += 1; } },
    };
  };

  it('writes two heals of one file in one write, and puts one back without touching the other', () => {
    const { state, files } = memoryFiles(SPEC);
    const heals = [proposal('TC-001', BODY_1, HEALED_BODY_1), proposal('TC-002', BODY_2, HEALED_BODY_2)];

    expect(applyProposals(heals, files).map((p) => p.tcKey)).toEqual(['TC-001', 'TC-002']);
    expect(heals.map((p) => p.status)).toEqual([HEAL_STATUS.APPLIED, HEAL_STATUS.APPLIED]);
    expect(state.writes).toBe(1);
    expect(state.content).toBe(SPEC.replace(BODY_1, HEALED_BODY_1).replace(BODY_2, HEALED_BODY_2));

    expect(revertHeals([heals[1]], files)).toEqual(['TC-002']);
    expect(state.content).toBe(SPEC.replace(BODY_1, HEALED_BODY_1));
    expect(revertHeals([heals[0]], files)).toEqual(['TC-001']);
    expect(state.content).toBe(SPEC);
  });

  it('does not write a heal whose test changed since it was analysed', () => {
    const { state, files } = memoryFiles(SPEC.replace('featurePage.saveButton.click()', 'featurePage.save.click()'));
    const heals = [proposal('TC-001', BODY_1, HEALED_BODY_1)];

    expect(applyProposals(heals, files)).toEqual([]);
    expect(heals[0]).toEqual(expect.objectContaining({ status: HEAL_STATUS.STALE, reason: expect.stringContaining('changed after') }));
    expect(state.writes).toBe(0);
  });

  it('does not put back a test someone edited after the heal', () => {
    const edited = SPEC.replace(BODY_1, HEALED_BODY_1.replace("'Saved'", "'Saved!'"));
    const { state, files } = memoryFiles(edited);

    expect(revertHeals([proposal('TC-001', BODY_1, HEALED_BODY_1)], files)).toEqual([]);
    expect(state.content).toBe(edited);
  });

  it('remembers only the heals a re-run confirmed, with the lines that changed', async () => {
    const memory = { recordHealingStrategy: jest.fn(), recordHealedSelector: jest.fn(), recordVerifiedHealing: jest.fn(async () => true) };
    const verified = { ...proposal('TC-001', BODY_1, HEALED_BODY_1), status: HEAL_STATUS.VERIFIED, selectorFixed: { broken: 'A', healed: 'B' } };
    const failed = { ...proposal('TC-002', BODY_2, HEALED_BODY_2), status: HEAL_STATUS.VERIFY_FAILED };

    await recordVerifiedHeals([verified, failed], memory);

    expect(memory.recordVerifiedHealing.mock.calls).toEqual([[{
      errorMessage: 'locator.click: Timeout', fix: 'Replaced the locator A with B', strategy: 'AGENTIC_RAG_LLM', tcKey: 'TC-001', specFile: 'Profile.spec.ts',
    }]]);
    expect(memory.recordHealedSelector).toHaveBeenCalledWith('A', 'B', 'Profile.spec.ts');
    expect(memory.recordHealingStrategy).toHaveBeenCalledTimes(1);
  });
});

describe('limiter', () => {
  it('runs at most the given number of tasks at once, in order, and survives a failing task', async () => {
    const limit = createLimiter(1);
    const order: string[] = [];
    const task = (name: string, fail = false) => limit(async () => {
      order.push(`start ${name}`);
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      order.push(`end ${name}`);
      if (fail) throw new Error(name);
      return name;
    });

    const results = await Promise.allSettled([task('a'), task('b', true), task('c')]);
    expect(order).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
  });
});
