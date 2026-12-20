'use strict';

/**
 * @fileoverview Reads the page as it stood when a test failed, from the accessibility snapshot Playwright attaches to
 * a failed test. It is the healer's only view of the live application: a locator is proposed only when the snapshot
 * shows exactly one element it would find. Application-agnostic: roles, names and texts, nothing else.
 */

import { ERROR_CONTEXT_ATTACHMENT, HEAL_LIMITS } from './constants';
import { LocatorScope, ParsedLocator } from './types';

/** One element of the snapshot. */
export interface SnapshotNode {
  role: string;
  /** Accessible name, when the snapshot prints one. */
  name?: string;
  /** Text printed on the element's own line. */
  text?: string;
  /** Indentation of the line: a deeper line is a descendant of the nearest shallower one above it. */
  depth: number;
}

/** Role the snapshot gives a bare run of text. */
const TEXT_ROLE = 'text';

/**
 * Snapshot roles that say nothing about an element — it has no role of its own — so a role locator cannot rest on
 * them. Such an element is found by its text.
 */
export const UNADDRESSABLE_ROLES: ReadonlySet<string> = new Set(['generic', TEXT_ROLE]);

/** Roles of a container a locator may look inside, when the container has a name. */
export const SCOPE_ROLES: ReadonlySet<string> = new Set([
  'dialog', 'alertdialog', 'region', 'navigation', 'form', 'group', 'list', 'listbox', 'menu', 'table', 'tabpanel',
  'toolbar', 'banner', 'main', 'complementary', 'article',
]);

/** The fenced snapshot of an error-context file. */
const SNAPSHOT_SECTION = /# Page snapshot\s*```(?:yaml)?\r?\n([\s\S]*?)\r?\n```/;
/** `role "name" [attribute]: text` — the name, the attributes and the text are each optional. */
const NODE_LINE = /^([a-zA-Z]+)(?:\s+"((?:[^"\\]|\\.)*)")?(?:\s+\[[^\]]*\])*(?::(?:\s+(.*))?)?$/;
/** A line whose key YAML had to quote because the name holds a colon: `'button "Sort: A-Z"': text`. */
const QUOTED_KEY = /^'((?:[^']|'')*)'(?::(?:\s+(.*))?)?$/;
const ITEM_PREFIX = '- ';

/** A YAML scalar as plain text. */
function unquote(value: string | undefined): string | undefined {
  const text = (value || '').trim();
  if (!text) return undefined;
  if (/^".*"$/.test(text)) {
    try {
      return String(JSON.parse(text));
    } catch {
      return text.slice(1, -1);
    }
  }
  return /^'.*'$/.test(text) ? text.slice(1, -1).replace(/''/g, "'") : text;
}

function parseLine(raw: string): SnapshotNode | null {
  const depth = raw.length - raw.trimStart().length;
  let line = raw.trim();
  if (!line.startsWith(ITEM_PREFIX)) return null;
  line = line.slice(ITEM_PREFIX.length);
  const quoted = line.match(QUOTED_KEY);
  const match = (quoted ? quoted[1].replace(/''/g, "'") : line).match(NODE_LINE);
  if (!match) return null;
  const text = unquote(quoted ? quoted[2] : match[3]);
  if (match[1] === TEXT_ROLE) return { role: TEXT_ROLE, text, depth };
  return {
    role: match[1], name: match[2] === undefined ? undefined : unquote(`"${match[2]}"`), text, depth,
  };
}

/**
 * The elements of a page snapshot, in document order. Takes the error-context file Playwright writes, or a bare
 * snapshot. Lines that are not elements (a link's address, a property) are left out.
 * @param {string} content
 * @returns {SnapshotNode[]} Empty when the content holds no snapshot
 */
export function parseSnapshot(content: string): SnapshotNode[] {
  const text = String(content || '');
  const section = text.match(SNAPSHOT_SECTION)?.[1] ?? text;
  return section.split(/\r?\n/).map(parseLine).filter((node): node is SnapshotNode => node !== null);
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * Whether an element's name or text is what a locator asks for, the way Playwright compares them: all of it and in
 * the same case when exact, otherwise anywhere in it and in any case.
 * @param {string} actual
 * @param {string} wanted
 * @param {boolean} exact
 * @returns {boolean}
 */
export function reads(actual: string, wanted: string, exact: boolean): boolean {
  return exact ? squash(actual) === squash(wanted) : squash(actual).toLowerCase().includes(squash(wanted).toLowerCase());
}

/**
 * Whether two names are the same words, whatever their letter case and spacing: "Newest First" and "Newest first".
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function sameWords(a: string, b: string): boolean {
  return squash(a).toLowerCase() === squash(b).toLowerCase();
}

const isLeaf = (nodes: SnapshotNode[], index: number) => !nodes[index + 1] || nodes[index + 1].depth <= nodes[index].depth;

/**
 * How many elements of the snapshot a locator would find. A snapshot is a summary of the page, so this is a check
 * before a re-run, never a substitute for one.
 * @param {SnapshotNode[]} nodes
 * @param {ParsedLocator} locator
 * @returns {number}
 */
export function countMatches(nodes: SnapshotNode[], locator: ParsedLocator): number {
  const scope = locator.within ? inside(nodes, locator.within) : nodes;
  if (locator.kind === 'role') {
    const { role, name, exact } = locator;
    return scope.filter((node) => node.role === role && (name === undefined || reads(node.name ?? node.text ?? '', name, exact))).length;
  }
  // The element that holds the text itself; an element named by its text stands in when no line prints the text
  const own = scope.filter((node) => node.text !== undefined && reads(node.text, locator.text, locator.exact));
  if (own.length > 0) return own.length;
  return scope.filter((node, index) => node.name !== undefined && isLeaf(scope, index) && reads(node.name, locator.text, locator.exact)).length;
}

/** The elements inside the one container of that role and name; none when the page shows no such container, or several. */
function inside(nodes: SnapshotNode[], within: LocatorScope): SnapshotNode[] {
  const containers = nodes.map((node, index) => ({ node, index })).filter(({ node }) => node.role === within.role && node.name !== undefined && reads(node.name, within.name, true));
  if (containers.length !== 1) return [];
  const { node, index } = containers[0];
  const end = nodes.findIndex((other, position) => position > index && other.depth <= node.depth);
  return nodes.slice(index + 1, end === -1 ? nodes.length : end);
}

/** For each element, the nearest named container around it that a locator may look inside; null when there is none. */
function containersOf(nodes: SnapshotNode[]): Array<SnapshotNode | null> {
  const open: SnapshotNode[] = [];
  return nodes.map((node) => {
    while (open.length > 0 && open[open.length - 1].depth >= node.depth) open.pop();
    const container = [...open].reverse().find((ancestor) => SCOPE_ROLES.has(ancestor.role) && ancestor.name !== undefined) ?? null;
    open.push(node);
    return container;
  });
}

/**
 * The elements of the page as a short list for the model: one line per distinct role and name or text, with the named
 * container it sits in and a count when several elements read alike there — which is what rules them out as a
 * locator. An element with no role of its own is listed as text, because that is how it is found.
 * @param {SnapshotNode[]} nodes
 * @param {number} [maxChars]
 * @returns {string}
 */
export function elementList(nodes: SnapshotNode[], maxChars: number = HEAL_LIMITS.MAX_SNAPSHOT_CHARS): string {
  const counts = new Map<string, number>();
  const containers = containersOf(nodes);
  nodes.forEach((node, index) => {
    const label = node.name ?? node.text;
    if (label === undefined) return;
    const shown = label.length > HEAL_LIMITS.MAX_ELEMENT_LABEL_CHARS ? `${label.slice(0, HEAL_LIMITS.MAX_ELEMENT_LABEL_CHARS)}…` : label;
    const container = containers[index];
    const where = container ? ` — in ${container.role} ${JSON.stringify(container.name)}` : '';
    const line = `${UNADDRESSABLE_ROLES.has(node.role) ? TEXT_ROLE : node.role} ${JSON.stringify(shown)}${where}`;
    counts.set(line, (counts.get(line) || 0) + 1);
  });
  const lines: string[] = [];
  let used = 0;
  for (const [line, count] of counts) {
    const entry = count > 1 ? `${line} ×${count}` : line;
    if (used + entry.length + 1 > maxChars) break;
    lines.push(entry);
    used += entry.length + 1;
  }
  return lines.join('\n');
}

/**
 * Path of the page snapshot among a test attempt's attachments.
 * @param {Array<{ name?: string, path?: string }>} attachments
 * @returns {string | null}
 */
export function snapshotAttachment(attachments: Array<{ name?: string; path?: string }> | undefined): string | null {
  return (attachments || []).find((attachment) => attachment.name === ERROR_CONTEXT_ATTACHMENT && attachment.path)?.path ?? null;
}
