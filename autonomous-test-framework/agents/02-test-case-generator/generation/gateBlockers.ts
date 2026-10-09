'use strict';

/**
 * @fileoverview Reasons a generation must not be approved unseen. At a manual gate they are shown to the reviewer; in
 * auto-approve mode they reject the stage, so a run without a person cannot pass on test cases that leave a criterion
 * untested or that the validator never accepted.
 */

/** How a warning about validation errors that survived every correction attempt reads. */
const UNRESOLVED = /Unresolved after \d+ attempt/;
const MAX_LISTED = 8;

/**
 * @param {number} testCaseCount - Test cases the generation produced
 * @param {string[]} uncovered - Ids of acceptance criteria and business rules no test case covers and no declaration
 *   excuses (RequirementCoverage.uncovered). Criteria declared not automatable (RequirementCoverage.notAutomatable) are
 *   never passed here: a criterion only code can observe is not a coverage gap
 * @param {string[]} warnings - The generation's warnings
 * @returns {string[]} One line per reason; empty when nothing stands in the way
 */
export function generationBlockers(testCaseCount: number, uncovered: string[], warnings: string[]): string[] {
  const blockers: string[] = [];
  if (testCaseCount === 0) blockers.push('No test case was generated.');
  if (uncovered.length > 0) {
    const listed = uncovered.slice(0, MAX_LISTED).join(', ') + (uncovered.length > MAX_LISTED ? ` and ${uncovered.length - MAX_LISTED} more` : '');
    blockers.push(`${uncovered.length} acceptance criteria or business rule(s) have no test case: ${listed}`);
  }
  const unresolved = warnings.filter((warning) => UNRESOLVED.test(warning)).length;
  if (unresolved > 0) blockers.push(`${unresolved} validation error(s) were still open after the last correction attempt.`);
  return blockers;
}
