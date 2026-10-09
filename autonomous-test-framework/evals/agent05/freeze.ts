'use strict';

/**
 * @fileoverview Freezes a stored Agent 05 run into an eval case: the approved test cases with their bindings and
 * capabilities, and what discovery verified for them (page contract with its endpoint members, flows, states,
 * precondition actions, navigations, live-region texts, focus order, origins and storage keys from the saved page map),
 * built by the same functions the stage uses. Each test case is labelled with the decision that run made (plus the
 * capabilities it carried, the divergences and unasserted clauses it reported), so later runs are measured against an
 * approved baseline; edit the labels where that decision was wrong, or supply an overrides file. Secrets are redacted,
 * and the case is refused if a secret value remains.
 *
 * Usage: npm run eval:agent05:freeze -- --project=<id> --run=<runId> --page-map=<Profile> --name=<case>
 *          [--description=<text>] [--page-map-file=<path>] [--overrides=<file>] [--all] [--out=<file>]
 *   --page-map-file  Freeze from this page map file instead of the project's saved one (e.g. an augmented copy).
 *   --overrides      JSON { labels?, capabilities?, twins?, notes?, description? }: labels replace the run's decision per
 *                    test case; capabilities replace the test case's; notes are written to `_notes`.
 *   --all            Include every approved UI test case, traced by discovery or not (untraced ones freeze with empty
 *                    bindings); without it only traced, renderable test cases with a recorded decision are frozen.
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
import { Capability, isCapability, uniqueCapabilities } from '../../core/capabilities/capabilities';
import { attachTestData } from '../../agents/05-playwright-script-generator/agent';
import {
  AutomationTestCase, FixtureAccumulator, buildAutomationTestCase, modeForType,
} from '../../agents/05-playwright-script-generator/contracts/automationTestCase';
import { PROBE_FIXTURE_KEYS } from '../../agents/05-playwright-script-generator/constants';
import { probeValues } from '../../agents/05-playwright-script-generator/discovery/authProbe';
import { PageMap, loadPageMap } from '../../agents/05-playwright-script-generator/discovery/pageMap';
import { renderPom, pageObjectClassName } from '../../agents/05-playwright-script-generator/rendering/pomRenderer';
import { discoveryBindings, knownOrigins, preconditionBindings } from '../../agents/05-playwright-script-generator/sub-agents/ui-script-generator';
import { agentSecrets, secretBindingsOf } from '../../agents/05-playwright-script-generator/secrets/secretGuard';
import {
  EvalCase, ExpectedDivergence, ExpectedUnasserted, TcLabel,
} from './scoring';

const ROOT = path.resolve(__dirname, '../..');

/** What an overrides file may replace in the frozen case. */
interface Overrides {
  labels?: Record<string, TcLabel>;
  capabilities?: Record<string, Capability[]>;
  twins?: string[][];
  notes?: string[];
  description?: string;
}

function optionalArg(name: string): string | undefined {
  return process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) || undefined;
}

function flag(name: string): boolean {
  return process.argv.slice(2).includes(`--${name}`);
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

/** Divergences the run recorded, in either shape the artifact has carried (validator or survey), by step. */
function divergencesOf(result: any): ExpectedDivergence[] {
  return (result?.applicationDifferences || [])
    .filter((d: any) => Number.isInteger(d?.stepIndex) && typeof (d.expected ?? d.requirementText) === 'string')
    .map((d: any) => ({ stepIndex: d.stepIndex, expected: d.expected ?? d.requirementText, ...(typeof (d.actual ?? d.closest) === 'string' ? { actual: d.actual ?? d.closest } : {}) }));
}

function unassertedOf(result: any): ExpectedUnasserted[] {
  return (result?.unasserted || [])
    .filter((u: any) => Number.isInteger(u?.stepIndex) && typeof u?.clause === 'string' && u.clause.trim())
    .map((u: any) => ({ stepIndex: u.stepIndex, clause: u.clause }));
}

/** The run's decision for a test case as a label, with what it carried and reported; null when it decided nothing. */
function labelFor(tc: AutomationTestCase, result: any): TcLabel | null {
  const base: Partial<TcLabel> = { expectTags: uniqueCapabilities(tc.capabilities || []) };
  const divergences = divergencesOf(result);
  const unasserted = unassertedOf(result);
  if (result?.status === 'GENERATED') {
    return {
      expect: 'GENERATED', ...base, ...(divergences.length > 0 ? { expectDivergences: divergences } : {}), ...(unasserted.length > 0 ? { expectUnasserted: unasserted } : {}),
    };
  }
  if (result?.status === 'NEEDS_CONTEXT') return { expect: 'NEEDS_CONTEXT', kinds: [...new Set<string>((result.missing || []).map((m: any) => m.kind))], ...base };
  if (result?.status === 'MANUAL') return { expect: 'MANUAL', why: result.reason, ...base };
  return null;
}

function loadOverrides(file: string | undefined): Overrides {
  if (!file) return {};
  const raw = JSON.parse(fs.readFileSync(path.resolve(file), 'utf-8'));
  Object.entries(raw.capabilities || {}).forEach(([key, caps]) => {
    if (!Array.isArray(caps) || !caps.every(isCapability)) throw new Error(`Overrides: capabilities.${key} must list capabilities.`);
  });
  return raw;
}

/** Fixture values the page object renderer needs: the probe's two non-secret values, when the map records a probe. */
function rendererFixtures(pageMap: PageMap): Record<string, unknown> {
  if (!pageMap.auth?.probe?.failedSignIn) return {};
  const values = probeValues('frozen');
  return { [PROBE_FIXTURE_KEYS.IDENTIFIER]: values.identifier, [PROBE_FIXTURE_KEYS.PASSWORD]: values.password };
}

function main(): void {
  const [projectId, runId, pageMapName, name] = [arg('project'), arg('run'), arg('page-map'), arg('name')];
  const includeAll = flag('all');
  const overrides = loadOverrides(optionalArg('overrides'));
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
    .map((tc) => buildAutomationTestCase(tc, rawByKey.get(tc.key), fixture, bindings))
    .map((tc) => (overrides.capabilities?.[tc.tcKey] ? { ...tc, capabilities: uniqueCapabilities(overrides.capabilities[tc.tcKey]) } : tc));

  const pageMapFile = optionalArg('page-map-file') ? path.resolve(optionalArg('page-map-file') as string) : path.join(projectPaths(projectId).pageMapsDir, `${pageMapName}.json`);
  const pageMap = loadPageMap(pageMapFile, profile.testIdAttribute);
  if (!pageMap) throw new Error(`Page map ${pageMapFile} not found or unreadable.`);
  const origins = knownOrigins(pageMap, profile.baseURL);
  const pom = renderPom(pageMap, {
    className: pageObjectClassName(pageMapName), projectSlug: projectId, basePageImport: 'BasePage', envHelperImport: 'env', fixtureValues: rendererFixtures(pageMap), autOrigin: origins.aut ?? undefined,
  });
  const discovery = { pageMap, issues: new Map() };
  const traced = new Set((pageMap.traces || []).map((trace) => trace.tcKey));
  const discovered = testCases.filter((tc) => includeAll || traced.has(tc.tcKey));
  const preconditions = preconditionBindings(discovery, pom, discovered);
  const generatable = discovered.filter((tc) => includeAll || (preconditions.byTcKey.has(tc.tcKey) && labelFor(tc, results.get(tc.tcKey))));
  const verified = discoveryBindings(discovery, pom, generatable, preconditions.byTcKey);
  const declaredStorageKeys = [...new Set([...(profile.storageKeys || []), ...(pageMap.storage || []).map((entry) => entry.key)])];

  const unlabelled: string[] = [];
  const labels = Object.fromEntries(generatable.map((tc) => {
    const override = overrides.labels?.[tc.tcKey];
    const recorded = labelFor(tc, results.get(tc.tcKey));
    if (!override && !recorded) unlabelled.push(tc.tcKey);
    const label: TcLabel = override ? { expectTags: uniqueCapabilities(tc.capabilities || []), ...override } : recorded || { expect: 'GENERATED', why: 'the run recorded no decision; label by hand' };
    return [tc.tcKey, label];
  }));
  if (unlabelled.length > 0) console.warn(`No decision recorded for ${unlabelled.join(', ')}; labelled GENERATED by default — edit the labels.`);

  const evalCase: EvalCase = {
    name: `${projectId}-${name}`,
    description: overrides.description || optionalArg('description') || `Frozen from ${runId} (${pageMapName} page map); labels are that run's approved decisions.`,
    mode: 'UI',
    projectId,
    contract: pom.contract,
    testCases: generatable,
    flowsByTcKey: Object.fromEntries(verified.flowsByTcKey),
    verifiedStatesByTcKey: Object.fromEntries(verified.verifiedStatesByTcKey),
    preconditionActionsByTcKey: Object.fromEntries(verified.preconditionActionsByTcKey),
    navigationsByTcKey: Object.fromEntries(verified.navigationsByTcKey),
    verifiedTextsByTcKey: Object.fromEntries(verified.verifiedTextsByTcKey),
    verifiedFocusOrderByTcKey: Object.fromEntries(verified.verifiedFocusOrderByTcKey),
    origins,
    declaredStorageKeys,
    storageKeys: profile.storageKeys,
    labels,
    ...(overrides.twins ? { twins: overrides.twins } : {}),
    ...(overrides.notes ? { _notes: overrides.notes } : {}),
  };
  const json = `${JSON.stringify(evalCase, null, 2)}\n`;
  const leaked = secretsIn(json, secrets);
  if (leaked.length > 0) throw new Error(`The frozen case would contain the value of ${leaked.join(', ')}; nothing was written.`);

  const file = optionalArg('out') ? path.resolve(optionalArg('out') as string) : path.join(ROOT, 'projects', projectPaths(projectId).slug, 'evals', 'agent05', name, 'case.json');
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
