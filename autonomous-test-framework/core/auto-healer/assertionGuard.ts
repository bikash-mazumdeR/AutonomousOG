'use strict';

/**
 * @fileoverview Keeps a heal from changing what a test asserts. A heal may change how a test reaches a state — never
 * the claim it makes about that state. In a generated spec the expected outcome often lives in the subject of the
 * assertion (`expect(featurePage.savedToast).toBeVisible()`), so the claim is the whole statement: what is asserted on,
 * the matcher, its arguments, where the statement stands and in which order. Without this, the quickest "heal" of a
 * test that found a real defect is to assert on something else, or to stop the assertion from running.
 */

import * as recast from 'recast';
import { parseTypeScript } from '../automation-reviewer/ReviewRules';

const EXPECT = 'expect';
const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

/** Whether a node is `expect(...)`, `expect.poll(...)` or `expect.soft(...)`: where an assertion chain starts. */
function isExpectCall(node: any): boolean {
  if (node?.type !== 'CallExpression') return false;
  const { callee } = node;
  return (callee.type === 'Identifier' && callee.name === EXPECT)
    || (callee.type === 'MemberExpression' && callee.object?.type === 'Identifier' && callee.object.name === EXPECT);
}

/** One statement as text, with layout removed so that reformatting alone changes nothing. */
const statementText = (node: any): string => recast.print(node).code.replace(/\s+/g, ' ').trim();

/** The statements of a body, or null when it does not parse. */
function topLevelStatements(body: string): any[] | null {
  try {
    const ast = parseTypeScript(`async () => {${body}\n}`);
    return ast.program.body[0].expression.body.body;
  } catch {
    return null;
  }
}

function containsExpect(statement: any): boolean {
  let found = false;
  recast.visit(statement, {
    visitCallExpression(path: any) {
      if (isExpectCall(path.node)) found = true;
      return found ? false : this.traverse(path);
    },
  });
  return found;
}

/** How many times a body leaves early: a `return` or `throw` of its own, not one inside a nested function. */
function earlyExits(statements: any[]): number {
  let exits = 0;
  const count = (node: any) => recast.visit(node, {
    visitReturnStatement() { exits += 1; return false; },
    visitThrowStatement() { exits += 1; return false; },
    visitFunction(path: any) { return FUNCTION_TYPES.has(path.node.type) ? false : this.traverse(path); },
  });
  statements.forEach(count);
  return exits;
}

/**
 * What a test body asserts: each top-level statement that holds an assertion, whole and in order. A statement that
 * wraps an assertion (a `try`, an `if`, a function) is part of the claim, because it decides whether the assertion runs.
 * @param {string} body - The statements of a test body
 * @returns {string[] | null} The assertion statements, or null when the body does not parse
 */
export function assertionStatements(body: string): string[] | null {
  const statements = topLevelStatements(body);
  return statements ? statements.filter(containsExpect).map(statementText) : null;
}

/**
 * Whether a healed body asserts anything other than the original did, or could skip what the original asserted.
 * @param {string} before - Original test body
 * @param {string} after - Healed test body
 * @returns {boolean} True when an assertion statement was added, removed, reordered or altered in any way, or when the
 *   healed body can leave before its assertions
 */
export function changesAssertions(before: string, after: string): boolean {
  const [original, healed] = [topLevelStatements(before), topLevelStatements(after)];
  if (!original || !healed) return true;
  const [claimed, kept] = [original, healed].map((statements) => statements.filter(containsExpect).map(statementText));
  if (claimed.length !== kept.length || claimed.some((claim, idx) => claim !== kept[idx])) return true;
  return earlyExits(healed) > earlyExits(original);
}
