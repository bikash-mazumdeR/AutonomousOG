'use strict';

/**
 * @fileoverview The shared vocabulary between an expected result and an assertion. A step says "the password is
 * masked"; the only assertion that proves it is `toHaveAttribute('type', 'password')`, whose value "password" is not
 * written in the step. The table below is that translation, so the validator accepts the one faithful assertion for
 * each state word instead of demanding the literal. It also defines the tolerance for a text the application shows
 * in a different case or spacing ("Logout" / "Log out"): accepted, but always reported as a divergence.
 */

/** One row: wording in an expected result → the matcher, attribute and value that prove it. */
export interface SemanticValue {
  words: RegExp;
  matcher: string;
  /** For toHaveAttribute / toHaveCSS: the attribute or property the value belongs to. */
  attribute?: string;
  /** The value the assertion may use although the step does not write it. */
  value?: string | number;
  /** The row licenses the negated form (`not.toHaveAttribute('target', '_blank')` for "same tab"). */
  negated?: boolean;
}

/** Expected-result vocabulary (section B2 of the automation-scripting skill). Case-insensitive. */
export const SEMANTIC_VALUES: readonly SemanticValue[] = Object.freeze([
  { words: /\bmasked\b|\bobscured\b|\bhidden characters\b|\bas dots\b|\bas bullets\b/i, matcher: 'toHaveAttribute', attribute: 'type', value: 'password' },
  { words: /\bunmasked\b|\bplain ?text\b|\brevealed\b|\bshown as text\b|\bvisible characters\b/i, matcher: 'toHaveAttribute', attribute: 'type', value: 'text' },
  { words: /\bhidden\b|\babsent\b|\bnot (?:displayed|shown|visible|present)\b|\bno longer (?:displayed|shown|visible|present)\b|\bdisappears?\b|\bremoved\b|\bdismissed\b|\bcleared\b/i, matcher: 'toHaveCount', value: 0 },
  { words: /\bsame (?:tab|window)\b|\bwithout opening a new (?:tab|window)\b|\bnot (?:in|open) a new (?:tab|window)\b/i, matcher: 'toHaveAttribute', attribute: 'target', value: '_blank', negated: true },
  { words: /\bnew (?:tab|window)\b/i, matcher: 'toHaveAttribute', attribute: 'target', value: '_blank' },
  { words: /\bunderlined?\b/i, matcher: 'toHaveCSS', attribute: 'text-decoration-line', value: 'underline' },
  { words: /\bnot[- ]allowed cursor\b|\bcursor (?:is|shows) not[- ]allowed\b/i, matcher: 'toHaveCSS', attribute: 'cursor', value: 'not-allowed' },
  { words: /\bpointer cursor\b|\bcursor (?:is|shows) (?:a )?pointer\b|\bhand cursor\b/i, matcher: 'toHaveCSS', attribute: 'cursor', value: 'pointer' },
  { words: /\bbold\b/i, matcher: 'toHaveCSS', attribute: 'font-weight', value: '700' },
  { words: /\brequired\b/i, matcher: 'toHaveAttribute', attribute: 'required', value: '' },
  { words: /\brequired\b/i, matcher: 'toHaveAttribute', attribute: 'aria-required', value: 'true' },
  { words: /\bread-?only\b/i, matcher: 'toHaveAttribute', attribute: 'readonly', value: '' },
  { words: /\bautofocus(?:ed)?\b|\bfocused by default\b/i, matcher: 'toHaveAttribute', attribute: 'autofocus', value: '' },
]);

/**
 * Matchers that need no value and are licensed by the state word alone; listed for the skill and the eval, the
 * validator has nothing to check on them beyond polarity.
 */
export const STATE_MATCHERS: Readonly<Record<string, string>> = Object.freeze({
  disabled: 'toBeDisabled', enabled: 'toBeEnabled', focused: 'toBeFocused', checked: 'toBeChecked', unchecked: 'not.toBeChecked',
  visible: 'toBeVisible', editable: 'toBeEditable', empty: "toHaveValue('')",
});

/**
 * Whether the vocabulary licenses a value the step does not write: the step's wording matches a row whose matcher,
 * attribute and value are the assertion's.
 * @param {string} expected - The step's expected-result text
 * @param {string} matcher
 * @param {string | undefined} attribute - First argument of toHaveAttribute / toHaveCSS, when a literal
 * @param {string | number} value
 * @param {boolean} [negated]
 * @returns {boolean}
 */
export function semanticValueAccepted(expected: string, matcher: string, attribute: string | undefined, value: string | number, negated = false): boolean {
  return SEMANTIC_VALUES.some((row) => row.matcher === matcher && row.words.test(expected)
    && (row.attribute === undefined || row.attribute === attribute)
    && String(row.value) === String(value)
    && (!row.negated || negated));
}

const NUMBER_WORDS: Readonly<Record<string, number>> = Object.freeze({
  zero: 0, no: 0, none: 0, one: 1, single: 1, once: 1, two: 2, twice: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
});

/**
 * Whether an expected result states a number, as digits or as a word ("exactly one POST", "no request", "twice").
 * @param {string} expected
 * @param {number} value
 * @returns {boolean}
 */
export function statesNumber(expected: string, value: number): boolean {
  if (new RegExp(`(?<![\\d.])${value}(?![\\d.])`).test(expected)) return true;
  const words = String(expected).toLowerCase().match(/[a-z]+/g) || [];
  return words.some((word) => NUMBER_WORDS[word] === value);
}

/**
 * A text with case, spacing and punctuation taken out, and typographic variants folded, for comparing what a test
 * case quotes with what the application writes.
 * @param {string} text
 * @returns {string}
 */
export function fuzzyKey(text: string): string {
  return String(text)
    .replace(/\.\.\./g, '…')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * Whether two texts differ only by case, whitespace, punctuation or one-word versus two-word spelling
 * ("Log out" ≈ "Logout", "Sign in…" ≈ "Sign in...").
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function fuzzyEquals(a: string, b: string): boolean {
  const [ka, kb] = [fuzzyKey(a), fuzzyKey(b)];
  return ka.length > 0 && ka === kb;
}

/** A quoted text the body asserts in the application's spelling rather than the test case's. */
export interface TextDivergence {
  stepIndex: number;
  /** The text as the test case quotes it. */
  expected: string;
  /** The text as the body asserts it. */
  actual: string;
}

/**
 * Whether two divergences describe the same acceptance.
 * @param {TextDivergence} a
 * @param {TextDivergence} b
 * @returns {boolean}
 */
export function sameDivergence(a: TextDivergence, b: TextDivergence): boolean {
  return Number(a.stepIndex) === Number(b.stepIndex) && fuzzyEquals(a.expected, b.expected) && fuzzyEquals(a.actual, b.actual);
}
