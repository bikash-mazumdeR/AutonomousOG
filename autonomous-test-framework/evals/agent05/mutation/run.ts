'use strict';

/**
 * @fileoverview Agent 05 mutation check — the one eval that tests the stage's central promise: a generated test passes
 * only when the application genuinely behaves as approved.
 *
 * 1. Serves a small local application (app.ts) with a sign-in page and a dashboard.
 * 2. Runs Agent 05's UI generation on four approved test cases exactly as the stage does: live discovery in a browser,
 *    the real model for navigation plans and test bodies, validation, and rendering of the page object and spec.
 * 3. Runs the generated spec against the correct application (every test must pass) and against each broken variant
 *    (every test whose expected result the variant breaks must fail). A test that passes on a variant it should catch
 *    asserts less than its test case says.
 *
 * Usage: npm run eval:agent05:mutation
 * Output: reports/mutation/agent05/ (generated files) and reports/json/agent05-mutation.json
 * Exit code: 0 when all four are generated, all pass on the correct app and every expected failure happens; 1 when not;
 * 2 when the runner itself fails.
 */

import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { FRAMEWORK_CONFIG } from '../../../config/framework.config';
import { ResolvedAutProfile, validateAutProfile } from '../../../core/aut/AutProfile';
import { ProjectPaths } from '../../../core/aut/projectPaths';
import { llmClient } from '../../../core/llm/LLMClient';
import { LLM_SETTINGS, STAGE_ID } from '../../../agents/05-playwright-script-generator/constants';
import { ChatFn } from '../../../agents/05-playwright-script-generator/types';
import { AutomationTestCase } from '../../../agents/05-playwright-script-generator/contracts/automationTestCase';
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
/** Stand-in account of the local application; never a real credential. */
const ACCOUNT = { email: 'owner@mutation.test', password: 'Mutation-Pass-1' };
const FIXTURE = { wrongPassword: 'not-the-password' };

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

/** Generates the page object and spec exactly as the UI sub-agent does in a stage run, and writes them. */
async function generate(profile: ResolvedAutProfile, testCases: AutomationTestCase[]) {
  const paths = outputPaths();
  fs.rmSync(OUT, { recursive: true, force: true });
  [paths.specsDir, paths.pagesDir, paths.fixturesDir, paths.pageMapsDir].forEach((dir) => fs.mkdirSync(dir, { recursive: true }));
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
  fs.writeFileSync(paths.fixtureFile, JSON.stringify(FIXTURE, null, 2));
  result.files.forEach((file) => fs.writeFileSync(file.path, file.content, 'utf-8'));
  return { result, paths };
}

/** Runs the generated spec against the application's current variant; returns pass/fail per test case key. */
function runSpecs(app: MutationApp, specsDir: string): Map<string, boolean> {
  const reportFile = path.join(OUT, `results-${app.variant}.json`);
  spawnSync(process.execPath, [PLAYWRIGHT_CLI, 'test', `--config=${PLAYWRIGHT_CONFIG}`], {
    cwd: ROOT,
    env: {
      ...process.env, MUT_APP_BASE_URL: app.baseURL, MUTATION_SPECS_DIR: specsDir, MUTATION_REPORT_FILE: reportFile,
    },
    encoding: 'utf-8',
    timeout: 300000,
  });
  if (!fs.existsSync(reportFile)) throw new Error(`Playwright produced no report for the ${app.variant} variant.`);
  const passed = new Map<string, boolean>();
  const walk = (suite: any) => {
    (suite.specs || []).forEach((spec: any) => {
      const key = String(spec.title).match(/\[(TC-\d+)\]/)?.[1];
      if (key) passed.set(key, spec.ok === true && (spec.tests || []).every((t: any) => (t.results || []).every((r: any) => r.status === 'passed')));
    });
    (suite.suites || []).forEach(walk);
  };
  (JSON.parse(fs.readFileSync(reportFile, 'utf-8')).suites || []).forEach(walk);
  return passed;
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

async function main(): Promise<number> {
  process.env.MUT_APP_EMAIL = ACCOUNT.email;
  process.env.MUT_APP_PASSWORD = ACCOUNT.password;
  const app = await startApp(ACCOUNT);
  process.env.MUT_APP_BASE_URL = app.baseURL;
  try {
    const testCases: AutomationTestCase[] = JSON.parse(fs.readFileSync(path.join(__dirname, 'test-cases.json'), 'utf-8'));
    console.log(`Agent 05 mutation check — ${testCases.length} test cases, ${MUTANTS.length} broken variants, app at ${app.baseURL}`);
    const started = Date.now();
    const { result, paths } = await generate(loadProfile(app.baseURL), testCases);
    const generated = result.outcomes.filter((o) => o.status === 'GENERATED').map((o) => o.tcKey).sort();
    result.outcomes.filter((o) => o.status !== 'GENERATED').forEach((o) => console.log(`  ${o.tcKey} ${o.status}: `
      + `${(o.missing || []).map((m) => `${m.kind}: ${m.detail}`).join('; ') || (o.errors || []).slice(0, 2).join(' | ')}`));
    console.log(`Generated ${generated.length}/${testCases.length} in ${((Date.now() - started) / 1000).toFixed(0)} s → ${path.relative(ROOT, paths.specsDir)}`);

    const results: VariantResult[] = [];
    if (generated.length > 0) {
      for (const variant of [CORRECT, ...MUTANTS.map((m) => m.id)]) {
        const mutant = MUTANTS.find((m) => m.id === variant);
        app.variant = variant;
        const outcome = judge(variant, runSpecs(app, paths.specsDir), generated, mutant?.killedBy || [], mutant?.breaks);
        results.push(outcome);
        const verdict = variant === CORRECT
          ? (outcome.unexpected.length === 0 ? '✔ all pass' : `✖ false failures: ${outcome.unexpected.join(', ')}`)
          : (outcome.survivors.length === 0 ? `✔ caught by ${outcome.failed.join(', ') || '—'}` : `✖ survived ${outcome.survivors.join(', ')}`);
        console.log(`  ${variant.padEnd(16)} ${verdict}${mutant ? `  (${mutant.breaks})` : ''}`);
      }
    }

    const pairs = results.reduce((n, r) => n + r.expectedFailures.length, 0);
    const killed = results.reduce((n, r) => n + r.expectedFailures.length - r.survivors.length, 0);
    const falseFailures = results.find((r) => r.variant === CORRECT)?.unexpected.length ?? 0;
    const passed = generated.length === testCases.length && falseFailures === 0 && killed === pairs && results.length > 0;
    const usage = llmClient.getStageUsage(STAGE_ID);
    console.log(`\nGenerated ${generated.length}/${testCases.length} | false failures ${falseFailures} | expected failures caught ${killed}/${pairs}`
      + ` | tokens ${usage.totalTokens} (≈ $${usage.estimatedCostUSD.toFixed(3)}) | ${passed ? 'PASSED' : 'FAILED'}`);
    fs.mkdirSync(path.dirname(REPORT_FILE), { recursive: true });
    fs.writeFileSync(REPORT_FILE, JSON.stringify({
      ranAt: new Date().toISOString(), passed, generated, outcomes: result.outcomes, variants: results, usage,
    }, null, 2));
    console.log(`Report: ${path.relative(ROOT, REPORT_FILE)}`);
    return passed ? 0 : 1;
  } finally {
    await app.close();
  }
}

main().then((code) => process.exit(code)).catch((error) => {
  console.error('Agent 05 mutation check failed to run:', error.message);
  process.exit(2);
});
