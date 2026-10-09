'use strict';

/**
 * @fileoverview Test cases whose steps and expected results are the same apart from their data must get the same
 * decision (generic UI learning 11). The model is told so; this checks that it did, because a twin generated beside a
 * twin parked as NEEDS_CONTEXT means one of the two decisions is wrong.
 */

import { AutomationTestCaseResult } from '../../../core/types';
import { AutomationTestCase } from '../contracts/automationTestCase';
import { PLACEHOLDER_PATTERN, TC_OUTCOME } from '../constants';

/** The steps of a test case with its data taken out: bindings become `{{}}`, case and spacing are ignored. */
function stepsSignature(tc: AutomationTestCase): string {
  const normalize = (text: string) => text.replace(PLACEHOLDER_PATTERN, '{{}}').replace(/\s+/g, ' ').trim().toLowerCase();
  return JSON.stringify(tc.steps.map((step) => [normalize(step.action), step.expected.map(normalize)]));
}

const DECIDED: ReadonlySet<string> = new Set([TC_OUTCOME.GENERATED, TC_OUTCOME.NEEDS_CONTEXT, TC_OUTCOME.BLOCKED, TC_OUTCOME.MANUAL]);

/**
 * Warnings for groups of identical test cases that did not end with the same outcome.
 * @param {AutomationTestCase[]} testCases
 * @param {AutomationTestCaseResult[]} results
 * @returns {string[]}
 */
export function inconsistentTwinWarnings(testCases: AutomationTestCase[], results: AutomationTestCaseResult[]): string[] {
  const status = new Map(results.map((result) => [result.tcKey, result.status]));
  const groups = new Map<string, string[]>();
  testCases
    .filter((tc) => tc.steps.length > 0 && DECIDED.has(String(status.get(tc.tcKey))))
    .forEach((tc) => {
      const signature = stepsSignature(tc);
      groups.set(signature, [...(groups.get(signature) || []), tc.tcKey]);
    });
  return [...groups.values()]
    .filter((keys) => new Set(keys.map((key) => status.get(key))).size > 1)
    .map((keys) => `${keys.map((key) => `${key} ${status.get(key)}`).join(', ')}: these test cases have the same steps apart from their `
      + 'data, so they should get the same decision; review the ones that differ.');
}
