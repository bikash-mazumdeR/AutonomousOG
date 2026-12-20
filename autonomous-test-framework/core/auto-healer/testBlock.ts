'use strict';

/**
 * @fileoverview Finds and replaces the body of one test in a spec file. A heal changes exactly that: the statements
 * between the braces of the test's function. The title, tags and annotations that identify the test, the other tests
 * of the file and its hooks are out of reach, so heals of two tests in one file never overlap and each can be put
 * back on its own.
 */

import * as recast from 'recast';
import { parseTypeScript } from '../automation-reviewer/ReviewRules';

/** The body of one test: the text between the braces of its function, and where it sits in the source. */
export interface TestBody {
  /** Offset of the first character after the opening brace. */
  start: number;
  /** Offset of the closing brace. */
  end: number;
  text: string;
}

const STRING_NODES: ReadonlySet<string> = new Set(['StringLiteral', 'Literal', 'TemplateLiteral']);
const FUNCTION_NODES: ReadonlySet<string> = new Set(['ArrowFunctionExpression', 'FunctionExpression']);

/** The test case key as a whole token: TC-001 never matches TC-0010. */
function keyPattern(tcKey: string): RegExp {
  return new RegExp(`(?<![\\w-])${tcKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`);
}

function titleOf(node: any): string | null {
  const first = node.arguments?.[0];
  if (!first || !STRING_NODES.has(first.type)) return null;
  if (first.type === 'TemplateLiteral') return first.quasis.length === 1 ? first.quasis[0].value.cooked : null;
  return typeof first.value === 'string' ? first.value : null;
}

/** Offset of a line/column position. Positions are used because the parser's own offsets drift from the source. */
export function offsetOf(lineStarts: number[], position: { line: number; column: number }): number {
  return lineStarts[position.line - 1] + position.column;
}

/** Offset of the first character of each line. */
export function lineStartsOf(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) if (source[i] === '\n') starts.push(i + 1);
  return starts;
}

/** Block bodies of the calls titled with the key: `test("[TC-001] …", …, async () => { … })`. */
function bodiesFor(source: string, tcKey: string): any[] {
  const pattern = keyPattern(tcKey);
  const bodies: any[] = [];
  recast.visit(parseTypeScript(source), {
    visitCallExpression(path: any) {
      const { node } = path;
      const fn = node.arguments?.[node.arguments.length - 1];
      const title = titleOf(node);
      if (title && pattern.test(title) && fn && FUNCTION_NODES.has(fn.type) && fn.body?.type === 'BlockStatement') bodies.push(fn.body);
      this.traverse(path);
    },
  });
  return bodies;
}

/**
 * The body of the test whose title carries the key. Null when the source does not parse, the key names no test or
 * more than one, or the body cannot be located exactly — a heal is only made where it is certain what is replaced.
 * @param {string} source - Spec file content
 * @param {string} tcKey
 * @returns {TestBody | null}
 */
export function locateTestBody(source: string, tcKey: string): TestBody | null {
  let bodies: any[];
  try {
    bodies = bodiesFor(source, tcKey);
  } catch {
    return null;
  }
  if (bodies.length !== 1 || !bodies[0].loc) return null;
  const lineStarts = lineStartsOf(source);
  const open = offsetOf(lineStarts, bodies[0].loc.start);
  const close = offsetOf(lineStarts, bodies[0].loc.end) - 1;
  if (source[open] !== '{' || source[close] !== '}') return null;
  return { start: open + 1, end: close, text: source.slice(open + 1, close) };
}

/**
 * The source with the test's body replaced. Null when the test cannot be located or the result no longer parses.
 * @param {string} source
 * @param {string} tcKey
 * @param {string} body - Replacement for the text between the braces
 * @returns {string | null}
 */
export function replaceTestBody(source: string, tcKey: string, body: string): string | null {
  const located = locateTestBody(source, tcKey);
  if (!located) return null;
  const replaced = source.slice(0, located.start) + body + source.slice(located.end);
  // The replaced file must still hold exactly one test for the key, with the body just written
  return locateTestBody(replaced, tcKey)?.text === body ? replaced : null;
}
