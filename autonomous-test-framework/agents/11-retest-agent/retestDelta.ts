'use strict';

/**
 * @fileoverview What a re-test changed. A failed test counts as passing now only when the re-run holds a passed result
 * for that same test: the same key in the same spec file. A test the re-run has no result for did not pass, it did not
 * run. Pure functions; no I/O.
 */

import * as path from 'path';

/** @enum {string} Where a re-tested test stands after the re-run. */
export const RETEST_OUTCOME = Object.freeze({
  PASSED: 'PASSED',
  FAILED: 'FAILED',
  /** The re-run holds no result for this test. */
  NOT_RUN: 'NOT_RUN',
} as const);

export type RetestOutcome = typeof RETEST_OUTCOME[keyof typeof RETEST_OUTCOME];

/** A failed test to run again: its key and the spec file that holds it (base name, as the report names it). */
export interface RetestTarget {
  tcKey: string;
  specFile: string;
}

export interface RetestDetail extends RetestTarget {
  before: 'FAILED';
  after: RetestOutcome;
  /** The test passes now. Kept under this name for the console and the report, which read it. */
  healed: boolean;
  /** It passed only after a retry inside the re-run. */
  flaky: boolean;
}

export interface RetestDelta {
  totalRetested: number;
  newPasses: number;
  stillFailing: number;
  notRun: number;
  improvement: number;
  details: RetestDetail[];
}

const PASSING = new Set(['passed', 'flaky']);
const FLAKY = 'flaky';

const fileOf = (test: any): string => path.basename(String(test?.location?.file || ''));
const idOf = (specFile: string, tcKey: string): string => `${specFile}|${tcKey}`;

/**
 * The tests to run again: each failed test once, however many browsers it failed in. A test without a key cannot be
 * targeted and is left out.
 * @param {any[]} failedTests - failedTests of the execution results
 * @returns {RetestTarget[]}
 */
export function retestTargets(failedTests: any[]): RetestTarget[] {
  const targets = new Map<string, RetestTarget>();
  for (const test of failedTests || []) {
    if (!test?.tcKey) continue;
    const target = { tcKey: String(test.tcKey), specFile: fileOf(test) };
    targets.set(idOf(target.specFile, target.tcKey), target);
  }
  return [...targets.values()];
}

/**
 * Compares the re-run with the tests it was asked to run again.
 * @param {RetestTarget[]} targets
 * @param {any} retest - Execution results of the re-run
 * @returns {RetestDelta}
 */
export function buildRetestDelta(targets: RetestTarget[], retest: any): RetestDelta {
  const runs = new Map<string, string[]>();
  for (const test of retest?.tests || []) {
    const id = idOf(fileOf(test), String(test.tcKey || ''));
    runs.set(id, [...(runs.get(id) || []), String(test.status)]);
  }
  const details: RetestDetail[] = targets.map((target) => {
    const statuses = runs.get(idOf(target.specFile, target.tcKey)) || [];
    let after: RetestOutcome = RETEST_OUTCOME.NOT_RUN;
    // Passing means passing in every browser it ran in
    if (statuses.length > 0) after = statuses.every((status) => PASSING.has(status)) ? RETEST_OUTCOME.PASSED : RETEST_OUTCOME.FAILED;
    return {
      ...target, before: 'FAILED', after, healed: after === RETEST_OUTCOME.PASSED, flaky: after === RETEST_OUTCOME.PASSED && statuses.includes(FLAKY),
    };
  });
  const count = (outcome: RetestOutcome) => details.filter((detail) => detail.after === outcome).length;
  const newPasses = count(RETEST_OUTCOME.PASSED);
  return {
    totalRetested: targets.length,
    newPasses,
    stillFailing: count(RETEST_OUTCOME.FAILED),
    notRun: count(RETEST_OUTCOME.NOT_RUN),
    improvement: targets.length > 0 ? Math.round((newPasses / targets.length) * 100) : 0,
    details,
  };
}

/**
 * The pass rate of the original run once the re-test is counted in: the tests that passed then, plus those that pass now.
 * @param {any} original - Execution results of the original run
 * @param {RetestDelta} delta
 * @returns {number} Percentage, 0 when the original run executed nothing
 */
export function finalPassRate(original: any, delta: RetestDelta): number {
  const summary = original?.summary || {};
  const total = (summary.total || 0) + (summary.notRun || 0);
  return total > 0 ? Math.round((((summary.passed || 0) + delta.newPasses) / total) * 100) : 0;
}
