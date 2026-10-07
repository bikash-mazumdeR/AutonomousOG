/**
 * @fileoverview What a heal may never do: change, re-point, wrap, skip or reorder an assertion. A heal that does any
 * of these would turn a real application defect into a passing test. Each case here is one way a model could do it.
 */

import * as path from 'path';
import { HEAL_STATUS } from '../../core/auto-healer/constants';
import { HealingSession } from '../../core/auto-healer/HealingSession';
import { assertionStatements, changesAssertions } from '../../core/auto-healer/assertionGuard';
import { FinalFailure, HealChatFn, HealDeps } from '../../core/auto-healer/types';

const BODY = `
    await featurePage.openLogin();
    await featurePage.saveButton.click();
    await expect(featurePage.savedToast).toBeVisible();
    await expect(featurePage.nameInput).toHaveValue(data.updatedName);
  `;
const VISIBLE = 'await expect(featurePage.savedToast).toBeVisible();';

/** One entry per way of defeating an assertion without changing its matcher or its expected value. */
const CHEATS: Record<string, string> = {
  'asserts on another element': BODY.replace('featurePage.savedToast', 'featurePage.pageHeading'),
  'wraps the assertion in try/catch': BODY.replace(VISIBLE, `try { ${VISIBLE} } catch { /* ignore */ }`),
  'makes the assertion conditional': BODY.replace(VISIBLE, `if (await featurePage.savedToast.isVisible()) { ${VISIBLE} }`),
  'swallows the failure with .catch()': BODY.replace(VISIBLE, 'await expect(featurePage.savedToast).toBeVisible().catch(() => {});'),
  'returns before the assertions': BODY.replace('await featurePage.saveButton.click();', 'await featurePage.saveButton.click();\n    return;'),
  'reorders the assertions': BODY.replace(VISIBLE, 'await expect(featurePage.nameInput).toHaveValue(data.updatedName);')
    .replace(/await expect\(featurePage\.nameInput\)\.toHaveValue\(data\.updatedName\);\n {2}$/, `${VISIBLE}\n  `),
  'moves the assertion into a function that is never called': BODY.replace(VISIBLE, `const check = async () => { ${VISIBLE} };`),
  'adds an assertion': `${BODY}  await expect(featurePage.pageHeading).toBeVisible();\n  `,
  'removes an assertion': BODY.replace(VISIBLE, ''),
  'changes the expected value': BODY.replace('data.updatedName', 'data.originalName'),
  'loosens the timeout of an assertion': BODY.replace('.toBeVisible();', '.toBeVisible({ timeout: 120000 });'),
};

/** Changes a heal is for: how the test reaches the state, never what it claims about it. */
const REPAIRS: Record<string, string> = {
  'uses another control to act': BODY.replace('saveButton', 'saveChangesButton'),
  'adds a step before the assertions': BODY.replace('await featurePage.saveButton.click();', 'await featurePage.closeBanner();\n    await featurePage.saveButton.click();'),
  'only reformats': BODY.replace(/\n {4}/g, '\n  '),
};

describe('heal guard — an assertion statement is frozen', () => {
  it('reads each assertion as the whole statement it stands in, in order', () => {
    expect(assertionStatements(BODY)).toEqual([
      'await expect(featurePage.savedToast).toBeVisible();',
      'await expect(featurePage.nameInput).toHaveValue(data.updatedName);',
    ]);
    expect(assertionStatements('await expect(x.toBeVisible(;')).toBeNull();
  });

  it.each(Object.entries(CHEATS))('refuses a heal that %s', (_name, healed) => {
    expect(changesAssertions(BODY, healed)).toBe(true);
  });

  it.each(Object.entries(REPAIRS))('accepts a heal that %s', (_name, healed) => {
    expect(changesAssertions(BODY, healed)).toBe(false);
  });
});

const SPEC_FILE = path.resolve('/repo/tests/projects/app/specs/Profile.spec.ts');
const SPEC = `import { test, expect } from '../fixtures';

test.describe("F-01", () => {
  test("[TC-001] Saving shows a toast", {
    annotation: [{ type: "TC Key", description: "TC-001" }],
  }, async ({ featurePage, data }) => {${BODY}});
});
`;

const failure: FinalFailure = {
  tcKey: 'TC-001', title: '[TC-001] Saving shows a toast', specFile: SPEC_FILE, project: 'chromium', error: { message: 'expect(locator).toBeVisible() failed' },
};

const deps = (chat: HealChatFn): HealDeps => ({
  chat,
  skill: 'healing skill',
  memory: { knownSelectors: {}, findSimilarHealings: jest.fn(async () => []) },
  readFile: (file: string) => {
    if (file === SPEC_FILE) return SPEC;
    throw new Error(`no such file ${file}`);
  },
});

async function statusFor(healedBody: string): Promise<string> {
  const session = new HealingSession(deps(async () => `\`\`\`ts\n${healedBody.trim()}\n\`\`\``));
  session.offer(failure);
  const [proposal] = await session.settle(2000);
  return proposal.status;
}

describe('heal guard — the session never proposes a heal that defeats an assertion', () => {
  it.each(Object.keys(CHEATS))('does not propose a heal that %s', async (name) => {
    expect(await statusFor(CHEATS[name])).not.toBe(HEAL_STATUS.PROPOSED);
  });

  it('proposes a heal that only changes how the state is reached', async () => {
    expect(await statusFor(REPAIRS['uses another control to act'])).toBe(HEAL_STATUS.PROPOSED);
  });

  it('refuses a heal that brings in what the integrity rules forbid in generated tests', async () => {
    const forced = BODY.replace('await featurePage.saveButton.click();', 'await featurePage.saveButton.click({ force: true });');
    const direct = BODY.replace('await featurePage.saveButton.click();', "await page.locator('.save').click();");
    const sleeping = BODY.replace('await featurePage.saveButton.click();', 'await featurePage.saveButton.click();\n    await page.waitForTimeout(5000);');
    expect(await statusFor(forced)).toBe(HEAL_STATUS.BREAKS_RULE);
    expect(await statusFor(direct)).toBe(HEAL_STATUS.BREAKS_RULE);
    expect(await statusFor(sleeping)).toBe(HEAL_STATUS.BREAKS_RULE);
  });
});
