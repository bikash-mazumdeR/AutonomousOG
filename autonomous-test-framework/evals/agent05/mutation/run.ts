'use strict';

/**
 * @fileoverview Agent 05 mutation check — the one eval that tests the stage's central promise: a generated test passes
 * only when the application genuinely behaves as approved.
 *
 * 1. Serves a small local application (app.ts): a sign-in page (slow real POST, role=alert banner, visually hidden
 *    Remember me toggled through its label, 30-day remembered session, show/hide password, a fixed Tab order) and a
 *    dashboard. Nothing is simulated: no route is intercepted and no gateway is faked.
 * 2. Produces one spec for the approved test cases, either
 *    - live (default): Agent 05's UI generation exactly as the stage runs it — discovery in a browser, the real model
 *      for navigation plans and test bodies, validation, rendering of the page object and spec; or
 *    - frozen (--frozen): the pre-generated bodies in frozen/test-bodies.json rendered with the stage's spec renderer
 *      against the hand-written frozen/MutationPage.ts — no model, no discovery. This checks the app, the mutants and
 *      the harness helpers offline, and is what CI runs.
 * 3. Runs the spec against the correct application (every test must pass) and against each broken variant (every
 *    test whose expected result the variant breaks must fail). A test that passes on a variant it should catch asserts
 *    less than its test case says.
 *
 * Usage: npm run eval:agent05:mutation -- [--frozen]
 * Output: reports/mutation/agent05/ (generated files) and reports/json/agent05-mutation.json
 * Exit code: 0 when every test case is generated, all pass on the correct app and every expected failure happens;
 * 1 when not; 2 when the runner itself fails.
 */

import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import { FRAMEWORK_CONFIG } from '../../../config/framework.config';
import { ResolvedAutProfile, validateAutProfile } from '../../../core/aut/AutProfile';
import {
  FRAMEWORK_ENV_HELPER, FRAMEWORK_STORAGE_HELPER, ProjectPaths,
} from '../../../core/aut/projectPaths';
import { llmClient } from '../../../core/llm/LLMClient';
import { LLM_SETTINGS, STAGE_ID } from '../../../agents/05-playwright-script-generator/constants';
import { ChatFn } from '../../../agents/05-playwright-script-generator/types';
import { AutomationTestCase } from '../../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { TestOutcome } from '../../../agents/05-playwright-script-generator/generation/testBodyGenerator';
import { importPath, renderUiSpec } from '../../../agents/05-playwright-script-generator/rendering/specRenderer';
import { UIScriptGenerator } from '../../../agents/05-playwright-script-generator/sub-agents/ui-script-generator';
import { agentSecrets, redactMessages } from '../../../agents/05-playwright-script-generator/secrets/secretGuard';
import {
  CORRECT, MUTANTS, MutationApp, startApp,
} from './app';

const ROOT = path.resolve(__dirname, '../../..');
const OUT = path.join(ROOT, 'reports', 'mutation', 'agent05');
const REPORT_FILE = path.join(ROOT, 'reports', 'json', 'agent05-mutation.json');
const PLAYWRIGHT_CONFIG = path.join(__dirname, 'playwright.config.ts');
const PLAYWRIGHT_CLI = require.resolve('@playwright/test/cli');
/** Upper bound for one Playwright run over every variant. */
const PLAYWRIGHT_RUN_TIMEOUT_MS = 900000;
const FROZEN_BODIES = path.join(__dirname, 'frozen', 'test-bodies.json');
const FROZEN_POM = path.join(__dirname, 'frozen', 'MutationPage.ts');
const FROZEN_PAGE_OBJECT = 'MutationPage';
/** Stand-in account of the local application; never a real credential. */
const ACCOUNT = { email: 'owner@mutation.test', password: 'Mutation-Pass-1' };
/** Non-secret values the test cases bind by fixture key. */
const FIXTURE = { wrongPassword: 'not-the-password', whitespaceEmail: '   ', whitespacePassword: '  ' };

function outputPaths(): ProjectPaths {
  return {
    slug: 'mutation',
    configDir: __dirname,
    profileFile: path.join(__dirname, 'aut-profile.json'),
    learningsDir: path.join(__dirname, 'learnings'),
    testsRoot: OUT,
    featuresDir: path.join(OUT, 'features'),
    specsDir: path.join(OUT, 'specs'),
    pagesDir: path.join(OUT, 'pages'),
    pageMapsDir: path.join(OUT, 'page-maps'),
    surveyDir: path.join(OUT, 'survey'),
    fixturesDir: path.join(OUT, 'fixtures'),
    fixtureFile: path.join(OUT, 'fixtures', 'test-data.json'),
    k6Dir: path.join(OUT, 'k6'),
    manifestFile: path.join(OUT, 'automation-manifest.json'),
  };
}

function loadProfile(baseURL: string): ResolvedAutProfile {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'aut-profile.json'), 'utf-8'));
  const errors = validateAutProfile(raw);
  if (errors.length > 0) throw new Error(`Invalid mutation app profile: ${errors.join('; ')}`);
  return { ...raw, slug: 'mutation', baseURL };
}

const quietLogger = {
  info: () => undefined,
  debug: () => undefined,
  warn: (message: string, meta?: unknown) => console.log(`  ! ${message}${meta ? ` ${JSON.stringify(meta)}` : ''}`),
  error: (message: string, meta?: unknown) => console.log(`  ✖ ${message}${meta ? ` ${JSON.stringify(meta)}` : ''}`),
};

function prepareOutput(): ProjectPaths {
  const paths = outputPaths();
  fs.rmSync(OUT, { recursive: true, force: true });
  [paths.specsDir, paths.pagesDir, paths.fixturesDir, paths.pageMapsDir].forEach((dir) => fs.mkdirSync(dir, { recursive: true }));
  fs.writeFileSync(paths.fixtureFile, JSON.stringify(FIXTURE, null, 2));
  return paths;
}

/** Generates the page object and spec exactly as the UI sub-agent does in a stage run, and writes them. */
async function generateLive(profile: ResolvedAutProfile, testCases: AutomationTestCase[]): Promise<{ outcomes: TestOutcome[]; paths: ProjectPaths }> {
  const paths = prepareOutput();
  const known = agentSecrets(profile);
  const chat: ChatFn = async (messages, options) => (await llmClient.chat(STAGE_ID, {
    messages: redactMessages(messages, known), temperature: LLM_SETTINGS.TEMPERATURE, max_tokens: LLM_SETTINGS.MAX_TOKENS, json: options?.json, traceLabel: options?.traceLabel,
  })).text || '';
  const result = await new UIScriptGenerator().generate(testCases, {
    projectSlug: 'mutation',
    featureId: 'F-01',
    featureKey: 'Mutation',
    sourceReviewId: 'mutation',
    profile,
    paths,
    fixtureValues: FIXTURE,
    priorReviewFindings: [],
    chat,
    maxRetries: FRAMEWORK_CONFIG.selfReviewRetries,
    concurrency: Math.max(1, FRAMEWORK_CONFIG.maxThreads),
    headless: true,
    authenticate: false,
    logger: quietLogger,
  });
  result.files.forEach((file) => fs.writeFileSync(file.path, file.content, 'utf-8'));
  return { outcomes: result.outcomes, paths };
}

/**
 * Renders the pre-generated bodies into a spec with the stage's spec renderer, against the hand-written page object.
 * A test case without a frozen body is reported NEEDS_CONTEXT, so the check fails until one is written.
 */
function generateFrozen(testCases: AutomationTestCase[]): { outcomes: TestOutcome[]; paths: ProjectPaths } {
  const paths = prepareOutput();
  const bodies: Record<string, string[] | string> = JSON.parse(fs.readFileSync(FROZEN_BODIES, 'utf-8'));
  const bodyOf = (tcKey: string): string | undefined => {
    const body = bodies[tcKey];
    return Array.isArray(body) ? body.join('\n') : typeof body === 'string' ? body : undefined;
  };
  const tests = testCases.flatMap((tc) => (bodyOf(tc.tcKey) ? [{ tc, body: bodyOf(tc.tcKey) as string }] : []));
  const spec = renderUiSpec({
    projectSlug: 'mutation',
    featureId: 'F-01',
    sourceReviewId: 'frozen',
    pageObject: FROZEN_PAGE_OBJECT,
    pomImport: importPath(paths.specsDir, FROZEN_POM),
    fixtureImport: importPath(paths.specsDir, paths.fixtureFile),
    envImport: importPath(paths.specsDir, FRAMEWORK_ENV_HELPER),
    storageImport: importPath(paths.specsDir, FRAMEWORK_STORAGE_HELPER),
    tests,
  });
  fs.writeFileSync(path.join(paths.specsDir, 'Mutation.spec.ts'), spec, 'utf-8');
  const outcomes: TestOutcome[] = testCases.map((tc) => (bodyOf(tc.tcKey)
    ? { tcKey: tc.tcKey, status: 'GENERATED', body: bodyOf(tc.tcKey), attempts: 0 }
    : { tcKey: tc.tcKey, status: 'NEEDS_CONTEXT', missing: [{ kind: 'EXPECTED_RESULT', detail: `no frozen body in ${path.relative(ROOT, FROZEN_BODIES)}` }], attempts: 0 }));
  return { outcomes, paths };
}

/** What one Playwright run recorded: per variant, pass/fail per test case key, and the first error of each failure. */
interface SpecResults {
  passed: Map<string, Map<string, boolean>>;
  reasons: Map<string, string[]>;
}

/**
 * Runs the generated spec once against every variant's server (one Playwright project per variant, in parallel);
 * returns pass/fail per variant and test case key.
 */
/**
 * Runs the Playwright CLI and resolves with its output when it exits. The variant servers live in this process, so
 * the runner must stay on the event loop while the tests run: a synchronous spawn would block it and every
 * navigation would time out.
 */
function runPlaywright(env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [PLAYWRIGHT_CLI, 'test', `--config=${PLAYWRIGHT_CONFIG}`], { cwd: ROOT, env });
    let output = '';
    child.stdout.on('data', (chunk) => { output += String(chunk); });
    child.stderr.on('data', (chunk) => { output += String(chunk); });
    const timer = setTimeout(() => child.kill(), PLAYWRIGHT_RUN_TIMEOUT_MS);
    child.on('close', () => { clearTimeout(timer); resolve(output); });
  });
}

async function runSpecs(apps: Map<string, MutationApp>, specsDir: string): Promise<SpecResults> {
  const reportFile = path.join(OUT, 'results.json');
  const variants = [...apps.entries()].map(([name, app]) => ({ name, baseURL: app.baseURL }));
  const output = await runPlaywright({
    ...process.env, MUTATION_SPECS_DIR: specsDir, MUTATION_REPORT_FILE: reportFile, MUTATION_VARIANTS: JSON.stringify(variants),
  });
  if (!fs.existsSync(reportFile)) throw new Error(`Playwright produced no report.\n${output.slice(-2000)}`);
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf-8'));
  const passed = new Map<string, Map<string, boolean>>(variants.map((v) => [v.name, new Map()]));
  const reasons = new Map<string, string[]>(variants.map((v) => [v.name, []]));
  const walk = (suite: any) => {
    (suite.specs || []).forEach((spec: any) => {
      const key = String(spec.title).match(/\[(TC-\d+)\]/)?.[1];
      if (!key) return;
      (spec.tests || []).forEach((t: any) => {
        const results: any[] = t.results || [];
        const ok = results.length > 0 && results.every((r) => r.status === 'passed');
        passed.get(t.projectName)?.set(key, ok);
        const error = results.map((r) => r.error?.message).find(Boolean);
        if (!ok && error) reasons.get(t.projectName)?.push(`${key}: ${String(error).split('\n')[0].slice(0, 200)}`);
      });
    });
    (suite.suites || []).forEach(walk);
  };
  (report.suites || []).forEach(walk);
  (report.errors || []).forEach((error: any) => console.log(`  ✖ ${String(error.message || error).split('\n')[0]}`));
  return { passed, reasons };
}

interface VariantResult {
  variant: string;
  breaks?: string;
  /** Test cases that must fail here (CORRECT: none) and were generated. */
  expectedFailures: string[];
  failed: string[];
  /** Tests that should have failed but passed: they do not check what their test case says. */
  survivors: string[];
  /** Tests that failed although this variant does not break them (on CORRECT: a false failure). */
  unexpected: string[];
}

function judge(variant: string, passed: Map<string, boolean>, generated: string[], killedBy: string[], breaks?: string): VariantResult {
  const expected = killedBy.filter((key) => generated.includes(key));
  const failed = generated.filter((key) => passed.get(key) !== true);
  return {
    variant,
    breaks,
    expectedFailures: expected,
    failed,
    survivors: expected.filter((key) => passed.get(key) === true),
    unexpected: variant === CORRECT ? failed : [],
  };
}

/** One server per variant, so every variant is tested in the same Playwright run. */
async function startApps(): Promise<Map<string, MutationApp>> {
  const apps = new Map<string, MutationApp>();
  for (const variant of [CORRECT, ...MUTANTS.map((m) => m.id)]) {
    // eslint-disable-next-line no-await-in-loop -- a handful of local servers, started in order
    const app = await startApp(ACCOUNT);
    app.variant = variant;
    apps.set(variant, app);
  }
  return apps;
}

async function main(): Promise<number> {
  const frozen = process.argv.slice(2).includes('--frozen');
  process.env.MUT_APP_EMAIL = ACCOUNT.email;
  process.env.MUT_APP_PASSWORD = ACCOUNT.password;
  const apps = await startApps();
  const correctApp = apps.get(CORRECT) as MutationApp;
  process.env.MUT_APP_BASE_URL = correctApp.baseURL;
  try {
    const testCases: AutomationTestCase[] = JSON.parse(fs.readFileSync(path.join(__dirname, 'test-cases.json'), 'utf-8'));
    const unknownKills = MUTANTS.flatMap((m) => m.killedBy).filter((key) => !testCases.some((tc) => tc.tcKey === key));
    if (unknownKills.length > 0) throw new Error(`MUTANTS name test cases that do not exist: ${[...new Set(unknownKills)].join(', ')}`);
    console.log(`Agent 05 mutation check (${frozen ? 'frozen bodies' : 'live generation'}) — ${testCases.length} test cases, ${MUTANTS.length} broken variants, app at ${correctApp.baseURL}`);
    const started = Date.now();
    const { outcomes, paths } = frozen ? generateFrozen(testCases) : await generateLive(loadProfile(correctApp.baseURL), testCases);
    const generated = outcomes.filter((o) => o.status === 'GENERATED').map((o) => o.tcKey).sort();
    outcomes.filter((o) => o.status !== 'GENERATED').forEach((o) => console.log(`  ${o.tcKey} ${o.status}: `
      + `${(o.missing || []).map((m) => `${m.kind}: ${m.detail}`).join('; ') || (o.errors || []).slice(0, 2).join(' | ')}`));
    console.log(`Generated ${generated.length}/${testCases.length} in ${((Date.now() - started) / 1000).toFixed(0)} s → ${path.relative(ROOT, paths.specsDir)}`);

    const results: VariantResult[] = [];
    if (generated.length > 0) {
      const specResults = await runSpecs(apps, paths.specsDir);
      for (const variant of apps.keys()) {
        const mutant = MUTANTS.find((m) => m.id === variant);
        const outcome = judge(variant, specResults.passed.get(variant) || new Map(), generated, mutant?.killedBy || [], mutant?.breaks);
        results.push(outcome);
        const verdict = variant === CORRECT
          ? (outcome.unexpected.length === 0 ? '✔ all pass' : `✖ false failures: ${outcome.unexpected.join(', ')}`)
          : (outcome.survivors.length === 0 ? `✔ caught by ${outcome.failed.join(', ') || '—'}` : `✖ survived ${outcome.survivors.join(', ')}`);
        console.log(`  ${variant.padEnd(24)} ${verdict}${mutant ? `  (${mutant.breaks})` : ''}`);
        if (variant === CORRECT && outcome.unexpected.length > 0) (specResults.reasons.get(variant) || []).forEach((reason) => console.log(`      ${reason}`));
      }
    }

    const pairs = results.reduce((n, r) => n + r.expectedFailures.length, 0);
    const killed = results.reduce((n, r) => n + r.expectedFailures.length - r.survivors.length, 0);
    const falseFailures = results.find((r) => r.variant === CORRECT)?.unexpected.length ?? 0;
    const uncaught = MUTANTS.filter((m) => !results.some((r) => r.variant === m.id && r.failed.length > 0)).map((m) => m.id);
    const passed = generated.length === testCases.length && falseFailures === 0 && killed === pairs && uncaught.length === 0 && results.length > 0;
    const usage = llmClient.getStageUsage(STAGE_ID);
    console.log(`\nGenerated ${generated.length}/${testCases.length} | false failures ${falseFailures} | expected failures caught ${killed}/${pairs}`
      + ` | mutants caught ${MUTANTS.length - uncaught.length}/${MUTANTS.length}${uncaught.length > 0 ? ` (uncaught: ${uncaught.join(', ')})` : ''}`
      + ` | tokens ${usage.totalTokens} (≈ $${usage.estimatedCostUSD.toFixed(3)}) | ${((Date.now() - started) / 1000).toFixed(0)} s | ${passed ? 'PASSED' : 'FAILED'}`);
    fs.mkdirSync(path.dirname(REPORT_FILE), { recursive: true });
    fs.writeFileSync(REPORT_FILE, JSON.stringify({
      ranAt: new Date().toISOString(), mode: frozen ? 'frozen' : 'live', passed, generated, outcomes, variants: results, uncaught, usage,
    }, null, 2));
    console.log(`Report: ${path.relative(ROOT, REPORT_FILE)}`);
    return passed ? 0 : 1;
  } finally {
    await Promise.all([...apps.values()].map((app) => app.close()));
  }
}

main().then((code) => process.exit(code)).catch((error) => {
  console.error('Agent 05 mutation check failed to run:', error.message);
  process.exit(2);
});
