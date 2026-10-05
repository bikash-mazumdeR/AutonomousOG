'use strict';

/**
 * @fileoverview What the vector store keeps about a heal and how it is worded. A heal is indexed by the failure it
 * fixed, because a later failure is the only thing the healer has to search with, and it carries the fix that worked,
 * because a remembered failure without its fix tells the healer nothing.
 */

import * as crypto from 'crypto';

/** Vector-store record type of a verified heal. */
export const HEALING_RECORD_TYPE = 'healing';

/**
 * Healing strategy that makes a test pass by loosening what it asserts (an exact match to a containment, a latency
 * limit raised). The test passes afterwards, but nothing was fixed, so such a heal is never remembered.
 */
export const ASSERTION_RELAX_STRATEGY = 'ASSERTION_RELAX';

const ASSERTION = /\bexpect\s*(?:\.poll\s*)?\(/g;
/** Matchers that pin an exact value; a patch that leaves fewer of them asserts less. */
const EXACT_MATCHER = /\.(?:toBe|toEqual|toStrictEqual|toHaveText|toHaveValue|toHaveURL|toHaveTitle|toHaveAttribute|toHaveCSS|toHaveCount)\s*\(/g;
/** Ways of not running or not enforcing a test; a patch that adds one did not make the test pass. */
const BYPASS = /\b(?:test|it|describe)\.(?:skip|fixme|fail)\b|\bexpect\.soft\b/g;

const ANSI = /\u001b\[[0-9;]*m/g;
/** A failure is recognised by its first lines: the error, the locator, expected and received. */
const MAX_ERROR_LINES = 12;
const MAX_ERROR_CHARS = 800;
const MAX_FIX_LINES = 12;
const MAX_FIX_CHARS = 900;

/** A heal confirmed by the re-test. */
export interface VerifiedHealing {
  /** Failure message of the test before the heal. */
  errorMessage: string;
  /** What was changed, in words or as changed lines. */
  fix: string;
  /** Healing strategy that produced the fix. */
  strategy: string;
  tcKey?: string;
  /** Spec file name, without its directory. */
  specFile?: string;
}

/** A remembered heal whose failure resembles the one being healed. */
export interface HealingMatch {
  error: string;
  fix: string;
  strategy: string;
  /** Cosine similarity of the two failure messages, 0 to 1. */
  similarity: number;
}

/**
 * The failure message as it is embedded, for storing and for searching alike: colour codes removed, blank lines
 * dropped, and only the leading lines kept, so a long call log does not drown what failed.
 * @param {string} message
 * @returns {string}
 */
export function healingErrorText(message: string): string {
  return String(message || '')
    .replace(ANSI, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, MAX_ERROR_LINES)
    .join('\n')
    .slice(0, MAX_ERROR_CHARS);
}

/**
 * The lines a patch removed and added, as a short unordered diff.
 * @param {string} before
 * @param {string} after
 * @returns {string}
 */
export function changedLines(before: string, after: string): string {
  const lines = (text: string) => String(text || '').split('\n').map((line) => line.trim()).filter(Boolean);
  const [old, patched] = [lines(before), lines(after)];
  const removed = old.filter((line) => !patched.includes(line)).map((line) => `- ${line}`);
  const added = patched.filter((line) => !old.includes(line)).map((line) => `+ ${line}`);
  return [...removed, ...added].slice(0, MAX_FIX_LINES).join('\n').slice(0, MAX_FIX_CHARS);
}

/**
 * Describes what a healing patch changed, concretely enough to be repeated: the selector swap, or the changed lines.
 * @param {any} patch - A heal: its strategy, and the test body before and after
 * @returns {string}
 */
export function fixSummary(patch: any): string {
  if (patch?.selectorFixed?.broken && patch.selectorFixed.healed) {
    return `Replaced the locator ${patch.selectorFixed.broken} with ${patch.selectorFixed.healed}`;
  }
  const description = String(patch?.description || patch?.actionTaken || '').trim();
  const diff = typeof patch?.diff?.before === 'string' && typeof patch.diff.after === 'string' ? changedLines(patch.diff.before, patch.diff.after) : '';
  return [description, diff].filter(Boolean).join('\n');
}

const count = (text: string, pattern: RegExp) => (String(text).match(pattern) || []).length;

/**
 * Whether a healing patch made its test pass by asserting less rather than by fixing it: the assertion-relaxing
 * strategy, or any patch whose file ends up with fewer assertions, fewer exact-value matchers, or a new skip or soft
 * assertion. Such a heal is kept out of memory, where it would be offered as the fix for the next similar failure.
 * @param {any} patch - A heal: its strategy, and the test body before and after
 * @returns {boolean}
 */
export function weakensAssertions(patch: any): boolean {
  if (patch?.strategyUsed === ASSERTION_RELAX_STRATEGY) return true;
  const before = patch?.diff?.before;
  const after = patch?.diff?.after;
  if (typeof before !== 'string' || typeof after !== 'string') return false;
  return count(after, ASSERTION) < count(before, ASSERTION)
    || count(after, EXACT_MATCHER) < count(before, EXACT_MATCHER)
    || count(after, BYPASS) > count(before, BYPASS);
}

/**
 * Stable id of a heal: the same failure fixed the same way is one record, however often it recurs.
 * @param {string} errorText - healingErrorText of the failure
 * @param {string} fix
 * @returns {string}
 */
export function healingRecordId(errorText: string, fix: string): string {
  return `heal_${crypto.createHash('sha1').update(`${errorText}\n${fix}`).digest('hex').slice(0, 16)}`;
}
