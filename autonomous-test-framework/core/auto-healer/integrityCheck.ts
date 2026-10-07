'use strict';

/**
 * @fileoverview A healed test must still pass the rules every generated test passes. A heal is written after the code
 * review, so nothing else would notice a forced click, a direct locator, a fixed sleep or a swallowed error it brings in.
 */

import { analyzeWithAST } from '../automation-reviewer/ReviewRules';
import { FILE_TYPE, FINDING_SEVERITY, Finding } from '../automation-reviewer/reviewTypes';

const BLOCKING = new Set<string>([FINDING_SEVERITY.BLOCKER, FINDING_SEVERITY.MAJOR]);

function blockingByRule(source: string): Map<string, Finding[]> {
  const byRule = new Map<string, Finding[]>();
  for (const finding of analyzeWithAST(source, FILE_TYPE.SPEC).findings) {
    if (!BLOCKING.has(finding.severity)) continue;
    byRule.set(finding.ruleId, [...(byRule.get(finding.ruleId) || []), finding]);
  }
  return byRule;
}

/**
 * The blocking review findings a heal introduces: those the healed spec has more of than the original did. Findings
 * the spec already had are not the heal's doing and are left to the code review.
 * @param {string} originalSource - The spec file before the heal
 * @param {string} healedSource - The spec file with the healed body in place
 * @returns {string[]} One line per rule the heal breaks; empty when it breaks none
 */
export function rulesBrokenByHeal(originalSource: string, healedSource: string): string[] {
  const before = blockingByRule(originalSource);
  const broken: string[] = [];
  for (const [ruleId, findings] of blockingByRule(healedSource)) {
    if (findings.length > (before.get(ruleId) || []).length) broken.push(`${ruleId}: ${findings[findings.length - 1].message}`);
  }
  return broken;
}
