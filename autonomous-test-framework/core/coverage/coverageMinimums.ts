'use strict';

/**
 * @fileoverview Test coverage minimums by feature risk, shared by the agent that generates test cases (Agent 02) and the
 * agent that reviews their coverage (Agent 03), so the two can never disagree about what adequate coverage is.
 */

/** Feature risk levels, highest first. */
export const COVERAGE_RISK_LEVELS = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;
export type CoverageRiskLevel = typeof COVERAGE_RISK_LEVELS[number];

/** Feature-level coverage targets per risk level. Targets never justify invented scenarios. */
export const MIN_TC_BY_RISK: Readonly<Record<CoverageRiskLevel, { positive: number; negative: number; edge: number }>> = Object.freeze({
  CRITICAL: { positive: 5, negative: 5, edge: 3 },
  HIGH: { positive: 3, negative: 3, edge: 2 },
  MEDIUM: { positive: 2, negative: 2, edge: 1 },
  LOW: { positive: 1, negative: 1, edge: 0 },
});

/** Risk levels whose stories must tag their primary happy path @smoke. */
export const SMOKE_REQUIRED_RISKS: ReadonlySet<string> = new Set(['CRITICAL', 'HIGH']);

/**
 * A risk level in its canonical spelling ("High" → "HIGH"); anything unknown counts as MEDIUM.
 * @param {unknown} value
 * @returns {CoverageRiskLevel}
 */
export function normalizeRiskLevel(value: unknown): CoverageRiskLevel {
  const risk = String(value ?? '').trim().toUpperCase();
  return (COVERAGE_RISK_LEVELS as readonly string[]).includes(risk) ? risk as CoverageRiskLevel : 'MEDIUM';
}

/**
 * Whether an HTTP status is a client error (4xx): an @api scenario asserting one verifies a documented error response,
 * which is @negative behaviour, so it counts toward a story's @negative minimum. It stays a single @api test case.
 * @param {number | undefined} statusCode
 * @returns {boolean}
 */
export function isClientErrorStatus(statusCode: number | undefined): boolean {
  return typeof statusCode === 'number' && statusCode >= 400 && statusCode <= 499;
}

/**
 * Whether a built test case verifies negative behaviour: a Negative test case, or an API test case asserting a 4xx.
 * @param {{ type?: string, apiDetails?: { expectedStatusCode?: number } }} tc
 * @returns {boolean}
 */
export function countsAsNegative(tc: { type?: string; apiDetails?: { expectedStatusCode?: number } }): boolean {
  return tc?.type === 'Negative' || (tc?.type === 'API' && isClientErrorStatus(tc.apiDetails?.expectedStatusCode));
}
