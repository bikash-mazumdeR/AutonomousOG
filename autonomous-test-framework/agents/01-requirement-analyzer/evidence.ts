'use strict';

/**
 * @fileoverview Evidence tags of a requirement document and what they say about how a criterion can be observed.
 * A reverse-engineered requirement often marks each statement with how it was verified — in the running
 * application, with a simulated gateway response, in source code, through an API, in configuration. Agent 01 keeps
 * those tags per acceptance criterion so Agent 02 knows which criteria a browser test can verify as they stand, which
 * need a simulated gateway (routed manual at review) and which are not observable at all.
 *
 * Application-agnostic: the legend's tag names are the convention, never the product.
 */

import { OBSERVABILITY, Observability } from '../../core/capabilities/capabilityRules';

/** @enum {string} Evidence tags a requirement document may use, as written between square brackets. */
export const EVIDENCE_TAG = Object.freeze({
  /** Observed in the running application. */
  UI: 'UI',
  /** Observed with the gateway response simulated in the test browser. */
  UI_SIM: 'UI-SIM',
  /** Verified in source code only. */
  CODE: 'CODE',
  /** Verified in the service layer or a real gateway response. */
  API: 'API',
  /** Verified in types or configuration. */
  DATA: 'DATA',
  /** An interpretation, not an observation. */
  INFERRED: 'INFERRED',
  /** Cannot be determined. */
  UNKNOWN: 'UNKNOWN',
} as const);

export type EvidenceTag = typeof EVIDENCE_TAG[keyof typeof EVIDENCE_TAG];

export const EVIDENCE_TAGS: readonly EvidenceTag[] = Object.freeze(Object.values(EVIDENCE_TAG));

/** @enum {string} Where a criterion's evidence came from. */
export const EVIDENCE_SOURCE = Object.freeze({
  /** The document tags its statements and the analysis copied the tags of the criterion's statements. */
  DOCUMENT: 'DOCUMENT',
  /** The document has no evidence legend: every criterion is taken as observable in the user interface. */
  DEFAULT: 'DEFAULT',
} as const);

export type EvidenceSource = typeof EVIDENCE_SOURCE[keyof typeof EVIDENCE_SOURCE];

/** Evidence of one acceptance criterion, as stored on the analysed story (`criteriaEvidence`). */
export interface CriterionEvidence {
  /** Story-local criterion id, "AC-3". */
  ref: string;
  tags: EvidenceTag[];
  observability: Observability;
  source: EvidenceSource;
}

/** What the document's legend declares. */
export interface EvidenceLegend {
  /** True when the document explains its evidence tags, or uses at least MIN_TAGGED_STATEMENTS of them. */
  present: boolean;
  /** Distinct tags the document uses, in model order. */
  tags: EvidenceTag[];
}

/** The line that explains the tags ("Evidence tags: **[UI]** observed in the running app, …"). */
const LEGEND_LINE = /\bevidence\s+tags?\s*:/i;
/** A tag as written in the document: "[UI]", "[UI-SIM]", "[CODE]". */
const TAG_TOKEN = /\[([A-Z][A-Z-]{1,10})\]/g;
/** A document that tags this many statements uses the convention even without a legend line. */
const MIN_TAGGED_STATEMENTS = 3;
/** Model order of the tags, for stable output. */
const TAG_ORDER: readonly string[] = EVIDENCE_TAGS;
const AC_REF = /^AC-(\d+)$/i;
const BR_REF = /^BR-(\d+)$/i;

/** The two evidence lists a story carries: one per acceptance criterion, one per business rule. */
const EVIDENCE_LISTS = Object.freeze([
  { field: 'acceptanceCriteriaEvidence', items: 'acceptanceCriteria', prefix: 'AC' },
  { field: 'businessRulesEvidence', items: 'businessRules', prefix: 'BR' },
] as const);

/**
 * Canonical form of a tag as a human or a model wrote it: "[ui-sim]", "UI_SIM" and "ui sim" all become "UI-SIM".
 * @param {unknown} raw
 * @returns {string} Upper-case tag without brackets; not necessarily a known tag
 */
export function normalizeEvidenceTag(raw: unknown): string {
  return String(raw ?? '').trim().replace(/^\[|\]$/g, '').trim().toUpperCase().replace(/[\s_]+/g, '-');
}

/**
 * Whether a string names a known evidence tag.
 * @param {unknown} value
 * @returns {value is EvidenceTag}
 */
export function isEvidenceTag(value: unknown): value is EvidenceTag {
  return typeof value === 'string' && (EVIDENCE_TAGS as readonly string[]).includes(value);
}

/**
 * Known tags out of a raw list, canonicalised, deduplicated and in model order.
 * @param {unknown} raw - A list of tags, or one string such as "[UI][CODE]"
 * @returns {EvidenceTag[]}
 */
export function knownEvidenceTags(raw: unknown): EvidenceTag[] {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').match(TAG_TOKEN) || [];
  const tags = new Set(list.map(normalizeEvidenceTag).filter(isEvidenceTag));
  return TAG_ORDER.filter((tag): tag is EvidenceTag => tags.has(tag as EvidenceTag));
}

/**
 * Detects whether the document tags its statements with evidence, and which tags it uses.
 * @param {string} text - Requirement document
 * @returns {EvidenceLegend}
 */
export function detectEvidenceLegend(text: string): EvidenceLegend {
  const source = String(text || '');
  const tokens = [...source.matchAll(TAG_TOKEN)].map((m) => normalizeEvidenceTag(m[1])).filter(isEvidenceTag);
  const tags = knownEvidenceTags(tokens);
  const present = tags.length > 0 && (LEGEND_LINE.test(source) || tokens.length >= MIN_TAGGED_STATEMENTS);
  return { present, tags: present ? tags : [] };
}

/**
 * How a criterion can be observed, from its evidence tags: a simulated-gateway observation needs the gateway
 * simulated; anything observed in the user interface is observable there; API-only evidence is observable at the
 * API; code, data and inferred evidence is not observable; no known tag is unknown.
 * @param {readonly string[]} tags - Evidence tags (any spelling)
 * @returns {Observability}
 */
export function observabilityOf(tags: readonly string[]): Observability {
  const known = new Set(knownEvidenceTags([...tags]));
  if (known.has(EVIDENCE_TAG.UI_SIM)) return OBSERVABILITY.UI_SIMULATED;
  if (known.has(EVIDENCE_TAG.UI)) return OBSERVABILITY.UI;
  if (known.has(EVIDENCE_TAG.API)) return OBSERVABILITY.API;
  if (known.has(EVIDENCE_TAG.CODE) || known.has(EVIDENCE_TAG.DATA) || known.has(EVIDENCE_TAG.INFERRED)) return OBSERVABILITY.CODE_ONLY;
  return OBSERVABILITY.UNKNOWN;
}

const storiesOf = (report: any): any[] => (report?.features || []).flatMap((f: any) => f?.userStories || []);

/** The ref an evidence entry names, normalised ("ac-3" → "AC-3"); null when it names none. */
function refOf(entry: any): string | null {
  const raw = String(entry?.ref ?? '').trim();
  const ac = raw.match(AC_REF);
  if (ac) return `AC-${Number(ac[1])}`;
  const br = raw.match(BR_REF);
  return br ? `BR-${Number(br[1])}` : null;
}

/** Every entry of every evidence list of a story, as the model wrote it. */
function evidenceEntriesOf(story: any): any[] {
  return EVIDENCE_LISTS.flatMap((list) => (Array.isArray(story?.[list.field]) ? story[list.field] : []));
}

/** The criterion or rule text an evidence ref points at. */
function requirementTextOf(story: any, ref: string): string {
  const [prefix, number] = ref.split('-');
  const list = EVIDENCE_LISTS.find((entry) => entry.prefix === prefix);
  const items = list && Array.isArray(story?.[list.items]) ? story[list.items] : [];
  const item = items[Number(number) - 1];
  return String(typeof item === 'string' ? item : item?.text ?? item?.description ?? '');
}

/**
 * Builds `story.criteriaEvidence` for one story: one entry per acceptance criterion, from the model's
 * `acceptanceCriteriaEvidence` when the document carries a legend, else UI by default.
 * @param {any} story - Analysed user story (updated in place)
 * @param {boolean} legendPresent
 * @returns {CriterionEvidence[]}
 */
export function criteriaEvidenceFor(story: any, legendPresent: boolean): CriterionEvidence[] {
  const declared = new Map<string, EvidenceTag[]>();
  for (const entry of evidenceEntriesOf(story)) {
    const ref = refOf(entry);
    if (ref) declared.set(ref, knownEvidenceTags(entry?.tags));
  }
  const evidence: CriterionEvidence[] = [];
  for (const list of EVIDENCE_LISTS) {
    const count = Array.isArray(story?.[list.items]) ? story[list.items].length : 0;
    for (let idx = 1; idx <= count; idx += 1) {
      const ref = `${list.prefix}-${idx}`;
      const tags = legendPresent ? declared.get(ref) : undefined;
      if (tags && tags.length > 0) {
        evidence.push({ ref, tags, observability: observabilityOf(tags), source: EVIDENCE_SOURCE.DOCUMENT });
      } else if (legendPresent && declared.has(ref)) {
        evidence.push({ ref, tags: [], observability: OBSERVABILITY.UNKNOWN, source: EVIDENCE_SOURCE.DOCUMENT });
      } else {
        evidence.push({ ref, tags: [EVIDENCE_TAG.UI], observability: OBSERVABILITY.UI, source: EVIDENCE_SOURCE.DEFAULT });
      }
    }
  }
  story.criteriaEvidence = evidence;
  return evidence;
}

/**
 * Normalises the evidence of every story of the analysis into `criteriaEvidence`.
 * @param {any} report - Analysis (updated in place)
 * @param {string} requirementText - The document, to detect its legend
 * @returns {EvidenceLegend}
 */
export function normalizeCriteriaEvidence(report: any, requirementText: string): EvidenceLegend {
  const legend = detectEvidenceLegend(requirementText);
  for (const story of storiesOf(report)) criteriaEvidenceFor(story, legend.present);
  return legend;
}

/** Prefix of every evidence warning. */
export const EVIDENCE_WARNING_PREFIX = 'Evidence:';

/** Quoted wording and URL paths of a criterion, to find the document statements it was drawn from. */
const QUOTED = /"([^"]{4,})"|'([^']{4,})'|“([^”]{4,})”|‘([^’]{4,})’|`([^`]{2,})`/g;

function quotedIn(text: string): string[] {
  return [...String(text || '').matchAll(QUOTED)].map((m) => (m[1] || m[2] || m[3] || m[4] || m[5] || '').toLowerCase());
}

/** The tags of every document line that quotes a given text. */
function tagsOfLinesQuoting(lines: string[], quotes: string[]): EvidenceTag[][] {
  return lines
    .filter((line) => quotes.some((quote) => line.toLowerCase().includes(quote)))
    .map((line) => knownEvidenceTags(line))
    .filter((tags) => tags.length > 0);
}

/**
 * Checks the evidence the analysis recorded against the document: unknown tags are reported, and a criterion whose
 * tags share nothing with any tagged document line that quotes the same wording is reported as doubtful. Warnings
 * only; the analysis is not changed.
 * @param {any} report - Analysis with `criteriaEvidence` already normalised
 * @param {string} requirementText
 * @returns {string[]} Warnings, each starting with EVIDENCE_WARNING_PREFIX
 */
export function verifyCriteriaEvidence(report: any, requirementText: string): string[] {
  const legend = detectEvidenceLegend(requirementText);
  if (!legend.present) return [];
  const lines = String(requirementText || '').split(/\r?\n/);
  const warnings: string[] = [];
  for (const story of storiesOf(report)) {
    for (const entry of evidenceEntriesOf(story)) {
      const unknown: string[] = (Array.isArray(entry?.tags) ? entry.tags : []).map(normalizeEvidenceTag).filter((tag: string) => tag && !isEvidenceTag(tag));
      if (unknown.length > 0) warnings.push(`${EVIDENCE_WARNING_PREFIX} ${story.id} ${entry?.ref} uses tag(s) ${unknown.map((t) => `[${t}]`).join('')} the legend does not define.`);
    }
    for (const evidence of story?.criteriaEvidence || []) {
      if (evidence.source !== EVIDENCE_SOURCE.DOCUMENT) continue;
      const quotes = quotedIn(requirementTextOf(story, evidence.ref));
      if (quotes.length === 0) continue;
      const documentTags = tagsOfLinesQuoting(lines, quotes);
      if (documentTags.length === 0 || documentTags.some((tags) => tags.some((tag) => evidence.tags.includes(tag)))) continue;
      const seen = [...new Set(documentTags.flat())].map((tag) => `[${tag}]`).join('');
      warnings.push(`${EVIDENCE_WARNING_PREFIX} ${story.id} ${evidence.ref} is tagged ${evidence.tags.map((t: string) => `[${t}]`).join('') || '(none)'}, `
        + `but the document lines with its wording are tagged ${seen}.`);
    }
  }
  return warnings;
}
