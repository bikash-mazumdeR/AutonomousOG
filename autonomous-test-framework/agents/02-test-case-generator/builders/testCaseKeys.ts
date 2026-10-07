'use strict';

/**
 * @fileoverview Test case keys that mean one test case, everywhere and for good.
 *
 * A key used to be a position: TC-001 was the first scenario of whatever was generated last. Every requirement of a
 * project started again at TC-001, and one added scenario renumbered the rest, while clarifications, review decisions,
 * fixture values and bugs were all stored by key. Two things fix that:
 *
 *  - the key carries the requirement it belongs to (TC-LEADS-004), so it is unique in the project;
 *  - a regenerated scenario keeps the key it had. It is recognised by its story, type and title, or failing that by
 *    its story, type and the criteria it covers. A scenario that is new gets the next number never used before.
 *
 * Pure functions; no I/O.
 */

const KEY_PREFIX = 'TC';
const NUMBER_WIDTH = 3;
const TRAILING_NUMBER = /(\d+)$/;

/** What identifies a scenario across generations. */
export interface ScenarioIdentity {
  userStoryId: string;
  type: string;
  /** The scenario title. */
  name: string;
  requirementRefs: string[];
}

/** A test case of the previous generation: its identity and the key it holds. */
export interface KeyedTestCase extends ScenarioIdentity {
  key: string;
}

const normalize = (text: string): string => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const byTitle = (tc: ScenarioIdentity): string => `${tc.userStoryId}|${tc.type}|${normalize(tc.name)}`;
const byCoverage = (tc: ScenarioIdentity): string => `${tc.userStoryId}|${tc.type}|${[...(tc.requirementRefs || [])].sort().join(',')}`;

/**
 * The number a key ends in; 0 when it ends in none.
 * @param {string} key - e.g. "TC-004" or "TC-LEADS-004"
 * @returns {number}
 */
export function keyNumber(key: string): number {
  const match = String(key || '').match(TRAILING_NUMBER);
  return match ? parseInt(match[1], 10) : 0;
}

/**
 * A key of this requirement.
 * @param {string} scope - The requirement's key scope, e.g. "LEADS"; empty for a key without one
 * @param {number} number
 * @returns {string} e.g. "TC-LEADS-004"
 */
export function formatKey(scope: string, number: number): string {
  return [KEY_PREFIX, scope, String(number).padStart(NUMBER_WIDTH, '0')].filter(Boolean).join('-');
}

/** Pairs each scenario with a previous test case of the same signature, when exactly one of each carries it. */
function matchUnique<T extends ScenarioIdentity>(
  scenarios: T[],
  previous: KeyedTestCase[],
  signature: (tc: ScenarioIdentity) => string,
  taken: Map<number, KeyedTestCase>,
): void {
  const used = new Set(taken.values());
  const group = <X extends ScenarioIdentity>(items: X[]) => items.reduce((groups, item) => {
    groups.set(signature(item), [...(groups.get(signature(item)) || []), item]);
    return groups;
  }, new Map<string, X[]>());
  const before = group(previous.filter((tc) => !used.has(tc)));
  const now = group(scenarios.filter((_scenario, idx) => !taken.has(idx)));
  now.forEach((items, sig) => {
    const candidates = before.get(sig) || [];
    // Two scenarios, or two earlier test cases, with one signature cannot be told apart by it
    if (items.length === 1 && candidates.length === 1) taken.set(scenarios.indexOf(items[0]), candidates[0]);
  });
}

/**
 * Assigns a key to each scenario of a generation.
 * @param {ScenarioIdentity[]} scenarios - In generation order
 * @param {KeyedTestCase[]} previous - The test cases this requirement had before; empty on a first generation
 * @param {string} scope - The requirement's key scope
 * @returns {string[]} One key per scenario, in the same order
 */
export function assignKeys(scenarios: ScenarioIdentity[], previous: KeyedTestCase[], scope: string): string[] {
  const kept = new Map<number, KeyedTestCase>();
  matchUnique(scenarios, previous, byTitle, kept);
  matchUnique(scenarios, previous, byCoverage, kept);
  // A number once given is never given to another scenario, so a key never comes to mean something else
  let next = previous.reduce((highest, tc) => Math.max(highest, keyNumber(tc.key)), 0);
  return scenarios.map((_scenario, idx) => {
    const before = kept.get(idx);
    if (before) return formatKey(scope, keyNumber(before.key));
    next += 1;
    return formatKey(scope, next);
  });
}
