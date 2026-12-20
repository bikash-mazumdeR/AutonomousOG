'use strict';

/**
 * @fileoverview In-run healing check for the Test Runner, end to end with a real Playwright run and a scripted model.
 *
 * A small local application (the one the Agent 05 mutation check serves) is tested by a spec with three tests:
 *   TC-001 clicks a button by a name the application does not use — a test defect, healable in the test body;
 *   TC-002 expects an error text the application does not show — only another expectation would "fix" it;
 *   TC-003 passes.
 * The scripted model answers TC-001 with the right button name and TC-002 with the application's actual text.
 *
 * A second spec reaches the application through a page object whose locators are stale:
 *   TC-004 signs in with a button the page object looks for as a link — the element kept its name, so no model is asked;
 *   TC-005 signs in the same way, then signs out with a button the page object knows by another name — the model names
 *          the one the page shows, in a second round, once the first heal let the test get that far;
 *   TC-006 clicks a button the application does not have — nothing on the page stands for it, so nothing is healed.
 *
 * Expected: TC-001 is analysed while the suite is still running, written after it ends, passes its re-run and is
 * kept. TC-002's answer is refused and its test stays failed, the spec unchanged for it. TC-004 and TC-005 are healed
 * in the page object, their spec untouched; TC-006 stays failed. The main run's report and progress stream are what
 * the main run wrote. Putting the heals back restores the spec and the page object byte for byte.
 *
 * Nothing is remembered and no pipeline state is touched. It overwrites reports/json/playwright-results.json and the
 * Agent 07 progress stream, as every test run does.
 *
 * Usage: npm run eval:agent07:heal
 * Exit code: 0 when every expectation holds, 1 when one does not, 2 when the runner itself fails.
 */

import * as fs from 'fs';
import * as path from 'path';
import { PROGRESS_FILE_PATH, TestRunnerAgent } from '../../../agents/07-test-runner/agent';
import { startLiveHealing, withApprovedHeals } from '../../../agents/07-test-runner/healing';
import { revertHeals } from '../../../core/auto-healer/applyHeals';
import { HEAL_STATUS } from '../../../core/auto-healer/constants';
import { HealDeps, HealProposal } from '../../../core/auto-healer/types';
import { startApp } from '../../agent05/mutation/app';

const ROOT = path.resolve(__dirname, '../../..');
const OUT = path.join(ROOT, 'reports', 'heal-eval');
const SPECS_DIR = path.join(OUT, 'specs');
const SPEC_FILE = path.join(SPECS_DIR, 'Heal.spec.ts');
const PAGE_SPEC_FILE = path.join(SPECS_DIR, 'PageObject.spec.ts');
const PAGE_FILE = path.join(OUT, 'pages', 'HealPage.ts');
const CONFIG = path.join(__dirname, 'playwright.config.ts');
const MAIN_REPORT = path.join(ROOT, 'reports', 'json', 'playwright-results.json');
const VERIFY_REPORT = path.join(ROOT, 'reports', 'heal-verify', 'results.json');
/** Stand-in account of the local application; never a real credential. */
const ACCOUNT = { email: 'owner@heal.test', password: 'Heal-Pass-1' };

const SPEC = `import { test, expect } from '@playwright/test';

test.describe('heal eval', () => {
  test('[TC-001] The dashboard opens after sign-in', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill('${ACCOUNT.email}');
    await page.getByLabel('Password').fill('${ACCOUNT.password}');
    await page.getByRole('button', { name: 'Log in' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  });

  test('[TC-002] A wrong password shows the error', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill('${ACCOUNT.email}');
    await page.getByLabel('Password').fill('not-the-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toContainText('Wrong credentials');
  });

  test('[TC-003] The sign-in page shows its heading', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  });
});
`;

const PAGE_OBJECT = `import { Page, Locator } from '@playwright/test';

export class HealPage {
  constructor(private readonly page: Page) {}

  async open(): Promise<void> {
    await this.page.goto("/login");
  }

  get emailInput(): Locator {
    return this.page.getByLabel("Email");
  }

  get passwordInput(): Locator {
    return this.page.getByLabel("Password");
  }

  get signInButton(): Locator {
    return this.page.getByRole("link", { name: "Sign in", exact: true });
  }

  get signOutButton(): Locator {
    return this.page.getByRole("button", { name: "Log out", exact: true });
  }

  get upgradeButton(): Locator {
    return this.page.getByRole("button", { name: "Upgrade plan", exact: true });
  }

  get dashboardHeading(): Locator {
    return this.page.getByRole("heading", { name: "Dashboard", exact: true });
  }

  get welcomeHeading(): Locator {
    return this.page.getByRole("heading", { name: "Welcome back", exact: true });
  }
}
`;

const PAGE_SPEC = `import { test as base, expect } from '@playwright/test';
import { HealPage } from '../pages/HealPage';

const test = base.extend<{ featurePage: HealPage }>({
  featurePage: async ({ page }, use) => {
    await use(new HealPage(page));
  },
});

test.describe('heal eval: page object', () => {
  test.beforeEach(async ({ featurePage }) => {
    await featurePage.open();
    await featurePage.emailInput.fill('${ACCOUNT.email}');
    await featurePage.passwordInput.fill('${ACCOUNT.password}');
  });

  test('[TC-004] Signing in opens the dashboard', async ({ featurePage }) => {
    await featurePage.signInButton.click();
    await expect(featurePage.dashboardHeading).toBeVisible();
  });

  test('[TC-005] Signing out returns to the sign-in page', async ({ featurePage }) => {
    await featurePage.signInButton.click();
    await featurePage.signOutButton.click();
    await expect(featurePage.welcomeHeading).toBeVisible();
  });

  test('[TC-006] The plan can be upgraded from the sign-in page', async ({ featurePage }) => {
    await featurePage.upgradeButton.click();
    await expect(featurePage.dashboardHeading).toBeVisible();
  });
});
`;

/** The locator the scripted model names for a page-object member; a member it has no answer for gets none. */
const LOCATOR_ANSWERS: Record<string, string> = {
  signOutButton: "getByRole('button', { name: 'Sign out', exact: true })",
};
const LOCATOR_REQUEST = 'Heal ONE page-object locator';

/** What the scripted model changes in the body it is shown, per test. */
const ANSWERS: Record<string, [string, string]> = {
  'TC-001': ["name: 'Log in'", "name: 'Sign in'"],
  'TC-002': ["'Wrong credentials'", "'Incorrect email or password'"],
};

interface Check { name: string; pass: boolean; detail?: string }

/** A healer whose model is scripted and whose memory is empty; it records when each test was analysed. */
function scriptedDeps(calledAt: Map<string, number>, locatorsAsked: string[]): HealDeps {
  return {
    skill: 'scripted',
    readFile: (file) => fs.readFileSync(file, 'utf-8'),
    memory: { knownSelectors: {}, findSimilarHealings: async () => [] },
    chat: async (messages) => {
      const prompt = messages[1].content;
      if (prompt.startsWith(LOCATOR_REQUEST)) {
        const member = prompt.match(/Page-object member: (\w+)/)?.[1] || '';
        locatorsAsked.push(member);
        return LOCATOR_ANSWERS[member] || 'NONE';
      }
      const key = prompt.match(/Test: \[(TC-\d+)\]/)?.[1] || '';
      calledAt.set(key, Date.now());
      const body = prompt.split('BODY OF THE FAILING TEST')[1].split('```ts\n')[1].split('\n```')[0];
      return ANSWERS[key] ? body.replace(ANSWERS[key][0], ANSWERS[key][1]) : body;
    },
  };
}

/** The Test Runner with a scripted healer and no memory writes, so the check leaves nothing behind. */
class EvalRunner extends (TestRunnerAgent as any) {
  remembered: HealProposal[] = [];

  calledAt = new Map<string, number>();

  locatorsAsked: string[] = [];

  async _startHealing(): Promise<unknown> {
    this._heals = [];
    return startLiveHealing(PROGRESS_FILE_PATH, scriptedDeps(this.calledAt, this.locatorsAsked));
  }

  async _rememberHeals(proposals: HealProposal[]): Promise<void> {
    this.remembered = proposals.filter((heal) => heal.status === HEAL_STATUS.VERIFIED);
  }
}

const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf-8'));
const countTests = (report: any): number => {
  const walk = (suite: any): number => (suite.specs || []).length + (suite.suites || []).reduce((sum: number, child: any) => sum + walk(child), 0);
  return (report.suites || []).reduce((sum: number, suite: any) => sum + walk(suite), 0);
};
const body = (source: string, key: string) => source.split(`[${key}]`)[1].split('});')[0];

function evaluate(runner: any, results: any, suiteEndedAt: number): Check[] {
  const spec = fs.readFileSync(SPEC_FILE, 'utf-8');
  const pageObject = fs.readFileSync(PAGE_FILE, 'utf-8');
  const healed = (key: string) => results.healedTests.find((t: any) => t.tcKey === key);
  const members = (key: string) => (healed(key)?.pageObjectEdits || []).map((edit: any) => edit.member).join();
  const outcome = (key: string) => results.healing.outcomes.find((o: any) => o.tcKey === key);
  // What the results become when a person approves the run with its heal
  const approved = withApprovedHeals(results);
  const progress = fs.readFileSync(PROGRESS_FILE_PATH, 'utf-8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return [
    { name: 'TC-001 was analysed while the suite was still running', pass: (runner.calledAt.get('TC-001') || Infinity) < suiteEndedAt, detail: `${suiteEndedAt - (runner.calledAt.get('TC-001') || 0)} ms before the suite ended` },
    { name: 'TC-001 is healed, verified and written', pass: outcome('TC-001')?.status === HEAL_STATUS.VERIFIED && body(spec, 'TC-001').includes("name: 'Sign in'"), detail: outcome('TC-001')?.status },
    { name: 'before approval TC-001 is listed as healed and still counts as failed', pass: results.healedTests.map((t: any) => t.tcKey).sort().join() === 'TC-001,TC-004,TC-005' && results.failedTests.some((t: any) => t.tcKey === 'TC-001' && t.healPending) && results.summary.passed === 1 && results.summary.failed === 5, detail: JSON.stringify(results.summary) },
    { name: 'once approved TC-001 counts as passed and leaves the failures', pass: !approved.failedTests.some((t: any) => t.tcKey === 'TC-001') && approved.tests.some((t: any) => t.tcKey === 'TC-001' && t.healed && t.status === 'passed') },
    { name: 'TC-002 is refused: the answer changes what the test asserts', pass: outcome('TC-002')?.status === HEAL_STATUS.CHANGES_ASSERTION, detail: outcome('TC-002')?.status },
    { name: 'TC-002 stays failed and its test is unchanged', pass: approved.failedTests.map((t: any) => t.tcKey).join() === 'TC-002,TC-006' && body(spec, 'TC-002') === body(SPEC, 'TC-002') },
    { name: 'summary: 6 tests, 4 passed, 2 failed, 3 healed, 5 failed before healing', pass: JSON.stringify([approved.summary.total, approved.summary.passed, approved.summary.failed, approved.summary.healed, approved.summary.failedBeforeHealing]) === '[6,4,2,3,5]', detail: JSON.stringify(approved.summary) },
    { name: 'the verification run re-ran only the healed tests, into its own report', pass: fs.existsSync(VERIFY_REPORT) && countTests(readJson(VERIFY_REPORT)) === 3 },
    { name: 'TC-004 is healed in the page object: the Sign in locator kept its name and took the role the page shows', pass: outcome('TC-004')?.status === HEAL_STATUS.VERIFIED && outcome('TC-004')?.strategyUsed === 'PAGE_OBJECT_LOCATOR' && pageObject.includes('getByRole("button", { name: "Sign in", exact: true })'), detail: outcome('TC-004')?.status },
    { name: 'TC-005 is healed in two rounds: the shared Sign in locator, then the Sign out locator the model named', pass: outcome('TC-005')?.status === HEAL_STATUS.VERIFIED && members('TC-005') === 'signInButton,signOutButton' && pageObject.includes('getByRole("button", { name: "Sign out", exact: true })'), detail: `${outcome('TC-005')?.status} ${members('TC-005')}` },
    { name: 'the model was asked for a locator only where the page could not decide: never for the shared Sign in locator', pass: runner.locatorsAsked.join() === 'upgradeButton,signOutButton', detail: runner.locatorsAsked.join() },
    { name: 'TC-006 is not healed: nothing on the page stands for its button, and its locator is unchanged', pass: outcome('TC-006')?.status === HEAL_STATUS.NO_FIX && pageObject.includes('getByRole("button", { name: "Upgrade plan", exact: true })'), detail: outcome('TC-006')?.status },
    { name: 'the spec that uses the page object is unchanged, and approving names the page object as the file changed', pass: fs.readFileSync(PAGE_SPEC_FILE, 'utf-8') === PAGE_SPEC && String(healed('TC-004')?.changedFiles) === 'reports/heal-eval/pages/HealPage.ts', detail: String(healed('TC-004')?.changedFiles) },
    { name: 'the run names the spec file it executed and its verdict is FAILED, with every expected test run', pass: results.specFilesRun.length === 2 && results.runStatus === 'FAILED' && results.notRunTests.length === 0, detail: `${results.runStatus} ${JSON.stringify(results.specFilesRun)}` },
    { name: "the main run's report still holds the six tests", pass: countTests(readJson(MAIN_REPORT)) === 6 },
    { name: "the progress stream is the main run's, ended", pass: progress.some((e) => e.t === 'end') && progress.filter((e) => e.t === 'test' && e.final).length === 5 },
    { name: 'nothing is remembered before the run is approved', pass: runner.remembered.length === 0 },
  ];
}

async function main(): Promise<Check[]> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(SPECS_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(PAGE_FILE), { recursive: true });
  fs.writeFileSync(SPEC_FILE, SPEC, 'utf-8');
  fs.writeFileSync(PAGE_SPEC_FILE, PAGE_SPEC, 'utf-8');
  fs.writeFileSync(PAGE_FILE, PAGE_OBJECT, 'utf-8');
  const app = await startApp(ACCOUNT);
  try {
    const runner: any = new EvalRunner();
    // The reviewed files are named, as the code review names them, so the run executes those files and expects their six tests
    const expectedTests = [
      ...['TC-001', 'TC-002', 'TC-003'].map((tcKey) => ({ tcKey, specFile: SPEC_FILE })),
      ...['TC-004', 'TC-005', 'TC-006'].map((tcKey) => ({ tcKey, specFile: PAGE_SPEC_FILE })),
    ];
    const input = {
      reviewedScripts: { specFiles: [SPEC_FILE, PAGE_SPEC_FILE] }, playwrightConfig: CONFIG, specsDir: SPECS_DIR, expectedTests,
    };
    const env = { ...runner._buildEnv(), HEAL_EVAL_SPECS_DIR: SPECS_DIR, HEAL_EVAL_BASE_URL: app.baseURL };
    const healing = await runner._startHealing();
    const raw = await runner.executeTests(input, env);
    const suiteEndedAt = Date.now();
    const results = await runner._healAndVerify(healing, raw, env, input);
    const checks = evaluate(runner, results, suiteEndedAt);
    // What the stage does once its gate is approved
    await runner._rememberHeals(runner._heals);
    checks.push({ name: 'on approval only the verified heals are remembered', pass: runner.remembered.map((h: HealProposal) => h.tcKey).sort().join() === 'TC-001,TC-004,TC-005' });
    revertHeals(runner._heals.filter((heal: HealProposal) => heal.status === HEAL_STATUS.VERIFIED));
    checks.push({ name: 'putting the heals back restores the spec and the page object byte for byte', pass: fs.readFileSync(SPEC_FILE, 'utf-8') === SPEC && fs.readFileSync(PAGE_FILE, 'utf-8') === PAGE_OBJECT });
    return checks;
  } finally {
    await app.close();
  }
}

main().then((checks) => {
  /* eslint-disable no-console -- CLI output */
  console.log('\nIn-run healing check');
  checks.forEach((check) => console.log(`  ${check.pass ? 'PASS' : 'FAIL'}  ${check.name}${check.detail ? `  (${check.detail})` : ''}`));
  const failed = checks.filter((check) => !check.pass).length;
  console.log(`\n${failed === 0 ? 'PASSED' : 'FAILED'}: ${checks.length - failed} of ${checks.length} expectations hold`);
  process.exit(failed === 0 ? 0 : 1);
}).catch((err) => {
  console.error(`In-run healing check could not run: ${err.stack || err.message}`);
  process.exit(2);
});
