'use strict';

/**
 * @fileoverview Freezes a stored Agent 05 run into an eval case: the approved test cases with their bindings, and what
 * discovery verified for them (page contract, flows, states and precondition actions from the saved page map), built by
 * the same functions the stage uses. Each test case is labelled with the decision that run made, so later runs are
 * measured against an approved baseline; edit the labels where that decision was wrong. Secrets are redacted, and the
 * case is refused if a secret value remains.
 *
 * Usage: npm run eval:agent05:freeze -- --project=<id> --run=<runId> --page-map=<Profile> --name=<case> [--description=<text>]
 * Output: projects/<project>/evals/agent05/<case>/case.json
 */

import * as fs from 'fs';
import * as path from 'path';
import '../../config/framework.config';
import { stateDb } from '../../core/state-manager/Database';
import { loadAutProfile } from '../../core/aut/AutProfile';
import { projectPaths } from '../../core/aut/projectPaths';
import { redactValue, secretsIn } from '../../core/aut/knownSecrets';
import { isAutomationApproved } from '../../core/types';
import { attachTestData } from '../../agents/05-playwright-script-generator/agent';
import {
  FixtureAccumulator, buildAutomationTestCase, modeForType,
} from '../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { loadPageMap } from '../../agents/05-playwright-script-generator/discovery/pageMap';
import { renderPom, pageObjectClassName } from '../../agents/05-playwright-script-generator/rendering/pomRenderer';
import { discoveryBindings, preconditionBindings } from '../../agents/05-playwright-script-generator/sub-agents/ui-script-generator';
import { agentSecrets, secretBindingsOf } from '../../agents/05-playwright-script-generator/secrets/secretGuard';
import { EvalCase, TcLabel } from './scoring';

const ROOT = path.resolve(__dirname, '../..');

function optionalArg(name: string): string | undefined {
  return process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) || undefined;
}

function arg(name: string): string {
  const value = optionalArg(name);
  if (!value) throw new Error(`--${name}=<value> is required`);
  return value;
}

function artifact(runId: string, key: string): any {
  const row = stateDb.prepare('SELECT value FROM artifacts WHERE run_id = ? AND key = ?').get(runId, key) as { value: string } | undefined;
  if (!row) throw new Error(`Run ${runId} has no ${key} artifact.`);
  return JSON.parse(row.value);
}

function labelFor(result: any): TcLabel | null {
  if (result?.status === 'GENERATED') return { expect: 'GENERATED' };
  if (result?.status === 'NEEDS_CONTEXT') return { expect: 'NEEDS_CONTEXT', kinds: [...new Set<string>((result.missing || []).map((m: any) => m.kind))] };
  return null;
}

function main(): void {
  const [projectId, runId, pageMapName, name] = [arg('project'), arg('run'), arg('page-map'), arg('name')];
  stateDb.initialize();
  const profile = loadAutProfile(projectId);
  const secrets = agentSecrets(profile);
  const reviewed = redactValue<any[]>(artifact(runId, 'reviewedTestCases').reviewedZephyrExport?.testCases || [], secrets).value;
  const enriched = redactValue<any[]>(artifact(runId, 'testData').enrichedZephyrExport?.testCases || [], secrets).value;
  const results = new Map<string, any>((artifact(runId, 'playwrightScripts').testCases || []).map((r: any) => [r.tcKey, r]));

  const fixture = new FixtureAccumulator();
  const bindings = secretBindingsOf(profile);
  const rawByKey = new Map(reviewed.map((tc) => [tc.key, tc]));
  const testCases = attachTestData(reviewed, enriched).testCases
    .filter((tc) => isAutomationApproved(tc) && modeForType(tc.type) === 'UI')
    .map((tc) => buildAutomationTestCase(tc, rawByKey.get(tc.key), fixture, bindings));

  const pageMap = loadPageMap(path.join(projectPaths(projectId).pageMapsDir, `${pageMapName}.json`), profile.testIdAttribute);
  if (!pageMap) throw new Error(`Page map ${pageMapName}.json not found or unreadable.`);
  const pom = renderPom(pageMap, {
    className: pageObjectClassName(pageMapName), projectSlug: projectId, basePageImport: 'BasePage', envHelperImport: 'env',
  });
  const discovery = { pageMap, issues: new Map() };
  const traced = new Set((pageMap.traces || []).map((trace) => trace.tcKey));
  const discovered = testCases.filter((tc) => traced.has(tc.tcKey));
  const preconditions = preconditionBindings(discovery, pom, discovered);
  const generatable = discovered.filter((tc) => preconditions.byTcKey.has(tc.tcKey) && labelFor(results.get(tc.tcKey)));
  const verified = discoveryBindings(discovery, pom, generatable, preconditions.byTcKey);

  const evalCase: EvalCase = {
    name: `${projectId}-${name}`,
    description: optionalArg('description') || `Frozen from ${runId} (${pageMapName} page map); labels are that run's approved decisions.`,
    mode: 'UI',
    projectId,
    contract: pom.contract,
    testCases: generatable,
    flowsByTcKey: Object.fromEntries(verified.flowsByTcKey),
    verifiedStatesByTcKey: Object.fromEntries(verified.verifiedStatesByTcKey),
    preconditionActionsByTcKey: Object.fromEntries(verified.preconditionActionsByTcKey),
    storageKeys: profile.storageKeys,
    labels: Object.fromEntries(generatable.map((tc) => [tc.tcKey, labelFor(results.get(tc.tcKey)) as TcLabel])),
  };
  const json = `${JSON.stringify(evalCase, null, 2)}\n`;
  const leaked = secretsIn(json, secrets);
  if (leaked.length > 0) throw new Error(`The frozen case would contain the value of ${leaked.join(', ')}; nothing was written.`);

  const file = path.join(ROOT, 'projects', projectId, 'evals', 'agent05', name, 'case.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, json, 'utf-8');
  console.log(`Froze ${generatable.length} of ${testCases.length} approved UI test case(s) → ${path.relative(ROOT, file)}`);
}

try {
  main();
} catch (error: any) {
  console.error('Freezing failed:', error.message);
  process.exit(1);
}
