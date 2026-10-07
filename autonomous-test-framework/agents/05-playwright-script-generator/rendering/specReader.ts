'use strict';

/**
 * @fileoverview Reads the test bodies back out of a rendered UI spec, so a run that regenerates only some test cases
 * can carry the others over. A test's body is what it runs before its own page assertions end: the beforeEach
 * statements of the describe blocks around it (the renderer moved a shared leading run there) followed by the
 * statements of its own block. Hooks that only manage the shared page (beforeAll, afterAll) are the renderer's and
 * are not part of any body.
 */

import { parseTypeScript } from '../../../core/automation-reviewer/ReviewRules';
import { indent } from './specRenderer';

const TC_KEY_ANNOTATION = 'TC Key';
const TITLE_KEY = /^\[([^\]]+)\]/;
const DESCRIBE = 'describe';
const BEFORE_EACH = 'beforeEach';
/** Members of `describe` that configure the block instead of opening one. */
const DESCRIBE_SETTINGS: ReadonlySet<string> = new Set(['configure']);
/** Members of a test object that still declare a test: test.only(...), test.skip(...), test.fixme(...), test.fail(...). */
const TEST_MODIFIERS: ReadonlySet<string> = new Set(['only', 'skip', 'fixme', 'fail', 'slow']);
const FUNCTION_TYPES: ReadonlySet<string> = new Set(['ArrowFunctionExpression', 'FunctionExpression']);

type CallKind = 'describe' | 'beforeEach' | 'test' | 'other';

/** The dotted name of a callee, e.g. ["sessionTest", "describe", "configure"]; empty when it is not a plain chain. */
function calleeChain(callee: any): string[] {
  if (callee?.type === 'Identifier') return [callee.name];
  if (callee?.type !== 'MemberExpression' || callee.computed || callee.property?.type !== 'Identifier') return [];
  const head = calleeChain(callee.object);
  return head.length > 0 ? [...head, callee.property.name] : [];
}

function callKind(chain: string[]): CallKind {
  const [, ...members] = chain;
  if (chain.length === 0) return 'other';
  if (members.length === 0) return 'test';
  if (members[0] === DESCRIBE) return members.slice(1).some((member) => DESCRIBE_SETTINGS.has(member)) ? 'other' : 'describe';
  if (members.length === 1 && members[0] === BEFORE_EACH) return 'beforeEach';
  return members.every((member) => TEST_MODIFIERS.has(member)) ? 'test' : 'other';
}

/** The callback a describe, hook or test call ends with. */
function callbackOf(call: any): any | undefined {
  const last = call.arguments[call.arguments.length - 1];
  return FUNCTION_TYPES.has(last?.type) && last.body?.type === 'BlockStatement' ? last : undefined;
}

function stringValue(node: any): string | undefined {
  if (node?.type === 'StringLiteral' || (node?.type === 'Literal' && typeof node.value === 'string')) return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return undefined;
}

function propertyNamed(objectNode: any, name: string): any | undefined {
  if (objectNode?.type !== 'ObjectExpression') return undefined;
  const property = objectNode.properties.find((p: any) => (p.key?.name ?? p.key?.value) === name);
  return property?.value;
}

/** The test case a test call implements: its "TC Key" annotation, or the [KEY] its title starts with. */
function tcKeyOf(call: any): string | undefined {
  const details = call.arguments.find((arg: any) => arg.type === 'ObjectExpression');
  const annotations = propertyNamed(details, 'annotation');
  const entries = annotations?.type === 'ArrayExpression' ? annotations.elements : [annotations];
  const annotated = entries.find((entry: any) => stringValue(propertyNamed(entry, 'type')) === TC_KEY_ANNOTATION);
  const key = stringValue(propertyNamed(annotated, 'description'));
  if (key) return key;
  return stringValue(call.arguments[0])?.match(TITLE_KEY)?.[1];
}

/** Reads the source between the braces of a block, at no indentation. */
class BlockReader {
  private readonly _lineStarts: number[];

  constructor(private readonly _source: string) {
    this._lineStarts = [0];
    for (let i = 0; i < _source.length; i += 1) if (_source[i] === '\n') this._lineStarts.push(i + 1);
  }

  private _offset(position: { line: number; column: number }): number {
    return this._lineStarts[position.line - 1] + position.column;
  }

  /**
   * @param {any} block - BlockStatement node
   * @returns {string} Empty for a block without statements
   */
  read(block: any): string {
    if (block.body.length === 0 || !block.loc) return '';
    const inner = this._source.slice(this._offset(block.loc.start) + 1, this._offset(block.loc.end) - 1);
    return indent(inner.replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, ''), 0);
  }
}

/** The call a top-level statement of a block makes, e.g. `test(...)` in `test(...);`. */
function callOf(statement: any): any | undefined {
  const expression = statement.type === 'ExpressionStatement' ? statement.expression : undefined;
  return expression?.type === 'CallExpression' ? expression : undefined;
}

function collect(statements: any[], inherited: string[], reader: BlockReader, bodies: Map<string, string>): void {
  const calls = statements.map(callOf).filter(Boolean)
    .map((call) => ({ call, kind: callKind(calleeChain(call.callee)), callback: callbackOf(call) }))
    .filter((entry) => entry.callback);
  const hooks = [
    ...inherited,
    ...calls.filter((entry) => entry.kind === 'beforeEach').map((entry) => reader.read(entry.callback.body)).filter(Boolean),
  ];
  for (const { call, kind, callback } of calls) {
    if (kind === 'describe') collect(callback.body.body, hooks, reader, bodies);
    if (kind !== 'test') continue;
    const tcKey = tcKeyOf(call);
    // The first test wins, as it does for the reviewer: a key declared twice is not silently merged
    if (tcKey && !bodies.has(tcKey)) bodies.set(tcKey, [...hooks, reader.read(callback.body)].filter(Boolean).join('\n'));
  }
}

/**
 * The body of every test in a rendered spec, by test case key. Rendering the bodies again with the same test cases
 * yields the same file: the statements a describe block runs in beforeEach are put back in front of each of its tests.
 * @param {string} source - Spec file content
 * @returns {Map<string, string>} Empty when the source cannot be parsed
 */
export function readSpecBodies(source: string): Map<string, string> {
  const bodies = new Map<string, string>();
  const normalized = String(source).replace(/\r\n/g, '\n');
  try {
    collect(parseTypeScript(normalized).program.body, [], new BlockReader(normalized), bodies);
  } catch {
    return new Map();
  }
  return bodies;
}
