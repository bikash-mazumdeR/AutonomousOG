'use strict';

/**
 * @fileoverview Capability gating and ordering rules for generated UI bodies. A helper beyond the DOM — request
 * recording, storage, the clock, the viewport, the keyboard, a second tab, a computed style — may be used only when
 * the test case carries the capability that licenses it; the rules here also check that such helpers are used in an
 * order in which they can prove anything (a zero request count after the application has answered, a clock
 * installed before the first navigation, a time travel followed by a reload).
 */

import * as recast from 'recast';
import { getAssertion, isLiteral, propName } from '../../../core/automation-reviewer/IntegrityRules';
import { Capability } from '../../../core/capabilities/capabilities';
import { READINESS_RULE } from '../../../core/readiness/readinessConstants';
import { AutomationTestCase, capabilitiesFor } from '../contracts/automationTestCase';
import { ContractMember, MEMBER_KIND, PageContract } from '../rendering/pomRenderer';
import {
  ABSENT_MATCHERS, ABSENT_MEMBER, CAPABILITY_HELPERS, CapabilityHelper, DUPLICATE_NAVIGATION, PAGE_FIXTURE, RELOAD_METHOD, UI_PAGE_API,
} from '../constants';

const NETWORK_OBSERVE_HELPER = 'recordRequests';
const CLOCK_INSTALL = 'installClock';
const CLOCK_TRAVEL = 'travelDays';
const PAGE_NAVIGATION_OPS: ReadonlySet<string> = new Set([RELOAD_METHOD, 'goBack', 'goForward']);
const ZERO_COUNT = /count\(\)\)\.toBe\(0\)/;

/** What the capability checks look at: the body's AST, the contract and the test case's capabilities. */
export interface CapabilityScope {
  tc: AutomationTestCase;
  contract?: PageContract;
  capabilities: Capability[];
}

/** Statements of the body that hold an assertion, in source order (as the validator collects them). */
export interface OrderedStatement {
  norm: string;
  code: string;
  node: any;
}

/**
 * The capabilities a validation context carries, from the test case when the context does not name them.
 * @param {{ tc: AutomationTestCase; capabilities?: Capability[] }} ctx
 * @returns {Capability[]}
 */
export function contextCapabilities(ctx: { tc: AutomationTestCase; capabilities?: Capability[] }): Capability[] {
  return ctx.capabilities && ctx.capabilities.length > 0 ? ctx.capabilities : capabilitiesFor(ctx.tc);
}

function notGranted(use: string, helper: CapabilityHelper, scope: CapabilityScope): string {
  return `${READINESS_RULE.CAPABILITY_NOT_GRANTED}: ${use} needs the capability ${helper.capability}, which ${scope.tc.tcKey} does not carry `
    + `(it carries ${scope.capabilities.join(', ')}). Assert only what the steps state with page-object locators; if the step genuinely `
    + 'needs this, report NEEDS_CONTEXT { "kind": "EXPECTED_RESULT" } naming the step line as "subject".';
}

function memberUseErrors(node: any, scope: CapabilityScope, members: Map<string, ContractMember>): string[] {
  const prop = propName(node);
  if (node.object.type !== 'Identifier' || !prop) return [];
  const object = node.object.name;
  if (object === PAGE_FIXTURE) {
    const helper = CAPABILITY_HELPERS[prop];
    if (helper?.kind === 'member' && !scope.capabilities.includes(helper.capability)) return [notGranted(`${PAGE_FIXTURE}.${prop}()`, helper, scope)];
    const member = members.get(prop);
    const endpoint = CAPABILITY_HELPERS[NETWORK_OBSERVE_HELPER];
    if (member?.kind === MEMBER_KIND.ENDPOINT && !scope.capabilities.includes(endpoint.capability)) return [notGranted(`${PAGE_FIXTURE}.${prop}`, endpoint, scope)];
    return [];
  }
  if (object === 'browser') {
    const helper = CAPABILITY_HELPERS[prop];
    if (!helper || helper.kind !== 'browser') return [`browser.${prop} is not allowed; a second session is opened with browser.newContext() or ${PAGE_FIXTURE}.openNewTab().`];
    return scope.capabilities.includes(helper.capability) ? [] : [notGranted(`browser.${prop}()`, helper, scope)];
  }
  return [];
}

function functionUseErrors(node: any, scope: CapabilityScope): string[] {
  if (node.callee.type !== 'Identifier') return [];
  const helper = CAPABILITY_HELPERS[node.callee.name];
  if (!helper || helper.kind !== 'function') return [];
  return scope.capabilities.includes(helper.capability) ? [] : [notGranted(`${node.callee.name}()`, helper, scope)];
}

function matcherUseErrors(node: any, scope: CapabilityScope): string[] {
  const assertion = getAssertion(node);
  const helper = assertion ? CAPABILITY_HELPERS[assertion.matcher] : undefined;
  if (!assertion || !helper || helper.kind !== 'matcher') return [];
  return scope.capabilities.includes(helper.capability) ? [] : [notGranted(`${assertion.matcher}()`, helper, scope)];
}

/**
 * Every use of a capability helper the test case's capabilities do not license, and every misuse of `absent(text)`.
 * @param {any} ast - The body wrapped in a function
 * @param {CapabilityScope} scope
 * @returns {string[]}
 */
export function capabilityErrors(ast: any, scope: CapabilityScope): string[] {
  const members = new Map((scope.contract?.members || []).map((member) => [member.name, member]));
  const errors = new Set<string>();
  recast.visit(ast, {
    visitMemberExpression(path: any) {
      memberUseErrors(path.node, scope, members).forEach((error) => errors.add(error));
      this.traverse(path);
    },
    visitCallExpression(path: any) {
      [...functionUseErrors(path.node, scope), ...matcherUseErrors(path.node, scope), ...absentUseErrors(path.node, scope.tc)]
        .forEach((error) => errors.add(error));
      this.traverse(path);
    },
  });
  return [...errors];
}

/** Whether a node is `featurePage.absent(<text>)`. */
function isAbsentCall(node: any): boolean {
  return node?.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.object.type === 'Identifier'
    && node.callee.object.name === PAGE_FIXTURE && propName(node.callee) === ABSENT_MEMBER;
}

/**
 * `absent(text)` may only be the subject of `toHaveCount(0)` or `toBeHidden()`, with a text the test case quotes: as
 * the subject of any positive assertion it would prove nothing about which element shows the text.
 */
function absentUseErrors(node: any, tc: AutomationTestCase): string[] {
  const assertion = getAssertion(node);
  const subject = assertion?.expectCall?.arguments?.[0];
  if (!assertion || !subject || !isAbsentCall(subject)) return [];
  const errors: string[] = [];
  const text = subject.arguments[0];
  const written = [tc.title, tc.precondition, ...tc.steps.flatMap((step) => [step.action, ...step.expected])].join('\n');
  if (!isLiteral(text) || !written.includes(String(text.value))) errors.push(`${PAGE_FIXTURE}.${ABSENT_MEMBER}() must be given a text the test case quotes.`);
  const negativeOnly = (assertion.matcher === 'toHaveCount' && !assertion.negated) || (assertion.matcher === 'toBeHidden' && !assertion.negated);
  if (!negativeOnly) errors.push(`${PAGE_FIXTURE}.${ABSENT_MEMBER}() is for absence only: assert it with ${[...ABSENT_MATCHERS].map((m) => `${m}()`).join(' or ')}, never ${assertion.negated ? 'not.' : ''}${assertion.matcher}().`);
  return errors;
}

/** The call a top-level statement makes, or null. */
function statementCall(statement: any): any | null {
  const expression = statement?.type === 'ExpressionStatement' ? statement.expression : null;
  const call = expression?.type === 'AwaitExpression' ? expression.argument : expression;
  return call?.type === 'CallExpression' ? call : null;
}

/** `featurePage.<method>` or `page.<op>` of a top-level statement. */
function fixtureCall(statement: any): { object: string; prop: string; call: any } | null {
  const call = statementCall(statement);
  if (!call || call.callee.type !== 'MemberExpression' || call.callee.object.type !== 'Identifier') return null;
  const prop = propName(call.callee);
  return prop ? { object: call.callee.object.name, prop, call } : null;
}

/** Whether a top-level statement navigates: a contract method member (open/visit/signIn), a reload or a history move. */
function isNavigation(statement: any, methods: ReadonlySet<string>): boolean {
  const use = fixtureCall(statement);
  if (!use) return false;
  if (use.object === PAGE_FIXTURE) return methods.has(use.prop) || use.prop === RELOAD_METHOD;
  return use.object === 'page' && PAGE_NAVIGATION_OPS.has(use.prop) && UI_PAGE_API.has(use.prop);
}

function clockErrors(topLevel: any[], methods: ReadonlySet<string>): string[] {
  const errors: string[] = [];
  const install = topLevel.findIndex((statement) => fixtureCall(statement)?.object === PAGE_FIXTURE && fixtureCall(statement)?.prop === CLOCK_INSTALL);
  const firstNavigation = topLevel.findIndex((statement) => isNavigation(statement, methods));
  if (install !== -1 && firstNavigation !== -1 && firstNavigation < install) {
    errors.push(`${PAGE_FIXTURE}.${CLOCK_INSTALL}() must be the first statement, before any navigation: a clock installed after the page loaded does not govern the scripts already running.`);
  }
  topLevel.forEach((statement, index) => {
    const use = fixtureCall(statement);
    if (use?.object !== PAGE_FIXTURE || use.prop !== CLOCK_TRAVEL) return;
    if (install === -1 || install > index) errors.push(`${PAGE_FIXTURE}.${CLOCK_TRAVEL}() needs ${PAGE_FIXTURE}.${CLOCK_INSTALL}() earlier in the body.`);
    if (!isNavigation(topLevel[index + 1], methods)) errors.push(`${PAGE_FIXTURE}.${CLOCK_TRAVEL}() must be followed immediately by a reload or a navigation: what the application shows for the new time is observable only once it has run again.`);
  });
  return errors;
}

function duplicateNavigationErrors(topLevel: any[], methods: ReadonlySet<string>): string[] {
  const errors: string[] = [];
  const key = (statement: any) => recast.print(statement).code.replace(/\s+/g, '').replace(/;+$/, '').replace(/^await/, '');
  topLevel.forEach((statement, index) => {
    if (index === 0 || !isNavigation(statement, methods) || key(statement) !== key(topLevel[index - 1])) return;
    errors.push(`${DUPLICATE_NAVIGATION}: ${recast.print(statement).code.trim()} is performed twice in a row; the second call re-opens the page the test is already on. Perform the opening navigation once.`);
  });
  return errors;
}

/** Identifiers assigned from `recordRequests(...)`: the request logs a body reads. */
function requestLogVariables(ast: any): Set<string> {
  const names = new Set<string>();
  recast.visit(ast, {
    visitVariableDeclarator(path: any) {
      const { id, init } = path.node;
      const callee = init?.type === 'CallExpression' ? init.callee : null;
      const name = callee?.type === 'MemberExpression' ? propName(callee) : callee?.type === 'Identifier' ? callee.name : null;
      if (name === NETWORK_OBSERVE_HELPER && id.type === 'Identifier') names.add(id.name);
      this.traverse(path);
    },
  });
  return names;
}

/**
 * `expect(log.count()).toBe(0)` is true the moment the action was performed, before the application has had time to
 * send anything, so it proves "no request" only after an assertion of the same step on what the application showed.
 */
function zeroCountErrors(ast: any, statements: OrderedStatement[], stepOf: Map<string, number[]>): string[] {
  const logs = requestLogVariables(ast);
  if (logs.size === 0) return [];
  const isNetwork = (statement: OrderedStatement) => [...logs].some((name) => new RegExp(`\\b${name}\\.`).test(statement.code));
  const errors: string[] = [];
  statements.forEach((statement, index) => {
    if (!isNetwork(statement) || !ZERO_COUNT.test(statement.norm)) return;
    for (const step of stepOf.get(statement.norm) || []) {
      const proven = statements.slice(0, index).some((earlier) => !isNetwork(earlier) && (stepOf.get(earlier.norm) || []).includes(step));
      if (!proven) errors.push(`Step ${step}: ${statement.code.trim()} runs before the application has answered; place it after an assertion of step ${step} on what the page shows (the error text, the unchanged form), so a request sent late is still counted.`);
    }
  });
  return errors;
}

/**
 * Ordering rules for capability helpers and navigation.
 * @param {any} ast - The body wrapped in a function
 * @param {OrderedStatement[]} statements - Assertion statements in source order
 * @param {Map<string, number[]>} stepOf - Normalised assertion → the steps it is mapped to
 * @param {PageContract | undefined} contract
 * @returns {string[]}
 */
export function orderingErrors(ast: any, statements: OrderedStatement[], stepOf: Map<string, number[]>, contract?: PageContract): string[] {
  const topLevel: any[] = ast.program.body[0].body.body;
  const methods = new Set((contract?.members || []).filter((member) => member.kind === MEMBER_KIND.METHOD).map((member) => member.name));
  return [...clockErrors(topLevel, methods), ...duplicateNavigationErrors(topLevel, methods), ...zeroCountErrors(ast, statements, stepOf)];
}

const FOCUSED_MEMBER = /expect\(\s*\w+\.(\w+)\s*\)\s*\.toBeFocused\(/g;

/**
 * The members a step asserts focused must appear in the order discovery saw focus visit them during that step's Tab
 * presses: a Tab order asserted in another order would fail against the verified application.
 * @param {Array<{ stepIndex: number; assertions: string[] }>} stepAssertions
 * @param {Record<number, string[]> | undefined} verifiedFocusOrder
 * @returns {string[]}
 */
export function focusOrderErrors(stepAssertions: Array<{ stepIndex: number; assertions: string[] }>, verifiedFocusOrder?: Record<number, string[]>): string[] {
  if (!verifiedFocusOrder) return [];
  const errors: string[] = [];
  for (const entry of stepAssertions) {
    const verified = verifiedFocusOrder[entry.stepIndex];
    if (!verified || verified.length === 0) continue;
    const asserted = [...entry.assertions.join('\n').matchAll(FOCUSED_MEMBER)].map((match) => match[1]).filter((member) => verified.includes(member));
    let cursor = 0;
    const inOrder = asserted.every((member) => {
      const at = verified.indexOf(member, cursor);
      if (at === -1) return false;
      cursor = at + 1;
      return true;
    });
    if (!inOrder) errors.push(`Step ${entry.stepIndex}: the focus order asserted (${asserted.join(' → ')}) is not the order discovery verified (${verified.join(' → ')}).`);
  }
  return errors;
}
