'use strict';

/**
 * @fileoverview Agent 05 eval suite runner. Generates test bodies with the real LLM from each case's frozen input — the
 * approved test cases with their data bindings and what discovery verified (page contract, flows, states, precondition
 * actions) — through the same prompt, redaction, validation and retry loop the stage runs, without a browser, pipeline
 * state, files or an approval gate. Frozen input keeps the score independent of the live application and of Agents 01-04.
 *
 * Cases live in evals/agent05/cases/<name>/case.json (application-agnostic, synthetic) and in
 * projects/<project>/evals/agent05/<name>/case.json (a project's own, frozen with freeze.ts).
 *
 * Usage: npm run eval:agent05 -- [--case=<name>] [--repeat=<n>]
 * Exit code: 0 when every bar is met, 1 when any is not, 2 when the runner itself fails.
 */

import * as fs from 'fs';
import * as path from 'path';
import { FRAMEWORK_CONFIG } from '../../config/framework.config';
import { loadAutProfile } from '../../core/aut/AutProfile';
import { projectPaths } from '../../core/aut/projectPaths';
import { KnownSecret } from '../../core/aut/knownSecrets';
import { llmClient } from '../../core/llm/LLMClient';
import { LLM_SETTINGS, STAGE_ID } from '../../agents/05-playwright-script-generator/constants';
import { ChatFn } from '../../agents/05-playwright-script-generator/types';
import { AutomationTestCase } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { TestOutcome, generateTestBodies } from '../../agents/05-playwright-script-generator/generation/testBodyGenerator';
import { renderApiSpec, renderUiSpec } from '../../agents/05-playwright-script-generator/rendering/specRenderer';
import { loadGenerationPrompt } from '../../agents/05-playwright-script-generator/sub-agents/shared/generation-utils';
import { credentialSecrets } from '../../agents/05-playwright-script-generator/sub-agents/shared/featureContext';
import { agentSecrets, redactMessages } from '../../agents/05-playwright-script-generator/secrets/secretGuard';
import {
  CaseScore, EvalCase, Thresholds, emptyScore, scoreCase, summarize,
} from './scoring';

const ROOT = path.resolve(__dirname, '../..');
const SUITE_CASES = path.join(__dirname, 'cases');
const PROJECTS = path.join(ROOT, 'projects');
const THRESHOLDS_FILE = path.join(__dirname, 'thresholds.json');
const REPORT_FILE = path.join(ROOT, 'reports/json/agent05-eval.json');

function argValue(name: string): string | undefined {
  const arg = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return arg ? arg.slice(name.length + 3) : undefined;
}

function caseFilesIn(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).map((entry) => path.join(dir, entry, 'case.json')).filter((file) => fs.existsSync(file));
}

function discoverCases(): EvalCase[] {
  const projectDirs = fs.existsSync(PROJECTS) ? fs.readdirSync(PROJECTS).map((p) => path.join(PROJECTS, p, 'evals', 'agent05')) : [];
  return [...caseFilesIn(SUITE_CASES), ...projectDirs.flatMap(caseFilesIn)].map((file) => JSON.parse(fs.readFileSync(file, 'utf-8')));
}

/** Secrets as production resolves them — the case's project profile — plus a synthetic case's stand-ins. */
function secretsFor(evalCase: EvalCase): { validator: Array<{ name: string; value: string }>; known: KnownSecret[] } {
  const profile = evalCase.projectId ? loadAutProfile(evalCase.projectId) : undefined;
  const standIns = Object.entries(evalCase.secrets || {});
  return {
    validator: [...(profile ? credentialSecrets(profile) : []), ...standIns.map(([name, value]) => ({ name, value }))],
    known: [...(profile ? agentSecrets(profile) : []), ...standIns.map(([name, value]) => ({ value, placeholder: `{{${name}}}` }))],
  };
}

/** The same model call the stage makes (Agent 05 settings, every message redacted). */
function chatFor(known: KnownSecret[]): ChatFn {
  return async (messages, options) => (await llmClient.chat(STAGE_ID, {
    messages: redactMessages(messages, known), temperature: LLM_SETTINGS.TEMPERATURE, max_tokens: LLM_SETTINGS.MAX_TOKENS, json: options?.json, traceLabel: options?.traceLabel,
  })).text || '';
}

function harnessFor(evalCase: EvalCase): (tc: AutomationTestCase, body: string) => string {
  const base = {
    projectSlug: evalCase.projectId || 'eval', featureId: evalCase.testCases[0]?.featureId || 'F-01', sourceReviewId: 'eval',
    fixtureImport: '../fixtures/test-data.json', envImport: '../../../helpers/env',
  };
  if (evalCase.mode === 'API') return (tc, body) => renderApiSpec({ ...base, tests: [{ tc, body }] });
  if (evalCase.mode !== 'UI' || !evalCase.contract) throw new Error(`Case "${evalCase.name}": only UI (with a contract) and API cases are supported.`);
  const { pageObject } = evalCase.contract;
  return (tc, body) => renderUiSpec({
    ...base, pageObject, pomImport: `../pages/${pageObject}`, storageImport: '../../../helpers/storage', tests: [{ tc, body }],
  });
}

const toMap = <T>(record?: Record<string, T>) => (record ? new Map(Object.entries(record)) : undefined);

async function generate(evalCase: EvalCase): Promise<{ outcomes: TestOutcome[]; secretValues: string[] }> {
  const secrets = secretsFor(evalCase);
  const learningsDir = evalCase.projectId ? projectPaths(evalCase.projectId).learningsDir : null;
  const outcomes = await generateTestBodies({
    mode: evalCase.mode,
    featureId: evalCase.testCases[0]?.featureId || 'F-01',
    testCases: evalCase.testCases,
    contract: evalCase.contract,
    systemPrompt: loadGenerationPrompt(evalCase.mode, learningsDir),
    priorReviewFindings: [],
    storageKeys: evalCase.storageKeys,
    maxRetries: FRAMEWORK_CONFIG.selfReviewRetries,
    concurrency: Math.max(1, FRAMEWORK_CONFIG.maxThreads),
    secrets: secrets.validator,
    flowsByTcKey: toMap(evalCase.flowsByTcKey),
    verifiedStatesByTcKey: toMap(evalCase.verifiedStatesByTcKey),
    preconditionActionsByTcKey: toMap(evalCase.preconditionActionsByTcKey),
    renderHarness: harnessFor(evalCase),
  }, chatFor(secrets.known));
  return { outcomes, secretValues: secrets.validator.map((secret) => secret.value) };
}

function printCase(score: CaseScore): void {
  if (score.error) {
    console.log(`\n✖ ${score.name}: ERROR ${score.error}`);
    return;
  }
  console.log(`\n• ${score.name}`);
  console.log(`  ${score.testCases} test cases | generated ${score.generated} | decisions ${score.decisions.correct}/${score.decisions.total}`
    + ` | gap kinds ${score.gapKinds.correct}/${score.gapKinds.total} | step elements ${score.stepMembers.hit}/${score.stepMembers.total}`
    + ` | first attempt ${score.firstAttempt.valid}/${score.firstAttempt.total} | quoted as text ${score.quotedAsText.asText}/${score.quotedAsText.total}`);
  [
    ...score.decisions.wrong,
    ...score.gapKinds.wrong,
    ...score.stepMembers.missed,
    ...score.mustCall.missed,
    ...score.blocked.map((line) => `BLOCKED ${line}`),
    ...score.secretsLeaked.map((key) => `${key} writes out a secret`),
    ...score.twinsDisagree.map((line) => `twins disagree: ${line}`),
  ].forEach((line) => console.log(`    - ${line}`));
}

async function runCase(evalCase: EvalCase, repeat: number): Promise<CaseScore[]> {
  const scores: CaseScore[] = [];
  for (let run = 1; run <= repeat; run += 1) {
    const name = repeat > 1 ? `${evalCase.name} #${run}` : evalCase.name;
    const started = Date.now();
    // eslint-disable-next-line no-await-in-loop -- sequential: one provider, and runs are compared
    const score = await generate(evalCase)
      .then(({ outcomes, secretValues }) => ({ ...scoreCase(evalCase, outcomes, secretValues), name }))
      .catch((error: Error) => emptyScore(name, error.message));
    printCase(score);
    console.log(`  (${((Date.now() - started) / 1000).toFixed(0)} s)`);
    scores.push(score);
  }
  return scores;
}

async function main(): Promise<number> {
  const filter = argValue('case');
  const repeat = Math.max(1, Number(argValue('repeat') || 1));
  const thresholds: Thresholds = JSON.parse(fs.readFileSync(THRESHOLDS_FILE, 'utf-8'));
  const cases = discoverCases().filter((evalCase) => !filter || evalCase.name.includes(filter));
  if (cases.length === 0) throw new Error(filter ? `No eval case matches "${filter}".` : 'No eval cases found.');

  console.log(`Agent 05 eval — ${cases.length} case(s), ${repeat} run(s) each`);
  const scores: CaseScore[] = [];
  for (const evalCase of cases) {
    // eslint-disable-next-line no-await-in-loop -- sequential, one provider
    scores.push(...await runCase(evalCase, repeat));
  }

  const { metrics, passed } = summarize(scores, thresholds);
  const usage = llmClient.getStageUsage(STAGE_ID);
  console.log('\nMetric                                        Value     Bar');
  metrics.forEach((m) => {
    const value = Number.isInteger(m.value) ? String(m.value) : m.value.toFixed(2);
    const mark = m.informational ? 'ℹ' : m.pass ? '✔' : '✖';
    console.log(`${mark} ${m.name.padEnd(44)}${value.padStart(6)}   ${m.informational ? '—' : `${m.kind === 'max' ? '≤' : '≥'} ${m.bar}`}`);
  });
  console.log(`\nTokens: ${usage.totalTokens} (≈ $${usage.estimatedCostUSD.toFixed(3)}) | Suite ${passed ? 'PASSED' : 'FAILED'}`);

  fs.mkdirSync(path.dirname(REPORT_FILE), { recursive: true });
  fs.writeFileSync(REPORT_FILE, JSON.stringify({
    ranAt: new Date().toISOString(), repeat, passed, metrics, usage, cases: scores,
  }, null, 2), 'utf-8');
  console.log(`Report: ${path.relative(ROOT, REPORT_FILE)}`);
  return passed ? 0 : 1;
}

main().then((code) => process.exit(code)).catch((error) => {
  console.error('Agent 05 eval failed to run:', error.message);
  process.exit(2);
});
