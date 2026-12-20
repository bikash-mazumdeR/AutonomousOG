'use strict';

/**
 * @fileoverview Heals a page-object locator that no longer finds its element. The replacement is never a guess: it
 * must be a locator the page showed exactly one element for when the test failed, and it only stays when the test
 * passes its re-run. Three sources are tried in order — a replacement an earlier heal confirmed, the same accessible
 * name under another role of the same kind, and the model choosing from the elements of the failed page.
 */

import * as path from 'path';
import { FILE_TYPE } from '../automation-reviewer/reviewTypes';
import { Limiter } from '../thread-manager/Limiter';
import { HEAL_LIMITS, HEAL_STRATEGY } from './constants';
import { rulesBrokenByHeal } from './integrityCheck';
import {
  PAGE_PREFIX, allMembers, assertsAbsence, membersForLocator, parseLocator, referencesMember, renderLocator, replaceMemberLocator,
} from './pageObjectLocator';
import {
  SCOPE_ROLES, SnapshotNode, UNADDRESSABLE_ROLES, countMatches, elementList, parseSnapshot, reads, sameWords,
} from './pageSnapshot';
import {
  FinalFailure, HealChatMessage, HealDeps, PageObjectEdit, ParsedLocator,
} from './types';

/** A locator heal ready to be proposed for every test that failed on that locator. */
export interface LocatorHeal {
  edits: PageObjectEdit[];
  selectorFixed: { broken: string; healed: string };
  strategyUsed: string;
  description: string;
}

/** What a locator heal is worked out from. */
export interface LocatorHealInput {
  /** Absolute path of the page object. */
  file: string;
  /** The failing locator as the failure message prints it. */
  broken: string;
  failure: FinalFailure;
  specSource: string;
  /** Body of the failing test, shown to the model as the steps the element belongs to. */
  body: string;
}

/** Roles a user acts on. A replacement found by rule stays on the same side: a control for a control, content for content. */
const INTERACTIVE_ROLES: ReadonlySet<string> = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'tab', 'menuitem',
  'menuitemcheckbox', 'menuitemradio', 'option', 'slider', 'spinbutton',
]);
const LOCATOR_STEP = '(?:getByRole|getByText)\\((?:[^()]|\\([^()]*\\))*\\)';
/** A locator in the model's reply: one call, or one call inside a container. */
const LOCATOR_IN_REPLY = new RegExp(`${LOCATOR_STEP}(?:\\.${LOCATOR_STEP})?`);
const NO_REPLACEMENT = 'NONE';

const HOW = Object.freeze({
  REMEMBERED: 'an earlier heal confirmed this replacement',
  SAME_NAME: 'the element kept its name, letter case aside, under a role of the same kind',
  MODEL: 'chosen by the model from the elements of the failed page',
});

/** Whether the page showed exactly one element for a locator the healer may write. */
function grounded(locator: ParsedLocator | null, nodes: SnapshotNode[]): locator is ParsedLocator {
  if (!locator || !locator.exact) return false;
  if (locator.kind === 'role' && (locator.name === undefined || UNADDRESSABLE_ROLES.has(locator.role))) return false;
  if (locator.within && !SCOPE_ROLES.has(locator.within.role)) return false;
  return countMatches(nodes, locator) === 1;
}

/**
 * A locator that names an element by a role the element does not have, as the locator that finds it: by its text.
 * A snapshot gives a role-less element a placeholder role, and an answer copied from it would find nothing.
 */
function byTextWhenRoleless(locator: ParsedLocator | null): ParsedLocator | null {
  if (locator?.kind !== 'role' || locator.name === undefined || !UNADDRESSABLE_ROLES.has(locator.role)) return locator;
  return {
    kind: 'text', text: locator.name, exact: locator.exact, ...(locator.within ? { within: locator.within } : {}),
  };
}

/**
 * The one element that carries the broken locator's name — the same words, whatever their letter case — under a role
 * of the same kind: another role, or the same role when only the case of the name changed. Two elements that differ
 * in case alone are not told apart, so they settle nothing.
 */
function sameNameOtherRole(broken: ParsedLocator, nodes: SnapshotNode[]): ParsedLocator | null {
  if (broken.kind !== 'role' || broken.name === undefined || broken.within) return null;
  const { role, name, exact } = broken;
  const interactive = INTERACTIVE_ROLES.has(role);
  const named = nodes.filter((node) => node.name !== undefined && !UNADDRESSABLE_ROLES.has(node.role)
    && INTERACTIVE_ROLES.has(node.role) === interactive && sameWords(node.name, name)
    // An element the locator already finds is not a replacement for it
    && !(node.role === role && reads(node.name, name, exact)));
  return named.length === 1 ? { kind: 'role', role: named[0].role, name: named[0].name, exact: true } : null;
}

function modelPrompt(input: LocatorHealInput, member: string, nodes: SnapshotNode[]): string {
  return [
    'Heal ONE page-object locator. It finds no element any more; name the locator that finds the SAME element on the page as it is now.',
    `Page-object member: ${member}`,
    `Locator that found nothing: ${input.broken}`,
    `Test that failed: ${input.failure.title}`,
    `Steps of that test (context only — they are not changed):\n\`\`\`ts\n${input.body}\n\`\`\``,
    'ELEMENTS ON THE PAGE WHEN THE TEST FAILED. Each line is a role and an accessible name, or `text` and the text of an '
      + 'element that has no role; "in <role> <name>" is the named container the element sits in; "×N" means N '
      + `elements read alike there:\n${elementList(nodes)}`,
    'Answer with ONE line and nothing else, copying the role and the name or text exactly from one line of the list:\n'
      + '- getByRole(\'<role>\', { name: \'<name>\', exact: true }) for an element listed with a role;\n'
      + '- getByText(\'<text>\', { exact: true }) for an element listed as text;\n'
      + '- either of them inside its container, when the same role and name or text is listed in more than one place: '
      + 'getByRole(\'<container role>\', { name: \'<container name>\', exact: true }).getByText(\'<text>\', { exact: true }).\n'
      + `Answer ${NO_REPLACEMENT} when no listed element is clearly the one this member stands for: an element that is no `
      + 'longer on the page is a finding about the application, not something to heal.',
  ].join('\n\n');
}

async function askModel(input: LocatorHealInput, member: string, nodes: SnapshotNode[], deps: HealDeps, limiter: Limiter): Promise<ParsedLocator | null> {
  const messages: HealChatMessage[] = [
    { role: 'system', content: deps.skill },
    { role: 'user', content: modelPrompt(input, member, nodes) },
  ];
  const reply = await limiter(() => deps.chat(messages, { maxTokens: HEAL_LIMITS.LLM_MAX_TOKENS, temperature: HEAL_LIMITS.LLM_TEMPERATURE }));
  const answer = String(reply || '').match(LOCATOR_IN_REPLY)?.[0];
  const chosen = byTextWhenRoleless(answer ? parseLocator(answer) : null);
  if (!grounded(chosen, nodes)) {
    // Why a member stayed unhealed is otherwise invisible: the answer is the only record of it
    deps.logger?.info?.('Locator the model named was not taken', { member, answer: String(reply || '').trim().slice(0, 200), found: chosen ? countMatches(nodes, chosen) : null });
    return null;
  }
  return chosen;
}

/** The replacement for a broken locator, and how it was found. Null when nothing grounded in the page turns up. */
async function replacementFor(input: LocatorHealInput, member: string, nodes: SnapshotNode[], deps: HealDeps, limiter: Limiter): Promise<{ locator: ParsedLocator; how: string } | null> {
  const broken = parseLocator(input.broken);
  // The page shows the element the locator asks for: the locator is not what is wrong
  if (broken && countMatches(nodes, broken) > 0) return null;
  const remembered = deps.memory.knownSelectors[input.broken];
  const known = remembered ? parseLocator(remembered) : null;
  if (grounded(known, nodes)) return { locator: known, how: HOW.REMEMBERED };
  const renamedRole = broken ? sameNameOtherRole(broken, nodes) : null;
  if (grounded(renamedRole, nodes)) return { locator: renamedRole, how: HOW.SAME_NAME };
  const chosen = await askModel(input, member, nodes, deps, limiter);
  return chosen ? { locator: chosen, how: HOW.MODEL } : null;
}

function readSnapshot(failure: FinalFailure, deps: HealDeps): SnapshotNode[] {
  if (!failure.snapshotFile) return [];
  try {
    return parseSnapshot(deps.readFile(failure.snapshotFile));
  } catch {
    return [];
  }
}

/**
 * Works out the heal of the page-object locator a test failed on.
 * @param {LocatorHealInput} input
 * @param {HealDeps} deps
 * @param {Limiter} limiter - Bounds the model calls in flight
 * @returns {Promise<LocatorHeal | null>} Null when the page object does not hold that locator, the spec asserts the
 *   element absent, there is no snapshot of the failed page, or no replacement is grounded in it
 */
export async function healPageObjectLocator(input: LocatorHealInput, deps: HealDeps, limiter: Limiter): Promise<LocatorHeal | null> {
  const pageSource = deps.readFile(input.file);
  const members = membersForLocator(pageSource, input.broken);
  if (members.length === 0 || members.some(({ member }) => assertsAbsence(input.specSource, member))) return null;
  const nodes = readSnapshot(input.failure, deps);
  if (nodes.length === 0) return null;
  const replacement = await replacementFor(input, members[0].member, nodes, deps, limiter);
  if (!replacement) return null;

  const after = `${PAGE_PREFIX}${renderLocator(replacement.locator, '"')}`;
  let healedSource: string | null = pageSource;
  for (const { member, text } of members) healedSource = healedSource === null ? null : replaceMemberLocator(healedSource, member, text, after);
  if (healedSource === null || rulesBrokenByHeal(pageSource, healedSource, FILE_TYPE.POM).length > 0) return null;

  const healed = renderLocator(replacement.locator, "'");
  const names = members.map(({ member }) => member).join(', ');
  return {
    edits: members.map(({ member, text }) => ({
      file: input.file, member, before: text, after,
    })),
    selectorFixed: { broken: input.broken, healed },
    strategyUsed: HEAL_STRATEGY.PAGE_OBJECT_LOCATOR,
    description: `${path.basename(input.file)}: ${names} now uses ${healed} instead of ${input.broken} — ${replacement.how}; the failed page showed exactly one such element`,
  };
}

/**
 * The other stale locators of a failing test that the same page already settles: a member the test reads whose
 * locator finds nothing on the failed page, while exactly one element carries its name under another role of the
 * same kind. They are healed with the locator the test failed on, so a test with several such locators does not need
 * a re-run for each. Rule only — the model is not asked — and each stays, like every heal, only if the re-run passes.
 * @param {LocatorHealInput} input - `broken` is not used: the members come from the test body
 * @param {HealDeps} deps
 * @param {PageObjectEdit[]} already - Edits the test's heal holds; their members are left out
 * @returns {PageObjectEdit[]}
 */
export function siblingLocatorEdits(input: Omit<LocatorHealInput, 'broken'>, deps: HealDeps, already: PageObjectEdit[]): PageObjectEdit[] {
  const nodes = readSnapshot(input.failure, deps);
  if (nodes.length === 0) return [];
  const pageSource = deps.readFile(input.file);
  const edits: PageObjectEdit[] = [];
  for (const { member, text } of allMembers(pageSource)) {
    if (!text.startsWith(PAGE_PREFIX) || !referencesMember(input.body, member) || already.some((edit) => edit.member === member)) continue;
    const stale = parseLocator(text.slice(PAGE_PREFIX.length));
    if (!stale || countMatches(nodes, stale) > 0 || assertsAbsence(input.specSource, member)) continue;
    const renamedRole = sameNameOtherRole(stale, nodes);
    if (!grounded(renamedRole, nodes)) continue;
    const after = `${PAGE_PREFIX}${renderLocator(renamedRole, '"')}`;
    if (replaceMemberLocator(pageSource, member, text, after) !== null) {
      edits.push({
        file: input.file, member, before: text, after,
      });
    }
  }
  return edits;
}
