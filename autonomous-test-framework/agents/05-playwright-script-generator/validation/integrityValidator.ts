'use strict';

/**
 * @fileoverview Context-aware, fail-closed validator for LLM-generated test bodies.
 * A body is accepted only if:
 *  - the rendered test passes every detect-only review/integrity rule,
 *  - it uses only page-contract members, bound fixture keys and bound env vars,
 *  - every step with expected results maps to assertions that exist verbatim in the body,
 *  - every assertion is mapped to a step, and
 *  - every expected value comes from the mapped step's expected-result text (or a data binding).
 */

import * as recast from 'recast';
import {
  analyzeWithAST, parseTypeScript, FILE_TYPE, FINDING_SEVERITY,
} from '../../../core/automation-reviewer/ReviewRules';
import {
  getAssertion, isLiteral, isTestDeclaration, propName,
} from '../../../core/automation-reviewer/IntegrityRules';
import { AutomationTestCase } from '../contracts/automationTestCase';
import { MISSING_KINDS, MissingItem } from '../../../core/readiness/readinessTypes';
import { TEXT_NOUNS } from '../../../core/readiness/readinessConstants';
import { Capability } from '../../../core/capabilities/capabilities';
import { FlowArg, FlowUsage, PreconditionAction, StepNavigation } from '../discovery/flowExtractor';
import { MEMBER_KIND, PageContract } from '../rendering/pomRenderer';
import {
  ABSENT_MEMBER, CAPABILITY_HELPERS, DATA_FIXTURE, ENV_FUNCTION, GOTO_OPERATION, GenerationMode, K6_ENV_FUNCTION, METHOD_OPERATION,
  MIN_STATE_WORD_LENGTH, PAGE_FIXTURE, PRECONDITION_STEP_INDEX, SIGN_IN_METHOD, STORAGE_AREAS, STORAGE_HELPERS, STORAGE_HELPER_KEY_ARG, UI_PAGE_API,
} from '../constants';
import {
  KnownOrigins, isAbsoluteAddress, normalizeQuotedTexts, unescapePaths, withNormalizedAddresses,
} from './normalize';
import {
  TextDivergence, fuzzyEquals, sameDivergence, semanticValueAccepted, statesNumber,
} from './vocabulary';
import {
  capabilityErrors, contextCapabilities, focusOrderErrors, orderingErrors,
} from './capabilityChecks';

/** Assertions the LLM claims verify a step. */
export interface StepAssertionMap {
  stepIndex: number;
  assertions: string[];
}

/** A clause of an expected-result line the body could not assert while the rest of the line was. */
export interface UnassertedClause {
  stepIndex: number;
  clause: string;
  reason: string;
}

/** One LLM response entry. */
export interface GeneratedTest {
  tcKey: string;
  status: string;
  body?: string;
  stepAssertions?: StepAssertionMap[];
  missing?: MissingItem[];
  /** Quoted texts the body asserts in the application's spelling (reported by the model; checked against the validator's own). */
  divergences?: TextDivergence[];
  unasserted?: UnassertedClause[];
}

/** Validation context for one test case. */
export interface ValidationContext {
  mode: GenerationMode;
  tc: AutomationTestCase;
  contract?: PageContract;
  /** The test rendered into its real file skeleton (used for the review/integrity rules). */
  harness: string;
  /** UI: verified flows this test case must call, with the exact arguments of each call. */
  flows?: FlowUsage[];
  /** UI: states discovery verified after each step (step index → state name, URL path and the overlay open there). */
  verifiedStates?: Record<number, { state: string; urlPath: string; overlay?: string }>;
  /** UI: the actions discovery performed to establish the precondition; the body must perform exactly these before step 1. */
  preconditionActions?: PreconditionAction[];
  /** UI: the addresses discovery requested to perform the steps; the body must call each navigation method. */
  navigations?: StepNavigation[];
  /** Credential environment variables and their values; a body may never contain one of the values as a literal. */
  secrets?: Array<{ name: string; value: string }>;
  /** UI: local-storage keys the AUT profile declares, the only keys a storage helper may read. */
  storageKeys?: string[];
  /** Capabilities the test case carries; classified from its wording when absent. */
  capabilities?: Capability[];
  /** The application's origin and the gateway origins discovery observed: an address on one of them is asserted as its path. */
  origins?: KnownOrigins;
  /** UI: live-region texts discovery captured after each step (step index → texts), assertable for an unquoted message. */
  verifiedTexts?: Record<number, string[]>;
  /** UI: verified members in the order focus visited them during a step's Tab presses. */
  verifiedFocusOrder?: Record<number, string[]>;
}

/** Everything validation found: the errors that reject the entry, and what it accepted with a note. */
export interface ValidationReport {
  errors: string[];
  /** Quoted texts accepted in the application's spelling. */
  divergences: TextDivergence[];
  /** Clauses the model declared unasserted, kept when they are a proper part of a line that was asserted. */
  unasserted: UnassertedClause[];
}

interface AssertionStatement {
  norm: string;
  code: string;
  node: any;
}

/** Where a validation pass records what it accepted with a note. */
interface Collector {
  divergences: TextDivergence[];
}

/** Start of the error a leaked credential value produces; the generator blocks on it and never retries. */
export const SECRET_LEAK_ERROR = 'A string literal contains the value of the credential environment variable';

const VALUE_AT_SECOND_ARG: ReadonlySet<string> = new Set(['toHaveCSS', 'toHaveAttribute', 'toHaveJSProperty']);
const TEXT_MATCHERS: ReadonlySet<string> = new Set(['toHaveText', 'toContainText']);
const EQUALITY_MATCHERS: ReadonlySet<string> = new Set(['toEqual', 'toStrictEqual', 'toMatchObject']);
const ALLOWED_OPTION_KEYS: ReadonlySet<string> = new Set(['exact', 'ignoreCase', 'useInnerText', 'timeout']);
const TIMEOUT_OPTION = 'timeout';
const URL_MATCHER = 'toHaveURL';
const API_CONTEXT_METHODS: ReadonlySet<string> = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'fetch']);
const SNIPPET_LENGTH = 90;

function snippet(text: string): string {
  const oneLine = String(text).replace(/\s+/g, ' ').trim();
  return oneLine.length > SNIPPET_LENGTH ? `${oneLine.slice(0, SNIPPET_LENGTH - 3)}...` : oneLine;
}

/**
 * Whitespace-, semicolon- and leading-`await`-insensitive statement key.
 * @param {string} code
 * @returns {string}
 */
export function normalizeStatement(code: string): string {
  return String(code).replace(/\s+/g, '').replace(/;+$/, '').replace(/^await/, '');
}

/**
 * Fixture keys and env vars bound in a test case.
 * @param {AutomationTestCase} tc
 * @returns {{ fixtureKeys: Set<string>, envVars: Set<string> }}
 */
export function bindingsOf(tc: AutomationTestCase): { fixtureKeys: Set<string>; envVars: Set<string> } {
  const fixtureKeys = new Set<string>();
  const envVars = new Set<string>();
  tc.steps.forEach((step) => step.data.forEach((binding) => {
    if (binding.fixtureKey) fixtureKeys.add(binding.fixtureKey);
    if (binding.envVar) envVars.add(binding.envVar);
  }));
  if (tc.api?.requestBodyFixtureKey) fixtureKeys.add(tc.api.requestBodyFixtureKey);
  return { fixtureKeys, envVars };
}

/**
 * CSS rgb()/rgba() equivalents of hex colours written in a text.
 * @param {string} text
 * @returns {string[]}
 */
export function hexToRgbVariants(text: string): string[] {
  const variants: string[] = [];
  for (const match of String(text).matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)) {
    const hex = match[1].length === 3 ? match[1].split('').map((c) => c + c).join('') : match[1];
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
    variants.push(`rgb(${r}, ${g}, ${b})`, `rgba(${r}, ${g}, ${b}, 1)`);
  }
  return variants;
}

function containsAssertion(node: any, mode: GenerationMode): boolean {
  let found = false;
  recast.visit(node, {
    visitCallExpression(path: any) {
      const call = path.node;
      const isCheck = call.callee.type === 'Identifier' && call.callee.name === 'check';
      if (mode === 'K6' ? isCheck : !!getAssertion(call)) {
        found = true;
        return false;
      }
      this.traverse(path);
      return undefined;
    },
  });
  return found;
}

/**
 * The gaps the model may report in each mode (skill section F and the mode addenda). The other kinds — an unreachable
 * application, an unsupported browser, a precondition discovery could not establish — are established by code, never
 * claimed by the model.
 */
const MODEL_GAP_KINDS: Readonly<Record<GenerationMode, readonly string[]>> = Object.freeze({
  UI: ['LOCATOR', 'STATE', 'DATA', 'AUTH', 'EXPECTED_RESULT'],
  API: ['ENDPOINT', 'DATA', 'AUTH', 'EXPECTED_RESULT'],
  K6: ['SLA', 'ENDPOINT', 'DATA', 'AUTH', 'EXPECTED_RESULT'],
});

const STEP_REFERENCE = /\bstep\s+(\d+)\b/gi;

/**
 * A model's NEEDS_CONTEXT is raised as a question to an earlier stage, so a claim the input contradicts is rejected and
 * retried instead: a gap kind the mode cannot have, a missing sign-in when the contract has one, a step that does not
 * exist. Whether a LOCATOR or EXPECTED_RESULT gap is justified cannot be decided by code; the evals measure it.
 */
function needsContextClaimErrors(item: MissingItem, idx: number, ctx: ValidationContext): string[] {
  const errors: string[] = [];
  const allowed = MODEL_GAP_KINDS[ctx.mode];
  if ((MISSING_KINDS as readonly string[]).includes(item.kind) && !allowed.includes(item.kind)) {
    errors.push(`missing[${idx}].kind ${item.kind} cannot be reported for a ${ctx.mode} test case; use one of ${allowed.join(', ')}.`);
  }
  if (ctx.mode === 'UI' && item.kind === 'AUTH' && (ctx.contract?.members || []).some((member) => member.name === SIGN_IN_METHOD)) {
    errors.push(`missing[${idx}]: the page contract lists ${PAGE_FIXTURE}.${SIGN_IN_METHOD}(), which performs the verified sign-in; call it instead of reporting AUTH.`);
  }
  // A name is only useful for looking the element up when it is the test case's own wording, not a paraphrase
  const written = [ctx.tc.title, ctx.tc.precondition, ...ctx.tc.steps.flatMap((step) => [step.action, step.testData, ...step.expected])].join('\n');
  (item.names || []).filter((name) => !written.includes(name))
    .forEach((name) => errors.push(`missing[${idx}].names: "${snippet(name)}" is not written in ${ctx.tc.tcKey}. Give each name exactly as a step writes it, or leave "names" out.`));
  const steps = new Set(ctx.tc.steps.map((step) => step.index));
  [...String(item.detail || '').matchAll(STEP_REFERENCE)].map((match) => Number(match[1]))
    .filter((index) => index !== PRECONDITION_STEP_INDEX && !steps.has(index))
    .forEach((index) => errors.push(`missing[${idx}].detail refers to step ${index}, which ${ctx.tc.tcKey} does not have.`));
  errors.push(...subjectErrors(item, idx, ctx));
  return errors;
}

/**
 * An EXPECTED_RESULT gap is a question about one line of one step, so it must quote that line as its `subject`: the
 * answer replaces the line, and a gap about no line in particular cannot be applied to anything.
 */
function subjectErrors(item: MissingItem, idx: number, ctx: ValidationContext): string[] {
  if (item.kind !== 'EXPECTED_RESULT') return [];
  const subject = String(item.subject || '').trim();
  if (!subject) return [`missing[${idx}]: an EXPECTED_RESULT gap must give "subject": the expected-result line it is about, copied exactly, and "stepIndex".`];
  const steps = item.stepIndex !== undefined ? ctx.tc.steps.filter((step) => step.index === Number(item.stepIndex)) : ctx.tc.steps;
  const found = steps.some((step) => step.expected.includes(subject) || step.action === subject);
  return found ? [] : [`missing[${idx}].subject "${snippet(subject)}" is not an expected-result line${item.stepIndex !== undefined ? ` of step ${item.stepIndex}` : ''} of ${ctx.tc.tcKey}; copy the line exactly.`];
}

function validateNeedsContext(gen: GeneratedTest, ctx: ValidationContext): string[] {
  const errors: string[] = [];
  if (gen.body && gen.body.trim()) errors.push('NEEDS_CONTEXT must not include a body.');
  if (!Array.isArray(gen.missing) || gen.missing.length === 0) errors.push('NEEDS_CONTEXT requires a non-empty "missing" array.');
  (gen.missing || []).forEach((item, idx) => {
    if (!(MISSING_KINDS as readonly string[]).includes(item?.kind)) errors.push(`missing[${idx}].kind must be one of ${MODEL_GAP_KINDS[ctx.mode].join(', ')}.`);
    if (!item?.detail || !String(item.detail).trim()) errors.push(`missing[${idx}].detail is required.`);
    if (item) errors.push(...needsContextClaimErrors(item, idx, ctx));
  });
  return errors;
}

function harnessErrors(ctx: ValidationContext): string[] {
  const fileType = ctx.mode === 'K6' ? FILE_TYPE.K6 : FILE_TYPE.SPEC;
  return analyzeWithAST(ctx.harness, fileType).findings
    .filter((f) => f.severity === FINDING_SEVERITY.BLOCKER || f.severity === FINDING_SEVERITY.MAJOR)
    .map((f) => `${f.ruleId}: ${f.message}`);
}

function checkMember(node: any, ctx: ValidationContext, scope: { members: Set<string>; pageObjectVars: Set<string>; fixtureKeys: Set<string> }): string[] {
  if (node.object.type !== 'Identifier') return [];
  const objectName = node.object.name;
  const prop = propName(node);
  const errors: string[] = [];
  if (objectName === DATA_FIXTURE && (node.computed || !prop || !scope.fixtureKeys.has(prop))) {
    errors.push(`data.${prop ?? '[computed]'} is not a fixture key bound in the test case (${[...scope.fixtureKeys].join(', ') || 'none'}).`);
  }
  // The capability delegates and absent() live on BasePage, not in the contract; the capability checks gate them
  const delegate = prop !== null && (CAPABILITY_HELPERS[prop]?.kind === 'member' || prop === ABSENT_MEMBER);
  if (ctx.mode === 'UI' && scope.pageObjectVars.has(objectName) && prop && !scope.members.has(prop) && !delegate) {
    errors.push(`${objectName}.${prop} is not a member of the verified page contract.`);
  }
  if (ctx.mode === 'UI' && objectName === 'page' && prop && !UI_PAGE_API.has(prop)) {
    errors.push(`page.${prop} is not allowed; use page-object members (keyboard, viewport, clock and tabs go through ${PAGE_FIXTURE}.pressTab/pressKey/setViewport/installClock/travelDays/openNewTab).`);
  }
  if (ctx.mode === 'API' && objectName === 'apiContext' && prop && !API_CONTEXT_METHODS.has(prop)) {
    errors.push(`apiContext.${prop} is not an allowed request method.`);
  }
  return errors;
}

function collectBodyFacts(ast: any, ctx: ValidationContext): { statements: AssertionStatement[]; errors: string[] } {
  const statements: AssertionStatement[] = [];
  const errors: string[] = [];
  const { fixtureKeys, envVars } = bindingsOf(ctx.tc);
  const scope = { members: new Set((ctx.contract?.members || []).map((m) => m.name)), pageObjectVars: new Set([PAGE_FIXTURE]), fixtureKeys };
  const envFunction = ctx.mode === 'K6' ? K6_ENV_FUNCTION : ENV_FUNCTION;

  recast.visit(ast, {
    visitExpressionStatement(path: any) {
      if (containsAssertion(path.node, ctx.mode)) {
        const code = recast.print(path.node).code;
        statements.push({ norm: normalizeStatement(code), code, node: path.node });
      }
      this.traverse(path);
    },
    visitImportDeclaration() {
      errors.push('Imports are not allowed in a test body.');
      return false;
    },
    visitVariableDeclarator(path: any) {
      const { init, id } = path.node;
      if (init?.type === 'NewExpression' && init.callee.type === 'Identifier' && init.callee.name === ctx.contract?.pageObject && id.type === 'Identifier') {
        scope.pageObjectVars.add(id.name);
      }
      this.traverse(path);
    },
    visitCallExpression(path: any) {
      const { node } = path;
      if (node.callee.type === 'Identifier' && node.callee.name === 'require') errors.push('require() is not allowed in a test body.');
      if (isTestDeclaration(node)) errors.push('Nested test declarations are not allowed in a test body.');
      if (node.callee.type === 'Identifier' && node.callee.name === envFunction) {
        const arg = node.arguments[0];
        if (!isLiteral(arg) || !envVars.has(String(arg.value))) {
          errors.push(`${envFunction}(${arg ? recast.print(arg).code : ''}) must use an environment variable bound in the test case (${[...envVars].join(', ') || 'none'}).`);
        }
      }
      this.traverse(path);
    },
    visitMemberExpression(path: any) {
      errors.push(...checkMember(path.node, ctx, scope));
      this.traverse(path);
    },
  });
  return { statements, errors };
}

/** A text an expected result quotes — "Cancel", 'Log out?' — which an assertion of that step must check. */
const QUOTED_TEXT = /"([^"\n]{1,160})"|(?:^|[\s(])'([^'\n]{1,160})'(?=$|[\s).,;:])/g;

/**
 * The texts an expected result quotes, minus data-binding tokens. A quoted text is the one part of an expected
 * result that is unambiguous, so a body that asserts the element's presence but not that text has weakened the test.
 * A quoted address on the application's origin (or a gateway's) is returned as its path, the form an assertion uses.
 * @param {string} expected
 * @param {KnownOrigins} [origins]
 * @returns {string[]}
 */
export function quotedTexts(expected: string, origins?: KnownOrigins): string[] {
  const texts: string[] = [];
  for (const match of String(expected).matchAll(QUOTED_TEXT)) {
    const text = (match[1] ?? match[2] ?? '').trim();
    if (text && !/^\{\{.*\}\}$/.test(text)) texts.push(text);
  }
  return normalizeQuotedTexts([...new Set(texts)], origins);
}

/** The string literals an assertion's code holds. */
function stringLiteralsIn(code: string): string[] {
  return [...String(code).matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g)].map((match) => (match[1] ?? match[2] ?? '').replace(/\\(.)/g, '$1'));
}

/**
 * A quoted text the mapped code asserts in a spelling that differs only by case, spacing or punctuation. Accepted —
 * the application's wording is what the test must check — but recorded, so the difference is raised to a human.
 */
function fuzzyMatchIn(text: string, mappedCode: string): string | undefined {
  return stringLiteralsIn(mappedCode).find((literal) => literal !== text && fuzzyEquals(literal, text));
}

/**
 * A positive presence, state or attribute assertion on a page-object member: `expect(<fixture>.<member>).toBeVisible()`,
 * `toBeDisabled()`, `toHaveAttribute('href', …)` and the like — each passes only when the member's locator resolves,
 * so each proves its text is shown.
 */
const VISIBLE_MEMBER = /expect\(\s*\w+\.(\w+)\s*\)\s*\.(?:toBeVisible|toBeDisabled|toBeEnabled|toBeChecked|toBeEditable|toBeFocused|toHaveAttribute|toHaveAccessibleName)\(/g;

/**
 * The texts a step's mapped assertions prove by presence: a member asserted visible whose locator matches a text
 * exactly (a role's name, a text locator) or as part of its element's text, or whose locator reads the account
 * identifier from its variable.
 * @param {string} mappedCode
 * @param {ValidationContext} ctx
 * @returns {Set<string>}
 */
function textsProvenByPresence(mappedCode: string, ctx: ValidationContext): Set<string> {
  const proven = new Set<string>();
  const members = new Map((ctx.contract?.members || []).map((member) => [member.name, member]));
  const secretValues = new Map((ctx.secrets || []).map((secret) => [secret.name, secret.value]));
  for (const match of mappedCode.matchAll(VISIBLE_MEMBER)) {
    const member = members.get(match[1]);
    if (member?.matchesText) proven.add(member.matchesText);
    if (member?.containsText) proven.add(member.containsText);
    if (member?.accessibleName) proven.add(member.accessibleName);
    const value = member?.envVar ? secretValues.get(member.envVar) : undefined;
    if (value) proven.add(value);
  }
  return proven;
}

function quotedTextErrors(step: AutomationTestCase['steps'][number], mappedCode: string, ctx: ValidationContext, collector: Collector): string[] {
  const proven = textsProvenByPresence(mappedCode, ctx);
  const searchable = unescapePaths(mappedCode);
  const errors: string[] = [];
  for (const text of quotedTexts(step.expected.join('\n'), ctx.origins)) {
    if (proven.has(text) || searchable.includes(text) || hexToRgbVariants(text).some((variant) => mappedCode.includes(variant))) continue;
    // A member whose locator text is the quoted text in another spelling proves it just as a literal would
    const actual = fuzzyMatchIn(text, mappedCode) ?? [...proven].find((provenText) => fuzzyEquals(provenText, text));
    if (actual !== undefined) {
      collector.divergences.push({ stepIndex: step.index, expected: text, actual });
      continue;
    }
    errors.push(`Step ${step.index}: the expected result quotes "${snippet(text)}" but no assertion mapped to the step checks that text `
      + '(toHaveText / toContainText / toHaveValue / toHaveAttribute, or toBeVisible / toBeDisabled / toBeEnabled / toBeChecked on a contract member whose matchesText, containsText, accessibleName or envVar is that text).');
  }
  return errors;
}

const URL_ASSERTION = /\.toHaveURL\s*\(/;
const NEGATED_ASSERTION = /\.not\s*\./;

/**
 * A step whose every assertion is that the address is the one the page already had before the step. Such a check is
 * true the moment it runs, before the application has answered at all, so it passes whether or not the application
 * later does what the step forbids. Beside an assertion on what the application shows in response it is fine.
 * @param {number} stepIndex
 * @param {string[]} assertions - The assertions mapped to the step
 * @param {ValidationContext} ctx
 * @returns {string[]}
 */
function unchangedUrlOnlyErrors(stepIndex: number, assertions: string[], ctx: ValidationContext): string[] {
  const [before, after] = [ctx.verifiedStates?.[stepIndex - 1], ctx.verifiedStates?.[stepIndex]];
  if (assertions.length === 0 || !before || !after || before.urlPath !== after.urlPath) return [];
  if (!assertions.every((assertion) => URL_ASSERTION.test(assertion) && !NEGATED_ASSERTION.test(assertion))) return [];
  return [`Step ${stepIndex}: its only assertion is that the URL is unchanged ("${after.urlPath}"), which is already true before the application `
    + 'answers, so the test cannot fail. Assert first what the application shows in response to the step; if the test case names nothing '
    + 'to observe, return NEEDS_CONTEXT with kind STATE.'];
}

function checkStepMapping(gen: GeneratedTest, statements: AssertionStatement[], ctx: ValidationContext, collector: Collector): string[] {
  const { tc } = ctx;
  const errors: string[] = [];
  const entries = Array.isArray(gen.stepAssertions) ? gen.stepAssertions : [];
  const inBody = new Map<string, number>();
  statements.forEach((s) => inBody.set(s.norm, (inBody.get(s.norm) || 0) + 1));
  const listed = new Map<string, number>();
  const distinctByStep = new Map<number, Set<string>>();
  for (const entry of entries) {
    const step = tc.steps.find((s) => s.index === entry.stepIndex);
    if (!step) {
      errors.push(`stepAssertions references unknown step ${entry.stepIndex}.`);
      continue;
    }
    const own = distinctByStep.get(step.index) || new Set<string>();
    distinctByStep.set(step.index, own);
    for (const assertion of entry.assertions || []) {
      const norm = normalizeStatement(assertion);
      if (!inBody.has(norm)) errors.push(`Step ${step.index}: listed assertion is not a statement in the body: ${snippet(assertion)}`);
      // One statement verifies one expected result: listing it twice would count it twice
      if (own.has(norm)) errors.push(`Step ${step.index} lists the same assertion more than once: ${snippet(assertion)}`);
      own.add(norm);
      listed.set(norm, (listed.get(norm) || 0) + 1);
    }
  }
  listed.forEach((times, norm) => {
    const occurrences = inBody.get(norm) || 0;
    if (occurrences > 0 && times > occurrences) {
      errors.push(`An assertion is listed under ${times} steps but appears ${occurrences} time(s) in the body; each step needs its own statement: ${snippet(statements.find((s) => s.norm === norm)?.code || norm)}`);
    }
  });
  const mapped = new Set(listed.keys());
  for (const step of tc.steps.filter((s) => s.expected.length > 0)) {
    const own = entries.filter((e) => e.stepIndex === step.index);
    const count = distinctByStep.get(step.index)?.size || 0;
    if (count < step.expected.length) {
      errors.push(`Step ${step.index} has ${step.expected.length} expected result(s) ("${snippet(step.expected.join('; '))}") but ${count} mapped assertion(s).`);
    }
    errors.push(...quotedTextErrors(step, own.flatMap((e) => e.assertions || []).join('\n'), ctx, collector));
    errors.push(...unchangedUrlOnlyErrors(step.index, own.flatMap((e) => e.assertions || []), ctx));
  }
  statements.filter((s) => !mapped.has(s.norm)).forEach((s) => errors.push(`Assertion is not mapped to any step: ${snippet(s.code)}`));
  return errors;
}

function regexChunks(pattern: string): string[] {
  return pattern.replace(/\\(.)/g, '$1').split(/[\^$.*+?()[\]{}|]/).map((chunk) => chunk.trim()).filter((chunk) => chunk.length >= 3);
}

function timeoutErrors(options: any, allowed: string, label: string): string[] {
  const timeout = options.properties.find((p: any) => (p.key?.name ?? p.key?.value) === TIMEOUT_OPTION);
  if (!timeout) return [];
  const { value } = timeout;
  const isNumber = value?.type === 'NumericLiteral' || (value?.type === 'Literal' && typeof value.value === 'number');
  return isNumber && allowed.includes(String(value.value)) ? [] : [`${label}: timeout must be a number stated in the step's expected result.`];
}

/** Expected-result wording that says a field or text is empty, the only licence for asserting an empty value. */
const STATES_EMPTINESS = /\b(?:empty|blank|clear(?:s|ed)?|no (?:text|value))\b/i;

/**
 * An empty expected value. `toContainText('')` holds for every element, so it can never fail; an exact empty value
 * (`toHaveValue('')`, `toHaveText('')`) is a real check, but only one the step asks for when it says so.
 */
function emptyValueErrors(matcher: string, allowed: string, label: string): string[] {
  if (matcher === 'toContainText') return [`${label}: every text contains the empty text, so this assertion can never fail.`];
  return STATES_EMPTINESS.test(allowed) ? [] : [`${label}: asserts an empty value, but the step's expected result does not say it is empty.`];
}

/** An unescaped `|` outside a character class: the pattern accepts any of several texts. */
function hasAlternation(pattern: string): boolean {
  let inClass = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\') i += 1;
    else if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '|' && !inClass) return true;
  }
  return false;
}

function matchesEmptyText(pattern: string, flags: string): boolean {
  try {
    return new RegExp(pattern, flags.replace(/[^imsu]/g, '')).test('');
  } catch {
    return false;
  }
}

function regexErrors(arg: any, allowed: string, label: string): string[] {
  const pattern = arg.pattern ?? arg.regex?.pattern ?? '';
  const flags = arg.flags ?? arg.regex?.flags ?? '';
  if (hasAlternation(pattern)) return [`${label}: regular expression /${pattern}/ accepts any of several texts; assert the single expected text.`];
  if (matchesEmptyText(pattern, flags)) return [`${label}: regular expression /${pattern}/ matches an empty text, so it can never fail.`];
  const chunks = regexChunks(pattern);
  if (chunks.length === 0) return [`${label}: regular expression /${pattern}/ contains no literal text from the expected result.`];
  const missing = chunks.filter((chunk) => !allowed.includes(chunk));
  return missing.length > 0 ? [`${label}: regular expression text "${missing.join('", "')}" does not appear in the step's expected result.`] : [];
}

/** What one expected value is checked against. */
interface ValueScope {
  /** The step's expected-result text (plus a verified URL or status code where allowed). */
  allowed: string;
  label: string;
  matcher: string;
  negated: boolean;
  /** First argument of toHaveAttribute / toHaveCSS when it is a literal. */
  attribute?: string;
  stepIndex: number;
  /** Texts discovery captured in live regions after the step. */
  verifiedTexts: string[];
  collector?: Collector;
}

/**
 * A string value the step does not write, accepted all the same: the vocabulary licenses it for the step's wording
 * (B2), it is a live-region text discovery verified for a message the step names without quoting, or it differs
 * from a quoted text only by case, spacing or punctuation — recorded as a divergence.
 */
function stringValueAccepted(value: string, scope: ValueScope): boolean {
  if (semanticValueAccepted(scope.allowed, scope.matcher, scope.attribute, value, scope.negated)) return true;
  if (TEXT_MATCHERS.has(scope.matcher) && scope.verifiedTexts.includes(value) && TEXT_NOUNS.test(scope.allowed)) return true;
  const quoted = quotedTexts(scope.allowed).find((text) => fuzzyEquals(text, value) && text !== value);
  if (quoted === undefined) return false;
  scope.collector?.divergences.push({ stepIndex: scope.stepIndex, expected: quoted, actual: value });
  return true;
}

function stringValueErrors(value: string, scope: ValueScope): string[] {
  const { allowed, matcher, label } = scope;
  if (value === '' && !semanticValueAccepted(allowed, matcher, scope.attribute, value, scope.negated)) return emptyValueErrors(matcher, allowed, label);
  if (allowed.includes(value) || (matcher === 'toHaveCSS' && hexToRgbVariants(allowed).includes(value))) return [];
  if (stringValueAccepted(value, scope)) return [];
  if (isAbsoluteAddress(value)) return [`${label}: "${snippet(value)}" is an absolute address; assert an address on the application as toHaveURL('<path>'), and another origin's only as a quoted href attribute value.`];
  return [`${label}: expected value "${snippet(value)}" does not appear in the step's expected result.`];
}

function numberValueErrors(value: number, scope: ValueScope): string[] {
  if (statesNumber(scope.allowed, value)) return [];
  if (semanticValueAccepted(scope.allowed, scope.matcher, scope.attribute, value, scope.negated)) return [];
  return [`${scope.label}: expected number ${value} does not appear in the step's expected result.`];
}

function valueErrors(arg: any, scope: ValueScope): string[] {
  if (!arg) return [];
  const { allowed, label, matcher } = scope;
  const isString = arg.type === 'StringLiteral' || (arg.type === 'Literal' && typeof arg.value === 'string');
  if (isString) return stringValueErrors(String(arg.value), scope);
  if (arg.type === 'NumericLiteral' || (arg.type === 'Literal' && typeof arg.value === 'number')) return numberValueErrors(Number(arg.value), scope);
  if (arg.type === 'RegExpLiteral' || arg.regex) return regexErrors(arg, allowed, label);
  if (arg.type === 'TemplateLiteral' && arg.expressions.length === 0) {
    return valueErrors({ type: 'StringLiteral', value: arg.quasis[0]?.value?.cooked ?? '' }, scope);
  }
  if (arg.type === 'MemberExpression' && arg.object.type === 'Identifier' && arg.object.name === DATA_FIXTURE) return [];
  if (arg.type === 'CallExpression' && arg.callee.type === 'Identifier' && arg.callee.name === ENV_FUNCTION) return [];
  if (arg.type === 'ObjectExpression') {
    // An equality matcher's object is the expected shape (a request body): each field value is checked, keys are the shape
    if (EQUALITY_MATCHERS.has(matcher)) return arg.properties.flatMap((p: any) => (p.value ? valueErrors(p.value, scope) : []));
    const keys = arg.properties.map((p: any) => p.key?.name ?? p.key?.value);
    const invalid = keys.filter((key: string) => !ALLOWED_OPTION_KEYS.has(key));
    return invalid.length > 0 ? [`${label}: assertion option(s) ${invalid.join(', ')} are not allowed.`] : timeoutErrors(arg, allowed, label);
  }
  return [`${label}: expected value must be a literal from the test case, data.<key> or env(); got ${snippet(recast.print(arg).code)} (matcher ${matcher}).`];
}

/** Facts about the step an assertion's values are checked against. */
interface ProvenanceFacts {
  allowed: string;
  stepIndex: number;
  verifiedUrl?: string;
  verifiedTexts?: string[];
  collector?: Collector;
}

function assertionProvenanceErrors(statement: AssertionStatement, facts: ProvenanceFacts): string[] {
  const errors: string[] = [];
  recast.visit(statement.node, {
    visitCallExpression(path: any) {
      const assertion = getAssertion(path.node);
      if (assertion) {
        const [first] = path.node.arguments;
        const args = VALUE_AT_SECOND_ARG.has(assertion.matcher) ? path.node.arguments.slice(1) : path.node.arguments;
        const allowed = assertion.matcher === URL_MATCHER && facts.verifiedUrl ? `${facts.allowed}\n${facts.verifiedUrl}` : facts.allowed;
        const scope: ValueScope = {
          allowed, label: `Step ${facts.stepIndex} ${assertion.matcher}()`, matcher: assertion.matcher, negated: assertion.negated,
          attribute: VALUE_AT_SECOND_ARG.has(assertion.matcher) && isLiteral(first) ? String(first.value) : undefined,
          stepIndex: facts.stepIndex, verifiedTexts: facts.verifiedTexts || [], collector: facts.collector,
        };
        args.forEach((arg: any) => errors.push(...valueErrors(arg, scope)));
      }
      this.traverse(path);
    },
  });
  return errors;
}

/**
 * Wording that makes a negated assertion the faithful one: the expected result says something is absent, closed,
 * disabled, hidden or empty.
 */
const STATES_ABSENCE = new RegExp(`\\b(?:${[
  'not', 'no', 'never', 'without', 'none', 'nothing', 'cannot', "can't", "isn't", "aren't", "doesn't", "don't", "won't",
  'disappears?', 'disappeared', 'hidden', 'hides?', 'closes?', 'closed', 'dismiss(?:es|ed)?', 'removed?', 'disabled',
  'longer', 'absent', 'masked', 'unchecked', 'deselected', 'empty', 'cleared',
  // "opens in the same tab" is asserted as not target="_blank"; "stays on the page" as not navigating away
  'same tab', 'same window', 'stays?', 'remains?',
].join('|')})\\b`, 'i');

/**
 * A negated assertion mapped to a step that states nothing absent inverts the expected result: `.not.toHaveText('X')`
 * for "the error 'X' is displayed" passes exactly when the application is wrong.
 */
function polarityErrors(statement: AssertionStatement, expected: string, stepIndex: number): string[] {
  if (STATES_ABSENCE.test(expected)) return [];
  const errors: string[] = [];
  recast.visit(statement.node, {
    visitCallExpression(path: any) {
      const assertion = getAssertion(path.node);
      if (assertion?.negated) {
        errors.push(`Step ${stepIndex}: not.${assertion.matcher}() asserts the opposite of the expected result, which says nothing is absent, `
          + `hidden, closed or disabled: ${snippet(statement.code)}`);
      }
      this.traverse(path);
    },
  });
  return errors;
}

function nonAssertionLiteralErrors(ast: any, statements: AssertionStatement[], tc: AutomationTestCase): string[] {
  const allText = [tc.title, tc.objective, tc.precondition, ...tc.steps.flatMap((s) => [s.action, s.testData, ...s.expected])].join('\n');
  const assertionNodes = new Set(statements.map((s) => s.node));
  const errors: string[] = [];
  recast.visit(ast, {
    visitExpressionStatement(path: any) {
      if (assertionNodes.has(path.node)) return false;
      this.traverse(path);
      return undefined;
    },
    visitLiteral(path: any) {
      const { node } = path;
      const parent = path.parent?.node;
      if (typeof node.value !== 'string' || node.value === '') return false;
      const isKey = (parent?.type === 'ObjectProperty' || parent?.type === 'Property') && parent.key === node;
      const calleeName = parent?.type === 'CallExpression'
        ? (parent.callee.type === 'Identifier' ? parent.callee.name : propName(parent.callee))
        : null;
      // A key name, an environment variable name and a storage area are arguments of the harness, not application facts
      const storageArea = STORAGE_HELPERS.includes(calleeName || '') && STORAGE_AREAS.includes(node.value);
      const exempt = calleeName === 'press' || calleeName === 'pressKey' || calleeName === ENV_FUNCTION || storageArea;
      if (!isKey && !exempt && !allText.includes(node.value)) {
        errors.push(`Literal "${snippet(node.value)}" does not appear in the test case; use a data binding.`);
      }
      return false;
    },
  });
  return errors;
}

function stateWords(stateName: string): string[] {
  return stateName.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/)
    .filter((word) => word.length >= MIN_STATE_WORD_LENGTH);
}

/** Expected results stating the user stays where they are. */
const STAYS_ON_PAGE = /\b(?:remains?|stays?|is still|are still) on\b|\bno (?:redirect|redirection|navigation)\b|\bnot (?:redirected|navigated)\b|\bdoes not (?:redirect|navigate|leave)\b/i;

/**
 * URL path of the state discovery verified after a step. It may be used as a `toHaveURL` value only when the step's
 * expected result names that state (one of the state name's words appears in it), or when the step says the user stays
 * on the page and discovery saw the same URL before and after the step.
 * @param {ValidationContext} ctx
 * @param {number} stepIndex
 * @returns {string|undefined}
 */
export function verifiedUrlFor(ctx: ValidationContext, stepIndex: number): string | undefined {
  const verified = ctx.verifiedStates?.[stepIndex];
  if (!verified) return undefined;
  // A dialog or menu opens without changing the address, so its URL is the page's underneath — it cannot prove the step.
  if (verified.overlay) return undefined;
  const expected = (ctx.tc.steps.find((s) => s.index === stepIndex)?.expected.join(' ') || '').toLowerCase();
  if (STAYS_ON_PAGE.test(expected)) {
    // "Remains on the page / no redirect": the URL discovery saw before the step, and still saw after it, may be asserted.
    // The state words are ignored here — "no redirect to the dashboard page" must never allow the dashboard URL.
    const before = ctx.verifiedStates?.[stepIndex - 1];
    return before && before.urlPath === verified.urlPath ? verified.urlPath : undefined;
  }
  return stateWords(verified.state).some((word) => expected.includes(word)) ? verified.urlPath : undefined;
}

/** An assertion whose value came from a discovery-verified state rather than the test case text. */
export interface DiscoveryProvenance {
  stepIndex: number;
  assertion: string;
  state: string;
  urlPath: string;
}

function parseStatement(code: string): any | null {
  try {
    return parseTypeScript(`async function __ariaAssertion() {\n${code}\n}`).program.body[0].body.body[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * Assertions that are valid only because of a discovery-verified URL path (recorded for traceability).
 * @param {GeneratedTest} gen
 * @param {ValidationContext} ctx
 * @returns {DiscoveryProvenance[]}
 */
export function discoveryProvenance(gen: GeneratedTest, ctx: ValidationContext): DiscoveryProvenance[] {
  if (ctx.mode !== 'UI') return [];
  return (gen.stepAssertions || []).flatMap((entry) => {
    const url = verifiedUrlFor(ctx, entry.stepIndex);
    const verified = ctx.verifiedStates?.[entry.stepIndex];
    if (!url || !verified) return [];
    const expected = ctx.tc.steps.find((s) => s.index === entry.stepIndex)?.expected.join('\n') || '';
    return (entry.assertions || []).filter((assertion) => {
      const node = parseStatement(assertion);
      const statement = { norm: normalizeStatement(assertion), code: assertion, node };
      const facts = { allowed: withNormalizedAddresses(expected, ctx.origins), stepIndex: entry.stepIndex, verifiedTexts: ctx.verifiedTexts?.[entry.stepIndex] };
      return !!node && assertionProvenanceErrors(statement, facts).length > 0
        && assertionProvenanceErrors(statement, { ...facts, verifiedUrl: url }).length === 0;
    }).map((assertion) => ({
      stepIndex: entry.stepIndex, assertion, state: verified.state, urlPath: url,
    }));
  });
}

function argMatches(node: any, arg: FlowArg): boolean {
  if (arg.kind === 'literal') return isLiteral(node) && String(node.value) === arg.value;
  if (arg.kind === 'data') {
    return node?.type === 'MemberExpression' && !node.computed && node.object.type === 'Identifier'
      && node.object.name === DATA_FIXTURE && propName(node) === arg.key;
  }
  return node?.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === ENV_FUNCTION
    && isLiteral(node.arguments[0]) && node.arguments[0].value === arg.name;
}

function argsMatch(nodes: any[], args: Record<string, FlowArg>): boolean {
  const params = Object.keys(args);
  if (params.length === 0) return nodes.length === 0;
  if (nodes.length !== 1 || nodes[0].type !== 'ObjectExpression') return false;
  const props = new Map<string, any>(nodes[0].properties.map((p: any) => [p.key?.name ?? p.key?.value, p.value]));
  return props.size === params.length && params.every((param) => props.has(param) && argMatches(props.get(param), args[param]));
}

function describeArgs(args: Record<string, FlowArg>): string {
  const entries = Object.entries(args);
  return entries.length === 0 ? '()' : `({ ${entries.map(([param, arg]) => `${param}: ${arg.expression}`).join(', ')} })`;
}

function checkFlowCall(
  path: any,
  member: string,
  ctx: ValidationContext,
  remaining: Map<string, Array<Record<string, FlowArg>>>,
  topLevel: Set<any>,
): string[] {
  const calls = remaining.get(member);
  if (!calls) return [`featurePage.${member}() is not a verified flow for ${ctx.tc.tcKey}; perform the test case's own steps instead.`];
  if (path.parent?.node?.type !== 'AwaitExpression' || !topLevel.has(path.parent.parent?.node)) {
    return [`featurePage.${member}() must be awaited as its own top-level statement.`];
  }
  if (calls.length === 0) return [`featurePage.${member}() is called more often than ${ctx.tc.tcKey} performs it.`];
  const index = calls.findIndex((args) => argsMatch(path.node.arguments, args));
  if (index === -1) return [`featurePage.${member}() arguments must be exactly ${calls.map(describeArgs).join(' or ')}.`];
  calls.splice(index, 1);
  return [];
}

function flowCallErrors(ast: any, ctx: ValidationContext): string[] {
  const flowMembers = new Set((ctx.contract?.members || []).filter((m) => m.kind === MEMBER_KIND.FLOW).map((m) => m.name));
  if (ctx.mode !== 'UI' || flowMembers.size === 0) return [];
  const topLevel = new Set<any>(ast.program.body[0].body.body);
  const remaining = new Map((ctx.flows || []).map((usage) => [usage.member, [...usage.calls]]));
  const errors: string[] = [];
  recast.visit(ast, {
    visitCallExpression(path: any) {
      const { callee } = path.node;
      const member = callee.type === 'MemberExpression' && callee.object.type === 'Identifier' ? propName(callee) : null;
      if (member && flowMembers.has(member)) errors.push(...checkFlowCall(path, member, ctx, remaining, topLevel));
      this.traverse(path);
    },
  });
  return errors;
}

/**
 * Identity of a top-level action statement: `member:op` for `featurePage.member.op()`, `page:op` for `page.op()`,
 * and the bare method name for `featurePage.method()` (a navigation method, as a `goto` action renders).
 */
function actionToken(statement: any): string | null {
  const expression = statement.type === 'ExpressionStatement' ? statement.expression : null;
  const call = expression?.type === 'AwaitExpression' ? expression.argument : expression;
  if (call?.type !== 'CallExpression' || call.callee.type !== 'MemberExpression') return null;
  const target = call.callee.object;
  if (target.type === 'Identifier' && target.name === 'page') return `page:${propName(call.callee)}`;
  if (target.type === 'Identifier' && target.name === PAGE_FIXTURE) return propName(call.callee);
  return target.type === 'MemberExpression' ? `${propName(target)}:${propName(call.callee)}` : null;
}

/** The token a verified action (of a flow or a precondition) must appear as in a body. */
function expectedToken(action: { member?: string; op: string }): string {
  if (action.op === GOTO_OPERATION || action.op === METHOD_OPERATION) return action.member ?? '';
  return `${action.member ?? 'page'}:${action.op}`;
}

function inlineFlowErrors(ast: any, ctx: ValidationContext): string[] {
  if (ctx.mode !== 'UI' || !ctx.flows || ctx.flows.length === 0) return [];
  const tokens = (ast.program.body[0].body.body as any[]).map(actionToken);
  return ctx.flows
    .filter((usage) => {
      const sequence = usage.actions.map(expectedToken);
      return tokens.some((_, start) => sequence.every((token, offset) => tokens[start + offset] === token));
    })
    .map((usage) => `The body performs the actions of verified flow ${usage.member} one by one; call featurePage.${usage.member}(...) instead.`);
}

/** The call a top-level statement makes (`await x.y()` or `x.y()`), or null. */
function statementCall(statement: any): any | null {
  const expression = statement?.type === 'ExpressionStatement' ? statement.expression : null;
  const call = expression?.type === 'AwaitExpression' ? expression.argument : expression;
  return call?.type === 'CallExpression' ? call : null;
}

function describePrecondition(actions: PreconditionAction[]): string {
  return actions
    .map((action) => {
      if (action.op === GOTO_OPERATION || action.op === METHOD_OPERATION) return `${PAGE_FIXTURE}.${action.member}()`;
      return `${action.member ? `${PAGE_FIXTURE}.${action.member}` : 'page'}.${action.op}(${action.value?.expression ?? ''})`;
    })
    .join('; ');
}

/** Whether the statements from `start` perform the precondition actions with exactly their arguments. */
function preconditionMatchesAt(statements: any[], start: number, actions: PreconditionAction[]): boolean {
  return actions.every((action, offset) => {
    const args = statementCall(statements[start + offset])?.arguments ?? [];
    return action.value ? args.length === 1 && argMatches(args[0], action.value) : args.length === 0;
  });
}

/**
 * The body must establish the precondition exactly as discovery did: the verified actions, contiguous, in order,
 * with their arguments, and before any assertion — the precondition is the situation the steps start from.
 */
function preconditionErrors(ast: any, statements: AssertionStatement[], ctx: ValidationContext): string[] {
  const actions = ctx.preconditionActions || [];
  if (ctx.mode !== 'UI' || actions.length === 0) return [];
  const topLevel = ast.program.body[0].body.body as any[];
  const tokens = topLevel.map(actionToken);
  const sequence = actions.map(expectedToken);
  const starts = tokens.map((_, index) => index).filter((start) => sequence.every((token, offset) => tokens[start + offset] === token));
  const expected = `The precondition of ${ctx.tc.tcKey} is established by the actions discovery verified, in order and before step 1: ${describePrecondition(actions)}.`;
  if (starts.length === 0) return [`${expected} The body does not perform them.`];
  if (!starts.some((start) => preconditionMatchesAt(topLevel, start, actions))) return [`${expected} The body performs them with different arguments.`];
  const assertionNodes = new Set(statements.map((s) => s.node));
  const firstAssertion = topLevel.findIndex((statement) => assertionNodes.has(statement));
  const endsBeforeAssertions = starts.some((start) => preconditionMatchesAt(topLevel, start, actions) && (firstAssertion === -1 || start + actions.length <= firstAssertion));
  return endsBeforeAssertions ? [] : [`${expected} The body asserts before they are complete.`];
}

/**
 * A step discovery performed by requesting an address must be performed that way: the body calls the navigation
 * method itself, or a verified flow that does. Reaching the page some other way — a menu click, or not at all — is
 * not what was verified, and the assertions that follow would run on whatever page the test happens to be on.
 */
function navigationErrors(body: string, ctx: ValidationContext): string[] {
  if (ctx.mode !== 'UI') return [];
  const calls = (member: string) => new RegExp(`\\.${member}\\s*\\(`).test(body);
  const flowMembers = new Map((ctx.contract?.members || []).map((member) => [member.name, member.actions || []]));
  const viaFlow = (member: string) => (ctx.flows || []).some((flow) => calls(flow.member)
    && (flowMembers.get(flow.member) || []).some((action) => action.member === member));
  return (ctx.navigations || [])
    .filter((navigation) => !calls(navigation.member) && !viaFlow(navigation.member))
    .map((navigation) => `Step ${navigation.stepIndex}: discovery performed this step by requesting an address — call `
      + `await <fixture>.${navigation.member}() for it. Do not replace it with a click and do not leave it out.`);
}

const LOOP_TYPES: ReadonlySet<string> = new Set(['ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement']);
const NESTED_FUNCTION_TYPES: ReadonlySet<string> = new Set(['FunctionExpression', 'ArrowFunctionExpression', 'FunctionDeclaration']);

/** The enclosing loop or nested function of a path inside the body wrapper, or null when it runs straight through. */
function enclosingBlocker(path: any, wrapper: any): 'loop' | 'function' | null {
  for (let current = path.parent; current && current.node !== wrapper; current = current.parent) {
    if (LOOP_TYPES.has(current.node?.type)) return 'loop';
    if (NESTED_FUNCTION_TYPES.has(current.node?.type)) return 'function';
  }
  return null;
}

/**
 * Every assertion must run exactly once, in step order. One inside a loop runs as often as the loop does — zero times
 * for `for (const x of [])` or `while (false)` — and one inside a nested function runs only if that function is called.
 * A `return` in the body ends the test before the steps after it. (Conditions, `catch` and `try` are the integrity
 * rules' INT-001 and INT-003.) A function that only computes a subject, like `expect.poll(() => storedValue(...))`,
 * holds no assertion and is allowed.
 */
function controlFlowErrors(ast: any, ctx: ValidationContext): string[] {
  if (ctx.mode === 'K6') return [];
  const wrapper = ast.program.body[0];
  const errors = new Set<string>();
  recast.visit(ast, {
    visitCallExpression(path: any) {
      const blocker = getAssertion(path.node) ? enclosingBlocker(path, wrapper) : null;
      if (blocker === 'loop') errors.add(`An assertion inside a loop runs as often as the loop does, possibly never; write it as its own statement: ${snippet(recast.print(path.node).code)}`);
      if (blocker === 'function') errors.add(`An assertion inside a nested function runs only if the function is called; write it as a top-level statement: ${snippet(recast.print(path.node).code)}`);
      this.traverse(path);
    },
    visitReturnStatement(path: any) {
      if (enclosingBlocker(path, wrapper) !== 'function') errors.add('return is not allowed in a test body: it ends the test before its remaining steps.');
      this.traverse(path);
    },
  });
  return [...errors];
}

/**
 * A storage key is application knowledge: a storage helper may read only a key the AUT profile declares, written as a
 * literal the test case names. A key the model inferred would assert an application detail nobody verified.
 */
function storageKeyErrors(ast: any, ctx: ValidationContext): string[] {
  const declared = ctx.storageKeys || [];
  const caseText = [ctx.tc.title, ctx.tc.precondition, ...ctx.tc.steps.flatMap((s) => [s.action, s.testData, ...s.expected])].join('\n');
  const errors = new Set<string>();
  const checkKey = (helper: string, arg: any) => {
    const key = isLiteral(arg) ? String(arg.value) : null;
    if (key === null) errors.add(`${helper}() must name its storage key as a string literal.`);
    else if (!declared.includes(key)) {
      errors.add(`Storage key "${key}" is not declared in the AUT profile (declared: ${declared.join(', ') || 'none'}); `
        + 'report NEEDS_CONTEXT { "kind": "EXPECTED_RESULT" } instead of reading it.');
    } else if (!caseText.includes(key)) errors.add(`Storage key "${key}" is declared but the test case never names it.`);
  };
  recast.visit(ast, {
    visitCallExpression(path: any) {
      const { callee, arguments: args } = path.node;
      if (callee.type === 'Identifier' && STORAGE_HELPERS.includes(callee.name)) {
        const keyArg = STORAGE_HELPER_KEY_ARG[callee.name];
        if (keyArg !== undefined) checkKey(callee.name, args[keyArg]);
        const area = args.find((arg: any, index: number) => index > 0 && index !== keyArg && isLiteral(arg) && typeof arg.value === 'string');
        if (area && !STORAGE_AREAS.includes(String(area.value))) errors.add(`${callee.name}(): the storage area must be one of ${STORAGE_AREAS.map((a) => `'${a}'`).join(', ')}.`);
      }
      this.traverse(path);
    },
  });
  return [...errors];
}

/** A body may never contain the value of a credential environment variable: it is account data the environment provides. */
function secretLiteralErrors(ast: any, ctx: ValidationContext): string[] {
  const secrets = (ctx.secrets || []).filter((secret) => secret.value);
  if (secrets.length === 0) return [];
  const errors = new Set<string>();
  const check = (text: string) => {
    const hit = secrets.find((secret) => text.includes(secret.value));
    if (hit) {
      errors.add(`${SECRET_LEAK_ERROR} ${hit.name}; it must never appear in a test — `
        + 'assert the contract member that shows it (toBeVisible) or use env().');
    }
  };
  recast.visit(ast, {
    visitLiteral(path: any) {
      if (typeof path.node.value === 'string') check(path.node.value);
      return false;
    },
    visitTemplateLiteral(path: any) {
      path.node.quasis.forEach((quasi: any) => check(String(quasi.value?.cooked ?? '')));
      this.traverse(path);
    },
  });
  return [...errors];
}

function checkProvenance(gen: GeneratedTest, ast: any, statements: AssertionStatement[], ctx: ValidationContext, collector: Collector): string[] {
  if (ctx.mode === 'K6') return [];
  const byNorm = new Map(statements.map((statement) => [statement.norm, statement]));
  const errors: string[] = [];
  // Every listing is checked against its own step: a statement listed under two steps must be faithful to both
  for (const entry of gen.stepAssertions || []) {
    const expected = ctx.tc.steps.find((s) => s.index === entry.stepIndex)?.expected.join('\n');
    if (expected === undefined) continue;
    const allowed = withNormalizedAddresses(ctx.mode === 'API' ? `${expected}\n${ctx.tc.api?.expectedStatusCode ?? ''}` : expected, ctx.origins);
    const facts: ProvenanceFacts = {
      allowed, stepIndex: entry.stepIndex, collector, verifiedTexts: ctx.verifiedTexts?.[entry.stepIndex],
      verifiedUrl: ctx.mode === 'UI' ? verifiedUrlFor(ctx, entry.stepIndex) : undefined,
    };
    for (const assertion of entry.assertions || []) {
      const statement = byNorm.get(normalizeStatement(assertion));
      if (!statement) continue;
      errors.push(...assertionProvenanceErrors(statement, facts));
      errors.push(...polarityErrors(statement, expected, entry.stepIndex));
    }
  }
  if (ctx.mode === 'UI') errors.push(...nonAssertionLiteralErrors(ast, statements, ctx.tc));
  return errors;
}

/** Divergences without repeats (the same acceptance can be found by the quoted-text check and the value check). */
function uniqueDivergences(divergences: TextDivergence[]): TextDivergence[] {
  return divergences.filter((item, index) => divergences.findIndex((other) => sameDivergence(item, other)) === index);
}

/**
 * The model's own account of its divergences must match the validator's: a divergence it reports that the validator
 * did not accept is an invented one, and one the validator accepted that it did not report is a difference it did
 * not notice. Either is fed back as an error (and so retried), never a reason to block.
 */
function divergenceConsistencyErrors(gen: GeneratedTest, found: TextDivergence[]): string[] {
  const reported = (gen.divergences || []).filter((item) => item && typeof item.expected === 'string' && typeof item.actual === 'string');
  const errors: string[] = [];
  reported.filter((item) => !found.some((other) => sameDivergence(item, other)))
    .forEach((item) => errors.push(`divergences: step ${item.stepIndex} "${snippet(item.expected)}" → "${snippet(item.actual)}" is not a difference the validator found; report only a quoted text the body asserts in a different case, spacing or punctuation.`));
  found.filter((item) => !reported.some((other) => sameDivergence(item, other)))
    .forEach((item) => errors.push(`divergences: step ${item.stepIndex} asserts "${snippet(item.actual)}" where the test case quotes "${snippet(item.expected)}"; list it in "divergences" so the difference is raised.`));
  return errors;
}

/**
 * A clause the model declares unasserted must be a proper part of one expected-result line of a step the body does
 * assert: the whole line unasserted is NEEDS_CONTEXT, and a clause of no line is nothing.
 */
function unassertedErrors(gen: GeneratedTest, ctx: ValidationContext): { errors: string[]; unasserted: UnassertedClause[] } {
  const errors: string[] = [];
  const unasserted: UnassertedClause[] = [];
  const mappedSteps = new Set((gen.stepAssertions || []).filter((entry) => (entry.assertions || []).length > 0).map((entry) => entry.stepIndex));
  for (const item of gen.unasserted || []) {
    const clause = String(item?.clause || '').trim();
    const step = ctx.tc.steps.find((candidate) => candidate.index === Number(item?.stepIndex));
    const line = step?.expected.find((expected) => expected.includes(clause));
    if (!step || !clause || !line) errors.push(`unasserted: "${snippet(clause)}" is not part of an expected-result line of step ${item?.stepIndex} in ${ctx.tc.tcKey}.`);
    else if (line.trim() === clause) errors.push(`unasserted: step ${step.index} "${snippet(clause)}" is the whole line; an expected result that cannot be asserted at all is NEEDS_CONTEXT, not a partial line.`);
    else if (!mappedSteps.has(step.index)) errors.push(`unasserted: step ${step.index} has no mapped assertion; the rest of the line must be asserted for a clause to be left out.`);
    else unasserted.push({ stepIndex: step.index, clause, reason: String(item?.reason || '').trim() || 'not stated' });
  }
  return { errors, unasserted };
}

/**
 * Errors are logged, traced and fed back to the LLM, so a credential value a body leaked must not travel with them.
 * @param {string[]} errors
 * @param {ValidationContext} ctx
 * @returns {string[]}
 */
function redactSecrets(errors: string[], ctx: ValidationContext): string[] {
  const secrets = (ctx.secrets || []).filter((secret) => secret.value);
  if (secrets.length === 0) return errors;
  return errors.map((error) => secrets.reduce((text, secret) => text.split(secret.value).join(`<value of ${secret.name}>`), error));
}

/**
 * Validates one generated test entry.
 * @param {GeneratedTest} gen
 * @param {ValidationContext} ctx
 * @returns {string[]} Errors; empty when the entry is acceptable
 */
export function validateGeneratedTest(gen: GeneratedTest, ctx: ValidationContext): string[] {
  return validateGeneratedTestDetailed(gen, ctx).errors;
}

/**
 * Validates one generated test entry and reports what it accepted with a note: quoted texts asserted in the
 * application's spelling, and clauses declared unasserted. Both are empty unless the entry is acceptable.
 * @param {GeneratedTest} gen
 * @param {ValidationContext} ctx
 * @returns {ValidationReport}
 */
export function validateGeneratedTestDetailed(gen: GeneratedTest, ctx: ValidationContext): ValidationReport {
  const report = validateEntry(gen, ctx);
  const errors = redactSecrets(report.errors, ctx);
  return errors.length > 0 ? { errors, divergences: [], unasserted: [] } : { ...report, errors };
}

/** The steps each normalised assertion is listed under. */
function stepsByAssertion(gen: GeneratedTest): Map<string, number[]> {
  const stepOf = new Map<string, number[]>();
  for (const entry of gen.stepAssertions || []) {
    for (const assertion of entry.assertions || []) {
      const norm = normalizeStatement(assertion);
      stepOf.set(norm, [...(stepOf.get(norm) || []), entry.stepIndex]);
    }
  }
  return stepOf;
}

function bodyErrors(gen: GeneratedTest, ast: any, ctx: ValidationContext, collector: Collector): string[] {
  const facts = collectBodyFacts(ast, ctx);
  const capabilities = { tc: ctx.tc, contract: ctx.contract, capabilities: contextCapabilities(ctx) };
  return [
    ...harnessErrors(ctx),
    ...facts.errors,
    ...(ctx.mode === 'UI' ? capabilityErrors(ast, capabilities) : []),
    ...flowCallErrors(ast, ctx),
    ...inlineFlowErrors(ast, ctx),
    ...preconditionErrors(ast, facts.statements, ctx),
    ...navigationErrors(gen.body || '', ctx),
    ...controlFlowErrors(ast, ctx),
    ...storageKeyErrors(ast, ctx),
    ...secretLiteralErrors(ast, ctx),
    ...(ctx.mode === 'UI' ? orderingErrors(ast, facts.statements, stepsByAssertion(gen), ctx.contract) : []),
    ...focusOrderErrors(gen.stepAssertions || [], ctx.verifiedFocusOrder),
    ...checkStepMapping(gen, facts.statements, ctx, collector),
    ...checkProvenance(gen, ast, facts.statements, ctx, collector),
  ];
}

function validateEntry(gen: GeneratedTest, ctx: ValidationContext): ValidationReport {
  const empty = { divergences: [], unasserted: [] };
  if (gen.status === 'NEEDS_CONTEXT') return { errors: validateNeedsContext(gen, ctx), ...empty };
  if (gen.status !== 'GENERATED') return { errors: ['status must be GENERATED or NEEDS_CONTEXT.'], ...empty };
  if (!gen.body || !gen.body.trim()) return { errors: ['GENERATED requires a non-empty body.'], ...empty };

  let ast: any;
  try {
    ast = parseTypeScript(`async function __ariaBody() {\n${gen.body}\n}`);
  } catch (err: any) {
    return { errors: [`The body is not valid TypeScript: ${err.message}`], ...empty };
  }
  const collector: Collector = { divergences: [] };
  const errors = bodyErrors(gen, ast, ctx, collector);
  const divergences = uniqueDivergences(collector.divergences);
  const unasserted = unassertedErrors(gen, ctx);
  errors.push(...divergenceConsistencyErrors(gen, divergences), ...unasserted.errors);
  return { errors: [...new Set(errors)], divergences, unasserted: unasserted.unasserted };
}
