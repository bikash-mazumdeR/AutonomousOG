'use strict';

/**
 * @fileoverview Deterministic grounding & coverage validator for Agent 02 scenarios.
 * Errors are fed back to the LLM for self-correction; scenarios with errors are never persisted.
 */

import * as crypto from 'crypto';
import {
  TYPE_TAGS, LABEL_TAGS, K6_SCENARIOS, HTTP_METHODS, TAG_PATTERN, IGNORED_TAGS, PLACEHOLDER_TOKEN,
  VALID_PLACEHOLDER, TITLE_LENGTH, MIN_OUT_OF_SCOPE_PHRASE_LENGTH, MIN_SURVEY_WORDING_LENGTH, SMOKE_REQUIRED_RISKS, TC_TYPE,
  SELECTABLE_UI_TYPE_TAGS, MIN_TC_PER_STORY_PER_TYPE, FAILURE_OUTCOME_PATTERN, NEGATED_FAILURE_PHRASE, maxTcPerStoryPerType,
  isClientErrorStatus, NOT_AUTOMATABLE_DECLARATIONS, SIMULATED_GATEWAY_GIVEN, SIMULATED_GATEWAY_GIVEN_FORM,
} from '../constants';
import {
  GherkinParseResult, ParsedScenario, ParsedStep, UncoveredDeclaration,
} from '../parsers/GherkinToZephyrParser';
import {
  IntegrationPoint, NormalizedFeature, NormalizedStory, RequirementItem,
} from '../analysis/normalizeAnalysis';
import { GateResult, integrationTag } from '../analysis/requirementGates';
import { KnownSecret, secretsIn } from '../../../core/aut/knownSecrets';
import {
  concreteClaims, isGroundedClaim, namesAsSource, normalizeForMatch, numbersIn, quotedTexts,
} from '../../../core/requirements/groundedText';
import {
  CAPABILITIES, CAPABILITY, Capability, capabilityFromTag, capabilityTag, uniqueCapabilities,
} from '../../../core/capabilities/capabilities';
import { OBSERVABILITY, Observability, classifyCapabilityDemands } from '../../../core/capabilities/capabilityRules';
import { toAutPath } from '../../../core/aut/autBaseUrl';

/** Everything the validator needs to judge one story's scenarios. */
export interface ScenarioContext {
  feature: NormalizedFeature;
  story: NormalizedStory;
  apiGate: GateResult;
  performanceGate: GateResult;
  /** Type tags excluded by --skip-* options. */
  excludedTypeTags: ReadonlySet<string>;
  /** Placeholder names of the test account's credentials (e.g. validEmail), supplied by the environment. */
  credentialNames?: string[];
  /** Secret values the AUT profile names; a scenario containing one is rejected. */
  secrets?: KnownSecret[];
  /**
   * Every name the application survey shows, when one ran. Quoted wording found only here is accepted in a step's
   * action and rejected in an expected result: the application names its controls, the requirement decides outcomes.
   */
  surveyNames?: string[];
  /**
   * Observability of each criterion of the story ("AC-3" → UI_SIMULATED), from Agent 01's evidence. Read from the
   * story's criteria when omitted.
   */
  criteriaObservability?: Record<string, Observability>;
  /** The application's origin, when the AUT profile gives one: an absolute address on it must be written as a path. */
  autOrigin?: string;
}

/** A scenario that passed validation, with its tags resolved. */
export interface ValidatedScenario extends ParsedScenario {
  type: string;
  labels: string[];
  requirementRefs: string[];
  /** Capabilities the scenario declares with @cap-* tags, UI_DOM always included. */
  capabilities: Capability[];
  api?: { integration: IntegrationPoint; method: string; statusCode: number };
  performance?: { scenario: string; integration: IntegrationPoint };
}

/** Validation outcome for one story. */
export interface StoryValidationResult {
  scenarios: ValidatedScenario[];
  errors: string[];
  warnings: string[];
  /** Valid "# UNCOVERED" declarations accumulated across attempts. */
  declaredUncovered: UncoveredDeclaration[];
  /** Type tags of scenarios dropped in this attempt because their type is excluded (one entry per scenario). */
  excludedDrops: string[];
}

interface TagBuckets {
  types: string[];
  refs: string[];
  labels: string[];
  integrations: string[];
  methods: string[];
  statuses: string[];
  k6: string[];
  capabilities: Capability[];
  /** "@cap-*" tags naming no known capability. */
  unknownCapabilities: string[];
  unknown: string[];
}

interface StoryIssues {
  errors: string[];
  warnings: string[];
}

interface ScenarioOutcome {
  errors: string[];
  /** Notes about an accepted scenario (capabilities added for it, a missing simulated Given). */
  warnings?: string[];
  scenario?: ValidatedScenario;
  excludedTypeTag?: string;
}

const SNIPPET_LENGTH = 80;

const hasKey = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

function snippet(text: string): string {
  return text.length > SNIPPET_LENGTH ? `${text.slice(0, SNIPPET_LENGTH - 3)}...` : text;
}

/**
 * Stable content hash of a scenario (used for duplicate detection here and by Agent 03).
 * @param {string} type
 * @param {Array<Pick<ParsedStep, 'keyword'|'description'|'expectedResult'>>} steps
 * @returns {string}
 */
export function computeStepsHash(type: string, steps: Array<Pick<ParsedStep, 'keyword' | 'description' | 'expectedResult'>>): string {
  const content = [type, ...steps.map((s) => `${s.keyword} ${s.description} => ${s.expectedResult}`)]
    .join('|').toLowerCase().replace(/\s+/g, ' ');
  return crypto.createHash('md5').update(content).digest('hex').slice(0, 12);
}

/** Every capability tag a scenario may carry, for error messages. */
const CAPABILITY_TAG_LIST = CAPABILITIES.filter((c) => c !== CAPABILITY.UI_DOM).map((c) => `@${capabilityTag(c)}`).join(' ');

function classifyTags(tags: string[]): TagBuckets {
  const buckets: TagBuckets = {
    types: [], refs: [], labels: [], integrations: [], methods: [], statuses: [], k6: [], capabilities: [], unknownCapabilities: [], unknown: [],
  };
  for (const tag of new Set(tags)) {
    const ref = tag.match(TAG_PATTERN.REQUIREMENT_REF);
    const method = tag.match(TAG_PATTERN.METHOD);
    const status = tag.match(TAG_PATTERN.STATUS);
    const capability = TAG_PATTERN.CAPABILITY.test(tag) ? capabilityFromTag(tag) : null;
    if (hasKey(TYPE_TAGS, tag)) buckets.types.push(tag);
    else if (ref) buckets.refs.push(`${ref[1].toUpperCase()}-${Number(ref[2])}`);
    else if (hasKey(LABEL_TAGS, tag)) buckets.labels.push(tag);
    else if (K6_SCENARIOS.includes(tag)) buckets.k6.push(tag);
    else if (method) buckets.methods.push(method[1].toUpperCase());
    else if (status) buckets.statuses.push(status[1]);
    else if (capability) buckets.capabilities.push(capability);
    else if (TAG_PATTERN.CAPABILITY.test(tag)) buckets.unknownCapabilities.push(tag);
    else if (TAG_PATTERN.INTEGRATION.test(tag)) buckets.integrations.push(tag);
    else if (!TAG_PATTERN.TC_KEY.test(tag) && !TAG_PATTERN.LANE.test(tag) && !IGNORED_TAGS.has(tag)) buckets.unknown.push(tag);
  }
  return buckets;
}

/** Observability of each criterion of the story: the context's table, else what Agent 01 recorded on the criteria. */
function criteriaObservabilityOf(ctx: ScenarioContext): Record<string, Observability> {
  if (ctx.criteriaObservability) return ctx.criteriaObservability;
  return Object.fromEntries([...ctx.story.acceptanceCriteria, ...ctx.story.businessRules]
    .filter((item: RequirementItem) => item.observability)
    .map((item: RequirementItem) => [item.id, item.observability as Observability]));
}

/** The scenario as the capability classifier reads it: Given lines are the precondition and every line is a step. */
function capabilityDemandsOf(scenario: ParsedScenario): Capability[] {
  const demands = classifyCapabilityDemands({
    precondition: scenario.steps.filter((step) => step.keyword === 'Given').map((step) => step.description).join('; '),
    steps: scenario.steps.map((step, idx) => ({
      index: idx + 1, action: step.description, expected: step.expectedResult.split('\n').filter(Boolean), testData: step.testData, data: [],
    })),
  });
  return uniqueCapabilities(demands.map((d) => d.capability)).filter((c) => c !== CAPABILITY.UI_DOM);
}

/** Whether a scenario opens with the Given that states the simulated gateway shape. */
function hasSimulatedGatewayGiven(scenario: ParsedScenario): boolean {
  return scenario.steps.some((step) => step.keyword === 'Given' && SIMULATED_GATEWAY_GIVEN.test(step.description.trim()));
}

/** Absolute addresses on the application's origin anywhere in the scenario; each must be written as a path. */
function absoluteAutUrlsIn(scenario: ParsedScenario, autOrigin: string | undefined): string[] {
  if (!autOrigin) return [];
  const text = [scenario.title, ...scenario.steps.flatMap((s) => [s.description, s.testData, s.expectedResult])].join('\n');
  return [...new Set((text.match(/https?:\/\/[^\s"'“”‘’)<>\]]+/g) || []).filter((url) => Boolean(toAutPath(url, autOrigin).path)))];
}

/**
 * The capability contract of one scenario: a criterion seen only with a simulated gateway needs the tag and the Given
 * that say so; wording that demands a capability needs its tag; a scenario that cites only code-only criteria must be
 * an UNCOVERED declaration instead; an address of the application is written as a path.
 * @param {ParsedScenario} scenario
 * @param {TagBuckets} tags
 * @param {ScenarioContext} ctx
 * @returns {string[]}
 */
/** What the capability contract found on one scenario: hard errors, notes, and the capabilities it must carry. */
export interface CapabilityIssues {
  errors: string[];
  warnings: string[];
  /** Capabilities the wording or the cited criteria demand beyond the scenario's own tags. */
  capabilities: Capability[];
}

/**
 * Applies the capability contract to one scenario. A capability the wording demands but the tags omit is ADDED, not
 * refused: the deterministic classifier is the source of truth downstream (Agent 03 unions tags and wording), and
 * asking the model to re-tag only churned correction rounds. Only an unknown tag, a scenario citing nothing but
 * code-only criteria, and an absolute application address remain errors.
 */
export function capabilityIssues(scenario: ParsedScenario, tags: Pick<TagBuckets, 'refs' | 'capabilities' | 'unknownCapabilities'>, ctx: ScenarioContext): CapabilityIssues {
  const errors: string[] = [];
  const warnings: string[] = [];
  const added: Capability[] = [];
  if (tags.unknownCapabilities.length > 0) {
    errors.push(`unknown capability tag(s) ${tags.unknownCapabilities.map((t) => `@${t}`).join(' ')} — valid capability tags: ${CAPABILITY_TAG_LIST}`);
  }
  const observability = criteriaObservabilityOf(ctx);
  const cited = tags.refs.filter((ref) => ref.startsWith('AC-'));
  const simulated = cited.filter((ref) => observability[ref] === OBSERVABILITY.UI_SIMULATED);
  const tagged = new Set(tags.capabilities);
  if (simulated.length > 0 && !tagged.has(CAPABILITY.NETWORK_SIMULATE)) {
    added.push(CAPABILITY.NETWORK_SIMULATE);
    warnings.push(`cites ${simulated.join(', ')}, observed only with a simulated gateway response: tagged @${capabilityTag(CAPABILITY.NETWORK_SIMULATE)} (reviewed as a manual test)`);
  }
  if ((simulated.length > 0 || tagged.has(CAPABILITY.NETWORK_SIMULATE)) && !hasSimulatedGatewayGiven(scenario)) {
    warnings.push(`a simulated-gateway scenario should open with the Given "${SIMULATED_GATEWAY_GIVEN_FORM}" stating the response it needs`);
  }
  const demanded = capabilityDemandsOf(scenario).filter((c) => !tagged.has(c) && !added.includes(c));
  if (demanded.length > 0) {
    added.push(...demanded);
    warnings.push(`its wording needs ${demanded.join(', ')} beyond the page: tagged ${demanded.map((c) => `@${capabilityTag(c)}`).join(' ')} (the review routes it)`);
  }
  if (cited.length > 0 && cited.every((ref) => observability[ref] === OBSERVABILITY.CODE_ONLY)) {
    errors.push(`cites only ${cited.join(', ')}, which cannot be observed through the application: write "# UNCOVERED ${cited[0]}: @code-only" instead of a scenario`);
  }
  absoluteAutUrlsIn(scenario, ctx.autOrigin).forEach((url) => {
    errors.push(`writes the application's address ${url}: write the path (${toAutPath(url, ctx.autOrigin).path}) instead`);
  });
  return { errors, warnings, capabilities: added };
}

/**
 * Hard errors of the capability contract (see capabilityIssues).
 * @deprecated Use capabilityIssues, which also returns the notes and the capabilities to add.
 */
export function capabilityErrors(scenario: ParsedScenario, tags: Pick<TagBuckets, 'refs' | 'capabilities' | 'unknownCapabilities'>, ctx: ScenarioContext): string[] {
  return capabilityIssues(scenario, tags, ctx).errors;
}

function sortRefs(refs: string[]): string[] {
  const rank = (ref: string) => (ref.startsWith('AC') ? 0 : 100000) + Number(ref.split('-')[1]);
  return [...new Set(refs)].sort((a, b) => rank(a) - rank(b));
}

function checkRefs(refs: string[], story: NormalizedStory): string[] {
  const known = new Set([...story.acceptanceCriteria, ...story.businessRules].map((item) => item.id));
  if (refs.length === 0) return ['must reference at least one requirement via @ac-N or @br-N'];
  const unknown = refs.filter((ref) => !known.has(ref));
  return unknown.length === 0 ? [] : [`references unknown requirement id(s) ${unknown.join(', ')} — valid ids: ${[...known].join(', ')}`];
}

function checkTitle(title: string): string[] {
  if (title.length < TITLE_LENGTH.MIN) return [`title must be at least ${TITLE_LENGTH.MIN} characters`];
  if (title.length > TITLE_LENGTH.MAX) return [`title must be at most ${TITLE_LENGTH.MAX} characters`];
  return [];
}

function checkPlaceholders(scenario: ParsedScenario): string[] {
  const text = scenario.steps.flatMap((s) => [s.description, s.testData, s.expectedResult]).join('\n');
  const tokens = text.match(PLACEHOLDER_TOKEN) || [];
  const invalid = [...new Set(tokens.filter((token) => !VALID_PLACEHOLDER.test(token)))];
  const unbalanced = (text.match(/\{\{/g) || []).length !== tokens.length;
  const errors = invalid.map((token) => `placeholder ${token} must be camelCase like {{validPassword}}`);
  if (unbalanced) errors.push('contains an unbalanced "{{" placeholder');
  return errors;
}

/**
 * Rejects a scenario that writes out a secret value: scenarios become feature files, which are committed. The error
 * names the placeholder, never the value, because it is shown to the model and kept in the prompt trace.
 */
function checkSecrets(scenario: ParsedScenario, secrets: KnownSecret[]): string[] {
  const text = [scenario.title, ...scenario.steps.flatMap((s) => [s.description, s.testData, s.expectedResult])].join('\n');
  return secretsIn(text, secrets).map((placeholder) => `writes out the value of ${placeholder} — write ${placeholder} instead`);
}

function normalizePhrase(text: string): string {
  return ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
}

/**
 * Rejects a @positive scenario whose expected results assert a failure outcome (mislabelled negative behaviour).
 * @param {string} typeTag
 * @param {ParsedScenario} scenario
 * @param {ReadonlySet<string>} excludedTypeTags
 * @returns {string[]}
 */
export function checkTypeSemantics(typeTag: string, scenario: ParsedScenario, excludedTypeTags: ReadonlySet<string>): string[] {
  if (typeTag !== 'positive') return [];
  const outcomes = scenario.steps.map((step) => step.expectedResult.replace(NEGATED_FAILURE_PHRASE, ' ')).join('\n');
  const match = outcomes.match(FAILURE_OUTCOME_PATTERN);
  if (!match) return [];
  const remedy = excludedTypeTags.has('negative')
    ? '@negative is EXCLUDED for this run, so do not write it at all; write a @positive scenario with a success or neutral outcome instead'
    : 're-tag it @negative, or rewrite it with a success or neutral outcome';
  return [`is tagged @positive but asserts a failure outcome ("${match[0]}") — that is @negative behaviour; ${remedy}`];
}

function checkOutOfScope(scenario: ParsedScenario, story: NormalizedStory): string[] {
  const haystack = normalizePhrase([scenario.title, ...scenario.steps.flatMap((s) => [s.description, s.expectedResult])].join(' '));
  return story.outOfScope
    .map(normalizePhrase)
    .filter((phrase) => phrase.trim().length >= MIN_OUT_OF_SCOPE_PHRASE_LENGTH && haystack.includes(phrase))
    .map((phrase) => `tests out-of-scope item "${phrase.trim()}"`);
}

/** Everything a story states, normalised: the text a scenario's wording has to be found in. */
function storySource({ story, feature }: ScenarioContext): string {
  return normalizeForMatch([
    feature.description, story.title, story.goal,
    ...story.acceptanceCriteria.map((item) => item.text), ...story.businessRules.map((item) => item.text),
    ...story.assumptions, ...story.stateTransitions, ...(story.testData || []).map((item) => item.value || ''),
  ].join('\n'));
}

/** Whether quoted wording is a name the survey shows, or part of one. */
function isSurveyWording(claim: string, surveySource: string): boolean {
  return claim.length >= MIN_SURVEY_WORDING_LENGTH && surveySource.includes(normalizeForMatch(claim));
}

/**
 * Rejects an expected result that quotes wording only the application survey shows. What the application should do
 * is the requirement's to say; taking the outcome from the running application would make every test pass by
 * construction and hide the difference the test exists to find.
 */
function checkExpectedWording(scenario: ParsedScenario, ctx: ScenarioContext): string[] {
  if (!ctx.surveyNames || ctx.surveyNames.length === 0) return [];
  const source = storySource(ctx);
  const surveySource = namesAsSource(ctx.surveyNames);
  const taken = new Set(scenario.steps.flatMap((step) => quotedTexts(step.expectedResult))
    .filter((claim) => !source.includes(normalizeForMatch(claim)) && isSurveyWording(claim, surveySource)));
  return [...taken].map((claim) => `an expected result quotes "${snippet(claim)}", which only the APPLICATION SURVEY shows — `
    + 'expected results must use the wording of the acceptance criteria and business rules; state the outcome as the requirement does');
}

function matchIntegration(tags: string[], gate: GateResult, required: boolean, errors: string[]): IntegrationPoint | undefined {
  const allowed = gate.integrationPoints.map((ip) => `@${integrationTag(ip.id)}`).join(', ');
  if (tags.length === 0) {
    if (required) errors.push(`needs one @int-<id> tag (${allowed})`);
    return required ? undefined : gate.integrationPoints[0];
  }
  if (tags.length > 1) {
    errors.push(`must have at most one @int-<id> tag (${allowed})`);
    return undefined;
  }
  const integration = gate.integrationPoints.find((ip) => integrationTag(ip.id) === tags[0]);
  if (!integration) errors.push(`@${tags[0]} is not a documented integration point for this story (${allowed || 'none'})`);
  return integration;
}

function resolveApi(typeTag: string, tags: TagBuckets, ctx: ScenarioContext, errors: string[]): ValidatedScenario['api'] {
  if (typeTag !== 'api') {
    if (tags.methods.length || tags.statuses.length) errors.push('@method-/@status- tags are only allowed on @api scenarios');
    if (tags.integrations.length && typeTag !== 'performance') errors.push('@int- tags are only allowed on @api/@performance scenarios');
    return undefined;
  }
  if (!ctx.apiGate.allowed) {
    errors.push(`@api scenarios are not allowed for this story: ${ctx.apiGate.reason}`);
    return undefined;
  }
  const before = errors.length;
  const integration = matchIntegration(tags.integrations, ctx.apiGate, true, errors);
  if (tags.methods.length !== 1 || !HTTP_METHODS.includes(tags.methods[0])) {
    errors.push(`@api scenario needs exactly one @method-<${HTTP_METHODS.join('|').toLowerCase()}> tag`);
  }
  if (tags.statuses.length !== 1) errors.push('@api scenario needs exactly one @status-<code> tag');
  if (!integration || errors.length > before) return undefined;
  return { integration, method: tags.methods[0], statusCode: Number(tags.statuses[0]) };
}

function resolvePerformance(typeTag: string, tags: TagBuckets, ctx: ScenarioContext, errors: string[]): ValidatedScenario['performance'] {
  if (typeTag !== 'performance') {
    if (tags.k6.length) errors.push(`@${K6_SCENARIOS.join('/@')} tags are only allowed on @performance scenarios`);
    return undefined;
  }
  if (!ctx.performanceGate.allowed) {
    errors.push(`@performance (K6) scenarios are not allowed for this story: ${ctx.performanceGate.reason}. `
      + 'Cover performance criteria as UI timing assertions under @positive/@edge instead');
    return undefined;
  }
  const before = errors.length;
  const integration = matchIntegration(tags.integrations, ctx.performanceGate, false, errors);
  if (tags.k6.length !== 1) errors.push(`@performance scenario needs exactly one of @${K6_SCENARIOS.join(' @')}`);
  if (!integration || errors.length > before) return undefined;
  return { scenario: tags.k6[0], integration };
}

function validateScenario(scenario: ParsedScenario, ctx: ScenarioContext): ScenarioOutcome {
  const tags = classifyTags(scenario.tags);
  const errors = [...scenario.errors];
  if (tags.unknown.length > 0) {
    errors.push(`unknown tag(s) ${tags.unknown.map((t) => `@${t}`).join(' ')} — allowed labels: @${Object.keys(LABEL_TAGS).join(' @')}`);
  }
  if (tags.types.length !== 1) {
    errors.push(`must have exactly one type tag (@${Object.keys(TYPE_TAGS).join('|@')}), found ${tags.types.length}`);
    return { errors };
  }
  const typeTag = tags.types[0];
  if (ctx.excludedTypeTags.has(typeTag)) return { errors: [], excludedTypeTag: typeTag };

  errors.push(
    ...checkTypeSemantics(typeTag, scenario, ctx.excludedTypeTags),
    ...checkRefs(tags.refs, ctx.story),
    ...checkTitle(scenario.title),
    ...checkPlaceholders(scenario),
    ...checkOutOfScope(scenario, ctx.story),
    ...checkSecrets(scenario, ctx.secrets || []),
    ...checkExpectedWording(scenario, ctx),
  );
  const capability = capabilityIssues(scenario, tags, ctx);
  errors.push(...capability.errors);
  const api = resolveApi(typeTag, tags, ctx, errors);
  const performance = resolvePerformance(typeTag, tags, ctx, errors);
  if (errors.length > 0) return { errors };

  const labels = Object.keys(LABEL_TAGS).filter((tag) => tags.labels.includes(tag)).map((tag) => LABEL_TAGS[tag]);
  // An API scenario calls the API directly; its type tag says so, no @cap-api-direct is needed.
  const capabilities = uniqueCapabilities([...tags.capabilities, ...capability.capabilities, ...(typeTag === 'api' ? [CAPABILITY.API_DIRECT] : [])]);
  return {
    errors,
    warnings: capability.warnings,
    scenario: {
      ...scenario, type: TYPE_TAGS[typeTag], labels, requirementRefs: sortRefs(tags.refs), capabilities, api, performance,
    },
  };
}

function selectedUiTypeTags(ctx: ScenarioContext): string[] {
  return SELECTABLE_UI_TYPE_TAGS.filter((tag) => !ctx.excludedTypeTags.has(tag));
}

/** The declaration a mixed-evidence item (UI and CODE tags) may carry when its observable part is not what it states. */
const UNOBSERVABLE_DECLARATION = 'unobservable';

/** Evidence tags that mean a statement was read in source or inferred, never seen in the running application. */
const CODE_EVIDENCE_TAGS: ReadonlySet<string> = new Set(['CODE', 'DATA', 'INFERRED']);

/**
 * Whether an item was drawn from statements seen in the application AND statements only read in code, so part of what
 * it states may have no observable form (a token lifetime next to a visible redirect).
 */
function hasMixedEvidence(item: RequirementItem): boolean {
  const tags = (item.evidenceTags || []).map((tag) => String(tag).toUpperCase());
  return tags.includes('UI') && tags.some((tag) => CODE_EVIDENCE_TAGS.has(tag));
}

/** The UNCOVERED declaration a criterion of this observability may carry, when it is not observable through the application. */
function notAutomatableDeclarationFor(observability: Observability | undefined): string | null {
  if (observability === OBSERVABILITY.CODE_ONLY) return 'code-only';
  if (observability === OBSERVABILITY.UNKNOWN) return 'unknown';
  return null;
}

function uncoveredCriterionIssues(accepted: ValidatedScenario[], ctx: ScenarioContext, declared: UncoveredDeclaration[]): StoryIssues {
  const covered = new Set(accepted.flatMap((s) => s.requirementRefs));
  const excluded = SELECTABLE_UI_TYPE_TAGS.filter((tag) => ctx.excludedTypeTags.has(tag));
  const observability = criteriaObservabilityOf(ctx);
  const issues: StoryIssues = { errors: [], warnings: [] };
  const label = `[${ctx.feature.id}/${ctx.story.id}]`;
  // A business rule is checked for its observability only: its coverage is the stage gate's call, not a retry.
  const rules = new Set(ctx.story.businessRules);
  for (const ac of [...ctx.story.acceptanceCriteria, ...ctx.story.businessRules].filter((item) => !covered.has(item.id))) {
    const declaration = declared.find((d) => d.ref === ac.id && ctx.excludedTypeTags.has(d.typeTag));
    if (declaration) {
      issues.warnings.push(`${label} ${ac.id} ("${snippet(ac.text)}") not covered: requires @${declaration.typeTag} (excluded for this run)`);
      continue;
    }
    const expectedDeclaration = notAutomatableDeclarationFor(observability[ac.id]);
    const notAutomatable = declared.find((d) => d.ref === ac.id && NOT_AUTOMATABLE_DECLARATIONS.has(d.typeTag));
    if (notAutomatable && expectedDeclaration) {
      issues.warnings.push(`${label} ${ac.id} ("${snippet(ac.text)}") not automatable: declared @${notAutomatable.typeTag} (${observability[ac.id]})`);
      continue;
    }
    if (notAutomatable && notAutomatable.typeTag === UNOBSERVABLE_DECLARATION && hasMixedEvidence(ac)) {
      issues.warnings.push(`${label} ${ac.id} ("${snippet(ac.text)}") declared @${UNOBSERVABLE_DECLARATION}: its evidence is partly code-only, so the model found nothing a page can verify`);
      continue;
    }
    if (notAutomatable) {
      issues.errors.push(`${ac.id} ("${snippet(ac.text)}") is declared @${notAutomatable.typeTag} but is observable (${observability[ac.id] || OBSERVABILITY.UI}): cover it with a scenario`);
      continue;
    }
    if (expectedDeclaration) {
      issues.errors.push(`${ac.id} ("${snippet(ac.text)}") is ${observability[ac.id]} — not observable through the application: write "# UNCOVERED ${ac.id}: @${expectedDeclaration}" instead of a scenario`);
      continue;
    }
    if (rules.has(ac)) continue;
    const hint = excluded.length === 0 ? ''
      : ` — cover it with a selected type, or if ONLY an excluded type (@${excluded.join('/@')}) can verify it, write "# UNCOVERED ${ac.id}: @<type>"`;
    issues.errors.push(`${ac.id} ("${snippet(ac.text)}") is not covered by any valid scenario${hint}`);
  }
  return issues;
}

/**
 * Scenarios that count toward a type's per-story minimum. An @api scenario asserting a 4xx status verifies a documented
 * error response, so it counts as @negative: a story whose only error behaviour is an API response can meet the
 * minimum without inventing a UI error.
 */
function countsToward(tag: string, scenario: ValidatedScenario): boolean {
  if (scenario.type === TYPE_TAGS[tag]) return true;
  return tag === 'negative' && scenario.type === TC_TYPE.API && isClientErrorStatus(scenario.api?.statusCode);
}

/** Whether an @api scenario may stand in for the @negative minimum in this run. */
function apiMayCountAsNegative(ctx: ScenarioContext): boolean {
  return ctx.apiGate.allowed && !ctx.excludedTypeTags.has('api');
}

function typeMinimumErrors(accepted: ValidatedScenario[], ctx: ScenarioContext): string[] {
  return selectedUiTypeTags(ctx)
    .filter((tag) => accepted.filter((s) => countsToward(tag, s)).length < MIN_TC_PER_STORY_PER_TYPE)
    .map((tag) => `no @${tag} scenario — at least ${MIN_TC_PER_STORY_PER_TYPE} @${tag} scenario is required for every story; `
      + 'ground it in the closest acceptance criterion or business rule'
      + (tag === 'negative' && apiMayCountAsNegative(ctx)
        ? '. An @api scenario asserting a documented 4xx status also counts — keep it tagged @api, never @negative'
        : ''));
}

function checkStoryCoverage(accepted: ValidatedScenario[], ctx: ScenarioContext, declared: UncoveredDeclaration[]): StoryIssues {
  const issues = uncoveredCriterionIssues(accepted, ctx, declared);
  issues.errors.push(...typeMinimumErrors(accepted, ctx));
  const positives = accepted.filter((s) => s.type === TC_TYPE.POSITIVE);
  const needsSmoke = SMOKE_REQUIRED_RISKS.has(ctx.feature.riskLevel) && positives.length > 0;
  if (needsSmoke && !positives.some((s) => s.labels.includes(LABEL_TAGS.smoke))) {
    issues.errors.push(`${ctx.feature.riskLevel} risk story: tag the primary happy-path @positive scenario with @smoke`);
  }
  return issues;
}

/**
 * Placeholders the accepted scenarios use that are neither a test data name of the analysis nor a credential. Such a
 * value is unknown to the pipeline, so Agent 04 has to find one; a warning, since a genuinely new input is legitimate.
 */
function newPlaceholderWarnings(accepted: ValidatedScenario[], ctx: ScenarioContext): string[] {
  const known = new Set([...(ctx.credentialNames || []), ...(ctx.story.testData || []).map((item) => item.name)]);
  const used = new Set(accepted.flatMap((scenario) => scenario.steps
    .flatMap((step) => [step.description, step.testData, step.expectedResult].join(' ').match(PLACEHOLDER_TOKEN) || [])
    .filter((token) => VALID_PLACEHOLDER.test(token))
    .map((token) => token.slice(2, -2))));
  const unknown = [...used].filter((name) => !known.has(name)).sort();
  if (unknown.length === 0) return [];
  const listed = known.size > 0 ? `the analysis and credentials name only ${[...known].map((n) => `{{${n}}}`).join(', ')}` : 'the analysis names no test data';
  return [`[${ctx.feature.id}/${ctx.story.id}] New placeholder(s) ${unknown.map((n) => `{{${n}}}`).join(', ')}: ${listed}, `
    + 'so Agent 04 must find a value for each'];
}

/** Words too common to show that a scenario and a criterion are about the same thing. */
const COMMON_WORDS: ReadonlySet<string> = new Set([
  'that', 'this', 'with', 'from', 'when', 'then', 'user', 'users', 'page', 'into', 'shows', 'shown', 'displayed', 'display',
  'should', 'their', 'them', 'have', 'does', 'will', 'your', 'must', 'after', 'before', 'each', 'only', 'which', 'there',
]);

function significantWords(text: string): Set<string> {
  return new Set((String(text || '').toLowerCase().match(/[a-z]{4,}/g) || []).filter((word) => !COMMON_WORDS.has(word)));
}

function scenarioText(scenario: ValidatedScenario): string {
  return [scenario.title, ...scenario.steps.flatMap((s) => [s.description, s.testData, s.expectedResult])].join('\n');
}

/**
 * Quoted wording, URLs and numbers a scenario states that nothing in its story does: the criteria, rules, assumptions,
 * state transitions and test data values. A boundary one away from a stated number counts as grounded. Warnings, not
 * errors: a paraphrase is not an invention, and a human reviews them at the gate. With an application survey, a name
 * it shows is grounded wording in a step's action.
 */
function ungroundedWordingWarnings(accepted: ValidatedScenario[], ctx: ScenarioContext): string[] {
  const { story, feature } = ctx;
  const source = storySource(ctx);
  const numbers = numbersIn(source);
  const surveySource = ctx.surveyNames && ctx.surveyNames.length > 0 ? namesAsSource(ctx.surveyNames) : '';
  return accepted.flatMap((scenario) => {
    // A name the survey shows grounds the action that uses it; it never grounds an expected result.
    const inAction = new Set(surveySource ? quotedTexts([scenario.title, ...scenario.steps.flatMap((s) => [s.description, s.testData])].join('\n')) : []);
    return concreteClaims(scenarioText(scenario))
      .filter((claim) => !isGroundedClaim(claim, source, numbers) && !(inAction.has(claim) && isSurveyWording(claim, surveySource)))
      .map((claim) => `[${feature.id}/${story.id}] "${snippet(scenario.title)}" states "${snippet(claim)}", `
        + "which none of the story's criteria, rules or test data contain — check it is not invented");
  });
}

/** A requirement tag whose criterion shares no significant word with the scenario: the tag may not be honest. */
function unrelatedTagWarnings(accepted: ValidatedScenario[], ctx: ScenarioContext): string[] {
  const items = new Map([...ctx.story.acceptanceCriteria, ...ctx.story.businessRules].map((item) => [item.id, item.text]));
  return accepted.flatMap((scenario) => {
    const words = significantWords(scenarioText(scenario));
    return scenario.requirementRefs
      .filter((ref) => items.has(ref) && [...significantWords(items.get(ref) as string)].every((word) => !words.has(word)))
      .map((ref) => `[${ctx.feature.id}/${ctx.story.id}] "${snippet(scenario.title)}" is tagged @${ref.toLowerCase()} but shares `
        + `no wording with ${ref} ("${snippet(items.get(ref) as string)}") — check that it really verifies it`);
  });
}

function uncoveredRuleWarnings(accepted: ValidatedScenario[], ctx: ScenarioContext): string[] {
  const covered = new Set(accepted.flatMap((s) => s.requirementRefs));
  return ctx.story.businessRules
    .filter((br) => !covered.has(br.id))
    .map((br) => `[${ctx.feature.id}/${ctx.story.id}] ${br.id} ("${snippet(br.text)}") is not verified by any scenario`);
}

interface PriorIndex {
  titleIndex: Map<string, number>;
  steps: Set<string>;
}

type Placement = { action: 'add' } | { action: 'replace'; index: number } | { action: 'ignore' };

function scenarioKeys(scenario: ValidatedScenario): { title: string; steps: string } {
  return { title: `title:${scenario.title.toLowerCase()}`, steps: `steps:${computeStepsHash(scenario.type, scenario.steps)}` };
}

function indexPrior(prior: ValidatedScenario[]): PriorIndex {
  const keys = prior.map(scenarioKeys);
  return { titleIndex: new Map(keys.map((key, idx) => [key.title, idx])), steps: new Set(keys.map((key) => key.steps)) };
}

/**
 * Flags duplicates within one output and relates a valid scenario to previously accepted ones:
 * the same title replaces the accepted version (count unchanged); the same steps under a new title is ignored.
 */
function placeScenario(scenario: ValidatedScenario, errors: string[], seen: Set<string>, prior: PriorIndex): Placement {
  const keys = scenarioKeys(scenario);
  if (seen.has(keys.title)) errors.push('duplicates the title of an earlier scenario');
  if (seen.has(keys.steps)) errors.push('duplicates the steps of an earlier scenario');
  seen.add(keys.title);
  seen.add(keys.steps);
  const index = prior.titleIndex.get(keys.title);
  if (index !== undefined) return { action: 'replace', index };
  return prior.steps.has(keys.steps) ? { action: 'ignore' } : { action: 'add' };
}

function mergeDeclarations(prior: UncoveredDeclaration[], next: UncoveredDeclaration[]): UncoveredDeclaration[] {
  const merged = new Map(prior.map((d) => [`${d.ref}:${d.typeTag}`, d]));
  next.forEach((d) => merged.set(`${d.ref}:${d.typeTag}`, d));
  return [...merged.values()];
}

const typeCount = (accepted: ValidatedScenario[], type: string): number => accepted.filter((s) => s.type === type).length;

/**
 * Validates one story's parsed scenarios against grammar, grounding, gates, type selection and coverage rules.
 * Scenarios accepted in earlier self-correction attempts (`prior`) are kept and coverage is judged on the union.
 * @param {GherkinParseResult} parsed
 * @param {ScenarioContext} ctx
 * @param {ValidatedScenario[]} [prior]
 * @param {UncoveredDeclaration[]} [priorDeclared] - "# UNCOVERED" declarations from earlier attempts
 * @returns {StoryValidationResult} scenarios = prior scenarios (possibly replaced) plus newly accepted ones
 */
export function validateStoryScenarios(
  parsed: GherkinParseResult,
  ctx: ScenarioContext,
  prior: ValidatedScenario[] = [],
  priorDeclared: UncoveredDeclaration[] = [],
): StoryValidationResult {
  const errors = parsed.errors.map((e) => `Output: ${e}`);
  const warnings: string[] = [];
  const excludedDrops: string[] = [];
  const accepted: ValidatedScenario[] = [...prior];
  const priorIndex = indexPrior(prior);
  const seen = new Set<string>();
  const maxPerType = maxTcPerStoryPerType(ctx.story.acceptanceCriteria.length + ctx.story.businessRules.length);
  const declaredUncovered = mergeDeclarations(priorDeclared, parsed.declaredUncovered || []);

  if (parsed.scenarios.length === 0 && prior.length === 0) errors.push('No "Scenario:" blocks were found in the output');
  for (const scenario of parsed.scenarios) {
    const outcome = validateScenario(scenario, ctx);
    const label = `Scenario "${snippet(scenario.title || '(untitled)')}" (line ${scenario.line})`;
    if (outcome.excludedTypeTag) {
      excludedDrops.push(outcome.excludedTypeTag);
      warnings.push(`[${ctx.story.id}] Dropped ${label}: @${outcome.excludedTypeTag} scenarios are excluded for this run`);
      continue;
    }
    const placement = outcome.scenario ? placeScenario(outcome.scenario, outcome.errors, seen, priorIndex) : null;
    if (outcome.errors.length > 0 || !outcome.scenario || !placement) {
      errors.push(...outcome.errors.map((e) => `${label}: ${e}`));
    } else if (placement.action === 'replace') {
      accepted[placement.index] = outcome.scenario;
    } else if (placement.action === 'ignore') {
      warnings.push(`[${ctx.story.id}] Ignored ${label}: repeats the steps of a scenario accepted in an earlier attempt`);
    } else if (typeCount(accepted, outcome.scenario.type) >= maxPerType) {
      warnings.push(`[${ctx.story.id}] Dropped ${label}: exceeds the limit of ${maxPerType} ${outcome.scenario.type} scenarios per story`);
    } else {
      accepted.push(outcome.scenario);
      warnings.push(...(outcome.warnings || []).map((note) => `[${ctx.story.id}] ${label}: ${note}`));
    }
  }

  const coverage = checkStoryCoverage(accepted, ctx, declaredUncovered);
  errors.push(...coverage.errors);
  warnings.push(
    ...coverage.warnings, ...uncoveredRuleWarnings(accepted, ctx), ...newPlaceholderWarnings(accepted, ctx),
    ...ungroundedWordingWarnings(accepted, ctx), ...unrelatedTagWarnings(accepted, ctx),
  );
  return {
    scenarios: accepted, errors, warnings, declaredUncovered, excludedDrops,
  };
}
