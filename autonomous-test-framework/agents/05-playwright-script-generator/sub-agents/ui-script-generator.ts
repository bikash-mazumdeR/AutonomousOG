'use strict';

/**
 * @fileoverview UI sub-agent: readiness → live DOM discovery → verified page object (locators, navigation and
 * verified flows) → validated test bodies → deterministic spec rendering with shared leading steps in beforeEach.
 */

import * as fs from 'fs';
import * as path from 'path';
import { AutomationTestCase } from '../contracts/automationTestCase';
import { DiscoveryResult, discoverFeature } from '../discovery/discoverFeature';
import {
  FlowUsage, PreconditionAction, StepNavigation, applicableFlows, preconditionActionsFor, stepNavigationsFor, verifiedStatesFor,
} from '../discovery/flowExtractor';
import {
  MEMBER_KIND, PomRenderResult, pageObjectClassName, renderPom,
} from '../rendering/pomRenderer';
import { UiSpecParams, importPath, renderUiSpec } from '../rendering/specRenderer';
import { hoistCommonPrefix, leadingMethodCall } from '../rendering/hookHoister';
import {
  ISOLATED_SESSION_LABEL, PAGE_FIXTURE, SESSION_MIN_TESTS, TC_OUTCOME,
} from '../constants';
import {
  BodyGenerationRequest, generateTestBodies, TestOutcome, validationContextFor,
} from '../generation/testBodyGenerator';
import { ReuseSource, keysToCrawl, partitionForReuse } from '../generation/testReuse';
import { discoveryProvenance, validateGeneratedTest } from '../validation/integrityValidator';
import { KnownOrigins } from '../validation/normalize';
import { GapFacts, hrefFactsFrom } from '../validation/gapClassifier';
import { readSpecBodies } from '../rendering/specReader';
import { loadPageMap, locatorSignature, PageMap } from '../discovery/pageMap';
import { toRelative } from '../output/manifest';
import { analyzeWithAST, FILE_TYPE, FINDING_SEVERITY } from '../../../core/automation-reviewer/ReviewRules';
import {
  FRAMEWORK_BASE_PAGE, FRAMEWORK_ENV_HELPER, FRAMEWORK_FIXTURE_FILES_HELPER, FRAMEWORK_ROOT, FRAMEWORK_STORAGE_HELPER,
} from '../../../core/aut/projectPaths';
import { CAPABILITY } from '../../../core/capabilities/capabilities';
import { auditWording, mergeAuditFindings } from '../generation/wordingAudit';
import { loadDiscoveryPrompt, loadGenerationPrompt, loadWordingAuditPrompt } from './shared/generation-utils';
import {
  FeatureGenerationContext, FeatureGenerationResult, GeneratedFile, credentialSecrets, fileStem, missingForTestCase,
  needsContextOutcome, splitByReadiness,
} from './shared/featureContext';

export type SpecBase = Omit<UiSpecParams, 'tests' | 'hook'>;

export interface DiscoveryBindings {
  flowsByTcKey: Map<string, FlowUsage[]>;
  verifiedStatesByTcKey: Map<string, Record<number, { state: string; urlPath: string }>>;
  preconditionActionsByTcKey: Map<string, PreconditionAction[]>;
  navigationsByTcKey: Map<string, StepNavigation[]>;
  /** Live-region texts discovery captured after each step (page map v3; empty for older maps). */
  verifiedTextsByTcKey: Map<string, Record<number, string[]>>;
  /** Verified members in the order focus visited them during each step's Tab presses (page map v3). */
  verifiedFocusOrderByTcKey: Map<string, Record<number, string[]>>;
}

/**
 * The origins a body may name without naming an environment: the application's own, and the gateways discovery
 * observed requests to.
 * @param {PageMap} pageMap
 * @param {string | null | undefined} baseURL
 * @returns {KnownOrigins}
 */
export function knownOrigins(pageMap: PageMap, baseURL: string | null | undefined): KnownOrigins {
  const aut = (() => {
    try {
      return baseURL ? new URL(baseURL).origin : undefined;
    } catch {
      return undefined;
    }
  })();
  const gateways = [...new Set((pageMap.network ?? []).map((request) => request.origin).filter((origin) => origin && origin !== aut))];
  return { aut, gateways };
}

/** Facts the gap classifier fills fix hints from: the hrefs discovery observed on links. */
export function gapFactsFrom(pageMap: PageMap): GapFacts {
  return { hrefByName: hrefFactsFrom(pageMap.states) };
}

/** Element names focus visited, as the member names the page object renders them under. */
function focusOrderMembers(order: Record<number, string[]> | undefined, pageMap: PageMap, memberBySignature: Map<string, string>): Record<number, string[]> {
  const byName = new Map(pageMap.states.flatMap((state) => state.elements.map((element) => [element.name, memberBySignature.get(locatorSignature(element))])));
  return Object.fromEntries(Object.entries(order || {}).map(([step, names]) => [step, names.map((name) => byName.get(name) || name)]));
}

/**
 * The actions each test case's precondition was established with. A test case whose precondition actions can no
 * longer be rendered faithfully is reported, not generated.
 */
export function preconditionBindings(discovery: DiscoveryResult, pom: PomRenderResult, testCases: AutomationTestCase[]): {
  byTcKey: Map<string, PreconditionAction[]>; unrenderable: TestOutcome[];
} {
  const traces = new Map((discovery.pageMap.traces || []).map((trace) => [trace.tcKey, trace]));
  const byTcKey = new Map<string, PreconditionAction[]>();
  const unrenderable: TestOutcome[] = [];
  for (const tc of testCases) {
    const actions = preconditionActionsFor(tc, traces.get(tc.tcKey), discovery.pageMap, pom.memberBySignature, pom.navigationByState);
    if (actions) byTcKey.set(tc.tcKey, actions);
    else unrenderable.push(needsContextOutcome(tc.tcKey, [{ kind: 'PRECONDITION', detail: 'The actions discovery performed to establish the precondition use an element or value that is no longer verified.' }]));
  }
  return { byTcKey, unrenderable };
}

/**
 * What discovery verified for each test case, as the body generator receives it: the flows it must call, the state
 * after each step and the actions that establish its precondition. Also used to freeze eval cases.
 */
export function discoveryBindings(
  discovery: DiscoveryResult,
  pom: PomRenderResult,
  testCases: AutomationTestCase[],
  preconditionActionsByTcKey: Map<string, PreconditionAction[]>,
): DiscoveryBindings {
  const traces = new Map((discovery.pageMap.traces || []).map((trace) => [trace.tcKey, trace]));
  const flowMembers = pom.contract.members
    .filter((member) => member.kind === MEMBER_KIND.FLOW && member.flowId)
    .map((member) => ({
      name: member.name, flowId: member.flowId as string, params: member.params || [], actions: member.actions || [],
    }));
  return {
    flowsByTcKey: new Map(testCases.map((tc) => [tc.tcKey, applicableFlows(tc, traces.get(tc.tcKey), discovery.pageMap, flowMembers)])),
    verifiedStatesByTcKey: new Map(testCases.map((tc) => [tc.tcKey, verifiedStatesFor(traces.get(tc.tcKey), discovery.pageMap)])),
    preconditionActionsByTcKey,
    navigationsByTcKey: new Map(testCases.map((tc) => [tc.tcKey, stepNavigationsFor(traces.get(tc.tcKey), pom.navigationByState)])),
    verifiedTextsByTcKey: new Map(testCases.map((tc) => [tc.tcKey, traces.get(tc.tcKey)?.verifiedTexts ?? {}])),
    verifiedFocusOrderByTcKey: new Map(testCases.map((tc) => [tc.tcKey, focusOrderMembers(traces.get(tc.tcKey)?.verifiedFocusOrder, discovery.pageMap, pom.memberBySignature)])),
  };
}

type SpecTest = { tc: AutomationTestCase; body: string };

/** Tests of one spec: those with a fresh page each, and those sharing one signed-in page. */
interface SpecGroups {
  fresh: SpecTest[];
  session: SpecTest[];
}

const labelKey = (label: string) => String(label).toLowerCase().replace(/[^a-z0-9]/g, '');

/** Capabilities whose tests change the page itself (its clock, its tabs), so they never share a page with another test. */
const PAGE_ALTERING: ReadonlySet<string> = new Set([CAPABILITY.CLOCK, CAPABILITY.MULTI_CONTEXT]);
const ALTERS_PAGE = /\b(?:installClock|travelDays|openNewTab|newContext)\s*\(/;

/**
 * Whether review marked the test case to run on its own page, outside the shared session, or its body alters the
 * page (a travelled clock, a second tab) in a way the next test must not inherit.
 */
function isIsolated(tc: AutomationTestCase, body = ''): boolean {
  if ((tc.labels || []).some((label) => labelKey(label) === labelKey(ISOLATED_SESSION_LABEL))) return true;
  return (tc.capabilities || []).some((capability) => PAGE_ALTERING.has(capability)) || ALTERS_PAGE.test(body);
}

/**
 * Splits off the tests that start by signing in, so they can share one signed-in page. A test case labelled
 * ISOLATED_SESSION_LABEL, or one that travels in time or opens another tab, keeps its own page. Too few tests to
 * share a page, or a page object without a sign-in, leaves every test with a fresh page.
 */
function groupBySession(tests: SpecTest[], sessionEntryMethods: string[]): SpecGroups {
  const entries = new Set(sessionEntryMethods);
  const session = tests.filter((test) => !isIsolated(test.tc, test.body) && entries.has(leadingMethodCall(test.body, PAGE_FIXTURE) || ''));
  if (session.length < SESSION_MIN_TESTS) return { fresh: tests, session: [] };
  return { fresh: tests.filter((test) => !session.includes(test)), session };
}

/** The leading statements a group's tests share, moved into that group's beforeEach. */
function hoistGroup(tests: SpecTest[]): { hook: string[]; tests: SpecTest[] } {
  const { hook, bodies } = hoistCommonPrefix(tests.map((test) => test.body));
  return { hook, tests: hook.length > 0 ? tests.map((test, idx) => ({ tc: test.tc, body: bodies[idx] })) : tests };
}

function renderGroups(base: SpecBase, groups: SpecGroups, hoist: boolean): { content: string; hookByTcKey: Map<string, string[]> } {
  const fresh = hoist ? hoistGroup(groups.fresh) : { hook: [], tests: groups.fresh };
  const session = hoist ? hoistGroup(groups.session) : { hook: [], tests: groups.session };
  const hookByTcKey = new Map<string, string[]>([
    ...fresh.tests.map((test) => [test.tc.tcKey, fresh.hook] as [string, string[]]),
    ...session.tests.map((test) => [test.tc.tcKey, session.hook] as [string, string[]]),
  ]);
  const content = renderUiSpec({
    ...base, hook: fresh.hook, tests: fresh.tests, sessionHook: session.hook, sessionTests: session.tests,
  });
  return { content, hookByTcKey };
}

/**
 * Renders the final spec: tests that start by signing in share one signed-in page, and each group's shared leading
 * statements move into its beforeEach. Each refinement is dropped in turn — hoisting first, then the shared session —
 * when it would introduce a blocking review finding, down to one fresh page per test with nothing hoisted.
 */
export function renderFinalSpec(base: SpecBase, tests: SpecTest[], sessionEntryMethods: string[]): { content: string; hookByTcKey: Map<string, string[]> } {
  const grouped = groupBySession(tests, sessionEntryMethods);
  const ungrouped: SpecGroups = { fresh: tests, session: [] };
  const keys = tests.map((test) => test.tc.tcKey);
  const variants: Array<[SpecGroups, boolean]> = [[grouped, true], [grouped, false], [ungrouped, true]];
  for (const [groups, hoist] of variants) {
    const rendered = renderGroups(base, groups, hoist);
    const blocked = analyzeWithAST(rendered.content, FILE_TYPE.SPEC, keys).findings.some((finding) => finding.severity === FINDING_SEVERITY.BLOCKER);
    if (!blocked) return rendered;
  }
  return renderGroups(base, ungrouped, false);
}

/**
 * The file a feature's discovery page map is kept in.
 * @param {Pick<FeatureGenerationContext, 'paths' | 'featureKey'>} ctx
 * @returns {string}
 */
export function pageMapFileFor(ctx: Pick<FeatureGenerationContext, 'paths' | 'featureKey'>): string {
  return path.join(ctx.paths.pageMapsDir, `${fileStem(ctx.featureKey)}.json`);
}

/** Keys the page map holds a trace for, or undefined when discovery does not execute steps and so records none. */
function tracedKeys(map: PageMap | null, ctx: FeatureGenerationContext): Set<string> | undefined {
  return ctx.profile.discovery.executeTestSteps ? new Set((map?.traces || []).map((trace) => trace.tcKey)) : undefined;
}

/**
 * The storage keys a body may read: those the AUT profile declares, extended with the keys discovery saw the
 * application write (page map v3). A key nobody declared and discovery never saw stays unreadable.
 * @param {FeatureGenerationContext} ctx
 * @param {PageMap} pageMap
 * @returns {string[]}
 */
export function declaredStorageKeys(ctx: Pick<FeatureGenerationContext, 'profile'>, pageMap: PageMap): string[] {
  return [...new Set([...(ctx.profile.storageKeys || []), ...(pageMap.storage ?? []).map((entry) => entry.key)])];
}

/**
 * What the previous run left for this feature's spec: the test bodies in the file on disk — the file is what was
 * approved, review edits included — and the results that belong to that file.
 * @param {FeatureGenerationContext} ctx - A scoped run's context
 * @param {{ specPath: string, pageMapFile: string }} files
 * @returns {ReuseSource | null} Null on a run that regenerates everything
 */
export function reuseSourceFor(ctx: FeatureGenerationContext, files: { specPath: string; pageMapFile: string }): ReuseSource | null {
  const { scoped } = ctx;
  if (!scoped) return null;
  const specFile = toRelative(FRAMEWORK_ROOT, files.specPath);
  const pageMap = loadPageMap(files.pageMapFile, ctx.profile.testIdAttribute);
  return {
    only: new Set(scoped.only),
    bodies: fs.existsSync(files.specPath) ? readSpecBodies(fs.readFileSync(files.specPath, 'utf-8')) : new Map(),
    // A generated result belongs to this feature when it lives in its spec; a parked result names no file
    previousResults: new Map([...scoped.previousResults].filter(([, result]) => result.status !== 'GENERATED' || result.file === specFile)),
    previousFingerprints: scoped.previousFingerprints,
    fingerprints: scoped.fingerprints,
    carryOver: scoped.carryOver,
    tracedKeys: tracedKeys(pageMap, ctx),
    // A trace the schema migration dropped is gone with its state: the test case is crawled and written again
    droppedTraceKeys: new Set(pageMap?.migration?.droppedTraces ?? []),
  };
}

/**
 * The bodies of a feature's tests. A scoped run carries over each body that still validates against this run's page
 * contract and has the model write only the others; any other run has the model write them all.
 * @param {BodyGenerationRequest} request - For every test case that can be generated
 * @param {ReuseSource | null} source
 * @param {FeatureGenerationContext} ctx
 * @returns {Promise<{ bodies: TestOutcome[], warnings: string[] }>} Bodies in the request's test case order
 */
export async function reuseOrGenerateBodies(
  request: BodyGenerationRequest,
  source: ReuseSource | null,
  ctx: Pick<FeatureGenerationContext, 'chat' | 'logger' | 'featureId'>,
): Promise<{ bodies: TestOutcome[]; warnings: string[] }> {
  const write = async (testCases: AutomationTestCase[]) => (testCases.length === 0 ? [] : generateTestBodies({ ...request, testCases }, ctx.chat));
  if (!source) return { bodies: await write(request.testCases), warnings: [] };
  const partition = partitionForReuse({
    ...source,
    testCases: request.testCases,
    validate: (tc, test) => {
      const validation = validationContextFor(request, tc, test);
      const errors = validateGeneratedTest(test, validation);
      return { errors, provenance: errors.length === 0 ? discoveryProvenance(test, validation) : [] };
    },
  });
  ctx.logger?.info?.(`Reusing ${partition.reused.length} generated test(s) of ${ctx.featureId}; regenerating ${partition.regenerate.length}`, {
    regenerate: partition.regenerate.map((tc) => tc.tcKey), couldNotReuse: partition.warnings.length,
  });
  const byKey = new Map([...partition.reused, ...await write(partition.regenerate)].map((outcome) => [outcome.tcKey, outcome]));
  return { bodies: request.testCases.map((tc) => byKey.get(tc.tcKey) as TestOutcome), warnings: partition.warnings };
}

/**
 * The previous round's parked results for the test cases a carry-over round does not name: kept as they are, so a
 * round that fixes one test case's data never re-decides another's gaps.
 */
function carriedParked(ready: AutomationTestCase[], source: ReuseSource): TestOutcome[] {
  return ready.flatMap((tc) => {
    if (source.only.has(tc.tcKey)) return [];
    const previous = source.previousResults.get(tc.tcKey);
    if (!previous || previous.status === 'GENERATED') return [];
    return [{ tcKey: tc.tcKey, status: previous.status as TestOutcome['status'], missing: previous.missing as TestOutcome['missing'], attempts: 0, reused: true }];
  });
}

export class UIScriptGenerator {
  /**
   * Generates the page object and UI spec for one feature.
   * @param {AutomationTestCase[]} testCases - UI test cases of the feature, in key order
   * @param {FeatureGenerationContext} ctx
   * @returns {Promise<FeatureGenerationResult>}
   */
  async generate(testCases: AutomationTestCase[], ctx: FeatureGenerationContext): Promise<FeatureGenerationResult> {
    const { ready, notReady } = splitByReadiness(testCases, ctx.profile, 'UI');
    if (ready.length === 0) return { outcomes: await this._withWordingGaps(notReady, testCases, ctx), files: [], fileByTcKey: new Map() };

    const stem = fileStem(ctx.featureKey);
    const pageMapFile = pageMapFileFor(ctx);
    const specPath = path.join(ctx.paths.specsDir, `${stem}.spec.ts`);
    // Scoped run: only the test cases to regenerate are executed against the application; the others keep their trace
    const stored = reuseSourceFor(ctx, { specPath, pageMapFile });
    // A round inside this run carries the parked results of the previous round over: they are neither crawled nor written again
    const carried = stored?.carryOver ? carriedParked(ready, stored) : [];
    const active = carried.length > 0 ? ready.filter((tc) => !carried.some((outcome) => outcome.tcKey === tc.tcKey)) : ready;
    const crawlKeys = stored ? keysToCrawl(active, stored) : undefined;
    ctx.logger.info(`Discovering application states for ${ctx.featureId} (${(crawlKeys || active).length} test case(s))`);
    const discovery = await discoverFeature({
      featureId: ctx.featureId,
      testCases: active,
      profile: ctx.profile,
      pageMapFile,
      fixtureValues: ctx.fixtureValues,
      plannerSystemPrompt: loadDiscoveryPrompt(ctx.paths.learningsDir),
      chat: ctx.chat,
      trace: ctx.trace,
      logger: ctx.logger,
      headless: ctx.headless,
      authenticate: ctx.authenticate,
      crawlKeys,
      runId: ctx.runId,
      reprobe: ctx.reprobe,
    });

    const pageObject = pageObjectClassName(ctx.featureKey);
    const pomPath = path.join(ctx.paths.pagesDir, `${pageObject}.ts`);
    const origins = knownOrigins(discovery.pageMap, ctx.profile.baseURL);
    const pom = renderPom(discovery.pageMap, {
      className: pageObject,
      projectSlug: ctx.projectSlug,
      basePageImport: importPath(ctx.paths.pagesDir, FRAMEWORK_BASE_PAGE),
      envHelperImport: importPath(ctx.paths.pagesDir, FRAMEWORK_ENV_HELPER),
      fixtureValues: ctx.fixtureValues,
      autOrigin: origins.aut ?? undefined,
    });
    const gapFacts = gapFactsFrom(discovery.pageMap);
    const hasLocators = pom.contract.members.some((member) => member.kind === MEMBER_KIND.LOCATOR);
    const blocked: TestOutcome[] = active
      .filter((tc) => !hasLocators || discovery.issues.has(tc.tcKey))
      .map((tc) => needsContextOutcome(tc.tcKey, missingForTestCase(discovery.issues, tc.tcKey), 'discovery', gapFacts));
    const discovered = active.filter((tc) => hasLocators && !discovery.issues.has(tc.tcKey));
    const preconditions = preconditionBindings(discovery, pom, discovered);
    blocked.push(...preconditions.unrenderable);
    const generatable = discovered.filter((tc) => preconditions.byTcKey.has(tc.tcKey));
    const base = this._specBase(ctx, pageObject, pomPath);
    // A test case executed in this run has a trace now, so its stored code is judged against the new one
    const source = stored && { ...stored, tracedKeys: tracedKeys(discovery.pageMap, ctx) };
    const { bodies, warnings } = await reuseOrGenerateBodies({
      mode: 'UI',
      featureId: ctx.featureId,
      testCases: generatable,
      contract: pom.contract,
      systemPrompt: loadGenerationPrompt('UI', ctx.paths.learningsDir),
      priorReviewFindings: ctx.priorReviewFindings,
      notesByTcKey: ctx.notesByTcKey,
      storageKeys: declaredStorageKeys(ctx, discovery.pageMap),
      maxRetries: ctx.maxRetries,
      concurrency: ctx.concurrency,
      trace: ctx.trace,
      secrets: credentialSecrets(ctx.profile),
      origins,
      authNotes: ctx.profile.auth.loginStateDescription || undefined,
      gapFacts,
      ...discoveryBindings(discovery, pom, generatable, preconditions.byTcKey),
      renderHarness: (tc, body) => renderUiSpec({ ...base, tests: [{ tc, body }] }),
    }, source, ctx);

    const assembled = this._assemble(generatable, bodies, base, {
      pomPath, pomCode: pom.code, specPath, sessionEntryMethods: ctx.profile.sharedSignIn === false ? [] : pom.sessionEntryMethods,
    });
    const parked = await this._withWordingGaps([...notReady, ...blocked], testCases, ctx);
    return {
      outcomes: [...parked, ...carried, ...bodies], files: assembled.files, pageMapFile, fileByTcKey: assembled.fileByTcKey, reuseWarnings: warnings,
    };
  }

  /**
   * Adds the wording gaps of the test cases that never reached body generation. A test case parked for a missing
   * value or an unreachable state would otherwise report the gaps in its expected results only on the run after that
   * one is fixed; the audit reports them together, so they are answered in one round.
   * @param {TestOutcome[]} parked - NEEDS_CONTEXT outcomes from readiness and discovery
   * @param {AutomationTestCase[]} testCases
   * @param {FeatureGenerationContext} ctx
   * @returns {Promise<TestOutcome[]>}
   */
  private async _withWordingGaps(parked: TestOutcome[], testCases: AutomationTestCase[], ctx: FeatureGenerationContext): Promise<TestOutcome[]> {
    // A test case routed MANUAL is not waiting on its wording; auditing it would only raise questions nobody needs answered
    const parkedKeys = new Set(parked.filter((outcome) => outcome.status === TC_OUTCOME.NEEDS_CONTEXT).map((outcome) => outcome.tcKey));
    const toAudit = testCases.filter((tc) => parkedKeys.has(tc.tcKey));
    if (toAudit.length === 0) return parked;
    const found = await auditWording({
      featureId: ctx.featureId,
      testCases: toAudit,
      systemPrompt: loadWordingAuditPrompt(ctx.paths.learningsDir),
      concurrency: ctx.concurrency,
      storageKeys: ctx.profile.storageKeys,
      trace: ctx.trace,
      logger: ctx.logger,
    }, ctx.chat);
    return parked.map((outcome) => (found.has(outcome.tcKey)
      ? { ...outcome, missing: mergeAuditFindings(outcome.missing || [], found.get(outcome.tcKey) || []) }
      : outcome));
  }

  private _specBase(ctx: FeatureGenerationContext, pageObject: string, pomPath: string): SpecBase {
    return {
      projectSlug: ctx.projectSlug,
      featureId: ctx.featureId,
      sourceReviewId: ctx.sourceReviewId,
      pageObject,
      pomImport: importPath(ctx.paths.specsDir, pomPath),
      fixtureImport: importPath(ctx.paths.specsDir, ctx.fixtureFile || ctx.paths.fixtureFile),
      envImport: importPath(ctx.paths.specsDir, FRAMEWORK_ENV_HELPER),
      storageImport: importPath(ctx.paths.specsDir, FRAMEWORK_STORAGE_HELPER),
      fixtureFilesImport: importPath(ctx.paths.specsDir, FRAMEWORK_FIXTURE_FILES_HELPER),
    };
  }

  private _assemble(
    testCases: AutomationTestCase[],
    bodies: TestOutcome[],
    base: SpecBase,
    target: { pomPath: string; pomCode: string; specPath: string; sessionEntryMethods: string[] },
  ): Pick<FeatureGenerationResult, 'files' | 'fileByTcKey'> {
    const byKey = new Map(testCases.map((tc) => [tc.tcKey, tc]));
    const generated = bodies.filter((outcome) => outcome.status === 'GENERATED');
    if (generated.length === 0) return { files: [], fileByTcKey: new Map() };
    const tests = generated.map((outcome) => ({ tc: byKey.get(outcome.tcKey) as AutomationTestCase, body: outcome.body as string }));
    const spec = renderFinalSpec(base, tests, target.sessionEntryMethods);
    generated.forEach((outcome) => {
      const hook = spec.hookByTcKey.get(outcome.tcKey) || [];
      if (hook.length > 0) outcome.sharedSetup = hook;
    });
    const files: GeneratedFile[] = [
      { path: target.pomPath, content: target.pomCode, kind: 'pom' },
      { path: target.specPath, content: spec.content, kind: 'spec' },
    ];
    return { files, fileByTcKey: new Map(generated.map((outcome) => [outcome.tcKey, target.specPath])) };
  }
}
