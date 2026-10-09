'use strict';

/**
 * @fileoverview Checks reviewed test cases against the wording of the requirement they cite. Deterministic and
 * flag-only: nothing is rewritten, and a person decides what a flag means.
 *
 *  - An expected result that states a concrete value — quoted text, a URL, a number — the cited criteria do not
 *    contain is flagged. The value may be right (a clarification answer supplied it), but it did not come from the
 *    criteria the test case says it verifies, so the reviewer should look.
 *  - After review, every acceptance criterion and business rule is listed with the test cases that still cover it:
 *    a criterion left with none, or with only held ones, is no longer verified by anything.
 *
 * Pure functions; no I/O.
 */

import {
  concreteClaims, isGroundedClaim, normalizeForMatch, numbersIn,
} from './groundedText';

const REF = /^(AC|BR)-(\d+)$/;

interface Story {
  id: string;
  acceptanceCriteria?: unknown[];
  businessRules?: unknown[];
}

interface ReviewedTestCase {
  key: string;
  userStoryId?: string;
  requirementRefs?: string[];
  reviewStatus?: string;
  testSteps?: Array<{ expectedResult?: string }>;
}

const textOf = (item: unknown): string => (typeof item === 'string' ? item : String((item as any)?.text ?? (item as any)?.description ?? ''));

/**
 * The requirement text a reference names on a story.
 * @param {Story} story
 * @param {string} ref - e.g. "AC-3" or "BR-1"
 * @returns {string | null} null when the reference does not exist on the story
 */
export function citedText(story: Story, ref: string): string | null {
  const match = String(ref).match(REF);
  if (!match) return null;
  const list = match[1] === 'AC' ? story.acceptanceCriteria : story.businessRules;
  const item = (list || [])[Number(match[2]) - 1];
  return item === undefined ? null : textOf(item);
}

/**
 * Concrete values in a test case's expected results that none of its cited criteria contain.
 * @param {ReviewedTestCase} tc
 * @param {Story} story - The story the test case belongs to
 * @returns {string[]} The values, each once; empty when everything is found or the test case cites nothing valid
 */
export function ungroundedExpectations(tc: ReviewedTestCase, story: Story): string[] {
  const cited = (tc.requirementRefs || []).map((ref) => citedText(story, ref)).filter((text): text is string => text !== null);
  if (cited.length === 0) return [];
  // Judged against the whole story, not only the cited lines: a value another criterion of the same story states is
  // the requirement's own, and citing one criterion too few is a lesser matter than stating a value it never gave
  const source = normalizeForMatch([...(story.acceptanceCriteria || []), ...(story.businessRules || [])].map(textOf).join('\n'));
  const sourceNumbers = numbersIn(source);
  const claims = (tc.testSteps || []).flatMap((step) => concreteClaims(String(step.expectedResult || '')));
  return [...new Set(claims)].filter((claim) => !isGroundedClaim(claim, source, sourceNumbers));
}

export interface CriterionCoverage {
  /** e.g. "US-01:AC-3" */
  id: string;
  text: string;
  /** Test cases that cite it and go on to automation. */
  coveredBy: string[];
  /** Test cases that cite it and are held on an open question. */
  heldBy: string[];
  /** Test cases that cite it and are verified manually (routed out by capability, or kept manual by a reviewer). */
  manualBy: string[];
}

/** A criterion verified only by manual test cases, with why they are manual. */
export interface ManualOnlyCriterion {
  id: string;
  /** e.g. "verified manually (NETWORK_SIMULATE unsupported)" */
  reason: string;
}

export interface CoverageAfterReview {
  criteria: CriterionCoverage[];
  /** Criteria no remaining test case cites. */
  uncovered: string[];
  /** Criteria cited only by held test cases: verified by nothing until their questions are answered. */
  heldOnly: string[];
  /** Criteria cited only by manual test cases: verified, but by a person, not by the generated tests. */
  manualOnly: ManualOnlyCriterion[];
  /** Criteria nothing covers because nothing can: code-only by evidence, or declared not automatable by generation. */
  notObservable: ManualOnlyCriterion[];
}

/** Review statuses that go on, those held, and those verified manually. */
export interface CoverageStatuses {
  continuing: string[];
  held: string[];
  /** Absent: no status counts as manual. */
  manual?: string[];
}

/** What else the coverage check may know about the criteria. */
export interface CoverageKnowledge {
  /** Criterion ids ("US-01:AC-3") generation declared not automatable (code-only, unknown or unobservable). */
  declaredNotAutomatable?: string[];
}

/** Observability values under which a criterion has no form a browser test can observe. */
const NOT_OBSERVABLE: ReadonlySet<string> = new Set(['CODE_ONLY', 'UNKNOWN']);

/** Why nothing can cover a criterion, or null when something could. */
function notObservableReason(story: Story, ref: string, id: string, knowledge: CoverageKnowledge): string | null {
  const evidence = (Array.isArray((story as any).criteriaEvidence) ? (story as any).criteriaEvidence : []).find((e: any) => e?.ref === ref);
  if (evidence && NOT_OBSERVABLE.has(String(evidence.observability))) return `not observable through the application (${evidence.observability})`;
  if ((knowledge.declaredNotAutomatable || []).includes(id)) return 'declared not automatable by test case generation';
  return null;
}

/** Why a manual test case is manual: the capability the harness lacks, else the reviewer's decision. */
function manualReasonFor(tc: ReviewedTestCase): string {
  const unsupported: string[] = (tc as any).capabilityVerdict?.unsupported || [];
  return unsupported.length > 0 ? `${unsupported.join(', ')} unsupported` : 'kept manual by the reviewer';
}

/**
 * Which test cases still cover each criterion once the review has rejected, held, routed out and excluded some.
 * @param {Array<{ userStories?: Story[] }>} features - Features of the analysed requirement
 * @param {ReviewedTestCase[]} testCases - Reviewed test cases with their review status
 * @param {CoverageStatuses} statuses - Review statuses that go on, those that are held, and those verified manually
 * @returns {CoverageAfterReview}
 */
export function coverageAfterReview(
  features: Array<{ userStories?: Story[] }>,
  testCases: ReviewedTestCase[],
  statuses: CoverageStatuses,
  knowledge: CoverageKnowledge = {},
): CoverageAfterReview {
  const criteria: CriterionCoverage[] = [];
  const manualReasons = new Map<string, string>();
  const notObservableReasons = new Map<string, string>();
  for (const story of features.flatMap((feature) => feature.userStories || [])) {
    const own = testCases.filter((tc) => tc.userStoryId === story.id);
    const citing = (ref: string, wanted: string[]) => own
      .filter((tc) => (tc.requirementRefs || []).includes(ref) && wanted.includes(String(tc.reviewStatus)))
      .map((tc) => tc.key);
    const add = (prefix: string, items: unknown[] | undefined) => (items || []).forEach((item, idx) => {
      const ref = `${prefix}-${idx + 1}`;
      const manualBy = citing(ref, statuses.manual || []);
      const id = `${story.id}:${ref}`;
      criteria.push({
        id, text: textOf(item), coveredBy: citing(ref, statuses.continuing), heldBy: citing(ref, statuses.held), manualBy,
      });
      if (manualBy.length > 0) {
        const reasons = [...new Set(manualBy.map((key) => manualReasonFor(own.find((tc) => tc.key === key) as ReviewedTestCase)))];
        manualReasons.set(id, `verified manually (${reasons.join('; ')})`);
      }
      const reason = notObservableReason(story, ref, id, knowledge);
      if (reason) notObservableReasons.set(id, reason);
    });
    add('AC', story.acceptanceCriteria);
    add('BR', story.businessRules);
  }
  const nothingContinues = (c: CriterionCoverage) => c.coveredBy.length === 0 && c.heldBy.length === 0;
  const nothingAtAll = (c: CriterionCoverage) => nothingContinues(c) && c.manualBy.length === 0;
  return {
    criteria,
    uncovered: criteria.filter((c) => nothingAtAll(c) && !notObservableReasons.has(c.id)).map((c) => c.id),
    heldOnly: criteria.filter((c) => c.coveredBy.length === 0 && c.heldBy.length > 0).map((c) => c.id),
    manualOnly: criteria.filter((c) => nothingContinues(c) && c.manualBy.length > 0).map((c) => ({ id: c.id, reason: manualReasons.get(c.id) as string })),
    notObservable: criteria.filter((c) => nothingAtAll(c) && notObservableReasons.has(c.id)).map((c) => ({ id: c.id, reason: notObservableReasons.get(c.id) as string })),
  };
}
