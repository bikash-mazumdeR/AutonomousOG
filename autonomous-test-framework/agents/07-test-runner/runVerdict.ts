'use strict';

/**
 * @fileoverview The verdict of one test run. Counting passed and failed tests is not enough: a spec that fails to
 * load, a run that collects nothing or a test that was expected and never ran all leave "0 failed" behind. This module
 * decides, from everything the run left, whether its result can be trusted at all. Pure functions; no I/O.
 */

import * as path from 'path';

/** @enum {string} What a run amounts to. Only PASSED means every expected test ran and passed. */
export const RUN_STATUS = Object.freeze({
  /** Every expected test ran and passed. */
  PASSED: 'PASSED',
  /** The run is complete and at least one test failed. */
  FAILED: 'FAILED',
  /** The run did not complete as a run: no report, a load error, an unexplained exit code, or expected tests missing. */
  ERRORED: 'ERRORED',
  /** The run completed and executed no test. */
  NO_TESTS: 'NO_TESTS',
} as const);

export type RunStatus = typeof RUN_STATUS[keyof typeof RUN_STATUS];

/** Run statuses whose counts say nothing about the application: the stage fails instead of reporting them. */
export const UNTRUSTED_RUN: ReadonlySet<RunStatus> = new Set<RunStatus>([RUN_STATUS.ERRORED, RUN_STATUS.NO_TESTS]);

/** Status of a test that was expected to run and left no result. */
export const NOT_RUN = 'notRun';

/** A test the run was expected to execute: the generated test case and the spec file that holds it. */
export interface ExpectedTest {
  tcKey: string;
  /** Spec file, absolute or relative; tests are matched on its base name, as the report names it. */
  specFile: string;
}

export interface RunFacts {
  /** Exit code of the Playwright process; null when it was killed by a signal. */
  exitCode: number | null;
  /** The process could not be started. */
  spawnError?: boolean;
  /** The JSON report was found and parsed. */
  reportFound: boolean;
  /** Errors the report holds outside any test: a spec that failed to load, a broken config, a global setup failure. */
  reportErrors: string[];
  summary: { total: number; passed: number; failed: number };
  /** Expected tests with no result. */
  notRun: ExpectedTest[];
}

export interface RunVerdict {
  status: RunStatus;
  /** Why the status is not PASSED; empty when it is. */
  reasons: string[];
}

const MAX_LISTED = 5;
const ANSI = /\u001b\[[0-9;]*[a-zA-Z]/g;

const listed = (items: string[]): string => (items.length > MAX_LISTED
  ? `${items.slice(0, MAX_LISTED).join(', ')} and ${items.length - MAX_LISTED} more`
  : items.join(', '));

/**
 * The errors a Playwright JSON report holds outside any test.
 * @param {any} report - Parsed JSON report
 * @returns {string[]} One line per error
 */
export function reportLevelErrors(report: any): string[] {
  return (Array.isArray(report?.errors) ? report.errors : [])
    .map((error: any) => String(error?.message || error?.value || error || '').replace(ANSI, '').split('\n')[0].trim())
    .filter(Boolean);
}

/**
 * The expected tests that have no result in the run.
 * @param {ExpectedTest[]} expected
 * @param {Array<{ tcKey?: string | null, location?: { file?: string } | null }>} executed - Tests the report holds
 * @returns {ExpectedTest[]}
 */
export function missingTests(expected: ExpectedTest[], executed: Array<{ tcKey?: string | null; location?: { file?: string } | null }>): ExpectedTest[] {
  const ran = new Set(executed.map((test) => `${path.basename(String(test.location?.file || ''))}|${test.tcKey || ''}`));
  return expected.filter((test) => !ran.has(`${path.basename(test.specFile)}|${test.tcKey}`));
}

/**
 * Decides what a run amounts to.
 * @param {RunFacts} facts
 * @returns {RunVerdict}
 */
export function runVerdict(facts: RunFacts): RunVerdict {
  const errors: string[] = [];
  if (facts.spawnError) errors.push('Playwright could not be started.');
  else if (!facts.reportFound) errors.push(`Playwright left no readable report (exit code ${facts.exitCode}); its counts cannot be trusted.`);
  if (facts.reportErrors.length > 0) errors.push(`The run reported ${facts.reportErrors.length} error(s) outside any test: ${listed(facts.reportErrors)}`);
  if (facts.notRun.length > 0) {
    errors.push(`${facts.notRun.length} generated test(s) did not run: ${listed(facts.notRun.map((test) => `${test.tcKey} (${path.basename(test.specFile)})`))}`);
  }
  if (errors.length > 0) return { status: RUN_STATUS.ERRORED, reasons: errors };
  if (facts.summary.total === 0) return { status: RUN_STATUS.NO_TESTS, reasons: ['The run executed no test.'] };
  if (facts.summary.failed > 0) return { status: RUN_STATUS.FAILED, reasons: [`${facts.summary.failed} test(s) failed.`] };
  if (facts.exitCode !== 0) {
    return { status: RUN_STATUS.ERRORED, reasons: [`Playwright exited with code ${facts.exitCode} although the report shows no failed test.`] };
  }
  return { status: RUN_STATUS.PASSED, reasons: [] };
}
