'use strict';

/**
 * @fileoverview Prepares a requirement document for analysis without ever changing its wording. The requirement is
 * the oracle every later stage is judged against, so nothing here summarises, paraphrases or shortens it. Only embedded
 * binary (images exported into the document as base64) is removed, in code, and what was removed is reported. A document
 * that is still too large is refused: the reviewer splits it, the framework does not guess what to keep.
 */

/** Largest requirement text, in characters, that one analysis takes. Override with REQUIREMENT_MAX_CHARS. */
export const DEFAULT_MAX_REQUIREMENT_CHARS = 50000;
const MAX_CHARS_ENV = 'REQUIREMENT_MAX_CHARS';

const DATA_URI = 'data:[a-zA-Z0-9.+-]+\\/[a-zA-Z0-9.+-]+(?:;[a-zA-Z0-9=.+-]+)*;base64,[A-Za-z0-9+/=\\s]*?';
/** `[image1]: <data:image/png;base64,...>`: a reference definition, the form a Word export writes. */
const REFERENCE_DEFINITION = new RegExp(`^[ \\t]*\\[[^\\]\\n]+\\]:[ \\t]*<?${DATA_URI}>?[ \\t]*(?:\\r?\\n|$)`, 'gm');
/** `![alt](data:image/png;base64,...)` */
const INLINE_IMAGE = new RegExp(`!\\[([^\\]\\n]*)\\]\\(\\s*${DATA_URI}\\s*(?:"[^"\\n]*")?\\)`, 'g');
/** `<img alt="..." src="data:image/png;base64,...">` */
const HTML_IMAGE = new RegExp(`<img\\b[^>]*?\\bsrc\\s*=\\s*["']${DATA_URI}["'][^>]*>`, 'gi');
/** Any other data URI left in the text. */
const BARE_DATA_URI = new RegExp(`${DATA_URI}(?=[\\s)>"']|$)`, 'g');
const HTML_ALT = /\balt\s*=\s*["']([^"']*)["']/i;

const IMAGE = 'image';
const EMBEDDED_DATA = '[embedded data removed]';

export interface PreparedRequirement {
  /** The requirement text with embedded binary removed; every other character is as written. */
  text: string;
  /** Embedded items removed, and how many characters they took. */
  removed: { count: number; chars: number };
}

/** Raised when the text of a requirement, after embedded binary is removed, exceeds what one analysis takes. */
export class RequirementTooLargeError extends Error {
  readonly chars: number;

  readonly maxChars: number;

  /**
   * @param {number} chars - Size of the requirement text
   * @param {number} maxChars - The limit it exceeds
   */
  constructor(chars: number, maxChars: number) {
    super(
      `The requirement is ${chars.toLocaleString('en-US')} characters of text; one analysis takes at most `
      + `${maxChars.toLocaleString('en-US')}. It is not summarised or shortened, because every later stage is checked `
      + `against its exact wording. Split it into one document per feature, or raise ${MAX_CHARS_ENV}.`,
    );
    this.name = 'RequirementTooLargeError';
    this.chars = chars;
    this.maxChars = maxChars;
  }
}

/** A stand-in for a removed image that keeps its alternative text, the only part a reader could have used. */
const placeholderFor = (alt: string | undefined): string => (alt && alt.trim() ? `[${IMAGE}: ${alt.trim()}]` : `[${IMAGE}]`);

function configuredMaxChars(): number {
  const configured = parseInt(process.env[MAX_CHARS_ENV] || '', 10);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_MAX_REQUIREMENT_CHARS;
}

/**
 * Removes embedded binary from a requirement document and checks that its text fits one analysis.
 * @param {string} raw - The document as uploaded
 * @param {{ maxChars?: number }} [options]
 * @returns {PreparedRequirement}
 * @throws {RequirementTooLargeError} When the text is still larger than the limit
 */
export function prepareRequirementText(raw: string, options: { maxChars?: number } = {}): PreparedRequirement {
  let count = 0;
  const counted = (replacement: (...groups: string[]) => string) => (...match: string[]) => {
    count += 1;
    return replacement(...match);
  };
  const text = String(raw || '')
    .replace(REFERENCE_DEFINITION, counted(() => ''))
    .replace(INLINE_IMAGE, counted((_all, alt) => placeholderFor(alt)))
    .replace(HTML_IMAGE, counted((tag) => placeholderFor((tag.match(HTML_ALT) || [])[1])))
    .replace(BARE_DATA_URI, counted(() => EMBEDDED_DATA));
  const maxChars = options.maxChars ?? configuredMaxChars();
  if (text.length > maxChars) throw new RequirementTooLargeError(text.length, maxChars);
  return { text, removed: { count, chars: String(raw || '').length - text.length } };
}

/**
 * What the reviewer is told at the approval gate when something was removed, or null when nothing was.
 * @param {PreparedRequirement} prepared
 * @returns {string | null}
 */
export function strippedContentWarning(prepared: PreparedRequirement): string | null {
  const { count, chars } = prepared.removed;
  if (count === 0) return null;
  return `${REQUIREMENT_TEXT_WARNING_PREFIX} ${count} embedded image${count === 1 ? '' : 's'} or data block${count === 1 ? '' : 's'} `
    + `(${chars.toLocaleString('en-US')} characters) removed before analysis. Anything shown only in an image was not analysed.`;
}

/** Start of the gate warning about removed content; lets a later pass replace it instead of repeating it. */
export const REQUIREMENT_TEXT_WARNING_PREFIX = 'Requirement text:';
