'use strict';

/**
 * @fileoverview Finds and replaces one locator of a page object. A generated page object holds each locator in a
 * getter that returns one expression (`get saveButton(): Locator { return this.page.getByRole(…); }`); a heal changes
 * exactly that expression. Everything else of the file — other members, methods, imports — is out of reach, so two
 * edits of one file never overlap and each can be put back on its own.
 */

import * as recast from 'recast';
import { parseTypeScript } from '../automation-reviewer/ReviewRules';
import { lineStartsOf, offsetOf } from './testBlock';
import { ParsedLocator } from './types';

/** What a page-object locator expression starts with; the rest is the locator as a failure message prints it. */
export const PAGE_PREFIX = 'this.page.';

const LOCATOR_METHOD = Object.freeze({ ROLE: 'getByRole', TEXT: 'getByText' } as const);
const OPTION = Object.freeze({ NAME: 'name', EXACT: 'exact' } as const);
const GETTER_KIND = 'get';
const RETURN_STATEMENT = 'ReturnStatement';
const STRING_NODES: ReadonlySet<string> = new Set(['StringLiteral', 'Literal']);
const BOOLEAN_NODES: ReadonlySet<string> = new Set(['BooleanLiteral', 'Literal']);

/** A getter that returns one expression: its name, the expression, and where the expression sits in the source. */
export interface LocatorMember {
  member: string;
  start: number;
  end: number;
  text: string;
}

const stringOf = (node: any): string | null => (node && STRING_NODES.has(node.type) && typeof node.value === 'string' ? node.value : null);

/** The `name` and `exact` options of a locator call; null when it carries anything the healer cannot check. */
function optionsOf(node: any, allowed: ReadonlyArray<string>): { name?: string; exact: boolean } | null {
  if (!node) return { exact: false };
  if (node.type !== 'ObjectExpression') return null;
  const options: { name?: string; exact: boolean } = { exact: false };
  for (const property of node.properties) {
    const key = property.key?.name ?? property.key?.value;
    if (!allowed.includes(key)) return null;
    if (key === OPTION.NAME && stringOf(property.value) !== null) options.name = stringOf(property.value) as string;
    else if (key === OPTION.EXACT && BOOLEAN_NODES.has(property.value?.type) && typeof property.value.value === 'boolean') options.exact = property.value.value;
    else return null;
  }
  return options;
}

/**
 * A locator as the healer can check it against a page snapshot. Null for every other form — a CSS or XPath locator, a
 * chain, a name given as a pattern — because nothing can be said about those from a snapshot.
 * @param {string} text - e.g. `getByRole('button', { name: 'Save', exact: true })`
 * @returns {ParsedLocator | null}
 */
export function parseLocator(text: string): ParsedLocator | null {
  let call: any;
  try {
    call = parseTypeScript(`(${text});`).program.body[0]?.expression;
  } catch {
    return null;
  }
  if (call?.type !== 'CallExpression') return null;
  if (call.callee?.type === 'Identifier') return oneCall(call.callee.name, call.arguments);
  // A locator inside a container: `getByRole('dialog', { name: 'Assign lead', exact: true }).getByText(…)`
  const outer = call.callee?.type === 'MemberExpression' ? call.callee.object : null;
  if (outer?.type !== 'CallExpression' || outer.callee?.type !== 'Identifier' || call.callee.property?.type !== 'Identifier') return null;
  const container = oneCall(outer.callee.name, outer.arguments);
  const inner = oneCall(call.callee.property.name, call.arguments);
  if (!inner || container?.kind !== 'role' || container.name === undefined || !container.exact) return null;
  return { ...inner, within: { role: container.role, name: container.name } };
}

/** One locator call: its method and arguments. */
function oneCall(method: string, args: any[]): ParsedLocator | null {
  const subject = args.length <= 2 ? stringOf(args[0]) : null;
  if (subject === null) return null;
  if (method === LOCATOR_METHOD.ROLE) {
    const options = optionsOf(args[1], [OPTION.NAME, OPTION.EXACT]);
    return options ? { kind: 'role', role: subject, ...options } : null;
  }
  if (method === LOCATOR_METHOD.TEXT) {
    const options = optionsOf(args[1], [OPTION.EXACT]);
    return options ? { kind: 'text', text: subject, exact: options.exact } : null;
  }
  return null;
}

/**
 * A locator as source text.
 * @param {ParsedLocator} locator
 * @param {'"' | "'"} quote - Double as generated page objects are written, single as Playwright prints a locator
 * @returns {string}
 */
export function renderLocator(locator: ParsedLocator, quote: '"' | "'"): string {
  const quoted = (value: string) => (quote === '"' ? JSON.stringify(value) : `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`);
  const container = locator.within ? `${LOCATOR_METHOD.ROLE}(${quoted(locator.within.role)}, { name: ${quoted(locator.within.name)}, exact: true }).` : '';
  if (locator.kind === 'text') return `${container}${LOCATOR_METHOD.TEXT}(${quoted(locator.text)}, { exact: ${locator.exact} })`;
  if (locator.name === undefined) return `${container}${LOCATOR_METHOD.ROLE}(${quoted(locator.role)})`;
  return `${container}${LOCATOR_METHOD.ROLE}(${quoted(locator.role)}, { name: ${quoted(locator.name)}, exact: ${locator.exact} })`;
}

/**
 * Every getter of a page object that returns one expression.
 * @param {string} source - Page-object file content
 * @returns {LocatorMember[]} Empty when the source does not parse
 */
export function allMembers(source: string): LocatorMember[] {
  try {
    return locatorMembers(source);
  } catch {
    return [];
  }
}

/** Every getter of the source that returns one expression. */
function locatorMembers(source: string): LocatorMember[] {
  const lineStarts = lineStartsOf(source);
  const members: LocatorMember[] = [];
  recast.visit(parseTypeScript(source), {
    visitNode(path: any) {
      const { node } = path;
      const statements = node.kind === GETTER_KIND ? (node.value ?? node).body?.body : null;
      const returned = statements?.length === 1 && statements[0].type === RETURN_STATEMENT ? statements[0].argument : null;
      const member = node.key?.name;
      if (returned?.loc && typeof member === 'string') {
        const [start, end] = [offsetOf(lineStarts, returned.loc.start), offsetOf(lineStarts, returned.loc.end)];
        members.push({
          member, start, end, text: source.slice(start, end),
        });
      }
      this.traverse(path);
    },
  });
  return members;
}

/** A locator with quoting and layout removed: a cheap first comparison, confirmed by `sameCode`. */
const loose = (text: string) => text.replace(/\\/g, '').replace(/["'`]/g, "'").replace(/\s+/g, '');

/** Whether two expressions are the same code, whatever their quotes and layout. */
function sameCode(a: string, b: string): boolean {
  try {
    const printed = (text: string) => recast.prettyPrint(parseTypeScript(`(${text});`), { quote: 'single' }).code;
    return printed(a) === printed(b);
  } catch {
    return false;
  }
}

/**
 * The getters of a page object that return exactly the given locator on the page (`this.page.<locator>`).
 * @param {string} source - Page-object file content
 * @param {string} locator - The locator as a failure message prints it
 * @returns {LocatorMember[]} Empty when the source does not parse or no getter returns that locator
 */
export function membersForLocator(source: string, locator: string): LocatorMember[] {
  let members: LocatorMember[];
  try {
    members = locatorMembers(source);
  } catch {
    return [];
  }
  const wanted = loose(locator);
  return members.filter((member) => member.text.startsWith(PAGE_PREFIX)
    && loose(member.text.slice(PAGE_PREFIX.length)) === wanted
    && sameCode(member.text.slice(PAGE_PREFIX.length), locator));
}

/**
 * The expression a getter returns. Null when the source does not parse or the name is not that of exactly one getter.
 * @param {string} source
 * @param {string} member
 * @returns {LocatorMember | null}
 */
export function locateMember(source: string, member: string): LocatorMember | null {
  try {
    const found = locatorMembers(source).filter((candidate) => candidate.member === member);
    return found.length === 1 ? found[0] : null;
  } catch {
    return null;
  }
}

/**
 * The source with one getter's expression replaced. Null when the getter does not read `from` any more, or when the
 * result no longer parses with that getter returning `to` — an edit is only made where it is certain what is replaced.
 * @param {string} source
 * @param {string} member
 * @param {string} from - The expression the getter must return now
 * @param {string} to - Its replacement
 * @returns {string | null}
 */
export function replaceMemberLocator(source: string, member: string, from: string, to: string): string | null {
  const located = locateMember(source, member);
  if (!located || located.text !== from) return null;
  const replaced = source.slice(0, located.start) + to + source.slice(located.end);
  return locateMember(replaced, member)?.text === to ? replaced : null;
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether code reads a member of a page object: `featurePage.saveButton`, never `featurePage.saveButtonLabel`.
 * @param {string} code
 * @param {string} member
 * @returns {boolean}
 */
export function referencesMember(code: string, member: string): boolean {
  return new RegExp(`\\.${escapeRegex(member)}(?![\\w$])`).test(code);
}

/**
 * Whether a spec asserts that a member's element is absent or hidden. Such a test passes while the locator finds
 * nothing, so pointing the locator at an element would turn its claim round: that member is never healed.
 * @param {string} specSource
 * @param {string} member
 * @returns {boolean}
 */
export function assertsAbsence(specSource: string, member: string): boolean {
  return new RegExp(`\\.${escapeRegex(member)}(?![\\w$])[^;]*?\\.(?:not\\.|toBeHidden\\(|toHaveCount\\(\\s*0\\s*\\))`).test(specSource);
}
